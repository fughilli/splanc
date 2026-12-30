"""Times from the DUT serial capture. Every line is stamped `HH:MM:SS.mmmZ` (UTC, no date),
so the bare time of day goes backwards at midnight: match lines to test phases through
`stamped`, which returns full epoch seconds, never through seconds of the day."""

from __future__ import annotations

import re

_STAMP = re.compile(r"^(\d\d):(\d\d):(\d\d\.\d+)Z (.*)$")
DAY_S = 86400.0


def wrapped_diff(later: float, earlier: float) -> float:
    """later - earlier for two times of day (or epoch times), across a midnight wrap: the
    difference within +-12 h."""
    return round((later - earlier + DAY_S / 2) % DAY_S - DAY_S / 2, 3)


def stamped(text: str, near_s: float | None = None) -> list[tuple[float, str]]:
    """(epoch seconds, line) for every stamped line. `near_s`: any epoch time of the run (a
    phase's start); each stamp is the one nearest to it, so a run under 12 h is unambiguous.
    Without it the times count on from the first stamp's time of day (past 86400)."""
    out = []
    for raw in text.splitlines():
        m = _STAMP.match(raw)
        if m:
            h, mi, s, rest = m.groups()
            t = int(h) * 3600 + int(mi) * 60 + float(s)
            if near_s is None:
                near_s = t
            out.append((round(near_s + wrapped_diff(t, near_s), 3), rest))
    return out


def run_time(phases: dict[str, tuple[float, float]]) -> float | None:
    """A `near_s` for `stamped` from the run's phases."""
    return min((a for a, _ in phases.values()), default=None)
