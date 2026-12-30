"""HITL gate: the flash-cache lock never keeps a disturbed relock (docs/design/flash-auto-suspend.md).

The render task locks the C6 flash cache on one frame's working set (cache_lock.h Prober).
A relock frame that something else shares the CPU with locks the wrong lines; such a lock
still beats the unlocked frame, and it dropped frames in littlefs writes (flash_render,
trains 1225-363..365). flash_render only meets that case by luck, so this forces it: each
iteration loads an effect on deck B (runtime only, no flash write) to start a new render
generation, so the Prober relocks. In half the iterations the wss connection is also flooded
with small requests for a while, so the netstack has RX work during the relock frame.

Every kept lock is read from the DUT serial log (`[cachelock] ... keep|keep-last u= l=`).
Undisturbed, the same program's lock always probes at the same cost (within 1%); a
disturbed one is several % slower. The reference is the 10th percentile of the kept `l`
values from the deck-B iterations; a kept lock more than 1/25 above it is a bad lock.

Verdict: PASS = the deck-B frame under U_DECK_B_MAX unlocked, at least MIN_VERDICTS kept
locks, none bad, and the reference under
L_CEILING (an absolute backstop: a frame-path change that grows the locked footprint moves
every lock alike, which the relative check cannot see). FAIL otherwise, including a
failed flash or provisioning (never a SKIP).

    bazel run //pi/hitl/harness:relock_force_netstack -- --server http://hitl-rig-4:8087
"""

from __future__ import annotations

import argparse
import asyncio
import os
import re
import sys
import time

import hitl_ws
from hitl_effect_store import _b64, _rlocation, compile_src, connect, hello, line_map

RUN = """uniform float speed : 0.0 .. 4.0 = 1.0;
void update() {}
vec3 shade(Led led) {
  float p = fract(led.pos.x * 3.0 + time * speed);
  return vec3(p, 0.3, 1.0 - p);
}
"""

# Kept locks needed for a verdict (a generation cut short by the next load has none).
MIN_VERDICTS = 80
# A kept lock more than 1/BAD_FRACTION above the reference is a bad (disturbed) lock.
BAD_FRACTION = 25
# A probe at u >= U_WRITE ran during a flash write (the effect store), not a plain deck-B frame:
# it is skipped.
U_WRITE = 250000
# The deck-B (two-deck) frame's unlocked cost: ~196 k cycles on main (train 1225-409). When most
# probes are over this, the frame itself got slower; train 410 read that as "only 13 kept locks"
# (u ~257 k, so the U_WRITE cut skipped them), which hid a +31 % two-deck frame behind a count.
U_DECK_B_MAX = 225000
# The absolute backstop: the deck-B effect's locked frame (its reference l) costs at most this
# many cycles. It probed at 143-145k on good images and at 168k on an image whose frame
# code had grown and shifted (train 1225-396, #924: the confirmed lock was the same
# every time, so the relative check above passed). A change that moves it past this ceiling
# grew the frame's cache footprint: see docs/design/flash-auto-suspend.md.
L_CEILING = 152000

LINE = re.compile(
    r"\[cachelock\] gen=(\d+) (keep-last|keep|retry|reject|cut) u=(\d+) l=(\d+)"
    r"(?: best=\d+)?(?: r=(\d+))?"
)


def deck_b_src(i: int) -> str:
    return (
        "void update() {}\nvec3 shade(Led led) {\n"
        f"  return vec3(fract(led.pos.x * {i + 2}.0 + time), 0.1, 0.2);\n}}\n"
    )


def _log(msg: str) -> None:
    print(msg, flush=True)


async def _drain(c, idle: float) -> int:
    n = 0
    while True:
        try:
            await asyncio.wait_for(c.sock.recv(), idle)
            n += 1
        except asyncio.TimeoutError:
            return n


