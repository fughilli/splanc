"""UI layout guard: no crammed or overlapping controls (owner rule, 2026-11-18).

Reusable by any screen. A *scenario* opens a route of the built app (with
seeded localStorage, a faked network and optional interaction steps); the guard
renders it at phone (390x844) and desktop (1280x800) widths in light and dark,
collects every visible interactive element and fails when

  * two interactive elements overlap,
  * two interactive elements sit closer than ``MIN_GAP_PX`` (8 px), or
  * an interactive element runs off the side of the viewport (a squeezed row), or
  * an interactive element spills out of the card it sits in (its nearest bordered or
    filled box): a row too wide for its card, drawn over the card's edge.

Controls that are deliberately joined (a segmented control's segments, a
password field's show/hide eye) are exempt among themselves: mark the
container with ``data-layout-joined`` or list its selector in ``JOINED``.

The geometry (:func:`find_violations`) is pure and unit-tested without a
browser (``//tools/ui_layout:layout_guard_test``); the browser half is
``bazel run //tools/ui_layout:ui_layout_check``.
"""

from __future__ import annotations

import dataclasses
import functools
import http.server
import json
import os
import socketserver
import threading
from pathlib import Path
from typing import Callable

MIN_GAP_PX = 8.0
# Sub-pixel rounding slack (layout lands on fractional pixels).
EPS = 0.5

VIEWPORTS = {
    "phone": {"width": 390, "height": 844},
    "desktop": {"width": 1280, "height": 800},
}
THEMES = ("light", "dark")

# Every wait is a readiness wait: it returns the moment the element (or state) is
# there, and this is only the ceiling. It used to be a fixed 8 s per action (15 s for
# some waits, 1.2 s of sleep after load), which a busy build host overran: the cold app
# boot alone took longer, and the check failed on a correct screen. Generous, bounded,
# and named in the failure.
READY_TIMEOUT_MS = int(os.environ.get("UI_LAYOUT_READY_TIMEOUT_MS", "90000"))
# The app has mounted: #app has rendered a screen (shell or a full-page flow).
APP_MOUNTED = "#app > *"


class NotReady(AssertionError):
    """A wait reached its ceiling: what was awaited, and for how long."""


def _ready(what: str, fn: Callable[[], object]) -> object:
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 - Playwright's TimeoutError, re-raised named
        if "Timeout" not in type(e).__name__ and "Timeout" not in str(e):
            raise
        raise NotReady(
            f"{what}: not ready after {READY_TIMEOUT_MS / 1000:.0f} s"
            " (UI_LAYOUT_READY_TIMEOUT_MS raises the ceiling)"
        ) from e


# What counts as interactive.
INTERACTIVE = (
    "button, a.k-btn, a[role=button], [role=button], [role=radio], [role=tab], [role=switch],"
    " input:not([type=hidden]), select, textarea"
)
# Containers whose interactive children are one joined control.
JOINED = (".settings-seg", ".k-pw", "[role=tablist]", ".fxlayout-tablist", "[data-layout-joined]")

