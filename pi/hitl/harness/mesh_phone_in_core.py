"""mesh_phone_in's pure logic (no hardware): the phone's tries, and each case's judgement."""

from __future__ import annotations

import json
import re

LIMIT_S = 30.0
LINK_UP_RX = re.compile(r"\[mesh\] ble link up:")
LEASE_RX = re.compile(r"DHCP LEASE ACQUIRED")


def tries(out: str) -> list[dict]:
    """mesh_phone_client.py's lines."""
    got = []
    for line in out.splitlines():
        if line.startswith('{"address"'):
            got.append(json.loads(line))
    return got


def links(lines: list[str]) -> int:
    return sum(bool(LINK_UP_RX.search(x)) for x in lines)


def case_problems(name: str, got: list[dict], want: int, link_lines: dict[str, int]) -> list[str]:
    """A case as shipped: every try in within LIMIT_S, and no lamp linked to another."""
    bad = [f"{name}: {n} link(s) between lamps on {x}" for x, n in sorted(link_lines.items()) if n]
    if len(got) != want:
        bad.append(f"{name}: {len(got)} of {want} tries reported")
    for t in got:
        if not t["ok"]:
            bad.append(f"{name}: no way into {t['address']} within {t['s']} s ({t['error']})")
        elif t["s"] > LIMIT_S:
            bad.append(f"{name}: into {t['address']} only after {t['s']} s")
    return bad


def control_problems(got: list[dict], link_lines: dict[str, int]) -> list[str]:
    """With lasting links switched on by hand the lamps must link and keep the phone out: else
    the cases above show nothing."""
    bad = []
    if not all(link_lines.values()):
        bad.append(f"control: the lamps did not link ({link_lines})")
    elif not got:
        bad.append("control: no try reported")
    elif any(t["ok"] for t in got):
        bad.append(f"control: the phone got in although the lamps were linked ({got})")
    return bad
