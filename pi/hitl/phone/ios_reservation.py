#!/usr/bin/env python3
"""Reservation-driven iOS journey runner — drive the Mac iOS bench from the container.

This is the hands-off entrypoint the container/CI uses: it RESERVES a free unit of
type `ios-phone` on any tagged rig (mac-mini's `ios-phone`, hitl-rig-mac-2's ios-16e
and ios-15, ...; see phone_pool.py), ships the phone-HITL harness + its data into the
reserved (scoped-SSH) session, and runs `phone_e2e` ON THE MAC. The Mac is where the
station must run: the real iPhone reaches the served app + driver WS over the LAN,
and the launchd `ios-build-server` (hitl-darwin.nix) builds/installs/launches the
Capacitor app there. So the container is the orchestrator; the Mac executes
host-natively. No human runs anything on the Mac.

Mirrors the rig lane's "ship the harness into the reservation and run it with the
session's python" pattern (pi/hitl/harness/provision.py), adapted for the darwin
runner (no container — a scoped `ssh hitl@mac` session with python3+websockets,
node/pnpm/cap, esptool, devicectl on PATH; see nix/hitl-darwin.nix).

    bazel run //pi/hitl/phone:ios_reservation -- --journeys smoke --ble-mode virtual
    bazel run //pi/hitl/phone:ios_reservation -- \
        --server http://hitl-rig-mac-2:8087 --unit ios-16e --journeys smoke   # pinned

Env markers the reserved session injects (per the catalog / darwin runner): the
iPhone UDID (HITL_IOS_UDID), the C6 adapter serial (HITL_ADAPTER_SERIAL) and the
signing keychain (HITL_SIGN_*, via the build server's env). Real device identifiers
stay OUT of this file — they come from the reservation, not the repo.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import sys
import tarfile
import tempfile

# Where the payload lands when no reservation dir is given (tests, by-hand runs).
# _run puts it under the reservation's own scratch dir (Reservation.tmp) instead: a
# Mac rig runs every reservation as one user on one /tmp, so two iPhones of one
# bench (hitl-rig-mac-2 has two) would otherwise unpack over each other's payload.
REMOTE_ROOT = "/tmp/hitl-ios"


def _runfile(rel: str) -> str | None:
    """Resolve a data dependency from runfiles (or the source tree when run directly)."""
    env = os.environ.get("HITL_" + rel.upper().replace("/", "_").replace(".", "_"))
    if env and os.path.exists(env):
        return env
    try:
        from python.runfiles import runfiles  # type: ignore

        p = runfiles.Create().Rlocation("_main/" + rel)
        if p and os.path.exists(p):
            return p
    except Exception:  # noqa: BLE001
        pass
    # Fallback: relative to this file's repo location.
    here = os.path.dirname(os.path.abspath(__file__))
    repo = os.path.abspath(os.path.join(here, "..", "..", ".."))
    cand = os.path.join(repo, rel)
    return cand if os.path.exists(cand) else None


# Payload manifest: (runfiles-relative source, arcname under REMOTE_ROOT). Everything
# here is OS-INDEPENDENT (python source, JSON, the JS/WASM web bundle, the ESP flash
# bundle), so a payload staged on linux runs unchanged on the Mac's python3.
def payload_manifest() -> list[tuple[str, str]]:
    return [
        # phone-HITL harness sources (the iOS lane's needs; stdlib + websockets only).
        ("pi/hitl/phone/phone_e2e.py", "phone_e2e.py"),
        ("pi/hitl/phone/driver_server.py", "driver_server.py"),
        ("pi/hitl/phone/journey_runner.py", "journey_runner.py"),
        ("pi/hitl/phone/phone_target.py", "phone_target.py"),
        ("pi/hitl/phone/launcher.py", "launcher.py"),
        ("pi/hitl/phone/journeys", "journeys"),
        # Dynamic C6 serial-port discovery (run in-session for flashing).
        ("pi/hitl/harness/serial_discovery.py", "serial_discovery.py"),
        # C6 console reader: the Improv-name readback (pins the phone to THIS board)
        # and the optional wired capture during a phone BLE provision.
        ("pi/hitl/phone/ios_serial_diag.py", "ios_serial_diag.py"),
        # UI automation (WebDriverAgent client): the allowlist watcher phone_target
        # runs during the journeys answers the app's permission prompts.
        ("pi/hitl/phone/ios_ui.py", "ios_ui.py"),
        # Describes the native part of the build server's checkout (see check_native).
        ("pi/hitl/phone/ios_native_check.py", "ios_native_check.py"),
        # The built web app + solver deployment the station serves, and the firmware
        # bundle for flashing the C6 (connect+ journeys).
        ("web/dist", "web/dist"),
        ("solver/solver_web", "solver"),
        (
            "firmware/player_app/esp32c6_netstack_flashbundle.tar",
            "firmware/esp32c6_netstack_flashbundle.tar",
        ),
    ]


# Payload entries the iOS lane can't run correctly without. A missing one is a BUILD
# `data` bug in whichever target staged the payload (seen: :ios_journeys lacked
# ios_serial_diag.py, so the Improv-name readback silently came back empty and the
# phone fell back to strongest-RSSI) — fail at staging instead of degrading on the Mac.
REQUIRED_ARCS = frozenset(
    {
        "phone_e2e.py",
        "driver_server.py",
        "journey_runner.py",
        "phone_target.py",
        "launcher.py",
        "journeys",
        "serial_discovery.py",
        "ios_serial_diag.py",
        "ios_ui.py",
        "ios_native_check.py",
        "web/dist",
    }
)


def stage_payload(
    dest_tar: str, resolve=_runfile, manifest=None, required=REQUIRED_ARCS
) -> list[str]:
    """Tar the payload into dest_tar. Returns the arcnames actually included (a
    missing optional artifact — e.g. the solver bundle — is skipped, not fatal; a
    missing `required` one raises). Directories are added recursively; scp can't
    recurse, so we ship one tar."""
    manifest = manifest if manifest is not None else payload_manifest()
    missing = [arc for rel, arc in manifest if arc in required and not resolve(rel)]
    if missing:
        raise SystemExit(f"[ios-res] payload is missing required runfiles: {', '.join(missing)}")
    included: list[str] = []
    # dereference: the payload is resolved from bazel runfiles, where the journey
    # JSONs (and other data) are SYMLINKS into the container's tree. Without following
    # them the tar carries dangling symlinks that don't exist on the Mac (seen live:
    # journeys/config.json -> FileNotFoundError). Follow them so real content ships.
    with tarfile.open(dest_tar, "w", dereference=True) as tar:
        for rel, arc in manifest:
            src = resolve(rel)
            if not src:
                continue
            tar.add(src, arcname=arc, recursive=True)
            included.append(arc)
    return included


def remote_run_cmd(
    station_ip_expr: str,
    journeys: str,
    ble_mode: str,
    build_port: int,
    ready_timeout: float,
    device_ws: str = "",
    wifi_ssid: str = "",
    wifi_pass: str = "",
    improv_name: str = "",
    extra: str = "",
    root: str = REMOTE_ROOT,
) -> str:
    """The shell command run in the reserved Mac session to launch phone_e2e.

    - HITL_STATION_IP is resolved ON THE MAC to its own LAN IP (the iPhone reaches
      the station there); `station_ip_expr` is a shell expression producing it.
    - IOS_BUILD_SERVER points at the loopback launchd ios-build-server.
    - HITL_WEB_DIST / HITL_SOLVER_WEB point phone_e2e at the shipped artifacts so it
      needs no bazel/runfiles on the Mac.
    - HITL_IOS_UDID rides in from the reservation env (not set here).
    - PATH is prepended with the nix system profile bin so `python3` resolves to the
      nix-darwin pyEnv (which has websockets, needed by driver_server) rather than the
      system /usr/bin/python3 that the reserved session's PATH lists first.
    """
    env = [
        "PATH=/run/current-system/sw/bin:$PATH",
        f'HITL_STATION_IP="$({station_ip_expr})"',
        f"IOS_BUILD_SERVER=http://127.0.0.1:{build_port}",
        f"HITL_WEB_DIST={root}/web/dist",
        f"HITL_SOLVER_WEB={root}/solver",
        f"HITL_UI_SHOTS={root}/ui-shots",
        f"PYTHONPATH={root}",
    ]
    args = [
        "python3",
        f"{root}/phone_e2e.py",
        "--phone-target",
        "ios-phone",
        "--journeys",
        journeys,
        "--ready-timeout",
        str(ready_timeout),
    ]
    if ble_mode:
        args += ["--ble-mode", ble_mode]
    if device_ws:
        args += ["--device-ws", device_ws]
    if wifi_ssid:
        args += ["--wifi-ssid", wifi_ssid]
    if wifi_pass:
        args += ["--wifi-pass", wifi_pass]
    if improv_name:
        args += ["--improv-name", improv_name]
    if extra:
        args += shlex.split(extra)
    quoted = " ".join(shlex.quote(a) if a not in env else a for a in args)
    return f"set -e; cd {root}; " + " ".join(env) + " " + quoted


# The station-IP probe: the iPhone must reach the station at an address ON ITS OWN
# Internet Sharing subnet, so try the bridge (bridge100 = 192.168.2.1) FIRST. That
# keeps phone->station intra-subnet, which is required once the NAT-isolation pf rules
# drop bench->off-subnet traffic (see pi/hitl/nix/hitl-darwin.nix). bridge100 only
# exists while Internet Sharing is up; otherwise fall through to the wired/Wi-Fi IPs.
# `ipconfig getifaddr bridge100` prints NOTHING even while bridge100 is up with
# 192.168.2.1 (seen on macOS 27), so read the bridge's address from ifconfig instead;
# the awk END exit status keeps the `||` fallthrough working when it has no inet.
STATION_IP_EXPR = " || ".join(
    ["ifconfig bridge100 2>/dev/null | awk '/inet /{print $2; f=1; exit} END{exit !f}'"]
    + [f"ipconfig getifaddr {i} 2>/dev/null" for i in ("en0", "en1", "en2")]
)


def resolve_improv_name(res, root: str = REMOTE_ROOT) -> str:
    """Read the reserved C6's CURRENT advertised BLE (Improv) name from its console.

    iOS/CoreBluetooth never exposes a peripheral's MAC — only an opaque per-app UUID —
    so on a bench with several Improv C6s in range the ONLY way to make the phone
    provision the RESERVED board (not a stray) is to pin the pick to its advertised
    name. That name is NOT fixed: other bench activity renames the shared board in NVS
    (seen churn "Led Widget ED4555" -> "HITL Test 96804"), so it must be read LIVE every
    run, never hardcoded.

    The netstack prints the name only in its boot banner (`[ble] advertising "<name>"
    as <mac>`). A bare monitor capture misses it whenever the board doesn't happen to
    reboot inside the window — so we FORCE a boot with an app-reset (RTS/EN pulse, boot
    held high) and then capture the banner. `--app-reset` (not `--reset`) is essential:
    the esptool-style reset can land the board in USB download mode, where it never
    advertises. Returns "" if the name can't be read."""
    cmd = (
        "export PATH=/run/current-system/sw/bin:$PATH; "
        f"python3 {root}/ios_serial_diag.py --monitor-only --app-reset "
        f'--serial "$HITL_ADAPTER_SERIAL" --fallback "$HITL_ESP_PORT" '
        "--warmup 3 --seconds 8"
    )
    r = res.ssh(cmd, capture=True, timeout=45)
    out = (r.stdout or "") + (r.stderr or "")
    # Take the LAST match: if the board rebooted more than once in the window, the most
    # recent banner reflects the current NVS name.
    matches = re.findall(r'advertising "([^"]+)"', out)
    if not matches:
        # Say WHY: a silent miss (e.g. the diag script missing from the payload) used to
        # look exactly like a board that just didn't print its banner.
        tail = "\n".join(out.strip().splitlines()[-8:])
        rc = getattr(r, "returncode", "?")
        print(f"[ios-res] no Improv banner in the C6 console (rc={rc}):\n{tail}", flush=True)
    return matches[-1] if matches else ""


