"""Pure logic for the agent crossfade HITL gate (hitl_crossfade.py).

The driver runs the agent's MCP `crossfade_to` against analyzer-tapped players
(one or several, with and without `lead_ms`) and records, per scenario: how long
the call took, the decks the player reports afterwards, a per-frame colour series
off the LED wire (the logic analyzer's `timing` op with decoded pixels), and
whether a `set_uniforms` afterwards still lands. This module holds the effects,
reads the wire series and grades it; it is unit-tested in
//pi/hitl/tests:test_crossfade_core.

Wire colours: the two effects are pure red and pure green, so a frame's position
in the fade is its green share g / (r + g). The wire carries colour-corrected
bytes, so that share is not linear in the crossfade position, but both channels go
through the same curve: it is monotonic, 0 at red, 1 at green, and 0.5 at the
crossfade's midpoint. The fade's length on the wire is measured from the last
frame still at the start colour to the first frame at the end colour; gamma and
8-bit rounding hide the first and last few percent of a linear fade, so a fade of
S seconds measures a little under S (FADE_MIN_FRACTION), never ~0 (a cut).
"""

from __future__ import annotations

import statistics
import struct
from dataclasses import dataclass, field

PASS, FAIL, SKIP = "pass", "fail", "skip"

# A frame counts as "at" the start / end colour within this much green share. Tight:
# the wire is gamma-corrected (~2.8 on the rig's C6s), so a 4 % share tolerance hid
# a quarter of a linear fade at each end; at 0.5 % a 3 s fade reads ~2.3 s.
AT_TOL = 0.005
# A frame whose r + g is below this is dark (no colour to read).
DARK = 6
# A linear fade of S s must show on the wire for at least this share of S (gamma
# and 8-bit rounding eat the ends), and at most S plus FADE_SLACK_S.
FADE_MIN_FRACTION = 0.6
FADE_SLACK_S = 0.5
# Intermediate frames a fade must show per second of fade (the C6 renders 25-60 fps;
# a cut shows none, a fade stepped by a stalled bridge shows a handful).
MIN_STEPS_PER_S = 5.0
# The green share may move backwards by at most this between frames (noise, 8-bit).
MAX_REVERSAL = 0.06
# Several players faded on the shared time base (apply_at, the default lead) reach
# the midpoint within this of each other; without a lead (lead_ms 0) the hub still
# runs one clock, so the bound is looser.
SKEW_SCHEDULED_MS = 150.0
SKEW_UNSCHEDULED_MS = 400.0

RED = """// crossfade HITL: solid red
uniform float level : 0.0 .. 1.0 = 1.0;
vec3 shade(Led led) { return vec3(level, 0.0, 0.0); }
"""

GREEN = """// crossfade HITL: solid green
uniform float level : 0.0 .. 1.0 = 1.0;
vec3 shade(Led led) { return vec3(0.0, level, 0.0); }
"""

# The show's ball effect (14 float uniforms, each with a doc comment) has a
# 1921-byte uniform manifest. An effect like that is the case the small RED/GREEN
# never exercise: the player's get_effect_uniforms reply (manifest + every current
# value) no longer fits its 2 KB reply buffer. WIDE_* rebuild that shape.
WIDE_DOC = "a description, as shows have"


def wide_source(rgb: tuple[float, float, float], extra: int = 11) -> str:
    """Solid `rgb` * level, plus `extra` documented float uniforms it never reads,
    so its manifest is show-sized (12 uniforms, ~1.9 KB: the ball's is 1921 B)."""
    lines = [f"// crossfade HITL: solid {rgb} with a show-sized uniform manifest"]
    lines.append("uniform float level : 0.0 .. 1.0 = 1.0;   // output level (the one the test drives)")
    for i in range(extra):
        lines.append(f"uniform float knob{i:02d} : 0.0 .. 8.0 step 1.0 = 0.0;   // knob {i}: {WIDE_DOC}")
    r, g, b = rgb
    lines.append(f"vec3 shade(Led led) {{ return vec3({r:.1f}, {g:.1f}, {b:.1f}) * level; }}")
    return "\n".join(lines) + "\n"


