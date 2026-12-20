"""In-env half of the Android kiosk visitor journey (android_kiosk_journey.py): the adb +
uiautomator steps a visitor's thumb does on the REAL bench phone, one step per call so
the orchestrator can check the DUT between them.

  --mode open     serve the web app (http, adb-reversed: a secure context for Web
                  Bluetooth), open the kiosk link in Chrome as a VIEW intent (what a QR
                  scan does), tap "Tap to connect", pick the DUT in the OS chooser, and
                  wait until the visitor controls show (the "Effects" tiles)
  --mode tap      tap the button / tile whose label is --text
  --mode expect   wait until --text is on screen
  --mode close    stop the web server, remove the reverse, go home

Each prints one `[kiosk-ui] OK <mode>` or `[kiosk-ui] FAIL <mode>: <why>` line and exits
0 / 1. The pure bits (link building, node picking) are unit-tested in
android_kiosk_visitor_test.py without hardware.
"""

from __future__ import annotations

import argparse
import base64
import os
import subprocess
import sys
import time
from urllib.parse import quote

from android_ble_provision import (  # noqa: F401  (pick_page etc. re-exported for tests)
    AndroidBleProvisioner,
    Node,
    find_chooser_row,
    page_bottom,
    pick_page,
    web_to_screen,
    webview_bounds,
)

PORT = 8765
# The app server's pid. Pass --pidfile under the reservation's own dir where /tmp is
# shared (a Mac bench runs two Android units as one user).
PIDFILE = "/tmp/android-kiosk-http.pid"


def kiosk_url(port: int, fixture: str, mac: str, pass_b64: str, gen: int, label: str = "") -> str:
    """The QR's link (web/src/net/kioskLink.ts buildKioskLink) on the adb-reversed app.
    `pass_b64` may be plain base64 (the device reply); the link carries base64url."""
    raw = base64.b64decode(pass_b64 + "=" * (-len(pass_b64) % 4))
    if len(raw) != 16:
        raise ValueError(f"guest pass must be 16 bytes, got {len(raw)}")
    p = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    mac3 = mac.replace(":", "").lower()[-6:]
    q = f"v=1&f={quote(fixture, safe='')}"
    if len(mac3) == 6:
        q += f"&m={mac3}"
    q += f"&p={p}&g={int(gen)}"
    if label:
        q += f"&n={quote(label, safe='')}"
    return f"http://localhost:{port}/#/kiosk?{q}"


def find_labelled(nodes: list[Node], text: str) -> Node | None:
    """The tappable node whose text or content-desc IS `text` (case-insensitive), else
    one that contains it; clickable and larger first (Chrome exposes a web button as a
    clickable View whose text/desc is its label)."""
    key = text.strip().lower()
    exact = [n for n in nodes if n.text.strip().lower() == key or n.desc.strip().lower() == key]
    cands = exact or [n for n in nodes if key in n.text.lower() or key in n.desc.lower()]
    cands.sort(key=lambda n: (not n.clickable, -n.area))
    return cands[0] if cands else None


CHROME = "com.android.chrome"


