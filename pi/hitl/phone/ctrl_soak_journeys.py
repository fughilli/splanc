"""The soak's user journeys: real taps and drags in the real app on the phone (in-env).

Every gesture goes through Chrome's input pipeline (ctrl_soak_cdp: touch events over
DevTools, found by selector and on-screen position), and every phone-state change
through adb, exactly what a user's finger and buttons do. Nothing here calls the app's
code directly: the soak sees what a user sees.

Selectors are the app's own (web/src/ui/screens: effectTune, deviceSheet, meshSection,
meshFlow, colorCorrection), as the mesh_app_e2e harness uses them.
"""

from __future__ import annotations

import json
import random
import re
import time

UNIFORM_SLIDERS = ".k-sheet .upanel-ctrl input[type=range]"
# The built-in effects only: a shared user effect lands at the top of "Your effects" and
# would shift every index (and a share the lamp refused has no sliders to tune).
EFFECT_CARDS = "button.library-card.map-row.fxhome-row--builtin"
OUTPUT_LEVEL = ".k-slider input[type=range]"
POWER_SWITCH = ".k-sheet button.k-switch[aria-label='Lamp power']"
MESH_SWITCH = ".mesh-section [role=switch]"

# A visible element (the n-th) whose text starts with / contains `text`, scrolled into
# view: its centre and rect in CSS px.
_FIND_TEXT_JS = """((sel, text, exact) => { const k = text.trim().toLowerCase();
  const lab = e => ((e.getAttribute('aria-label') || e.innerText || '') + '').trim().toLowerCase();
  const all = [...document.querySelectorAll(sel)].filter(e => { const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && (exact ? lab(e) === k : lab(e).includes(k)); });
  const e = all[all.length - 1]; if (!e) return null; e.scrollIntoView({block: 'center'});
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const covered = hit && hit !== e && !e.contains(hit) && !hit.contains(e)
    ? (hit.className || hit.tagName) + '' : '';
  return {x: r.left + r.width / 2, y: r.top + r.height / 2,
          x1: r.left, x2: r.right, y1: r.top, y2: r.bottom, covered}; })"""


# The biggest effect a lamp holds (firmware LM_FX_MAX_BYTES, led_caps.bzl): 4 KiB on a
# C6, 16 KiB on a P4. 7 bands compile to ~3.8 KB (a C6's near-full effect, one wss
# frame); 23 bands to ~10.5 KB (the owner's P4-sized effect: upload_chunk windows, the
# chunked path). Every lamp a share reaches must hold it, so 23 only for an all-P4 mesh.
SHARE_BANDS_C6 = 7
SHARE_BANDS_P4 = 23


