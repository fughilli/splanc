"""relock_force: the kept cache locks in the DUT serial log, and the verdict (hitl_relock_force.py)."""

from __future__ import annotations

import re

# The time after a load, on top of the 1.0 to 1.6 s of drain and flood, before the next one. A lock is
# kept after 5 or more relocks (0.2 to 0.3 s each), 1.5 s after the load or later; with many bad
# relocks, or a rule that wants more of them, up to 3 s. A load that needs longer ends without a
# kept lock and doesn't count (MIN_VERDICTS). It must also stay short: 240 frames after the keep
# (4.2 s and more) the firmware rechecks the lock. The next load comes before that, so no recheck
# runs here.
PAUSE_S = 2.5
# Kept locks needed for a verdict (a generation cut short by the next load has none).
MIN_VERDICTS = 80
# A kept lock more than 1/BAD_FRACTION above the reference is a bad (disturbed) lock.
BAD_FRACTION = 25
# A probe at u >= U_WRITE ran during a flash write (the effect store), not a plain deck-B frame:
# it is skipped.
U_WRITE = 250000
# The deck-B (two-deck) frame's unlocked cost: ~196 k cycles on main (train 1225-409). When most
# probes are over this, the frame itself got slower; train 410 read that as "only 13 kept locks"
# (u ~257 k, so the U_WRITE cut skipped them), which hid a +31 % two-deck frame behind a count.
U_DECK_B_MAX = 225000
# The absolute backstop: the deck-B effect's locked frame (its reference l) costs at most this
# many cycles. It probed at 143-145k on good images and at 168k on an image whose frame
# code had grown and shifted (train 1225-396, #924: the confirmed lock was the same
# every time, so the relative check above passed). A change that moves it past this ceiling
# grew the frame's cache footprint: see docs/design/flash-auto-suspend.md.
L_CEILING = 152000

LINE = re.compile(
    r"\[cachelock\] gen=(\d+) (keep-last|keep|retry|reject|cut) u=(\d+) l=(\d+)"
    r"(?: best=\d+)?(?: r=(\d+))?"
)


def verdicts(text: str) -> list[dict]:
    return [
        {"gen": int(m[1]), "v": m[2], "u": int(m[3]), "l": int(m[4]), "r": int(m[5] or 0)}
        for m in LINE.finditer(text)
    ]


def judge(rows: list[dict]) -> tuple[str, str, dict]:
    """The verdict over the deck-B generations (the first two verdicts are the setup
    effect's, a different program). A deck-B frame over U_DECK_B_MAX fails as such; probes during
    a flash write (u >= U_WRITE) are skipped."""
    deck_b = rows[2:]
    us = sorted(x["u"] for x in deck_b)
    if us and us[len(us) // 2] > U_DECK_B_MAX:
        return (
            "FAIL",
            f"the deck-B (two-deck) frame costs u={us[len(us) // 2]} cycles unlocked (median of "
            f"{len(us)} probes), over its {U_DECK_B_MAX} limit: the frame got slower (compare "
            "this image's two-deck path, fx_shade_decks, with main's)",
            {"u_median": us[len(us) // 2], "probes": len(us)},
        )
    rows = [x for x in deck_b if x["u"] < U_WRITE]
    kept = [x for x in rows if x["v"].startswith("keep")]
    # Loads that ended before a lock was kept.
    cut_off = len({x["gen"] for x in rows} - {x["gen"] for x in kept})
    if len(kept) < MIN_VERDICTS:
        why = f"only {len(kept)} kept locks (< {MIN_VERDICTS})"
        return "FAIL", why, {"kept": len(kept), "cut_off": cut_off}
    ls = sorted(x["l"] for x in kept)
    ref = ls[len(ls) // 10]
    bad = [x for x in kept if x["l"] > ref + ref // BAD_FRACTION]
    rs = sorted(x["r"] for x in rows if x["r"])
    stats = {
        "kept": len(kept),
        "bad": len(bad),
        "cut_off": cut_off,
        "ref_l": ref,
        "max_l": ls[-1],
        "relocks": len(rows),
        "keep_last": sum(1 for x in kept if x["v"] == "keep-last"),
        "r_median": rs[len(rs) // 2] if rs else 0,
        "r_max": rs[-1] if rs else 0,
    }
    if ref > L_CEILING:
        return (
            "FAIL",
            f"the locked frame costs l={ref} cycles, over the {L_CEILING} ceiling: the frame's cache "
            "footprint grew (compare this image's frame-path symbols with main's)",
            stats,
        )
    if bad:
        worst = max(bad, key=lambda x: x["l"])
        return (
            "FAIL",
            f"{len(bad)} of {len(kept)} kept locks bad (l > {ref + ref // BAD_FRACTION}; "
            f"worst gen={worst['gen']} l={worst['l']} r={worst['r']})",
            stats,
        )
    return "PASS", "", stats
