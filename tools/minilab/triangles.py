"""TEST ONLY: which lamps' ranges can't all be true: no side of a triangle is longer than the
other two together."""

from __future__ import annotations

import itertools

# Until the zero point is set every range reads up to about 1 m short, all alike, so three honest
# ranges can miss the rule by that much; and an estimate scatters by up to 0.3 m.
COMMON_OFFSET_M = 1.0
SCATTER_M = 0.3


def broken(pairs: list[dict], calibrated: bool = False) -> list[dict]:
    """The triangles that break the rule by more than the allowance, the worst first. `pairs`:
    {"from", "to", "m"} of one report; both ends' values of a pair are averaged. It can't say
    which of the three ranges is wrong."""
    both: dict[tuple[str, str], list[float]] = {}
    for p in pairs:
        if p["from"] != p["to"]:
            both.setdefault(tuple(sorted((p["from"], p["to"]))), []).append(p["m"])
    side = {k: sum(v) / len(v) for k, v in both.items()}
    allowed = SCATTER_M + (0.0 if calibrated else COMMON_OFFSET_M)
    out = []
    for three in itertools.combinations(sorted({x for k in side for x in k}), 3):
        sides = [side.get(k) for k in itertools.combinations(three, 2)]
        if None in sides:
            continue
        over = 2 * max(sides) - sum(sides)
        if over > allowed:
            out.append({"lamps": list(three), "over_m": round(over, 2)})
    return sorted(out, key=lambda t: -t["over_m"])