# Collects the rects (viewport coordinates; every rect shares the same scroll
# state, so pairwise geometry holds even below the fold).
COLLECT_JS = r"""
([rootSel, sel, joinedSel]) => {
  const roots = [...document.querySelectorAll(rootSel)];
  const out = [];
  const seen = new Set();
  let id = 0;
  for (const root of roots) {
    for (const el of root.querySelectorAll(sel)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      // What is on screen of it: clipped by every scrolling / clipping ancestor (a tab
      // scrolled out of a tab strip is neither crammed nor off screen).
      const b = el.getBoundingClientRect();
      const r = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ps = getComputedStyle(p);
        if (ps.overflowX === 'visible' && ps.overflowY === 'visible') continue;
        const c = p.getBoundingClientRect();
        if (ps.overflowX !== 'visible') { r.left = Math.max(r.left, c.left); r.right = Math.min(r.right, c.right); }
        if (ps.overflowY !== 'visible') { r.top = Math.max(r.top, c.top); r.bottom = Math.min(r.bottom, c.bottom); }
      }
      r.width = r.right - r.left;
      r.height = r.bottom - r.top;
      if (r.width < 1 || r.height < 1) continue;
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      if (el.closest('[hidden]') || el.getClientRects().length === 0) continue;
      // Inside a closed <details> (not its summary): not rendered, though Chrome still
      // reports the box (the Advanced ▸ Relay field of Live via bridge's pairing card).
      const det = el.parentElement && el.parentElement.closest('details:not([open])');
      if (det && !el.closest('summary')) continue;
      // A visually-hidden native control (custom checkbox / radio skins).
      if (r.width <= 2 && r.height <= 2) continue;
      const joined = el.parentElement && el.parentElement.closest(joinedSel);
      // The card it sits in: the nearest ancestor drawn as a box (a border or a fill),
      // not itself a control. A control wider than its card spills over the card's edge.
      let box = null;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.matches(sel)) continue;
        const ps = getComputedStyle(p);
        if (ps.display === 'inline' || ps.display === 'contents') continue;
        const bordered = ['Top', 'Right', 'Bottom', 'Left'].some(
          (k) => parseFloat(ps['border' + k + 'Width']) > 0 && ps['border' + k + 'Style'] !== 'none');
        const filled = ps.backgroundColor !== 'rgba(0, 0, 0, 0)' && ps.backgroundColor !== 'transparent';
        if (!bordered && !filled) continue;
        const c = p.getBoundingClientRect();
        box = { x: c.left, y: c.top, w: c.width, h: c.height,
                label: (p.className || p.tagName).toString().trim().split(/\s+/)[0].slice(0, 32) };
        break;
      }
      if (!el.dataset.layoutId) el.dataset.layoutId = String(++id);
      out.push({
        id: el.dataset.layoutId,
        x: r.left, y: r.top, w: r.width, h: r.height,
        tag: el.tagName.toLowerCase(),
        label: (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.className || '')
          .toString().trim().replace(/\s+/g, ' ').slice(0, 48),
        joined: joined ? (joined.dataset.layoutGroup || (joined.dataset.layoutGroup = 'g' + (++id))) : null,
        box,
        // ancestors that are themselves interactive (a control nested in a card button)
        ancestors: (() => {
          const a = [];
          for (let p = el.parentElement; p; p = p.parentElement) {
            if (p.dataset && p.dataset.layoutId) a.push(p.dataset.layoutId);
          }
          return a;
        })(),
      });
    }
  }
  return { elements: out, viewport: { w: document.documentElement.clientWidth, h: window.innerHeight } };
}
"""


@dataclasses.dataclass(frozen=True)
class Violation:
    kind: str  # "overlap" | "gap" | "offscreen" | "spill"
    a: str
    b: str
    detail: str

    def __str__(self) -> str:
        return (
            f"{self.kind}: {self.a!r} / {self.b!r} ({self.detail})"
            if self.b
            else f"{self.kind}: {self.a!r} ({self.detail})"
        )


def _gap(a: dict, b: dict) -> tuple[float, float, float]:
    """(dx, dy, overlap_area) between two rects; dx/dy are the empty space
    between them along each axis (0 when their projections overlap)."""
    ax2, ay2, bx2, by2 = a["x"] + a["w"], a["y"] + a["h"], b["x"] + b["w"], b["y"] + b["h"]
    dx = max(b["x"] - ax2, a["x"] - bx2, 0.0)
    dy = max(b["y"] - ay2, a["y"] - by2, 0.0)
    ox = min(ax2, bx2) - max(a["x"], b["x"])
    oy = min(ay2, by2) - max(a["y"], b["y"])
    area = ox * oy if ox > 0 and oy > 0 else 0.0
    return dx, dy, area


def find_violations(
    elements: list[dict], viewport_w: float | None = None, min_gap: float = MIN_GAP_PX
) -> list[Violation]:
    """Pure geometry over collected rects (see COLLECT_JS for the fields)."""
    out: list[Violation] = []
    for i, a in enumerate(elements):
        # Joined controls are exempt from the pairwise checks only: a segmented
        # bar that runs off the screen is still a squeezed row.
        if viewport_w is not None:
            if a["x"] < -EPS or a["x"] + a["w"] > viewport_w + EPS:
                out.append(
                    Violation(
                        "offscreen",
                        a["label"],
                        "",
                        f"x={a['x']:.0f}..{a['x'] + a['w']:.0f} of {viewport_w:.0f}px",
                    )
                )
        box = a.get("box")
        if box:
            over = max(
                box["x"] - a["x"],
                box["y"] - a["y"],
                a["x"] + a["w"] - (box["x"] + box["w"]),
                a["y"] + a["h"] - (box["y"] + box["h"]),
            )
            if over > EPS:
                out.append(
                    Violation(
                        "spill", a["label"], box["label"], f"{over:.0f}px past its card's edge"
                    )
                )
        for b in elements[i + 1 :]:
            if a.get("joined") and a.get("joined") == b.get("joined"):
                continue
            if a["id"] in b.get("ancestors", []) or b["id"] in a.get("ancestors", []):
                continue
            dx, dy, area = _gap(a, b)
            if area > EPS:
                out.append(Violation("overlap", a["label"], b["label"], f"{area:.0f}px² overlap"))
                continue
            gap = max(dx, dy)
            if gap < min_gap - EPS:
                out.append(
                    Violation(
                        "gap", a["label"], b["label"], f"{gap:.1f}px apart, need ≥{min_gap:.0f}px"
                    )
                )
    return out


