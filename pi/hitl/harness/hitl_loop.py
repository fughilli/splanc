"""HITL gate (docs/design/loop-mode.md): a loop's entries change on time and on a frame
boundary with their crossfade, nothing stalls render, and a soft reset lands the run back
on the entry its time says, then keeps to the same boundaries.

With a netstack C6 whose clock the harness set (as the app does):

1. setup (not gated): flash, wire-provision, a 60-LED map, three effects in the effect store,
   a time_sync + set_wall_clock (UTC);
2. loop: a 3-entry loop (20 s each; fades 1 s, 3 s, 1 s) played anchored at a whole UTC
   second a few seconds ahead. Gate: the boundaries at +20 s and +40 s start within one
   frame of their instant on the device clock (vs the harness's UTC, allowing the clock's
   error) on their due frame, and each glide runs its entry's crossfade;
3. after_reset: the console's `CLOCK RESTART` at +45 s (a soft reset: the clock carries
   over, but not the time the restart took, so it is ~0.9 s slow; deck B does not carry
   over). Network time is off, and the harness puts the clock right 0.5 s before the next
   boundary, when the lamp has planned it already (#2470). The run must have resumed from its
   record at the same anchor, that boundary must move with the clock and be on time, as the
   one after it, and the lamp must be on the entry the time says (showing its effect).

Every gated phase must show render running (`[ft]`) and no `[late]` frame. The DUT serial
log is printed on FAIL and saved with --out. A bench failure FAILS too (D-648: never a
SKIP).

    bazel run -c opt //pi/hitl/harness:loop_fire_netstack -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import sys
import time

import clock_app_core as clk
import dut_console
import hitl_ws
import loop_core as core
from hitl_clock_app import sync
from hitl_effect_store import _b64, _rlocation, compile_src, connect, hello, line_map

EFFECTS = {
    "__loop_a": "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }\n",
    "__loop_b": """uniform float speed : 0.0 .. 4.0 = 1.0;
