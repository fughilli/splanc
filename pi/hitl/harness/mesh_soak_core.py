"""What a long mesh run watches and how it is judged (pure: no rig, no clock of its own).

`LampWatch` takes one lamp's stamped console lines and command results as they come;
`judge` turns the watches into checks at any moment, so a run that ends early (its boards
were wanted) still has a verdict for the time it ran.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

HOUR = 3600.0
FALL_MAX = 1024  # a low mark may fall this much (bytes) after the first hour
SILENT_MAX_S = 30.0

_HEAP = re.compile(r"\[player(?:-netstack)?\] .*?\bheap=\d+ max=(\d+) min=(\d+)(?: rekeys=(\d+))?")
_DMA_C6 = re.compile(r"\[ram\] .*?\bdma_min=(\d+)")
_DMA_P4 = re.compile(r"\[ram\] DMA heap free=\d+ min=(\d+)")
_STACK = re.compile(r"\[stack\] free (.*)")
_KV = re.compile(r"(\w+)=(\d+)")
# On the stack line, but free heap now, not a stack's low mark.
_NOT_STACK = ("internal", "dma_max")
_RESET = re.compile(r"\brst:0x[0-9a-f]+")
_SLOW = re.compile(r"\[loop\] slow (\w+)")
EVENTS = (
    ("link_reopen", re.compile(r"reopening the link")),
    ("lease_renewed", re.compile(r"\[dhcp\] lease RENEWED")),
    ("lease_acquired", re.compile(r"DHCP LEASE ACQUIRED")),
    ("lease_renew_asked", re.compile(r"\[dhcp\] T1 renew")),
    ("broadcasts_refused", re.compile(r"network sends broadcasts this lamp can't accept")),
    ("panic", re.compile(r"Guru Meditation|abort\(\) was called|assert failed")),
    ("watchdog", re.compile(r"Task watchdog got triggered|task_wdt:|Interrupt wdt timeout")),
    ("brownout", re.compile(r"Brownout")),
    ("capture_cut", re.compile(r"\[capture\] log size cap reached")),
)


@dataclass
class Low:
    """A low mark over time: its value at the end of the first hour, and now."""

    at_hour: int | None = None
    now: int | None = None
    now_t: float = 0.0
    steps: list[tuple[float, int]] = field(default_factory=list)  # every new low

    def add(self, t: float, v: int) -> None:
        if self.now is None or v < self.now:
            self.now, self.now_t = v, t
            self.steps.append((round(t, 1), v))
        if t <= HOUR or self.at_hour is None:
            self.at_hour = self.now

    @property
    def fall(self) -> int:
        """Bytes it fell after the first hour."""
        return 0 if self.now is None or self.at_hour is None else self.at_hour - self.now


@dataclass
class LampWatch:
    """One lamp. Times are seconds since the watch began."""

    label: str
    lows: dict[str, Low] = field(default_factory=dict)
    largest: dict[int, int] = field(default_factory=dict)  # hour -> smallest "largest block"
    events: dict[str, list[float]] = field(default_factory=dict)
    resets: list[float] = field(default_factory=list)
    slow: dict[int, int] = field(default_factory=dict)  # hour -> [loop] slow lines
    lines: int = 0
    last_line: float = 0.0
    line_gap: float = 0.0
    sent: dict[int, int] = field(default_factory=dict)  # hour -> commands meant for it
    missed: dict[int, int] = field(default_factory=dict)
    misses: list[tuple[float, str]] = field(default_factory=list)
    last_ok: float = 0.0
    silent: float = 0.0
    silent_at: float = 0.0
    reconnects: list[float] = field(default_factory=list)
    out_of_mesh: list[tuple[float, str]] = field(default_factory=list)
    checks: int = 0  # membership checks that got an answer
    _heap_min: dict[str, int] = field(default_factory=dict)
    _rekeys: dict[str, int] = field(default_factory=dict)

    def event(self, what: str, t: float) -> None:
        self.events.setdefault(what, []).append(round(t, 1))

    def line(self, t: float, text: str) -> None:
        """One console line. A P4 prefixes its front end's lines with "[c6] "; the two chips'
        marks are kept apart."""
        self.lines += 1
        self.line_gap = max(self.line_gap, t - self.last_line)
        self.last_line = t
        chip = "c6." if text.startswith("[c6] ") else ""
        hour = int(t // HOUR)
        if _RESET.search(text):
            self.resets.append(round(t, 1))
        if _SLOW.search(text):
            self.slow[hour] = self.slow.get(hour, 0) + 1
        for what, rx in EVENTS:
            if rx.search(text):
                self.event(what, t)
        if m := _HEAP.search(text):
            largest, low = int(m.group(1)), int(m.group(2))
            # The lowest free heap since boot can only fall: a higher one is a new boot, also
            # when the boot banner itself was lost.
            if low > self._heap_min.get(chip, low) and not self._reset_near(t):
                self.resets.append(round(t, 1))
            self._heap_min[chip] = low
            self._low(chip + "heap", t, low)
            self.largest[hour] = min(self.largest.get(hour, largest), largest)
            if m.group(3) is not None:
                n = int(m.group(3))
                for _ in range(n - self._rekeys.get(chip, n)):
                    self.event("group_key_renewed", t)
                self._rekeys[chip] = n
        if m := _DMA_C6.search(text) or _DMA_P4.search(text):
            self._low(chip + "dma", t, int(m.group(1)))
        if m := _STACK.search(text):
            for k, v in _KV.findall(m.group(1)):
                if k not in _NOT_STACK and int(v):  # 0 = no such task on this chip
                    self._low(f"{chip}stack.{k}", t, int(v))

    def _reset_near(self, t: float) -> bool:
        return bool(self.resets) and t - self.resets[-1] < 60

    def _low(self, name: str, t: float, v: int) -> None:
        self.lows.setdefault(name, Low()).add(t, v)

    def command(self, t: float, ok: bool, why: str = "") -> None:
        hour = int(t // HOUR)
        self.sent[hour] = self.sent.get(hour, 0) + 1
        if ok:
            self.quiet(t)
            self.last_ok = t
        else:
            self.missed[hour] = self.missed.get(hour, 0) + 1
            self.misses.append((round(t, 1), why))

    def quiet(self, t: float) -> None:
        """Counts the time since its last answer as silence."""
        if t - self.last_ok > self.silent:
            self.silent, self.silent_at = t - self.last_ok, self.last_ok

    def membership(self, t: float, problem: str) -> None:
        self.checks += 1
        if problem:
            self.out_of_mesh.append((round(t, 1), problem))


@dataclass
class Check:
    name: str
    verdict: str  # PASS | FAIL | NOT_SHOWN
    detail: str


def judge(lamps: list[LampWatch], ran_s: float) -> list[Check]:
    """The pass marks at `ran_s` into the run."""
    out: list[Check] = []

    def add(name: str, ok: bool | None, detail: str) -> None:
        out.append(Check(name, "NOT_SHOWN" if ok is None else "PASS" if ok else "FAIL", detail))

    for w in lamps:
        w.quiet(ran_s)
        bad = {k: w.events[k] for k in ("panic", "watchdog", "brownout") if w.events.get(k)}
        seen = w.lines > 0 and not w.events.get("capture_cut")
        faults = bool(w.resets or bad)
        add(
            f"{w.label}.no_restart",
            False if faults else (True if seen else None),
            (
                f"restarts at {w.resets} {bad or ''}".strip()
                if faults
                else f"{w.lines} console lines, longest gap {w.line_gap:.0f} s"
            ),
        )
        add(
            f"{w.label}.in_mesh",
            None if not w.checks else not w.out_of_mesh,
            f"{w.checks} checks, {len(w.out_of_mesh)} bad: {w.out_of_mesh[:3]}",
        )
        add(
            f"{w.label}.not_silent",
            w.silent <= SILENT_MAX_S,
            f"longest silence {w.silent:.0f} s, from {w.silent_at:.0f} s on",
        )
        falls = {k: v.fall for k, v in w.lows.items() if v.fall}
        worst = max(falls.values(), default=0)
        add(
            f"{w.label}.low_marks",
            False if worst > FALL_MAX else (None if ran_s <= HOUR or not w.lows else True),
            (
                f"falls after the first hour: {falls or 'none'}"
                if ran_s > HOUR
                else "the run is not past its first hour"
            ),
        )
    for what, name in (
        ("group_key_renewed", "group_key_renewals"),
        ("lease_renewed", "lease_renewals"),
    ):
        n = {w.label: len(w.events.get(what, [])) for w in lamps}
        # Seen, or not shown by this run: a run shorter than the network's interval has none.
        add(name, True if n and all(n.values()) else None, f"{n}")
    return out


def verdict(checks: list[Check], complete: bool) -> str:
    """FAIL; PASS only for a run of the full length; else no fault in the time it ran."""
    if any(c.verdict == "FAIL" for c in checks):
        return "FAIL"
    return "PASS" if complete else "NO_FAULT_SO_FAR"


def lamp_record(w: LampWatch) -> dict:
    return {
        "low_marks": {
            k: {"at_hour": v.at_hour, "now": v.now, "fall": v.fall, "steps": v.steps[-50:]}
            for k, v in w.lows.items()
        },
        "largest_block_by_hour": w.largest,
        "events": w.events,
        "restarts": w.resets,
        "slow_lines_by_hour": w.slow,
        "commands_by_hour": w.sent,
        "missed_by_hour": w.missed,
        "misses": w.misses[-200:],
        "longest_silence_s": round(w.silent, 1),
        "reconnects": w.reconnects,
        "out_of_mesh": w.out_of_mesh[-200:],
        "console_lines": w.lines,
        "longest_console_gap_s": round(w.line_gap, 1),
    }


class YieldWatch:
    """Gives the boards up once somebody has waited on the rig for `after_s` in a row."""

    def __init__(self, after_s: float = 60.0) -> None:
        self.after_s = after_s
        self.since: float | None = None

    def wanted(self, t: float, queue_length: int) -> bool:
        if queue_length <= 0:
            self.since = None
            return False
        if self.since is None:
            self.since = t
        return t - self.since >= self.after_s