def big_effect_source(variant: int = 0, bands: int = SHARE_BANDS_C6) -> str:
    """A user-style effect (~3.8 KB of bytecode at 7 bands, ~10.5 KB at 23): drifting
    coloured bands over a dark base. The work is in update()
    (once a frame), so shade() stays cheap on a C6. `variant` changes the colours' phases,
    so every share sends new bytes (a member never already holds it)."""
    v = 0.013 * variant
    out = [
        f"// Storm bands (ctrl soak share #{variant}): drifting coloured bands over a dark base.",
        "uniform float speed : 0.0 .. 2.0 = 0.4;",
        "uniform float glow  : 0.0 .. 1.0 = 0.6;",
        "uniform vec3  base  : color = 0.05, 0.07, 0.12;",
        f"state float pos[{bands}]; state float wid[{bands}];",
        f"state float cr[{bands}]; state float cg[{bands}]; state float cb[{bands}];",
        "state float ph;  // integrated phase: moving the speed slider never jumps",
        "void update() {",
        "  ph = mod(ph + dt * speed, 6283.0);",
        "  float t = ph;",
    ]
    for k in range(bands):
        a, b = 0.11 + 0.037 * k, 0.29 + 0.023 * ((k * 7) % 11)
        c = 0.5 + 0.13 * ((k * 5) % 7)
        out += [
            f"  pos[{k}] = 0.5 + 0.3 * sin(t * {a:.3f} + {0.1 * k:.2f}) * cos(t * {b:.3f} - {0.07 * k:.2f})"
            f" + 0.1 * sin(t * {a * 2.3:.3f} - {0.2 * k:.2f}) + 0.05 * cos(t * {b * 3.1:.3f} + {0.4 * k:.2f})"
            f" + 0.04 * sin(t * {c * 1.7:.3f} + {0.5 * k:.2f}) * sin(t * {a * 0.4:.3f});",
            f"  pos[{k}] = pos[{k}] - floor(pos[{k}]);",
            f"  wid[{k}] = 0.04 + 0.03 * (0.5 + 0.5 * sin(t * {c:.3f} + {0.3 * k:.2f}));",
            f"  cr[{k}] = glow * (0.5 + 0.5 * sin(t * {a * 0.7:.3f} + {k * 0.9 + v:.3f}));",
            f"  cg[{k}] = glow * (0.5 + 0.5 * sin(t * {b * 0.6:.3f} + {k * 1.7 + v:.3f}));",
            f"  cb[{k}] = glow * (0.5 + 0.5 * sin(t * {c * 0.5:.3f} + {k * 2.3 + v:.3f}));",
            f"  cr[{k}] = cr[{k}] * (0.8 + 0.2 * cos(t * {b * 1.3:.3f} + {k * 0.4:.2f}))"
            f" + 0.05 * cg[{k}] * sin(t * {a:.3f});",
            f"  cg[{k}] = cg[{k}] * (0.8 + 0.2 * cos(t * {c * 1.1:.3f} - {k * 0.6:.2f}))"
            f" + 0.05 * cb[{k}] * sin(t * {b:.3f});",
            f"  cb[{k}] = cb[{k}] * (0.8 + 0.2 * cos(t * {a * 1.9:.3f} + {k * 0.8:.2f}))"
            f" + 0.05 * cr[{k}] * sin(t * {c:.3f});",
        ]
    out += [
        "}",
        "vec3 shade(Led led) {",
        "  float y = led.uv.y;",
        "  vec3 c = base;",
        f"  for (int k = 0; k < {bands}; k = k + 1) {{",
        "    float d = abs(y - pos[k]);",
        "    if (d < wid[k]) { float f = 1.0 - d / wid[k];"
        " c = c + vec3(cr[k], cg[k], cb[k]) * (f * f * 0.5); }",
        "  }",
        "  return clamp(c, vec3(0.0), vec3(1.0));",
        "}",
    ]
    return "\n".join(out) + "\n"


class JourneyError(RuntimeError):
    """A journey could not complete (a control never appeared, a result never came)."""


