"""Adaptive per-link mesh TX power on hardware (owner decision D-906;
docs/design/mesh-discovery-invite.md §4, HITL T7).

Some C6 radios (rig-2's c6-71226c) lose 11-16 % of mesh frames at the old fixed power code
0x14 and almost none at 0x12 and below. This holds two DUTs of one rig (the lossy board as
`a`), flashes the `:esp32c6_netstack_meshdev` image, puts both on the rig AP with an effect
running, keys them into one mesh, and streams ACKed unicasts a -> b in three phases:

  fixed     `MESH TXP fixed`, `MESH PWR 0x14`: the baseline, every frame at 0x14
  converge  `MESH TXP start 0x14`, `MESH TXP auto`: the loop starts at the top and moves
  held      the same, settled, in --held-blocks blocks interleaved with as many blocks at
            fixed 0x14 (`ref`), so both see the same channel

Pass (mesh_txpower_core.verdict), with no resets and no render cadence drop: on a clean
channel (the interleaved 0x14 reference at or above the healthy 0.96 floor) held delivers no
worse than that reference (a gap over 2 points that the block pairs show beyond noise); on a
busy channel (reference below 0.96) held stays above the loop's 85 % lossy rate within its own
error and gives up no more frames than the 0x14 reference beyond chance (1 %), and the gap and
retry airtime are reported as numbers;
on a channel where 0x14 delivers >= 93 % the loop must also leave 0x14, settle at or below 0x12
and change level at most 4 times, plus a bounded recovery (4 moves, 2 more per further frame)
after each disturbance that cost a frame. A reference below 90 % FAILS as
ungraded (the link, not the loop, lost the frames) with the channel evidence: never a SKIP
(D-648). Only the mesh's own frames change power: the STA link to the AP keeps
the netstack's. Every serial line is saved under --out (the DUT logs of a failure).

The rigs cap every DUT transmit at WIFI TXATTEN 20 (power byte 0x04), under the loop's whole
0x08-0x14 range, so the test lifts the cap on both DUTs for its duration (MESH_TXATTEN_DB=0
in the BUILD target; `WIFI TXATTEN 0 temp`, which a reset undoes) and restores the rig's on
any exit it can catch, SIGTERM included.

    bazel run //pi/hitl/harness:mesh_txpower -- --server http://hitl-rig-2:8087 \\
        --units c6-71226c <peer unit> --out /tmp/mesh_txpower
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import signal
import sys
import time
from contextlib import ExitStack

import hitl_metrics
from hitl_mesh_range import RangeDut, _bring_up, _effect, _key
from mesh_smoke_core import is_reset, render
from mesh_txpower_core import (
    Pair,
    Phase,
    Result,
    attempt_rate,
    link,
    markdown,
    metrics,
    paired_gap,
    verdict,
)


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
    lost = s1.tx_fail - s0.tx_fail
    p = Phase(name, rate, attempts, s1.pwr, s1.pwr_changes - s0.pwr_changes, lost)
    _log(f"{name}: {json.dumps(p.row())} rssi_avg={s1.rssi_avg}")
    return p


_CAP = r"\[wifi\] TXATTEN (\d+) dB"


def _lift_cap(duts: list[RangeDut], db: int, stack: ExitStack, record: dict) -> None:
    """Set each DUT's TX cap to `db` for the test, and put the rig's back on the way out.

    The rigs cap every DUT transmit (WIFI TXATTEN 20: power byte 0x04, under the loop's whole
    0x08-0x14 range), so with the cap in force every level the loop picks goes out alike and
    T7 can't see the loop's power at all. `temp` leaves the DUT's persisted cap alone, so a
    run that dies (SIGKILL, a lost rig) leaves the board at full power only until its next
    reset: the release park, the next flash or a crash bring the rig's cap back. On any other
    exit (pass, failure, exception, SIGTERM) the ExitStack restores it here."""
    for d in duts:
        m = d.mark()
        d.send("WIFI TXATTEN")
        rig = int(re.search(_CAP, d.wait_raw(_CAP, 5.0, m)).group(1))
        record[f"txatten_rig_{d.label}"] = rig

        def restore(d: RangeDut = d, rig: int = rig) -> None:
            try:
                m = d.mark()
                d.send(f"WIFI TXATTEN {rig} temp")
                _log(f"{d.label}: cap restored: {d.wait_raw(_CAP, 5.0, m)}")
            except Exception as e:  # noqa: BLE001 — the DUT's persisted cap returns on reset
                _log(f"{d.label}: cap not restored ({e!r}); it returns on the DUT's next reset")

        stack.callback(restore)
        m = d.mark()
        d.send(f"WIFI TXATTEN {db} temp")
        got = d.wait_raw(_CAP, 5.0, m)
        record[f"txatten_{d.label}"] = got
        _log(f"{d.label}: rig cap {rig} dB; for the test: {got}")


def _held(a: RangeDut, b_id: str, args: argparse.Namespace) -> tuple[Phase, Phase, list[Pair], int]:
    """The settled loop against fixed 0x14 on the same channel: --held-blocks pairs of
    --block-frames unicasts, one block with the loop on and one with every frame at 0x14
    (the order alternating per pair), so drift in the channel's load hits both alike. Fixed
    mode leaves the loop's state alone (it neither decides nor moves while off). Also returns
    the sender's rssi_avg for the peer at the end (channel evidence)."""
    pairs: list[Pair] = []
    held, ref = Phase("held"), Phase("ref", pwr_end=0x14)
    s = s_first = _nb(a, b_id)
    for k in range(args.held_blocks):
        got: dict[str, tuple[int, int]] = {}
        for j, mode in enumerate(("auto", "fixed") if k % 2 == 0 else ("fixed", "auto")):
            a.cmd(f"MESH TXP {mode}", "ok", 5.0)
            _stream(a, b_id, args.block_frames, args.iv_us, (100 + 2 * k + j) & 0xFF)
            time.sleep(0.5)
            s1 = _nb(a, b_id)
            _, att = attempt_rate(s, s1)
            got[mode] = (s1.tx_ok - s.tx_ok, att)
            lost = s1.tx_fail - s.tx_fail
            if mode == "auto":
                held.pwr_end = s1.pwr
                held.tx_fail += lost
                loop = (lost, s1.pwr_changes - s.pwr_changes, s1.pwr)
            else:
                ref.tx_fail += lost
            s = s1
        pairs.append(Pair(*got["auto"], *got["fixed"], *loop))
    a.cmd("MESH TXP auto", "ok", 5.0)
    held.attempts = sum(p.held_attempts for p in pairs)
    ref.attempts = sum(p.ref_attempts for p in pairs)
    held.rate = sum(p.held_ok for p in pairs) / max(held.attempts, 1)
    ref.rate = sum(p.ref_ok for p in pairs) / max(ref.attempts, 1)
    held.changes = s.pwr_changes - s_first.pwr_changes
    for p in (held, ref):
        _log(f"{p.name}: {json.dumps(p.row())} rssi_avg={s.rssi_avg}")
    gap, se, t = paired_gap(pairs)
    _log(f"held vs ref: gap {gap:+.4f} +- {se:.4f} (t={t:.2f}, {len(pairs)} pairs)")
    return held, ref, pairs, s.rssi_avg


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
            if args.txatten_db >= 0:
                _lift_cap(duts, args.txatten_db, stack, record)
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
            if args.ab_blocks:
                # Diagnostics: fixed 0x14 against fixed --ab-low, interleaved ABBA in short
                # blocks so the channel's load (other rigs, BLE, the AP) hits both alike:
                # does the low level itself cost ACKs, or did the time between phases?
                a.cmd("MESH TXP fixed", "ok", 5.0)
                tot = {0x14: [0, 0], args.ab_low: [0, 0]}
                blocks = []
                for k in range(args.ab_blocks):
                    pair = (0x14, args.ab_low) if k % 2 == 0 else (args.ab_low, 0x14)
                    for j, pwr in enumerate(pair):
                        a.cmd(f"MESH PWR {pwr}", "ok", 5.0)
                        s0 = _nb(a, b_id)
                        _stream(a, b_id, args.ab_frames, args.iv_us, 100 + 2 * k + j)
                        time.sleep(0.5)
                        s1 = _nb(a, b_id)
                        ok = s1.tx_ok - s0.tx_ok
                        _, att = attempt_rate(s0, s1)
                        tot[pwr][0] += ok
                        tot[pwr][1] += att
                        blocks.append({"pwr": f"0x{pwr:02x}", "ok": ok, "attempts": att})
                        _log(f"ab block {k} pwr=0x{pwr:02x}: {ok}/{att}")
                record["ab"] = {
                    "blocks": blocks,
                    "totals": {f"0x{p:02x}": v for p, v in tot.items()},
                }
                for p, (ok, att) in tot.items():
                    _log(f"ab total pwr=0x{p:02x}: {ok}/{att} = {ok / max(att, 1):.4f}")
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
            R.held, R.ref, R.pairs, R.rssi = _held(a, b_id, args)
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
    for m in metrics(R):
        m = dict(m)
        hitl_metrics.emit("mesh_txpower", m.pop("metric"), m.pop("value"), m.pop("unit"), **m)
    record["result"] = {
        "ok": ok,
        "why": why,
        "phases": [p.row() for p in (R.fixed, R.converge, R.held, R.ref) if p],
        "pairs": [vars(p) for p in R.pairs],
        "render_fixed": R.render_fixed,
        "render_adaptive": R.render_adaptive,
        "resets": R.resets,
        "errors": R.errors,
        "metrics": metrics(R),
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
        "--held-blocks", type=int, default=8, help="held: interleaved loop / fixed 0x14 block pairs"
    )
    ap.add_argument("--block-frames", type=int, default=100, help="unicasts per held block")
    ap.add_argument(
        "--sweep", action="store_true", help="first, a fixed-power x BLE-scan A/B table"
    )
    ap.add_argument("--sweep-frames", type=int, default=300)
    ap.add_argument(
        "--ab-blocks", type=int, default=0, help="first, N interleaved 0x14 / --ab-low blocks"
    )
    ap.add_argument("--ab-low", type=lambda v: int(v, 0), default=0x08)
    ap.add_argument("--ab-frames", type=int, default=100)
    ap.add_argument(
        "--txatten-db",
        type=int,
        default=int(os.environ.get("MESH_TXATTEN_DB", "-1")),
        help="DUT TX cap for the run (dB; 0 = none; -1 = keep the rig's), restored on exit",
    )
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
    # A bazel timeout or a cancelled job sends SIGTERM: unwind (restore the rig's TX cap,
    # release the DUTs) instead of dying where we stand.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