def discover_c6_cmd(serial_env: str = "$HITL_ADAPTER_SERIAL", root: str = REMOTE_ROOT) -> str:
    """Command to resolve the reserved C6's serial port in-session (for flashing).

    Uses the nix pyEnv python (which has pyserial); the reserved session's bare
    `python3` is the system one on macOS and lacks it."""
    return (
        f"/run/current-system/sw/bin/python3 {root}/serial_discovery.py "
        f'--serial {serial_env} --fallback "$HITL_ESP_PORT"'
    )


# The shipped netstack flashbundle's fixed image layout (firmware/player_app
# flash.json): bootloader / partitions / boot_app0 / app.
_C6_IMAGES = [
    ("0x0", "esp32c6_bootloader.bin"),
    ("0x8000", "partitions_huge_app.bin"),
    ("0xe000", "boot_app0.bin"),
    ("0x10000", "esp32c6_netstack.bin"),
]


def flash_c6_cmd(port: str, root: str = REMOTE_ROOT) -> str:
    """Extract the shipped netstack flashbundle and flash the C6 at `port` with
    esptool, then hard-reset into the app. Host-native (no container / hitl-flash on
    the Mac), so we drive esptool directly against the discovered port."""
    fb = f"{root}/firmware"
    imgs = " ".join(f"{off} x/{f}" for off, f in _C6_IMAGES)
    return (
        "set -e; export PATH=/run/current-system/sw/bin:$PATH; "
        f"cd {fb}; rm -rf x; mkdir x; "
        "tar xf esp32c6_netstack_flashbundle.tar -C x; "
        f"esptool.py --chip esp32c6 --port {shlex.quote(port)} --baud 460800 "
        # The bench C6 is a native USB-Serial-JTAG board: say so, rather than rely on
        # esptool's port auto-detection (wrong whenever the OS's port metadata is).
        "--before usb_reset --after hard_reset write_flash "
        f"--flash_mode keep --flash_freq keep --flash_size keep {imgs}"
    )