class Journeys:
    def __init__(self, app, phone, rng: random.Random, log) -> None:
        self.app = app  # ctrl_soak_env.App
        self.phone = phone  # ctrl_soak_env.SoakPhone
        self.rng = rng
        self.log = log
        self.effect_index = 0

    # -- finding and tapping --------------------------------------------------------

    def find_text(self, sel: str, text: str, exact: bool = False) -> dict | None:
        return self.app.eval(
            f"{_FIND_TEXT_JS}({json.dumps(sel)}, {json.dumps(text)}, {json.dumps(exact)})"
        )

    def tap_text(self, sel: str, text: str, timeout: float = 10.0, exact: bool = False) -> None:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            r = self.find_text(sel, text, exact)
            if r:
                time.sleep(0.15)
                r = self.find_text(sel, text, exact) or r
                if r.get("covered"):
                    raise JourneyError(f"{text!r} is covered by {r['covered']!r}")
                self.app.cdp.tap(r["x"], r["y"])
                time.sleep(0.4)
                return
            time.sleep(0.3)
        raise JourneyError(f"no visible {sel!r} with text {text!r}")

    def wait_text(self, sel: str, text: str, timeout: float) -> None:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.find_text(sel, text):
                return
            time.sleep(0.5)
        raise JourneyError(f"{sel!r} never showed {text!r} ({timeout:.0f}s)")

    def hide_keyboard(self) -> None:
        """BACK closes the on-screen keyboard; with no keyboard up it would navigate
        back, so only when `dumpsys input_method` says it is showing."""
        shown = self.phone._shell("dumpsys", "input_method", capture=True, timeout=15)
        if "mInputShown=true" in shown:
            self.phone._shell("input", "keyevent", "KEYCODE_BACK")
            time.sleep(0.6)

    def dismiss_banners(self) -> None:
        """The PWA install prompt sits over the bottom of every screen (a user closes it
        once with its x)."""
        for _ in range(2):
            r = self.find_text("button", "Dismiss", exact=True)
            if not r:
                return
            self.app.cdp.tap(r["x"], r["y"])
            time.sleep(0.5)

    CLOSE_SEL = (
        ".k-sheet .k-sheet-head button[title=Close], .k-sheet button[aria-label=Close],"
        " .k-sheet button[title=Close]"
    )

    def close_sheets(self) -> None:
        for _ in range(5):
            r = self.app.rect(self.CLOSE_SEL)
            if not r:
                return
            # The top sheet's close button is the last one in the DOM.
            n = r.get("n", 1)
            r = self.app.rect(self.CLOSE_SEL, n - 1) or r
            self.app.cdp.tap(r["x"], r["y"])
            time.sleep(0.6)

    # -- the hammer's surfaces -------------------------------------------------------

    def open_tune(self, index: int | None = None) -> int:
        """The Effects tab, an effect tapped (it plays) and its tune sheet open with
        its sliders. Returns how many sliders it has."""
        if index is not None:
            self.effect_index = index
        self.close_sheets()
        self.app.go("#/effects")
        self.app.tap(EFFECT_CARDS, self.effect_index, timeout=15)
        end = time.monotonic() + 20
        while time.monotonic() < end:
            r = self.app.rect(UNIFORM_SLIDERS)
            if r:
                return int(r.get("n") or 1)
            txt = self.app.eval("(document.querySelector('.k-sheet') || {}).innerText || ''") or ""
            if "has an error" in txt or "No fixture connected" in txt:
                raise JourneyError(f"tune sheet: {txt[:160]!r}")
            time.sleep(0.4)
        raise JourneyError("the tune sheet's sliders never appeared")

    def sliders_ready(self) -> bool:
        return bool(self.app.rect(UNIFORM_SLIDERS))

    def drag_slider(self, sel: str, i: int, seconds: float, speed: float, on_move=None) -> int:
        """A finger on slider `i` moving back and forth for `seconds` (speed = sweeps
        per second over the track). Returns the number of moves sent."""
        r = self.app.rect(sel, i)
        if not r:
            raise JourneyError(f"slider {sel}[{i}] not visible")
        x1, x2, y = r["x1"] + 6, r["x2"] - 6, (r["y1"] + r["y2"]) / 2
        steps = max(2, int(seconds * 60))
        phase = self.rng.random()
        pts = []
        for k in range(steps):
            u = (phase + k / 60.0 * speed) % 2.0
            u = u if u <= 1.0 else 2.0 - u
            pts.append((x1 + (x2 - x1) * u, y + self.rng.uniform(-2, 2)))
        # Start the finger where the thumb is not, so the first move is a real change.
        self.app.cdp.drag(pts, step_s=1 / 60, on_move=on_move)
        return len(pts)

    def hammer_burst(self, seconds: float, on_move=None) -> int:
        """The background workload: drags over the tune sheet's sliders."""
        n = int(self.app.rect(UNIFORM_SLIDERS).get("n") or 1) if self.sliders_ready() else 0
        if not n:
            n = self.open_tune()
        i = self.rng.randrange(n)
        return self.drag_slider(UNIFORM_SLIDERS, i, seconds, self.rng.uniform(0.3, 1.5), on_move)

    # -- journeys --------------------------------------------------------------------

    def slider_flick(self, on_move=None) -> None:
        self.open_tune() if not self.sliders_ready() else None
        for _ in range(20):
            self.drag_slider(UNIFORM_SLIDERS, 0, self.rng.uniform(0.12, 0.25), 4.0, on_move)
            time.sleep(self.rng.uniform(0.02, 0.15))

    def slider_sweep(self, on_move=None) -> None:
        self.open_tune() if not self.sliders_ready() else None
        self.drag_slider(UNIFORM_SLIDERS, 0, 10.0, 0.1, on_move)

    def multi_slider(self, on_move=None) -> None:
        n = (
            self.open_tune()
            if not self.sliders_ready()
            else int(self.app.rect(UNIFORM_SLIDERS)["n"])
        )
        for k in range(10):
            self.drag_slider(UNIFORM_SLIDERS, k % n, self.rng.uniform(0.5, 1.5), 1.0, on_move)

    def brightness(self, on_move=None) -> None:
        self.close_sheets()
        self.app.go("#/settings/color-correction")
        self.app.wait(OUTPUT_LEVEL, 15)
        # Stay in the upper half: the lamp must stay visibly on.
        r = self.app.rect(OUTPUT_LEVEL)
        x1, x2, y = r["x1"] + (r["x2"] - r["x1"]) * 0.45, r["x2"] - 6, (r["y1"] + r["y2"]) / 2
        pts = []
        for k in range(8 * 60):
            u = (k / 60.0 * 0.7) % 2.0
            u = u if u <= 1.0 else 2.0 - u
            pts.append((x1 + (x2 - x1) * u, y))
        pts.append((x2, y))  # let go at full
        self.app.cdp.drag(pts, step_s=1 / 60, on_move=on_move)
        self.app.go("#/effects")

    def open_device_sheet(self, gateway_label: str) -> None:
        self.close_sheets()
        self.app.go("#/devices")
        self.device_row(gateway_label)
        self.tap_text(".k-sheet button", "Open device details", timeout=10)
        self.app.wait(".k-sheet .mesh-section, .k-sheet button.k-switch", 20)

    def ota_update(self, gateway_label: str, deadline_s: float = 300.0) -> dict:
        """Update the gateway over Wi-Fi the way a user does: Devices > its details >
        Firmware > "Update <lamp> over Wi-Fi" with the firmware this app build bundles
        (the soak stages a test-signed package, --ota). Watches the sheet's status until
        it says done or failed, and returns the status trail with times. A failure or a
        sheet still busy at the deadline is a JourneyError."""
        self.open_device_sheet(gateway_label)
        self.tap_text(".k-sheet button", "Firmware", timeout=10)
        self.wait_text(".k-sheet button", "over Wi-Fi", timeout=60)
        # The sheet starts on "GitHub releases"; the package the soak staged (signed for
        # the lamps' loader) is "This build (dev)". A user switches the same selector.
        switched = self.app.eval(
            "(() => { const s = [...document.querySelectorAll('.k-sheet select')].find(s =>"
            " [...s.options].some(o => o.value === 'bundled'));"
            " if (!s || s.value === 'bundled') return false; s.value = 'bundled';"
            " s.dispatchEvent(new Event('change', {bubbles: true})); return true; })()"
        )
        if switched:
            time.sleep(1.0)
            self.wait_text(".k-sheet button", "over Wi-Fi", timeout=60)
        r = self.app.eval(
            "(() => { const b = [...document.querySelectorAll('.k-sheet button')]"
            ".filter(b => /^Update .+ over Wi-Fi$/.test(b.textContent.trim())"
            " && b.getClientRects().length)[0];"
            " if (!b) return null; b.scrollIntoView({block: 'center'});"
            " const r = b.getBoundingClientRect();"
            " return {x: r.x + r.width / 2, y: r.y + r.height / 2,"
            " text: b.textContent.trim()}; })()"
        )
        if not r:
            raise JourneyError("no 'Update <lamp> over Wi-Fi' button in the firmware sheet")
        time.sleep(0.3)
        self.app.cdp.tap(r["x"], r["y"])
        t0 = time.time()
        trail: list[tuple[float, str]] = []
        outcome = "deadline"
        while time.time() - t0 < deadline_s:
            st = self.app.eval(
                "(() => { const s = document.querySelector('.flash-status');"
                " return s ? [s.className, s.textContent.trim()] : null; })()"
            )
            if st:
                cls, text = st
                if not trail or trail[-1][1] != text:
                    trail.append((round(time.time() - t0, 1), text[:160]))
                if "flash-status--ok" in cls:
                    outcome = "ok"
                    break
                if "flash-status--err" in cls:
                    outcome = "failed"
                    break
            time.sleep(0.5)
        res = {"outcome": outcome, "s": round(time.time() - t0, 1), "trail": trail}
        self.close_sheets()
        if outcome != "ok":
            last = trail[-1][1] if trail else "no status"
            raise JourneyError(f"update {outcome} after {res['s']}s: {last!r}; trail={trail[-6:]}")
        return res

    def power_toggle(self, gateway_label: str) -> None:
        self.open_device_sheet(gateway_label)
        self.app.tap(POWER_SWITCH, timeout=10)
        time.sleep(2.5)
        self.app.tap(POWER_SWITCH, timeout=10)
        time.sleep(1.5)
        on = self.app.eval(
            f"(document.querySelector({json.dumps(POWER_SWITCH)}) || {{}}).className || ''"
        )
        self.close_sheets()
        if "k-switch--on" not in (on or ""):
            raise JourneyError(f"lamp power did not come back on (switch {on!r})")

    def effect_change(self) -> None:
        n = (
            int((self.app.rect(EFFECT_CARDS) or {}).get("n") or 0)
            if self.app.eval("location.hash") == "#/effects"
            else 0
        )
        choices = [k for k in range(min(6, n or 6)) if k != self.effect_index]
        self.open_tune(self.rng.choice(choices))

    def share_effect(
        self, variant: int, deadline_s: float = 120.0, bands: int = SHARE_BANDS_C6
    ) -> dict:
        """Write a new effect and push it, the way a user does: Effects > New effect, the
        source into the editor, then Push (or auto-push on compile). With "Control the
        whole mesh" on, the app shares it with every member through the gateway; over
        4 KiB (P4 meshes) it goes as upload_chunk windows the gateway reassembles.
        Returns the editor's status trail; a failed push, a compile error or no answer
        by the deadline is a JourneyError."""
        src = big_effect_source(variant, bands)
        self.close_sheets()
        self.app.go("#/effects")
        self.tap_text("button", "New effect", timeout=15)
        # On a phone the Code pane can sit behind another tab (Uniforms): front it.
        end = time.monotonic() + 20
        while time.monotonic() < end and not self.app.rect("textarea.fxedit-code"):
            r = self.find_text("button.fxlayout-tab, .fxlayout-tab", "Code", exact=True)
            if r:
                self.app.cdp.tap(r["x"], r["y"])
            time.sleep(0.6)
        self.app.wait("textarea.fxedit-code", 5)
        time.sleep(0.8)
        # The textarea's own setter + an input event: what typing or a paste ends in
        # (several KB of typed keys would take minutes on a phone).
        self.app.eval(
            "(() => { const t = document.querySelector('textarea.fxedit-code');"
            " const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"
            " 'value').set; set.call(t, " + json.dumps(src) + ");"
            " t.dispatchEvent(new Event('input', {bubbles: true})); return true; })()"
        )
        t0 = time.time()
        trail: list[tuple[float, str]] = []
        pushed_by_hand = False
        outcome = "deadline"
        while time.time() - t0 < deadline_s:
            st = self.app.eval(
                "(() => { const s = document.querySelector('.fxedit-status');"
                " const d = [...document.querySelectorAll('.fxedit-muted')].map(e =>"
                " e.textContent.trim()).filter(x => /Pushed|push failed|Uploading/.test(x));"
                " return [s ? s.className : '', s ? s.textContent.trim() : '', d[0] || '']; })()"
            ) or ["", "", ""]
            cls, comp, dev = st
            for text in (comp, dev):
                if text and (not trail or trail[-1][1] != text):
                    trail.append((round(time.time() - t0, 1), text[:160]))
            if "fxedit-status--err" in cls:
                outcome = "compile_error"
                break
            if dev.startswith("Pushed"):
                outcome = "ok"
                break
            if dev.startswith("push failed"):
                outcome = "failed"
                break
            # Auto-push is on by default; if it is off (or never fired), press Push.
            if (
                "fxedit-status--ok" in cls
                and not dev
                and not pushed_by_hand
                and time.time() - t0 > 8
            ):
                # Push lives on the editor's Device tab (a phone shows one tab at a time).
                r = self.find_text("button.fxlayout-tab, .fxlayout-tab", "Device", exact=True)
                if r:
                    self.app.cdp.tap(r["x"], r["y"])
                    time.sleep(0.8)
                self.tap_text("button.k-actiontile", "Push", timeout=10, exact=True)
                pushed_by_hand = True
            time.sleep(0.4)
        res = {
            "outcome": outcome,
            "s": round(time.time() - t0, 1),
            "src_bytes": len(src),
            "pushed_by_hand": pushed_by_hand,
            "trail": trail,
        }
        if outcome != "ok":
            last = trail[-1][1] if trail else "no status"
            raise JourneyError(f"share {outcome} after {res['s']}s: {last!r}; trail={trail[-6:]}")
        return res

    def device_sheet(self, gateway_label: str) -> None:
        self.open_device_sheet(gateway_label)
        time.sleep(2.5)
        self.close_sheets()

    def mesh_control_toggle(self, gateway_label: str) -> None:
        self.open_device_sheet(gateway_label)
        self.app.tap(MESH_SWITCH, timeout=15)
        time.sleep(2.0)
        self.app.tap(MESH_SWITCH, timeout=15)
        time.sleep(1.0)
        state = self.app.eval(
            f"(document.querySelector({json.dumps(MESH_SWITCH)}) || {{}}).getAttribute?.('aria-checked')"
        )
        self.close_sheets()
        if state != "true":
            raise JourneyError(f"'Control the whole mesh' did not come back on ({state!r})")

    def reload(self) -> None:
        self.app.eval("location.reload(); true")

    # -- connecting and the mesh ------------------------------------------------------

    def device_row(self, label: str, timeout: float = 15.0) -> None:
        """Tap the lamp's row on the Devices tab. A lamp the app knows as a mesh member sits
        in its gateway's collapsed "Mesh members" section (the app keeps the mesh after
        the lamps leave it): open the collapsed sections first, as a user looking for it
        would."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.find_text("button.device-row", label):
                break
            heads = (
                self.app.eval(
                    "[...document.querySelectorAll('.device-mesh-group .device-collapse-head"
                    "[aria-expanded=false]')].filter(e => e.getClientRects().length).map(e => {"
                    " e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();"
                    " return [r.x + r.width / 2, r.y + r.height / 2]; })"
                )
                or []
            )
            if heads:
                self.app.cdp.tap(*heads[0])
                time.sleep(0.6)
                continue
            time.sleep(0.4)
        self.tap_text("button.device-row", label, timeout=max(1.0, end - time.monotonic()))

    def connect_to(self, label: str, timeout: float = 30.0, ip: str = "") -> None:
        """Devices tab, the lamp's row, Connect (what a user does to pick a fixture)."""
        self.close_sheets()
        self.app.go("#/devices")
        self.device_row(label)
        r = self.find_text(".k-sheet button", "Connect", exact=True)
        if r:
            self.app.cdp.tap(r["x"], r["y"])
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            # The row's label changes once the lamp tells the app its name: with the IP,
            # check the active device's address instead.
            active = self.active_ip_is(ip) if ip else self.active_label_has(label)
            if active and self.app.pill().startswith("connected"):
                self.close_sheets()
                return
            time.sleep(0.5)
        raise JourneyError(
            f"could not connect to {label!r} in {timeout:.0f}s (pill {self.app.pill()!r})"
        )

    def active_ip_is(self, ip: str) -> bool:
        act = self.app.eval("localStorage.getItem('ledmapper.activeDevice') || ''") or ""
        return ("-" + re.sub(r"[^a-z0-9]+", "-", ip, flags=re.I) + "-") in act + "-"

    def active_label_has(self, label: str) -> bool:
        active = (
            self.app.eval(
                "[...document.querySelectorAll('button.device-row')].filter(b => "
                "b.querySelector(\".device-dot[data-state='connected']\")).map(b => b.innerText)[0] || ''"
            )
            or ""
        )
        return label in active

    def create_mesh(
        self, gateway_label: str, member_labels: list[str], name: str, timeout: float = 240.0
    ) -> float:
        """Device ▸ Mesh ▸ Create a mesh: pick the members, name it, set up, joined.
        Returns the seconds from 'Create mesh' to 'Your mesh is ready'."""
        self.open_device_sheet(gateway_label)
        self.tap_text(".mesh-section button", "Create a mesh", timeout=20)
        self.wait_text(".cf-title", "Create a mesh", 15)
        self.tap_text("button", "Get started")
        self.wait_text(".cf-title", "Which fixtures?", 15)
        for lab in member_labels:
            ok = self.app.eval(
                "((lab) => { const row = [...document.querySelectorAll('.mf-pick-row')]"
                ".find(r => r.innerText.includes(lab)); if (!row) return false;"
                " const i = row.querySelector('input'); if (!i) return false;"
                " i.scrollIntoView({block: 'center'}); const r = i.getBoundingClientRect();"
                " return {x: r.left + r.width / 2, y: r.top + r.height / 2, on: i.checked}; })"
                f"({json.dumps(lab)})"
            )
            if not ok:
                raise JourneyError(f"mesh pick list has no row for {lab!r}")
            if not ok.get("on"):
                self.app.cdp.tap(ok["x"], ok["y"])
                time.sleep(0.3)
        self.tap_text("button", "Continue")
        self.wait_text(".cf-title", "Name your mesh", 15)
        r = self.app.rect(".cf-field input")
        if r and not (r.get("value") or "").strip():
            # Type the name as a user does (the on-screen keyboard), then put it away.
            self.app.cdp.tap(r["x"], r["y"])
            time.sleep(0.8)
            self.phone._shell("input", "text", name.replace(" ", "%s"))
            time.sleep(0.5)
            self.hide_keyboard()
        t0 = time.monotonic()
        self.tap_text("button", "Create mesh")
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.find_text(".cf-title", "Some fixtures didn't join"):
                rows = self.app.eval("(document.querySelector('.mf-steps') || {}).innerText || ''")
                raise JourneyError(f"mesh set-up: some fixtures didn't join: {rows[:300]!r}")
            if self.find_text(".cf-title", "All set up"):
                self.tap_text("button", "Continue")
            if self.find_text(".cf-title", "Your mesh is ready"):
                ready = time.monotonic() - t0
                self.tap_text("button", "Done")
                return ready
            time.sleep(1.0)
        rows = self.app.eval("(document.querySelector('.mf-steps') || {}).innerText || ''")
        title = self.app.eval("(document.querySelector('.cf-title') || {}).innerText || ''")
        raise JourneyError(f"mesh not ready in {timeout:.0f}s ({title!r}: {rows[:300]!r})")

    def mesh_control_on(self, gateway_label: str) -> None:
        self.open_device_sheet(gateway_label)
        self.app.wait(MESH_SWITCH, 30)
        state = self.app.eval(
            f"document.querySelector({json.dumps(MESH_SWITCH)}).getAttribute('aria-checked')"
        )
        if state != "true":
            self.app.tap(MESH_SWITCH)
            time.sleep(1.0)
        self.close_sheets()

    def member_remove(self, gateway_label: str, member_label: str) -> None:
        self.open_device_sheet(gateway_label)
        self.tap_text(".mesh-member", member_label, timeout=20)
        self.app.wait(".mesh-sheet", 10)
        self.tap_text(".mesh-sheet button", "Remove from mesh")
        self.app.wait(".k-confirm", 10)
        self.tap_text(".k-confirm button", "Remove", exact=True)
        time.sleep(2.0)
        self.close_sheets()

    def member_add(self, gateway_label: str, member_label: str, timeout: float = 180.0) -> None:
        self.open_device_sheet(gateway_label)
        self.tap_text(".mesh-section button", "Add a fixture to this mesh", timeout=20)
        self.wait_text(".cf-title", "Add to", 15)
        ok = self.app.eval(
            "((lab) => { const row = [...document.querySelectorAll('.mf-pick-row')]"
            ".find(r => r.innerText.includes(lab)); if (!row) return null;"
            " const i = row.querySelector('input'); i.scrollIntoView({block: 'center'});"
            " const r = i.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })"
            f"({json.dumps(member_label)})"
        )
        if not ok:
            raise JourneyError(f"add pick list has no row for {member_label!r}")
        self.app.cdp.tap(ok["x"], ok["y"])
        time.sleep(0.3)
        self.tap_text("button", "Add fixture")
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.find_text(".cf-title", "Some fixtures didn't join"):
                rows = self.app.eval("(document.querySelector('.mf-steps') || {}).innerText || ''")
                raise JourneyError(f"add: didn't join: {rows[:300]!r}")
            if self.find_text(".cf-title", "All set up"):
                self.tap_text("button", "Continue")
            if self.find_text(".cf-title", "Your mesh is ready"):
                self.tap_text("button", "Done")
                return
            time.sleep(1.0)
        raise JourneyError(f"add: mesh not ready in {timeout:.0f}s")