WIDE_GREEN = wide_source((0.0, 1.0, 0.0))
WIDE_RED = wide_source((1.0, 0.0, 0.0))


def manifest_len(fxb: bytes) -> int:
    """The uniform manifest's length in a .fxb (header: magic(4) ver flags n_state
    n_uniform_slots manifest_len(u16 LE) ...)."""
    return struct.unpack_from("<H", fxb, 8)[0] if len(fxb) >= 10 else 0


def uniforms_reply_bytes(manifest: int, uniforms: int, effect_id: str, deck: int = 0) -> int:
    """An estimate of the player's EffectUniforms reply (envelope + id + manifest +
    one current value per float uniform): what must fit its 2048-byte reply
    buffer (main.cpp `tx`, ffi.rs write_arm)."""

    def field(n: int) -> int:
        return 1 + len(_varint(n)) + n

    body = field(len(effect_id.encode())) + field(manifest)
    body += uniforms * field(2 + 2 + 4)  # UniformValue{slot, packed float}
    body += 2 if deck else 0
    return 1 + len(_varint(body)) + body


def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


# -- the wire ---------------------------------------------------------------------


def frame_share(pixels: list, leds: int) -> float | None:
    """The median green share g / (r + g) over the first `leds` pixels of a frame
    (None: dark or no pixels)."""
    px = [p for p in (pixels or [])[:leds]]
    if not px:
        return None
    r = statistics.median(p["r"] for p in px)
    g = statistics.median(p["g"] for p in px)
    if r + g < DARK:
        return None
    return g / (r + g)


def frame_level(pixels: list, leds: int) -> float | None:
    """The median of the brightest channel over the first `leds` pixels (0..255)."""
    px = [p for p in (pixels or [])[:leds]]
    if not px:
        return None
    return statistics.median(max(p["r"], p["g"], p["b"]) for p in px)


def share_series(frames: list, leds: int) -> list[tuple[float, float]]:
    """(t seconds since the capture started, green share) for every frame with
    decoded pixels that isn't dark."""
    out = []
    for f in frames or []:
        if f.get("truncated"):
            continue
        s = frame_share(f.get("pixels") or [], leds)
        if s is not None:
            out.append((f["start_us"] / 1e6, s))
    return out


@dataclass
class Fade:
    """What one channel's series shows: a fade from `start` to `end`."""

    start: float  # green share wanted at the start (0 red, 1 green)
    end: float
    frames: int = 0  # frames read
    began_s: float | None = None  # last frame at the start colour (before it moved)
    landed_s: float | None = None  # first frame at the end colour (staying there)
    mid_s: float | None = None  # first frame past the midpoint
    steps: int = 0  # frames strictly between the two colours
    reversal: float = 0.0  # the largest backwards move between frames
    note: str = ""

    @property
    def seconds(self) -> float | None:
        if self.began_s is None or self.landed_s is None:
            return None
        return self.landed_s - self.began_s

    @property
    def moved(self) -> bool:
        return self.landed_s is not None


def read_fade(series: list[tuple[float, float]], start: float, end: float) -> Fade:
    """Find the fade start -> end in a share series."""
    fd = Fade(start=start, end=end, frames=len(series))
    if not series:
        fd.note = "no lit frames on the wire"
        return fd
    up = end > start

    def at(v: float, target: float) -> bool:
        return abs(v - target) <= AT_TOL

    # Landed: the first frame from which every later frame stays at the end colour.
    landed_i = None
    for i in range(len(series) - 1, -1, -1):
        if at(series[i][1], end):
            landed_i = i
        else:
            break
    if landed_i is None:
        fd.note = f"never reached the end colour (last share {series[-1][1]:.2f})"
        return fd
    # Began: the last frame at the start colour before it first left it (a later
    # jump back to the start colour is a reversal inside the fade, not its start).
    began_i = None
    for i in range(landed_i):
        if at(series[i][1], start):
            began_i = i
        else:
            break
    if began_i is None:
        fd.note = "already at the end colour when the capture began"
        fd.landed_s = series[landed_i][0]
        return fd
    fd.began_s = series[began_i][0]
    fd.landed_s = series[landed_i][0]
    mid = (start + end) / 2
    prev = series[began_i][1]
    for t, v in series[began_i + 1 : landed_i]:
        fd.steps += 1
        if fd.mid_s is None and ((v >= mid) if up else (v <= mid)):
            fd.mid_s = t
        back = (prev - v) if up else (v - prev)
        fd.reversal = max(fd.reversal, back)
        prev = v
    if fd.mid_s is None:
        fd.mid_s = fd.landed_s
    return fd