# -- browser half -------------------------------------------------------------------------


@dataclasses.dataclass
class Scenario:
    """One screen state to render and check.

    id:      file-name-safe id (screenshots: <id>-<viewport>-<theme>.png)
    route:   the app hash route, e.g. "#/settings/ai" (may carry ?query=)
    search:  a location.search to load with (e.g. "?checkout=success")
    seed:    localStorage key -> value set before the app boots
    steps:   interaction after load: ("click", selector) | ("fill", selector, text)
             | ("click_if", selector) (only when it is on the page: a tab that
             exists at one viewport and not the other)
             | ("check", selector) | ("wait", ms) | ("wait_for", selector)
             | ("relaunch",) (loads the current URL without its route hash)
             | ("press", selector, key) | ("hover", selector) (forced: the pointer
             lands on the element's box even under an overlay, e.g. a textarea)
             | ("in_view", selector) (fails unless it is wholly on screen: not
             scrolled out of a strip or clipped)
             | ("drag", selector, [(fx, fy), ...], release) (a mouse drag through
             points given as fractions of the element's box; release=False leaves
             the button down, e.g. a lasso in progress)
    network: makes a per-run request handler: handler(route, request) -> bool
             (True = handled); everything else off-origin is blocked
    root:    where to look for controls (the screen, not the app chrome)
    settle_ms: extra wait after the steps (animations, polling)
    expect:  a selector that must be visible once settled (proves the scenario
             reached the intended screen, not an error or fallback state)
    init_js: extra script run before the app boots (e.g. a fake Capacitor
             runtime + native plugin for the iOS-app screens)
    no_controls: the screen has nothing to press by design (a system sheet is
             up); `expect` still proves it rendered
    """

    id: str
    route: str
    search: str = ""
    seed: dict[str, str] = dataclasses.field(default_factory=dict)
    steps: list[tuple] = dataclasses.field(default_factory=list)
    network: Callable[[], Callable] | None = None
    root: str = ".shell-outlet, .k-sheet"
    settle_ms: int = 700
    expect: str | None = None
    init_js: str = ""
    no_controls: bool = False


BASE_SEED = {
    "ledmapper.tour": json.dumps({"dismissed": True, "hintSeen": True, "completed": []}),
    "ledmapper.aiHintDismissed": "1",
}


def seed_js(seed: dict[str, str], theme: str) -> str:
    items = {**BASE_SEED, **seed}
    lines = [f"localStorage.setItem({json.dumps(k)}, {json.dumps(v)});" for k, v in items.items()]
    # Theme + no splash, merged into any seeded appearance.
    lines.append(
        "try { const a = JSON.parse(localStorage.getItem('ledmapper.appearance') || '{}');"
        f" a.splash = false; a.mode = {json.dumps(theme)};"
        " localStorage.setItem('ledmapper.appearance', JSON.stringify(a)); } catch (e) {}"
    )
    # Run once per page load only (a reload must not reset what the app wrote).
    return (
        "if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1');\n"
        + "\n".join(lines)
        + "\n}"
    )


def serve(root: Path) -> tuple[socketserver.TCPServer, int]:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a, **k):
            pass

    handler = functools.partial(Quiet, directory=str(root))
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


# "" when `el` is wholly visible: inside the viewport and inside every ancestor that
# clips or scrolls (a tool scrolled out of a strip is clipped); else what clips it.
IN_VIEW_JS = """
(el) => {
  const b = el.getBoundingClientRect();
  if (b.width === 0 || b.height === 0) return 'not rendered';
  const tol = 1;
  if (b.left < -tol || b.top < -tol || b.right > innerWidth + tol || b.bottom > innerHeight + tol)
    return `outside the ${innerWidth}x${innerHeight} viewport`;
  for (let a = el.parentElement; a; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const r = a.getBoundingClientRect();
    if (b.left < r.left - tol || b.right > r.right + tol || b.top < r.top - tol || b.bottom > r.bottom + tol)
      return `clipped by .${[...a.classList].join('.')} (x=${Math.round(b.left)}..${Math.round(b.right)}`
        + ` of ${Math.round(r.left)}..${Math.round(r.right)})`;
  }
  return '';
}
"""


TOPS_JS = "(els, n) => els.slice(0, n).map((e) => Math.round(e.getBoundingClientRect().top))"


