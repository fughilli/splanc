"""Loop mode on a mesh, on hardware (docs/design/loop-mode.md "On a mesh"): a group's loop
written once through the gateway steps on the same show-grid frame on two C6 players on one
rig. The `:esp32c6_netstack_meshdev` image (`[mt] apply k=` lines), every console through
the non-resetting bridge (the DUT serial logs are saved under --out and named on FAIL). The
two-DUT setup is mesh_clock_schedule's, on a closed mesh with this run's admin key
(//firmware/mesh:mesh_admin_tool, as mesh_effect): an effect share is an M6 scene, which a
dev mesh's envelope trust does not carry.

  clock   the harness (as the app) opens the gateway session on DUT a and unlocks it with the
          admin's grant, sets its show epoch and its wall clock; DUT b takes it over the mesh
  store   three small effects into BOTH stores with one effect share each
          (mesh_send{submit_effect{store}}, gateway feature "mesh_store")
  loop    the loop (three 20 s entries) as one-entry set_loop pages through the gateway, and
          ONE loop_control{play, anchor_unix_ms} (the next whole 10 s, >= 6 s ahead)
  run     every boundary on both DUTs, on time vs the harness's UTC, on the SAME grid frame
          (`[mt] apply k=` before each `[loop] boundary`); 70 s in, DUT b is reset (USB): it
          resumes its run from the record and is on the shared frame again once its wall
          clock is back over the mesh
  off     stop + delete the loop (mesh_send), the stored effects, MESH OFF

    bazel run -c opt //pi/hitl/harness:mesh_loop_sync -- --server http://hitl-rig-2:8087 \\
        --out /tmp/mesh_loop_sync
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import math
import os
import secrets
import sys
import time
from contextlib import ExitStack

import clock_app_core as clk
import mesh_loop_sync_core as core
from hitl_effect_store import _b64, _rlocation, compile_src
from hitl_loop import EFFECTS
from hitl_mesh_clock_schedule import Conn, Skip, _enc, setup_pair, sync
from hitl_mesh_join_admin import Tool, _unb64, admin_msg
from hitl_mesh_spike import _runfile
from mesh_effect_core import late_frames
from mesh_join_admin_core import admin_error
from mesh_smoke_core import is_reset, render

DURATIONS_S = [20, 20, 20]
ENTRY_FADES_MS = [0, 3000, 0]
LOOP_FADE_MS = 1000
REBOOT_AT_S = 70.0


def _log(msg: str) -> None:
    print(f"[mesh_loop_sync] {msg}", flush=True)


def mesh_send(inner: dict, op: int, timeout_ms: int = 4000) -> dict:
    return {
        "type": "mesh_send",
        "op_id": op,
        "targets": {},
        "inner": base64.b64encode(_enc(inner)).decode("ascii"),
        "want_reply": True,
        "timeout_ms": timeout_ms,
    }


async def relay(
    gw: Conn, rep: core.Report, name: str, inner: dict, op: int, *direct: str, fetch_ms: int = 4000
) -> None:
    """One mesh_send through the gateway; its pushed result (every member's answer) is kept."""
    reply = await gw.call(mesh_send(inner, op, fetch_ms), "mesh", *direct, timeout=20.0)
    r = await gw.result(op, fetch_ms / 1000.0 + 8.0)
    rep.fanout[name] = r or {"direct": reply}
    _log(f"{name}: {json.dumps(rep.fanout[name])[:300]}")


def stop_bridge(d) -> None:
    try:
        d.proc.stdin.close()  # type: ignore[union-attr]
        d.proc.wait(timeout=10)
    except Exception:  # noqa: BLE001
        try:
            d.proc.kill()  # type: ignore[union-attr]
        except Exception:  # noqa: BLE001
            pass
    d.proc = None


async def unlock(gw: Conn, b, args, tool: Tool) -> None:
    """The gateway connection's admin grant (the app's unlock), once b is on its roster; b
    syncs the session."""
    member = int(str(b.node_id), 16)
    end = time.monotonic() + args.form_timeout
    while True:
        st = (await gw.call({"type": "get_mesh"}, "mesh")).get("state") or {}
        if member in {int(x.get("node", 0)) for x in st.get("members", [])}:
            break
        if time.monotonic() > end:
            raise Skip(f"member {b.node_id} never on the gateway's roster")
        await asyncio.sleep(1.0)
    m = b.mark()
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
    try:
        b.wait_raw(r"\[mesh\] session synced", args.sync_timeout, m)
    except TimeoutError:
        _log("member: no [mesh] session synced line")


def mesh_info(d, name: str) -> None:
    """`MESH INFO`'s blob counters, into the log (what a share did on each side)."""
    m = d.mark()
    d.send("MESH INFO")
    try:
        d.wait_raw(r"\[mesh\] infoend", 8.0, m)
    except TimeoutError:
        return
    for t in d.since(m):
        if "[mesh] blobs " in t or "[mesh] membership " in t:
            _log(f"{name}: {t.strip()[:300]}")


async def drive(
    a, b, args, rep: core.Report, fx: dict, spans: dict, marks: dict, reboot, tool: Tool
) -> None:
    gw = await Conn.open(a.url)
    try:
        # -- clock: the gateway's session, its show epoch and wall clock ---------------------
        t0 = time.monotonic()
        mb_mark = b.mark()
        await unlock(gw, b, args, tool)
        off, rtt = await sync(gw, args.pings)
        epoch = int(round(time.monotonic() * 1000.0 + off + args.epoch_ahead_ms))
        await gw.call({"type": "set_time_base", "epoch_ms": epoch}, "welcome")
        off, rtt = await sync(gw, args.pings)
        err = max(1.0, rtt / 2 + clk.HOST_ERR_MS)
        wc = await gw.call(
            {
                "type": "set_wall_clock",
                "unix_ms": int(round(time.time() * 1000.0)),
                "at_device_ms": int(round(time.monotonic() * 1000.0 + off)),
                "err_ms": int(err),
                "pushed_by": "WALL_CLOCK_PUSHER_APP",
                "tz": "UTC0",
            },
            "clock_state",
        )
        rep.gw_err_ms = float(wc.get("errMs") or err)
        try:
            b.wait_raw(r"\[mt\] clock taken", args.clock_timeout, mb_mark)
        except TimeoutError:
            _log("member: no [mt] clock taken (its own clock, if any, is used)")
        mb = await Conn.open(b.url)
        st = await mb.call({"type": "get_clock"}, "clock_state")
        rep.member_err_ms = float(st.get("errMs") or 0.0)
        await mb.close()
        _log(
            f"clocks: gateway ±{rep.gw_err_ms:.0f} ms, member {st.get('source')} ±{rep.member_err_ms:.0f} ms"
        )
        spans["clock"] = (t0, time.monotonic())

        # -- store: each effect into every store, one share each ----------------------------
        t0 = time.monotonic()
        for i, (eid, fxb) in enumerate(fx.items()):
            inner = {
                "type": "submit_effect",
                "effect_id": eid,
                "fxb": _b64(fxb),
                "store": True,
                "name": eid,
            }
            await relay(
                gw,
                rep,
                f"store {eid}",
                inner,
                910 + i,
                "result_ready",
                "stored_effect_list",
                fetch_ms=12000,
            )
        for d, name in ((a, "gateway"), (b, "member")):
            await asyncio.to_thread(mesh_info, d, name)
        spans["store"] = (t0, time.monotonic())

        # -- loop: one-entry pages, then one play for the group ------------------------------
        t0 = time.monotonic()
        await relay(gw, rep, "delete_loop", {"type": "delete_loop", "all": True}, 920, "loop_state")
        entries = [
            {"effect_id": eid, "duration_s": d, "crossfade_ms": f}
            for eid, d, f in zip(EFFECTS, DURATIONS_S, ENTRY_FADES_MS)
        ]
        for i, e in enumerate(entries):
            page: dict = {"type": "set_loop", "loop": {"id": 1, "entries": [e]}}
            if i == 0:
                page["loop"].update({"name": "mesh", "crossfade_ms": LOOP_FADE_MS})
            else:
                page["entry_offset"] = i
            if i + 1 < len(entries):
                page["more"] = True
            await relay(gw, rep, f"set_loop page {i}", page, 921 + i, "loop_state")
        now = time.time()
        anchor_s = math.ceil((now + 6.0) / 10.0) * 10.0
        rep.anchor_ms = anchor_s * 1000.0
        rep.durations_s = list(DURATIONS_S)
        play = {
            "type": "loop_control",
            "action": "LOOP_ACTION_PLAY",
            "loop_id": 1,
            "anchor_unix_ms": int(rep.anchor_ms),
        }
        await relay(gw, rep, "play", play, 930, "loop_state")
        spans["loop"] = (t0, time.monotonic())

        # -- run: the cycles; the member reset 70 s in -----------------------------------------
        t0 = time.monotonic()
        end_s = anchor_s + args.cycles * sum(DURATIONS_S) + 3.0
        rep.expected = [
            (i, t)
            for i, t in core_schedule(rep.anchor_ms, args.cycles + 1)
            if t <= (end_s - 3.0) * 1000.0
        ]
        rebooted = False
        # Render is gated from here (the setup's store and loop writes stall the chip, by
        # design), on the member outside its reset and rejoin.
        marks["run"] = {d.label: d.mark() for d in (a, b)}
        while time.time() < end_s:
            if not rebooted and time.time() >= anchor_s + REBOOT_AT_S:
                rebooted = True
                rep.reboot_ms = time.time() * 1000.0
                marks["reboot"] = b.mark()
                await asyncio.to_thread(reboot)
            if (
                rebooted
                and "rejoin" not in marks
                and time.time() * 1000.0 >= rep.reboot_ms + core.REJOIN_MS
            ):
                marks["rejoin"] = b.mark()
            await asyncio.sleep(min(5.0, max(0.2, end_s - time.time())))
            await gw.call({"type": "get_clock"}, "clock_state")  # keep the session's socket busy
        spans["run"] = (t0, time.monotonic())

        # -- off -----------------------------------------------------------------------------
        await relay(
            gw,
            rep,
            "stop",
            {"type": "loop_control", "action": "LOOP_ACTION_STOP", "loop_id": 1},
            940,
            "loop_state",
        )
        await relay(gw, rep, "delete", {"type": "delete_loop", "all": True}, 941, "loop_state")
        rep.fanout.pop("stop", None)
        rep.fanout.pop("delete", None)
    finally:
        await gw.close()


def core_schedule(anchor_ms: float, cycles: int) -> list[tuple[int, float]]:
    from loop_core import schedule

    return schedule(anchor_ms, DURATIONS_S, cycles)


async def unstore(url: str) -> None:
    c = await Conn.open(url)
    try:
        for eid in EFFECTS:
            try:
                await c.call(
                    {"type": "delete_stored_effect", "effect_id": eid}, "stored_effect_list"
                )
            except Exception:  # noqa: BLE001 — absent already
                pass
    finally:
        await c.close()


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    fx = {eid: compile_src(args.fx_compile, src) for eid, src in EFFECTS.items()}
    tool = Tool(_runfile(args.tool))
    rep = core.Report()
    spans: dict = {}
    record: dict = {"args": dict(vars(args)), "units": {}}
    duts: list = []
    verdict, why = "FAIL", ["no verdict"]
    boot_text = ""
    marks: dict = {}
    try:
        with ExitStack() as stack:
            start = setup_pair(args, stack, record, duts, tool)
            a, b = duts
            ssid, psk = a.res.wifi()

            def reboot() -> None:
                nonlocal boot_text
                stop_bridge(b)
                p = b.res.ssh("hitl-monitor --reset --seconds 20", capture=True, timeout=120)
                boot_text = (p.stdout or "") + (p.stderr or "")
                with open(os.path.join(args.out, "reboot-b.log"), "w") as f:
                    f.write(boot_text)
                for line in boot_text.splitlines():
                    if "[loop]" in line or "rst:" in line:
                        _log(f"b boot: {line.strip()}")
                b.start(args.bridge_seconds)
                b.send(f"PROV {ssid} {psk}", secret=True)

            with ExitStack() as ap:
                if not args.no_ap_lock:
                    ap.enter_context(a.res.ap_lock("mesh_loop_sync"))
                asyncio.run(drive(a, b, args, rep, fx, spans, marks, reboot, tool))
            try:
                asyncio.run(unstore(a.url))
            except Exception as e:  # noqa: BLE001
                _log(f"gateway: stored effects not deleted ({e})")

            for d in duts:
                m = d.mark()
                d.send("MESH OFF")
                try:
                    d.mesh("ok", m, 5.0)
                except TimeoutError:
                    pass
            for d, name in ((a, "gw"), (b, "member")):
                lines = d.since(start[d.label])
                if name == "member":
                    lines = lines + boot_text.splitlines()
                rep.frames[name] = core.boundary_frames(lines)
                rep.plays[name] = core.plays("\n".join(lines))
                rep.render[name] = render(lines)
                run = marks.get("run", {}).get(d.label)
                if run is None:
                    rep.late[name] = late_frames(lines)
                elif name == "member" and "reboot" in marks:
                    rejoin = d.since(marks["rejoin"]) if "rejoin" in marks else []
                    rep.late[name] = late_frames(
                        d.since(run)[: marks["reboot"] - run]
                    ) + late_frames(rejoin)
                else:
                    rep.late[name] = late_frames(d.since(run))
            resets = {d.label: [t for t in d.since(start[d.label]) if is_reset(t)] for d in duts}
            verdict, why = core.verdict(rep)
            # The member's reset is the test's own.
            if resets.get("a"):
                verdict, why = "FAIL", why + [f"gateway resets: {resets['a']}"]
            record["resets"] = resets
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    summary = {
        "anchor_ms": rep.anchor_ms,
        "gw_err_ms": rep.gw_err_ms,
        "member_err_ms": rep.member_err_ms,
        "fanout": rep.fanout,
        "reboot_ms": rep.reboot_ms,
        "expected": rep.expected,
        "boundaries": {
            label: [(b.idx, b.unix_ms, b.late_ms, k) for b, k in fs]
            for label, fs in rep.frames.items()
        },
        "plays": rep.plays,
        "render": rep.render,
        "late": rep.late,
    }
    record.update({"summary": summary, "spans": spans, "verdict": verdict, "why": why})
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(json.dumps(summary, default=str)[:3000])
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_loop_sync"))
    ap.add_argument("--units", nargs=2, default=None, help="the gateway's and the member's unit")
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
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument(
        "--fx-compile", default=_rlocation("_main/fx_compiler/fx_compile") or "fx_compile"
    )
    ap.add_argument("--cycles", type=int, default=4)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=15.0)
    ap.add_argument("--pings", type=int, default=12)
    ap.add_argument("--epoch-ahead-ms", type=float, default=1500.0)
    ap.add_argument("--clock-timeout", type=float, default=15.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_loop_sync")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
