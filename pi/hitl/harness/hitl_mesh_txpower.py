"""Adaptive per-link mesh TX power on hardware (owner decision D-906;
docs/design/mesh-discovery-invite.md §4, HITL T7).

Some C6 radios (rig-2's c6-71226c) lose 11-16 % of mesh frames at the old fixed power code
0x14 and almost none at 0x12 and below. This holds two DUTs of one rig (the lossy board as
`a`), flashes the `:esp32c6_netstack_meshdev` image, puts both on the rig AP with an effect
running, keys them into one mesh, and streams ACKed unicasts a -> b in three phases:

  fixed     `MESH TXP fixed`, `MESH PWR 0x14`: the baseline, every frame at 0x14
  converge  `MESH TXP start 0x14`, `MESH TXP auto`: the loop starts at the top and moves
  held      the same, settled: the link's ACK rate and level

Pass (mesh_txpower_core.verdict): the loop leaves 0x14, settles at or below 0x12, holds an
ACK rate >= 95 % and no worse than the baseline, with few level changes, no resets, and no
render cadence drop. Only the mesh's own frames change power: the STA link to the AP keeps
the netstack's. Every serial line is saved under --out (the DUT logs of a failure).

    bazel run //pi/hitl/harness:mesh_txpower -- --server http://hitl-rig-2:8087 \\
        --units c6-71226c <peer unit> --out /tmp/mesh_txpower
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import time
from contextlib import ExitStack

from hitl_mesh_range import RangeDut, _bring_up, _effect, _key
from mesh_smoke_core import is_reset, render
from mesh_txpower_core import Phase, Result, attempt_rate, link, markdown, verdict


def _log(msg: str) -> None:
    print(f"[mesh_txpower] {msg}", flush=True)


def _nb(d: RangeDut, peer: str):
    for attempt in (1, 2):
        m = d.mark()
        d.send("MESH NB")
        try:
            d.mesh("nbend", m, 5.0)
        except TimeoutError:
            if attempt == 2:
                raise
            continue
        s = link(d.since(m), peer)
        if s is not None:
            return s
    raise RuntimeError(f"{d.label}: no nb line for {peer}")


def _stream(a: RangeDut, b_id: str, n: int, iv_us: int, tag: int) -> None:
    m = a.mark()
    a.test(dst=b_id, port=18, n=n, iv=iv_us, len=120, ack=1, tag=tag)
    a.mesh("testend", m, n * iv_us / 1e6 * 3 + 20, tag=str(tag))


def _phase(name: str, a: RangeDut, b_id: str, n: int, iv: int, tag: int) -> Phase:
    s0 = _nb(a, b_id)
    _stream(a, b_id, n, iv, tag)
    time.sleep(1.0)
    s1 = _nb(a, b_id)
    rate, attempts = attempt_rate(s0, s1)
    p = Phase(name, rate, attempts, s1.pwr, s1.pwr_changes - s0.pwr_changes)
    _log(f"{name}: {json.dumps(p.row())} rssi_avg={s1.rssi_avg}")
    return p


def run(args: argparse.Namespace) -> int:
    record: dict = {"args": {k: v for k, v in vars(args).items() if k != "fxb_bytes"}}
    R = Result()
    with ExitStack() as stack:
        duts = _bring_up(args, stack, record)
        a, b = duts
        start = {d.label: d.mark() for d in duts}
        mesh_id = f"{secrets.randbits(31) | 1:08x}"
        try:
            site = secrets.token_hex(32)
            ids = _key(duts, args, mesh_id, site)
            if args.mesh_first:
                if _effect(duts, args):
                    ids = _key(duts, args, mesh_id, site)
                time.sleep(args.settle)
            record["ids"] = ids
            b_id = ids["b"]
            if args.sweep:
                # Diagnostics: the per-attempt ACK rate at fixed levels, with discovery's
                # BLE scan as it is and capped to 0 on both DUTs (is the loss the power, or
                # the radio time BLE takes?).
                a.cmd("MESH TXP fixed", "ok", 5.0)
                rows = []
                for scan in ("auto", "0"):
                    for d in duts:
                        d.cmd(f"MESH SCAN {scan}", "ok", 5.0)
                    time.sleep(2.0)
                    for k, pwr in enumerate((0x14, 0x12, 0x10, 0x0C)):
                        a.cmd(f"MESH PWR {pwr}", "ok", 5.0)
                        p = _phase(
                            f"sweep scan={scan} pwr=0x{pwr:02x}",
                            a,
                            b_id,
                            args.sweep_frames,
                            args.iv_us,
                            80 + k + (10 if scan == "0" else 0),
                        )
                        rows.append(
                            {
                                "scan": scan,
                                "pwr": f"0x{pwr:02x}",
                                "ack_rate": p.rate,
                                "attempts": p.attempts,
                            }
                        )
                for d in duts:
                    d.cmd("MESH SCAN auto", "ok", 5.0)
                record["sweep"] = rows
            # Baseline: adaptive off, every frame at the top level.
            a.cmd("MESH TXP fixed", "ok", 5.0)
            a.cmd(f"MESH PWR {0x14}", "ok", 5.0)
            mk = a.mark()
            R.fixed = _phase("fixed", a, b_id, args.frames, args.iv_us, 71)
            R.render_fixed = render(a.since(mk))
            # Adaptive from the top: the loop at work, then settled.
            a.cmd(f"MESH TXP start {0x14}", "ok", 5.0)
            a.cmd("MESH TXP auto", "ok", 5.0)
            mk = a.mark()
            R.converge = _phase("converge", a, b_id, args.converge_frames, args.iv_us, 72)
            R.held = _phase("held", a, b_id, args.frames, args.iv_us, 73)
            R.render_adaptive = render(a.since(mk))
        except Exception as e:  # noqa: BLE001 — judged by verdict(); the logs are under --out
            R.errors["run"] = repr(e)
        for d in duts:
            R.resets[d.label] = [t for t in d.since(start[d.label]) if is_reset(t)]
            d.send("MESH INFO")
            d.send("MESH NB")
            time.sleep(1.0)
            d.send("MESH OFF")
            time.sleep(1.0)
    ok, why = verdict(R)
    record["result"] = {
        "ok": ok,
        "why": why,
        "phases": [p.row() for p in (R.fixed, R.converge, R.held) if p],
        "render_fixed": R.render_fixed,
        "render_adaptive": R.render_adaptive,
        "resets": R.resets,
        "errors": R.errors,
    }
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    md = markdown(R, ok, why)
    if record.get("sweep"):
        md += "\n### Diagnostic sweep (fixed power, a -> b)\n\n"
        md += "| BLE scan | pwr | ACK rate | attempts |\n| --- | --- | --- | --- |\n"
        md += "".join(
            f"| {r['scan']} | {r['pwr']} | {r['ack_rate']} | {r['attempts']} |\n"
            for r in record["sweep"]
        )
    with open(os.path.join(args.out, "results.md"), "w") as f:
        f.write(md)
    print(md)
    if not ok:
        _log(f"FAIL; DUT serial logs: {args.out}/serial-*.log")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_txpower"))
    ap.add_argument(
        "--units", nargs=2, default=None, help="the lossy C6 first, then its peer (one rig)"
    )
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb"),
    )
    ap.add_argument("--no-flash", action="store_true")
    ap.add_argument("--mesh-first", action="store_true")
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--frames", type=int, default=500, help="unicasts per measured phase")
    ap.add_argument("--converge-frames", type=int, default=400)
    ap.add_argument(
        "--sweep", action="store_true", help="first, a fixed-power x BLE-scan A/B table"
    )
    ap.add_argument("--sweep-frames", type=int, default=300)
    ap.add_argument("--iv-us", type=int, default=20_000)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3600.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_txpower")
    )
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
