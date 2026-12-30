"""Pure logic for the `loop_fire_netstack` HITL (docs/design/loop-mode.md): a loop's
entries change on time, on a frame boundary, with the right crossfade, without stalling
render, and a soft reset lands the run back on the entry the time says. No hardware here;
unit-tested in //pi/hitl/tests:test_loop_core.

The harness keeps the reference: its own UTC (an NTP-disciplined host). The run is anchored
at an explicit UTC instant, so every boundary has a known instant. The DUT logs each one as
`[loop] boundary id= idx= late_ms= unix_ms=` (the wall time of the frame the crossfade
started on, on its own clock, which the harness set from its UTC) and the glide's end as
`[loop] xf_done id= idx= ms= lag_ms=` (ms: from the boundary's frame to the frame the glide
ended on; lag_ms: how long the loop task took to notice, which is not the glide's).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from clock_app_core import frames  # noqa: F401  (re-exported for the harness)

# A boundary lands on the first frame at / after its instant: up to one frame late (the
# autoscaler's floor is 25 fps = 40 ms), plus the clock's own error against the harness.
FRAME_MS = 40.0
CLOCK_SLACK_MS = 10.0
# A glide ends on the first frame at / after its length (up to a frame at the 25 fps floor),
# plus a margin. It is the render frame's time, not when the loop task noticed: a busy pass
# (the harness's TLS reconnect after the reset, ~180 ms) once read as a 1150+ ms glide.
XF_SLACK_MS = FRAME_MS + 20.0

# The device plans a boundary this far ahead.
PLAN_MS = 2000.0
# After the soft reset the harness puts the clock right this long before a boundary. The
# device's clock is ~0.9 s slow by then, so it plans the boundary ~1.1 s before its instant.
CORRECT_BEFORE_S = 0.5

_BOUNDARY = re.compile(r"\[loop\] boundary id=(\d+) idx=(\d+) late_ms=(-?\d+) unix_ms=(-?\d+)")
_XF_DONE = re.compile(r"\[loop\] xf_done id=(\d+) idx=(\d+) ms=(-?\d+)")
_MOVE = re.compile(r"\[loop\] move id=(\d+) idx=(\d+) by_ms=(-?\d+)")
_PLAY = re.compile(r"\[loop\] play id=(\d+) anchor_ms=(-?\d+) uptime=(\d)")


@dataclass
class Boundary:
    loop: int
    idx: int
    late_ms: int
    unix_ms: int


def boundaries(text: str) -> list[Boundary]:
    """Every `[loop] boundary` line in the DUT serial log, in order."""
    return [Boundary(int(m[1]), int(m[2]), int(m[3]), int(m[4])) for m in _BOUNDARY.finditer(text)]


def xf_done(text: str) -> list[tuple[int, int, int]]:
    """Every `[loop] xf_done` line: (loop id, entry, glide ms)."""
    return [(int(m[1]), int(m[2]), int(m[3])) for m in _XF_DONE.finditer(text)]


def moves(text: str) -> list[tuple[int, int, int]]:
    """Every `[loop] move` line, a planned boundary moved with the clock: (loop id, entry, ms)."""
    return [(int(m[1]), int(m[2]), int(m[3])) for m in _MOVE.finditer(text)]


def plays(text: str) -> list[tuple[int, int, int]]:
    """Every `[loop] play` line: (loop id, anchor UTC ms, on uptime)."""
    return [(int(m[1]), int(m[2]), int(m[3])) for m in _PLAY.finditer(text)]


def schedule(anchor_ms: float, durations_s: list[int], cycles: int = 2) -> list[tuple[int, float]]:
    """The boundaries of a loop (no shuffle) from `anchor_ms`: (entry, UTC ms), the first
    entry's start (the anchor itself) left out."""
    out = []
    t = anchor_ms
    for c in range(cycles):
        for i, d in enumerate(durations_s):
            if c or i:
                out.append((i, t))
            t += d * 1000.0
    return out


def entry_at(anchor_ms: float, durations_s: list[int], t_ms: float) -> int:
    """The entry in force at `t_ms` (no shuffle)."""
    cycle = sum(durations_s) * 1000.0
    x = (t_ms - anchor_ms) % cycle
    for i, d in enumerate(durations_s):
        if x < d * 1000.0:
            return i
        x -= d * 1000.0
    return len(durations_s) - 1


