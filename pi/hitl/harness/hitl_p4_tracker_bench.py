"""The tracker task with its stack in PSRAM: as fast as in internal RAM, and it runs where
internal RAM is short.

No rig has a Vive tracker. The released image runs the tracker task on a synthetic one
(lh_synth.rs: two base stations, 24 sensors, a 1 kHz IMU on a slow circle) from the console
(`TRACKER SYNTH PSRAM|INTERNAL`, once per boot). On a seeded `esp32p4-c6` unit with the
`ethernet` cap (rig-4's p4-c / p4-d), with Ethernet on and a running effect:

  1. 512+512 LEDs, the stack in internal RAM; 2. the same, the stack in PSRAM: each boot
     runs ~35 s quiet, then ~35 s with the file writer saving to flash (`FLASH LOAD`). The
     time per filter step and the lights' frame rate in PSRAM must be within a margin of
     internal RAM's (p4_tracker_bench_core.py);
  3. 1024+1024 LEDs, the stack in PSRAM (internal RAM has no room for it there): the task
     must start, lock and keep running through the saves.

    bazel test //pi/hitl/harness:p4_tracker_bench --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087
"""

from __future__ import annotations

import asyncio
import sys

from hitl_client import Reservation, ReserveError
from hitl_p4_eth_ddp import _configure
from hitl_p4_eth_runtime import _bundle, flash, front_end_address
from hitl_p4_eth_runtime import parse_args as eth_args
from p4_eth_ddp_core import Shape
from p4_tracker_bench_core import read, verdict
from provision import HarnessError, dut_target, provision_dut

SMALL = Shape(512, 512, 0)
BIG = Shape(1024, 1024, 0)
_MARK = "task started on the synthetic tracker"

# Run in the reservation's container, on the P4's console: each opening of the port restarts
# the board (a fresh boot per run). Only writes: the rig's serial capture reads the port, and
# the verdict reads its log, which the release fetches.
_SCRIPT = """
import os, serial, time
def send(s, line):
    s.write((line + "\\n").encode()); print("### sent " + line, flush=True)
for mode in {modes!r}:
    s = serial.Serial(os.environ["HITL_TTY"], 115200, timeout=0.2)
    s.dtr = False; s.rts = False
    time.sleep(75)  # boot, Ethernet, the C6 link
    s.write(b"\\n"); time.sleep(1)
    send(s, "TRACKER SYNTH " + mode)
    time.sleep(50)  # the lock (two OOTX frames, ~6 s), then quiet
    send(s, "FLASH LOAD 40")
    time.sleep(45)
    s.close(); time.sleep(2)
"""
_PER_BOOT = 75 + 1 + 50 + 45 + 2


def _runs(log: str) -> list[str]:
    """The serial log cut into one piece per bench boot (at each task start line)."""
    parts = log.split(_MARK)
    return [_MARK + p for p in parts[1:]]


def _console(res, modes) -> str:
    cmd = "python3 - <<'PYEOF'\n" + _SCRIPT.format(modes=modes) + "PYEOF"
    proc = res.ssh_serialized(cmd, capture=True, timeout=_PER_BOOT * len(modes) + 120)
    out = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(out)
    return out


def run(args) -> int:
    res = Reservation(
        server=args.server, owner=args.owner, sku="esp32p4-c6", require_caps=["ethernet"]
    )
    why: list[str] = []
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
            asyncio.run(_configure(url, SMALL))
            _console(res, ["INTERNAL", "PSRAM"])
            asyncio.run(_configure(url, BIG))
            _console(res, ["PSRAM"])
    except (HarnessError, ReserveError, RuntimeError, SystemExit) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        why.append(str(e))
    finally:
        res.release()  # fetches the DUT serial log
    runs = _runs("\n".join(res.serial_logs.values()))
    if len(runs) != 3:
        why.append(f"{len(runs)} bench boots in the serial log, expected 3")
    else:
        internal, psram, big = (read(r) for r in runs)
        for name, r in (
            ("512+512, internal RAM", internal),
            ("512+512, PSRAM", psram),
            ("1024+1024, PSRAM", big),
        ):
            print(f"[bench] {name}: {r}", flush=True)
        why += verdict(internal, psram)
        if big.placement != "PSRAM" or big.panic or not big.locked or not big.loaded.pose_us:
            why.append(
                f"1024+1024 with Ethernet, stack in PSRAM: {big}{' ' + big.panic if big.panic else ''}"
            )
    print(
        f"RESULT p4_tracker_bench verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}"
    )
    return 1 if why else 0


if __name__ == "__main__":
    sys.exit(run(eth_args(sys.argv[1:])))
