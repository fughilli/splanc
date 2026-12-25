"""The agent's mesh tools on hardware (docs/design/mesh-messaging.md §5): what get_mesh,
list_topics, publish_topic and deploy_driver{nodes} stand on, driven exactly as the agent
drives them, through ONE session to the gateway.

Three C6 players on one rig, the `:esp32c6_netstack_meshdev` image, every console through the
non-resetting bridge (the DUT serial logs are saved under --out and named on FAIL). Setup:
mesh_clock_schedule's (flash, wire-provision onto the rig AP, the subscriber effect
`meshTopicProbe.fxb` on every member, MESH ON), on a closed mesh with this run's admin key
(a driver share is a blob share, like an effect's); the gateway session unlocked with the
admin's grant, as the app (or the bridge as a delegate) does.

  cue      mesh_send{set_topic{test/count = 4242}} to s alone (publish_topic{values}): s's
           records show its subscription set by a control (origin 0xffff)
  driver   mesh_send{submit_driver{count-pub}} to p alone (deploy_driver{nodes}), as 1 KB
           upload_chunk windows (a blob share): p answers OK, its records name the driver
           with the hash of what was sent; the gateway (not named) loads nothing
  publish  mesh_send{set_topic{publish: 20 Hz, mesh}} to p (publish_topic{hz, scope})
  records  after 5 s, every member's records through the gateway (get_mesh / list_topics):
           p publishes test/count at its settings; s's subscription follows p (origin p,
           fresh) and s hears p (rate, loss, latency median)

Verdicts: mesh_topics_core.agent_tools_verdict (pure, unit-tested in //pi/hitl/tests). A run
that never reaches a verdict (bench, setup, driver) is a FAIL (D-648).

    bazel run -c opt //pi/hitl/harness:mesh_agent_tools -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import secrets
import sys
import time
from contextlib import ExitStack

import mesh_topics_core as core
from hitl_mesh_clock_schedule import Conn, Skip, _enc, setup_pair
from hitl_mesh_join_admin import Tool, _unb64, admin_msg
from hitl_mesh_spike import _runfile
from mesh_join_admin_core import admin_error
from mesh_smoke_core import is_reset


def _log(msg: str) -> None:
    print(f"[mesh_agent_tools] {msg}", flush=True)


def mesh_send(inner: dict, op: int, nodes: list[int], timeout_ms: int = 8000) -> dict:
    """mesh_send to `nodes` only (skip_gateway: the gateway was not named)."""
    return {
        "type": "mesh_send",
        "op_id": op,
        "targets": {"nodes": nodes, "skip_gateway": True},
        "inner": base64.b64encode(_enc(inner)).decode("ascii"),
        "want_reply": True,
        "timeout_ms": timeout_ms,
    }


async def relay_small(gw: Conn, inner: dict, op: int, nodes: list[int]) -> dict | None:
    await gw.call(mesh_send(inner, op, nodes), "mesh", timeout=20.0)
    return await gw.result(op, 12.0)


async def relay_chunked(
    gw: Conn, inner: dict, op: int, nodes: list[int], window: int
) -> dict | None:
    """The mesh_send as UploadChunk windows of kind EFFECT (how the app and the agent send a
    share too big for one mesh packet), then the members' pushed answer."""
    frame = _enc(mesh_send(inner, op, nodes, 12000))
    upload = secrets.randbits(30) | 1
    seq = 0
    for off in range(0, len(frame), window):
        last = off + window >= len(frame)
        chunk = {
            "type": "upload_chunk",
            "upload_id": upload,
            "seq": seq,
            "last": last,
            "kind": "EFFECT",
            "payload": base64.b64encode(frame[off : off + window]).decode("ascii"),
        }
        rep = await gw.call(chunk, "chunk_ack", "mesh", "result_ready", timeout=20.0)
        if not last and rep.get("type") != "chunk_ack":
            raise RuntimeError(f"upload window {seq}: {rep}")
        seq += 1
    return await gw.result(op, 20.0)


async def member_records(gw: Conn, node: int, timeout_s: float = 30.0) -> dict:
    """One member's DEVICE_LOG_MEMBER records through the gateway (node 0: the gateway),
    paged; "busy" and lost pages are asked again until `timeout_s`."""
    data = b""
    offset = 0
    end_t = time.monotonic() + timeout_s
    while True:
        if time.monotonic() > end_t:
            raise TimeoutError(f"member records of {node:#06x}: {len(data)} B by the deadline")
        try:
            m = await gw.call(
                {
                    "type": "get_device_log",
                    "part": "DEVICE_LOG_MEMBER",
                    "offset": offset,
                    "max_bytes": 1024,
                    "node": node,
                },
                "device_log",
                timeout=6.0,
            )
        except asyncio.TimeoutError:
            continue
        err = m.get("error") or ""
        if err in ("busy", "timeout", "bad_answer"):
            await asyncio.sleep(0.5)
            continue
        if err:
            raise RuntimeError(f"member records of {node:#06x}: {err}")
        if int(m.get("layout") or 0) not in (0, core.REC_LAYOUT):
            raise RuntimeError(f"member records layout {m.get('layout')}")
        page = base64.b64decode(m.get("data") or "")
        if int(m.get("offset") or 0) == offset:
            data += page
        nxt, end = int(m.get("next") or 0), int(m.get("end") or 0)
        if nxt >= end:
            return core.decode_member(data)
        if nxt <= offset and not page:
            raise RuntimeError(f"member records of {node:#06x}: no progress at {offset}")
        offset = nxt


