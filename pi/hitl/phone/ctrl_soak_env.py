"""The control-link soak, in-env: the real app on a real Android phone, hammering a
gateway lamp (and its mesh) for minutes per scenario while the topology and the phone's
state change under it, with every control-link drop recorded with full evidence.

Runs in the Mac bench's darwin session (hitl-rig-mac-2), where the phone's adb server,
its Chrome DevTools socket and every lamp's USB console are local, so every timestamp
is on one clock. ctrl_soak.py (the orchestrator) reserves the units, ships this
directory + the web app, starts this script over ssh, and fetches `--out` afterwards.

  setup      attach every lamp's console (ctrl_soak_dut), PROV each onto the bench AP
             and read its lease; the phone awake, on the AP, Chrome clean; the app
             served from this host (adb reverse) and opened in Chrome; the lamps saved
             in the app (its own storage keys) and each lamp's certificate trusted
             through Chrome's interstitial, as a user does once
  scenario   (ctrl_soak_plan) the topology built in the app (mesh created, members
             added or removed: real taps), then `duration_s` of hammering with the
             plan's events at their times; the link monitor watches every socket
  evidence   every drop/stall/failed recovery: the app console and socket log, logcat,
             a screenshot, and every lamp's serial ±window, under drops/<n>/

Writes events.jsonl (everything, one line each), results.json (per scenario: drops,
recoveries, latency, mesh delivery) and the per-drop evidence; ctrl_soak_taxonomy
turns those into the failure taxonomy.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time

import ctrl_soak_plan as plan_mod
from android_ble_provision import AndroidBleProvisioner
from ctrl_soak_cdp import Cdp, CdpError, LinkLog, list_targets, pick_app_page
from ctrl_soak_dut import DutConsole

CHROME = "com.android.chrome"
BROWSER = "com.android.chrome/com.google.android.apps.chrome.IntentDispatcher"
LEASE_RE = re.compile(
    r"(?:DHCP LEASE ACQUIRED.*?IP\s+|TCP LISTEN on\s+|PROV re-received.*?IP\s+)(\d{1,3}(?:\.\d{1,3}){3})"
)
# A drop: the control socket to the gateway closed, or the app's connection pill left
# "connected". A stall: the socket stays open but nothing comes back for this long
# while the phone is sending.
STALL_S = 3.0
# A phone- or harness-caused disconnect must come back on its own within this long
# after the cause ends (the phone is back / the lamp has booted), or it is a failure.
RECOVER_S = 45.0
EVIDENCE_PRE_S = 30.0
EVIDENCE_POST_S = 10.0


def log(msg: str) -> None:
    print(f"[ctrl-soak] {time.strftime('%H:%M:%S')} {msg}", flush=True)


class Events:
    """events.jsonl: one record per thing that happened, wall-clock stamped."""

    def __init__(self, path: str) -> None:
        self.f = open(path, "a", encoding="utf-8")
        self.lock = threading.Lock()

    def __call__(self, ev: str, **kw) -> dict:
        rec = {"t": round(time.time(), 3), "ev": ev, **kw}
        with self.lock:
            self.f.write(json.dumps(rec, default=str) + "\n")
            self.f.flush()
        return rec


# -- the phone ------------------------------------------------------------------------


class SoakPhone(AndroidBleProvisioner):
    """adb + DevTools on the reserved Android phone."""

    def __init__(self, serial: str, out: str, port: int) -> None:
        super().__init__(serial)
        self.out = out
        self.port = port
        self.origin = f"http://localhost:{port}"
        self.httpd: subprocess.Popen | None = None
        self.logcat: subprocess.Popen | None = None
        self.cdp: Cdp | None = None
        self.links: LinkLog | None = None
        self.devtools_port = 0

    def sh(self, *args: str, timeout: float = 30) -> str:
        return self._shell(*args, capture=True, timeout=timeout)

    def start_logcat(self) -> None:
        self._adb("logcat", "-c")
        f = open(os.path.join(self.out, "phone.logcat"), "a", encoding="utf-8")
        cmd = ["adb", "-s", self.serial, "logcat", "-v", "epoch", "-b", "main,system,events,crash"]
        self.logcat = subprocess.Popen(cmd, stdout=f, stderr=subprocess.STDOUT)

    def serve(self, web_dir: str) -> None:
        self.httpd = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "http.server",
                str(self.port),
                "--bind",
                "127.0.0.1",
                "-d",
                web_dir,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self._adb("reverse", f"tcp:{self.port}", f"tcp:{self.port}")

    def fresh_chrome(self) -> None:
        self._shell("am", "force-stop", CHROME)
        self._shell("pm", "clear", CHROME)

    def open_url(self, url: str) -> None:
        self._shell(
            "am", "start", "-n", BROWSER, "-a", "android.intent.action.VIEW", "-d", f"'{url}'"
        )

    def attach(self, links: LinkLog, timeout: float = 30.0) -> Cdp:
        """(Re)attach DevTools to the app's tab: after Chrome restarts, a new socket."""
        if self.cdp:
            self.cdp.close()
            self.cdp = None
        if not self.devtools_port:
            p = self._adb("forward", "tcp:0", "localabstract:chrome_devtools_remote", capture=True)
            self.devtools_port = int(p.strip())
        end = time.monotonic() + timeout
        last = ""
        while time.monotonic() < end:
            try:
                page = pick_app_page(list_targets(self.devtools_port), self.origin)
                if page:
                    self.cdp = Cdp(page["webSocketDebuggerUrl"], links)
                    self.cdp.enable_monitoring()
                    self.links = links
                    return self.cdp
                last = "no app tab"
            except Exception as e:  # noqa: BLE001  (Chrome still starting)
                last = repr(e)
                # The forward dies with Chrome's socket; make a new one.
                self._adb("forward", "--remove", f"tcp:{self.devtools_port}")
                p = self._adb(
                    "forward", "tcp:0", "localabstract:chrome_devtools_remote", capture=True
                )
                self.devtools_port = int(p.strip() or 0)
            time.sleep(1.0)
        raise RuntimeError(f"DevTools: could not attach to the app tab ({last})")

    def bring_chrome_back(self) -> None:
        """Back to Chrome's last tab (the app), as tapping Chrome's icon does: never a
        VIEW intent, which would open a SECOND app tab (two clients for one fixture)."""
        self._shell("am", "start", "-n", "com.android.chrome/com.google.android.apps.chrome.Main")

    def screen_png(self, path: str) -> None:
        """The whole phone screen (OS level: dialogs, Chrome UI, the lock screen)."""
        with open(path, "wb") as f:
            subprocess.run(
                ["adb", "-s", self.serial, "exec-out", "screencap", "-p"], stdout=f, timeout=30
            )

    def reverse(self, ports: list[int]) -> None:
        """Lamps reached through a tunnel ending on this host's localhost:<port>."""
        self.reversed = list(ports)
        for port in ports:
            self._adb("reverse", f"tcp:{port}", f"tcp:{port}")

    def close(self) -> None:
        for port in getattr(self, "reversed", []):
            self._adb("reverse", "--remove", f"tcp:{port}")
        if self.cdp:
            self.cdp.close()
        for p in (self.httpd, self.logcat):
            if p:
                p.terminate()
        self._adb("reverse", "--remove", f"tcp:{self.port}")
        if self.devtools_port:
            self._adb("forward", "--remove", f"tcp:{self.devtools_port}")


