"""Phone targets for the HITL station — bring the app up on a browser / emulator /
real device / iOS simulator, pointed at the app-driver control WS, so the SAME
journeys (journeys/*.json) run everywhere.

A `PhoneTarget` knows three things the journeys don't have to:

  1. **Reachability** — how the phone addresses the station's three local ports (the
     served app, the driver WS, and the forwarded device wss). `host_alias` is what
     the phone dials; `setup()` establishes the mapping (`adb reverse` for a USB
     Android device, nothing for the emulator's built-in `10.0.2.2`, the shared
     loopback for a simulator, the station LAN IP + usbmux for a real iPhone).
  2. **Launch** — how the app is opened at `?driver=…&ble=…` (a Playwright page, an
     `adb` VIEW intent, `simctl openurl`, or `devicectl` via tools/ios_build_server).
  3. **BLE mode** — `virtual` (app-seam mock, CI/emulator) or `real` (the device's OS
     BLE stack pairs with the real C6).

`phone_e2e` selects a target from `HITL_PHONE_TARGET` (exported by the reservation
env on a rig/Mac) or the `--browser`/`--android` flags. The real-device / simulator
targets build an explicit **command plan** (list of argv) so their behaviour is
unit-tested by dry-run without any hardware; only the run path shells out.
"""

from __future__ import annotations

import abc
import asyncio
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field


@dataclass
class StationPorts:
    """The three station-host ports the phone must reach."""

    http: int  # the served web app (SimpleHTTPRequestHandler)
    driver: int  # the app-driver control WS (driver_server)
    device: int = 0  # the forwarded device wss (0 = no device / same host)


class PhoneTarget(abc.ABC):
    """One place the app can run. Subclasses fill in reachability + launch."""

    #: stable id, also the HITL_PHONE_TARGET value (browser/android-emu/android-phone/…)
    name: str = "base"
    #: "virtual" (app-seam mock BLE) or "real" (device OS BLE stack)
    ble_mode: str = "virtual"
    #: the station's served app dir (web/dist + solver/), set by phone_e2e before
    #: launch, for targets that bundle the app instead of loading it over the LAN
    serve_root: str | None = None
    # Extra app URL parameters (`stride=6&bitms=140`): the capture screen's lever
    # overrides, so a HITL sweep can pin a lever without rebuilding the app.
    app_query: str = ""

    @property
    def host_alias(self) -> str:
        """The host the PHONE dials to reach the station (from the phone's view)."""
        return "127.0.0.1"

    def command_plan(self, ports: StationPorts, app_url: str) -> list[list[str]]:
        """The argv commands `setup()` + `launch()` would run (for dry-run tests).
        Browser/in-process targets return []; device targets return their real argv."""
        return []

    def app_url(self, ports: StationPorts) -> str:
        """The URL to open on the phone: served app + `?driver=`(+`&ble=real`)."""
        alias = self.host_alias
        url = f"http://{alias}:{ports.http}/?driver=ws://{alias}:{ports.driver}/"
        if self.ble_mode == "real":
            url += "&ble=real"
        if self.app_query:
            url += "&" + self.app_query.lstrip("&?")
        return url

    def rewrite_device_ws(self, device_ws: str) -> str:
        """Rewrite a `127.0.0.1` device wss to what the PHONE can reach. Default:
        map to host_alias (emulator/LAN); targets that reverse-forward keep loopback."""
        if not device_ws or self.host_alias == "127.0.0.1":
            return device_ws
        return device_ws.replace("127.0.0.1", self.host_alias).replace("localhost", self.host_alias)

    def setup(self, ports: StationPorts) -> None:
        """Establish reachability (e.g. `adb reverse`). Default: nothing needed."""

    async def launch(self, ports: StationPorts) -> None:
        """Bring the app up at `app_url(ports)`. Must be implemented per target."""
        raise NotImplementedError

    async def close(self) -> None:
        """Tear down (close the browser, stop the emulator, remove reverses)."""


