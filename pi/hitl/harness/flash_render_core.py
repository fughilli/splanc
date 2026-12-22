"""Pure logic for the `flash_render` HITL (PR-40, desk D-459): do the app's flash writers
(effect store, map upload, settings) stall the render task? No hardware here; unit-tested
in //pi/hitl/tests:test_flash_render_core.

The DUT serial log (serial_capture: every line stamped `HH:MM:SS.mmmZ` in UTC) carries the
firmware's `[late] n= max= ago_ms=` (a render-start interval over 1.5 frame periods in the
[ft] window just closed), `[fs] wrote <path> <n> B us=<µs>` (each power-loss-safe littlefs
write) and, at boot, `[flash] auto-suspend on|off (...) jedec=<id>`. The driver records each
phase's UTC span; a late frame belongs to the phase its start (line time - ago_ms) is in.

The control link is gated too (ctrldrop loopstall, UN-7/UN-9): the status line `[net] t=<ms>
... loop_gap_max=<us>us` is the longest gap between two netstack passes on loopTask in the
window since the previous one (~5 s), and while loopTask is away nothing services the RX
ring, TCP, wss or the mesh. Every window inside the writer and read phases stays under
LOOP_GAP_BUDGET_US; `[loop] slow <step> <ms> ms` lines name the step that held it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_STAMP = re.compile(r"^(\d\d):(\d\d):(\d\d)\.(\d{3})Z (.*)$")
_LATE = re.compile(r"\[late\] n=(\d+) max=(\d+) ago_ms=(\d+)")
_WROTE = re.compile(r"\[fs\] wrote (\S+) (\d+) B us=(\d+)")
_NET = re.compile(r"\[net\] t=(\d+) .*?loop_gap_max=(\d+)us")
_SLOW = re.compile(r"\[loop\] slow (.+?) (\d+) ms")
_SUSPEND = re.compile(r"\[flash\] auto-suspend (on|off[^j]*?)\s*jedec=([0-9a-f]+)")

# Phases whose flash writes (and the handlers around them) must not delay a frame.
GATED = ("effect_store", "map", "keypoints", "settings")
# Phases that only read (the app's own traffic): no late frame either, no write expected.
READ_GATED = ("app_reads",)
# The worst loopTask gap a status window in those phases may hold. The color-correction
# commit held loopTask ~400 ms (#1295: its LUT scan of the data partition); a map upload's
# synchronous write 60-90 ms (off loopTask since). Not yet 100 ms: the store / kiosk /
# keypoint read-ahead is ~55 ms of littlefs CPU per request, and one frame's link-layer
# retries (tx_send_acked) held a pass 99.5 ms on hitl-rig-4 (txr_max).
LOOP_GAP_BUDGET_US = 200_000


def stamped(text: str) -> list[tuple[float, str]]:
    """(UTC seconds of the day, line) for every stamped line."""
    out = []
    for raw in text.splitlines():
        m = _STAMP.match(raw)
        if m:
            h, mi, s, ms, rest = m.groups()
            out.append((int(h) * 3600 + int(mi) * 60 + int(s) + int(ms) / 1000.0, rest))
    return out


def day_seconds(epoch_s: float) -> float:
    return epoch_s % 86400.0


def late_frames(lines: list[tuple[float, str]]) -> list[dict]:
    """Late frames: {t (when the late frame started, UTC s of day), max_us, n}. A wrapped
    value (a clock step's negative interval on an older image) is no late frame."""
    out = []
    for t, line in lines:
        m = _LATE.search(line)
        if not m:
            continue
        n, mx, ago = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if mx >= 1 << 31 or ago >= 1 << 31:
            continue
        out.append({"t": round(t - ago / 1000.0, 3), "max_us": mx, "n": n})
    return out


def writes(lines: list[tuple[float, str]]) -> list[dict]:
    return [
        {"t": t, "path": m.group(1), "bytes": int(m.group(2)), "us": int(m.group(3))}
        for t, line in lines
        if (m := _WROTE.search(line))
    ]


def loop_gaps(lines: list[tuple[float, str]]) -> list[dict]:
    """Status windows: {a, b (UTC s of day), gap_us}. A window runs from the previous `[net]`
    line (by the device clock's t=) to its own; the first one has no known start: skipped,
    and so is one after a reboot (t went backwards)."""
    out = []
    prev = None
    for t, line in lines:
        m = _NET.search(line)
        if not m:
            continue
        dev_ms, gap = int(m.group(1)), int(m.group(2))
        if prev is not None and dev_ms > prev:
            out.append({"a": round(t - (dev_ms - prev) / 1000.0, 3), "b": t, "gap_us": gap})
        prev = dev_ms
    return out


def slow_steps(lines: list[tuple[float, str]]) -> list[dict]:
    """`[loop] slow` lines: {t, step, ms}."""
    return [
        {"t": t, "step": m.group(1), "ms": int(m.group(2))}
        for t, line in lines
        if (m := _SLOW.search(line))
    ]


def suspend_state(lines: list[tuple[float, str]]) -> tuple[str | None, str | None]:
    """The last boot's `[flash] auto-suspend` state ("on" / "off (...)") and JEDEC id."""
    st = jedec = None
    for _, line in lines:
        if m := _SUSPEND.search(line):
            st, jedec = m.group(1).strip(), m.group(2)
    return st, jedec


@dataclass
class Report:
    suspend: str | None
    jedec: str | None
    per_phase: dict[str, dict] = field(default_factory=dict)
    # Status windows wholly inside the gated phases' span (setup and the close excluded),
    # each with the phases it overlaps and the `[loop] slow` steps logged in it.
    gap_windows: list[dict] = field(default_factory=list)

    def worst_gap_us(self) -> int:
        return max((w["gap_us"] for w in self.gap_windows), default=0)

    def late_in(self, name: str) -> int:
        return sum(x["n"] for x in self.per_phase.get(name, {}).get("late", []))


def report(
    text: str, phases: dict[str, tuple[float, float]], tail_s: float = 1.5, boot: str = ""
) -> Report:
    """Late frames and writes per phase. `phases`: name -> (start, end) in epoch seconds; a
    phase also owns `tail_s` after its end (a write the device finishes after replying).
    `boot`: the flash tool's boot monitor output (the capture is paused while it runs), for
    the `[flash] auto-suspend` line."""
    lines = stamped(text)
    st, jedec = suspend_state(lines)
    if st is None:
        st, jedec = suspend_state([(0.0, x) for x in boot.splitlines()])
    late, wr = late_frames(lines), writes(lines)
    rep = Report(st, jedec)
    gated = sorted(
        (
            (n, day_seconds(a), day_seconds(b))
            for n, (a, b) in phases.items()
            if n in GATED + READ_GATED
        ),
        key=lambda x: x[1],
    )
    if gated:
        lo = min(a for _, a, _ in gated)
        hi = max(b for _, _, b in gated) + tail_s
        slow = slow_steps(lines)
        for w in loop_gaps(lines):
            if w["a"] < lo or w["b"] > hi:
                continue
            rep.gap_windows.append(
                {
                    **w,
                    "phases": [n for n, a, b in gated if a <= w["b"] and w["a"] <= b + tail_s],
                    "slow": [
                        f"{x['step']} {x['ms']} ms" for x in slow if w["a"] <= x["t"] <= w["b"]
                    ],
                }
            )
    starts = sorted(day_seconds(a) for a, _ in phases.values())
    for name, (a, b) in phases.items():
        a, b = day_seconds(a), day_seconds(b) + tail_s
        b = min([b] + [x for x in starts if x > a])  # the tail stops where the next phase starts
        rep.per_phase[name] = {
            "late": [x for x in late if a <= x["t"] <= b],
            "writes": [x for x in wr if a <= x["t"] <= b],
        }
    return rep


def verdict(
    rep: Report, require_suspend: bool = True, gap_budget_us: int = LOOP_GAP_BUDGET_US
) -> tuple[str, list[str]]:
    """PASS: no late frame in any gated phase, with auto-suspend on (if required) and at
    least one flash write seen in every gated phase (else the test proved nothing), and no
    loopTask gap over `gap_budget_us` in a status window inside them (with at least one such
    window seen). FAIL otherwise; the reasons name the phase."""
    why = []
    if not rep.gap_windows:
        why.append("loop gap: no [net] status window inside the gated phases")
    for w in rep.gap_windows:
        if w["gap_us"] > gap_budget_us:
            slow = "; ".join(w["slow"]) or "no [loop] slow step logged"
            why.append(
                f"loop gap {w['gap_us']} us > {gap_budget_us} us in {'/'.join(w['phases'])} ({slow})"
            )
    if require_suspend and rep.suspend != "on":
        why.append(f"flash auto-suspend is {rep.suspend!r} (jedec {rep.jedec})")
    for name in READ_GATED:
        p = rep.per_phase.get(name)
        if p is None:
            why.append(f"{name}: not run")
        elif rep.late_in(name):
            worst = max(x["max_us"] for x in p["late"])
            why.append(f"{name}: {rep.late_in(name)} late frame(s), worst {worst} us")
    for name in GATED:
        p = rep.per_phase.get(name)
        if p is None:
            why.append(f"{name}: not run")
            continue
        if not p["writes"]:
            why.append(f"{name}: no flash write seen")
        n = rep.late_in(name)
        if n:
            worst = max(x["max_us"] for x in p["late"])
            why.append(f"{name}: {n} late frame(s), worst {worst} us")
    return ("PASS" if not why else "FAIL"), why
