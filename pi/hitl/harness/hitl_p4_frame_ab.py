"""Frame times of two P4 images on the same board, at the largest configuration.

For a change that should not cost frame time (build flags, a code move): image B against
image A, at 1024+1024 LEDs with Ethernet on, on one seeded `esp32p4-c6` unit with the
`ethernet` cap, in one reservation. Rounds alternate A, B, A, B. Each round:

  1. flash the image (full erase), Improv-provision it onto the rig's AP;
  2. over wss, 1024 LEDs on both channels (it restarts), then Ethernet on, saved, and a
     board restart, so it renders with the link, Ethernet and 2048 LEDs as a big lamp does;
  3. a 2048-LED map, then each effect alone (fx_perf_bench's effects and the owner's four)
     and crossfades at position 0.5 (both decks render every frame; linear RGB and HSV);
  4. perf on, settle, and settled PerfReports per measurement: BASIC by default (frames as a
     lamp renders them); --perf-mode FULL is fx_bench's mode, whose opcode counting keeps
     every effect on the scalar VM (no lane executor).

The verdict (p4_frame_ab_core): no effect's median frame more than 5% slower than A's, and
the geometric mean over all of them within 1%. Writes both images' figures as JSON.

    bazel run //pi/hitl/harness:p4_frame_ab -- --a main.tar --b change.tar \\
        --server http://hitl-rig-4:8087 --out /tmp/ab.json
"""

from __future__ import annotations

import argparse
import asyncio
import glob
import json
import os
import subprocess
import sys
import time

import hitl_ws
from fx_bench import _rpc, _submit_map, compile_fx, default_fx_compile
from hitl_client import Reservation, ReserveError
from hitl_map_upload import _open_ws
from hitl_p4_big_lamp import RESTART_S, _hardware, _set_counts, _set_ethernet, lamp
from hitl_p4_eth_runtime import flash, front_end_address
from p4_frame_ab_core import compare, frames, per_image, table
from provision import HarnessError, dut_target, provision_dut

LEDS = 2048
XFADES = [  # (deck A, deck B, mode): 0 linear RGB, 1 HSV
    ("plasma", "noise", 0),
    ("fire_helix_moving_opt", "rainforest_opt", 0),
    ("metaballs_sign_opt", "rainbow_overload_sign_2_opt", 1),
]
SKIP = {"texture"}  # needs a streamed texture


def default_effect_dirs() -> list[str]:
    """fx_perf_bench's effects and the owner's four optimized ones, from runfiles."""
    from python.runfiles import runfiles

    r = runfiles.Create()
    out = []
    for probe in ("effects/plasma.fx", "optimized/rainforest_opt.fx"):
        p = r.Rlocation(f"_main/firmware/fx_perf_bench/{probe}") if r else None
        if p and os.path.exists(p):
            out.append(os.path.dirname(p))
    if len(out) != 2:
        raise HarnessError("no effect sources in runfiles: pass --effects")
    return out


def effects(dirs: list[str]) -> dict[str, str]:
    out = {}
    for d in dirs:
        for p in sorted(glob.glob(os.path.join(d, "*.fx"))):
            name = os.path.basename(p)[:-3]
            if name not in SKIP:
                out[name] = p
    return out


async def _perf(sock, settle_s: float, mode: str, reports: int = 4) -> dict:
    """Perf on (`mode`), settle, then `reports` settled reports a second apart, their ticks merged
    (by frame sequence number: a report's ticks overlap the previous one's)."""
    await _rpc(sock, {"type": "set_perf", "mode": mode, "interval_ms": 0}, "perf_report")
    await asyncio.sleep(settle_s)
    merged, ticks = {}, {}
    for i in range(reports):
        rep = await _rpc(sock, {"type": "get_perf_report"}, "perf_report")
        merged = rep if not merged else {**merged, "overruns": rep.get("overruns", 0)}
        for t in rep.get("ticks") or []:
            ticks[int(t.get("seq", 0))] = t
        if i + 1 < reports:
            await asyncio.sleep(1.0)
    merged["ticks"] = [ticks[k] for k in sorted(ticks)]
    return merged


async def _load(sock, label: str, fxb: bytes, deck: int) -> None:
    import base64

    msg = {
        "type": "submit_effect",
        "effect_id": f"__ab_{label}",
        "fxb": base64.b64encode(fxb).decode("ascii"),
        "activate": True,
        "deck": deck,
    }
    await _rpc(sock, msg, "result_ready", timeout=60)


