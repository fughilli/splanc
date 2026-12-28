#!/usr/bin/env python3
"""iPhone UI automation for the Mac phone benches: tap any system UI, no human.

Real iPhones raise system UI that no app API can answer: permission prompts
(Bluetooth, Local Network, notifications), Settings screens (Wi-Fi), and so on. iOS
has no MDM payload that pre-grants Bluetooth or Local Network permission, so only
UI automation can clear them. This module drives the phone through XCUITest, which
can see and tap the SpringBoard (home screen + system alerts) and any app.

The XCUITest runner is Appium's open-source WebDriverAgent (WDA), pinned to a
release and signed with the bench's own development team. It runs on the phone
under `xcodebuild test-without-building` and serves an HTTP API on port 8100. The
Mac reaches it at the phone's CoreDevice tunnel address (`devicectl device info
details` -> tunnelIPAddress, an IPv6 on a utun interface), so no port forward or
Wi-Fi is needed.

Two halves:

* Runner management (`runner-build`, `runner-start`, `runner-stop`): must run as
  the bench's build user (Xcode, signing keychain, CoreDevice pairing). The launchd
  ios-build-server runs them as its `ui-runner` / `ui-runner-stop` tasks, so a
  reservation session (the `hitl` user) gets a runner without any signing access.
* The client (everything else): plain HTTP to WDA, stdlib only, so it runs in the
  reservation session, by hand as the build user, or from phone_e2e.

    ios_ui.py --udid <UDID> status
    ios_ui.py --udid <UDID> screenshot -o phone.png
    ios_ui.py --udid <UDID> tree -o tree.txt
    ios_ui.py --udid <UDID> tap --label "Wi-Fi"        # or: tap --xy 120,640
    ios_ui.py --udid <UDID> alert                      # show the alert + buttons
    ios_ui.py --udid <UDID> alert --press "Don't Allow"
    ios_ui.py --udid <UDID> alerts-clear               # answer pending alerts (allowlist)
    ios_ui.py --udid <UDID> launch com.apple.Preferences
    ios_ui.py --udid <UDID> terminate dev.splanc.app
    ios_ui.py --udid <UDID> wifi-status
    ios_ui.py --udid <UDID> wifi-join --ssid mac-mini-hitl   # PSK from $HITL_WIFI_PASS
    ios_ui.py --udid <UDID> wifi-join --ssid S --private-address-off
    ios_ui.py --udid <UDID> wifi-forget --ssid mac-mini-hitl
    ios_ui.py --udid <UDID> watch --seconds 600         # the allowlist watcher

`--udid` defaults to $HITL_IOS_UDID (set in a reserved phone unit's session). The
runner is located through $IOS_BUILD_SERVER when set (a reservation session), else
started locally (the build user by hand). `--url` skips both.

The allowlist watcher (AlertWatcher) is what the iOS journeys run alongside the app:
it answers ONLY the known prompts in ALERT_RULES and, for anything else, saves a
screenshot and fails the run, so a new or changed permission prompt is visible
instead of silently breaking a journey.
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import dataclasses
import glob
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

# --------------------------------------------------------------------------- #
# The pinned runner
# --------------------------------------------------------------------------- #
WDA_TAG = "v16.15.3"
WDA_SHA256 = "a232b9faaa47e33d5348dea362910a772ebf6f3b405d2a680ba9d488e30266e5"
WDA_URL = f"https://github.com/appium/WebDriverAgent/archive/refs/tags/{WDA_TAG}.tar.gz"
# Automatic signing needs a bundle id the team owns; WDA's own com.facebook.* is not.
WDA_BUNDLE_ID = "dev.splanc.wda.runner"
WDA_PORT = 8100
CACHE = os.path.expanduser(os.environ.get("HITL_WDA_CACHE", "~/Library/Caches/splanc-wda"))
# The build server sources this; by hand the build user's copy is read the same way.
SIGN_ENV_FILES = ("~/.config/hitl/ios-build.env", "/var/lib/hitl/ios-build.env")
DEFAULT_APP = "dev.splanc.app"
UDID_RE = re.compile(r"^(?:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9A-Fa-f]{40})$")
# iOS refuses to start an XCUITest session until UI Automation is enabled on the
# phone (Settings > Developer > Enable UI Automation), which asks for the passcode.
AUTOMATION_HINT = (
    "iOS did not let the UI-automation runner start. On the phone: Settings > "
    "Developer > Enable UI Automation (asks for the passcode once). If the phone has a "
    "passcode, a 'Passcode/Touch ID for XCTest' prompt appears instead and times out."
)


def log(msg: str) -> None:
    print(msg, flush=True)


# --------------------------------------------------------------------------- #
# Runner management (build user only)
# --------------------------------------------------------------------------- #
def _devicectl_json(*args: str) -> dict:
    with tempfile.NamedTemporaryFile(suffix=".json") as f:
        subprocess.run(
            ["xcrun", "devicectl", *args, "-q", "-j", f.name],
            check=True,
            stdout=subprocess.DEVNULL,
            timeout=60,
        )
        return json.load(open(f.name))["result"]


def tunnel_ip(udid: str) -> str:
    """The phone's CoreDevice tunnel IPv6 (reachable from the Mac while it is paired
    over USB or Wi-Fi). WDA listens there."""
    r = _devicectl_json("device", "info", "details", "--device", udid)
    ip = (r.get("connectionProperties") or {}).get("tunnelIPAddress") or ""
    if not ip:
        raise SystemExit(f"[ui-runner] {udid}: no CoreDevice tunnel (is the phone attached?)")
    return ip


def wda_url_for(ip: str) -> str:
    return f"http://[{ip}]:{WDA_PORT}" if ":" in ip else f"http://{ip}:{WDA_PORT}"


def _load_sign_env() -> dict:
    """HITL_SIGN_* / HITL_ASC_* from the process env (the build server's), else from
    the first readable env file. Values are never printed."""
    env = dict(os.environ)
    if env.get("HITL_SIGN_TEAM"):
        return env
    for p in SIGN_ENV_FILES:
        p = os.path.expanduser(p)
        try:
            text = open(p).read()
        except OSError:
            continue
        for line in text.splitlines():
            m = re.match(r"^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$", line)
            if m:
                env.setdefault(m.group(1), m.group(2).strip().strip("'\""))
        break
    return env


def _src_dir() -> str:
    return os.path.join(CACHE, f"WebDriverAgent-{WDA_TAG}")


def fetch_source() -> str:
    """Download the pinned WDA release once (sha256-checked) into the cache."""
    src = _src_dir()
    if os.path.isdir(src):
        return src
    os.makedirs(CACHE, exist_ok=True)
    tgz = os.path.join(CACHE, f"wda-{WDA_TAG}.tar.gz")
    log(f"[ui-runner] fetching WebDriverAgent {WDA_TAG}")
    with urllib.request.urlopen(WDA_URL, timeout=120) as r, open(tgz, "wb") as f:
        shutil.copyfileobj(r, f)
    digest = hashlib.sha256(open(tgz, "rb").read()).hexdigest()
    if digest != WDA_SHA256:
        os.unlink(tgz)
        raise SystemExit(f"[ui-runner] WDA tarball sha256 {digest} != pinned {WDA_SHA256}")
    tmp = tempfile.mkdtemp(dir=CACHE)
    subprocess.run(["tar", "xzf", tgz, "-C", tmp], check=True)
    (inner,) = os.listdir(tmp)
    os.rename(os.path.join(tmp, inner), src)
    os.rmdir(tmp)
    os.unlink(tgz)
    return src


def _xctestrun() -> str | None:
    runs = sorted(glob.glob(os.path.join(CACHE, "dd", "Build", "Products", "*.xctestrun")))
    return runs[-1] if runs else None


def _stamp_path() -> str:
    return os.path.join(CACHE, "built-for.json")


def _built_for() -> dict:
    try:
        return json.load(open(_stamp_path()))
    except (OSError, ValueError):
        return {}


@contextlib.contextmanager
def _cache_lock():
    """One build at a time (two phones of a bench share the cache)."""
    import fcntl

    os.makedirs(CACHE, exist_ok=True)
    with open(os.path.join(CACHE, ".lock"), "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def build_runner(udid: str, force: bool = False) -> str:
    """build-for-testing, signed with the bench team, destination = this phone (so
    automatic signing registers it and its profile includes it). Rebuilt when the
    pin changes or a phone it was not built for asks."""
    with _cache_lock():
        stamp = _built_for()
        xr = _xctestrun()
        if not force and xr and stamp.get("tag") == WDA_TAG and udid in stamp.get("udids", []):
            return xr
        src = fetch_source()
        env = _load_sign_env()
        if env.get("HITL_SIGN_KEYCHAIN") and env.get("HITL_SIGN_KEYCHAIN_PASS"):
            kc, pw = env["HITL_SIGN_KEYCHAIN"], env["HITL_SIGN_KEYCHAIN_PASS"]
            subprocess.run(["security", "unlock-keychain", "-p", pw, kc], check=True)
            subprocess.run(
                [
                    "security",
                    "list-keychains",
                    "-d",
                    "user",
                    "-s",
                    kc,
                    os.path.expanduser("~/Library/Keychains/login.keychain-db"),
                ],
                check=True,
            )
            subprocess.run(
                ["security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-s"]
                + ["-k", pw, kc],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        argv = [
            "xcodebuild",
            "build-for-testing",
            "-project",
            "WebDriverAgent.xcodeproj",
            "-scheme",
            "WebDriverAgentRunner",
            "-destination",
            f"id={udid}",
            "-derivedDataPath",
            os.path.join(CACHE, "dd"),
            "-allowProvisioningUpdates",
            "-allowProvisioningDeviceRegistration",
        ]
        if all(env.get(k) for k in ("HITL_ASC_KEY_PATH", "HITL_ASC_KEY_ID", "HITL_ASC_ISSUER_ID")):
            argv += [
                "-authenticationKeyPath",
                env["HITL_ASC_KEY_PATH"],
                "-authenticationKeyID",
                env["HITL_ASC_KEY_ID"],
                "-authenticationKeyIssuerID",
                env["HITL_ASC_ISSUER_ID"],
            ]
        if env.get("HITL_SIGN_TEAM"):
            argv.append(f"DEVELOPMENT_TEAM={env['HITL_SIGN_TEAM']}")
        argv += ["CODE_SIGN_STYLE=Automatic", f"PRODUCT_BUNDLE_IDENTIFIER={WDA_BUNDLE_ID}"]
        log(f"[ui-runner] building WDA {WDA_TAG} for {udid} (signed, {WDA_BUNDLE_ID})")
        p = subprocess.run(argv, cwd=src, capture_output=True, text=True)
        if p.returncode != 0:
            sys.stdout.write("\n".join((p.stdout + p.stderr).splitlines()[-40:]) + "\n")
            raise SystemExit(f"[ui-runner] WDA build failed (rc {p.returncode})")
        udids = sorted(set(stamp.get("udids", []) if stamp.get("tag") == WDA_TAG else []) | {udid})
        json.dump({"tag": WDA_TAG, "udids": udids}, open(_stamp_path(), "w"))
        xr = _xctestrun()
        if not xr:
            raise SystemExit("[ui-runner] build produced no .xctestrun")
        return xr


def _run_paths(udid: str) -> tuple[str, str]:
    d = os.path.join(CACHE, "run")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{udid}.pid"), os.path.join(d, f"{udid}.log")


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except (OSError, ValueError):
        return False


def _read_pid(pidfile: str) -> int:
    try:
        return int(open(pidfile).read().strip())
    except (OSError, ValueError):
        return 0


def _wda_up(url: str, timeout: float = 3.0) -> bool:
    try:
        with urllib.request.urlopen(url + "/status", timeout=timeout) as r:
            return json.load(r).get("value", {}).get("ready", True) is not False
    except Exception:  # noqa: BLE001
        return False


# Lines in the xcodebuild log that mean the runner can never come up this time.
_RUNNER_FATAL = (
    "Timed out while enabling automation mode",
    "TEST EXECUTE FAILED",
    "Testing failed",
    "The test runner failed",
)


def start_runner(udid: str, timeout: float = 120.0) -> str:
    """Start (or reuse) WDA on `udid`; returns its URL. Idempotent."""
    if not UDID_RE.match(udid):
        raise SystemExit(f"[ui-runner] not a device UDID: {udid!r}")
    url = wda_url_for(tunnel_ip(udid))
    pidfile, logfile = _run_paths(udid)
    pid = _read_pid(pidfile)
    if pid and _pid_alive(pid) and _wda_up(url):
        log(f"[ui-runner] url={url} (already running, pid {pid})")
        return url
    if pid and _pid_alive(pid):
        stop_runner(udid)  # a wedged runner: start over
    xr = build_runner(udid)
    lf = open(logfile, "w")
    p = subprocess.Popen(
        ["xcodebuild", "test-without-building", "-xctestrun", xr, "-destination", f"id={udid}"],
        stdin=subprocess.DEVNULL,
        stdout=lf,
        stderr=subprocess.STDOUT,
        start_new_session=True,  # outlives this task; stopped via runner-stop
    )
    open(pidfile, "w").write(str(p.pid))
    log(f"[ui-runner] started WDA on {udid} (pid {p.pid}, log {logfile})")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if _wda_up(url):
            log(f"[ui-runner] url={url}")
            return url
        text = open(logfile, errors="replace").read()
        fatal = next((s for s in _RUNNER_FATAL if s in text), None)
        if p.poll() is not None or fatal:
            tail = "\n".join(text.strip().splitlines()[-6:])
            stop_runner(udid)
            hint = AUTOMATION_HINT if "automation mode" in text else ""
            raise SystemExit(f"[ui-runner] WDA exited before serving:\n{tail}\n{hint}".rstrip())
        time.sleep(2)
    stop_runner(udid)
    raise SystemExit(
        f"[ui-runner] WDA not serving at {url} after {timeout:.0f}s. {AUTOMATION_HINT}"
    )


def stop_runner(udid: str) -> None:
    pidfile, _ = _run_paths(udid)
    pid = _read_pid(pidfile)
    if pid and _pid_alive(pid):
        with contextlib.suppress(OSError):
            os.killpg(pid, signal.SIGTERM)
        for _ in range(20):
            if not _pid_alive(pid):
                break
            time.sleep(0.25)
        log(f"[ui-runner] stopped WDA on {udid} (pid {pid})")
    with contextlib.suppress(OSError):
        os.unlink(pidfile)


def runner_url_via_server(server: str, udid: str, timeout: float = 900.0) -> str:
    """Ask the bench's ios-build-server (task ui-runner) for a runner; parse its URL."""
    q = urllib.parse.urlencode({"task": "ui-runner", "target": udid})
    req = urllib.request.Request(f"{server}/run?{q}", method="POST")
    out = []
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace").strip()
        if e.code == 400 and "unknown task" in body:
            raise RuntimeError(
                "this bench's ios-build-server predates the ui-runner task; update its "
                "checkout and restart it (launchd org.nixos.ios-build-server)"
            ) from e
        raise RuntimeError(f"ios-build-server: HTTP {e.code}: {body[-300:]}") from e
    with r:
        for raw in r:
            line = raw.decode("utf-8", "replace")
            out.append(line)
            if line.startswith("[ui-runner]"):
                log(line.rstrip())
    text = "".join(out)
    m = re.findall(r"\[ui-runner\] url=(\S+)", text)
    if not m:
        tail = "\n".join(text.strip().splitlines()[-10:])
        raise RuntimeError(f"ios-build-server gave no runner URL:\n{tail}")
    return m[-1]


def resolve_url(args) -> str:
    if getattr(args, "url", ""):
        return args.url
    udid = args.udid
    if not udid:
        raise SystemExit("no phone: pass --udid or set HITL_IOS_UDID")
    server = os.environ.get("IOS_BUILD_SERVER", "")
    if server and not getattr(args, "local", False):
        return runner_url_via_server(server, udid, timeout=getattr(args, "runner_timeout", 900.0))
    return start_runner(udid)


# --------------------------------------------------------------------------- #
# WDA client
# --------------------------------------------------------------------------- #
class WdaError(RuntimeError):
    pass


class Wda:
    """Minimal WebDriverAgent client (the endpoints this bench uses)."""

    def __init__(self, url: str, timeout: float = 30.0) -> None:
        self.url = url.rstrip("/")
        self.timeout = timeout
        self._sid: str | None = None

    def _req(self, method: str, path: str, body: dict | None = None, timeout=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.url + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"} if data is not None else {},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
                payload = json.load(r)
        except urllib.error.HTTPError as e:
            try:
                payload = json.load(e)
            except ValueError:
                raise WdaError(f"{method} {path}: HTTP {e.code}") from e
        val = payload.get("value")
        if isinstance(val, dict) and val.get("error"):
            if (
                val.get("error") == "invalid session id"
                and self._sid
                and path.startswith(f"/session/{self._sid}")
            ):
                # The runner restarted (new session ids): open a new one, retry once.
                rest = path[len(f"/session/{self._sid}") :]
                self._sid = None
                return self._req(method, self.s(rest), body, timeout)
            raise WdaError(f"{method} {path}: {val.get('error')}: {val.get('message', '')[:200]}")
        return val

    # session -------------------------------------------------------------- #
    @property
    def sid(self) -> str:
        if self._sid is None:
            v = self._req("POST", "/session", {"capabilities": {"alwaysMatch": {}}})
            self._sid = (v or {}).get("sessionId") or ""
            if not self._sid:
                raise WdaError("WDA returned no session id")
        return self._sid

    def s(self, path: str) -> str:
        return f"/session/{self.sid}{path}"

    # basics --------------------------------------------------------------- #
    def status(self) -> dict:
        return self._req("GET", "/status") or {}

    def screenshot(self) -> bytes:
        return base64.b64decode(self._req("GET", "/screenshot", timeout=60))

    def source(self, fmt: str = "description") -> str:
        v = self._req("GET", f"/source?format={fmt}", timeout=90)
        return v if isinstance(v, str) else json.dumps(v, indent=1)

    def window_size(self) -> tuple[int, int]:
        v = self._req("GET", self.s("/window/size"))
        return int(v["width"]), int(v["height"])

    def home(self) -> None:
        self._req("POST", "/wda/homescreen")

    def launch(self, bundle: str) -> None:
        self._req("POST", self.s("/wda/apps/launch"), {"bundleId": bundle}, timeout=60)

    def activate(self, bundle: str) -> None:
        self._req("POST", self.s("/wda/apps/activate"), {"bundleId": bundle}, timeout=60)

    def terminate(self, bundle: str) -> bool:
        return bool(self._req("POST", self.s("/wda/apps/terminate"), {"bundleId": bundle}))

    # elements ------------------------------------------------------------- #
    def find(self, using: str, value: str) -> list[str]:
        v = self._req("POST", self.s("/elements"), {"using": using, "value": value})
        return [e.get("ELEMENT") or next(iter(e.values())) for e in (v or [])]

    def find_label(self, label: str, exact: bool = True) -> list[str]:
        q = label.replace("\\", "\\\\").replace("'", "\\'")
        pred = (
            f"label == '{q}' OR name == '{q}'"
            if exact
            else f"label CONTAINS '{q}' OR name CONTAINS '{q}'"
        )
        return self.find("predicate string", pred)

    def attr(self, el: str, name: str):
        return self._req("GET", self.s(f"/element/{el}/attribute/{name}"))

    def click(self, el: str) -> None:
        self._req("POST", self.s(f"/element/{el}/click"))

    def type_into(self, el: str, text: str) -> None:
        self._req("POST", self.s(f"/element/{el}/value"), {"value": list(text)})

    def tap_xy(self, x: float, y: float) -> None:
        self._req(
            "POST",
            self.s("/actions"),
            {
                "actions": [
                    {
                        "type": "pointer",
                        "id": "finger1",
                        "parameters": {"pointerType": "touch"},
                        "actions": [
                            {"type": "pointerMove", "duration": 0, "x": x, "y": y},
                            {"type": "pointerDown", "button": 0},
                            {"type": "pause", "duration": 80},
                            {"type": "pointerUp", "button": 0},
                        ],
                    }
                ]
            },
        )

    def wait_label(self, label: str, timeout: float = 10.0, exact: bool = True) -> str | None:
        deadline = time.monotonic() + timeout
        while True:
            els = self.find_label(label, exact=exact)
            if els:
                return els[0]
            if time.monotonic() > deadline:
                return None
            time.sleep(0.5)

    # alerts --------------------------------------------------------------- #
    def alert(self) -> "Alert | None":
        """The alert on screen (SpringBoard's or the app's), or None."""
        try:
            text = self._req("GET", "/alert/text", timeout=15)
        except WdaError as e:
            if "no such alert" in str(e).lower() or "no alert" in str(e).lower():
                return None
            raise
        if text is None:
            return None
        try:
            buttons = self._req("GET", self.s("/wda/alert/buttons"), timeout=15) or []
        except WdaError as e:
            if "no such alert" in str(e).lower():
                return None
            raise
        return Alert(text=str(text), buttons=[str(b) for b in buttons])

    def press_alert(self, button: str) -> None:
        self._req("POST", "/alert/accept", {"name": button})


@dataclasses.dataclass
class Alert:
    text: str
    buttons: list[str]

    @property
    def title(self) -> str:
        return self.text.strip().splitlines()[0] if self.text.strip() else ""


# --------------------------------------------------------------------------- #
# The allowlist: the only prompts the watcher answers on its own
# --------------------------------------------------------------------------- #
@dataclasses.dataclass(frozen=True)
class AlertRule:
    id: str
    pattern: str  # re.search'd against the alert TITLE (first line)
    buttons: tuple[str, ...]  # press the first one present, in this order

    def matches(self, alert: Alert) -> bool:
        return re.search(self.pattern, alert.title) is not None


_Q = '["“”]'  # iOS puts the app name in curly quotes
_APP = f"{_Q}Splanc{_Q}"
# The app's own permission prompts (web/ios-config/apply.sh declares their usage
# strings). Patterns cover the iOS 15..27 wordings seen on the benches; a new
# wording is an unknown alert, which fails the run loudly with a screenshot.
ALERT_RULES: tuple[AlertRule, ...] = (
    AlertRule(
        "local-network",
        rf"^Allow {_APP} to find devices on local networks\?|"
        rf"^{_APP} Would Like to Find and Connect to Devices on Your Local Network",
        ("Allow", "OK"),
    ),
    AlertRule(
        "bluetooth",
        rf"^{_APP} Would Like to Use Bluetooth|^Allow {_APP} to (use|find) .*Bluetooth",
        ("Allow", "OK"),
    ),
    AlertRule(
        "notifications",
        rf"^{_APP} Would Like to Send You Notifications|^Allow {_APP} to send .*notifications",
        ("Allow",),
    ),
    AlertRule(
        "camera",
        rf"^{_APP} Would Like to Access the Camera|^Allow {_APP} to access .*camera",
        ("Allow", "OK"),
    ),
    AlertRule(
        "microphone",
        rf"^{_APP} Would Like to Access the Microphone|^Allow {_APP} to access .*microphone",
        ("Allow", "OK"),
    ),
    AlertRule(
        "motion",
        rf"^{_APP} Would Like to Access Your Motion|^Allow {_APP} to access .*[Mm]otion",
        ("Allow", "OK"),
    ),
    AlertRule(
        "speech",
        rf"^{_APP} Would Like to Access Speech Recognition|^Allow {_APP} to access .*[Ss]peech",
        ("Allow", "OK"),
    ),
    AlertRule(
        "location",
        rf"^Allow {_APP} to use your location\?",
        ("Allow While Using App", "Allow Once"),
    ),
)


def classify(alert: Alert, rules=ALERT_RULES) -> tuple[AlertRule | None, str | None]:
    """(rule, button to press) for a known alert; (None, None) for an unknown one;
    (rule, None) when it is known but none of its buttons is on screen."""
    for rule in rules:
        if rule.matches(alert):
            btn = next((b for b in rule.buttons if b in alert.buttons), None)
            return rule, btn
    return None, None


@dataclasses.dataclass
class AlertEvent:
    t: float
    text: str
    buttons: list[str]
    rule: str
    action: str  # "pressed <button>" | "UNKNOWN" | "no allowed button"
    screenshot: str = ""

    def line(self) -> str:
        title = self.text.strip().splitlines()[0] if self.text.strip() else ""
        shot = f" screenshot={self.screenshot}" if self.screenshot else ""
        return (
            f"[ui-watch] t={self.t:6.1f}s alert={title!r} buttons={self.buttons} "
            f"rule={self.rule or '-'} -> {self.action}{shot}"
        )


def handle_alert(wda: Wda, alert: Alert, t: float, shots_dir: str, rules=ALERT_RULES) -> AlertEvent:
    rule, btn = classify(alert, rules)
    if rule and btn:
        wda.press_alert(btn)
        return AlertEvent(t, alert.text, alert.buttons, rule.id, f"pressed {btn!r}")
    shot = ""
    try:
        os.makedirs(shots_dir, exist_ok=True)
        shot = os.path.join(shots_dir, f"unknown-alert-{int(time.time() * 1000)}.png")
        open(shot, "wb").write(wda.screenshot())
    except Exception as e:  # noqa: BLE001
        shot = f"(screenshot failed: {e})"
    action = "no allowed button" if rule else "UNKNOWN"
    return AlertEvent(t, alert.text, alert.buttons, rule.id if rule else "", action, shot)


class AlertWatcher:
    """Answer allowlisted alerts while a journey runs; record everything.

    Polls WDA for an alert every `interval` s. A known alert is answered with its
    rule's button and the watcher waits for it to go away before looking again (so
    one alert is never pressed twice). An unknown alert is NOT touched: it gets a
    screenshot, is logged, and marks the watcher failed; the caller fails the run
    with `summary()`. Each distinct unknown alert is reported once."""

    def __init__(self, wda: Wda, shots_dir: str, interval: float = 0.5, rules=ALERT_RULES):
        self.wda = wda
        self.shots_dir = shots_dir
        self.interval = interval
        self.rules = rules
        self.events: list[AlertEvent] = []
        self.errors: list[str] = []
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._t0 = time.monotonic()
        self._seen_unknown: set[str] = set()

    @property
    def failed(self) -> bool:
        return bool(self.unknown())

    def unknown(self) -> list[AlertEvent]:
        return [e for e in self.events if not e.action.startswith("pressed")]

    def poll_once(self) -> AlertEvent | None:
        alert = self.wda.alert()
        if alert is None:
            return None
        key = alert.text
        if key in self._seen_unknown:
            return None
        ev = handle_alert(self.wda, alert, time.monotonic() - self._t0, self.shots_dir, self.rules)
        self.events.append(ev)
        log(ev.line())
        if ev.action.startswith("pressed"):
            self._await_gone(alert.text)
        else:
            self._seen_unknown.add(key)
        return ev

    def _await_gone(self, text: str, timeout: float = 5.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            a = self.wda.alert()
            if a is None or a.text != text:
                return
            time.sleep(0.25)

    def _loop(self) -> None:
        errs = 0
        while not self._stop.is_set():
            try:
                self.poll_once()
                errs = 0
            except Exception as e:  # noqa: BLE001
                errs += 1
                if errs in (1, 10) or errs % 100 == 0:
                    msg = f"[ui-watch] poll error ({errs}x): {e}"
                    log(msg)
                    self.errors.append(msg)
            self._stop.wait(self.interval)

    def start(self) -> "AlertWatcher":
        self._t0 = time.monotonic()
        self._thread = threading.Thread(target=self._loop, name="ui-watch", daemon=True)
        self._thread.start()
        log(
            f"[ui-watch] watching {self.wda.url} for alerts (allowlist: "
            f"{', '.join(r.id for r in self.rules)})"
        )
        return self

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)

    def summary(self) -> str:
        if not self.events:
            return "[ui-watch] no alerts during the run"
        lines = [f"[ui-watch] {len(self.events)} alert(s) during the run:"]
        lines += ["  " + e.line() for e in self.events]
        return "\n".join(lines)


# --------------------------------------------------------------------------- #
# Settings > Wi-Fi
# --------------------------------------------------------------------------- #
SETTINGS = "com.apple.Preferences"


def _open_wifi(wda: Wda) -> None:
    wda.terminate(SETTINGS)
    wda.launch(SETTINGS)
    el = wda.wait_label("Wi-Fi", timeout=15)
    if not el:
        raise WdaError("Settings: no 'Wi-Fi' row")
    wda.click(el)
    if not wda.wait_label("Wi-Fi", timeout=10):
        raise WdaError("Settings: the Wi-Fi screen did not open")
    time.sleep(2)  # let the network list populate


def wifi_status(wda: Wda) -> str:
    """The network the phone is joined to, read off Settings > Wi-Fi ('' if none).
    The joined network's cell carries a checkmark / 'Connected' value."""
    _open_wifi(wda)
    cells = wda.find("class chain", "**/XCUIElementTypeCell")
    for el in cells:
        try:
            label = str(wda.attr(el, "label") or "")
            value = str(wda.attr(el, "value") or "")
        except WdaError:
            continue
        joined = "Connected" in value or "checkmark" in label.lower() or label.startswith("✓")
        if joined:
            return label.split(",")[0].strip()
    return ""


def wifi_join(wda: Wda, ssid: str, psk: str) -> str:
    """Join `ssid` from Settings > Wi-Fi, typing `psk` if asked. Never logs the PSK.
    A phone already on `ssid` is left as is."""
    if wifi_status(wda) == ssid:
        return ssid
    deadline = time.monotonic() + 30
    el = None
    while time.monotonic() < deadline and not el:
        els = wda.find_label(ssid, exact=False)
        el = els[0] if els else None
        if not el:
            time.sleep(1)
    if not el:
        raise WdaError(f"Settings: {ssid!r} is not in the Wi-Fi list")
    wda.click(el)
    pw = None
    for _ in range(10):
        fields = wda.find("class chain", "**/XCUIElementTypeSecureTextField")
        if fields:
            pw = fields[0]
            break
        time.sleep(0.5)
    if pw:
        if not psk:
            raise WdaError(f"{ssid!r} asks for a password and none was given")
        wda.type_into(pw, psk)
        join = wda.wait_label("Join", timeout=5)
        if not join:
            raise WdaError("Wi-Fi password sheet: no 'Join' button")
        wda.click(join)
    time.sleep(6)
    return wifi_status(wda)


# A network's info page (the (i) button on its row in Settings > Wi-Fi).
FORGET_BUTTON = "Forget This Network"
FORGET_CONFIRM = "Forget"
PRIVATE_ADDRESS = "Private Wi-Fi Address"
# Buttons a Settings confirmation may need to turn the private address off (it rejoins
# the network with the real MAC). Pressed only on the alert that follows our own tap.
PRIVATE_OFF_CONFIRM = ("Continue", "Rejoin", "Turn Off", "OK")


def _alert_press_any(wda: Wda, choices, timeout: float = 5.0) -> str:
    """Press the first of `choices` on the alert that appears within `timeout`; '' if
    no alert, or none of its buttons is in `choices` (left for the caller to report)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        a = wda.alert()
        if a is not None:
            for c in choices:
                if c in a.buttons:
                    wda.press_alert(c)
                    return c
            return ""
        time.sleep(0.5)
    return ""


def _open_network_info(wda: Wda, ssid: str) -> bool:
    """Open `ssid`'s info page from Settings > Wi-Fi. False if the network is not in the
    list (out of range and not saved). The (i) button sits on the network's own cell;
    with one network in the list its lone button is taken."""
    _open_wifi(wda)
    q = ssid.replace("\\", "\\\\").replace('"', '\\"')
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        btns = wda.find(
            "class chain",
            f'**/XCUIElementTypeCell[`label BEGINSWITH "{q}"`]/**/XCUIElementTypeButton'
            '[`label == "More Info"`]',
        )
        if not btns and wda.find_label(ssid, exact=False):
            more = wda.find_label("More Info")
            btns = more if len(more) == 1 else []
        if btns:
            wda.click(btns[0])
            return bool(wda.wait_label(ssid, timeout=10, exact=False))
        time.sleep(1)
    return False


def wifi_forget(wda: Wda, ssid: str) -> str:
    """Forget `ssid` on the phone (Settings > Wi-Fi > (i) > Forget This Network), so it
    leaves the bench AP and never rejoins on its own. Returns 'forgot', or 'not saved'
    when the phone has no such network (not in the list, or no Forget button)."""
    if not _open_network_info(wda, ssid):
        return "not saved"
    btn = wda.wait_label(FORGET_BUTTON, timeout=5)
    if not btn:
        return "not saved"
    wda.click(btn)
    pressed = _alert_press_any(wda, (FORGET_CONFIRM,), timeout=10)
    if pressed != FORGET_CONFIRM:
        raise WdaError(f"forget {ssid!r}: no '{FORGET_CONFIRM}' confirmation")
    time.sleep(2)
    if wifi_status(wda) == ssid:
        raise WdaError(f"forget {ssid!r}: still joined afterwards")
    return "forgot"


def _is_on(value) -> bool:
    return str(value).strip().lower() in ("1", "true", "on")


def wifi_private_address_off(wda: Wda, ssid: str) -> str:
    """Turn the Private Wi-Fi Address off for `ssid` (the phone then joins with its real
    MAC, so the bench AP sees one stable station per phone). Handles the switch (iOS 17)
    and the Off / Fixed / Rotating page (iOS 18+). Returns 'off', 'already off', or
    'unavailable' when the info page has no such setting."""
    if not _open_network_info(wda, ssid):
        return "unavailable"
    switches = wda.find("class chain", f'**/XCUIElementTypeSwitch[`label == "{PRIVATE_ADDRESS}"`]')
    if switches:
        if not _is_on(wda.attr(switches[0], "value")):
            return "already off"
        wda.click(switches[0])
        _alert_press_any(wda, PRIVATE_OFF_CONFIRM)
        time.sleep(1)
        now = wda.find("class chain", f'**/XCUIElementTypeSwitch[`label == "{PRIVATE_ADDRESS}"`]')
        if now and _is_on(wda.attr(now[0], "value")):
            raise WdaError("Private Wi-Fi Address switch did not turn off")
        return "off"
    row = wda.find_label(PRIVATE_ADDRESS, exact=False)
    if not row:
        return "unavailable"
    if str(wda.attr(row[0], "value") or "").strip().lower() == "off":
        return "already off"
    wda.click(row[0])
    off = wda.wait_label("Off", timeout=5)
    if not off:
        raise WdaError("Private Wi-Fi Address page: no 'Off' option")
    wda.click(off)
    _alert_press_any(wda, PRIVATE_OFF_CONFIRM)
    return "off"


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def _wifi_psk(ssid: str) -> str:
    """PSK from $HITL_WIFI_PASS (the reservation env), else the build user's
    ~/.config/hitl/wifi.env when it names the same SSID. Never printed."""
    if os.environ.get("HITL_WIFI_PASS") and os.environ.get("HITL_WIFI_SSID", ssid) == ssid:
        return os.environ["HITL_WIFI_PASS"]
    vals = {}
    with contextlib.suppress(OSError):
        for line in open(os.path.expanduser("~/.config/hitl/wifi.env")):
            m = re.match(r"^\s*(?:export\s+)?(HITL_WIFI_\w+)=(.*)$", line)
            if m:
                vals[m.group(1)] = m.group(2).strip().strip("'\"")
    return vals.get("HITL_WIFI_PASS", "") if vals.get("HITL_WIFI_SSID") == ssid else ""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--udid", default=os.environ.get("HITL_IOS_UDID", ""))
    ap.add_argument("--url", default="", help="WDA base URL (skip runner discovery)")
    ap.add_argument(
        "--local", action="store_true", help="start the runner here, ignoring $IOS_BUILD_SERVER"
    )
    ap.add_argument(
        "--runner-timeout",
        type=float,
        default=900.0,
        help="seconds to wait for the build server's runner (bound release-time hygiene)",
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("runner-build", "runner-start", "runner-stop"):
        p = sub.add_parser(name)
        if name == "runner-build":
            p.add_argument("--force", action="store_true")
    sub.add_parser("status")
    p = sub.add_parser("screenshot")
    p.add_argument("-o", "--out", default="phone.png")
    p = sub.add_parser("tree")
    p.add_argument("-o", "--out", default="-")
    p.add_argument("--format", default="description", choices=["description", "json", "xml"])
    p = sub.add_parser("tap")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--label")
    g.add_argument("--xy", help="x,y in points")
    p.add_argument("--contains", action="store_true", help="substring label match")
    p = sub.add_parser("alert")
    p.add_argument("--press", default="", help="press this button (any alert)")
    p = sub.add_parser("alerts-clear", help="answer every pending alert per the allowlist")
    p.add_argument("--shots", default=".")
    p.add_argument("--settle", type=float, default=3.0)
    p = sub.add_parser("launch")
    p.add_argument("bundle")
    p = sub.add_parser("terminate")
    p.add_argument("bundle")
    sub.add_parser("home")
    sub.add_parser("wifi-status")
    p = sub.add_parser("wifi-join")
    p.add_argument("--ssid", default=os.environ.get("HITL_WIFI_SSID", ""))
    p.add_argument(
        "--private-address-off",
        action="store_true",
        help="then turn the network's Private Wi-Fi Address off (best effort)",
    )
    p = sub.add_parser("wifi-forget")
    p.add_argument("--ssid", default=os.environ.get("HITL_WIFI_SSID", ""))
    p = sub.add_parser("watch")
    p.add_argument("--seconds", type=float, default=600)
    p.add_argument("--shots", default=".")
    args = ap.parse_args(argv)

    if args.cmd == "runner-build":
        log(f"[ui-runner] xctestrun={build_runner(args.udid, force=args.force)}")
        return 0
    if args.cmd == "runner-start":
        start_runner(args.udid)
        return 0
    if args.cmd == "runner-stop":
        stop_runner(args.udid)
        return 0

    wda = Wda(resolve_url(args))
    if args.cmd == "status":
        print(json.dumps(wda.status(), indent=1))
    elif args.cmd == "screenshot":
        open(args.out, "wb").write(wda.screenshot())
        log(f"[ui] screenshot -> {args.out}")
    elif args.cmd == "tree":
        text = wda.source(args.format)
        if args.out == "-":
            sys.stdout.write(text + "\n")
        else:
            open(args.out, "w").write(text)
            log(f"[ui] tree -> {args.out}")
    elif args.cmd == "tap":
        if args.xy:
            x, y = (float(v) for v in args.xy.split(","))
            wda.tap_xy(x, y)
        else:
            els = wda.find_label(args.label, exact=not args.contains)
            if not els:
                raise SystemExit(f"[ui] no element labelled {args.label!r}")
            wda.click(els[0])
        log("[ui] tapped")
    elif args.cmd == "alert":
        a = wda.alert()
        if a is None:
            log("[ui] no alert")
            return 1 if args.press else 0
        log(f"[ui] alert: {a.text!r}\n[ui] buttons: {a.buttons}")
        if args.press:
            if args.press not in a.buttons:
                raise SystemExit(f"[ui] no button {args.press!r} (have {a.buttons})")
            wda.press_alert(args.press)
            log(f"[ui] pressed {args.press!r}")
    elif args.cmd == "alerts-clear":
        w = AlertWatcher(wda, args.shots)
        quiet_since = time.monotonic()
        while time.monotonic() - quiet_since < args.settle:
            if w.poll_once() is not None:
                quiet_since = time.monotonic()
            time.sleep(0.5)
        log(w.summary())
        return 1 if w.unknown() else 0
    elif args.cmd == "launch":
        wda.launch(args.bundle)
        log(f"[ui] launched {args.bundle}")
    elif args.cmd == "terminate":
        log(f"[ui] terminate {args.bundle}: {wda.terminate(args.bundle)}")
    elif args.cmd == "home":
        wda.home()
    elif args.cmd == "wifi-status":
        print(f"[ui] wifi={wifi_status(wda) or '(not joined)'}")
    elif args.cmd == "wifi-join":
        if not args.ssid:
            raise SystemExit("[ui] wifi-join needs --ssid (or HITL_WIFI_SSID)")
        now = wifi_join(wda, args.ssid, _wifi_psk(args.ssid))
        print(f"[ui] wifi={now or '(not joined)'}")
        if now != args.ssid:
            return 1
        if args.private_address_off:
            try:
                print(f"[ui] private address: {wifi_private_address_off(wda, args.ssid)}")
            except WdaError as e:  # the join stands; the MAC setting is best effort
                print(f"[ui] private address: not changed ({e})")
            now = wifi_status(wda)
            print(f"[ui] wifi={now or '(not joined)'}")
            return 0 if now == args.ssid else 1
        return 0
    elif args.cmd == "wifi-forget":
        if not args.ssid:
            raise SystemExit("[ui] wifi-forget needs --ssid (or HITL_WIFI_SSID)")
        print(f"[ui] wifi-forget {args.ssid}: {wifi_forget(wda, args.ssid)}")
    elif args.cmd == "watch":
        w = AlertWatcher(wda, args.shots).start()
        try:
            time.sleep(args.seconds)
        except KeyboardInterrupt:
            pass  # Ctrl-C / SIGINT ends the watch early; still report what it saw
        finally:
            w.stop()
        log(w.summary())
        return 1 if w.unknown() else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