# -- the app, over DevTools ------------------------------------------------------------

# A visible element's centre (CSS px) by selector, scrolled into view first.
_RECT_JS = """((sel, i) => { const all = [...document.querySelectorAll(sel)].filter(e => {
  const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const e = all[i || 0]; if (!e) return null; e.scrollIntoView({block: 'center'});
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const covered = hit && hit !== e && !e.contains(hit) && !hit.contains(e)
    ? (hit.className || hit.tagName) + '' : '';
  return {x: r.left + r.width / 2, y: r.top + r.height / 2, x1: r.left, x2: r.right, covered,
          y1: r.top, y2: r.bottom, n: all.length,
          min: e.min, max: e.max, value: e.value, label: (e.getAttribute('aria-label') || '')}; })"""

# The page's controls, for exploring the UI and for failure screenshots' context.
_SURVEY_JS = """(() => { const vis = e => { const r = e.getBoundingClientRect();
  return r.width > 0 && r.height > 0; };
  const t = e => ((e.getAttribute('aria-label') || e.innerText || e.title || '') + '').trim().slice(0, 50);
  return { hash: location.hash, w: innerWidth, h: innerHeight,
    buttons: [...document.querySelectorAll('button,[role=button],[role=switch],a.tab,.tab')].filter(vis).map(e =>
      e.tagName.toLowerCase() + (e.className ? '.' + String(e.className).split(' ').join('.') : '')
      + ' :: ' + t(e)).slice(0, 80),
    ranges: [...document.querySelectorAll('input[type=range]')].filter(vis).map(e =>
      (e.closest('[class]') || e).className + ' :: ' + (e.getAttribute('aria-label') || '') + ' v=' + e.value),
    pill: (document.querySelector('.desktop-connection.k-pill, .k-pill[data-state]') || {}).textContent || '',
    text: document.body.innerText.slice(0, 1200) }; })()"""


