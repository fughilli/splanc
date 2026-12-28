"""The P4's internal RAM reserves hold through faults, at 1024+1024 LEDs with Ethernet on.

The C6 link and Ethernet each allocate from their own reserve (net_arena.h); a request a
reserve can't serve falls back to the shared heap and is counted. On a seeded `esp32p4-c6`
unit with the `ethernet` cap (rig-4's p4-c / p4-d):

  1. save 1024+1024 strip LEDs and Ethernet on (DHCP), upload a map and a running effect;
  2. on the console (which restarts the board, so it all comes from flash): pull the
     Ethernet cable PULLS times (the PHY powered down, then up: no rig can pull it by hand),
     then reset the C6 link, then pull once more; then the same reset with the shared heap
     used up ("RAM HOLD"): the link must not need it;
  3. the `[ram] reserve` lines must show no fallback, Ethernet must go down and up each
     time and the C6 must come back; the board must still answer with 2048 LEDs.

    bazel test //pi/hitl/harness:p4_reserve_faults --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087
"""

from __future__ import annotations

import asyncio
import sys

from hitl_client import Reservation, ReserveError
from hitl_p4_eth_ddp import _configure, _look
from hitl_p4_eth_runtime import _bundle, flash, front_end_address
from hitl_p4_eth_runtime import parse_args as eth_args
from p4_eth_ddp_core import Shape
from p4_reserve_faults_core import read, verdict
from provision import HarnessError, dut_target, provision_dut

PULLS = 3  # before the C6 reset; one more after it
SHAPE = Shape(1024, 1024, 0)

# Run in the reservation's container, on the P4's console. Opening the port restarts the
# board; the steps then wait for it to boot, bring Ethernet up and the C6 back. Only writes:
# the rig's serial capture reads the port (two readers would split the lines), and the
# verdict reads its log, which the release fetches.
_SCRIPT = """
import os, serial, time
s = serial.Serial(os.environ["HITL_TTY"], 115200, timeout=0.2)
s.dtr = False; s.rts = False
def read(t):  # the rig's serial capture records the console: just wait
    time.sleep(t)
def send(line):
    s.write((line + "\\n").encode()); print("### sent " + line, flush=True)
read(75)
s.write(b"\\n"); read(1)  # the first line after the port opens can lose its first bytes
for _ in range({pulls}):
    send("ETH PHY OFF"); read(12); send("ETH PHY ON"); read(30)
send("LINK RESET"); read(40)
send("ETH PHY OFF"); read(12); send("ETH PHY ON"); read(40)
send("RAM HOLD {left} 60"); read(2); send("LINK RESET"); read(70)
"""
_SECONDS = 75 + PULLS * 42 + 40 + 52 + 72
LEFT = 512  # bytes of the shared heap left to everybody during the second reset


def run(args) -> int:
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"],
    )
    why: list[str] = []
    console = ""
    try:
        bundle = _bundle(args)
        res.acquire()
        creds = res.wifi()
        if not creds:
            raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
        log = flash(res, bundle, args.monitor_seconds)
        addr = front_end_address(res, log, args.monitor_seconds)
        redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
        host, port = dut_target(redirect, "wss")
        with res.forward(host, port) as local:
            url = f"wss://localhost:{local}/ws"
            asyncio.run(_configure(url, SHAPE))
            cmd = "python3 - <<'PYEOF'\n" + _SCRIPT.format(pulls=PULLS, left=LEFT) + "PYEOF"
            proc = res.ssh_serialized(cmd, capture=True, timeout=_SECONDS + 120)
            console = (proc.stdout or "") + (proc.stderr or "")
            sys.stdout.write(console)
            seen = asyncio.run(_look(url))
            print(f"[faults] after: {seen}", flush=True)
            if not seen.answered or seen.capacity != SHAPE.total or not seen.link_up:
                why.append(f"after the faults: {seen}")
    except (HarnessError, ReserveError, RuntimeError, SystemExit) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        why.append(str(e))
    finally:
        res.release()  # fetches the DUT serial log
    if console:
        f = read(console + "\n" + "\n".join(res.serial_logs.values()))
        print(f"[faults] {f}", flush=True)
        why += verdict(f, PULLS + 1)
    print(
        f"RESULT p4_reserve_faults verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}"
    )
    return 1 if why else 0


if __name__ == "__main__":
    sys.exit(run(eth_args(sys.argv[1:])))
