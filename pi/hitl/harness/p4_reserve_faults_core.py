"""Verdict for hitl_p4_reserve_faults.py over the P4's console (pure, host-tested).

The P4's C6 link and Ethernet each allocate from their own reserve (firmware/player_app/
net_arena.h). A request a reserve can't serve goes to the shared heap and is counted in the
`[ram] reserve link=free/size low= fb= eth=free/size low= fb=` status line. Through Ethernet
cable pulls (the PHY powered down and up) and a C6 link reset, no reserve may run dry, and the
C6 comes back from a second reset while the shared heap is used up.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_RESERVE = re.compile(
    r"\[ram\] reserve link=(\d+)/(\d+) low=(\d+) fb=(\d+) eth=(\d+)/(\d+) low=(\d+) fb=(\d+)"
)


_HELD = re.compile(r"\[ram\] console: holding for \d+ s: (\d+) B free")


@dataclass
class Faults:
    reserve_lines: int = 0
    link_low: int = -1  # lowest free bytes seen in the link reserve
    eth_low: int = -1
    link_fallbacks: int = 0
    eth_fallbacks: int = 0
    phy_off: int = 0  # "[eth] console: PHY off ok"
    phy_on: int = 0
    link_down: int = 0  # "[eth] link down" after the first PHY off
    link_up_after: int = 0  # "[eth] link up" after the first PHY off
    c6_reset: bool = False  # the console's LINK RESET was taken
    c6_back: bool = False  # and the front end came back over SDIO
    held_free: int = -1  # shared heap left during the second reset ("[ram] console: holding")
    c6_back_held: bool = False  # the C6 came back from it before the memory was given back
    refused: str = ""  # the last "[ram] reserve <name> refused" line: the largest refused request
    failures: list[str] = field(default_factory=list)


def read(console: str) -> Faults:
    f = Faults()
    faulted = reset = held = False
    for line in console.splitlines():
        m = _RESERVE.search(line)
        if m:
            f.reserve_lines += 1
            link_low, eth_low = int(m[3]), int(m[7])
            f.link_low = link_low if f.link_low < 0 else min(f.link_low, link_low)
            if int(m[6]):  # an Ethernet reserve exists
                f.eth_low = eth_low if f.eth_low < 0 else min(f.eth_low, eth_low)
            f.link_fallbacks = max(f.link_fallbacks, int(m[4]))
            f.eth_fallbacks = max(f.eth_fallbacks, int(m[8]))
        if "[ram] reserve " in line and " refused " in line:
            f.refused = line[line.index("[ram]") :].strip()
        if "[eth] console: PHY off ok" in line:
            f.phy_off += 1
            faulted = True
        elif "[eth] console: PHY on ok" in line:
            f.phy_on += 1
        elif faulted and "[eth] link down" in line:
            f.link_down += 1
        elif faulted and "[eth] link up" in line:
            f.link_up_after += 1
        elif "[link] console: resetting the front end" in line:
            f.c6_reset = reset = True
        elif m := _HELD.search(line):
            f.held_free, held, reset = int(m[1]), True, False
        elif "[ram] hold over" in line:
            held = False
        elif reset and "front end up over SDIO" in line:
            if f.held_free < 0:
                f.c6_back = True
            elif held:
                f.c6_back_held = True
    return f


def verdict(f: Faults, pulls: int, held_max: int = 2048) -> list[str]:
    why = []
    if f.reserve_lines == 0:
        why.append("no [ram] reserve status lines")
    if f.link_fallbacks or f.eth_fallbacks:
        why.append(
            f"reserve fallbacks: link {f.link_fallbacks}, Ethernet {f.eth_fallbacks} ({f.refused})"
        )
    if f.eth_low < 0:
        why.append("Ethernet never had its reserve")
    if f.phy_off < pulls or f.phy_on < pulls:
        why.append(f"PHY off/on taken {f.phy_off}/{f.phy_on} of {pulls}")
    if f.link_down < pulls or f.link_up_after < pulls:
        why.append(f"link down/up seen {f.link_down}/{f.link_up_after} of {pulls} pulls")
    if not f.c6_reset or not f.c6_back:
        why.append("the C6 link reset was not taken or the front end did not come back")
    if not 0 <= f.held_free <= held_max:
        why.append(f"the shared heap was not used up ({f.held_free} B free)")
    elif not f.c6_back_held:
        why.append("with the shared heap used up, the front end did not come back")
    return why