def fetch_ui_shots(res, root: str, dest: str = "") -> list[str]:
    """Copy back the screenshots the UI watcher took of unknown system prompts, so a
    permission regression is visible from the container/CI, not only on the Mac."""
    import base64

    dest = (
        dest
        or os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
        or tempfile.mkdtemp(prefix="ios-ui-shots-")
    )
    r = res.ssh(
        f'cd {root}/ui-shots 2>/dev/null && for f in *.png; do [ -f "$f" ] && '
        'printf "%s " "$f" && base64 < "$f" | tr -d "\\n" && echo; done; true',
        capture=True,
        timeout=120,
    )
    got = []
    for line in (r.stdout or "").splitlines():
        name, _, b64 = line.partition(" ")
        if not name.endswith(".png") or "/" in name or not b64:
            continue
        path = os.path.join(dest, name)
        with open(path, "wb") as f:
            f.write(base64.b64decode(b64))
        got.append(path)
        print(f"[ui-watch] unknown-prompt screenshot -> {path}", flush=True)
    return got


# The host's DUT TX attenuation (hitl-darwin.nix dutTxAttenDb, default 20 dB): the
# Mac's counterpart of the Linux rigs' /run/hitl/dut/txatten-db that hitl-flash reads.
TXATTEN_FILE = "/etc/hitl/dut-txatten-db"

