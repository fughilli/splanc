"""Mesh topics on hardware (docs/design/mesh-messaging.md §7): three tests, one driver.

C6 players on one rig, the `:esp32c6_netstack_meshdev` image, every console through the
non-resetting bridge (the DUT serial logs are saved under --out and named on FAIL). Setup
(hitl_mesh_clock_schedule.setup_pair): flash, wire-provision onto the rig AP, the probe
effect on every member, MESH ON with the run's dev site key; formed, mesh time synced.

--test imu (mesh_imu_share, the "magic rock"): no rig DUT has an IMU wired, so DUT a
    publishes synthetic IMU values (`MESH TOPIC fake on`) through the path a real IMU's take;
    b's effect subscribes (`topic "imu/gyro"`, `"imu/tap"`, `"imu/gyro" age`). b's uniforms
    are read back ~3 times a second: fresh, consistent, advancing; then a stops and b's age
    passes 1 s.
--test pub (mesh_topic_pub, an fx program publishing): a driver on a exports
    `count : topic "test/count"` (mesh_topic_driver.fx); b's effect subscribes. Same gates.
--test neighbour (mesh_neighbour, 3 DUTs): a quiet phase (relay background), then a
    publishes one-hop (scope local) and then flooded (scope mesh): the members get every
    one-hop packet and relay none of them, and relay the flooded ones; b's effect reads
    mesh/peers (= 2) and mesh/nearest.

Every test reports rate, loss, the mesh-time latency (p50/p95/p99/max) and the airtime the
stream took (mesh_topics_core.airtime_pct). Verdicts: mesh_topics_core (pure, unit-tested in
//pi/hitl/tests). A run that never reaches a verdict (bench, setup, driver) is a FAIL (D-648).

    bazel run -c opt //pi/hitl/harness:mesh_imu_share -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import sys
import time
from contextlib import ExitStack

import mesh_topics_core as core
from hitl_mesh_clock_schedule import Conn, Skip, setup_pair
from hitl_mesh_spike import _runfile
from mesh_smoke_core import is_reset

TESTS = {"imu": "mesh_imu_share", "pub": "mesh_topic_pub", "neighbour": "mesh_neighbour"}


def _log(msg: str) -> None:
    print(f"[mesh_topics] {msg}", flush=True)


async def read_uniforms(c: Conn, n: int) -> list[float]:
    r = await c.call(
        {
            "type": "get_fx_snapshot",
            "section": "SECTION_UNIFORMS",
            "deck": 0,
            "offset": 0,
            "maxLen": 4 * n,
        },
        "fx_debug",
    )
    data = (r.get("chunk") or {}).get("data") or ""
    return core.floats(base64.b64decode(data), n)


def topics_report(d, label: str) -> list[str]:
    m = d.mark()
    d.send("MESH TOPICS")
    try:
        d.wait_raw(r"\[mesh\] topicsend", 8.0, m)
    except TimeoutError:
        _log(f"{label}: no MESH TOPICS reply")
    lines = [t for t in d.since(m) if "[mesh] topic " in t]
    for t in lines:
        _log(f"{label}: {t.strip()}")
    return lines


def relayed(d) -> int:
    return int(d.stats()["mesh"].get("relayed", 0))


async def stream(a, b, args, rep: core.Stream, poll_of, n_slots: int, start, stop) -> None:
    """Publisher a streams (start/stop: callables); b's uniforms are polled throughout."""
    c = await Conn.open(b.url)
    try:
        b.cmd("MESH TOPIC reset")
        rep.baseline = poll_of(time.monotonic(), await read_uniforms(c, n_slots))
        _log(f"baseline: {rep.baseline}")
        a.cmd(f"MESH TOPIC hz {args.hz}")
        tx0 = core.report_line(await asyncio.to_thread(topics_report, a, "a"), "[mesh] topic tx ")
        await start(a)
        t0 = time.monotonic()
        await asyncio.sleep(1.0)  # the first values land
        end = time.monotonic() + args.seconds
        while time.monotonic() < end:
            rep.polls.append(poll_of(time.monotonic(), await read_uniforms(c, n_slots)))
            await asyncio.sleep(args.poll_s)
        rep.seconds = time.monotonic() - t0
        # Counters while the stream still runs (rate over the run, not the tail).
        tx = core.report_line(await asyncio.to_thread(topics_report, a, "a"), "[mesh] topic tx ")
        rep.tx = dict(tx)
        for k in ("tx", "bytes"):
            rep.tx[k] = int(tx.get(k, 0)) - int(tx0.get(k, 0))  # type: ignore[arg-type]
        rx_lines = await asyncio.to_thread(topics_report, b, "b")
        rep.rx = core.rx_from(
            rx_lines, int(a.node_id, 16) if isinstance(a.node_id, str) else int(a.node_id or 0)
        )
        if not rep.rx:  # node id formats differ between reports: the busiest publisher
            rep.rx = core.report_line(rx_lines, "[mesh] topic rx k=0 ")
        await stop(a)
        await asyncio.sleep(args.stale_wait_s)
        rep.after = poll_of(time.monotonic(), await read_uniforms(c, n_slots))
        _log(f"after stop: {rep.after}")
    finally:
        await c.close()


async def drive_imu(duts, args, rep: core.Stream) -> None:
    a, b = duts

    async def start(d):
        d.cmd("MESH TOPIC fake on")

    async def stop(d):
        d.cmd("MESH TOPIC fake off")

    await stream(a, b, args, rep, core.ImuPoll.of, core.IMU_SLOTS, start, stop)


