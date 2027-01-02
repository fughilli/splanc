"""hitl-rig-mac-2 bench dashboard: rig status, per-device activity, and how Splanc is tested.

Serves one page on 127.0.0.1 for the kiosk window on the Mac's own display. A
background loop polls the reservation daemon, checks which devices are present
(adb, devicectl, the USB tree). Everything it runs is read-only: C6 boards are
identified from the USB tree (their USB serial is their MAC), never by opening their
serial port, which would disturb a running job. Identifiers (serials, UDIDs, MACs)
stay server-side; the page shows component names.

Phone screens are live video, served as MJPEG at /stream/<name> (~10 fps, 800 px high):
  * Android: `adb exec-out screenrecord --output-format=h264` (restarted every 180 s, its
    limit) decoded by hitl-androidcap (./androidcap.swift, VideoToolbox). screenrecord
    coexists with the harness's adb use (screencap, am start, input, reverse): nothing is
    held exclusively.
  * iPhone: hitl-ioscap (./ioscap.swift), the CoreMediaIO screen capture QuickTime uses,
    over USB with nothing installed on the phone. Needs Camera access for hitl-ioscap.
When a phone's stream has had no frame for --stale seconds (screen not changing, display
off, capture down), the old screenshot path (adb screencap / devicectl) fills in every
--shot-every seconds, and /stream/<name> carries those stills instead.

  python3 server.py --catalog catalog.json [--port 8090] [--daemon http://127.0.0.1:8087]
      [--androidcap PATH] [--ioscap PATH]
"""

from __future__ import annotations

import argparse
import collections
import html
import json
import os
import plistlib
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ap = argparse.ArgumentParser()
ap.add_argument("--catalog", required=True)
ap.add_argument("--port", type=int, default=8090)
ap.add_argument("--daemon", default="http://127.0.0.1:8087")
ap.add_argument("--adb", default="/run/current-system/sw/bin/adb")
ap.add_argument("--shot-every", type=float, default=10.0)
ap.add_argument("--coil-host", default="192.168.100.184")
ap.add_argument("--androidcap", default=os.path.expanduser("~/.local/bin/hitl-androidcap"))
ap.add_argument("--ioscap", default=os.path.expanduser("~/.local/bin/hitl-ioscap"))
ap.add_argument("--fps", type=float, default=10.0, help="max frames a second per phone stream")
ap.add_argument(
    "--stale", type=float, default=15.0, help="seconds without a stream frame before stills fill in"
)
ap.add_argument(
    "--android-size", default="360x800", help="screenrecord size (the Motos are 720x1600)"
)
args = ap.parse_args()
BOOT = time.time()

DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer"
SHOT_DIR = tempfile.mkdtemp(prefix="hitl-dash-")
catalog = json.load(open(args.catalog))
components = {c["name"]: c for c in catalog["components"]}

state: dict = {"updated": 0, "daemon": None, "devices": {}, "error": None}
shots: dict[str, tuple[float, bytes]] = {}
# When a phone's display is off (iOS Auto-Lock, Android doze) a screenshot is all
# black. Keep showing the last lit frame, and record since when the display is dark.
dark_since: dict[str, float] = {}
lock = threading.Lock()


def is_black(luma_max: int) -> bool:
    return luma_max < 24


class Feed:
    """One phone's picture for /stream/<name>: the latest lit frame, live or still."""

    def __init__(self):
        self.cond = threading.Condition()
        self.jpeg: bytes | None = None
        self.seq = 0
        self.source = "none"  # "live" or "still"
        self.live_at = 0.0  # last stream frame (lit or dark)
        self.times: collections.deque = collections.deque(maxlen=64)
        self.pending: tuple[bytes, bool] | None = None  # newest stream frame, not yet published
        self.note = ""  # why the stream is down, for the page
        self.viewers = 0  # open /stream/<name> connections

    def live(self) -> bool:
        return time.time() - self.live_at < args.stale

    def fps(self) -> float:
        now = time.time()
        return round(sum(1 for t in self.times if now - t < 5) / 5, 1)


feeds: dict[str, Feed] = {}


def publish(name: str, jpeg: bytes | None, live: bool, dark: bool):
    now = time.time()
    with lock:
        if dark:
            dark_since.setdefault(name, now)
        else:
            dark_since.pop(name, None)
        if jpeg and not dark and not live:
            shots[name] = (now, jpeg)
    f = feeds[name]
    with f.cond:
        if live:
            f.live_at = now
            f.times.append(now)
        # A black frame means the display is off: keep showing the last lit one.
        if jpeg and not dark and (live or not f.live()):
            f.jpeg, f.source = jpeg, "live" if live else "still"
            f.seq += 1
            f.cond.notify_all()