# Send "WIFI TXATTEN <dB>" once a second until the app answers "[wifi] TXATTEN <dB>
# dB" (the console parses lines only once the netstack loop runs, and the native-USB
# C6 re-enumerates after the post-flash reset). Same exchange as container.nix's
# hitl-flash apply_txatten; argv = port, dB. Exit 0 applied, 2 firmware without the
# command, 1 no confirmation.
_TXATTEN_PY = r"""
import re, sys, time, serial
port, att = sys.argv[1], int(sys.argv[2])
want = ("[wifi] TXATTEN %d dB" % att).encode()
end = time.time() + 30
ser, buf, last = None, b"", 0.0
while time.time() < end:
    if ser is None:
        try:
            ser = serial.Serial(port, 115200, timeout=0.2); ser.dtr = False; ser.rts = False
        except Exception:
            time.sleep(0.2); continue
    try:
        if time.time() - last >= 1.0:
            ser.write(b"WIFI TXATTEN %d\n" % att); last = time.time()
        buf = (buf + ser.read(4096))[-8192:]
    except Exception:
        try: ser.close()
        except Exception: pass
        ser = None; time.sleep(0.2); continue
    if want in buf:
        print("DUT TX attenuation %d dB applied" % att); sys.exit(0)
    if b"[wifi] TXATTEN unsupported" in buf:
        print("this build has no radio of its own; TXATTEN unsupported"); sys.exit(2)
    if re.search(rb"WIFI SCANMISS <n>\r?\n", buf):
        print("this firmware has no WIFI TXATTEN; full power"); sys.exit(2)
print("WARNING: DUT did not confirm TX attenuation %d dB" % att); sys.exit(1)
"""


