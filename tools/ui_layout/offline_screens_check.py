#!/usr/bin/env python3
"""Without internet, the screens that bring a lamp back still open.

    bazel run //tools/ui_layout:offline_screens_check [-- --shots DIR] [-- --dist DIR]

A fresh browser loads the built app once, opens neither screen, and goes offline (the
web server is shut down as well, so nothing can answer). Then, after a reload:

  * "Flash a new device" (behind the connection dot) opens the firmware screen, and
  * "How to bring it back" on a lamp whose update stopped opens its page.

The other half: with the firmware screen taken out of the stored copy, the same tap must
show the message with a way on. `bazel run` only, like ui_layout_check (CI has no browser);
that the built app lists the screens for offline use is //tools/ui_layout:offline_list_test.
"""

import argparse
import json
import os
import sys
from pathlib import Path

import layout_guard
import ui_layout_check

LAMP = {
    "id": "wss://192.0.2.10:8443/ws",
    "wssUrl": "wss://192.0.2.10:8443/ws",
    "label": "Hallway",
    "bleMac": "",
    "named": True,
    "unfinishedUpdate": {"version": "1.20.0", "ssid": "HomeNet", "at": 1},
}
SEED = {"ledmapper.devices": json.dumps([LAMP])}
FIRMWARE = "flashSheet"
SCREENS = (FIRMWARE, "recoverLamp")
TIMEOUT = layout_guard.READY_TIMEOUT_MS

STORED_JS = """async (names) => {
  const urls = [];
  for (const key of await caches.keys())
    for (const r of await (await caches.open(key)).keys()) urls.push(r.url);
  return names.every((n) => urls.some((u) => u.includes('/assets/' + n + '-')));
}"""
FORGET_JS = """async (name) => {
  let gone = 0;
  for (const key of await caches.keys()) {
    const cache = await caches.open(key);
    for (const r of await cache.keys())
      if (r.url.includes('/assets/' + name + '-') && await cache.delete(r)) gone++;
  }
  return gone;
}"""


def find_dist() -> Path:
    runfiles = Path(os.environ.get("RUNFILES_DIR") or os.path.abspath(__file__) + ".runfiles")
    return runfiles / "_main" / "web" / "dist"


def check(browser, dist: Path, viewport: str, theme: str, shots: Path | None) -> None:
    httpd, port = layout_guard.serve(dist)
    ctx = browser.new_context(viewport=layout_guard.VIEWPORTS[viewport], color_scheme=theme)
    ctx.set_default_timeout(TIMEOUT)
    ctx.add_init_script(layout_guard.seed_js(SEED, theme))
    page = ctx.new_page()
    devices = f"http://127.0.0.1:{port}/#/devices"

    def shot(name: str) -> None:
        if shots:
            shots.mkdir(parents=True, exist_ok=True)
            # Let the opening animation end.
            page.wait_for_function(
                "document.getAnimations().every((a) => a.playState !== 'running' ||"
                " a.effect.getTiming().iterations === Infinity)"
            )
            page.screenshot(path=str(shots / f"{name}-{viewport}-{theme}.png"))

    def start() -> None:
        page.goto("about:blank")
        page.goto(devices)
        page.locator(".screen--devices-lib").wait_for()

    def open_firmware() -> None:
        page.locator('[aria-label^="Connection:"]:visible').first.click()
        page.locator(".connect-flash:visible").first.click()

    try:
        start()
        page.wait_for_function(f"({STORED_JS})({json.dumps(SCREENS)})", timeout=TIMEOUT)
        assert page.locator(".k-sheet").count() == 0, "a screen was opened before going offline"

        ctx.set_offline(True)
        httpd.shutdown()
        httpd.server_close()

        start()
        open_firmware()
        page.locator(".k-sheet", has_text="firmware").first.wait_for()
        shot("firmware-offline")

        start()
        page.locator(".device-library-card", has_text="Hallway").first.click()
        page.get_by_role("button", name="How to bring it back").click()
        page.locator(".recover-steps").wait_for()
        shot("bring-back-offline")

        start()
        assert page.evaluate(FORGET_JS, FIRMWARE) >= 1
        ctx.new_cdp_session(page).send("Network.clearBrowserCache")
        open_firmware()
        dialog = page.get_by_role("alertdialog")
        dialog.wait_for()
        assert "couldn't be loaded" in dialog.inner_text(), dialog.inner_text()
        shot("not-loaded")
        dialog.get_by_role("button", name="Reload the app").click()
        page.locator(".screen--devices-lib").wait_for()
        dialog.wait_for(state="detached")
    finally:
        ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dist", type=Path)
    ap.add_argument("--shots", type=Path, help="write PNGs here (absolute path)")
    a = ap.parse_args()
    dist = a.dist or find_dist()
    ui_layout_check.ensure_browser()
    from playwright.sync_api import sync_playwright

    failed = 0
    with sync_playwright() as p:
        # Only the local server: the release list on GitHub must not decide the result.
        browser = p.chromium.launch(
            headless=True, args=["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"]
        )
        for viewport in layout_guard.VIEWPORTS:
            for theme in layout_guard.THEMES:
                try:
                    check(browser, dist, viewport, theme, a.shots)
                    print(f"PASS {viewport} {theme}", flush=True)
                except Exception as e:  # noqa: BLE001 - report every variant
                    failed += 1
                    print(f"FAIL {viewport} {theme}: {type(e).__name__}: {e}", flush=True)
        browser.close()
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
