"""Scenes on hardware (docs/design/mesh-messaging.md §4): a two-program scene saved and cued
through ONE gateway session, exactly as the agent's save_scene / cue_scene send it, then a
member that rejoins mid-scene picks up its own entry from the gateway's catch-up.

Three C6 players on one rig, the `:esp32c6_netstack_meshdev` image, every console through the
non-resetting bridge (the DUT serial logs are saved under --out and named on FAIL). Setup:
mesh_clock_schedule's (flash, wire-provision onto the rig AP, wall clock, MESH ON) on a
closed mesh with this run's admin key; the gateway session unlocked with the admin's grant.
a = the gateway, p = the rock (the publisher), s = a lamp (a subscriber).

  driver   mesh_send{submit_driver{count-pub}} to p alone (deploy_driver{nodes}): the
           publisher of test/count, as in mesh_agent_tools
  store    mesh_send{submit_effect{store}} of the two programs to every member and the
           gateway (save_scene's effect stores: sc_pub, the rock's look; sc_sub, the
           test/count follower), then mesh_send{store_scene{hitl-rock}}: entry 0 = p by
           node -> sc_pub (a cut), entry 1 = everyone else -> sc_sub (1.5 s)
  cue      mesh_send{cue_scene{hitl-rock, anchor = now + 3 s}} to p (and the gateway, which
           always applies it), not s: a and p log their own entry, the same show-grid frame
           k, and the applied frame's wall time
  rejoin   s is reset and re-provisioned (it never saw the cue); the gateway's catch-up
           sends it the cued scene and it logs entry 1 (sc_sub) with anchor 0, and its
           member records (through the gateway) show sc_sub rendering

Verdicts: mesh_scene_core.verdict (pure, unit-tested in //pi/hitl/tests). A run that never
reaches a verdict (bench, setup, driver) is a FAIL (D-648).

    bazel run -c opt //pi/hitl/harness:mesh_scene -- --server http://hitl-rig-2:8087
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

import clock_app_core as clk
import mesh_scene_core as core
import mesh_topics_core as topics
from hitl_mesh_agent_tools import member_records, relay_chunked, unlock
from hitl_mesh_clock_schedule import Conn, Skip, _enc, setup_pair, sync
from hitl_mesh_join_admin import Tool
from hitl_mesh_smoke import _wait_lease
from hitl_mesh_spike import _runfile
from mesh_smoke_core import is_reset


def _log(msg: str) -> None:
    print(f"[mesh_scene] {msg}", flush=True)


def mesh_send_all(
    inner: dict, op: int, nodes: list[int] | None = None, timeout_ms: int = 8000
) -> dict:
    """mesh_send to every member (or `nodes`), the gateway applying it too (as the agent's
    meshRelay without onlyNodes)."""
    return {
        "type": "mesh_send",
        "op_id": op,
        "targets": {"nodes": nodes} if nodes else {},
        "inner": base64.b64encode(_enc(inner)).decode("ascii"),
        "want_reply": True,
        "timeout_ms": timeout_ms,
    }


async def relay_all(gw: Conn, inner: dict, op: int, nodes: list[int] | None = None) -> dict | None:
    # The gateway applies a scene arm itself too (it is a member), so its direct reply is
    # its own scene_state; the members' answers come as the pushed mesh result.
    rep = await gw.call(
        mesh_send_all(inner, op, nodes), "mesh", "scene_state", "error", timeout=20.0
    )
    if rep.get("type") == "error":
        raise RuntimeError(f"{inner['type']}: {rep}")
    return await gw.result(op, 12.0)


async def store_effect_all(
    gw: Conn, effect_id: str, fxb: bytes, op: int, window: int
) -> dict | None:
    """submit_effect{store} to every store, as UploadChunk windows (client.meshStoreEffect)."""
    inner = {
        "type": "submit_effect",
        "effect_id": effect_id,
        "fxb": base64.b64encode(fxb).decode("ascii"),
        "store": True,
        "name": effect_id,
    }
    frame = _enc(mesh_send_all(inner, op, None, 12000))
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
        rep = await gw.call(chunk, "chunk_ack", "mesh", "result_ready", "error", timeout=20.0)
        if rep.get("type") == "error":
            raise RuntimeError(f"store {effect_id}: {rep}")
        if not last and rep.get("type") != "chunk_ack":
            raise RuntimeError(f"upload window {seq}: {rep}")
        seq += 1
    return await gw.result(op, 20.0)


def answers(r: dict | None) -> dict:
    return {
        int(x.get("node", 0)): str(x.get("status", "MESH_MEMBER_OK"))
        for x in (r or {}).get("members", [])
    }


def scene_msg(p_node: int) -> dict:
    return {
        "type": "store_scene",
        "scene": {
            "id": core.SCENE_ID,
            "name": "HITL rock",
            "entries": [
                {"nodes": [p_node], "effect_id": core.PUB_FX},
                {"effect_id": core.SUB_FX, "transition_ms": 1500},
            ],
        },
    }


async def share_clock(gw: Conn, duts) -> None:
    """The show epoch and the wall clock on the gateway (mesh_clock_schedule's clock step):
    what the app sets when it opens a show. Without it each member keeps its own SNTP clock
    and has no mesh wall record, so a cue lands by wall clock, not on one grid frame."""
    marks = {d.label: d.mark() for d in duts}
    off, _ = await sync(gw, 8)
    epoch = int(round(time.monotonic() * 1000.0 + off + 1500))
    await gw.call({"type": "set_time_base", "epoch_ms": epoch}, "welcome")
    off, rtt = await sync(gw, 8)
    await gw.call(
        {
            "type": "set_wall_clock",
            "unix_ms": int(round(time.time() * 1000.0)),
            "at_device_ms": int(round(time.monotonic() * 1000.0 + off)),
            "err_ms": int(max(1.0, rtt / 2 + clk.HOST_ERR_MS)),
            "pushed_by": "WALL_CLOCK_PUSHER_APP",
            "tz": "UTC0",
        },
        "clock_state",
    )
    for d in duts[1:]:
        try:
            d.wait_raw(r"\[mt\] clock taken", 30.0, marks[d.label])
        except TimeoutError:
            _log(f"{d.label}: no [mt] clock taken")


async def save_and_cue(
    duts, args, rep: core.SceneRun, tool: Tool, drv: bytes, pub: bytes, sub: bytes
) -> dict:
    """Driver, stores, scene, cue. Returns each DUT's log mark at the cue."""
    a, p, s = duts
    p_node = int(str(p.node_id), 16)
    rep.rock_node = p_node
    gw = await Conn.open(a.url)
    try:
        await unlock(gw, [p, s], args, tool)
        await share_clock(gw, duts)
        inner = {
            "type": "submit_driver",
            "fxb": base64.b64encode(drv).decode("ascii"),
            "poll_interval_ms": 50,
            "name": topics.DRIVER_NAME,
        }
        r = await relay_chunked(gw, inner, 0x5201, [p_node], args.window)
        rep.store_answers["driver"] = answers(r)
        for op, (fx, b) in enumerate(((core.PUB_FX, pub), (core.SUB_FX, sub)), start=0x5202):
            r = await store_effect_all(gw, fx, b, op, args.window)
            rep.store_answers[fx] = answers(r)
            _log(f"store {fx}: {json.dumps(r)[:300]}")
        r = await relay_all(gw, scene_msg(p_node), 0x5204)
        rep.store_answers["store_scene"] = answers(r)
        _log(f"store_scene: {json.dumps(r)[:300]}")
        marks = {d.label: d.mark() for d in duts}
        anchor = int(round(time.time() * 1000.0)) + int(args.lead_s * 1000)
        cue = {"type": "cue_scene", "scene_id": core.SCENE_ID, "anchor_unix_ms": anchor}
        r = await relay_all(gw, cue, 0x5205, [p_node])
        rep.store_answers["cue_scene"] = answers(r)
        _log(f"cue: {json.dumps(r)[:300]}")
        await asyncio.sleep(args.lead_s + 3.0)
        return marks
    finally:
        await gw.close()


async def late_records(a_url: str, node: int, members: list, args, tool: Tool) -> list:
    """The late member's records, through a fresh gateway session (unlocked like the
    first: member records need the admin grant)."""
    gw = await Conn.open(a_url)
    try:
        await unlock(gw, members, args, tool)
        return (await member_records(gw, node)).get("programs", [])
    finally:
        await gw.close()


def rejoin(s, args, rep: core.SceneRun, ssid: str, psk: str) -> None:
    """Reset s, re-provision it, wait for the catch-up's cue in its log."""
    if s.proc:
        try:
            s.proc.stdin.close()
            s.proc.wait(timeout=10)
        except Exception:  # noqa: BLE001
            s.proc.kill()
    s.proc = None
    pr = s.res.ssh("hitl-monitor --reset --seconds 20", capture=True, timeout=120)
    boot = ((pr.stdout or "") + (pr.stderr or "")).splitlines()
    with open(os.path.join(args.out, "reboot-s.log"), "w") as f:
        f.write("\n".join(boot))
    m0 = s.mark()
    t0 = time.monotonic()
    s.start(args.bridge_seconds)
    s.send(f"PROV {ssid} {psk}", secret=True)
    try:
        _wait_lease(s, m0, args.lease_timeout)
    except TimeoutError as e:
        _log(f"s: no lease after the reset ({e}); the mesh may still carry it")
    rep.late = core.parse(boot)
    if rep.late.cue is None:
        try:
            s.wait_raw(rf"\[scene\] cue id={core.SCENE_ID} ", core.LATE_JOIN_MAX_S, m0)
        except TimeoutError:
            pass
        rep.late = core.parse(s.since(m0))
    if rep.late.cue is not None:
        rep.late_join_s = round(time.monotonic() - t0, 1)


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    tool = Tool(_runfile(args.tool))
    blobs = {}
    for k in ("driver", "pub_fxb", "fxb"):
        with open(_runfile(getattr(args, k)), "rb") as fh:
            blobs[k] = fh.read()
    if args.units is None:
        args.units = [None, None, None]
    rep = core.SceneRun()
    record: dict = {"test": "mesh_scene", "args": dict(vars(args)), "units": {}}
    duts: list = []
    verdict, why = "FAIL", ["no verdict"]
    try:
        with ExitStack() as stack:
            start = setup_pair(args, stack, record, duts, tool)
            a, p, s = duts
            wifi = a.res.wifi()
            if not wifi:
                raise Skip("the rig serves no AP")
            with ExitStack() as ap:
                if not args.no_ap_lock:
                    ap.enter_context(a.res.ap_lock("mesh_scene"))
                marks = asyncio.run(
                    save_and_cue(
                        duts, args, rep, tool, blobs["driver"], blobs["pub_fxb"], blobs["fxb"]
                    )
                )
                rep.gateway = core.parse(a.since(marks[a.label]))
                rep.rock = core.parse(p.since(marks[p.label]))
                _log(f"gateway: {rep.gateway}")
                _log(f"rock: {rep.rock}")
                rejoin(s, args, rep, *wifi)
                _log(f"rejoined: {rep.late} after {rep.late_join_s} s")
                if rep.late.cue is not None:
                    time.sleep(3.0)  # its 1.5 s glide, then its records
                    rep.late_programs = asyncio.run(
                        late_records(a.url, int(str(s.node_id), 16), [p, s], args, tool)
                    )
                    _log(f"s programs: {rep.late_programs}")
            for d in duts:
                m = d.mark()
                d.send("MESH OFF")
                try:
                    d.mesh("ok", m, 5.0)
                except TimeoutError:
                    pass
            # s's reset is the test's own: only the others' resets count.
            rep.resets = {
                d.label: [t for t in d.since(start[d.label]) if is_reset(t)] for d in (a, p)
            }
            verdict, why = core.verdict(rep)
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    record.update({"summary": rep.summary(), "verdict": verdict, "why": why})
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(core.result_line(verdict, rep))
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_scene"))
    ap.add_argument(
        "--units", nargs=3, default=None, help="the gateway's, the rock's and the lamp's unit"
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
        help="the subscriber effect (setup's effect, and the scene's everyone-else entry)",
    )
    ap.add_argument(
        "--pub-fxb",
        default=os.environ.get("MESH_PUB_FXB_RUNFILE", "_main/pi/hitl/harness/meshScenePub.fxb"),
    )
    ap.add_argument(
        "--driver",
        default=os.environ.get("MESH_DRIVER_RUNFILE", "_main/pi/hitl/harness/meshTopicDriver.fxb"),
    )
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument("--lead-s", type=float, default=3.0)
    ap.add_argument("--window", type=int, default=1024)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=10.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_scene")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
