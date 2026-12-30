"""Pure logic for the `map_stream` HITL: a large map upload must not starve the network.

No hardware here; unit-tested in //pi/hitl/tests:test_map_stream_core.

The app sends a map frame over one 4096-B window as `upload_chunk` windows; the last window
starts the decode, which streams the frame back off flash in 512-B blocks. Each block was a
newlib fread on an unbuffered FILE, which this toolchain's size-optimized newlib refills ONE
BYTE at a time (~65 us per byte on the C6): a 580-LED map's decode held loopTask 0.8-1.7 s,
and control messages sent meanwhile waited up to 1.7 s (hitl-rig-1, main). The gate:

1. loop gap: every `[net]` status window that overlaps an upload's span keeps
   loop_gap_max <= flash_render_core.LOOP_GAP_BUDGET_US (200 ms);
2. control during the upload: a set_uniforms probe every 100 ms from the first window to
   1 s after result_ready; every probe answered, the slowest within PROBE_MAX_MS;
3. the map survives a restart: after a reset get_stored_map returns the last map uploaded;
4. a reset during an upload leaves exactly the old map or exactly the new one.

(The rig resets the board through its EN line; it cannot cut USB power. A reset loses the
same state a power cut does: RAM, and any flash program in flight.)
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import flash_render_core as frc
from log_time import stamped

WINDOW = 4096  # the app's upload window (sendChunked)
PROBE_MAX_MS = 400.0  # loop gap budget (200 ms) + 200 ms for the air (rig-1 p99 ~100 ms)
XYZ_TOL = 4e-5  # F24: ~1.5e-5 relative, coordinates within +-1


def test_map(n: int, map_id: str, phase: float = 0.0) -> dict:
    """A submit_map flat message: n LEDs on a helix-ish path; `phase` makes two maps of the
    same size differ in every position."""
    leds = [
        {
            "id": i,
            "xyz": [
                round(i / max(1, n - 1), 6),
                round(math.sin(i * 0.37 + phase) * 0.5, 6),
                round(math.cos(i * 0.37 + phase) * 0.5, 6),
            ],
        }
        for i in range(n)
    ]
    return {"type": "submit_map", "map": {"map_id": map_id, "led_count": n, "leds": leds}}


def windows(frame: bytes, win: int = WINDOW) -> list[bytes]:
    """The frame as the app's upload windows (an empty frame is one empty window)."""
    return [frame[o : o + win] for o in range(0, len(frame), win)] or [b""]


def map_matches(got, want: dict, kept: int | None = None) -> tuple[bool, str]:
    """Does the stored OutputMap `got` (get_stored_map: the map re-encoded from the board's
    resident per-LED store) hold the map in `want` (test_map's flat message)? The board keeps
    positions for at most `kept` LEDs (its boot-time store; None: all) as F24 (~1.5e-5
    relative), so the first min(n, kept) LEDs must match within XYZ_TOL, and map_id and
    led_count exactly. Returns (ok, what differs)."""
    m = want["map"]
    n = len(m["leds"]) if kept is None else min(len(m["leds"]), kept)
    if got.map_id != m["map_id"]:
        return False, f"map_id {got.map_id!r} != {m['map_id']!r}"
    if got.led_count != m["led_count"] or len(got.leds) != n:
        return False, f"led_count {got.led_count}/{len(got.leds)} != {m['led_count']}/{n}"
    for g, w in zip(got.leds, m["leds"][:n]):
        if g.id != w["id"]:
            return False, f"LED id {g.id} != {w['id']}"
        if len(g.xyz) != 3 or any(abs(a - b) > XYZ_TOL for a, b in zip(g.xyz, w["xyz"])):
            return False, f"LED {w['id']} xyz {list(g.xyz)} != {w['xyz']}"
    return True, ""


def quantile(v: list[float], q: float) -> float:
    s = sorted(v)
    return s[min(len(s) - 1, int(q * len(s)))] if s else 0.0


@dataclass
class Upload:
    """One gated upload: its span (UTC epoch s), the probes' round trips (ms) and how many
    went unanswered."""

    leds: int
    t0: float
    t1: float
    rtt_ms: list[float] = field(default_factory=list)
    unanswered: int = 0
    windows: int = 0
    last_to_result_ms: float = 0.0


@dataclass
class Cut:
    """A reset during an upload: when it was fired, and which map the board held after."""

    label: str
    held: str  # "old" | "new" | "other: <why>" | "unreachable: <why>"


def gaps_in(text: str, uploads: list[Upload]) -> list[dict]:
    """Status windows overlapping an upload's span, each {a, b, gap_us, leds}."""
    lines = stamped(text, min((u.t0 for u in uploads), default=None))
    out = []
    for w in frc.loop_gaps(lines):
        for u in uploads:
            if w["a"] < u.t1 and w["b"] > u.t0:
                out.append({**w, "leds": u.leds})
                break
    return out


def late_in(text: str, uploads: list[Upload]) -> list[dict]:
    """Late frames that started inside an upload's span (lights: reported, A/B in the PR)."""
    lines = stamped(text, min((u.t0 for u in uploads), default=None))
    out = []
    for x in frc.late_frames(lines):
        for u in uploads:
            if u.t0 <= x["t"] <= u.t1:
                out.append({**x, "leds": u.leds})
                break
    return out


def verdict(
    uploads: list[Upload], gaps: list[dict], restart: tuple[bool, str], cuts: list[Cut]
) -> tuple[str, str]:
    """PASS / FAIL and why (every failed clause named)."""
    bad = []
    if not uploads:
        bad.append("no upload ran")
    if any(u.windows < 2 for u in uploads if u.leds > 150):
        bad.append("a large map did not go as windows")
    over = [g for g in gaps if g["gap_us"] > frc.LOOP_GAP_BUDGET_US]
    if over:
        worst = max(over, key=lambda g: g["gap_us"])
        bad.append(
            f"loop gap {worst['gap_us'] / 1000:.0f} ms during a {worst['leds']}-LED upload "
            f"(budget {frc.LOOP_GAP_BUDGET_US / 1000:.0f} ms, {len(over)} window(s) over)"
        )
    if not gaps and uploads:
        bad.append("no [net] status window overlaps an upload (serial log missing?)")
    lost = sum(u.unanswered for u in uploads)
    if lost:
        bad.append(f"{lost} control probe(s) unanswered during uploads")
    rtts = [r for u in uploads for r in u.rtt_ms]
    if not rtts and uploads:
        bad.append("no control probe answered during an upload")
    elif rtts and max(rtts) > PROBE_MAX_MS:
        bad.append(
            f"control round trip {max(rtts):.0f} ms during an upload (max {PROBE_MAX_MS:.0f})"
        )
    if not restart[0]:
        bad.append(f"map after restart: {restart[1]}")
    for c in cuts:
        if c.held not in ("old", "new"):
            bad.append(f"reset {c.label}: {c.held}")
    if bad:
        return "FAIL", "; ".join(bad)
    worst_gap = max((g["gap_us"] for g in gaps), default=0) / 1000
    return "PASS", (
        f"{len(uploads)} uploads, worst loop gap {worst_gap:.0f} ms, control p50 "
        f"{quantile(rtts, 0.5):.0f} max {max(rtts):.0f} ms, map kept over a restart, "
        + ", ".join(f"reset {c.label}: {c.held} map" for c in cuts)
    )
