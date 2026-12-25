"""netstack ESP32-C5 port, M1: 802.11 RX into our heapless MAC ring on C5 silicon.

Reserves an ``esp32c5`` unit, flashes //firmware/netstack:c5_rx_sniff_flashbundle,
resets the board and reads its console until the firmware's ``M1 VERDICT`` line. The
firmware compares 10 s of frames in our ring against a 3 s vendor promiscuous reference
on the same 2.4 GHz channel. The host re-checks its RESULT line
(netstack_c5_rx_sniff_core). See docs/design/netstack-c5-port.md, milestone M1.

The DUT's console is saved with the test outputs (``c5_rx_sniff_console.log``) and the
reservation's serial capture. A failure to reserve or flash is rig trouble and a FAIL.

    bazel run //pi/hitl/harness:netstack_c5_rx_sniff -- [--server URL] [--device c5-f930d0]
"""

from __future__ import annotations

import argparse
import os
import shlex
import sys
import tempfile

import netstack_c5_rx_sniff_core as core
from hitl_client import Reservation

# Runs in the reservation container (python3 + pyserial; no tar, no grep): unpack the
# bundle, flash it per its flash.json, then reset the board and log the console until
# the verdict line or the deadline.
_REMOTE = r"""
import json, os, subprocess, sys, tarfile, time
import serial
bundle, port, before, secs = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
d = os.path.join(os.path.dirname(bundle), "c5b")
os.makedirs(d, exist_ok=True)
with tarfile.open(bundle) as t:
    t.extractall(d)
man = json.load(open(os.path.join(d, "flash.json")))
args = []
for im in man["images"]:
    args += [im["offset"], os.path.join(d, im["file"])]
cmd = ["esptool", "--chip", man["chip"], "--port", port, "--before", before, "--no-stub",
       "write_flash"] + args
print("[c5] " + " ".join(cmd), flush=True)
r = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
for l in (r.stdout + r.stderr).splitlines():
    if "Wrote" in l or "rror" in l or "Hash" in l or "Chip is" in l:
        print("[esptool] " + l, flush=True)
if r.returncode:
    print("[c5] FLASH FAILED rc=%d" % r.returncode, flush=True)
    sys.exit(3)
s = serial.Serial()
s.port, s.baudrate, s.timeout = port, 115200, 0.05
s.dtr = False
s.rts = False
s.open()
s.rts = True
time.sleep(0.15)
s.rts = False
t0, buf = time.monotonic(), b""
while time.monotonic() - t0 < secs:
    buf += s.read(4096)
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        txt = line.decode("utf-8", "replace").rstrip("\r")
        print("%8.3f %s" % (time.monotonic() - t0, txt), flush=True)
        if "M1 VERDICT" in txt:
            sys.exit(0)
print("[c5] TIMEOUT: no verdict in %.0f s" % secs, flush=True)
sys.exit(4)
"""


def _default_bundle() -> str | None:
    """The bundle from this test's runfiles ($HITL_BUNDLE_RUNFILE, set in BUILD)."""
    rel = os.environ.get("HITL_BUNDLE_RUNFILE")
    if not rel:
        return None
    from python.runfiles import runfiles

    path = runfiles.Create().Rlocation(rel)
    return path if path and os.path.exists(path) else None


def _save(name: str, text: str) -> None:
    out = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or tempfile.gettempdir()
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"[c5] console log -> {path}", flush=True)


def run(args: argparse.Namespace) -> int:
    bundle = args.bundle or _default_bundle()
    if not bundle:
        print("FAIL: no c5_rx_sniff_flashbundle.tar (pass --bundle)", file=sys.stderr)
        return 1
    res = Reservation(server=args.server or None, sku="esp32c5", device=args.device or None)
    try:
        res.acquire()
        print(f"[c5] reserved {res.id} on {res.server}", flush=True)
        with tempfile.TemporaryDirectory() as td:
            script = os.path.join(td, "c5_m1_run.py")
            with open(script, "w", encoding="utf-8") as f:
                f.write(_REMOTE)
            remote_script, remote_bundle = res.scp_to([script, bundle])
        # $HITL_TTY in the command pauses the reservation's background serial capture
        # while this owns the port (serial_capture.needs_port).
        cmd = (
            f'python3 {shlex.quote(remote_script)} {shlex.quote(remote_bundle)} "$HITL_TTY" '
            f"{shlex.quote(res.esptool_before)} {args.seconds:g}"
        )
        proc = res.ssh(cmd, capture=True, timeout=args.seconds + 400)
        log = (proc.stdout or "") + (proc.stderr or "")
        sys.stdout.write(log)
        _save("c5_rx_sniff_console.log", log)
        if proc.returncode == 3:
            print("FAIL: flashing the C5 failed (rig trouble)", flush=True)
            return 1
        status, why = core.verdict(log)
        print(f"{status}: netstack C5 M1 RX sniff: {why}", flush=True)
        return 0 if status == "PASS" else 1
    except Exception as e:  # noqa: BLE001 - reserve/scp/ssh trouble is a FAIL, never a skip
        print(f"FAIL: rig trouble: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    finally:
        res.release()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", ""))
    ap.add_argument("--device", default="", help="pin a unit, e.g. c5-f930d0")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE", ""))
    ap.add_argument("--seconds", type=float, default=90.0, help="console read deadline")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
