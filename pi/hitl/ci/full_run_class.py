"""Reservation class of a scheduled full run on main, while a rig is out.

The Mac starts a full run (workflow_dispatch on main) four times a day, in class `dev`: nobody
waits for it. With hitl-rig-5 out the trains leave too few boards for that; on 2026-12-29 and
12-30 two runs in a row went red because tests never got a board. So while RIG serves no board,
the one run a day that starts in hour HOUR_UTC books as `pr-ci`, which is still behind the merge
queue. It ends by itself: once RIG serves a C6 board again, every run is `dev` as before.

Prints the class. Reads only named fields of the rig's /status and never prints the reply.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import urllib.request

RIG = "hitl-rig-5"
HOUR_UTC = 10  # 2026-12-24 to 12-29 its C6 bookings waited 24 min (median, mean of 6 days);
# the starts at 04, 16 and 22 h waited 35 to 57 min
BOARD = "chip:esp32c6"


def serves(status: dict) -> bool:
    """The rig takes bookings (no maintenance) and has a healthy C6 board."""
    if status.get("cordoned"):
        return False
    return any(
        BOARD in (u.get("capabilities") or [])
        and ((u.get("health") or {}).get("state") or "ok") == "ok"
        for u in status.get("units") or []
    )


def full_run_class(default: str, event: str, ref: str, hour: int, status: dict | None) -> str:
    """The class of this run; `status` is RIG's /status, None if it doesn't answer."""
    daily = event == "workflow_dispatch" and ref == "refs/heads/main" and hour == HOUR_UTC
    if default != "dev" or not daily or (status is not None and serves(status)):
        return default
    return "pr-ci"


def rig_status(rig: str) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://{rig}:8087/status", timeout=15) as r:
            st = json.load(r)
        return st if isinstance(st, dict) else None
    except (OSError, ValueError):
        return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--default", required=True)
    ap.add_argument("--event", required=True)
    ap.add_argument("--ref", required=True)
    ap.add_argument("--created", required=True, help="when the run was started (ISO 8601, UTC)")
    a = ap.parse_args(argv)
    hour = dt.datetime.fromisoformat(a.created.replace("Z", "+00:00")).hour
    print(full_run_class(a.default, a.event, a.ref, hour, rig_status(RIG)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
