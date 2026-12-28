"""Release-time Wi-Fi forget for a reserved bench iPhone.

A Mac bench's host AP admits only a few stations (hitl-rig-mac-2: 5, fixed in the
Wi-Fi firmware), and an iPhone left on it holds a slot between tests, so a reserved
C6 can't join (deauth reason 5). The iOS lane therefore joins the bench network only
while a test holds the phone (ios_reservation: `ios_ui wifi-join`), and
`Reservation.release()` forgets it here: `ios_ui wifi-forget` in the reservation
session drives Settings > Wi-Fi > (i) > Forget This Network through the bench's
UI-automation runner (from the launchd ios-build-server). The phone then leaves the
AP and never rejoins on its own.

Best effort and time-bounded, like the DUT park (dut_park): it never changes the
test's verdict, and a phone whose UI automation is unavailable keeps its network
(the log says why). Applies to any unit whose env names an iPhone (HITL_IOS_UDID)
and the bench network (HITL_WIFI_SSID); opt out with HITL_IOS_WIFI_FORGET=0.

The client-side helpers are pure (no ssh) so they unit-test offline.
"""

from __future__ import annotations

import os
import re
import shlex
from typing import Mapping

ENV_OPT_OUT = "HITL_IOS_WIFI_FORGET"
# The runner usually still runs from the test (seconds); a cold start takes ~1 min.
RUNNER_TIMEOUT = 90
# Settings navigation + confirmation + a status read: well under a minute.
REMOTE_TIMEOUT = 180
BUILD_PORT = 8099


def enabled(env: Mapping[str, str]) -> bool:
    """False only when the client's environment opts out (HITL_IOS_WIFI_FORGET=0)."""
    return (env.get(ENV_OPT_OUT) or "1").strip().lower() not in ("0", "false", "no", "off")


def applies(unit_env: Mapping[str, str]) -> bool:
    """The unit has an iPhone and names the bench network to forget."""
    return bool(
        (unit_env.get("HITL_IOS_UDID") or "").strip()
        and (unit_env.get("HITL_WIFI_SSID") or "").strip()
    )


def local_ios_ui() -> str | None:
    """This client's own ios_ui.py (bazel runfiles, else the source tree), or None."""
    here = os.path.dirname(os.path.abspath(__file__))
    cands = [os.path.join(here, "..", "phone", "ios_ui.py")]
    for root in (os.environ.get("RUNFILES_DIR"), os.environ.get("TEST_SRCDIR")):
        if root:
            cands.append(os.path.join(root, "_main", "pi", "hitl", "phone", "ios_ui.py"))
    for c in cands:
        if os.path.isfile(c):
            return os.path.abspath(c)
    return None


def forget_cmd(ui_path: str = "", search_dir: str = "", build_port: int = BUILD_PORT) -> str:
    """Shell line for the reservation session: forget $HITL_WIFI_SSID (the session's own
    env, so no network name rides the command line) on $HITL_IOS_UDID, printing one
    `wifi-forget:` line. Runs the ios_ui.py at `ui_path`, else the first one shipped
    under `search_dir` (the iOS lane and ios_ui_remote ship it into the reservation)."""
    if ui_path:
        pick = f"UI={shlex.quote(ui_path)}; "
    else:
        pick = (
            f"UI=$(find {shlex.quote(search_dir or '.')} -name ios_ui.py 2>/dev/null | head -1); "
        )
    return (
        "export PATH=/run/current-system/sw/bin:$PATH; "
        + pick
        + 'if [ -z "$UI" ] || [ ! -f "$UI" ]; then '
        'echo "wifi-forget: unavailable (no ios_ui.py)"; exit 0; fi; '
        f'out=$(IOS_BUILD_SERVER=http://127.0.0.1:{build_port} python3 "$UI" '
        f"--runner-timeout {RUNNER_TIMEOUT} wifi-forget 2>&1); rc=$?; "
        'line=$(printf "%s\\n" "$out" | grep "^\\[ui\\] wifi-forget" | tail -1); '
        'if [ -n "$line" ]; then echo "wifi-forget: ${line#\\[ui\\] wifi-forget }"; '
        'else echo "wifi-forget: failed rc=$rc: $(printf "%s" "$out" | tail -1 | cut -c1-200)"; fi'
    )


_LINE = re.compile(r"^wifi-forget: (.*)$")


def parse(out: str) -> str:
    """The command's `wifi-forget:` result, for the log ('' if it printed none)."""
    for line in reversed((out or "").splitlines()):
        m = _LINE.match(line.strip())
        if m:
            return m.group(1)
    return ""