def flush_pending():
    """Publish each stream's newest frame at most --fps times a second; the last frame of a
    burst still goes out (one tick later), so the picture never lags behind the phone."""
    while True:
        time.sleep(1 / args.fps)
        for name, f in feeds.items():
            with f.cond:
                p, f.pending = f.pending, None
            if p:
                publish(name, p[0], True, p[1])


def run(argv, timeout=20, **kw):
    return subprocess.run(
        argv, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL, **kw
    )


def env_of(name: str, key: str) -> str:
    return (components.get(name, {}).get("env") or {}).get(key, "")


def kind_of(name: str) -> str:
    env = components.get(name, {}).get("env") or {}
    if "HITL_IOS_UDID" in env:
        return "iphone"
    if "HITL_ANDROID_SERIAL" in env:
        return "android"
    return "coil" if name == "coil" else "c6"


def fetch_json(url: str):
    with urllib.request.urlopen(url, timeout=5) as r:
        return json.load(r)


def usb_serials() -> set[str]:
    """USB serial numbers of everything on the bus (C6s report their MAC)."""
    out = run(["ioreg", "-a", "-p", "IOUSB", "-l", "-w0"]).stdout
    found: set[str] = set()

    def walk(node):
        if isinstance(node, dict):
            sn = node.get("USB Serial Number") or node.get("kUSBSerialNumberString")
            if isinstance(sn, str):
                found.add(sn.upper())
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    try:
        walk(plistlib.loads(out))
    except Exception:  # noqa: BLE001
        pass
    return found


def adb_devices() -> dict[str, str]:
    p = run([args.adb, "devices"], timeout=10)
    devs = {}
    for line in p.stdout.decode().splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 2:
            devs[parts[0]] = parts[1]
    return devs


def ios_devices() -> set[str]:
    with tempfile.NamedTemporaryFile(suffix=".json") as f:
        run(
            ["xcrun", "devicectl", "list", "devices", "-q", "-j", f.name],
            timeout=30,
            env={**os.environ, "DEVELOPER_DIR": DEVELOPER_DIR},
        )
        try:
            data = json.load(open(f.name))
        except Exception:  # noqa: BLE001
            return set()
    seen = set()
    for d in data.get("result", {}).get("devices", []):
        hw = d.get("hardwareProperties", {})
        conn = d.get("connectionProperties", {})
        if hw.get("udid") and conn.get("tunnelState") != "unavailable":
            seen.add(hw["udid"].upper())
    return seen


def ping(host: str) -> bool:
    return run(["ping", "-c", "1", "-t", "2", host], timeout=5).returncode == 0


def shrink(png: bytes, width: int = 420) -> bytes | None:
    with tempfile.TemporaryDirectory() as td:
        src, dst = os.path.join(td, "s.png"), os.path.join(td, "s.jpg")
        open(src, "wb").write(png)
        p = run(
            [
                "sips",
                "-Z",
                str(width * 2),
                "-s",
                "format",
                "jpeg",
                "-s",
                "formatOptions",
                "70",
                src,
                "--out",
                dst,
            ],
            timeout=20,
        )
        return open(dst, "rb").read() if p.returncode == 0 and os.path.exists(dst) else None


def is_dark(png: bytes) -> bool:
    """True when the frame is (almost) all black: the display is off."""
    with tempfile.TemporaryDirectory() as td:
        src, dst = os.path.join(td, "s.png"), os.path.join(td, "t.bmp")
        open(src, "wb").write(png)
        # 16x32 thumbnail as uncompressed 24-bit BMP; average its bytes.
        p = run(["sips", "-z", "32", "16", "-s", "format", "bmp", src, "--out", dst], timeout=20)
        if p.returncode != 0 or not os.path.exists(dst):
            return False
        b = open(dst, "rb").read()
        px = b[int.from_bytes(b[10:14], "little") :]
        return bool(px) and max(px) < 24


def grab_android(serial: str) -> bytes | None:
    p = run([args.adb, "-s", serial, "exec-out", "screencap", "-p"], timeout=20)
    return p.stdout if p.returncode == 0 and p.stdout[:4] == b"\x89PNG" else None


def grab_ios(name: str, udid: str) -> bytes | None:
    with tempfile.TemporaryDirectory() as td:
        dst = os.path.join(td, "s.png")
        run(
            [
                "xcrun",
                "devicectl",
                "device",
                "capture",
                "screenshot",
                "--device",
                udid,
                "--destination",
                dst,
                "-q",
            ],
            timeout=30,
            env={**os.environ, "DEVELOPER_DIR": DEVELOPER_DIR},
        )
        if not os.path.exists(dst):
            return None
        png = open(dst, "rb").read()
        # hitl-ioscap tells the two iPhone screens apart by comparing with these.
        os.replace(dst, still_path(name))
        return png