async def unlock(gw: Conn, members: list, args, tool: Tool) -> None:
    """The gateway connection's admin grant (the app's unlock; the bridge signs one as a
    delegate), once every member is on its roster; they sync the session."""
    want = {int(str(d.node_id), 16) for d in members}
    end = time.monotonic() + args.form_timeout
    while True:
        st = (await gw.call({"type": "get_mesh"}, "mesh")).get("state") or {}
        if want <= {int(x.get("node", 0)) for x in st.get("members", [])}:
            break
        if time.monotonic() > end:
            raise Skip(f"members {sorted(want)} never all on the gateway's roster")
        await asyncio.sleep(1.0)
    marks = {d.label: d.mark() for d in members}
    g = tool.grant(
        secrets.randbits(31) | 1,
        int(st["node"]),
        _unb64(st.get("deviceKey")),
        int(st.get("meshS", 0)) + 3600,
    )
    err = admin_error(
        await gw.call(admin_msg("unlock", grant=base64.b64encode(g).decode()), "mesh")
    )
    if err != "MESH_ADMIN_OK":
        raise Skip(f"unlock: {err}")
    for d in members:
        try:
            d.wait_raw(r"\[mesh\] session synced", args.sync_timeout, marks[d.label])
        except TimeoutError:
            _log(f"{d.label}: no [mesh] session synced line")


async def drive(duts, args, rep: core.AgentTools, tool: Tool, drv: bytes) -> None:
    a, p, s = duts
    p_node, s_node = int(str(p.node_id), 16), int(str(s.node_id), 16)
    rep.p_node = p_node
    rep.driver_hash = core.fnv1a(drv)
    gw = await Conn.open(a.url)
    try:
        await unlock(gw, [p, s], args, tool)
        # cue: a topic set by hand on s alone.
        r = await relay_small(
            gw, {"type": "set_topic", "name": core.TOPIC, "values": [4242.0]}, 0x5101, [s_node]
        )
        _log(f"cue: {json.dumps(r)[:300]}")
        await asyncio.sleep(1.0)
        t0 = time.monotonic()
        rep.cue = await member_records(gw, s_node)
        rep.reads_s.append(time.monotonic() - t0)
        _log(f"s after the cue: {rep.cue}")
        # driver: the publisher by node, a blob share.
        inner = {
            "type": "submit_driver",
            "fxb": base64.b64encode(drv).decode("ascii"),
            "poll_interval_ms": args.driver_poll_ms,
            "name": core.DRIVER_NAME,
        }
        r = await relay_chunked(gw, inner, 0x5102, [p_node], args.window)
        _log(f"driver: {json.dumps(r)[:300]}")
        ans = next(
            (x for x in (r or {}).get("members", []) if int(x.get("node", 0)) == p_node), None
        )
        rep.driver_answer = str((ans or {}).get("status", "MESH_MEMBER_OK" if ans else "none"))
        # publish: p's settings.
        pub = {"type": "set_topic", "publish": {"set": True, "hz": core.HZ, "mesh_scope": True}}
        r = await relay_small(gw, pub, 0x5103, [p_node])
        _log(f"publish: {json.dumps(r)[:300]}")
        await asyncio.sleep(args.settle_s)
        # records: the gateway, the publisher, the subscriber.
        for node, key in ((0, "gateway"), (p_node, "p"), (s_node, "s")):
            t0 = time.monotonic()
            setattr(rep, key, await member_records(gw, node))
            rep.reads_s.append(time.monotonic() - t0)
            _log(f"{key} ({time.monotonic() - t0:.1f} s): {getattr(rep, key)}")
    finally:
        await gw.close()


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    tool = Tool(_runfile(args.tool))
    with open(_runfile(args.driver), "rb") as fh:
        drv = fh.read()
    if args.units is None:
        args.units = [None, None, None]
    rep = core.AgentTools()
    record: dict = {"test": "mesh_agent_tools", "args": dict(vars(args)), "units": {}}
    duts: list = []
    verdict, why = "FAIL", ["no verdict"]
    try:
        with ExitStack() as stack:
            start = setup_pair(args, stack, record, duts, tool)
            with ExitStack() as ap:
                if not args.no_ap_lock:
                    ap.enter_context(duts[0].res.ap_lock("mesh_agent_tools"))
                asyncio.run(drive(duts, args, rep, tool, drv))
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
            verdict, why = core.agent_tools_verdict(rep)
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    record.update({"summary": rep.summary(), "verdict": verdict, "why": why})
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(core.agent_tools_result_line(verdict, rep))
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_agent_tools"))
    ap.add_argument(
        "--units",
        nargs=3,
        default=None,
        help="the gateway's, the publisher's and the subscriber's unit",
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
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTopicProbe.fxb"),
    )
    ap.add_argument(
        "--driver",
        default=os.environ.get("MESH_DRIVER_RUNFILE", "_main/pi/hitl/harness/meshTopicDriver.fxb"),
    )
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument("--driver-poll-ms", type=int, default=50)
    ap.add_argument("--window", type=int, default=1024)
    ap.add_argument("--settle-s", type=float, default=5.0)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=10.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_agent_tools")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