class App:
    def __init__(self, phone: SoakPhone, events: Events) -> None:
        self.phone = phone
        self.ev = events

    @property
    def cdp(self) -> Cdp:
        assert self.phone.cdp
        return self.phone.cdp

    def eval(self, js: str, timeout: float = 15.0):
        return self.cdp.eval(js, timeout=timeout)

    def rect(self, sel: str, i: int = 0) -> dict | None:
        return self.eval(f"{_RECT_JS}({json.dumps(sel)}, {i})")

    def tap(self, sel: str, i: int = 0, timeout: float = 10.0) -> dict:
        end = time.monotonic() + timeout
        r = None
        while time.monotonic() < end:
            r = self.rect(sel, i)
            if r:
                break
            time.sleep(0.3)
        if not r:
            raise RuntimeError(f"tap: nothing visible matches {sel!r}")
        time.sleep(0.15)  # after the scroll
        r = self.rect(sel, i) or r
        if r.get("covered"):
            raise RuntimeError(f"tap: {sel!r} is covered by {r['covered']!r}")
        self.cdp.tap(r["x"], r["y"])
        time.sleep(0.3)
        return r

    def wait(self, sel: str, timeout: float = 15.0) -> dict:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            r = self.rect(sel)
            if r:
                return r
            time.sleep(0.3)
        raise RuntimeError(f"wait: {sel!r} never became visible ({timeout:.0f}s)")

    def visible(self, sel: str) -> bool:
        try:
            return bool(self.rect(sel))
        except CdpError:
            return False

    TABS = {"#/devices": "Devices", "#/effects": "Effects", "#/maps": "Maps"}

    def go(self, route: str) -> None:
        """Navigate, and check it took: the app can hold its route (an open sheet,
        a toast), in which case do what a user does and tap the tab."""
        self.eval(f"location.hash = {json.dumps(route)}")
        time.sleep(1.2)
        if (self.eval("location.hash") or "").startswith(route):
            return
        tab = self.TABS.get(route)
        if tab:
            r = self.eval(
                "((t) => { const b = [...document.querySelectorAll('button.tab')]"
                ".find(x => x.innerText.trim() === t); if (!b) return null;"
                " const r = b.getBoundingClientRect();"
                " return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })"
                f"({json.dumps(tab)})"
            )
            if r:
                self.cdp.tap(r["x"], r["y"])
                time.sleep(1.2)
        now = self.eval("location.hash") or ""
        if not now.startswith(route):
            raise RuntimeError(f"go: still on {now!r}, not {route!r}")

    def survey(self) -> dict:
        return self.eval(_SURVEY_JS) or {}

    def pill(self) -> str:
        """The connection pill: '<state> <text>' ('' if the page has none)."""
        return (
            self.eval(
                "(() => { const p = document.querySelector('.desktop-connection.k-pill') ||"
                " document.querySelector('.k-pill[data-state]');"
                " return p ? (p.dataset.state || '') + ' ' + p.textContent.trim() : ''; })()"
            )
            or ""
        )


class RemoteDut:
    """A lamp whose console this host can't reach (tunnelled P4 board): no serial,
    and harness actions on it are refused (plan those events out with --events)."""

    def __init__(self, label: str) -> None:
        self.label = label

    def mark(self) -> float:
        return time.time()

    def since(self, _mark: float) -> list:
        return []

    def window(self, _t0: float, _t1: float) -> list:
        return []

    def wait(self, *_a, **_k):
        return None

    def send(self, *_a, **_k) -> None:
        pass

    def reset(self) -> None:
        raise RuntimeError(f"{self.label}: remote lamp, no reset from here")

    def hard_off(self, _s: float) -> None:
        raise RuntimeError(f"{self.label}: remote lamp, no power cut from here")

    def park(self) -> None:
        pass

    def close(self) -> None:
        pass