def still_path(name: str) -> str:
    return os.path.join(SHOT_DIR, f"{name}.png")


def present(name: str) -> bool:
    with lock:
        return bool(state["devices"].get(name, {}).get("present"))


def read_frames(p: subprocess.Popen, on_frame, on_status=None):
    """Parse hitl-androidcap / hitl-ioscap output: "F [name] <len> <luma>\\n" <jpeg>, "S <text>\\n"."""
    while True:
        line = p.stdout.readline()
        if not line:
            return
        parts = line.decode(errors="replace").split()
        if parts[:1] == ["S"] and on_status:
            on_status(parts[1:])
        elif parts[:1] == ["F"] and len(parts) in (3, 4):
            jpg = p.stdout.read(int(parts[-2]))
            on_frame(parts[1] if len(parts) == 4 else None, jpg, is_black(int(parts[-1])))


def android_stream(name: str):
    """adb screenrecord (H.264, restarted when it stops at its 180 s limit) piped into
    hitl-androidcap, which decodes it with VideoToolbox and emits JPEG frames."""
    serial, f = env_of(name, "HITL_ANDROID_SERIAL"), feeds[name]

    def on_frame(_n, jpg, dark):
        with f.cond:
            f.pending = (jpg, dark)

    while True:
        if not os.access(args.androidcap, os.X_OK):
            f.note = "hitl-androidcap not built"
            time.sleep(60)
            continue
        if not present(name):
            f.note = "not connected"
            time.sleep(3)
            continue
        t0 = time.time()
        rec = cap = None
        try:
            rec = subprocess.Popen(
                [
                    args.adb,
                    "-s",
                    serial,
                    "exec-out",
                    "screenrecord",
                    "--output-format=h264",
                    "--size",
                    args.android_size,
                    "--bit-rate",
                    "1500000",
                    "-",
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            cap = subprocess.Popen(
                [args.androidcap, "--fps", str(args.fps)], stdin=rec.stdout, stdout=subprocess.PIPE
            )
            rec.stdout.close()
            f.note = ""
            read_frames(cap, on_frame)
        except Exception as e:  # noqa: BLE001
            f.note = f"stream error: {e}"
        finally:
            for p in (rec, cap):
                if p:
                    p.kill()
                    p.wait()
        if time.time() - t0 < 10:
            f.note = f.note or "screenrecord keeps stopping"
            time.sleep(10)


IOS_NOTES = {
    "camera-pending": "live view waits for Camera access: click Allow on this display",
    "camera-denied": "live view needs Camera access for hitl-ioscap (System Settings › Privacy › Camera)",
}


def ios_stream():
    """One hitl-ioscap for all iPhones; it labels each frame with the phone's name."""
    names = [n for n in components if kind_of(n) == "iphone"]
    while True:
        if not os.access(args.ioscap, os.X_OK):
            for n in names:
                feeds[n].note = "hitl-ioscap not built"
            time.sleep(60)
            continue
        argv = [args.ioscap, "--fps", str(args.fps), "--height", "800"]
        for n in names:
            argv += ["--phone", f"{n}={still_path(n)}"]
        p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)

        def on_status(words):
            note = IOS_NOTES.get(words[0], "") if words else ""
            if words[:1] == ["camera-ok"] or note:
                for n in names:
                    feeds[n].note = note

        def on_frame(name, jpg, dark):
            if name in feeds:
                with feeds[name].cond:
                    feeds[name].pending = (jpg, dark)

        try:
            read_frames(p, on_frame, on_status)
        finally:
            p.terminate()
            try:
                rc = p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
                rc = p.wait()
        time.sleep(600 if rc == 6 else 10)


def poll_state():
    while True:
        try:
            daemon = fetch_json(args.daemon + "/status")
        except Exception as e:  # noqa: BLE001
            daemon = None
            err = f"reservation daemon unreachable: {e}"
        else:
            err = None
        try:
            usb, adb, ios = usb_serials(), adb_devices(), ios_devices()
        except Exception as e:  # noqa: BLE001
            usb, adb, ios = set(), {}, set()
            err = err or f"device scan failed: {e}"
        devices = {}
        for name in components:
            k = kind_of(name)
            if k == "android":
                present = adb.get(env_of(name, "HITL_ANDROID_SERIAL")) == "device"
            elif k == "iphone":
                present = env_of(name, "HITL_IOS_UDID").upper() in ios
            else:
                present = env_of(name, "HITL_ADAPTER_SERIAL").upper() in usb
            devices[name] = {"kind": k, "present": present}
        devices.get("coil", {})["online"] = ping(args.coil_host)
        with lock:
            state.update(updated=time.time(), daemon=daemon, devices=devices, error=err)
        time.sleep(4)


def poll_shots():
    """Stills for phones whose stream is quiet or down (also keeps dark detection honest
    when a display turns off without the stream sending a black frame)."""
    while True:
        for name in components:
            k = kind_of(name)
            if k not in ("android", "iphone") or feeds[name].live():
                continue
            try:
                png = (
                    grab_android(env_of(name, "HITL_ANDROID_SERIAL"))
                    if k == "android"
                    else grab_ios(name, env_of(name, "HITL_IOS_UDID"))
                )
                dark = bool(png) and is_dark(png)
                img = shrink(png) if png and not dark else None
            except Exception:  # noqa: BLE001
                png, dark, img = None, False, None
            if png and not feeds[name].live():
                publish(name, img, False, dark)
        time.sleep(args.shot_every)


def view() -> dict:
    """The page's data: per component, who holds it (unit/owner/since) and presence."""
    with lock:
        daemon, devices, err, updated = (
            state["daemon"],
            dict(state["devices"]),
            state["error"],
            state["updated"],
        )
        shot_times = {k: v[0] for k, v in shots.items()}
        dark = dict(dark_since)
    holders, units = {}, []
    for u in (daemon or {}).get("units", []):
        a = u.get("active")
        comps = [c["name"] for c in u.get("components", [])]
        units.append({"name": u["name"], "active": bool(a), "blocked_by": u.get("blocked_by", "")})
        if a:
            for c in comps:
                holders[c] = {
                    "unit": u["name"],
                    "owner": a.get("owner", ""),
                    "actor": a.get("actor", ""),
                    "since": a.get("started_at") or a.get("created_at", ""),
                }
    for name, d in devices.items():
        d["held"] = holders.get(name)
        d["shot_at"] = shot_times.get(name)
        d["dark_since"] = dark.get(name)
        f = feeds.get(name)
        if f:
            d["stream"] = {
                "live": f.live(),
                "fps": f.fps(),
                "source": f.source,
                "note": f.note,
                "viewers": f.viewers,
            }
    return {
        "boot": BOOT,
        "host": (daemon or {}).get("host", "hitl-rig-mac-2"),
        "free_units": (daemon or {}).get("free_units"),
        "total_units": len(units),
        "queue_length": (daemon or {}).get("queue_length"),
        "units": units,
        "devices": devices,
        "error": err,
        "updated": updated,
    }


PAGE = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html"), "rb").read()


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _stream(self, name: str):
        """multipart/x-mixed-replace MJPEG: a part per new picture, and the current one again
        every 10 s so a dead client is noticed."""
        f = feeds[name]
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        sent = -1
        with f.cond:
            f.viewers += 1
        try:
            while True:
                with f.cond:
                    f.cond.wait_for(lambda: f.seq != sent, timeout=10)
                    jpeg, sent = f.jpeg, f.seq
                if jpeg:
                    self.wfile.write(
                        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n"
                        % len(jpeg)
                        + jpeg
                        + b"\r\n"
                    )
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            return
        finally:
            with f.cond:
                f.viewers -= 1

    def _send(self, code, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/" or self.path.startswith("/?"):
            return self._send(200, PAGE, "text/html; charset=utf-8")
        if self.path == "/api/state":
            return self._send(200, json.dumps(view()).encode(), "application/json")
        if self.path.startswith("/shot/"):
            name = html.unescape(self.path[len("/shot/") :].split("?")[0])
            with lock:
                s = shots.get(name)
            return self._send(200, s[1], "image/jpeg") if s else self._send(404, b"", "text/plain")
        if self.path.startswith("/stream/"):
            name = urllib.parse.unquote(self.path[len("/stream/") :].split("?")[0])
            return self._stream(name) if name in feeds else self._send(404, b"", "text/plain")
        self._send(404, b"not found", "text/plain")


for _n in components:
    if kind_of(_n) in ("android", "iphone"):
        feeds[_n] = Feed()
threading.Thread(target=poll_state, daemon=True).start()
threading.Thread(target=poll_shots, daemon=True).start()
threading.Thread(target=flush_pending, daemon=True).start()
for _n in feeds:
    if kind_of(_n) == "android":
        threading.Thread(target=android_stream, args=(_n,), daemon=True).start()
if any(kind_of(_n) == "iphone" for _n in feeds):
    threading.Thread(target=ios_stream, daemon=True).start()
ThreadingHTTPServer.daemon_threads = True
ThreadingHTTPServer(("127.0.0.1", args.port), H).serve_forever()
