"""ap_drop (#1793): the verdict for hitl_ap_drop.py, pure so //pi/hitl/tests can cover it.

A lamp must not drop its Wi-Fi link on a deauth / disassoc damaged on the air (a reserved
reason code: the helper DUT sends 0 or 0x1a40), and must still drop it on a genuine one, as
fast as before (the helper's spoofed frame with a defined reason: to the lamp it is the
AP's). Lines are (rig-clock µs, text) from the two DUTs' consoles on one rig.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# A genuine deauth / disassoc acts within this of the helper's send (rig clock, both consoles
# through the same rig's bridge; the old path acted in the same loop pass as the reap).
GATE_ACT_MS = 500.0
# The link is back (4-way complete) within this of a genuine drop.
GATE_REJOIN_S = 30.0

_DROP = re.compile(r"\*\*\* WiFi (DEAUTH|DISASSOC) \(reason=(\d+)\)")
_IGNORED = re.compile(r"\[wifi\] ignored a (deauth|disassoc) .* n=(\d+)")
_SPOOFED = re.compile(
    r"\[wifi\] console: spoofed (deauth|disassoc) to \S+ reason=(\d+) submit=(\d)(?: acked=(\d))?"
)
_LINK_UP = "4-WAY COMPLETE"
_WSS_CLOSED = "[wss] closed"


@dataclass
class Phase:
    kind: str  # deauth | disassoc
    damaged: bool
    sent: int = 0  # spoofs the helper submitted
    target: list[tuple[int, str]] = field(default_factory=list)  # the lamp's lines in the phase
    helper: list[tuple[int, str]] = field(default_factory=list)
    wss_alive: bool | None = None  # damaged phases: the app's session answered after it


def drops(lines: list[tuple[int, str]]) -> list[tuple[int, str, int]]:
    out = []
    for t, s in lines:
        if m := _DROP.search(s):
            out.append((t, m.group(1).lower(), int(m.group(2))))
    return out


def ignored(lines: list[tuple[int, str]]) -> int:
    """How many damaged frames the lamp counted (the last line's running total)."""
    n = 0
    for _, s in lines:
        if m := _IGNORED.search(s):
            n = max(n, int(m.group(2)))
    return n


def spoof_times(lines: list[tuple[int, str]]) -> list[int]:
    return [
        t for t, s in lines if (m := _SPOOFED.search(s)) and m.group(3) == "1" and m.group(4) != "0"
    ]


def summary(p: Phase) -> dict:
    d = drops(p.target)
    s: dict = {
        "kind": p.kind,
        "damaged": p.damaged,
        "sent": p.sent,
        "drops": [(k, r) for _, k, r in d],
        "ignored": ignored(p.target),
        "wss_closed": any(_WSS_CLOSED in t for _, t in p.target),
        "wss_alive": p.wss_alive,
    }
    sends = spoof_times(p.helper)
    if not p.damaged and d and sends:
        s["act_ms"] = round((d[0][0] - sends[0]) / 1000.0, 1)
        up = [t for t, x in p.target if _LINK_UP in x and t > d[0][0]]
        s["rejoin_s"] = round((up[0] - d[0][0]) / 1e6, 2) if up else None
    return s


def verdict(phases: list[Phase]) -> tuple[str, list[str]]:
    why: list[str] = []
    if not phases:
        return "FAIL", ["no phase ran"]
    for p in phases:
        s = summary(p)
        tag = f"{'damaged' if p.damaged else 'genuine'} {p.kind}"
        if s["sent"] == 0:
            why.append(f"{tag}: the helper sent nothing")
            continue
        if p.damaged:
            if s["drops"]:
                why.append(f"{tag}: the lamp dropped its link on it {s['drops']}")
            if s["wss_closed"] or s["wss_alive"] is False:
                why.append(f"{tag}: the app's session did not survive it")
            if s["ignored"] == 0:
                why.append(f"{tag}: the lamp never saw one (no 'ignored' line): not exercised")
        else:
            want = [d for d in s["drops"] if d[0] == p.kind]
            if not want:
                why.append(f"{tag}: the lamp did not drop its link")
                continue
            if s.get("act_ms") is None or s["act_ms"] > GATE_ACT_MS:
                why.append(f"{tag}: acted {s.get('act_ms')} ms after the send (> {GATE_ACT_MS:g})")
            if s.get("rejoin_s") is None or s["rejoin_s"] > GATE_REJOIN_S:
                why.append(f"{tag}: link back after {s.get('rejoin_s')} s (> {GATE_REJOIN_S:g})")
    return ("PASS" if not why else "FAIL"), why