async def drive(url: str, fx: dict, n: int) -> None:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    try:
        await hello(c)
        await c.call(line_map(60), "result_ready")
        await c.call({"type": "set_led_count", "led_count": 60}, "led_count_state")
        await c.call(
            {
                "type": "submit_effect",
                "effect_id": "__rlf",
                "fxb": _b64(fx["run"]),
                "activate": True,
            },
            "result_ready",
        )
        await asyncio.sleep(6.0)
        flood = c.pw.encode_client({"type": "get_wifi_policy"})
        for i in range(n):
            await c.sock.send(
                c.pw.encode_client(
                    {
                        "type": "submit_effect",
                        "effect_id": f"__rlfB{i % 2}",
                        "fxb": _b64(fx[f"b{i % 2}"]),
                        "activate": True,
                        "deck": 1,
                    }
                )
            )
            if i % 2:  # flooded: a request every 4 ms for 600 ms
                t_end = time.time() + 0.6
                while time.time() < t_end:
                    await c.sock.send(flood)
                    await asyncio.sleep(0.004)
            await _drain(c, 1.0)
            # Room for the usual 5 to 9 relocks (0.2 to 0.3 s each) before the next load. A load
            # that needs more ends without a kept lock and doesn't count (MIN_VERDICTS).
            await asyncio.sleep(1.5)
            if i % 20 == 0:
                _log(f"[rlf] iteration {i}/{n}")
    finally:
        await c.close()


def verdicts(text: str) -> list[dict]:
    return [
        {"gen": int(m[1]), "v": m[2], "u": int(m[3]), "l": int(m[4]), "r": int(m[5] or 0)}
        for m in LINE.finditer(text)
    ]


def judge(rows: list[dict]) -> tuple[str, str, dict]:
    """The verdict over the deck-B generations (the first two verdicts are the setup
    effect's, a different program). A deck-B frame over U_DECK_B_MAX fails as such; probes during
    a flash write (u >= U_WRITE) are skipped."""
    deck_b = rows[2:]
    us = sorted(x["u"] for x in deck_b)
    if us and us[len(us) // 2] > U_DECK_B_MAX:
        return (
            "FAIL",
            f"the deck-B (two-deck) frame costs u={us[len(us) // 2]} cycles unlocked (median of "
            f"{len(us)} probes), over its {U_DECK_B_MAX} limit: the frame got slower (compare "
            "this image's two-deck path, fx_shade_decks, with main's)",
            {"u_median": us[len(us) // 2], "probes": len(us)},
        )
    rows = [x for x in deck_b if x["u"] < U_WRITE]
    kept = [x for x in rows if x["v"].startswith("keep")]
    if len(kept) < MIN_VERDICTS:
        return "FAIL", f"only {len(kept)} kept locks (< {MIN_VERDICTS})", {}
    ls = sorted(x["l"] for x in kept)
    ref = ls[len(ls) // 10]
    bad = [x for x in kept if x["l"] > ref + ref // BAD_FRACTION]
    rs = sorted(x["r"] for x in rows if x["r"])
    stats = {
        "kept": len(kept),
        "bad": len(bad),
        "ref_l": ref,
        "max_l": ls[-1],
        "relocks": len(rows),
        "keep_last": sum(1 for x in kept if x["v"] == "keep-last"),
        "r_median": rs[len(rs) // 2] if rs else 0,
        "r_max": rs[-1] if rs else 0,
    }
    if ref > L_CEILING:
        return (
            "FAIL",
            f"the locked frame costs l={ref} cycles, over the {L_CEILING} ceiling: the frame's cache "
            "footprint grew (compare this image's frame-path symbols with main's)",
            stats,
        )
    if bad:
        worst = max(bad, key=lambda x: x["l"])
        return (
            "FAIL",
            f"{len(bad)} of {len(kept)} kept locks bad (l > {ref + ref // BAD_FRACTION}; "
            f"worst gen={worst['gen']} l={worst['l']} r={worst['r']})",
            stats,
        )
    return "PASS", "", stats


def run(args) -> int:
    fx = {"run": compile_src(args.fx_compile, RUN)}
    for i in range(2):
        fx[f"b{i}"] = compile_src(args.fx_compile, deck_b_src(i))

    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[rlf] FAIL: no DUT ({e})")
        return 1
    reached = False
    bench = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("rlf", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "rlf", f"flash failed rc={fp.returncode}", (fp.stdout or "") + (fp.stderr or "")
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("rlf", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            reached = True
            asyncio.run(drive(f"wss://localhost:{lp}/ws", fx, args.iterations))
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"[rlf] driver: {bench}")
    finally:
        r.release()  # fetches the DUT serial log
    if not reached:
        return setup_failed("rlf", f"the DUT was never reached ({bench or 'no error recorded'})")
    text = "\n".join(r.serial_logs.values())
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    verdict, why, stats = judge(verdicts(text))
    if bench and verdict == "PASS":
        verdict, why = "FAIL", f"driver: {bench}"
    _log(f"[rlf] {stats}")
    _log(f"[rlf] RESULT {verdict} {why}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "relock-force"))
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
    ap.add_argument("--iterations", type=int, default=100)
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
