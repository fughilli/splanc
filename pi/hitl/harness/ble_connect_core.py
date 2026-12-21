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
  phone_nosync
            the DUT logged the link (`[ble] link state=7`) but the central's connect()
            failed to establish it (Chrome: "Connection attempt failed.", HCI 0x3E on
            the phone): the phone's controller never received the DUT's replies. An SDR
            showed those replies valid, on time (T_IFS 150.9 us) and louder than the
            phone; a Linux (BlueZ) central hit it 0 times in ~270 links to the same DUT
            against the phone's 0.5-1% (ble-connfix, 2026-12-21): a phone-controller miss.
            Also a link lost after connect() resolved but before setup (service
            discovery) finished: on air the same miss, the phone not hearing the DUT's
            acks, here of its own 7.5 ms connection update, so it keeps the old interval
            while the DUT applies the update at its instant (SDR, ble-connfix s9). The app
            retries both silently (web bleTransport retrySetup); graded under their own
            ceiling (3%);
  dropped   the DUT logged the link and lost it after setup finished (the app had the
            link), or before with any other error: firmware-side until shown not;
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
    """Each attempt plus `cls`: ok | air | rejected | phone_nosync | dropped | other.
    An attempt's `connected` says whether the central's connect() resolved and
    `setup_lost` whether the link then went down before setup (service discovery)
    finished (None: not recorded, so a DUT-logged loss stays `dropped`)."""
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
                nosync = a.get("setup_lost") is True or (
                    a.get("connected") is False
                    and ESTABLISH_FAILED.search(str(a.get("error") or ""))
                )
                c["cls"] = "phone_nosync" if nosync else "dropped"
            elif any(not started and _in(w, s) for s, started in cis):
                c["cls"] = "rejected"
            else:
                c["cls"] = "air"
        out.append(c)
    return out


CLASSES = ("ok", "air", "rejected", "phone_nosync", "dropped", "other")

# Chrome's rejection when the central's controller fails to establish a link (HCI 0x3E).
ESTABLISH_FAILED = re.compile(r"connection attempt failed", re.I)

# Ceiling on `phone_nosync` (the phone never received the DUT's on-time replies on a new
# link) as a fraction of attempts: measured 0.5-1.5% per 200 on amd-rig's Moto; 3% keeps a
# 200-attempt run from tripping on noise. Above it,
# the phone (or our link start) has gotten worse.
NOSYNC_CEILING = 0.03


# Ceiling on `air` (the central's CONNECT_IND never reached the C6 link layer: an
# over-the-air loss, D-907 follow-up / SDR-proven collision on a crowded advertising
# channel) as a fraction of attempts, per bench. The app's connect retry covers these;
# a bench above its ceiling has gotten noisier (or our advertising regressed).
# amd-rig's ch37 carries 24+ advertisers + a constant scanner: ~8-17% measured.
AIR_CEILING_BY_RIG = {"amd-rig": 0.20}
AIR_CEILING_DEFAULT = 0.10


def air_ceiling_for(rig: str, override: float | None = None) -> float:
    """The `air` ceiling for a bench: an explicit override, else the per-rig table."""
    if override is not None:
        return override
    return AIR_CEILING_BY_RIG.get((rig or "").split(".")[0], AIR_CEILING_DEFAULT)


def grade(classified: list[dict], air_ceiling: float = 0.0) -> dict:
    """Owner gate: no firmware rejections, no dropped links, no unexplained failures;
    over-the-air losses (`air`) and phone establish misses (`phone_nosync`) reported
    and each held under its ceiling."""
    n = len(classified)
    counts = {k: sum(1 for a in classified if a["cls"] == k) for k in CLASSES}
    problems = []
    if n == 0:
        problems.append("no connect attempts ran")
    for k in ("rejected", "dropped", "other"):
        if counts[k]:
            problems.append(f"{counts[k]}/{n} connects {k} (must be 0)")
    air_rate = counts["air"] / n if n else 0.0
    if air_rate > air_ceiling:
        problems.append(
            f"{counts['air']}/{n} connects lost over the air ({air_rate:.0%}), "
            f"bench ceiling {air_ceiling:.0%}"
        )
    nosync_rate = counts["phone_nosync"] / n if n else 0.0
    if nosync_rate > NOSYNC_CEILING:
        problems.append(
            f"{counts['phone_nosync']}/{n} links the phone failed to establish "
            f"({nosync_rate:.1%}), ceiling {NOSYNC_CEILING:.0%}"
        )
    return {
        "verdict": "FAIL" if problems else "PASS",
        "attempts": n,
        **counts,
        "air_rate": round(air_rate, 3),
        "air_ceiling": air_ceiling,
        "phone_nosync_rate": round(nosync_rate, 3),
        "problems": problems,
    }