async def _measure(
    url: str, fxbs: dict[str, bytes], settle_s: float, mode: str
) -> tuple[dict, int]:
    sock = await _open_ws(url, True, time.monotonic() + hitl_ws.CONNECT_SETTLE)
    out, cpu = {}, 0
    try:
        await _submit_map(sock, LEDS)
        await _rpc(sock, {"type": "set_crossfade", "position": 0.0}, "welcome", timeout=20)
        for name, fxb in fxbs.items():
            await _load(sock, name, fxb, 0)
            rep = await _perf(sock, settle_s, mode)
            cpu = int(rep.get("cpuHz", 0) or cpu)
            f = frames(rep)
            print(f"[ab] {name}: {f}", flush=True)
            if f:
                out[name] = f
        for a, b, blend in XFADES:
            await _load(sock, a, fxbs[a], 0)
            await _load(sock, b, fxbs[b], 1)
            await _rpc(
                sock,
                {"type": "set_crossfade", "position": 0.5, "mode": blend},
                "welcome",
                timeout=20,
            )
            label = f"xfade {a} > {b} ({'hsv' if blend else 'rgb'})"
            f = frames(await _perf(sock, settle_s, mode))
            print(f"[ab] {label}: {f}", flush=True)
            if f:
                out[label] = f
            await _rpc(sock, {"type": "set_crossfade", "position": 0.0}, "welcome", timeout=20)
    finally:
        await sock.close()
    return out, cpu


def one_round(
    res: Reservation, creds, bundle: str, fxbs: dict[str, bytes], args
) -> tuple[dict, int]:
    log = flash(res, bundle, args.monitor_seconds)
    addr = front_end_address(res, log, args.monitor_seconds)
    redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
    host, port = dut_target(redirect, "wss")
    with res.forward(host, port) as local:
        url = f"wss://localhost:{local}/ws"
        asyncio.run(_set_counts(url))
        time.sleep(8)  # it restarts to resize its buffers
        big = lamp(asyncio.run(_hardware(url, RESTART_S)))
        if big is None or big.counts != (1024, 1024):
            raise HarnessError(f"not at 1024+1024 after the restart: {big}")
        eth = asyncio.run(_set_ethernet(url, 16))
        if eth != "up":
            raise HarnessError(f"Ethernet did not come up: {eth}")
        # Opening the CH343 port resets the P4 (RTS -> EN): it comes back with Ethernet saved.
        res.ssh_serialized("hitl-monitor --seconds 25", capture=True, timeout=90)
        if lamp(asyncio.run(_hardware(url, RESTART_S))) is None:
            raise HarnessError("unreachable after the restart with Ethernet saved")
        return asyncio.run(_measure(url, fxbs, args.settle, args.perf_mode))


def run(args) -> int:
    srcs = effects(args.effects or default_effect_dirs())
    fxc = args.fx_compile or default_fx_compile()
    fxbs = {k: compile_fx(fxc, p, optimize=True) for k, p in srcs.items()}
    rounds: dict[str, list] = {"A": [], "B": []}
    cpu = 0
    board = args.device
    # One reservation per image and round, on the same board: a rig with others waiting ends a
    # hold after 15 minutes, and a round is about 8.
    for i in range(args.rounds):
        for tag, bundle in (("A", args.a), ("B", args.b)):
            res = Reservation(
                server=args.server,
                owner=args.owner,
                sku="esp32p4-c6",
                require_caps=["ethernet"],
                device=board,
            )
            try:
                res.acquire()
                board = board or res.device
                creds = res.wifi()
                if not creds:
                    raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
                print(f"[ab] round {i + 1} image {tag} on {board}", flush=True)
                got, c = one_round(res, creds, bundle, fxbs, args)
                rounds[tag].append(got)
                cpu = c or cpu
            except (HarnessError, ReserveError, subprocess.CalledProcessError) as e:
                print(f"\nFAIL: {e}", file=sys.stderr)
                return 1
            finally:
                res.release()
    a, b = per_image(rounds["A"]), per_image(rounds["B"])
    v = compare(a, b, args.margin, args.drift)
    print(table(v, cpu))
    if args.out:
        with open(args.out, "w") as f:
            json.dump(
                {
                    "cpu_hz": cpu,
                    "rounds": {
                        k: [{n: vars(x) for n, x in r.items()} for r in rs]
                        for k, rs in rounds.items()
                    },
                },
                f,
                indent=1,
            )
    print(f"RESULT p4_frame_ab verdict={'FAIL' if v.why else 'PASS'} why={'; '.join(v.why) or '-'}")
    return 1 if v.why else 0


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--a", required=True, help="image A's P4 flash bundle .tar (the baseline)")
    ap.add_argument("--b", required=True, help="image B's P4 flash bundle .tar")
    ap.add_argument("--server")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument(
        "--effects", nargs="+", help="directories of .fx effects (default: fx_perf_bench's)"
    )
    ap.add_argument("--fx-compile")
    ap.add_argument("--rounds", type=int, default=2)
    ap.add_argument("--settle", type=float, default=3.0, help="seconds before the first report")
    ap.add_argument(
        "--perf-mode",
        default="BASIC",
        choices=["BASIC", "FULL"],
        help="BASIC: frames as a lamp renders them (lane executor on). FULL: fx_bench's mode (opcode "
        "counting, which keeps every effect on the scalar VM)",
    )
    ap.add_argument("--margin", type=float, default=0.05)
    ap.add_argument("--drift", type=float, default=0.01)
    ap.add_argument("--monitor-seconds", type=float, default=45.0)
    ap.add_argument("--improv-timeout", type=float, default=90.0)
    ap.add_argument("--out")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
