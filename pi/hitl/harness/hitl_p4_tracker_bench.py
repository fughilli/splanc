"""The P4's tracker task on a synthetic tracker: it starts (every firmware change), and its
12 KB stack costs the lights no frames against the 32 KB it had (a measurement, by hand).

No rig has a Vive tracker. The released image with the bench in runs the tracker task on a
synthetic one (lh_synth.rs: two base stations, 24 sensors, a 1 kHz IMU on a slow circle) from
the console (`TRACKER SYNTH INTERNAL|INTERNAL32|PSRAM`, once per boot). One reservation, one
flash, either way:

- `--start-only` (//pi/hitl/harness:p4_tracker_start, ~6 min): 1024+1024 LEDs with Ethernet
  on, the largest configuration, where the 32 KB stack had no room in internal RAM. One boot:
  the task must start in internal RAM, lock and run without a crash. Needs the `ethernet` cap
  (rig-4's p4-c / p4-d).
- the comparison (//pi/hitl/harness:p4_tracker_bench, ~40 min, any P4): 512+512 LEDs and a
  running effect, boots in pairs of 12 KB and 32 KB, the first of a pair alternating, after
  one uncounted warm-up boot. Boot-to-boot frame rates vary by several frames/s, so the
  verdict is on the mean per-pair change and its standard error (verdict_pairs): mean - 2 * SE
  must stay above -3% (one-sided), and the filter step within 25%. One
  run of 12 pairs can miss that bound with no cost there (2026-12-27: bounds +1.7% and -3.9%),
  so it gates nothing and is not in the `hitl` lane; pool the runs. That day's four runs
  together, 42 pairs: +3.5% mean, SE 1.2%, bound +1.2%.

The serial log also carries `[tracker] stacks:` lines (the high-water marks: 5,876 B of the
tracker's 12 KB on 2026-12-26). The stack in PSRAM cost frames (30-35 frames/s against 39).

    bazel test //pi/hitl/harness:p4_tracker_start --test_output=streamed \\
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
from p4_tracker_bench_core import Run, pair_order, read, verdict_pairs, verdict_start
from provision import HarnessError, dut_target, provision_dut

SMALL = Shape(512, 512, 0)
LARGE = Shape(1024, 1024, 0)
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
    time.sleep({boot_s})  # boot, the C6 link, Ethernet
    s.write(b"\\n"); time.sleep(1)
    send(s, "TRACKER SYNTH " + mode)
    time.sleep(50)  # the lock (two OOTX frames, ~6 s), then quiet
    s.close(); time.sleep(2)
"""
ETH_BOOT_S, BOOT_S = 60, 30  # the C6 is back ~10 s after a restart; Ethernet takes longer
PAIRS_PER_COMMAND = 2  # a dropped ssh costs one command, not the whole bench


def _runs(log: str) -> list[str]:
    """The serial log cut into one piece per bench boot (at each task start line)."""
    parts = log.split(_MARK)
    return [_MARK + p for p in parts[1:]]


def _console(res, modes, boot_s: int) -> str:
    cmd = "python3 - <<'PYEOF'\n" + _SCRIPT.format(modes=modes, boot_s=boot_s) + "PYEOF"
    proc = res.ssh_serialized(cmd, capture=True, timeout=(boot_s + 53) * len(modes) + 120)
    out = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(out)
    return out


def boots(
    args, orders: list[list[str]], shape: Shape, ethernet: bool
) -> tuple[list[Run], list[str]]:
    """One reservation and one flash: provision, `shape`, then one boot per mode of `orders`
    (one console command per inner list)."""
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"] if ethernet else None,
        device=args.device,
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
            asyncio.run(_configure(f"wss://localhost:{local}/ws", shape, ethernet=ethernet))
            for order in orders:
                _console(res, order, ETH_BOOT_S if ethernet else BOOT_S)
    except (HarnessError, ReserveError, RuntimeError, SystemExit) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        why.append(str(e))
    finally:
        res.release()  # fetches the DUT serial log
    runs = [read(r) for r in _runs("\n".join(res.serial_logs.values()))]
    want = sum(len(o) for o in orders)
    if len(runs) != want:
        why.append(f"{len(runs)} tracker boots in the serial log, expected {want}")
    return runs, why


def start_only(args) -> list[str]:
    runs, why = boots(args, [["INTERNAL"]], LARGE, ethernet=True)
    for r in runs:
        print(f"[bench] {LARGE} with Ethernet: {r}", flush=True)
    return why or verdict_start(runs[0])


def compare(args) -> list[str]:
    order = pair_order(args.pairs)
    # A warm-up boot first, not counted: the first boot after the flash and provisioning read
    # low twice (33.0 and 36.2 frames/s against ~36-37 for the boots after it).
    n = 2 * PAIRS_PER_COMMAND
    chunks = [["INTERNAL"]] + [order[i : i + n] for i in range(0, len(order), n)]
    runs, why = boots(args, chunks, SMALL, ethernet=False)
    if why:
        return why
    pairs: list[tuple[Run, Run]] = []
    for i in range(0, len(order), 2):
        a, b = runs[1 + i], runs[2 + i]
        new, ref = (a, b) if order[i] == "INTERNAL" else (b, a)
        print(f"[bench] pair {i // 2 + 1}: 12 KB {new}", flush=True)
        print(f"[bench] pair {i // 2 + 1}: 32 KB {ref}", flush=True)
        pairs.append((new, ref))
    v = verdict_pairs(pairs)
    print(f"[bench] {v.summary}", flush=True)
    return v.why


def run(args) -> int:
    name = "p4_tracker_start" if args.start_only else "p4_tracker_bench"
    why = start_only(args) if args.start_only else compare(args)
    print(f"RESULT {name} verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}")
    return 1 if why else 0


def parse_args(argv):
    ap = eth_parser()
    ap.add_argument("--start-only", action="store_true", help="one boot at 1024+1024 + Ethernet")
    ap.add_argument("--pairs", type=int, default=12, help="12 KB / 32 KB boot pairs")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args(sys.argv[1:])))
