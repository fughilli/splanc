"""A member's IMU shared over the mesh, on hardware (docs/design/sensor-core.md "Sharing a
sensor over the mesh"): the "magic rock". Two C6 players on one rig, the
`:esp32c6_netstack_meshdev` image, every console through the non-resetting bridge (the DUT
serial logs are saved under --out and named on FAIL). No rig DUT has an IMU wired, so DUT a
sends synthetic samples (`MESH IMU fake on`, splanc_mesh::sensor::fake_vals) through the
same path a real IMU's take; the receiving side is the shipped one.

  setup     flash, wire-provision onto the rig AP, the probe effect (mesh_imu_probe.fx:
            mesh_imu_gyro / mesh_imu_tap / mesh_imu_age) on both, MESH ON with the run's dev
            site key; formed, mesh time synced
  baseline  b's uniforms (get_fx_snapshot SECTION_UNIFORMS): no sample yet (age = none)
  stream    a: MESH IMU fake on; b's uniforms read back ~3 times a second for --seconds:
            each read is a synthetic sample (gyro.z = 1, tap = seq // 20, the same sample),
            fresh (age < 0.5 s), the seq advancing
  stats     MESH IMU on both: a's sent / refused; b's received rate, losses and the
            delivery latency on mesh time (sample stamped when read on a, minus b's mesh
            time when b's tick took it) as p50/p95/p99/max
  stop      a: MESH IMU fake off; b's mesh_imu_age passes 1 s (an effect sees the rock go)
  off       MESH OFF

Verdict and thresholds: mesh_imu_share_core (pure, unit-tested in //pi/hitl/tests). A run
that never reaches a verdict (bench, setup, driver) is a FAIL (D-648).

    bazel run -c opt //pi/hitl/harness:mesh_imu_share -- --server http://hitl-rig-1:8087 \\
        --out /tmp/mesh_imu_share
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from contextlib import ExitStack

import mesh_imu_share_core as core
from hitl_mesh_clock_schedule import Conn, Skip, setup_pair
from mesh_smoke_core import is_reset


def _log(msg: str) -> None:
    print(f"[mesh_imu_share] {msg}", flush=True)


async def read_uniforms(c: Conn) -> list[float]:
    import base64

    r = await c.call(
        {
            "type": "get_fx_snapshot",
            "section": "SECTION_UNIFORMS",
            "deck": 0,
            "offset": 0,
            "maxLen": 4 * core.SLOTS,
        },
        "fx_debug",
    )
    data = (r.get("chunk") or {}).get("data") or ""
    return core.uniforms(base64.b64decode(data))


def imu_report(d, label: str) -> list[str]:
    m = d.mark()
    d.send("MESH IMU")
    try:
        d.wait_raw(r"\[mesh\] imuend", 8.0, m)
    except TimeoutError:
        _log(f"{label}: no MESH IMU reply")
    lines = [t for t in d.since(m) if "[mesh] imu " in t]
    for t in lines:
        _log(f"{label}: {t.strip()}")
    return lines


async def drive(a, b, args, rep: core.Report) -> None:
    c = await Conn.open(b.url)
    try:
        b.cmd("MESH IMU reset")
        rep.baseline = core.Poll.of(time.monotonic(), await read_uniforms(c))
        _log(f"baseline: {rep.baseline}")
        a.cmd(f"MESH IMU hz {args.hz}")
        a.cmd("MESH IMU fake on")
        t0 = time.monotonic()
        await asyncio.sleep(1.0)  # the first samples land
        end = time.monotonic() + args.seconds
        while time.monotonic() < end:
            p = core.Poll.of(time.monotonic(), await read_uniforms(c))
            rep.polls.append(p)
            await asyncio.sleep(args.poll_s)
        rep.seconds = time.monotonic() - t0
        # Counters while the stream still runs (rate over the run, not the tail).
        rep.tx = core.imu_line(await asyncio.to_thread(imu_report, a, "a"), "tx")
        rep.rx = core.imu_line(await asyncio.to_thread(imu_report, b, "b"), "rx")
        a.cmd("MESH IMU fake off")
        await asyncio.sleep(args.stale_wait_s)
        rep.after = core.Poll.of(time.monotonic(), await read_uniforms(c))
        _log(f"after stop: {rep.after}")
    finally:
        await c.close()


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    rep = core.Report()
    record: dict = {"args": dict(vars(args)), "units": {}}
    duts: list = []
    verdict, why = "FAIL", ["no verdict"]
    try:
        with ExitStack() as stack:
            start = setup_pair(args, stack, record, duts)
            a, b = duts
            with ExitStack() as ap:
                if not args.no_ap_lock:
                    ap.enter_context(a.res.ap_lock("mesh_imu_share"))
                asyncio.run(drive(a, b, args, rep))
            for d in duts:
                m = d.mark()
                d.send("MESH OFF")
                try:
                    d.mesh("ok", m, 5.0)
                except TimeoutError:
                    pass
            rep.resets = {
                d.label: [t for t in d.since(start[d.label]) if is_reset(t)] for d in duts
            }
            verdict, why = core.verdict(rep)
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    summary = rep.summary()
    record.update(
        {
            "summary": summary,
            "polls": [p.__dict__ for p in rep.polls],
            "verdict": verdict,
            "why": why,
        }
    )
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(json.dumps(summary, default=str)[:3000])
    _log(core.result_line(verdict, rep))
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_imu_share"))
    ap.add_argument("--units", nargs=2, default=None, help="the sender's and the receiver's unit")
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshImuProbe.fxb"),
    )
    ap.add_argument("--hz", type=int, default=core.HZ)
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--poll-s", type=float, default=0.3)
    ap.add_argument("--stale-wait-s", type=float, default=2.5)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=10.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_imu_share")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