def on_time(unix_ms: float, target_ms: float, clock_err_ms: float) -> tuple[bool, str]:
    """A boundary started on the first frame at / after its instant: within one frame after,
    allowing the device clock's error (plus the host's) either way."""
    d = unix_ms - target_ms
    slack = clock_err_ms + CLOCK_SLACK_MS
    ok = -slack <= d <= FRAME_MS + slack
    return ok, f"{d:+.0f} ms from its instant (allowed {-slack:.0f}..{FRAME_MS + slack:.0f})"


@dataclass
class Report:
    anchor_ms: float = 0.0
    durations_s: list[int] = field(default_factory=list)
    fades_ms: list[int] = field(default_factory=list)
    clock_err_ms: float = 0.0
    # The console's output across the soft reset (the boot lines: the capture is paused).
    restart_log: str = ""
    # The boundaries the harness waited through, before / after the soft reset.
    expect_before: list[tuple[int, float]] = field(default_factory=list)
    expect_after: list[tuple[int, float]] = field(default_factory=list)
    boundary_lines: list[Boundary] = field(default_factory=list)
    xf_lines: list[tuple[int, int, int]] = field(default_factory=list)
    play_lines: list[tuple[int, int, int]] = field(default_factory=list)
    moves: list[tuple[int, int, int]] = field(default_factory=list)
    # After the soft reset: the entry the device reports and the one the time says.
    after_reset_entry: int = -1
    after_reset_expected: int = -2
    after_reset_effect: str = ""
    effect_ids: list[str] = field(default_factory=list)
    per_phase: dict[str, dict] = field(default_factory=dict)

    def late_in(self, name: str) -> int:
        return sum(x["n"] for x in self.per_phase.get(name, {}).get("late", []))


GATED = ("loop", "after_reset")


def _match(rep: Report, want: list[tuple[int, float]], why: list[str], tag: str) -> None:
    for idx, target in want:
        near = [b for b in rep.boundary_lines if b.idx == idx and abs(b.unix_ms - target) < 5000]
        if not near:
            why.append(f"{tag}: no boundary to entry {idx} near {target:.0f}")
            continue
        b = near[0]
        ok, msg = on_time(b.unix_ms, target, rep.clock_err_ms)
        if not ok:
            why.append(f"{tag}: entry {idx} {msg}")
        if b.late_ms > FRAME_MS:
            why.append(f"{tag}: entry {idx} applied {b.late_ms} ms after its due frame")


def verdict(rep: Report) -> tuple[str, list[str]]:
    """PASS: every boundary started on time (device clock vs the harness's UTC) on its due
    frame; each glide ran its entry's crossfade; after the soft reset the run resumed from
    its record at the same anchor, on the entry the time says, and the next boundary, planned
    before the clock was put right, moved with it and was on time; render ran with no late
    frame in each gated phase."""
    why: list[str] = []
    _match(rep, rep.expect_before, why, "loop")
    _match(rep, rep.expect_after, why, "after_reset")
    if not rep.expect_after:
        why.append("after_reset: no boundary was waited for")
    elif not any(m[:2] == (1, rep.expect_after[0][0]) for m in rep.moves):
        why.append(
            f"after_reset: the planned boundary to entry {rep.expect_after[0][0]} did not move "
            f"when the clock was put right ({rep.moves})"
        )
    for loop_id, idx, ms in rep.xf_lines:
        if loop_id != 1 or not 0 <= idx < len(rep.fades_ms):
            continue
        want = rep.fades_ms[idx]
        if not want - FRAME_MS <= ms <= want + XF_SLACK_MS:
            why.append(f"crossfade to entry {idx}: {ms} ms, expected {want} ms")
    if not rep.xf_lines:
        why.append("no [loop] xf_done line: no glide finished")
    resumed = [p for p in rep.play_lines if p[0] == 1 and abs(p[1] - rep.anchor_ms) <= 1]
    if len(resumed) < 2:
        why.append(f"after_reset: the run did not resume at its anchor ({rep.play_lines})")
    if rep.after_reset_entry != rep.after_reset_expected:
        why.append(
            f"after_reset: on entry {rep.after_reset_entry}, the time says {rep.after_reset_expected}"
        )
    elif rep.effect_ids and rep.after_reset_effect != rep.effect_ids[rep.after_reset_expected]:
        why.append(f"after_reset: showing {rep.after_reset_effect!r}")
    for name in GATED:
        p = rep.per_phase.get(name)
        if p is None:
            why.append(f"{name}: phase missing")
            continue
        if p["ft"] == 0:
            why.append(f"{name}: no [ft] line: render not running")
        if p["late"]:
            why.append(f"{name}: {rep.late_in(name)} late frame(s)")
    return ("PASS" if not why else "FAIL"), why
