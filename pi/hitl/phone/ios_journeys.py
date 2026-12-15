"""Automated iOS phone-HITL journeys — the CI rep on any free unit of type
`ios-phone` (a real iPhone + its real C6) on any tagged rig: mac-mini's `ios-phone`,
hitl-rig-mac-2's ios-16e / ios-15, and whatever bench joins the tailnet next.

The iOS counterpart of android_journeys: a thin, env-configured wrapper over the
reservation-driven runner (ios_reservation.py), which reserves the unit, ships the
phone harness + web app + solver + netstack bundle into the reserved session, and
runs phone_e2e ON THE MAC (the launchd ios-build-server signs, installs and launches
the Capacitor app on the iPhone). This process only orchestrates; a non-zero exit
from the remote phone_e2e (any journey failing) fails the test.

Tagged `hitl_ios` (NOT `hitl`) for the same reason Android is tagged `hitl_android`:
there are only a few iOS units, so it must not ride along on every PR. The HITL workflow runs
it on every periodic (workflow_dispatch) run, and a PR opts in with the `hitl-ios`
label / a `[hitl-ios]` tag / an iOS-affecting path (see .github/workflows/hitl.yaml).

Knobs (env, so CI forwards them with --test_env; CLI args after `--` override):
  HITL_IOS_SERVER     pin one daemon        (default: none, any tagged rig)
  HITL_IOS_UNIT       pin a unit by name    (default: none, any ios-phone unit)
  HITL_IOS_JOURNEYS   comma list            (default: smoke)
  HITL_IOS_BLE_MODE   virtual | real        (default: virtual)
  HITL_IOS_FLASH_C6   1 = flash the unit's C6 first (needed by real-BLE connect+)

Run it:
  bazel test -c opt //pi/hitl/phone:ios_journeys
  bazel run  -c opt //pi/hitl/phone:ios_journeys -- --journeys smoke
"""

from __future__ import annotations

import os
import sys

import ios_reservation

DEFAULT_JOURNEYS = "smoke"
DEFAULT_BLE_MODE = "virtual"


def ci_argv(env: dict[str, str], extra: list[str]) -> list[str]:
    """The ios_reservation argv for this CI rep: env-configured defaults, then any
    explicit CLI args (argparse keeps the LAST occurrence, so `extra` overrides)."""
    argv = []
    # Unpinned by default: ios_reservation picks a free ios-phone unit on any rig.
    if env.get("HITL_IOS_SERVER"):
        argv += ["--server", env["HITL_IOS_SERVER"]]
    if env.get("HITL_IOS_UNIT"):
        argv += ["--unit", env["HITL_IOS_UNIT"]]
    argv += [
        "--owner",
        env.get("HITL_OWNER") or "ios-ci",
        "--journeys",
        env.get("HITL_IOS_JOURNEYS") or DEFAULT_JOURNEYS,
        "--ble-mode",
        env.get("HITL_IOS_BLE_MODE") or DEFAULT_BLE_MODE,
    ]
    if env.get("HITL_IOS_FLASH_C6") == "1":
        argv.append("--flash-c6")
    return argv + extra


def main() -> int:
    argv = ci_argv(dict(os.environ), sys.argv[1:])
    print(f"[ios-journeys] ios_reservation {' '.join(argv)}", flush=True)
    return ios_reservation.main(argv)


if __name__ == "__main__":
    sys.exit(main())
