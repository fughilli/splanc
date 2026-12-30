"""The on-hardware e2e run as steps and single-requirement checks, and how a run
that does not complete is recorded.

hitl_e2e.py drives the run through rules_requirements' CheckPlan. A *step*
(flash, provision, the WebSocket session) is an action: it verifies nothing by
itself. A *check* is one assertion and one JUnit case,
``hitl_e2e.<step>::<check>``, tagged with at most ONE requirement (FUG-89:
one test case, one requirement). The HITL workflow turns the cases into the
hitl-traceability-report.

- A device failure (a check failing, no device URL after provisioning, the DUT
  unreachable from the rig, a timeout or a rig tool failing inside a step)
  fails the check that raised and records every planned check that never ran
  as failed "not reached", each against its own requirement. A hung rig and a
  hung DUT look the same, so they count against the device.
- Rig or setup trouble (anything before setup_done(): reserving the rig, WiFi
  credentials, the invocation and bundle; afterwards, reservation and tunnel
  errors, scp's exit 255, the reachability probe failing to reach the rig, an
  operator's Ctrl-C) fails nothing: one untagged ``hitl_e2e::rig`` error case,
  and every check that never ran is skipped, so the requirements it verifies
  read neither VERIFIED nor FAILED from this run.

@rr(PR-23): on-hardware evidence for the HITL runs, failures included
"""

from __future__ import annotations

import os
import subprocess
from typing import Any

from hitl_client import DutUnreachable, ReserveError
from rules_requirements.hooks.checkplan import CheckPlan

# Step -> its checks, in run order. A check is listed only once its assertion
# exists: a planned check that a run never executes is recorded as an error.
# PR-21 (heap headroom), PR-26 (abort unsafe workloads), PR-29 (readiness and
# retry) and PR-22 (work survives a disconnect) have no check here yet.
STEPS: dict[str, tuple[str, ...]] = {
    # Flash the bundle; the app boots and brings the Improv BLE service up.
    "flash_boot": ("ble_advertising",),
    # Browser-style provisioning over BLE Improv returns a device URL.
    "improv_provision": ("provisioned",),
    # The WebSocket session (TLS), then the cert page and the agent manifest.
    "websocket_checks": (
        "ws_connect",
        "build_info",
        "time_sync",
        "rename",
        "board_caps",
        "cert_page",
        "agent_manifest",
    ),
    # The e2e flow ran end to end.
    "run": ("completed",),
}

# "<step>.<check>" -> the ONE requirement it verifies (a declared tag).
TAGS: dict[str, str] = {
    "flash_boot.ble_advertising": "PR-13",
    "improv_provision.provisioned": "PR-13",
    "websocket_checks.ws_connect": "PR-13",
    "websocket_checks.build_info": "PR-35",
    "websocket_checks.time_sync": "PR-13",
    "websocket_checks.rename": "PR-13",
    "websocket_checks.board_caps": "PR-35",
    "websocket_checks.cert_page": "PR-13",
    "websocket_checks.agent_manifest": "PR-13",
    "run.completed": "PR-23",
}


class SetupError(RuntimeError):
    """The run cannot proceed as configured (no bundle, no WiFi credentials):
    nothing about the device."""


def planned(skip_flash: bool, skip_improv: bool, wire_provision: bool, skip_ws: bool) -> list[str]:
    """The steps a run with these options performs, in order (``run`` always last).

    Wired (serial) provisioning is a harness convenience, not a provisioning
    flow under test, so it verifies nothing; a failure there fails the checks
    that never ran.
    """
    steps = []
    if not skip_flash:
        steps.append("flash_boot")
    if not wire_provision and not skip_improv:
        steps.append("improv_provision")
    if not skip_ws:
        steps.append("websocket_checks")
    steps.append("run")
    return steps


def is_infrastructure(exc: BaseException) -> bool:
    """Whether ``exc`` is identifiably rig or setup trouble, not the device.

    Anything else counts against the device, conservatively: a timeout or a
    tool failing on the rig cannot be told apart from a hung or failing DUT.
    """
    if isinstance(exc, DutUnreachable):
        return False  # the device did not come up on the rig's network
    if isinstance(exc, (ReserveError, SetupError, KeyboardInterrupt, SystemExit)):
        return True
    if isinstance(exc, subprocess.CalledProcessError):
        cmd = exc.cmd if isinstance(exc.cmd, (list, tuple)) else str(exc.cmd).split()
        tool = os.path.basename(str(cmd[0])) if cmd else ""
        return tool in ("ssh", "scp") and exc.returncode == 255  # ssh's own failure
    return False


def plan_for(report: Any, steps: list[str]) -> CheckPlan:
    """The CheckPlan for a run of these steps (from :func:`planned`)."""
    return CheckPlan(
        report,
        {s: STEPS[s] for s in steps},
        tags={k: v for k, v in TAGS.items() if k.split(".", 1)[0] in steps},
        is_infrastructure=is_infrastructure,
    )