class KioskPhone(AndroidBleProvisioner):
    pidfile = PIDFILE

    def reset_browser(self) -> None:
        """Start the visitor from a clean Chrome: no tabs, no page state, no origin storage.

        Every kiosk link opens as a VIEW intent, and Chrome puts each one in a NEW tab,
        so the bench phone piled up hundreds of tabs over the runs (217 when measured).
        Old kiosk pages on the same localhost:8765 origin (and android_journeys' Improv
        pages) kept or re-took Web Bluetooth links to the same c6-a, which Chrome shares
        across tabs, so the new visitor's session was contested: the visitor controls
        never showed, the __warm tile was missing, or a tap never reached the DUT. The
        tab pile also left Chrome slow to render the new tab at all. `pm clear` drops all
        of it; open_kiosk's dismiss_chrome_first_run handles the first-run walls after."""
        self._shell("am", "force-stop", CHROME)
        self._shell("pm", "clear", CHROME)

    def visible_text(self, limit: int = 30) -> list[str]:
        """What is on screen (for a FAIL line), best-effort."""
        try:
            seen = [(n.text or n.desc).strip() for n in self.dump() if (n.text or n.desc).strip()]
        except Exception:  # noqa: BLE001
            seen = []
        page = self._devtools("document.body ? document.body.innerText.slice(0, 400) : ''")
        if isinstance(page, str) and page.strip():
            lines = " | ".join(x.strip() for x in page.splitlines() if x.strip())
            seen.insert(0, "page: " + lines)
        return seen[:limit]

    def wait_text(self, text: str, timeout: float) -> Node | None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            nodes = self.dump()
            n = find_labelled(nodes, text) or self.web_find(nodes, text)
            if n:
                return n
            time.sleep(1.0)
        return None

    def serve(self, web_dir: str, port: int) -> None:
        self.close(port, quiet=True)
        proc = subprocess.Popen(
            [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "-d", web_dir],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        with open(self.pidfile, "w") as f:
            f.write(str(proc.pid))
        self._adb("reverse", f"tcp:{port}", f"tcp:{port}")

    def close(self, port: int, quiet: bool = False) -> None:
        try:
            with open(self.pidfile) as f:
                pid = int(f.read().strip())
            os.kill(pid, 15)  # our own http.server child, by its recorded pid
            os.unlink(self.pidfile)
        except (OSError, ValueError):
            pass
        self._adb("reverse", "--remove", f"tcp:{port}")
        if not quiet:
            self._shell("input", "keyevent", "3")
            # Leave no live kiosk page behind holding a BLE link to the DUT.
            self._shell("am", "force-stop", CHROME)

    def open_kiosk(self, url: str, browser: str) -> None:
        argv = ["am", "start", "-a", "android.intent.action.VIEW", "-d", f"'{url}'"]
        if browser:
            argv += ["-n", browser]
        self._shell(*argv)
        time.sleep(4)
        self.dismiss_chrome_first_run()

    def connect(self, fixture: str, timeout: float) -> str:
        """Tap "Tap to connect" and pick `fixture` in the chooser. '' or why it failed."""
        btn = self.wait_text("Tap to connect", 30)
        if not btn:
            return "no 'Tap to connect' on the kiosk screen"
        self.tap_node(btn)
        time.sleep(5)  # the chooser populates as it scans
        deadline = time.time() + timeout
        row = None
        while time.time() < deadline and not row:
            row = find_chooser_row(self.dump(), fixture)
            if not row:
                time.sleep(1.5)
        if not row:
            return f"{fixture!r} never appeared in the Bluetooth chooser"
        self.tap_node(row)
        time.sleep(1.5)
        confirm = next(
            (
                n
                for n in self.dump()
                if n.clickable and n.text.strip().lower() in ("pair", "connect")
            ),
            None,
        )
        if not confirm:
            return "no Pair/Connect button in the chooser after picking the DUT"
        self.tap_node(confirm)
        return ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--mode", required=True, choices=["open", "tap", "expect", "close"])
    ap.add_argument("--url", default="")
    ap.add_argument("--fixture", default="")
    ap.add_argument("--text", default="")
    ap.add_argument("--web", default=os.environ.get("HITL_WEB_DIST", ""))
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--pidfile", default=PIDFILE, help="where the app server's pid is kept")
    ap.add_argument("--timeout", type=float, default=60.0)
    ap.add_argument("--shot", default="", help="save a phone screenshot here afterwards")
    a = ap.parse_args()
    phone = KioskPhone()
    phone.pidfile = a.pidfile
    why = ""
    if a.mode == "open":
        phone.unlock()
        phone.reset_browser()
        phone.grant_scan_permissions()
        phone.ensure_bluetooth()
        phone.dismiss_dialogs()
        phone.serve(a.web, a.port)
        phone.open_kiosk(a.url, os.environ.get("HITL_ANDROID_BROWSER", ""))
        why = phone.connect(a.fixture, a.timeout)
        if not why and not phone.wait_text("Effects", a.timeout):
            why = "the visitor controls never showed (no 'Effects' section)"
    elif a.mode == "tap":
        n = phone.wait_text(a.text, a.timeout)
        if n:
            phone.tap_node(n)
        else:
            why = f"no {a.text!r} on screen"
    elif a.mode == "expect":
        if not phone.wait_text(a.text, a.timeout):
            why = f"{a.text!r} never showed"
    else:
        phone.close(a.port)
    if a.shot:
        phone.screenshot(a.shot)
    if why:
        print(f"[kiosk-ui] screen: {phone.visible_text()}", flush=True)
        print(f"[kiosk-ui] FAIL {a.mode}: {why}", flush=True)
        return 1
    print(f"[kiosk-ui] OK {a.mode}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