def run_steps(page, steps: list[tuple]) -> None:
    for i, st in enumerate(steps):
        try:
            run_step(page, st)
        except Exception as e:  # name the step: a timeout alone doesn't say which
            raise RuntimeError(f"step {i + 1}/{len(steps)} {st!r}: {e}") from e
        page.wait_for_timeout(250)


def run_step(page, st: tuple) -> None:
    op = st[0]
    T = READY_TIMEOUT_MS
    sel = st[1] if len(st) > 1 else ""
    what = f"{op} {sel!r}"
    if op == "click":
        _ready(what, lambda: page.locator(sel).first.click(timeout=T))
    elif op == "click_if":
        loc = page.locator(sel)
        if loc.count() > 0:
            _ready(what, lambda: loc.first.click(timeout=T))
    elif op == "fill":
        _ready(what, lambda: page.locator(sel).first.fill(st[2], timeout=T))
    elif op == "check":
        _ready(what, lambda: page.locator(sel).first.check(timeout=T))
    elif op == "press":
        _ready(what, lambda: page.locator(sel).first.press(st[2], timeout=T))
    elif op == "hover":
        _ready(what, lambda: page.locator(sel).first.hover(force=True, timeout=T))
    elif op == "drag":
        box = _ready(what, lambda: page.locator(sel).first.bounding_box(timeout=T))
        pts = [(box["x"] + fx * box["width"], box["y"] + fy * box["height"]) for fx, fy in st[2]]
        page.mouse.move(*pts[0])
        page.mouse.down()
        for x, y in pts[1:]:
            page.mouse.move(x, y, steps=4)
        if len(st) < 4 or st[3]:
            page.mouse.up()
    elif op == "css":  # inject a stylesheet (the guard's self-test crams a row)
        page.add_style_tag(content=sel)
    elif op == "in_view":  # on screen without scrolling: not clipped by a scroller
        clipped = _ready(what, lambda: page.locator(sel).first.evaluate(IN_VIEW_JS, timeout=T))
        if clipped:
            raise AssertionError(f"{sel} is not fully on screen: {clipped}")
    elif op == "side_by_side":  # the first st[2] matches share a row (tiles, not full-width rows)
        tops = _ready(what, lambda: page.locator(sel).evaluate_all(TOPS_JS, st[2]))
        if len(tops) < st[2] or max(tops) - min(tops) > 1:
            raise AssertionError(f"the first {st[2]} {sel} are not side by side: tops {tops}")
    elif op == "wait":
        page.wait_for_timeout(st[1])  # a settle delay (animations), never a readiness wait
    elif op == "wait_for":
        # A scenario's own number is a floor from before the ceiling; the ceiling rules.
        t = max(T, st[2]) if len(st) > 2 else T
        _ready(what, lambda: page.locator(sel).first.wait_for(timeout=t))
    elif op == "relaunch":
        page.goto(page.url.split("#", 1)[0], wait_until="load", timeout=T)
        wait_app_mounted(page)
    else:
        raise ValueError(f"unknown step {op!r}")


def wait_app_mounted(page) -> None:
    """The app booted, rendered its first screen and fetched its lazy chunks (no request
    for 500 ms). Replaces a fixed 1.2 s sleep, which a busy host overran."""
    _ready(
        "app mounted (#app has a screen)",
        lambda: page.locator(APP_MOUNTED).first.wait_for(
            state="attached", timeout=READY_TIMEOUT_MS
        ),
    )
    _ready(
        "app idle (lazy chunks loaded)",
        lambda: page.wait_for_load_state("networkidle", timeout=READY_TIMEOUT_MS),
    )


def check_page(page, root: str) -> tuple[list[Violation], int]:
    """(violations, how many interactive elements were checked)."""
    res = page.evaluate(COLLECT_JS, [root, INTERACTIVE, ", ".join(JOINED)])
    return find_violations(res["elements"], res["viewport"]["w"]), len(res["elements"])


