"""HITL gate (PR-40, desk D-459): the app's flash writers never stall the render task.

With flash auto-suspend on (an ESP32-C6FH4's XMC flash), a littlefs erase or program no
longer disables the cache: code keeps running from flash while the flash controller
suspends the erase for each cache miss. This drives the real writers over wss while an
effect renders, and counts the firmware's late frames (`[late]`: a render-start interval
over 1.5 frame periods) in each phase from the DUT serial log:

1. setup (not gated): erase-fs flash, wire-provision, a 60-LED map, an effect running;
2. effect_store: store four effects (submit_effect{store}, ~0.1-4 KiB records), delete one;
3. map: submit_map twice (a 150-LED map, then the 60-LED one: /lfs/map.pb; --map-repeat N
   pairs for a bench);
4. keypoints: save three (one littlefs file each);
5. settings: committed uniforms (/lfs/fx.pb), color correction (the LUT record), a device
   rename (NVS);
6. app_reads: the app's device-sheet and effect-editor reads, 5 times (no writes: gated on
   late frames only).

The control link too (ctrldrop loopstall, UN-7/UN-9): every `[net]` status window inside
phases 2-6 must hold loopTask's worst gap (`loop_gap_max=`) under LOOP_GAP_BUDGET_US; the
reason names the `[loop] slow` step that held it.

Verdict (flash_render_core): PASS = auto-suspend on and no late frame in any writer phase,
with a flash write seen in each; FAIL otherwise, including a failed flash or provisioning
(the DUT serial log is printed); a rig without an AP FAILS too, and so does a flash with
auto-suspend off (D-648: never a SKIP; `--allow-no-suspend` runs the phases anyway: the A/B
baseline on an image without auto-suspend).

    bazel run //pi/hitl/harness:flash_render_netstack -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time

import flash_render_core as core
import hitl_ws
from hitl_effect_store import _b64, _rlocation, compile_src, connect, hello, line_map, store

RUN = """uniform float speed : 0.0 .. 4.0 = 1.0;
void update() {}
vec3 shade(Led led) {
  float p = fract(led.pos.x * 3.0 + time * speed);
  return vec3(p, 0.3, 1.0 - p);
}
"""


# The device sheet's refresh and the effect editor's opening reads (app traffic, mesh e2e r12).
APP_READS = [
    {"type": "get_wifi_policy"},
    {"type": "get_mesh"},
    {"type": "list_stored_effects"},
    {"type": "get_kiosk_status"},
    {"type": "get_sensors"},
    {"type": "get_stored_map"},
    {"type": "get_effect_uniforms"},
    {"type": "list_keypoints", "deck": 0},
]


def stored_src(i: int, terms: int) -> str:
    body = " + ".join(
        f"sin(led.pos.x * {k + 1}.0 + time * {0.1 * (k + i + 1):.1f})" for k in range(terms)
    )
    return (
        f"uniform float g{i} : 0.0 .. 1.0 = 0.5;\nvoid update() {{}}\n"
        f"vec3 shade(Led led) {{\n  float v = {body};\n  return vec3(v * g{i}, 0.2, 0.1);\n}}\n"
    )


def _log(msg: str) -> None:
    print(msg, flush=True)


async def rpc(c, flat: dict, timeout: float = hitl_ws.RPC_TIMEOUT) -> dict:
    """Send `flat`; the first reply (any type)."""
    await c.sock.send(c.pw.encode_client(flat))
    return c.pw.decode_server(await asyncio.wait_for(c.sock.recv(), timeout))


async def drive(
    url: str, fx: dict[str, bytes], leds: int, phases: dict, map_repeat: int = 1
) -> None:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)

    def mark(name: str, t0: float) -> None:
        phases[name] = (t0, time.time())
        _log(f"[flr] {name}: {time.time() - t0:.1f} s")

    try:
        t0 = time.time()
        w = await hello(c)
        flash = [f for f in (w.get("features") or []) if f.startswith("flash_")]
        _log(f"[flr] welcome flash feature: {flash}")
        await c.call(line_map(leds), "result_ready")
        await c.call({"type": "set_led_count", "led_count": leds}, "led_count_state")
        await c.call(
            {
                "type": "submit_effect",
                "effect_id": "__flr",
                "fxb": _b64(fx["run"]),
                "activate": True,
            },
            "result_ready",
        )
        await asyncio.sleep(6.0)  # the effect settles; the first saves land
        mark("setup", t0)

        t0 = time.time()
        for i in range(4):
            await store(c, f"__flrS{i}", f"Flash {i}", fx[f"s{i}"])
            await asyncio.sleep(0.8)
        await c.call({"type": "delete_stored_effect", "effect_id": "__flrS1"}, "stored_effect_list")
        await asyncio.sleep(2.0)
        mark("effect_store", t0)

        t0 = time.time()
        for _ in range(map_repeat):
            await c.call(line_map(150), "result_ready")
            await asyncio.sleep(2.5)
            await c.call(line_map(leds), "result_ready")
            await asyncio.sleep(2.5)
        mark("map", t0)

        t0 = time.time()
        for i in range(3):
            await rpc(c, {"type": "save_keypoint", "deck": 0, "name": f"flr{i}"})
            await asyncio.sleep(0.8)
        await asyncio.sleep(1.5)
        mark("keypoints", t0)

        t0 = time.time()
        for v in (0.5, 1.5, 2.5):
            await c.call(
                {"type": "set_uniforms", "values": [{"slot": 0, "value": [v]}], "commit": True},
                "playback_state",
            )
            await asyncio.sleep(1.5)  # the coalesced uniform save
        for g in (2.2, 2.6):
            await rpc(
                c,
                {
                    "type": "set_color_correction",
                    "gamma_r": g,
                    "gamma_g": g,
                    "gamma_b": g,
                    "commit": True,
                },
            )
            await asyncio.sleep(1.0)
        await rpc(
            c, {"type": "set_device_name", "name": f"Flash Render {int(time.time()) % 1000}"}, 20
        )
        await asyncio.sleep(3.0)
        mark("settings", t0)

        # What the app reads when it opens a device sheet and the effect editor (the mesh e2e
        # saw a frame dropped on each: list_stored_effects read 8 records under the lock).
        t0 = time.time()
        for _ in range(5):
            for req in APP_READS:
                await rpc(c, req)
            await asyncio.sleep(0.4)
        await asyncio.sleep(1.5)
        mark("app_reads", t0)
    finally:
        await c.close()


def run(args) -> int:
    fx = {"run": compile_src(args.fx_compile, RUN)}
    for i, terms in enumerate((2, 20, 60, 100)):
        fx[f"s{i}"] = compile_src(args.fx_compile, stored_src(i, terms))
    _log(f"[flr] stored effect sizes {[len(fx[f's{i}']) for i in range(4)]} B")

    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[flr] FAIL: no DUT ({e})")
        return 1
    phases: dict[str, tuple[float, float]] = {}
    reached = False
    bench = ""
    boot = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("flr", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "flr", f"flash failed rc={fp.returncode}", (fp.stdout or "") + (fp.stderr or "")
                )
            boot = (fp.stdout or "") + (fp.stderr or "")
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("flr", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            reached = True
            asyncio.run(drive(f"wss://localhost:{lp}/ws", fx, args.leds, phases, args.map_repeat))
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"[flr] driver: {bench}")
    finally:
        r.release()  # fetches the DUT serial log
    if not reached:
        # Flash, provisioning or the tunnel failed before the DUT was reached: a FAIL.
        return setup_failed("flr", f"the DUT was never reached ({bench or 'no error recorded'})")
    text = "\n".join(r.serial_logs.values())
    rep = core.report(text, phases, boot=boot)
    # A flash with auto-suspend off FAILS (core.verdict, D-648: never a SKIP). The render
    # guarantee (PR-40) rests on it, so "off" is either a firmware regression (detection /
    # enable broke) or a pool DUT whose flash can't suspend, which must be swapped or the
    # test routed off it; the jedec id in the reason says which.
    verdict, why = core.verdict(rep, require_suspend=not args.allow_no_suspend)
    summary = {
        name: {
            "late": rep.late_in(name),
            "worst_us": max((x["max_us"] for x in p["late"]), default=0),
            "writes": [(w["path"], w["bytes"], w["us"]) for w in p["writes"]],
        }
        for name, p in rep.per_phase.items()
    }
    _log(f"[flr] suspend={rep.suspend} jedec={rep.jedec} {json.dumps(summary)}")
    for w in rep.gap_windows:
        _log(f"[flr] loop gap {w['gap_us'] / 1000:.0f} ms {'/'.join(w['phases'])} {w['slow']}")
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(
                {
                    "suspend": rep.suspend,
                    "jedec": rep.jedec,
                    "spans": phases,
                    "phases": summary,
                    "loop_gaps": rep.gap_windows,
                    "loop_gap_budget_us": core.LOOP_GAP_BUDGET_US,
                    "verdict": verdict,
                    "why": why,
                },
                f,
                indent=1,
            )
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    _log(f"[flr] RESULT {verdict} {why}")
    if verdict == "FAIL":
        _log(r.serial_tail())
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "flash-render"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument(
        "--bundle",
        default=_rlocation(
            os.environ.get(
                "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
            )
        ),
    )
    ap.add_argument("--no-bundle", dest="bundle", action="store_const", const=None)
    ap.add_argument(
        "--fx-compile", default=_rlocation("_main/fx_compiler/fx_compile") or "fx_compile"
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument(
        "--map-repeat",
        type=int,
        default=1,
        help="map phase: this many 150-then-60-LED pairs (2 map writes each; #2071 bench)",
    )
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    ap.add_argument(
        "--allow-no-suspend",
        action="store_true",
        help="run and report without auto-suspend (the A/B baseline); never PASSes on late frames",
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
