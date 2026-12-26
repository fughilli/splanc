"""The ESP32-C3 image boots on a real board and its Bluetooth is on the air.

The C3 build was only ever compiled in CI, and crash-looped on hardware unnoticed. On a free
`esp32c3` unit (rig-1 has two): flash the image with a full erase, read the console for
MONITOR_S, and have the rig's Bluetooth look for the name the firmware says it advertises.
Fails on any panic or reset, a setup() that never finishes, or a board nobody hears.

    bazel test //pi/hitl/harness:c3_boot --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-1:8087

--bundle runs another image's .tar instead of this tree's.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

from c3_boot_core import advert, verdict
from hitl_client import Reservation, ReserveError
from hitl_p4_eth_runtime import _bundle, flash
from provision import HarnessError

MONITOR_S = 30.0  # a good boot takes ~3 s; the rest shows it stays up
LISTEN_S = 30.0
_HERE = os.path.dirname(os.path.abspath(__file__))


def _heard(res: Reservation, name: str, address: str) -> bool:
    """The rig's Bluetooth sees the board advertise `name` with the Improv service."""
    res.scp_to(
        [os.path.join(_HERE, n) for n in ("ble_name_watch.py", "hitl_improv.py", "improv.py")]
    )
    want = base64.b64encode(name.encode()).decode()
    proc = res.ssh(
        f"PYTHONPATH={res.tmp} python3 {res.tmp}/ble_name_watch.py --address {address} "
        f"--want {want} --b64 --timeout {LISTEN_S:g}",
        capture=True,
        timeout=LISTEN_S + 120,
    )
    print(f"[c3] scan: {(proc.stdout or '').strip()}", flush=True)
    sys.stderr.write(proc.stderr or "")
    lines = [ln for ln in (proc.stdout or "").splitlines() if ln.startswith("{")]
    return bool(lines) and bool(json.loads(lines[-1]).get("ok"))


def run(args) -> int:
    res = Reservation(server=args.server, owner=args.owner, sku="esp32c3", device=args.device)
    try:
        bundle = _bundle(args)
        res.acquire()
        console = flash(res, bundle, MONITOR_S)
        seen = advert(console)
        why = verdict(console, _heard(res, *seen) if seen else None)
    except (HarnessError, ReserveError) as e:
        why = [str(e)]
    finally:
        res.release()
    print(f"RESULT c3_boot verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}")
    return 1 if why else 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", help="rig base URL (else the harness picks one)")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"), help="pin a board by name")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE"), help="flash bundle .tar")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
