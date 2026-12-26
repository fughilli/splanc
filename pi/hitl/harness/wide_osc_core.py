"""Where an OSC datagram went missing (hitl_wide_uniforms): pure, unit-tested.

OSC is UDP: a datagram lost on the air is lost, and the sender's next one carries on. The lamp
counts what reached it (`[osc] rx= ... dropped=` on its console, every 5 s once OSC arrived),
so a wrong uniform is never excused by that alone: only a send the lamp itself counted as
incomplete may be repeated.
"""

from __future__ import annotations

import re

_OSC = re.compile(
    r"\[osc\] rx=(\d+) posted=(\d+) coalesced=(\d+) dropped=(\d+) drains=(\d+) fill_max=(\d+)/(\d+)"
)
_KEYS = ("rx", "posted", "coalesced", "dropped", "drains", "fill_max", "capacity")

OK, RESEND, LAMP_LOST, UNKNOWN = "ok", "resend", "lamp_lost", "unknown"


def osc_counters(serial: str) -> list[dict[str, int]]:
    """Every OSC status line in a serial log, oldest first."""
    return [dict(zip(_KEYS, map(int, m.groups()))) for m in _OSC.finditer(serial)]


def judge(matches: bool, sent: int, before: int, after: dict[str, int] | None) -> tuple[str, str]:
    """(verdict, why) for `sent` datagrams: `before` = the lamp's rx count before them,
    `after` = its counters once they had time to arrive (None: not read).

    RESEND only when the lamp counted fewer than were sent. All counted and a value wrong, or
    anything dropped, is the lamp's fault."""
    if after is None:
        return (
            (OK, "") if matches else (UNKNOWN, "wrong uniforms, and no [osc] counters to tell why")
        )
    got = after["rx"] - before
    if after["dropped"]:
        return LAMP_LOST, f"the lamp dropped {after['dropped']} entries from a full mailbox"
    if matches:
        return OK, ""
    if got < sent:
        return RESEND, f"{sent - got} of {sent} datagrams never reached the lamp"
    return LAMP_LOST, f"the lamp received all {sent} datagrams and still has wrong uniforms"