async def drive_pub(duts, args, rep: core.Stream) -> None:
    a, b = duts
    with open(_runfile(args.driver), "rb") as fh:
        drv = fh.read()
    ca = await Conn.open(a.url)
    try:

        async def start(d):
            r = await ca.call(
                {
                    "type": "submit_driver",
                    "fxb": base64.b64encode(drv).decode(),
                    "poll_interval_ms": args.driver_poll_ms,
                },
                "driver_state",
            )
            _log(f"a: driver: {r}")

        async def stop(d):
            r = await ca.call({"type": "remove_driver"}, "driver_state")
            _log(f"a: driver removed: {r}")

        await stream(a, b, args, rep, core.CountPoll.of, core.PUB_SLOTS, start, stop)
    finally:
        await ca.close()


async def drive_neighbour(duts, args, rep: core.Neighbour) -> None:
    a, b = duts[0], duts[1]
    members = duts[1:]
    rep.members = [d.label for d in members]
    rep.n_nodes = len(duts)
    c = await Conn.open(b.url)
    try:
        a.cmd(f"MESH TOPIC hz {args.hz}")

        def counters() -> tuple[dict, dict, dict]:
            tx = core.report_line(topics_report(a, "a"), "[mesh] topic tx ")
            rel = {d.label: relayed(d) for d in members}
            rx = {}
            for d in members:
                kv = core.report_line(topics_report(d, d.label), "[mesh] topic rx k=0 ")
                rx[d.label] = int(kv.get("n", 0))  # type: ignore[arg-type]
            return tx, rel, rx

        async def phase(ph: core.NbPhase, publish: bool) -> None:
            if publish:
                a.cmd(f"MESH TOPIC scope {ph.scope}")
            for d in members:
                d.cmd("MESH TOPIC reset")
            tx0, rel0, _ = await asyncio.to_thread(counters)
            if publish:
                a.cmd("MESH TOPIC fake on")
            t0 = time.monotonic()
            await asyncio.sleep(args.phase_s)
            if publish and ph.scope == "local":
                # b's effect: the neighbour topics and the one-hop topic, while it streams.
                u = await read_uniforms(c, core.NB_SLOTS)
                rep.peers = u[core.NB_SLOT_PEERS]
                rep.nearest = u[core.NB_SLOT_NEAREST : core.NB_SLOT_NEAREST + 4]
                rep.value_live = u[core.NB_SLOT_AGE] < core.AGE_FRESH_S
                _log(f"b uniforms: {u}")
            if publish:
                a.cmd("MESH TOPIC fake off")
            ph.seconds = time.monotonic() - t0
            tx1, rel1, rx1 = await asyncio.to_thread(counters)
            ph.tx = int(tx1.get("tx", 0)) - int(tx0.get("tx", 0))  # type: ignore[arg-type]
            ph.bytes = int(tx1.get("bytes", 0)) - int(tx0.get("bytes", 0))  # type: ignore[arg-type]
            ph.relayed = {k: rel1[k] - rel0[k] for k in rel1}
            ph.received = rx1
            _log(f"{ph.scope}: {ph}")

        await phase(rep.quiet, False)
        await phase(rep.local, True)
        await asyncio.sleep(2.0)
        await phase(rep.mesh, True)
        a.cmd("MESH TOPIC scope local")
    finally:
        await c.close()


def run(args: argparse.Namespace) -> int:
    name = TESTS[args.test]
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    if args.units is None:
        args.units = [None] * (3 if args.test == "neighbour" else 2)
    rep: core.Stream | core.Neighbour = (
        core.Neighbour() if args.test == "neighbour" else core.Stream()
    )
    record: dict = {"test": name, "args": dict(vars(args)), "units": {}}
    duts: list = []
    verdict, why = "FAIL", ["no verdict"]
    try:
        with ExitStack() as stack:
            start = setup_pair(args, stack, record, duts)
            with ExitStack() as ap:
                if not args.no_ap_lock:
                    ap.enter_context(duts[0].res.ap_lock(name))
                if args.test == "imu":
                    asyncio.run(drive_imu(duts, args, rep))  # type: ignore[arg-type]
                elif args.test == "pub":
                    asyncio.run(drive_pub(duts, args, rep))  # type: ignore[arg-type]
                else:
                    asyncio.run(drive_neighbour(duts, args, rep))  # type: ignore[arg-type]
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
            if isinstance(rep, core.Neighbour):
                verdict, why = core.neighbour_verdict(rep)
            else:
                rep.copies = len(duts) - 1  # local scope: one acked copy per neighbour
                verdict, why = core.verdict(rep, "topic values")
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    summary = rep.summary()
    record.update({"summary": summary, "verdict": verdict, "why": why})
    if isinstance(rep, core.Stream):
        record["polls"] = [p.__dict__ for p in rep.polls]
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(json.dumps(summary, default=str)[:3000])
    if isinstance(rep, core.Neighbour):
        _log(core.neighbour_result_line(verdict, rep))
    else:
        _log(core.result_line(name, verdict, rep))
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument(
        "--test", choices=sorted(TESTS), default=os.environ.get("MESH_TOPICS_TEST", "imu")
    )
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_topics"))
    ap.add_argument(
        "--units", nargs="+", default=None, help="the publisher's unit, then the others"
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
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshImuProbe.fxb"),
    )
    ap.add_argument(
        "--driver",
        default=os.environ.get("MESH_DRIVER_RUNFILE", "_main/pi/hitl/harness/meshTopicDriver.fxb"),
    )
    ap.add_argument("--driver-poll-ms", type=int, default=50)
    ap.add_argument("--hz", type=int, default=core.HZ)
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--phase-s", type=float, default=20.0)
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
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_topics")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
