"""Pure verdict logic for `mesh_meet` (hitl_mesh_meet.py): lamps that ran apart, each side on its
own mesh time, meet again. The limits were fixed before the first run:

- **one jump**: every lamp of the side that gives way steps its mesh time exactly once, no other
  lamp steps, and nobody steps again before the meeting is over;
- **the effect keeps running**: no reset, no effect load, no dark frame on the wire, and no gap of
  more than two frame periods within `AROUND_S` of the jump (a logic analyzer on a lamp that jumps);
- **the schedule's clock stays right**: every rule (one due while apart, one within seconds of the
  jump, one after it) applies exactly once on every lamp, none is skipped, on time on the lamp's own
  clock, at the harness's UTC, and at the same moment on all lamps;
- **one time afterwards**: over the last minute all lamps agree to `TIME_MS`;
- **what the user sets takes effect at once**: with one lamp 45 ms off, a time (an hour on) and a
  zone set in the app are in force on every lamp within `SET_S`, and the lamps' clocks then agree.

What could not be measured (no capture, no jump in it) is `not_measured`: the run is then no PASS.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass, field
from typing import Sequence

AROUND_S = 2.0
#: A frame at the autoscaler's floor (25 fps), plus the clocks' error, as schedule_core.
FRAME_MS = 40.0
CLOCK_SLACK_MS = 10.0
#: The lamps' `applied` lines apart on the rig's clock: a frame, plus the serial lines' delay.
APART_MS = 60.0
#: Serial lines reach the harness at least this fast (catches a clock seconds off).
ARRIVE_S = 1.0
#: 5 ms less the method's own error (0.75 ms at most over a minute, against AP beacons).
TIME_MS = 4.2
MIN_STAMPS = 20
#: The gateway sends a changed clock at most 2 s after its last record; the rest is the way there.
SET_S = 3.0
#: The lamp that is off must still be off by this much when the clock is set.
SET_OFF_MS = 20.0

_STEP = re.compile(r"\[mt\] step (-?\d+) us")
_SKIP = re.compile(r"\[sched\] skip id=(\d+) why=(\d+)")
_ST = re.compile(r"\[mt\] st (\w+) now=(-?\d+) mesh=(-?\d+) .*?slewed=(\d+) steps=(\d+)")
_LOADS = re.compile(
    r"\[mesh\] fx applied |\[mesh\] scene apply |\[mesh\] gw (share|cue) apply |\[fx\] held load "
)


@dataclass
class Rule:
    """One `[sched] applied` line: its rule, the lamp's own wall time, and when it was printed on
    the rig's clock and on the harness's UTC (ms)."""

    rule: int
    unix_ms: float
    rig_ms: float
    utc_ms: float
    #: The error the lamp stated for its clock at that moment (None: it printed none).
    err_ms: float | None = None


@dataclass
class Lamp:
    steps_us: list[int] = field(default_factory=list)
    resets: list[str] = field(default_factory=list)
    loads: list[str] = field(default_factory=list)
    skips: list[str] = field(default_factory=list)
    rules: list[Rule] = field(default_factory=list)


_TAKEN = re.compile(r"\[mt\] clock taken .*zone_changed=1")
_CLOCK = re.compile(r'\[clock\] valid=1 .*?unix_ms=(\d+) .*?tz="([^"]*)"')


_CLOCK_ERR = re.compile(r"\[clock\] valid=1 .*?err_ms=(\d+)")


def stated_err_ms(lines: Sequence[tuple[float, str]], at_ms: float) -> float | None:
    """The clock error a lamp stated around `at_ms` (rig clock): the smaller one of its `[clock]`
    lines before and after."""
    err = [(t, int(m[1])) for t, x in lines if (m := _CLOCK_ERR.search(x))]
    before = [e for t, e in err if t <= at_ms]
    after = [e for t, e in err if t > at_ms]
    return min(before[-1:] + after[:1]) if before else None


def own_off_ms(lines: Sequence[str]) -> float | None:
    """How far a lamp measures itself off the others (its last `[mt] st` line)."""
    q = [int(m[1]) for t in lines if (m := re.search(r"\[mt\] st .* qoff=(-?\d+) ", t))]
    return q[-1] / 1000.0 if q else None


def set_problems(
    set_ms: float, members: dict[str, list], tz: str, off_ms: float | None
) -> tuple[list[str], list[str]]:
    """The clock the user set (`set_ms`: the gateway has it, on the rig's clock): `members` has
    each lamp's (rig ms, line) since, the gateway "a" included."""
    why, miss = [], []
    if off_ms is None or abs(off_ms) < SET_OFF_MS:
        miss.append(f"set: no lamp was {SET_OFF_MS:.0f} ms off when the clock was set ({off_ms})")
    ahead = {}
    for n, lines in sorted(members.items()):
        if n != "a":
            took = [t for t, x in lines if _TAKEN.search(x)]
            if not took or took[0] - set_ms > SET_S * 1e3:
                late = f"after {(took[0] - set_ms) / 1e3:.1f} s" if took else "never"
                why.append(f"set: {n} had the new clock {late} (limit {SET_S:.0f} s)")
        last = [(t, m) for t, x in lines if (m := _CLOCK.search(x))]
        if not last:
            miss.append(f"set: {n} printed no clock")
            continue
        t, m = last[-1]
        ahead[n] = int(m[1]) - t
        if m[2] != tz:
            why.append(f"set: {n} has zone {m[2]!r}, not {tz!r}")
    if ahead and max(ahead.values()) - min(ahead.values()) > APART_MS:
        rel = {n: round(v - min(ahead.values())) for n, v in ahead.items()}
        why.append(f"set: the lamps' clocks are apart: {rel} ms (limit {APART_MS:.0f})")
    return why, miss


@dataclass
class Meeting:
    name: str
    yields: tuple[str, ...]
    ahead_us: int
    targets: dict[int, float]  # rule -> the harness's UTC (ms)
    lamps: dict[str, Lamp] = field(default_factory=dict)
    clock_err_ms: float = 0.0
    # The analyzer: (start s, pixels) of each frame, and the jump on the same time axis (s).
    frames: list | None = None
    jump_s: float | None = None
    early: dict[str, int] = field(default_factory=dict)  # jumps before the planned return
    gw_clock: dict = field(default_factory=dict)  # the gateway's clock, read every second


def lamp_of(lines: Sequence[str], rules: Sequence[Rule], is_reset) -> Lamp:
    return Lamp(
        steps_us=[int(m[1]) for t in lines if (m := _STEP.search(t))],
        resets=[t for t in lines if is_reset(t)],
        loads=[t for t in lines if _LOADS.search(t)],
        skips=[t for t in lines if _SKIP.search(t)],
        rules=list(rules),
    )


def steps_count(lines: Sequence[str]) -> int | None:
    """The `steps=` counter of the last `[mt] st` line."""
    n = [int(m[5]) for t in lines if (m := _ST.search(t))]
    return n[-1] if n else None


def early_jumps(lines: dict[str, Sequence[str]], gone: Sequence[str]) -> dict[str, int]:
    """Jumps while the lamps should be apart, by the `steps=` counter, without the injected one:
    a lamp that found the others too soon (a sweep, a followed advert) has met them already."""
    out = {}
    for n, ls in lines.items():
        steps = [int(m[5]) for t in ls if (m := _ST.search(t))]
        k = steps[-1] - steps[0] - (n in gone) if steps else 0
        if k > 0:
            out[n] = k
    return out


def early_problems(m: Meeting) -> list[str]:
    """What a meeting that came too soon still has to keep: at most one jump, on the side that
    gives way."""
    why = []
    for n, lamp in m.lamps.items():
        k = m.early.get(n, 0) + len(lamp.steps_us)
        if k > (n in m.yields):
            why.append(f"{m.name}: {n}: {k} jumps in a meeting that came early")
    return why


def brightness_step_s(frames, n: int = 10) -> float | None:
    """When the capture gets at least 1.5 times brighter (the second rule, 0.4 to 0.8): what ties
    the analyzer's time axis to the lamp's log, which has the rule and the jump."""
    fs = sorted(frames or [], key=lambda f: f[0])
    lum = [sum(map(sum, px)) for _, px in fs]
    best = (1.5, None)
    for i in range(n, len(fs) - n):
        before, after = sum(lum[i - n : i]), sum(lum[i : i + n])
        if before and after / before > best[0]:
            best = (after / before, fs[i][0])
    return best[1]


def frame_problems(frames, jump_s: float | None) -> tuple[list[str], list[str]]:
    """(problems, what was not measured) of one capture."""
    fs = sorted(frames or [], key=lambda f: f[0])
    if len(fs) < 100:
        return [], ["no usable capture of a lamp that jumped"]
    if jump_s is None or not fs[0][0] + AROUND_S <= jump_s <= fs[-1][0] - AROUND_S:
        return [], ["the capture does not span the jump"]
    dark = [t for t, px in fs if not any(any(p) for p in px)]
    gaps = [(b[0] - a[0], a[0]) for a, b in zip(fs, fs[1:])]
    period = statistics.median(g for g, _ in gaps)
    long = [(g, t) for g, t in gaps if g > 2 * period and abs(t - jump_s) <= AROUND_S]
    out = []
    if dark:
        out.append(f"{len(dark)} dark frames, the first {dark[0] - jump_s:+.2f} s from the jump")
    if long:
        g, t = max(long)
        out.append(
            f"a gap of {g * 1e3:.1f} ms {t - jump_s:+.2f} s from the jump"
            f" (a frame takes {period * 1e3:.1f} ms)"
        )
    return out, []


def judge(m: Meeting) -> tuple[list[str], list[str]]:
    """(problems, what was not measured)."""
    why: list[str] = []
    for name, x in m.lamps.items():
        want = 1 if name in m.yields else 0
        if len(x.steps_us) != want:
            why.append(f"{name}: {len(x.steps_us)} jumps {x.steps_us}, expected {want}")
        elif want and abs(abs(x.steps_us[0]) - abs(m.ahead_us)) > 50_000:
            why.append(f"{name}: jumped {x.steps_us[0]} us, the times were {m.ahead_us} us apart")
        for what, lines in (("reset", x.resets), ("effect load", x.loads), ("skip", x.skips)):
            if lines:
                why.append(f"{name}: {len(lines)} {what} lines: {lines[0][:120]}")
        for rule, target in m.targets.items():
            got = [r for r in x.rules if r.rule == rule]
            if len(got) != 1:
                why.append(f"{name}: rule {rule} applied {len(got)} times")
                continue
            off = got[0].unix_ms - target
            err = got[0].err_ms
            slack = (m.clock_err_ms if err is None else err) + CLOCK_SLACK_MS
            if not -slack <= off <= FRAME_MS + slack:
                why.append(f"{name}: rule {rule} {off:+.0f} ms off on its own clock")
            if abs(got[0].utc_ms - target) > ARRIVE_S * 1e3:
                why.append(f"{name}: rule {rule} {got[0].utc_ms - target:+.0f} ms off UTC")
        extra = sorted({r.rule for r in x.rules} - set(m.targets))
        if extra:
            why.append(f"{name}: rules nobody set for now applied: {extra}")
    for rule in m.targets:
        at = {n: r.rig_ms for n, x in m.lamps.items() for r in x.rules if r.rule == rule}
        if len(at) > 1 and max(at.values()) - min(at.values()) > APART_MS:
            first = min(at.values())
            late = {n: round(v - first) for n, v in at.items()}
            why.append(f"rule {rule}: apart {late} ms")
    p, missing = frame_problems(m.frames, m.jump_s)
    return [f"{m.name}: {w}" for w in why + p], [f"{m.name}: {w}" for w in missing]


def stamps(lines) -> list[tuple[int, int]]:
    """(rig µs, mesh µs) of each synced `[mt] st` line (lines: (rig µs, text))."""
    return [(at, int(m[3])) for at, t in lines if (m := _ST.search(t)) and m[1] == "synced"]


def time_apart(lamps: dict[str, list[tuple[int, int]]]) -> dict[str, float] | None:
    """How far each lamp's mesh time is from the first one's (ms), over one window: the least
    delayed line decides, after the common rate of mesh time against the rig's clock is taken
    out. None: too few lines."""
    if len(lamps) < 2 or any(len(v) < MIN_STAMPS for v in lamps.values()):
        return None
    ref = next(iter(lamps.values()))
    t0 = ref[0][0]
    mx = statistics.mean(a for a, _ in ref)
    my = statistics.mean(a - b for a, b in ref)
    var = sum((a - mx) ** 2 for a, _ in ref)
    rate = sum((a - mx) * ((a - b) - my) for a, b in ref) / var if var else 0.0
    low = {n: min((a - b) - rate * (a - t0) for a, b in v) for n, v in lamps.items()}
    first = next(iter(low.values()))
    return {n: round((first - x) / 1000.0, 2) for n, x in low.items()}


def time_problems(apart: dict[str, float] | None) -> tuple[list[str], list[str]]:
    if apart is None:
        return [], ["mesh times at the end: too few lines"]
    spread = max(apart.values()) - min(apart.values())
    if spread > TIME_MS:
        return [f"mesh times {spread:.2f} ms apart at the end (limit {TIME_MS}): {apart}"], []
    return [], []


def verdict(problems: Sequence[str], missing: Sequence[str]) -> str:
    return "FAIL" if problems else "NOT MEASURED" if missing else "PASS"