# -- setup -----------------------------------------------------------------------------


def provision_lamps(
    duts: dict[str, DutConsole], ssid: str, psk: str, ev: Events, timeout: float
) -> dict[str, str]:
    """PROV every lamp onto the bench AP (in parallel) and read each lease."""
    ips: dict[str, str] = {}
    marks = {k: d.mark() for k, d in duts.items()}
    for k, d in duts.items():
        d.send(f"PROV {ssid} {psk}", secret=True)
    end = time.monotonic() + timeout
    while time.monotonic() < end and len(ips) < len(duts):
        for k, d in duts.items():
            if k in ips:
                continue
            for _t, s in d.since(marks[k]):
                m = LEASE_RE.search(s)
                if m:
                    ips[k] = m.group(1)
                    ev("lease", lamp=k, ip=ips[k])
                    log(f"{k}: leased {ips[k]}")
                    break
        time.sleep(0.5)
    missing = sorted(set(duts) - set(ips))
    if missing:
        why = []
        for k in missing:
            lines = [x for _t, x in duts[k].since(marks[k])]
            if any("AP deauth (reason=5)" in x for x in lines):
                # 802.11 reason 5: "AP unable to handle all associated STAs". The Mac's
                # CoreWLAN host-AP (hitl-rig-mac-2) takes 5 stations, and both bench
                # phones hold one each: at most 3 lamps fit next to them.
                why.append(f"{k}: the AP refused it (reason 5, station limit reached)")
        raise RuntimeError(
            f"no DHCP lease from {missing} within {timeout:.0f}s"
            + (f" ({'; '.join(why)})" if why else "")
        )
    return ips


def seed_devices_js(lamps: dict[str, str], active: str) -> str:
    """The app's saved devices (store/deviceStore.ts keys): one per lamp, its cert
    trusted before (`wssOkAt`), `active` the one the app connects to."""

    def rid(url: str) -> str:
        return "dev-" + re.sub(r"[^a-z0-9]+", "-", url, flags=re.IGNORECASE)

    devs = []
    for label, ip in lamps.items():
        url = f"wss://{ip}/ws"
        devs.append(
            {
                "id": rid(url),
                "wssUrl": url,
                "label": f"Lamp {label.upper()}",
                "bleMac": "",
                "named": False,
                "lastSeen": "2026-12-20T00:00:00Z",
                "wssOkAt": "2026-12-20T00:00:00Z",
            }
        )
    act = rid(f"wss://{lamps[active]}/ws")
    return (
        f"localStorage.setItem('ledmapper.devices', {json.dumps(json.dumps(devs))});"
        f"localStorage.setItem('ledmapper.activeDevice', {json.dumps(act)});"
        "localStorage.setItem('fxedit.autopush.v1', '0'); true"
    )


class Ctx:
    """What a scenario needs (ctrl_soak_runner)."""

    def __init__(self, out, ev, phone, app, duts, ips, plan_lamps) -> None:
        self.out, self.ev, self.phone, self.app = out, ev, phone, app
        self.duts, self.ips, self.plan_lamps = duts, ips, plan_lamps

    def app_rebind(self) -> None:  # App reads phone.cdp on every call
        pass