def grade_fade(fd: Fade, seconds: float) -> tuple[bool, str]:
    """Did the wire show a fade of about `seconds` (not a cut, not a stall)?"""
    if not fd.moved or fd.seconds is None:
        return False, fd.note or "no fade on the wire"
    took = fd.seconds
    lo = FADE_MIN_FRACTION * seconds
    hi = seconds + FADE_SLACK_S
    want_steps = int(MIN_STEPS_PER_S * seconds * FADE_MIN_FRACTION)
    why = (
        f"{took:.2f} s on the wire for {seconds:g} s (window {lo:.2f}..{hi:.2f}), "
        f"{fd.steps} intermediate frames (>= {want_steps}), max reversal {fd.reversal:.3f}"
    )
    ok = lo <= took <= hi and fd.steps >= want_steps and fd.reversal <= MAX_REVERSAL
    return ok, why


def still(series: list[tuple[float, float]], share: float) -> tuple[bool, str]:
    """A channel that must NOT fade: every lit frame at `share`."""
    if not series:
        return False, "no lit frames on the wire"
    off = [v for _, v in series if abs(v - share) > AT_TOL]
    return not off, f"{len(series)} frames, {len(off)} off {share:g}"


def skew_ms(a: Fade, b: Fade) -> float | None:
    """How far apart two channels passed the midpoint (ms)."""
    if a.mid_s is None or b.mid_s is None:
        return None
    return abs(a.mid_s - b.mid_s) * 1000.0


def split_channels(res: dict) -> dict[str, list]:
    """A timing-op response -> {channel: frames} (one channel or several)."""
    chans = res.get("channels")
    if chans:
        return {c["channel"]: c.get("frames") or [] for c in chans}
    ch = (res.get("capture") or {}).get("channel") or "primary"
    return {ch: res.get("frames") or []}


# -- the verdict ------------------------------------------------------------------


@dataclass
class Scenario:
    name: str
    players: list[str]
    lead_ms: int | None
    seconds: float
    checks: list[tuple[bool, str]] = field(default_factory=list)
    call_s: float | None = None
    hung: bool = False

    def check(self, ok: bool, what: str) -> None:
        self.checks.append((ok, what))
        print(f"[xf] {'PASS' if ok else 'FAIL'} {self.name}: {what}", flush=True)

    @property
    def ok(self) -> bool:
        return not self.hung and all(ok for ok, _ in self.checks)


def verdict(scenarios: list[Scenario], baseline_ok: bool) -> tuple[str, str]:
    """SKIP when the baseline (a plain deploy lighting the wire) never held: the
    bench, not the feature. Otherwise any failed check or hung call is a FAIL."""
    if not baseline_ok:
        return SKIP, "baseline deploy never lit the wire (bench)"
    bad = [s for s in scenarios if not s.ok]
    if bad:
        return FAIL, "; ".join(
            f"{s.name}: " + ("hung" if s.hung else ", ".join(w for ok, w in s.checks if not ok)) for s in bad
        )
    return PASS, f"{len(scenarios)} scenarios"


def result_line(scenarios: list[Scenario], status: str) -> str:
    parts = [f"status={status}"]
    for s in scenarios:
        call = "hung" if s.hung else (f"{s.call_s:.1f}s" if s.call_s is not None else "-")
        parts.append(f"{s.name}={'ok' if s.ok else 'FAIL'}({call})")
    return "RESULT crossfade " + " ".join(parts)
