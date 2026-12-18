#!/usr/bin/env python3
"""Drive a bench iPhone's UI from the container: reserve the unit, run ios_ui there.

Reserves the phone unit on its Mac daemon (so CI's iOS lane never collides with an
agent poking the same phone), ships ios_ui.py into the reservation, runs one or more
ios_ui commands in the session (the runner comes from the bench's ios-build-server,
so no signing access is needed), copies back whatever files they wrote, and
releases the unit.

    bazel run //pi/hitl/phone:ios_ui_remote -- --server http://mac-mini:8087 \\
        --unit ios-phone-2 -c "screenshot -o phone.png" -c "alerts-clear"
    bazel run //pi/hitl/phone:ios_ui_remote -- --server http://mac-mini:8087 \\
        --unit ios-phone-2 -c "wifi-join --ssid mac-mini-hitl" -c "wifi-status"

Output files land in --outdir (default: the directory bazel run was started from).
Paths in the commands are relative to a scratch dir in the reservation; give bare
file names. The Wi-Fi PSK comes from the reservation env (HITL_WIFI_PASS) and is
never printed.
"""

from __future__ import annotations

import argparse
import base64
import io
import os
import shlex
import sys
import tarfile


def _here(name: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), name)


def remote_cmd(root: str, cmds: list[str], build_port: int = 8099) -> str:
    """One shell line: run each ios_ui command in `root`/out, stop at the first failure."""
    env = (
        "PATH=/run/current-system/sw/bin:$PATH "
        f"IOS_BUILD_SERVER=http://127.0.0.1:{build_port} PYTHONPATH={root}"
    )
    steps = [
        f"{env} python3 {root}/ios_ui.py {' '.join(shlex.quote(a) for a in shlex.split(c))}"
        for c in cmds
    ]
    return f"set -e; mkdir -p {root}/out; cd {root}/out; " + "; ".join(steps)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default=os.environ.get("HITL_IOS_SERVER", ""), required=False)
    ap.add_argument("--unit", default=os.environ.get("HITL_IOS_UNIT", ""), required=False)
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "ios-ui-agent")
    ap.add_argument(
        "-c", "--cmd", action="append", default=[], help="an ios_ui command (repeatable)"
    )
    ap.add_argument("--outdir", default=os.environ.get("BUILD_WORKING_DIRECTORY", "."))
    ap.add_argument("--timeout", type=float, default=1800.0)
    ap.add_argument("rest", nargs=argparse.REMAINDER, help="a single ios_ui command")
    args = ap.parse_args(argv)
    cmds = list(args.cmd)
    rest = [a for a in args.rest if a != "--"]
    if rest:
        cmds.append(shlex.join(rest))
    if not cmds:
        ap.error("give an ios_ui command (-c '...' or after --)")
    if not args.unit:
        ap.error("--unit is required (e.g. ios-phone-2): drive one known phone")

    os.environ.setdefault("HITL_SERIAL_CAPTURE", "0")  # the C6 is not involved
    import hitl_client

    res = hitl_client.Reservation(
        server=args.server or None, owner=args.owner, device=args.unit, needs_ap=False
    )
    res.acquire()
    try:
        root = res.tmp + "/ios-ui"
        res.ssh(f"rm -rf {root}; mkdir -p {root}")
        res.scp_to([_here("ios_ui.py")], root + "/")
        cp = res.ssh(remote_cmd(root, cmds), capture=False, timeout=args.timeout)
        # Bring back what the commands wrote (screenshots, trees).
        out = res.ssh(f"cd {root}/out && tar cf - . | base64", capture=True, timeout=120)
        blob = base64.b64decode((out.stdout or "").encode()) if out.stdout else b""
        if blob:
            os.makedirs(args.outdir, exist_ok=True)
            with tarfile.open(fileobj=io.BytesIO(blob)) as tar:
                for m in tar.getmembers():
                    if m.isfile() and not os.path.isabs(m.name) and ".." not in m.name.split("/"):
                        tar.extract(m, args.outdir)
                        print(f"[ios-ui] fetched {os.path.join(args.outdir, m.name)}", flush=True)
        return cp.returncode
    finally:
        res.release()


if __name__ == "__main__":
    sys.exit(main())