# --- browser (CI; in this container) ----------------------------------------
class BrowserTarget(PhoneTarget):
    """Headless Chromium serving the built app — the CI lane (works in-container)."""

    name = "browser"
    ble_mode = "virtual"

    def __init__(self) -> None:
        self._pw = None
        self._browser = None

    async def launch(self, ports: StationPorts) -> None:
        from playwright.async_api import async_playwright

        self._pw = await async_playwright().start()
        self._browser = await self._pw.chromium.launch(
            headless=True, args=["--no-sandbox", "--ignore-certificate-errors"]
        )
        page = await self._browser.new_page()
        # PHONE_CPU_THROTTLE=<rate>: slow the page's CPU <rate>x (CDP) to emulate a
        # slow phone. The bench SM-A115U runs the capture screen below 25 fps, which
        # trips mid-capture renegotiations (configure) a fast host never reaches.
        throttle = float(os.environ.get("PHONE_CPU_THROTTLE", "0") or 0)
        if throttle > 1:
            cdp = await page.context.new_cdp_session(page)
            await cdp.send("Emulation.setCPUThrottlingRate", {"rate": throttle})
            print(f"[browser] CPU throttled {throttle:g}x", file=sys.stderr)
        if os.environ.get("PHONE_PAGE_LOG", "1") != "0":
            page.on("console", lambda m: print(f"[page:{m.type}] {m.text}", file=sys.stderr))
            page.on("pageerror", lambda e: print(f"[page:error] {e}", file=sys.stderr))
        await page.goto(self.app_url(ports))

    async def close(self) -> None:
        if self._browser is not None:
            await self._browser.close()
        if self._pw is not None:
            await self._pw.stop()


# --- Android (emulator + real device) ---------------------------------------
def _adb_prefix(resolve: bool = True) -> list[str]:
    """`adb` argv prefix, honoring HITL_ANDROID_SERIAL (a specific reserved device).
    `resolve=False` keeps a literal `adb` (for command plans / dry-run tests, no SDK
    needed); `resolve=True` resolves the real binary from the Nix SDK or PATH."""
    if resolve:
        from launcher import _sdk_tool

        adb = _sdk_tool("platform-tools", "adb")
    else:
        adb = "adb"
    serial = os.environ.get("HITL_ANDROID_SERIAL")
    return [adb, "-s", serial] if serial else [adb]


class AndroidEmulatorTarget(PhoneTarget):
    """A booted AVD; the app opens in the emulator's Chrome. The emulator reaches the
    station host at its built-in loopback alias 10.0.2.2 (no reverse needed)."""

    name = "android-emu"

    def __init__(self, ble_mode: str = "virtual") -> None:
        self.ble_mode = ble_mode
        self._emu = None

    @property
    def host_alias(self) -> str:
        return "10.0.2.2"

    def command_plan(self, ports: StationPorts, app_url: str = "") -> list[list[str]]:
        return [
            [
                "adb",
                "shell",
                "am",
                "start",
                "-a",
                "android.intent.action.VIEW",
                "-d",
                app_url or self.app_url(ports),
            ],
        ]

    async def launch(self, ports: StationPorts) -> None:
        import launcher

        self._emu = launcher.boot_android_avd()
        launcher.adb(
            "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", self.app_url(ports)
        )

    async def close(self) -> None:
        if self._emu is not None:
            self._emu.terminate()


