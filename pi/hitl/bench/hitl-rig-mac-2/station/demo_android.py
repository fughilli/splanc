"""Run the mapping_real journey on one hitl-rig-mac-2 Android phone (station demos).

android_journeys.py targets the Linux rig: it reads the DUT console with Linux stty on
/dev/ttyACM0 and joins the phone to the rig AP, which would pull these phones off the
LAN the COIL is on. This does the same reserve -> ship -> in-session phone_e2e step
without those two parts. Uses android_journeys' own payload staging.

  PYTHONPATH=<splanc>/pi/hitl/phone:<splanc>/pi/hitl/harness \
  HITL_WEB_DIST_SRC=<bazel-bin>/web/dist HITL_SOLVER_WEB_SRC=<bazel-bin>/solver/solver_web \
  python3 demo_android.py --unit android-qr+coil
"""

import argparse
import shlex
import sys

import android_journeys as aj
from hitl_client import Reservation

ap = argparse.ArgumentParser()
ap.add_argument("--server", default="http://127.0.0.1:8087")
ap.add_argument("--unit", required=True)
ap.add_argument("--owner", default="station-demo")
ap.add_argument("--fixture-ws", default="wss://192.168.100.184/ws")
ap.add_argument("--relay-port", type=int, default=8765)
ap.add_argument("--journeys", default="station_demo")
ap.add_argument("--timeout", type=float, default=600)
ap.add_argument("--app-query", default="")
args = ap.parse_args()

res = Reservation(server=args.server, owner=args.owner, device=args.unit)
res.acquire()
try:
    # A previous run's payload is read-only (bazel outputs); make it removable first.
    res.ssh(f"chmod -R u+w {aj.REMOTE_ROOT} 2>/dev/null; true")
    aj._ship(res, include_flash=False)
    # Chrome won't take the fixture's self-signed wss; relay plain ws on loopback
    # (adb-reversed by phone_e2e) to it from the Mac. See ws_relay.py.
    import os

    res.scp_to(
        [os.path.join(os.path.dirname(os.path.abspath(__file__)), "ws_relay.py")],
        f"{aj.REMOTE_ROOT}/ws_relay.py",
    )
    # The station's own demo journey (capture + decode, no solve) next to the repo's.
    res.scp_to(
        [os.path.join(os.path.dirname(os.path.abspath(__file__)), "station_demo.json")],
        f"{aj.REMOTE_ROOT}/phone/journeys/station_demo.json",
    )
    device_ws = f"ws://127.0.0.1:{args.relay_port}/ws"
    env = (
        "export PATH=/run/current-system/sw/bin:$PATH; "
        f"export PYTHONPATH={aj.REMOTE_ROOT}/phone "
        f"HITL_WEB_DIST={aj.REMOTE_ROOT}/web/dist "
        f"HITL_SOLVER_WEB={aj.REMOTE_ROOT}/solver/solver_web "
        f"HITL_ANDROID_BROWSER={shlex.quote(aj.DEFAULT_BROWSER)}; "
    )
    cmd = (
        f"cd {aj.REMOTE_ROOT}/phone && {env}"
        f"( python3 {aj.REMOTE_ROOT}/ws_relay.py 127.0.0.1 {args.relay_port} "
        f"{shlex.quote(args.fixture_ws)} > {aj.REMOTE_ROOT}/relay.log 2>&1 & ); sleep 1; "
        "python3 phone_e2e.py --phone-target android-phone --ble-mode virtual --app-port 8180 "
        f"--device-ws {device_ws} --journeys {shlex.quote(args.journeys)}"
        + (f" --app-query {shlex.quote(args.app_query)}" if args.app_query else "")
        + "; rc=$?; "
        f"pkill -f {aj.REMOTE_ROOT}/ws_relay.py; echo '--- relay log'; cat {aj.REMOTE_ROOT}/relay.log; exit $rc"
    )
    print(f"[run] {args.unit}: {cmd}", flush=True)
    rc = res.ssh(cmd, capture=False, timeout=args.timeout).returncode
finally:
    res.release()
sys.exit(rc)
