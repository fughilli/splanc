"""Pure verdict of the P4 big-lamp test (hitl_p4_big_lamp.py)."""

from __future__ import annotations

import re
from dataclasses import dataclass

PANIC_RE = re.compile(r"Guru Meditation Error|abort\(\) was called|Stack protection fault")


@dataclass
class Lamp:
    """What the lamp answered: the stored counts, and the LEDs its buffers hold."""

    counts: tuple[int, int]
    capacity: int


def verdict(big: Lamp | None, after: Lamp | None, console: str, per: int) -> list[str]:
    """Why the run failed, [] when it passed. `big`: with both channels at `per` LEDs;
    `after`: restarted with Ethernet saved too."""
    why = []
    for name, lamp in ((f"{per}+{per} LEDs", big), (f"{per}+{per} LEDs + Ethernet", after)):
        if lamp is None:
            why.append(f"unreachable after a restart with {name}")
            break  # the next step needs this one
        if lamp.counts != (per, per):
            why.append(f"{name}: the stored counts became {lamp.counts}")
        if lamp.capacity <= 0:
            why.append(f"{name}: it doesn't say how many LEDs its buffers hold")
    if PANIC_RE.search(console):
        why.append("the P4 panicked")
    return why


def tracker_verdict(said: dict[str, bool]) -> list[str]:
    """`said`: per step, did the welcome say "tracker_off"? Only the largest configuration
    leaves the tracker no memory; a lamp without one, or with it running, never says so."""
    want = {"fresh": False, "running": False, "largest": True}
    return [
        f"tracker_off at step {k!r}: {said.get(k)}, not {v}"
        for k, v in want.items()
        if said.get(k) != v
    ]