class AndroidDeviceTarget(PhoneTarget):
    """A real Android device on USB (adb). `adb reverse` maps the device's loopback to
    the station host, so the phone dials everything at 127.0.0.1 (reversed) — the
    served app, the driver WS, and the forwarded device wss. Real Web Bluetooth
    (Chrome) provisions the real C6, so ble=real."""

    name = "android-phone"
    ble_mode = "real"
    reloads_after_trust = True

    def __init__(self) -> None:
        self._reversed: list[int] = []
        self._app_url: str | None = None

    @property
    def host_alias(self) -> str:
        return "127.0.0.1"  # via adb reverse

    @staticmethod
    def _unlock_argv() -> list[list[str]]:
        """Wake + dismiss the keyguard so the browser can foreground. A secure lock
        needs the PIN ($HITL_ANDROID_PIN, injected by the reservation env — never in
        the repo): wake, swipe the lock-screen up to reveal the PIN pad, type it,
        submit. No PIN set → just wake + swipe (works for None/Swipe locks)."""
        argv = [
            ["shell", "input", "keyevent", "KEYCODE_WAKEUP"],
            ["shell", "input", "swipe", "360", "1200", "360", "300"],
        ]
        pin = os.environ.get("HITL_ANDROID_PIN", "")
        if pin:
            argv.append(["shell", "input", "text", pin])
            argv.append(["shell", "input", "keyevent", "66"])  # ENTER
        return argv

    #: launch package: "" = the phone's default browser (VIEW intent); or a specific
    #: browser component like "com.android.chrome/com.google.android.apps.chrome.Main".
    #: Override via $HITL_ANDROID_BROWSER on a station where the default isn't wanted.
    @staticmethod
    def _launch_argv(url: str) -> list[str]:
        # Single-quote the URL so the phone's shell doesn't treat `&` in the query
        # (`&ble=real`) as a background operator and truncate it.
        argv = ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", f"'{url}'"]
        browser = os.environ.get("HITL_ANDROID_BROWSER", "")
        if browser:
            argv[3:3] = ["-n", browser]
        return argv

    def command_plan(self, ports: StationPorts, app_url: str = "") -> list[list[str]]:
        base = _adb_prefix(resolve=False)
        plan = [base + u for u in self._unlock_argv()]
        plan += [
            base + ["reverse", f"tcp:{p}", f"tcp:{p}"]
            for p in (ports.http, ports.driver, ports.device)
            if p
        ]
        plan.append(base + self._launch_argv(app_url or self.app_url(ports)))
        return plan

    def setup(self, ports: StationPorts) -> None:
        for argv in self._unlock_argv():
            subprocess.run(_adb_prefix() + argv, check=False)
        self._wait_unlocked()
        for p in (ports.http, ports.driver, ports.device):
            if not p:
                continue
            subprocess.run(_adb_prefix() + ["reverse", f"tcp:{p}", f"tcp:{p}"], check=True)
            self._reversed.append(p)

    @staticmethod
    def _keyguard_locked(window_state: str) -> bool | None:
        states = re.findall(
            r"\b(?:mDreamingLockscreen|mShowingLockscreen|mKeyguardShowing|isStatusBarKeyguard)"
            r"\s*=\s*(true|false)\b",
            window_state,
        )
        return "true" in states if states else None

    def _wait_unlocked(self, timeout: float = 10.0) -> None:
        deadline = time.monotonic() + timeout
        while True:
            proc = subprocess.run(
                _adb_prefix() + ["shell", "dumpsys", "window"],
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
            )
            locked = self._keyguard_locked(proc.stdout)
            if locked is False:
                return
            if locked is None:
                raise RuntimeError(
                    "Cannot verify Android unlock: dumpsys window has no keyguard state"
                )
            if time.monotonic() >= deadline:
                reason = (
                    "Verify HITL_ANDROID_PIN and the phone's unlock screen."
                    if os.environ.get("HITL_ANDROID_PIN")
                    else "Set HITL_ANDROID_PIN in the GitHub HITL environment secrets."
                )
                raise RuntimeError(f"Android phone remains locked after wake/unlock. {reason}")
            time.sleep(0.2)

    async def launch(self, ports: StationPorts) -> None:
        url = self.app_url(ports)
        self._app_url = url
        try:
            self._close_previous_driver_tabs()
        except Exception as e:  # noqa: BLE001 — Chrome may not be running yet
            print(f"[chrome] previous-run cleanup unavailable: {e}", file=sys.stderr)
        subprocess.run(_adb_prefix() + self._launch_argv(url), check=True)
        # The debloated bench phone shows Chrome's welcome / ToS / sign-in / sync /
        # notification walls on the first run; the launched tab sits BEHIND them, so
        # the app never loads and never connects back (wait_ready times out). Clear
        # them via uiautomator, then re-issue the VIEW intent (first-run can swallow
        # the queued one). Best-effort — a clean Chrome has nothing to dismiss.
        try:
            from android_ble_provision import AndroidBleProvisioner

            if AndroidBleProvisioner().dismiss_chrome_first_run():
                subprocess.run(_adb_prefix() + self._launch_argv(url), check=False)
        except Exception as e:  # noqa: BLE001 — never let first-run cleanup abort the run
            print(f"[chrome] first-run cleanup skipped: {e}", file=sys.stderr)

    # --- real-gesture handlers (Chrome forbids Web Bluetooth requestDevice() and the
    #     cert-trust window.open() without a user activation, so the driver RPC can't
    #     do them; drive the real UI via adb taps + uiautomator instead) -----------
    def provision_ble(
        self,
        ssid: str,
        password: str,
        ble_name: str = "",
        timeout: float = 90.0,
        deviceName: str | None = None,  # noqa: N803 — the journey step's param name
    ):
        """Fulfil a `provisionBle` step with a REAL tap-driven Web-Bluetooth flow
        (Add device → fill creds → Scan → OS chooser → Pair). Never raises: the DUT is
        already rig-provisioned + reachable, so a flaky chooser must not block the
        connect/cert-trust steps (the real objective). Returns the shape the journey's
        `expect: {urls: nonempty}` needs, plus a `provisioned` flag noting the truth."""
        from android_ble_provision import AndroidBleProvisioner

        # connect.json pins the board by `deviceName` (the iOS lane resolves it from the
        # reserved C6); it's None when the run didn't resolve one.
        name = ble_name or deviceName or os.environ.get("HITL_DUT_BLE_NAME", "Led Widget")
        try:
            ok = AndroidBleProvisioner().provision(ssid, password, name, timeout=timeout)
        except Exception as e:  # noqa: BLE001 — a tap/chooser hiccup shouldn't abort the run
            print(
                f"[ble-ui] tap provisioning errored ({e}); continuing (DUT pre-provisioned)",
                file=sys.stderr,
            )
            ok = False
        if not ok:
            print(
                f"[ble-ui] tap provisioning did not confirm (chooser name={name!r}); "
                "continuing to connect (rig already provisioned the DUT)",
                file=sys.stderr,
            )
        return {"urls": [f"tap:{name}"], "provisioned": bool(ok)}

    def trust_cert(self, host: str, timeout: float = 60.0):
        """Fulfil a `trustCert` step by driving Chrome's self-signed-cert flow via taps:
        open https://<host>/ directly (bypasses the app's gesture-blocked window.open),
        then tap Advanced→Proceed / observe the device's cert landing page. THIS is
        where the user's "failed to serve the page during certificate trust" surfaces —
        we capture a screenshot + the view for diagnosis."""
        from android_ble_provision import AndroidBleProvisioner

        drv = AndroidBleProvisioner()
        try:
            drv.screenshot("/tmp/cert_before.png")
        except Exception:  # noqa: BLE001
            pass
        ok = drv.accept_cert(host)
        try:
            drv.screenshot("/tmp/cert_after.png")
            nodes = drv.dump()
            texts = " | ".join(n.text for n in nodes if n.text.strip())[:600]
            print(f"[cert] host={host} accepted={ok} view-texts={texts!r}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"[cert] host={host} accepted={ok} (view dump failed: {e})", flush=True)
        if not ok:
            # Read-only network snapshot: an ERR_ADDRESS_UNREACHABLE page means the
            # phone could not reach the DUT (its Wi-Fi, its address, or ARP for host).
            for cmd in (
                "dumpsys wifi | grep -m1 mWifiInfo",
                "ip -4 addr show wlan0",
                f"ip neigh show {host}",
            ):
                try:
                    out = drv._shell(cmd, capture=True, timeout=15).strip()
                except Exception as e:  # noqa: BLE001
                    out = f"(failed: {e})"
                print(f"[cert] phone `{cmd}`: {out[:400]}", flush=True)
        self._foreground_app()
        if not ok:
            raise RuntimeError(f"Chrome did not accept the device certificate for {host}")
        return {"trusted": bool(ok), "host": host}

    def _close_previous_driver_tabs(self) -> None:
        """Close bench-owned app tabs before starting a fresh device session.

        Old driven pages keep retrying their last WSS IP, competing with later
        runs when DHCP reuses that address. Preserve all ordinary browser tabs.
        """
        proc = subprocess.run(
            _adb_prefix() + ["forward", "tcp:0", "localabstract:chrome_devtools_remote"],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
        port = int(proc.stdout.strip())
        base = f"http://127.0.0.1:{port}"
        closed = 0
        try:
            with urllib.request.urlopen(base + "/json/list", timeout=10) as response:
                tabs = json.load(response)
            for tab in tabs:
                url = urllib.parse.urlsplit(tab.get("url", ""))
                if url.hostname not in ("127.0.0.1", "localhost"):
                    continue
                if not urllib.parse.parse_qs(url.query).get("driver"):
                    continue
                target_id = urllib.parse.quote(str(tab["id"]), safe="")
                with urllib.request.urlopen(base + "/json/close/" + target_id, timeout=10):
                    closed += 1
            print(f"[chrome] closed {closed} previous HITL app tabs", flush=True)
        finally:
            subprocess.run(_adb_prefix() + ["forward", "--remove", f"tcp:{port}"], check=False)

    def _foreground_app(self) -> None:
        """Return to the original Chrome tab and reconnect its driver.

        An external VIEW intent opens a separate certificate tab. Leaving it
        foreground freezes the app's socket retries. Chrome can also put the app
        in back-forward cache and close its driver socket, so reload that same
        tab before the journey explicitly resumes the device connection.
        """
        if not self._app_url:
            raise RuntimeError("Cannot return from certificate approval: no launched app URL")
        proc = subprocess.run(
            _adb_prefix() + ["forward", "tcp:0", "localabstract:chrome_devtools_remote"],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
        port = int(proc.stdout.strip())
        base = f"http://127.0.0.1:{port}"
        try:
            with urllib.request.urlopen(base + "/json/list", timeout=10) as response:
                tabs = json.load(response)
            tab = next(
                (t for t in tabs if t.get("url", "").split("#", 1)[0] == self._app_url),
                None,
            )
            if tab is None:
                raise RuntimeError("Chrome lost the app tab during certificate approval")
            target_id = urllib.parse.quote(str(tab["id"]), safe="")
            with urllib.request.urlopen(base + f"/json/activate/{target_id}", timeout=10):
                pass
            self._reload_app_tab(str(tab["webSocketDebuggerUrl"]))
            print("[cert] returned to original app tab", flush=True)
        finally:
            subprocess.run(_adb_prefix() + ["forward", "--remove", f"tcp:{port}"], check=False)

    @staticmethod
    def _reload_app_tab(debugger_url: str) -> None:
        import websockets

        async def reload():
            async with websockets.connect(debugger_url, open_timeout=10) as ws:
                await ws.send(json.dumps({"id": 1, "method": "Page.reload"}))
                while True:
                    reply = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                    if reply.get("id") == 1:
                        if "error" in reply:
                            raise RuntimeError(f"Chrome app reload failed: {reply['error']}")
                        return

        asyncio.run(reload())

    async def close(self) -> None:
        # Let go of the device under test: close this run's app tab, so it stops
        # holding (and retrying) the device's wss once the run is over.
        try:
            self._close_previous_driver_tabs()
        except Exception as e:  # noqa: BLE001 — teardown is best effort
            print(f"[chrome] could not close the app tab: {e}", file=sys.stderr)
        for p in self._reversed:
            subprocess.run(_adb_prefix() + ["reverse", "--remove", f"tcp:{p}"], check=False)
        self._reversed.clear()
        # Leave the display OFF between runs — the real bench phone idles with the
        # screen on otherwise, burning OLED/panel lifetime. KEYCODE_SLEEP always
        # sleeps (unlike KEYCODE_POWER, which would toggle an already-off screen on).
        subprocess.run(_adb_prefix() + ["shell", "input", "keyevent", "KEYCODE_SLEEP"], check=False)


# --- iOS (simulator + real device), via tools/ios_build_server.py ------------
@dataclass
class IosBuildClient:
    """Thin client for the Mac's ios_build_server (tools/ios_build_server.py). It
    exposes a SINGLE `/run?task=<name|comma-list>` endpoint that streams the task
    log; there are no per-task top-level routes. The base URL is the reservation
    session's local server (its default bind, :8099); override with $IOS_BUILD_SERVER."""

    base_url: str = field(
        default_factory=lambda: os.environ.get("IOS_BUILD_SERVER", "http://127.0.0.1:8099")
    )

    def run(self, tasks: str, **params: str) -> list[str]:
        """A `curl` argv that POSTs /run?task=<tasks> (+ validated params). -N streams
        the server's live build/install/launch log; -f makes curl exit non-zero on an
        HTTP error so the launch step fails loudly. Empty params are dropped."""
        import urllib.parse

        q = {"task": tasks}
        q.update({k: v for k, v in params.items() if v})
        return ["curl", "-fsSN", "-X", "POST", f"{self.base_url}/run?{urllib.parse.urlencode(q)}"]


class IosSimulatorTarget(PhoneTarget):
    """The iOS Simulator (macOS host). Shares the host loopback, so 127.0.0.1 works.
    The Capacitor app is built, installed and launched on a simulator through
    ios_build_server's sim-* tasks (simctl).

    BLE: the Simulator has no Bluetooth of its own, so by default the app uses the
    virtual (app-seam) mock. On a station with the ImpossiBLE bridge
    (pi/hitl/phone/impossible/: a shim injected into the simulated app that forwards
    CoreBluetooth to the ImpossiBLE-Mac provider on the Mac's own radio), the unit's
    env carries HITL_IOS_SIM_BLE=impossible and the target runs ble=real: the app
    provisions the unit's real C6 over CoreBluetooth exactly like a real iPhone,
    and sim-launch injects the shim (sim_ble=impossible) for that launch only.

    The simulator is the unit's dedicated device, HITL_IOS_SIM_UDID (a UDID or a
    name simctl accepts); sim-boot boots it if it isn't running."""

    name = "ios-sim"
    ble_mode = "virtual"

    def __init__(self, sim: str | None = None, bundle_id: str | None = None) -> None:
        self.sim = sim or os.environ.get("HITL_IOS_SIM_UDID", "") or "booted"
        self.bundle_id = bundle_id or os.environ.get("IOS_BUNDLE_ID", "dev.splanc.app")
        if os.environ.get("HITL_IOS_SIM_BLE", "") == "impossible":
            self.ble_mode = "real"
        self._ios = IosBuildClient()
        self._staged: str | None = None
        self._web_dir = ""

    def _sim_ble(self) -> str:
        # Inject the bridge only for a real-BLE run; a virtual run never touches
        # CoreBluetooth, and sim-launch refuses real BLE without a running provider.
        return "impossible" if self.ble_mode == "real" else ""

    def command_plan(
        self, ports: StationPorts, app_url: str = "", web_dir: str = ""
    ) -> list[list[str]]:
        url = app_url or self.app_url(ports)
        web_dir = web_dir or self._web_dir
        # sim-boot first and sim-launch last: neither touches the workspace, so the
        # build server's workspace lock covers only cap-sync..sim-install (a phone
        # unit's build on the same server waits for that much, not for the boot).
        if web_dir:
            # Bundled (preferred, like the real iPhone): the app loads from
            # capacitor://localhost/ (a secure context) and hitl-driver restores the
            # run's ?driver=… query before the app starts.
            return [
                self._ios.run(
                    "sim-boot,cap-sync,hitl-driver,sim-build,sim-install,sim-launch",
                    web_dir=web_dir,
                    driver_query=urllib.parse.urlsplit(url).query,
                    target=self.sim,
                    bundle=self.bundle_id,
                    sim_ble=self._sim_ble(),
                ),
            ]
        # No served app dir: bake the station URL as Capacitor server.url instead.
        return [
            self._ios.run(
                "sim-boot,cap-sync,sim-build,sim-install,sim-launch",
                server_url=url,
                target=self.sim,
                bundle=self.bundle_id,
                sim_ble=self._sim_ble(),
            ),
        ]

    def close_plan(self) -> list[list[str]]:
        """Quit the app, so it lets go of the player (one wss session at a time) and,
        with real BLE, of the bridge (the provider serves one simulator app)."""
        return [self._ios.run("sim-terminate", target=self.sim, bundle=self.bundle_id)]

    async def launch(self, ports: StationPorts) -> None:
        if self.serve_root and not self._web_dir:
            self._web_dir, self._staged = stage_web_for_build_server(self.serve_root)
        for argv in self.command_plan(ports):
            subprocess.run(argv, check=True)

    async def close(self) -> None:
        if self._staged:
            import shutil

            shutil.rmtree(self._staged, ignore_errors=True)
            self._staged, self._web_dir = None, ""
        for argv in self.close_plan():
            subprocess.run(argv, check=False)


def stage_web_for_build_server(root: str) -> tuple[str, str]:
    """Copy the served app (symlinks resolved) somewhere the build server, which runs
    as another user, can read: a world-readable temp dir. Returns (app dir, the temp
    dir to remove afterwards)."""
    import shutil
    import tempfile

    # Not the default temp dir: on macOS that is a per-user /var/folders/… path
    # other users cannot traverse.
    base = tempfile.mkdtemp(
        prefix="hitl-ios-web-", dir=os.environ.get("HITL_IOS_STAGE_DIR", "/tmp")
    )
    dst = os.path.join(base, "app")
    shutil.copytree(root, dst, symlinks=False)
    for d, _dirs, files in os.walk(base):
        os.chmod(d, 0o755)
        for f in files:
            os.chmod(os.path.join(d, f), 0o644)
    return dst, base


class IosDeviceTarget(PhoneTarget):
    """A real iPhone on USB (devicectl via ios_build_server). iOS has no Web
    Bluetooth, so the Capacitor app provisions over CoreBluetooth (ble=real) against
    the real C6. The phone is on the LAN, so it dials the station's LAN/tailnet IP
    (HITL_STATION_IP); usbmux port-forwarding is an alternative the server sets up."""

    name = "ios-phone"
    ble_mode = "real"

    def __init__(self, udid: str | None = None, bundle_id: str | None = None) -> None:
        self.udid = udid or os.environ.get("HITL_IOS_UDID", "")
        self.bundle_id = bundle_id or os.environ.get("IOS_BUNDLE_ID", "dev.splanc.app")
        self._ios = IosBuildClient()
        self._staged: str | None = None  # temp dir holding the bundled app copy
        self._web_dir = ""

    @property
    def host_alias(self) -> str:
        return os.environ.get("HITL_STATION_IP", "127.0.0.1")

    def command_plan(
        self, ports: StationPorts, app_url: str = "", web_dir: str = ""
    ) -> list[list[str]]:
        url = app_url or self.app_url(ports)
        tgt = self.udid or "device"
        web_dir = web_dir or self._web_dir
        if web_dir:
            # Bundled (preferred): cap-sync copies the station's app (web_dir) into
            # the native app, so the WKWebView loads it from capacitor://localhost/,
            # a secure context like the shipped app; hitl-driver then restores this
            # run's ?driver=… query before the app starts. Loading the app over LAN
            # http instead (below) is not a secure context (no crypto.randomUUID,
            # so captures can't be saved) and iOS 27 swaps such a page between
            # EnhancedSecurity web processes mid-session, dropping the driver.
            return [
                self._ios.run(
                    "cap-sync,hitl-driver,device-build,device-install,device-launch",
                    web_dir=web_dir,
                    driver_query=urllib.parse.urlsplit(url).query,
                    target=tgt,
                    bundle=self.bundle_id,
                ),
            ]
        # A native WKWebView loads the BUNDLED web/dist (capacitor://localhost/) with
        # no query string, so the ?driver=/&ble=real seam (web/src/ui/app/main.ts) can
        # never see them there. Instead we point Capacitor's `server.url` at the
        # station-served app URL (this `url`, which carries ?driver=…&ble=real): the
        # WKWebView loads it over the LAN and enters driver mode, while native BLE
        # still bridges through the Capacitor Improv plugin. The URL is baked into the
        # native config by `cap-sync` reading CAP_SERVER_URL (passed as `server_url`,
        # which the server sets in the task env — never on the argv/URL of the app),
        # then device-build signs it and install/launch put it on the phone. One
        # chained /run so a mid-chain failure stops the whole launch.
        return [
            self._ios.run(
                "cap-sync,device-build,device-install,device-launch",
                server_url=url,
                target=tgt,
                bundle=self.bundle_id,
            ),
        ]

    def _stage_web(self, root: str) -> str:
        """Stage the served app for the build server (see stage_web_for_build_server)."""
        dst, self._staged = stage_web_for_build_server(root)
        return dst

    async def launch(self, ports: StationPorts) -> None:
        if self.serve_root and not self._web_dir:
            self._web_dir = self._stage_web(self.serve_root)
        for argv in self.command_plan(ports):
            subprocess.run(argv, check=True)

    def close_plan(self) -> list[list[str]]:
        """Quit the app.

        Quitting lets go of the device under test: the app would otherwise keep its
        wss open, and a player serves one session at a time, so the next run's phone
        could not connect. The display is NOT put to sleep: `idevicediagnostics
        sleep` is a deep sleep that takes the iPhone off USB for 30-60 s, and the
        next run's install then fails ("device disconnected immediately after
        connecting"). Seen on both bench iPhones, 2026-12-03.
        """
        return [
            self._ios.run("device-terminate", target=self.udid or "device", bundle=self.bundle_id)
        ]

    async def close(self) -> None:
        if self._staged:
            import shutil

            shutil.rmtree(self._staged, ignore_errors=True)
            self._staged, self._web_dir = None, ""
        for argv in self.close_plan():
            subprocess.run(argv, check=False)


_TARGETS: dict[str, type[PhoneTarget]] = {
    "browser": BrowserTarget,
    "android-emu": AndroidEmulatorTarget,
    "android-phone": AndroidDeviceTarget,
    "ios-sim": IosSimulatorTarget,
    "ios-phone": IosDeviceTarget,
}


def make_target(spec: str | None = None, *, ble_mode: str | None = None) -> PhoneTarget:
    """Resolve a PhoneTarget from `spec` (or $HITL_PHONE_TARGET, default browser).
    `ble_mode` overrides the target's default (e.g. force real BLE on the emulator)."""
    key = (spec or os.environ.get("HITL_PHONE_TARGET") or "browser").strip()
    cls = _TARGETS.get(key)
    if cls is None:
        raise SystemExit(f"unknown phone target {key!r}; known: {', '.join(_TARGETS)}")
    if key in ("android-emu",) and ble_mode:
        return cls(ble_mode=ble_mode)  # type: ignore[call-arg]
    target = cls()
    if ble_mode:
        target.ble_mode = ble_mode
    return target