def txatten_cmd(port: str, file: str = TXATTEN_FILE) -> str:
    """Shell command that applies the host's DUT TX attenuation to the freshly flashed
    C6 at `port`: a no-op (prints why) when the file is absent, empty or 0."""
    return (
        "export PATH=/run/current-system/sw/bin:$PATH; "
        f'att="$(cat {shlex.quote(file)} 2>/dev/null | tr -cd 0-9)"; '
        'if [ -z "$att" ] || [ "$att" -eq 0 ]; then echo "no DUT TX attenuation set"; exit 0; fi; '
        '[ "$att" -gt 25 ] && att=25; '
        f'python3 -c {shlex.quote(_TXATTEN_PY)} {shlex.quote(port)} "$att"'
    )


def _native_source(rel: str) -> str | None:
    """A path below web/ of the commit under test. A plugin comes as its package's `pkg`
    directory under bazel, from the source tree otherwise."""
    if rel.startswith("native-plugins/"):
        return _runfile(f"web/{rel}/pkg") or _runfile(f"web/{rel}")
    return _runfile(f"web/{rel}")


def web_commit() -> str:
    """The commit the web part says it was built from (web/dist/build-info.json)."""
    path = _runfile("web/dist")
    try:
        with open(os.path.join(path or "", "build-info.json"), encoding="utf-8") as f:
            return str(json.load(f).get("gitCommit") or "unknown")
    except (OSError, ValueError):
        return "unknown"


def check_native(res, build_port: int, root: str = REMOTE_ROOT) -> None:
    """Stop when the Mac would build the native part from other files than the commit
    under test has. Before the C6 is flashed and the phone touched."""
    import ios_native_check

    with open(_native_source("package.json") or "", encoding="utf-8") as f:
        dirs = ios_native_check.plugins(json.load(f)).values()
    unshipped = [d for d in dirs if not _native_source(f"native-plugins/{d}")]
    if unshipped:
        raise SystemExit(f"[ios-native] add to //web:ios_native_src: {', '.join(unshipped)}")
    want = ios_native_check.native_part(_native_source)
    r = res.ssh(
        "export PATH=/run/current-system/sw/bin:$PATH; "
        f"python3 {root}/ios_native_check.py --build-server http://127.0.0.1:{build_port}",
        capture=True,
        timeout=60,
    )
    if r.returncode != 0:
        raise SystemExit(
            f"[ios-native] couldn't read the build machine's checkout: {(r.stderr or '')[-500:]}"
        )
    report = json.loads(r.stdout)
    commit = web_commit()
    print(f"[ios-native] web part: {commit}; native part: {report['commit']}", flush=True)
    problem = ios_native_check.verdict(commit, want, report)
    if problem:
        raise SystemExit(problem)
    print("[ios-native] the native files of both are the same", flush=True)


def needs_wifi(ble_mode: str, journeys: str, wifi_ssid: str) -> bool:
    """Whether the run needs the reserved rig to name a Wi-Fi network: real BLE
    provisions the real C6 (smoke included), so it needs one unless the caller
    passed --wifi-ssid."""
    return ble_mode == "real" and bool(journeys) and not wifi_ssid