def run_plan(a, ev, phone, app, duts, ips, lamps, links) -> int:
    import ctrl_soak_runner as runner

    with open(a.plan) as f:
        scen = plan_mod.from_json(f.read())
    if a.only:
        keep = {int(x) for x in a.only.split(",")}
        scen = [s for s in scen if s.index in keep]
    plan_lamps = {k: plan_mod.Lamp(k, v["unit"], v["kind"]) for k, v in lamps.items()}
    ctx = Ctx(a.out, ev, phone, app, duts, ips, plan_lamps)
    ctx.members_off_ap = a.members_off_ap
    ctx.off_ap = set()
    ctx.ssid, ctx.psk = a.ssid, os.environ.get(a.pass_env, "")
    results = {"seed": a.seed, "lamps": lamps, "ips": ips, "scenarios": []}
    path = os.path.join(a.out, "results.json")
    for sc in scen:
        try:
            r = runner.run_scenario(ctx, sc)
        except Exception as e:  # noqa: BLE001  (a harness bug: record it, go on)
            import traceback

            traceback.print_exc()
            r = {
                "index": sc.index,
                "seed": sc.seed,
                "harness_error": repr(e)[:500],
                "incidents": [],
            }
        results["scenarios"].append(r)
        with open(path, "w") as f:
            json.dump(results, f, indent=1, default=str)
        runner.mesh_leave_all(ctx)
    fails = sum(
        1 for r in results["scenarios"] for i in r.get("incidents", []) if i["kind"] != "expected"
    )
    log(f"plan done: {len(results['scenarios'])} scenarios, {fails} failure incidents")
    return 1 if fails else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", required=True)
    ap.add_argument("--web", required=True, help="the built app (//web:dist)")
    ap.add_argument(
        "--lamps", required=True, help="label=unit@MAC/kind,... (gateway candidates first)"
    )
    ap.add_argument(
        "--park",
        default="",
        help="label=unit@MAC,...: lamps held in download mode (off the AP) for the run",
    )
    ap.add_argument(
        "--reverse", default="", help="ports to adb-reverse for tunnelled lamps (comma list)"
    )
    ap.add_argument("--phone-serial", default=os.environ.get("HITL_ANDROID_SERIAL", ""))
    ap.add_argument("--ssid", default=os.environ.get("HITL_ANDROID_WIFI_SSID", ""))
    ap.add_argument("--pass-env", default="HITL_ANDROID_WIFI_PASS")
    ap.add_argument("--port", type=int, default=8771)
    ap.add_argument("--plan", default="", help="plan.json (ctrl_soak_plan.to_json)")
    ap.add_argument("--only", default="", help="scenario indices to run (comma list)")
    ap.add_argument("--explore", action="store_true", help="setup, then survey the UI and exit")
    ap.add_argument(
        "--no-prov", action="store_true", help="lamps already on the AP: read IPs from --ips"
    )
    ap.add_argument("--ips", default="", help="label=ip,... with --no-prov")
    ap.add_argument("--seed", type=int, default=0, help="the pass seed (recorded)")
    ap.add_argument("--deadline", type=float, default=0.0, help="epoch: stop (cleanly) past it")
    ap.add_argument(
        "--members-off-ap",
        action="store_true",
        help="members leave the AP once in the mesh (only the gateway + phone hold AP slots)",
    )
    a = ap.parse_args(argv)
    # SIGTERM (the orchestrator stopping us) unwinds like an exception: the finally
    # blocks stop logcat, the http server and the adb forwards, and close the consoles.
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(SystemExit(143)))
    if a.deadline:
        stopper = threading.Timer(
            max(1.0, a.deadline - time.time()), lambda: os.kill(os.getpid(), signal.SIGTERM)
        )
        stopper.daemon = True
        stopper.start()
    os.makedirs(a.out, exist_ok=True)
    ev = Events(os.path.join(a.out, "events.jsonl"))
    psk = os.environ.get(a.pass_env, "")
    lamps = {}
    for part in a.lamps.split(","):
        label, rest = part.split("=", 1)
        unit, _, mk = rest.partition("@")
        mac, _, kind = mk.partition("/")
        lamps[label] = {"unit": unit, "mac": mac, "kind": kind or "c6"}
    ev("start", args={k: v for k, v in vars(a).items()}, lamps=lamps)

    # A "remote" lamp (mac = remote) is reached through a tunnel (its --ips entry is
    # localhost:<port>); its console is captured where the board is, not here.
    duts = {
        k: RemoteDut(k) if v["mac"] == "remote" else DutConsole(k, v["mac"], a.out).start()
        for k, v in lamps.items()
    }
    # Lamps that are not in the soak but sit on the same AP: a provisioned lamp rejoins
    # after its reservation ends, and the bench AP's station limit then turns one of
    # ours away. Park them (ROM download loop: radio off) and boot them again at the end.
    parked = {}
    for part in filter(None, a.park.split(",")):
        label, rest = part.split("=", 1)
        parked[label] = DutConsole(f"parked-{label}", rest.partition("@")[2], a.out).start()
    for k, d in parked.items():
        d.park()
        ev("parked", lamp=k)
        log(f"{k}: parked (download mode) for the run")
    phone = SoakPhone(a.phone_serial, a.out, a.port)
    try:
        if a.no_prov:
            ips = dict(p.split("=", 1) for p in a.ips.split(","))
        else:
            # A parked lamp's station slot frees only when the AP ages it out (~1-2 min
            # on the Mac host-AP); the lamps rejoin by themselves once it does.
            ips = provision_lamps(duts, a.ssid, psk, ev, 240.0 if parked else 90.0)
        with open(os.path.join(a.out, "ips.json"), "w") as f:
            json.dump(ips, f)
        phone.unlock()
        phone.start_logcat()
        ssid_now = phone.current_ssid()
        ev("phone", ssid=ssid_now)
        if ssid_now != a.ssid:
            log(f"phone on {ssid_now!r}, joining {a.ssid!r}")
            subprocess.run(
                [
                    sys.executable,
                    "ensure_phone_on_ap.py",
                    "--ensure",
                    "--ssid",
                    a.ssid,
                    "--wait",
                    "45",
                ],
                env=dict(
                    os.environ,
                    HITL_WIFI_PASS=psk,
                    ANDROID_SERIAL=a.phone_serial,
                    HITL_ANDROID_SERIAL=a.phone_serial,
                ),
                timeout=120,
            )
            if phone.current_ssid() != a.ssid:
                raise SystemExit(
                    f"[ctrl-soak] the phone is not on {a.ssid!r} (on {phone.current_ssid()!r})"
                )
        phone.fresh_chrome()
        phone.serve(a.web)
        if a.reverse:
            phone.reverse([int(x) for x in a.reverse.split(",")])
        first = next(iter(lamps))
        # Chrome's first-run walls cover everything after `pm clear`: get past them on
        # the first lamp's page, then trust every lamp's certificate, then open the app
        # (one app tab: a fixture takes one wss client, a second tab would take it over).
        phone.open_url(f"https://{ips[first]}/")
        time.sleep(4)
        phone.dismiss_chrome_first_run()
        for k, ip in ips.items():
            ok = phone.accept_cert(ip)
            ev("cert", lamp=k, ip=ip, ok=ok)
            log(f"{k}: cert {ip} {'trusted' if ok else 'NOT trusted'}")
        phone.open_url(f"{phone.origin}/index.html")
        time.sleep(5)
        phone.dismiss_chrome_first_run()
        links = LinkLog(os.path.join(a.out, "cdp.jsonl"))
        phone.attach(links)
        app = App(phone, ev)
        app.eval(seed_devices_js(ips, first))
        app.eval("location.reload(); true")
        time.sleep(6)
        phone.attach(links)
        if a.explore:
            for i in range(20):
                p = app.pill()
                log(f"pill: {p}")
                if p.startswith("connected"):
                    break
                time.sleep(1)
            surveys = {}

            def snap(name: str) -> None:
                time.sleep(1.5)
                surveys[name] = app.survey()
                app.cdp.screenshot(os.path.join(a.out, f"explore-{name}.png"))
                print(name, json.dumps(surveys[name], indent=1)[:3000], flush=True)

            snap("home")
            for name, step in (
                ("devices", lambda: app.go("#/devices")),
                ("device-row", lambda: app.tap("button.device-row")),
                (
                    "device-details",
                    lambda: app.tap(
                        "button[aria-label='Open device details'], button:has(> span)", 0
                    ),
                ),
                ("effects", lambda: app.go("#/effects")),
                ("effect-open", lambda: app.tap("button.library-card.map-row", 1)),
            ):
                try:
                    step()
                    snap(name)
                except Exception as e:  # noqa: BLE001
                    print(f"explore step {name}: {e}", flush=True)
            with open(os.path.join(a.out, "survey.json"), "w") as f:
                json.dump(surveys, f, indent=1)
            return 0
        return run_plan(a, ev, phone, app, duts, ips, lamps, links)
    finally:
        phone.close()
        for d in duts.values():
            d.close()
        for d in parked.values():
            d.reset()
            d.close()


if __name__ == "__main__":
    sys.exit(main())
