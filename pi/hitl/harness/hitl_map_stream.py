#!/usr/bin/env python3
"""map_stream: a large map upload keeps the network served, and the map survives resets.

Uploads 580- and 1024-LED maps the way the app does (frames over 4096 B go as upload_chunk
windows), three of each, each followed by a return to a 60-LED map, while an effect runs on
60 output LEDs. A control message (set_uniforms -> playback_state) goes every 100 ms from
the first window to 1 s after result_ready, each timed to its reply. Then:

* restart: one more 1024-LED map, a reset, and get_stored_map must return it exactly;
* reset during an upload, twice (fired after the first window, and with the last window):
  after the reboot the stored map is exactly the old map or exactly the new one.

The verdict (map_stream_core.verdict): every [net] status window overlapping an upload keeps
loop_gap_max <= 200 ms, every probe is answered within 400 ms, and both map checks hold.
Late frames during the uploads are reported (lights; A/B against main in the PR).

  bazel run //pi/hitl/harness:map_stream_netstack -- --server http://hitl-rig-1:8087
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
from urllib.parse import urlparse

import hitl_ws
import map_stream_core as core
from hitl_effect_store import _b64, _rlocation, compile_src, connect, hello
from hitl_flash_render import RUN

SIZES = (580, 1024)
ROUNDS = 3
OUT_LEDS = 60
PROBE_EVERY = 0.1
TAIL_S = 1.0
STALL_S = 30.0
PROBE = {"type": "set_uniforms", "values": [{"slot": 0, "value": [0.5]}]}


def _log(msg: str) -> None:
    print(f"[ms] {msg}", flush=True)


class Dropped(Exception):
    """The socket closed mid-upload (expected when the board is reset under it)."""


async def upload(c, flat: dict, upload_id: int, on_window=None) -> core.Upload:
    """Send `flat` as the app does and time a control probe every 100 ms meanwhile.
    `on_window(seq, last)` runs before each window is sent (the reset cases fire there)."""
    frame = c.pw.encode_client(flat)
    wins = core.windows(frame)
    u = core.Upload(leds=flat["map"]["led_count"], t0=time.time(), t1=0.0, windows=len(wins))
    pending: list[float] = []
    nxt = time.time()
    done_at = None

    async def pump(until_type: str | None) -> None:
        """Receive until `until_type` arrives (None: until the tail ends), probing meanwhile."""
        nonlocal nxt, done_at
        last_rx = time.time()
        while True:
            now = time.time()
            if until_type is None and done_at is not None and now - done_at >= TAIL_S:
                return
            if now >= nxt:
                try:
                    await c.sock.send(c.pw.encode_client(PROBE))
                except Exception as e:  # noqa: BLE001
                    raise Dropped(str(e)) from e
                pending.append(now)
                nxt = now + PROBE_EVERY
            try:
                raw = await asyncio.wait_for(c.sock.recv(), max(0.01, nxt - time.time()))
            except asyncio.TimeoutError:
                if time.time() - last_rx > STALL_S:
                    raise RuntimeError(f"nothing from the board for {STALL_S:.0f} s mid-upload")
                continue
            except Exception as e:  # noqa: BLE001
                raise Dropped(str(e)) from e
            last_rx = time.time()
            m = c.pw.decode_server(raw)
            t = m.get("type")
            if t == "playback_state" and pending:
                u.rtt_ms.append((time.time() - pending.pop(0)) * 1000)
            elif t == "error":
                raise RuntimeError(f"upload error: {m}")
            elif until_type is not None and t == until_type:
                return

    t_last = 0.0
    for seq, w in enumerate(wins):
        last = seq == len(wins) - 1
        if on_window is not None:
            await on_window(seq, last)
        chunk = {
            "type": "upload_chunk",
            "upload_id": upload_id,
            "seq": seq,
            "last": last,
            "kind": "MAP",
            "payload": base64.b64encode(w).decode("ascii"),
        }
        try:
            await c.sock.send(c.pw.encode_client(chunk))
        except Exception as e:  # noqa: BLE001
            raise Dropped(str(e)) from e
        if last:
            t_last = time.time()
        await pump("result_ready" if last else "chunk_ack")
    done_at = time.time()
    u.last_to_result_ms = (done_at - t_last) * 1000
    await pump(None)
    # Replies to probes still in flight; whatever is left after 3 s went unanswered.
    t_end = time.time() + 3.0
    while pending and time.time() < t_end:
        try:
            raw = await asyncio.wait_for(c.sock.recv(), max(0.01, t_end - time.time()))
        except asyncio.TimeoutError:
            break
        if c.pw.decode_server(raw).get("type") == "playback_state":
            u.rtt_ms.append((time.time() - pending.pop(0)) * 1000)
    u.unanswered = len(pending)
    u.t1 = time.time()
    return u


async def stored_map(c):
    """get_stored_map, window by window, parsed: the stored OutputMap (or None)."""
    from ledmapper_pb2 import MappingBundle

    got = b""
    while True:
        r = await c.call(
            {"type": "get_stored_map", "offset": len(got), "max_len": 1024},
            "stored_map_chunk",
            timeout=30,
        )
        if r.get("type") == "error":
            raise RuntimeError(f"get_stored_map: {r}")
        data = base64.b64decode(r.get("data", "") or "")
        if not data:
            break
        got += data
        if len(got) >= int(r.get("totalLen", 0)):
            break
    if not got:
        return None
    b = MappingBundle()
    b.ParseFromString(got)
    return b.map


async def setup(url: str, fxb: bytes) -> None:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    try:
        await hello(c)
        await c.call(core.test_map(OUT_LEDS, "__ms60"), "result_ready")
        await c.call({"type": "set_led_count", "led_count": OUT_LEDS}, "led_count_state")
        await c.call(
            {"type": "submit_effect", "effect_id": "__ms", "fxb": _b64(fxb), "activate": True},
            "result_ready",
        )
        await asyncio.sleep(6.0)  # the effect settles; its saves land
    finally:
        await c.close()


async def uploads(url: str, keep: dict) -> tuple[list[core.Upload], int | None]:
    """The gated uploads; ends by uploading `keep` (the map the restart check expects)."""
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    out = []
    try:
        await hello(c)
        uid = 100
        for rnd in range(ROUNDS):
            for n in SIZES:
                uid += 1
                u = await upload(c, core.test_map(n, f"__ms{n}r{rnd}", phase=rnd), uid)
                out.append(u)
                v = u.rtt_ms
                _log(
                    f"{n} LEDs: {u.windows} windows, last window to result "
                    f"{u.last_to_result_ms:.0f} ms, probes n={len(v)} p50="
                    f"{core.quantile(v, 0.5):.0f} max={max(v, default=0):.0f} ms "
                    f"unanswered={u.unanswered}"
                )
                await c.call(core.test_map(OUT_LEDS, "__ms60"), "result_ready")
                await asyncio.sleep(2.0)
        uid += 1
        await upload(c, keep, uid)
        await asyncio.sleep(3.0)  # the rename lands; the status line after it
        # How many LEDs the board keeps positions for (its boot-time store): the later
        # checks compare that many.
        m = await stored_map(c)
        kept = len(m.leds) if m is not None else None
        _log(f"stored map before the restart: {m.led_count if m else None} LEDs, {kept} kept")
    finally:
        await c.close()
    return out, kept


async def check(url: str, old: dict | None, new: dict, kept: int | None) -> str:
    """Which map the board holds: "old" | "new" | "other: why"."""
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    try:
        await hello(c)
        m = await stored_map(c)
    finally:
        await c.close()
    if m is None:
        return "other: no stored map"
    ok, why_new = core.map_matches(m, new, kept)
    if ok:
        return "new"
    if old is not None:
        ok, why_old = core.map_matches(m, old, kept)
        if ok:
            return "old"
        return f"other: not new ({why_new}), not old ({why_old})"
    return f"other: {why_new}"


async def cut_upload(url: str, flat: dict, uid: int, at_last: bool, fire) -> str:
    """Upload `flat`, firing the reset (`fire()`, returns a future) after window 0 or with
    the last window; returns how the upload ended."""
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    fut = None

    async def on_window(seq: int, last: bool) -> None:
        nonlocal fut
        if fut is None and ((not at_last and seq == 1) or (at_last and last)):
            fut = fire()

    try:
        await hello(c)
        await upload(c, flat, uid, on_window)
        ended = "upload completed before the reset"
    except (Dropped, RuntimeError) as e:
        ended = f"socket dropped ({type(e).__name__})"
    finally:
        await c.close()
    if fut is None:
        fut = fire()
    await asyncio.wrap_future(fut)
    return ended


def run(args) -> int:
    fxb = compile_src(args.fx_compile, RUN)
    from concurrent.futures import ThreadPoolExecutor

    from hitl_client import Reservation, ReserveError
    from provision import (
        _LEASE_RE,
        HarnessError,
        dut_target,
        ensure_booted,
        no_ap,
        setup_failed,
        wire_provision_dut,
    )

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"FAIL: no DUT ({e})")
        return 1
    pool = ThreadPoolExecutor(max_workers=1)
    result: dict = {"uploads": [], "cuts": [], "restart": [False, "not reached"]}
    ups: list[core.Upload] = []
    cuts: list[core.Cut] = []
    reached = False
    bench = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("ms", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "ms", f"flash failed rc={fp.returncode}", (fp.stdout or "") + (fp.stderr or "")
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("ms", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        reset_logs: list[str] = []

        def reset() -> None:
            p = r.ssh_serialized("hitl-monitor --reset --seconds 25", capture=True, timeout=90)
            reset_logs.append(ensure_booted(r, (p.stdout or "") + (p.stderr or ""), 10))

        def rejoined() -> str:
            m = _LEASE_RE.search(reset_logs[-1] if reset_logs else "")
            if m:
                return m.group(1)
            return urlparse(wire_provision_dut(r, ssid, pw, 60)).hostname or ""

        with ExitStack() as stack:
            lp = stack.enter_context(r.forward(host, port))
            url = f"wss://localhost:{lp}/ws"
            reached = True
            asyncio.run(setup(url, fxb))
            keep = core.test_map(1024, "__msKeep", phase=5.0)
            ups, kept = asyncio.run(uploads(url, keep))

            # Restart: the last map uploaded is the one stored.
            reset()
            ip = rejoined()
            with r.forward(ip, port) as lp2:
                held = asyncio.run(check(f"wss://localhost:{lp2}/ws", None, keep, kept))
            if not kept or kept < 100:
                # A store that keeps (almost) nothing would make every map compare equal.
                held = f"other: the board kept {kept} LEDs of the map before the restart"
            result["restart"] = [held == "new", held]
            _log(f"restart: {held}")

            # Resets during an upload.
            old = keep
            for label, at_last, ph in (
                ("after window 1", False, 7.0),
                ("with the last window", True, 9.0),
            ):
                new = core.test_map(1024, f"__msCut{int(ph)}", phase=ph)
                ip = rejoined() if reset_logs else ip
                with r.forward(ip, port) as lp3:
                    ended = asyncio.run(
                        cut_upload(
                            f"wss://localhost:{lp3}/ws",
                            new,
                            900 + int(ph),
                            at_last,
                            lambda: pool.submit(reset),
                        )
                    )
                ip = rejoined()
                try:
                    with r.forward(ip, port) as lp4:
                        held = asyncio.run(check(f"wss://localhost:{lp4}/ws", old, new, kept))
                except Exception as e:  # noqa: BLE001
                    held = f"unreachable: {type(e).__name__}: {e}"
                cuts.append(core.Cut(label, held))
                _log(f"reset {label}: {ended}; board holds {held}")
                if held == "new":
                    old = new
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"driver: {bench}")
    finally:
        pool.shutdown(wait=True)
        r.release()  # fetches the DUT serial log
    if not reached:
        return setup_failed("ms", f"the DUT was never reached ({bench or 'no error recorded'})")
    text = "\n".join(r.serial_logs.values())
    gaps = core.gaps_in(text, ups)
    late = core.late_in(text, ups)
    if bench and len(cuts) < 2:
        cuts.append(core.Cut("run", f"other: harness stopped early ({bench})"))
    verdict, why = core.verdict(ups, gaps, tuple(result["restart"]), cuts)
    for n in core_sizes(ups):
        g = [x["gap_us"] for x in gaps if x["leds"] == n]
        v = [x for u in ups if u.leds == n for x in u.rtt_ms]
        lf = [x for x in late if x["leds"] == n]
        _log(
            f"{n} LEDs: worst loop gap {max(g, default=0) / 1000:.0f} ms, control p50 "
            f"{core.quantile(v, 0.5):.0f} p90 {core.quantile(v, 0.9):.0f} max {max(v, default=0):.0f} ms, "
            f"late frames {sum(x['n'] for x in lf)} worst {max((x['max_us'] for x in lf), default=0)} us"
        )
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(
                {
                    "uploads": [u.__dict__ for u in ups],
                    "loop_gaps": gaps,
                    "late": late,
                    "restart": result["restart"],
                    "cuts": [c.__dict__ for c in cuts],
                    "verdict": verdict,
                    "why": why,
                },
                f,
                indent=1,
            )
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        _log(r.serial_tail())
    return 0 if verdict == "PASS" else 1


def core_sizes(ups: list[core.Upload]) -> list[int]:
    return sorted({u.leds for u in ups})


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "map-stream"))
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
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
