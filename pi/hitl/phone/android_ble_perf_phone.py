"""In-env half of the BLE upload benchmark (android_ble_perf.py): on the REAL bench phone,
open the app's `?blebench` page (web/src/driver/bleBench.ts) in Chrome, tap its start
button, pick the DUT in the OS Bluetooth chooser, and wait for the page's results
(window.__bleBench, read over DevTools).

Prints `[blebench] RESULT <json>` (the page's state, whatever it reached) and
`[blebench] OK` / `[blebench] FAIL <why>`; exits 0 / 1.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from urllib.parse import quote

from android_ble_provision import find_chooser_row
from android_kiosk_visitor import KioskPhone

PIDFILE = "/tmp/android-blebench-http.pid"


class BenchPhone(KioskPhone):
    pidfile = PIDFILE

    def start(self, fixture: str, timeout: float) -> str:
        """Tap the start button and pick `fixture` in the chooser. '' or why it failed."""
        btn = self.wait_text("Start BLE benchmark", 40)
        if not btn:
            return f"no 'Start BLE benchmark' button on the page (screen: {self.visible_text()})"
        self.tap_node(btn)
        time.sleep(5)  # the chooser populates as it scans
        deadline = time.time() + timeout
        row = None
        while time.time() < deadline and not row:
            row = find_chooser_row(self.dump(), fixture)
            if not row:
                time.sleep(1.5)
        if not row:
            return f"{fixture!r} never appeared in the Bluetooth chooser (screen: {self.visible_text()})"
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

    def state(self) -> dict:
        v = self._devtools("JSON.stringify(window.__bleBench || null)", ("http://localhost",))
        if isinstance(v, str):
            try:
                return json.loads(v) or {}
            except ValueError:
                return {}
        return {}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fixture", required=True, help="the DUT's advertised name")
    ap.add_argument("--web", default=os.environ.get("HITL_WEB_DIST", ""))
    ap.add_argument("--effect", required=True, help="effect source the page compiles + sends")
    ap.add_argument("--maps", default="512,2048", help="map sizes (LED counts)")
    ap.add_argument("--port", type=int, default=8766)
    ap.add_argument("--pidfile", default=PIDFILE)
    ap.add_argument("--timeout", type=float, default=600.0, help="whole benchmark deadline")
    ap.add_argument("--shot", default="")
    a = ap.parse_args()
    phone = BenchPhone()
    phone.pidfile = a.pidfile
    bench_dir = os.path.join(a.web, "blebench")
    os.makedirs(bench_dir, exist_ok=True)
    shutil.copy(a.effect, os.path.join(bench_dir, "effect.fx"))
    why = ""
    st: dict = {}
    try:
        phone.unlock()
        phone.reset_browser()
        phone.grant_scan_permissions()
        phone.ensure_bluetooth()
        phone.dismiss_dialogs()
        phone.serve(a.web, a.port)
        phone.open_kiosk(
            f"http://localhost:{a.port}/?blebench&maps={a.maps}&name={quote(a.fixture, safe='')}",
            os.environ.get("HITL_ANDROID_BROWSER", ""),
        )
        why = phone.start(a.fixture, 60)
        deadline = time.time() + a.timeout
        last_log = 0
        while not why and time.time() < deadline:
            st = phone.state()
            for line in (st.get("log") or [])[last_log:]:
                print(f"[blebench] page: {line}", flush=True)
            last_log = len(st.get("log") or [])
            if st.get("state") == "done":
                break
            if st.get("state") == "error":
                why = f"the page failed: {st.get('error')}"
                break
            time.sleep(2)
        else:
            if not why:
                why = f"no result in {a.timeout:g} s (state {st.get('state')!r})"
    finally:
        if a.shot:
            phone.screenshot(a.shot)
        phone.close(a.port)
    print(f"[blebench] RESULT {json.dumps(st)}", flush=True)
    if why:
        print(f"[blebench] FAIL {why}", flush=True)
        return 1
    print("[blebench] OK", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