def run_scenarios(
    dist: Path,
    scenarios: list[Scenario],
    shots_dir: Path | None = None,
    viewports: dict | None = None,
    themes: tuple = THEMES,
    log=print,
) -> dict[str, list[Violation]]:
    """Render every scenario x viewport x theme; return violations per variant
    (and write <id>-<viewport>-<theme>.png when shots_dir is set)."""
    from playwright.sync_api import sync_playwright

    viewports = viewports or VIEWPORTS
    httpd, port = serve(dist)
    origin = f"http://127.0.0.1:{port}"
    results: dict[str, list[Violation]] = {}
    if shots_dir:
        shots_dir.mkdir(parents=True, exist_ok=True)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            for sc in scenarios:
                for vname, vp in viewports.items():
                    for theme in themes:
                        key = f"{sc.id}-{vname}-{theme}"
                        ctx = browser.new_context(
                            viewport=vp, device_scale_factor=2, color_scheme=theme
                        )
                        ctx.add_init_script(seed_js(sc.seed, theme))
                        if sc.init_js:
                            ctx.add_init_script(sc.init_js)
                        handler = sc.network() if sc.network else None

                        def on_route(route, request, handler=handler):
                            if request.url.startswith(origin):
                                return route.continue_()
                            if handler and handler(route, request):
                                return None
                            return route.abort()  # no real network, ever

                        ctx.route("**/*", on_route)
                        page = ctx.new_page()
                        # A busy host on demand (UI_LAYOUT_CPU_THROTTLE=N: Chrome runs N
                        # times slower), to check the waits are readiness, not timing.
                        throttle = float(os.environ.get("UI_LAYOUT_CPU_THROTTLE", "1"))
                        if throttle > 1:
                            ctx.new_cdp_session(page).send(
                                "Emulation.setCPUThrottlingRate", {"rate": throttle}
                            )
                        errors: list[str] = []
                        n = 0
                        page.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
                        try:
                            page.goto(
                                f"{origin}/index.html{sc.search}{sc.route}",
                                wait_until="load",
                                timeout=READY_TIMEOUT_MS,
                            )
                            wait_app_mounted(page)
                            run_steps(page, sc.steps)
                            if sc.expect:
                                # Wait for the screen itself, not just a fixed
                                # delay: a cold first load (lazy chunks, a busy
                                # machine) can render the screen late. A timeout
                                # (READY_TIMEOUT_MS) falls through to the "state"
                                # failure, which names the selector.
                                try:
                                    page.locator(sc.expect).first.wait_for(
                                        state="visible", timeout=READY_TIMEOUT_MS
                                    )
                                except Exception:  # noqa: BLE001 - reported below
                                    pass
                            page.wait_for_timeout(sc.settle_ms)
                            v, n = check_page(page, sc.root)
                            if sc.expect and not page.locator(sc.expect).first.is_visible():
                                v.append(
                                    Violation(
                                        "state",
                                        sc.expect,
                                        "",
                                        "expected element not visible: wrong screen",
                                    )
                                )
                            if n == 0 and not sc.no_controls:
                                v.append(
                                    Violation(
                                        "empty",
                                        sc.root,
                                        "",
                                        "no interactive elements found: wrong root or the screen didn't render",
                                    )
                                )
                        except Exception as e:  # a scenario that can't be driven is a failure too
                            v = [
                                Violation(
                                    "error",
                                    str(e).splitlines()[0][:160],
                                    "",
                                    "scenario failed to run",
                                )
                            ]
                        if errors:
                            v.append(
                                Violation(
                                    "pageerror",
                                    errors[0][:160],
                                    "",
                                    f"{len(errors)} uncaught error(s)",
                                )
                            )
                        results[key] = v
                        log(
                            ("FAIL " if v else "ok   ")
                            + f"{key} ({n} controls)"
                            + "".join(f"\n       {x}" for x in v)
                        )
                        if shots_dir:
                            shoot(page, shots_dir / f"{key}.png", vp)
                        ctx.close()
            browser.close()
    finally:
        httpd.shutdown()
    return results


def shoot(page, path: Path, vp: dict) -> None:
    """Screenshot the whole screen: grow the viewport to the scrolled content
    so a review shot shows everything below the fold too."""
    # What is still hidden: the page's scroller and an open sheet's (its body scrolls;
    # in keyboard-compact mode the sheet itself). A sheet is a share of the viewport
    # (85vh), so one step can fall short: grow until nothing is hidden (bounded).
    hidden_js = (
        "() => { const extra = (el) => el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;"
        " const o = document.querySelector('.shell-outlet');"
        " const sheets = [...document.querySelectorAll("
        "'.k-sheet-layer .k-sheet, .k-sheet-layer .k-sheet > :nth-child(2)')];"
        " return Math.max(extra(o), ...sheets.map(extra), 0); }"
    )
    try:
        h = vp["height"]
        for _ in range(4):
            extra = page.evaluate(hidden_js)
            if extra < 1 or h >= 3200:
                break
            h = int(min(h + extra / 0.85 + 1, 3200))
            page.set_viewport_size({"width": vp["width"], "height": h})
            page.wait_for_timeout(300)
        page.screenshot(path=str(path))
        page.set_viewport_size(vp)
    except Exception:
        page.screenshot(path=str(path))
