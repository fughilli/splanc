"""The tracker task with its 12 KB stack in internal RAM (it was 32 KB): the lights keep
their frame rate.

No rig has a Vive tracker. The released image runs the tracker task on a synthetic one
(lh_synth.rs: two base stations, 24 sensors, a 1 kHz IMU on a slow circle) from the console
(`TRACKER SYNTH INTERNAL|INTERNAL32|PSRAM`, once per boot). On a seeded `esp32p4-c6` unit
with the `ethernet` cap (rig-4's p4-c / p4-d), with Ethernet on, a running effect and
512+512 LEDs, boots alternate 12 KB and 32 KB (`--pairs-per-session` pairs per reservation,
`--sessions` reservations on the same board, the first mode alternating between sessions);
each boot runs ~50 s with the task locked and quiet, after one uncounted warm-up boot per
session. Boot-to-boot frame rates vary by
several frames/s, so the verdict is on the mean per-pair change and its standard error
(p4_tracker_bench_core.verdict_pairs): mean - 2 * SE must stay above -3% (one-sided), and the
filter step within 25%. 2026-12-27, 8 pairs: +6.0% mean, sd 9.1%, SE 3.2%, bound -0.4%.

The serial log also carries `[tracker] stacks:` lines (the high-water marks: 5,876 B of the
tracker's 12 KB on 2026-12-26). The stack in PSRAM cost frames (30-35 frames/s against 39),
and at 1024+1024 with Ethernet the 32 KB stack had no room in internal RAM (largest block
22.5 KB) while the 12 KB one started there.

    bazel test //pi/hitl/harness:p4_tracker_bench --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087
"""

from __future__ import annotations

import asyncio
import sys

from hitl_client import Reservation, ReserveError
from hitl_p4_eth_ddp import _configure
from hitl_p4_eth_runtime import _bundle, flash, front_end_address
from hitl_p4_eth_runtime import parser as eth_parser
from p4_eth_ddp_core import Shape
from p4_tracker_bench_core import Run, read, verdict_pairs
from provision import HarnessError, dut_target, provision_dut

SMALL = Shape(512, 512, 0)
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
    time.sleep(60)  # boot, Ethernet, the C6 link
    s.write(b"\\n"); time.sleep(1)
    send(s, "TRACKER SYNTH " + mode)
    time.sleep(50)  # the lock (two OOTX frames, ~6 s), then quiet
    s.close(); time.sleep(2)
"""
_PER_BOOT = 60 + 1 + 50 + 2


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


def session(args, order: list[str]) -> tuple[list[Run], list[str]]:
    """One reservation: flash, provision, 512+512, then one boot per mode in `order`."""
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"],
        device=args.device,
    )
    why: list[str] = []
    try:
        bundle = _bundle(args)
        res.acquire()
        args.device = args.device or res.device  # every session on the same board
        creds = res.wifi()
        if not creds:
            raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
        log = flash(res, bundle, args.monitor_seconds)
        addr = front_end_address(res, log, args.monitor_seconds)
        redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
        host, port = dut_target(redirect, "wss")
        with res.forward(host, port) as local:
            asyncio.run(_configure(f"wss://localhost:{local}/ws", SMALL))
            _console(res, order)
    except (HarnessError, ReserveError, RuntimeError, SystemExit) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        why.append(str(e))
    finally:
        res.release()  # fetches the DUT serial log
    runs = [read(r) for r in _runs("\n".join(res.serial_logs.values()))]
    if len(runs) != len(order):
        why.append(f"{len(runs)} bench boots in the serial log, expected {len(order)}")
    return runs, why


def run(args) -> int:
    pairs: list[tuple[Run, Run]] = []
    why: list[str] = []
    for k in range(args.sessions):
        # Alternating, and the first mode alternating between sessions too.
        a, b = ("INTERNAL", "INTERNAL32") if k % 2 == 0 else ("INTERNAL32", "INTERNAL")
        # A warm-up boot first, not counted: the first boot after the flash and provisioning
        # read low twice (33.0 and 36.2 frames/s against ~36-37 for the boots after it).
        order = [a] + [a, b] * args.pairs_per_session
        runs, w = session(args, order)
        runs = runs[1:]
        why += [f"session {k + 1}: {x}" for x in w]
        if w:
            break
        for i in range(0, len(runs), 2):
            new, ref = (runs[i], runs[i + 1]) if a == "INTERNAL" else (runs[i + 1], runs[i])
            print(f"[bench] session {k + 1} pair {i // 2 + 1}: 12 KB {new}", flush=True)
            print(f"[bench] session {k + 1} pair {i // 2 + 1}: 32 KB {ref}", flush=True)
            pairs.append((new, ref))
    if not why:
        v = verdict_pairs(pairs)
        print(f"[bench] {v.summary}", flush=True)
        why += v.why
    print(
        f"RESULT p4_tracker_bench verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}"
    )
    return 1 if why else 0


def parse_args(argv):
    ap = eth_parser()
    ap.add_argument("--sessions", type=int, default=6, help="reservations, each a run of pairs")
    ap.add_argument("--pairs-per-session", type=int, default=2)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args(sys.argv[1:])))