def _run(args: argparse.Namespace) -> int:
    import phone_pool  # noqa: E402

    kwargs = phone_pool.reservation_kwargs(
        phone_pool.IOS, dict(os.environ), server=args.server, unit=args.unit, owner=args.owner
    )
    res, _facts = phone_pool.acquire(
        phone_pool.IOS,
        kwargs,
        needs_wifi=needs_wifi(args.ble_mode, args.journeys, args.wifi_ssid),
        ssid=args.wifi_ssid,
    )
    try:
        root = res.tmp + "/ios"
        # 1. Stage + ship the payload as one tar, unpack on the Mac.
        with tempfile.TemporaryDirectory() as td:
            tarpath = os.path.join(td, "hitl-ios-payload.tar")
            included = stage_payload(tarpath)
            print(f"[ios-res] payload: {', '.join(included)}", flush=True)
            # chmod +w before removing: the payload's web/dist + solver come from
            # read-only bazel runfiles, so a prior run's extracted tree has read-only
            # DIRS that a plain `rm -rf` can't clear ("Can't unlink … Permission
            # denied") — leaving stale files the next tar can't overwrite. Make it
            # writable first, and again after extraction so the next run can clean it.
            res.ssh(f"chmod -R u+w {root} 2>/dev/null; rm -rf {root}; mkdir -p {root}")
            res.scp_to([tarpath], root + "/")
            res.ssh(
                f"cd {root} && tar xf hitl-ios-payload.tar && "
                f"rm -f hitl-ios-payload.tar && chmod -R u+w {root}"
            )

        # 1b. Both parts of the app must come from the same source.
        check_native(res, args.build_port, root)

        # 2. Confirm the C6 is discoverable dynamically (informational for smoke;
        #    required for connect+). Never fatal for the device-free smoke lane.
        c6 = res.ssh(discover_c6_cmd(root=root), capture=True, timeout=60)
        port = (c6.stdout or "").strip()
        if port:
            print(f"[ios-res] C6 serial port (dynamic): {port}", flush=True)
        else:
            print(
                f"[ios-res] C6 port not resolved: {(c6.stderr or '').strip()}",
                flush=True,
            )

        # 3. Optionally flash the C6 with the netstack firmware (connect+ journeys need
        #    a booted, Improv-advertising DUT the phone provisions over BLE).
        if args.flash_c6:
            if not port:
                raise SystemExit("--flash-c6: C6 serial port not resolved")
            print(f"[ios-res] flashing C6 netstack firmware on {port} …", flush=True)
            fc = res.ssh(flash_c6_cmd(port, root), capture=True, timeout=300)
            print((fc.stdout or "")[-1500:], flush=True)
            if fc.returncode != 0:
                print((fc.stderr or "")[-1500:], flush=True)
                raise SystemExit(f"C6 flash failed (rc {fc.returncode})")
            # 3+. The host's DUT TX attenuation (every bench DUT runs below full power;
            #     a flash can leave the app at its default). Never fatal: a firmware
            #     without the command, or no confirmation, only warns.
            ta = res.ssh(txatten_cmd(port), capture=True, timeout=60)
            print(
                f"[ios-res] txatten: {((ta.stdout or '') + (ta.stderr or '')).strip()}", flush=True
            )

        # 3'. A fixture unit (the `+coil` units on hitl-rig-mac-2 carry
        #     HITL_FIXTURE_IMAGE): the fixture board is also a plain pool unit, so any C6
        #     test may have reflashed it. Write its full-flash image back and wait for
        #     its player socket before the journeys dial it. A no-op for other units.
        import fixture_restore  # noqa: E402

        fixture_restore.restore_fixture(
            res, args.device_ws, log=lambda s: print(f"[ios-res] {s}", flush=True)
        )

        # 3a. Resolve the reserved C6's advertised Improv name so the phone pins its BLE
        #     pick to OUR board (not a stray C6 on the shared bench). Real-BLE only —
        #     including smoke, which provisions the REAL C6 in real mode.
        improv_name = args.improv_name
        if not improv_name and args.ble_mode == "real":
            improv_name = resolve_improv_name(res, root)
            print(f"[ios-res] reserved C6 Improv name: {improv_name!r}", flush=True)
            if not improv_name:
                print(
                    "[ios-res] WARN: could not read the C6's Improv name; the phone will "
                    "fall back to strongest-RSSI (stray-board risk on a shared bench)",
                    flush=True,
                )

        # 3b. Optionally start a background serial monitor so we can watch what the C6
        #     does on its console DURING the phone's BLE provision (BLE/WiFi coex
        #     diagnosis: does it associate then get knocked off, or never associate?).
        #     It holds the USB-serial port + captures to a file we fetch after the run.
        monitor_log = root + "/serial_monitor.log"
        if args.serial_monitor > 0:
            mon = (
                "export PATH=/run/current-system/sw/bin:$PATH; "
                f"( nohup python3 {root}/ios_serial_diag.py --monitor-only "
                f'--serial "$HITL_ADAPTER_SERIAL" --fallback "$HITL_ESP_PORT" '
                f"--warmup 2 --seconds {args.serial_monitor:g} "
                f"> {monitor_log} 2>&1 < /dev/null & ) ; echo monitor-started"
            )
            r = res.ssh(mon, capture=True, timeout=30)
            print(f"[ios-res] serial monitor: {(r.stdout or '').strip()}", flush=True)

        # 4. Run phone_e2e on the Mac (streams output back to the container).
        cmd = remote_run_cmd(
            STATION_IP_EXPR,
            journeys=args.journeys,
            ble_mode=args.ble_mode,
            build_port=args.build_port,
            ready_timeout=args.ready_timeout,
            device_ws=args.device_ws,
            wifi_ssid=args.wifi_ssid,
            wifi_pass=args.wifi_pass,
            improv_name=improv_name,
            extra=f"--app-query {shlex.quote(args.app_query)}" if args.app_query else "",
            root=root,
        )
        print(f"[ios-res] running on the Mac:\n  {cmd}", flush=True)
        cp = res.ssh(cmd, capture=False, timeout=args.timeout)
        fetch_ui_shots(res, root)

        # 4b. Retrieve the concurrent serial capture (if any) for the coex diagnosis.
        if args.serial_monitor > 0:
            # Stop the capture first: it runs for a fixed --serial-monitor window and,
            # left behind, holds the C6's port past the reservation — the NEXT run's
            # flash then fails ("device reports readiness to read but returned no data").
            log = res.ssh(
                f"pkill -f {root}/ios_serial_diag.py; sleep 1; cat {monitor_log} 2>/dev/null",
                capture=True,
                timeout=30,
            )
            print("[ios-res] ===== C6 serial during BLE provision =====", flush=True)
            sys.stdout.write(log.stdout or "")
            print("[ios-res] ===== end serial capture =====", flush=True)
        return cp.returncode
    finally:
        res.release()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--server",
        default="",
        help="pin one daemon, e.g. http://hitl-rig-mac-2:8087 (else $HITL_IOS_SERVER / "
        "$HITL_SERVER; unset = any tagged rig with a free ios-phone unit)",
    )
    ap.add_argument(
        "--unit",
        default="",
        help="pin a unit by name, e.g. ios-16e or ios-16e+coil on hitl-rig-mac-2 (else "
        "$HITL_IOS_UNIT / $HITL_DEVICE; unset = any unit of type ios-phone)",
    )
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument(
        "--app-query",
        default="",
        help="extra app URL params for the capture levers, e.g. 'stride=6&bitms=140'",
    )
    ap.add_argument("--journeys", default="smoke", help="comma list (default: smoke)")
    ap.add_argument("--ble-mode", default="", choices=["", "virtual", "real"])
    ap.add_argument("--device-ws", default="", help="C6 wss URL for connect+ journeys")
    ap.add_argument(
        "--flash-c6",
        action="store_true",
        help="flash the reserved C6 with the netstack firmware before the run (connect+)",
    )
    ap.add_argument(
        "--wifi-ssid",
        default="",
        help="AP SSID the phone provisions the C6 onto over BLE (connect+). OPTIONAL and "
        "discouraged: prefer the host-managed reservation env (HITL_WIFI_SSID/"
        "HITL_WIFI_PASS via ~/.ssh/environment on the Mac) so no cred rides the CLI",
    )
    ap.add_argument(
        "--wifi-pass",
        default="",
        help="AP password for --wifi-ssid (else HITL_WIFI_PASS in the reservation env)",
    )
    ap.add_argument(
        "--improv-name",
        default="",
        help="pin the phone's Improv pick to this advertised BLE name (else auto-read "
        "from the reserved C6's serial for real-BLE journeys)",
    )
    ap.add_argument(
        "--build-port", type=int, default=8099, help="loopback ios-build-server port on the Mac"
    )
    ap.add_argument("--ready-timeout", type=float, default=120.0)
    ap.add_argument(
        "--serial-monitor",
        type=float,
        default=0.0,
        metavar="SECONDS",
        help="capture the C6 serial console (via ios_serial_diag --monitor-only) in the "
        "background for SECONDS during the run — watch the DUT during a phone BLE provision "
        "(BLE/WiFi coex diagnosis). 0 = off.",
    )
    ap.add_argument("--timeout", type=float, default=1800.0, help="overall remote run timeout")
    args = ap.parse_args(argv)
    return _run(args)


if __name__ == "__main__":
    sys.exit(main())