void update() {}
vec3 shade(Led led) { return vec3(0.0, fract(led.pos.x * 3.0 + time * speed), 0.2); }
""",
    "__loop_c": "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }\n",
}
IDS = list(EFFECTS)
DURATIONS_S = [20, 20, 20]
# The entries' own fades (0 = the loop's 1000 ms).
ENTRY_FADES_MS = [0, 3000, 0]
LOOP_FADE_MS = 1000


def _log(msg: str) -> None:
    print(msg, flush=True)


def _get(m: dict, camel: str, snake: str, default=None):
    return m.get(camel, m.get(snake, default))


async def wait_until(t: float) -> None:
    while time.time() < t:
        await asyncio.sleep(min(1.0, t - time.time()))


async def showing(c) -> tuple[str, float]:
    w = await hello(c)
    xf = float(w.get("crossfade") or 0.0)
    effects = await c.call({"type": "list_effects"}, "effect_list")
    want = 1 if xf >= 0.5 else 0
    for e in effects.get("effects") or []:
        if int(e.get("deck") or 0) == want and e.get("active"):
            return str(_get(e, "effectId", "effect_id", "")), xf
    return "", xf


async def loops(c) -> dict:
    return await c.call({"type": "get_loops"}, "loop_state")


async def set_clock(c) -> float:
    """Set the device's clock from the harness's UTC; the error bound it then states, ms."""
    off, rtt = await sync(c)
    return await push_clock(c, off, rtt)


async def push_clock(c, off: float, rtt: float) -> float:
    local = time.monotonic() * 1000.0
    utc = time.time() * 1000.0
    err = max(1.0, rtt / 2 + clk.HOST_ERR_MS)
    st = await c.call(
        {
            "type": "set_wall_clock",
            "unix_ms": int(round(utc)),
            "at_device_ms": int(round(local + off)),
            "err_ms": int(err),
            "pushed_by": "WALL_CLOCK_PUSHER_APP",
            "tz": "UTC0",
        },
        "clock_state",
    )
    return float(_get(st, "errMs", "err_ms", err) or err)


async def drive(url: str, fx: dict, leds: int, phases: dict, rep: core.Report, restart) -> None:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)

    def mark(name: str, t0: float) -> None:
        phases[name] = (t0, time.time())
        _log(f"[loop] {name}: {time.time() - t0:.1f} s")

    try:
        t0 = time.time()
        await hello(c)
        await c.call(line_map(leds), "result_ready")
        await c.call({"type": "set_led_count", "led_count": leds}, "led_count_state")
        for eid, fxb in fx.items():
            await c.call(
                {"type": "submit_effect", "effect_id": eid, "fxb": _b64(fxb), "store": True},
                "result_ready",
            )
        await c.call({"type": "delete_loop", "all": True}, "loop_state")
        # Network time off: after the restart the clock is put right when the harness says.
        await c.call({"type": "set_clock_config", "ntp_enabled": False}, "clock_state")
        rep.clock_err_ms = await set_clock(c)
        _log(f"[loop] clock set err=±{rep.clock_err_ms:.0f} ms")
        entries = [
            {"effect_id": eid, "duration_s": d, "crossfade_ms": f}
            for eid, d, f in zip(IDS, DURATIONS_S, ENTRY_FADES_MS)
        ]
        st = await c.call(
            {
                "type": "set_loop",
                "loop": {"id": 1, "name": "hitl", "entries": entries, "crossfade_ms": LOOP_FADE_MS},
            },
            "loop_state",
        )
        if str(st.get("result") or "LOOP_RESULT_OK") not in ("LOOP_RESULT_OK", "0"):
            raise RuntimeError(f"set_loop: {st.get('result')}")
        await asyncio.sleep(2.0)
        mark("setup", t0)

        # -- loop --------------------------------------------------------------------
        t0 = time.time()
        anchor_s = math.ceil(time.time()) + 3
        rep.anchor_ms = anchor_s * 1000.0
        st = await c.call(
            {
                "type": "loop_control",
                "action": "LOOP_ACTION_PLAY",
                "loop_id": 1,
                "anchor_unix_ms": int(rep.anchor_ms),
            },
            "loop_state",
        )
        _log(f"[loop] play anchored at {anchor_s}: {st.get('result')}")
        sched = core.schedule(rep.anchor_ms, DURATIONS_S)
        rep.expect_before = [b for b in sched if b[1] <= rep.anchor_ms + 40000]
        await wait_until(anchor_s + 44.0)
        now = (await loops(c)).get("now") or {}
        _log(f"[loop] at +44 s: {json.dumps(now)}")
        mark("loop", t0)
    finally:
        await c.close()

    t0 = time.time()
    # The capture pauses for the console command: its output carries the boot's lines.
    rep.restart_log = await asyncio.to_thread(restart)
    for line in rep.restart_log.splitlines():
        if "[loop]" in line or "rst:" in line:
            _log(f"[loop] boot: {line.strip()}")
    await asyncio.sleep(8.0)
    mark("restart", t0)

    c = None
    for attempt in range(6):
        try:
            c = await connect(url, hitl_ws.CONNECT_SETTLE)
            break
        except Exception as e:  # noqa: BLE001
            _log(f"[loop] reconnect {attempt + 1}: {type(e).__name__}: {e}")
            await asyncio.sleep(3.0)
    if c is None:
        raise ConnectionError("no reconnect after the soft reset")
    try:
        t0 = time.time()
        await hello(c)
        off, rtt = await sync(c)
        # The next boundary there is time for, and the one after it.
        ahead = [b for b in sched if b[1] >= time.time() * 1000.0 + core.PLAN_MS + 500]
        rep.expect_after = ahead[:2]
        due_s = ahead[0][1] / 1000.0
        await wait_until(due_s - core.CORRECT_BEFORE_S)
        rep.clock_err_ms = max(rep.clock_err_ms, await push_clock(c, off, rtt))
        _log(f"[loop] clock put right {due_s - time.time():.2f} s before entry {ahead[0][0]}")
        await wait_until(due_s + 4.5)  # past the longest glide
        t_ms = time.time() * 1000.0
        now = (await loops(c)).get("now") or {}
        rep.after_reset_entry = int(_get(now, "entryIndex", "entry_index", 0) or 0) if now else -1
        rep.after_reset_expected = core.entry_at(rep.anchor_ms, DURATIONS_S, t_ms)
        rep.after_reset_effect, xf = await showing(c)
        _log(
            f"[loop] after_reset: entry {rep.after_reset_entry} (time says "
            f"{rep.after_reset_expected}), showing {rep.after_reset_effect!r} xf={xf:.2f}"
        )
        await wait_until(ahead[1][1] / 1000.0 + 4.0)
        mark("after_reset", t0)
        await c.call({"type": "loop_control", "action": "LOOP_ACTION_STOP"}, "loop_state")
        await c.call({"type": "delete_loop", "all": True}, "loop_state")
    finally:
        await c.close()


def run(args) -> int:
    fx = {eid: compile_src(args.fx_compile, src) for eid, src in EFFECTS.items()}

    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[loop] FAIL: no DUT ({e})")
        return 1
    phases: dict[str, tuple[float, float]] = {}
    rep = core.Report(
        durations_s=DURATIONS_S,
        fades_ms=[f or LOOP_FADE_MS for f in ENTRY_FADES_MS],
        effect_ids=IDS,
    )
    reached = False
    bench = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("loop", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "loop",
                    f"flash failed rc={fp.returncode}",
                    (fp.stdout or "") + (fp.stderr or ""),
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("loop", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")

        def restart() -> str:
            cmd = dut_console.window_cmd(8, "CLOCK RESTART", lead=2)
            p = r.ssh_serialized(cmd, capture=True, timeout=60)
            return (p.stdout or "") + (p.stderr or "")

        with r.forward(host, port) as lp:
            reached = True
            asyncio.run(drive(f"wss://localhost:{lp}/ws", fx, args.leds, phases, rep, restart))
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"[loop] driver: {bench}")
    finally:
        r.release()  # fetches the DUT serial log
    if not reached:
        return setup_failed("loop", f"the DUT was never reached ({bench or 'no error recorded'})")
    text = "\n".join([*r.serial_logs.values(), rep.restart_log])
    rep.per_phase = core.frames(text, phases)
    rep.boundary_lines = core.boundaries(text)
    rep.xf_lines = core.xf_done(text)
    rep.play_lines = core.plays(text)
    rep.moves = core.moves(text)
    verdict, why = core.verdict(rep)
    if bench:
        verdict, why = "FAIL", why + [f"driver: {bench}"]
    expected = rep.expect_before + rep.expect_after

    def offset(b: core.Boundary):
        near = [t for i, t in expected if i == b.idx and abs(b.unix_ms - t) < 5000]
        return (b.unix_ms - near[0]) if near else None

    summary = {
        "anchor_ms": rep.anchor_ms,
        "clock_err_ms": rep.clock_err_ms,
        "boundaries": [{**b.__dict__, "offset_ms": offset(b)} for b in rep.boundary_lines],
        "expected": expected,
        "xf_done": rep.xf_lines,
        "plays": rep.play_lines,
        "moves": rep.moves,
        "after_reset": [rep.after_reset_entry, rep.after_reset_expected, rep.after_reset_effect],
        "phases": {n: {"late": rep.late_in(n), "ft": p["ft"]} for n, p in rep.per_phase.items()},
    }
    _log(f"[loop] {json.dumps(summary)}")
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump({"spans": phases, **summary, "verdict": verdict, "why": why}, f, indent=1)
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    _log(f"[loop] RESULT {verdict} {why}")
    if verdict == "FAIL":
        _log(r.serial_tail())
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "loop-fire"))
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
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
