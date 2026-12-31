"""Pure logic for the `save_freeze` HITL (#867): does the lamp freeze while it saves an effect?
No hardware here; unit-tested in //pi/hitl/tests:test_save_freeze_core.

A save erases flash blocks (about 60 ms each once a block was used). Before #867 every cache
miss of the drawing task paused that erase for ~55 us, and one frame of 50-110 ms showed at
almost every save. The DUT serial log has both sides of it:

  [fs] wrote <path> <n> B us=<us> cpu=<us> er=<n>/<ms>(<cpu ms>) ...   a save, printed at its end
  [ft] r<n>:<min>/<mean>/<max> w<n>:<min>/<mean>/<max> ...             once a second; w: the time
                                                                       between two LED outputs, us

A load (one effect change) counts when its saves erased for at least ERASE_MS: a block that is
already blank "erases" in a few ms and shows nothing. It is SLOW when the longest gap between
two LED outputs in the windows around such a save is over GAP_US (1.5 frames at 30 fps).

The limits, fixed 2026-12-30 before the first run, from 773 used-block erases on five builds
without the fix (1.19.5 to main) and 55 with it:
  without: 772 of 773 slow (the best image's median gap 54 ms); with: 0 of 55 (longest 47 ms).
This test itself on main 8f9487a39c, before the fix: 41 of 42 slow.

ERASE_MS was 45 in the first run with the fix, which then counted only 17 of 42 loads: hundreds
of pauses had stretched every erase to 50 ms and more. Without them a used block takes 34 to
54 ms; a blank one took 2 to 19 ms.
They don't compare builds: how often a frame passes 50 ms at its *start* moved from 26 % to 69 %
for one source with a little more test code, but the gap in the output stayed over 50 ms in all.
"""

from __future__ import annotations

import re
from math import comb

from log_time import run_time, stamped

GAP_US = 50_000
ERASE_MS = 25
MIN_LOADS = 30
MAX_SLOW_SHARE = 1 / 6
# After a save's end: the [ft] window that holds its last frames has closed by then.
WINDOW_S = 1.3

_WROTE = re.compile(r"\[fs\] wrote (\S+) (\d+) B us=(\d+) .*?\ber=(\d+)/(\d+)\(")
_FT = re.compile(r"\[ft\] r\d+:\d+/\d+/\d+ w\d+:\d+/\d+/(\d+) ")
_LATE = re.compile(r"\[late\] n=(\d+) max=(\d+) ago_ms=(\d+)")


def loads(text: str, sent: list[float], end: float) -> list[dict]:
    """One entry per effect change sent at `sent[i]` (epoch s): {erase_ms, erases, gap_us (None:
    no [ft] line seen), late (frames `[late]` places inside a save)}."""
    lines = stamped(text, run_time({"loads": (sent[0], end)}))
    saves = [
        {"a": t - int(m[3]) / 1e6, "b": t, "n": int(m[4]), "ms": int(m[5])}
        for t, x in lines
        if (m := _WROTE.search(x))
    ]
    gaps = [(t, int(m[1])) for t, x in lines if (m := _FT.search(x))]
    late = [(t - int(m[3]) / 1000, int(m[1])) for t, x in lines if (m := _LATE.search(x))]
    out = []
    for a, b in zip(sent, sent[1:] + [end]):
        mine = [s for s in saves if a <= s["b"] < b]
        long = [s for s in mine if s["ms"] >= ERASE_MS]
        near = [g for t, g in gaps if any(s["a"] <= t <= s["b"] + WINDOW_S for s in long)]
        out.append(
            {
                "erase_ms": max((s["ms"] for s in long), default=0),
                "erases": sum(s["n"] for s in long),
                "gap_us": max(near, default=None),
                "late": sum(n for t, n in late if any(s["a"] <= t <= s["b"] for s in mine)),
            }
        )
    return out


def resets(text: str, start: float, end: float) -> int:
    return sum(start <= t <= end and "ESP-ROM:" in x for t, x in stamped(text, start))


def verdict(ld: list[dict], n_resets: int, suspend: str | None) -> tuple[str, str]:
    if suspend != "on":
        return "FAIL", f"flash auto-suspend is {suspend or 'not reported'}"
    if n_resets:
        return "FAIL", f"the lamp restarted {n_resets} times during the loads"
    counted = [x for x in ld if x["erase_ms"] and x["gap_us"] is not None]
    slow = [x for x in counted if x["gap_us"] > GAP_US]
    late = sum(x["late"] for x in counted)
    said = (
        f"{len(slow)} of {len(counted)} loads that erased a used flash block had a gap over "
        f"{GAP_US // 1000} ms between two LED outputs (longest "
        f"{max((x['gap_us'] for x in counted), default=0) / 1000:.0f} ms); {late} late frames"
    )
    if len(slow) > MAX_SLOW_SHARE * max(len(counted), MIN_LOADS):
        return "FAIL", said
    if len(counted) < MIN_LOADS:
        return (
            "FAIL",
            f"only {len(counted)} of the {MIN_LOADS} loads it needs erased a used block: {said}",
        )
    return "PASS", said


def pass_by_chance(p_slow: float, n: int = MIN_LOADS) -> float:
    """The chance that a build whose loads are each slow with `p_slow` still passes."""
    k = int(MAX_SLOW_SHARE * n)
    return sum(comb(n, i) * p_slow**i * (1 - p_slow) ** (n - i) for i in range(k + 1))
