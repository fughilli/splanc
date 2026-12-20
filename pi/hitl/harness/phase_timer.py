"""Per-phase wall-clock timing for HITL tests.

Every HITL test's Bazel time is queue wait + flash + provisioning + its own body, and
the CI log used to show none of the split (test output carries no timestamps). This
module records named phases and prints

    [phase] flash 21.4s (at +312s)

as each one ends, plus one summary line when the process exits:

    HITL_PHASES {"total_s": 640.2, "phases": {"reserve-wait": {"n": 1, "s": 300.1}, ...},
                 "unphased_s": 120.3}

`unphased_s` is the wall time no phase covered (the test body proper, unless the test
names its own phases). Phases may nest or overlap (a multi-DUT test flashes its boards
in parallel threads), so the per-phase sums can exceed the total; `unphased_s` is
computed from the union of the intervals, so it never double counts.

hitl_client (reserve-wait, flash, reset) and provision (wire-provision,
improv-provision) record their phases automatically; a test adds its own with

    from phase_timer import phase
    with phase("light/steady"):
        ...

Pure apart from printing: tests drive `PhaseTimer` with an injected clock.
"""

from __future__ import annotations

import atexit
import json
import re
import sys
import threading
import time
from contextlib import contextmanager
from typing import Callable, Iterator


class PhaseTimer:
    def __init__(self, clock: Callable[[], float] = time.monotonic, out=None) -> None:
        self._clock = clock
        self._out = out
        self.t0 = clock()
        self._lock = threading.Lock()
        self.records: list[tuple[str, float, float]] = []  # (name, start, end)

    def _print(self, line: str) -> None:
        out = self._out or sys.stdout
        try:
            print(line, file=out, flush=True)
        except (ValueError, OSError):  # stdout closed at interpreter exit
            pass

    def add(self, name: str, start: float, end: float) -> None:
        with self._lock:
            self.records.append((name, start, end))
        self._print(f"[phase] {name} {end - start:.1f}s (at +{start - self.t0:.0f}s)")

    @contextmanager
    def phase(self, name: str) -> Iterator[None]:
        start = self._clock()
        try:
            yield
        finally:
            self.add(name, start, self._clock())

    def summary(self) -> dict:
        now = self._clock()
        with self._lock:
            recs = list(self.records)
        phases: dict[str, dict] = {}
        for name, s, e in recs:
            p = phases.setdefault(name, {"n": 0, "s": 0.0})
            p["n"] += 1
            p["s"] += e - s
        covered, cur_s, cur_e = 0.0, None, None
        for s, e in sorted((s, e) for _, s, e in recs):
            if cur_e is None or s > cur_e:
                if cur_e is not None:
                    covered += cur_e - cur_s
                cur_s, cur_e = s, e
            else:
                cur_e = max(cur_e, e)
        if cur_e is not None:
            covered += cur_e - cur_s
        total = now - self.t0
        for p in phases.values():
            p["s"] = round(p["s"], 1)
        return {
            "total_s": round(total, 1),
            "phases": phases,
            "unphased_s": round(max(0.0, total - covered), 1),
        }

    def print_summary(self) -> None:
        if self.records:
            self._print("HITL_PHASES " + json.dumps(self.summary(), sort_keys=True))


TIMER = PhaseTimer()
atexit.register(TIMER.print_summary)


def phase(name: str):
    """Time a block as phase `name` on the process-wide timer."""
    return TIMER.phase(name)


def record(name: str, start: float, end: float) -> None:
    """Record an already-measured phase (time.monotonic() start/end)."""
    TIMER.add(name, start, end)


def classify_remote(cmd: str) -> str | None:
    """The phase a rig command is, from the tool it runs (None = not a timed phase)."""
    if _FLASH.search(cmd):
        return "flash"
    if _RESET.search(cmd):
        return "reset"
    return None


# Anywhere in the command: a capture may be wrapped (e.g. in a stop-on-match reader).
_FLASH = re.compile(r"(?:^|[\s'\"(;])hitl-flash\b")
_RESET = re.compile(r"(?:^|[\s'\"(;])hitl-monitor\b[^;|&]*--reset\b")
