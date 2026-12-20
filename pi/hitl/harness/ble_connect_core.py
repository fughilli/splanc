"""BLE connect-loop grading (runner side, pure): line the central's connect attempts up
with the DUT serial capture and classify each failure.

A failed attempt is one of:
  air       no CONNECT_IND reached the DUT's link layer in the attempt's window (no
            `[ble] connect_ind` line, firmware's LL accounting): the central's
            CONNECT_IND never arrived intact, so its first six connection events went
            unanswered (HCI 0x3E on the central). Over-the-air loss, not a firmware
            decision (D-907: corrupted by a collision on a congested advertising channel);
  rejected  a CONNECT_IND reached the LL but started no link (`ok=0`): the controller
            refused it. Firmware-side;
  dropped   the DUT logged the link (`[ble] link state=7`) and lost it before the
            central saw it established;
  other     anything else (scan miss, central-side error).
Firmware without the CONNECT_IND accounting logs no `connect_ind` lines; there `air`
means only "the DUT never logged the link".

The serial capture stamps each line with the rig's wall clock as `HH:MM:SS.mmmZ` (UTC,
no date); attempts are stamped in epoch seconds on the same clock.
"""

from __future__ import annotations

import re
import time

_STAMP = r"^(\d\d):(\d\d):(\d\d\.\d+)Z "
_LINK = re.compile(_STAMP + r".*\[ble\] link state=(\d+) connected=(\d)")
_CONNECT_IND = re.compile(_STAMP + r".*\[ble\] connect_ind rx=(\d+) started=(\d+) .* ok=(\d)")


def tod(epoch: float) -> float:
    """UTC seconds-of-day of an epoch timestamp."""
    t = time.gmtime(epoch)
    return t.tm_hour * 3600 + t.tm_min * 60 + t.tm_sec + (epoch % 1.0)


def link_events(log: str) -> list[tuple[float, int]]:
    """(UTC seconds-of-day, link state) for every `[ble] link state=` line."""
    out = []
    for line in log.splitlines():
        m = _LINK.match(line.strip())
        if m:
            s = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
            out.append((s, int(m.group(4))))
    return out


def connect_inds(log: str) -> list[tuple[float, bool]]:
    """(UTC seconds-of-day, started a link) for every `[ble] connect_ind` line."""
    out = []
    for line in log.splitlines():
        m = _CONNECT_IND.match(line.strip())
        if m:
            s = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
            out.append((s, m.group(6) == "1"))
    return out


def _in(window: tuple[float, float], s: float) -> bool:
    lo, hi = window
    if hi < lo:  # the window straddles UTC midnight
        return s >= lo or s <= hi
    return lo <= s <= hi


def classify(attempts: list[dict], log: str, slack: float = 1.5) -> list[dict]:
    """Each attempt plus `cls`: ok | air | rejected | dropped | other."""
    ev = link_events(log)
    cis = connect_inds(log)
    out = []
    for a in attempts:
        c = dict(a)
        if a.get("ok"):
            c["cls"] = "ok"
        elif "not found" in str(a.get("error") or ""):
            c["cls"] = "other"
        else:
            w = (tod(a["t0"] - 0.5), tod(a["t1"] + slack))
            if any(st == 7 and _in(w, s) for s, st in ev):
                c["cls"] = "dropped"
            elif any(not started and _in(w, s) for s, started in cis):
                c["cls"] = "rejected"
            else:
                c["cls"] = "air"
        out.append(c)
    return out


CLASSES = ("ok", "air", "rejected", "dropped", "other")


def grade(classified: list[dict], max_failures: int = 0) -> dict:
    n = len(classified)
    counts = {k: sum(1 for a in classified if a["cls"] == k) for k in CLASSES}
    fails = n - counts["ok"]
    problems = []
    if n == 0:
        problems.append("no connect attempts ran")
    if fails > max_failures:
        problems.append(
            f"{fails}/{n} connects failed (air={counts['air']} rejected={counts['rejected']} "
            f"dropped={counts['dropped']} other={counts['other']}), budget {max_failures}"
        )
    return {
        "verdict": "FAIL" if problems else "PASS",
        "attempts": n,
        **counts,
        "problems": problems,
    }
