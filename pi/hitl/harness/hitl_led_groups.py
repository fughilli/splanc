"""HITL gate: LED groups linked on a real netstack C6 (docs/design/led-groups.md §10.7).

1. setup: reserve a netstack C6, flash (erase-fs), wire-provision, tunnel its wss; the
   welcome lists `led_groups` and `fx_link`, fxb_format >= 6; a 60-LED map;
2. link: submit_groups (tips.tip1 = 10..19, tips.tip2 = 40..44, core = the rest), read the
   device's groups_hash back (get_stored_map), compile led_groups.fx and its group module
   for that hash (fx_compile --groups), submit_module, then submit_effect. Paused, the
   output has 10..19 and 40..44 red, everything else blue, green rising across 10..19;
   list_effects says link OK with the module's hash; SECTION_LINK is a bound region;
3. reboot (hitl-monitor --reset): the boot load links from /lfs/gm, same output;
4. stale: new groups (tip1 = 12..14) leave the deck STALE and the old output rendering;
   the module for the new groups relinks it live (no reload): the new output;
5. refuse: a module built for another groups hash answers stale_module;
6. missing: an effect asking in_group("nope") deploys (no module to send) and renders
   all blue (NO_MODULE);
7. bake: a 2048-LED map, groups `a`/`b` (4 children of 4 strided runs each) and an effect
   with six per-LED imports; the module upload relinks the running effect. The bake time
   comes off the `[gm] bake` serial line (read from the reservation's serial capture at
   release) and must be under one 30 fps frame (33 ms); the min free heap before/after
   the link is recorded (get_perf_report);
8. la: where the rig has a logic analyzer, the wire matches step 2's pattern (tips one
   dominant channel, the rest another); a rig without one records `la=none`.

Verdict (led_groups_core, kiosk_core rules): PASS, or FAIL on any failed check, a phase
cut short, no DUT, a rig without an AP, or a failed flash / provisioning (never a SKIP,
D-648). The DUT serial log is captured with the reservation; its tail prints on FAIL.

    bazel run //pi/hitl/harness:led_groups_netstack -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import ssl
import subprocess
import sys
import tempfile
import time
from typing import Callable

import hitl_ws
import led_groups_core as core

HOLD_MS = 60_000
CHUNK = 768


def _log(msg: str) -> None:
    print(msg, flush=True)


def _rlocation(rloc: str) -> str | None:
    try:
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(rloc)
    except Exception:
        return None
    return path if path and os.path.exists(path) else None


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def compile_group(
    fx_compile: str, src: str, groups: dict, leds: int, groups_hash: int
) -> tuple[bytes, bytes, dict]:
    """(core .fxb, group module .fxm, generator report) for `groups` on `leds` LEDs."""
    with tempfile.TemporaryDirectory() as d:
        sp, op, gp, mp = (os.path.join(d, n) for n in ("e.fx", "e.fxb", "g.json", "m.fxm"))
        with open(sp, "w") as f:
            f.write(src)
        with open(gp, "w") as f:
            json.dump(groups, f)
        p = subprocess.run(
            [
                fx_compile,
                sp,
                op,
                "--groups",
                gp,
                "--leds",
                str(leds),
                "--groups-hash",
                str(groups_hash),
                "--module-out",
                mp,
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        report: dict = {}
        for line in (p.stderr or "").splitlines():
            if line.startswith("wrote ") and ".fxm: {" in line:
                try:
                    report = json.loads(line.split(": ", 1)[1])
                except ValueError:
                    pass
        with open(op, "rb") as f:
            fxb = f.read()
        with open(mp, "rb") as f:
            fxm = f.read()
        return fxb, fxm, report


class Conn:
    def __init__(self, sock):
        from server import proto_wire

        self.pw = proto_wire
        self.sock = sock
        self.upload_id = int(time.time()) & 0xFFFF

    async def call(self, flat: dict, expect: str, timeout: float = hitl_ws.RPC_TIMEOUT) -> dict:
        """Send `flat`; return the `expect` reply or an error reply."""
        return await self.send_raw(self.pw.encode_client(flat), expect, timeout)

    async def send_raw(
        self, frame: bytes, expect: str, timeout: float = hitl_ws.RPC_TIMEOUT
    ) -> dict:
        await self.sock.send(frame)
        t_end = time.monotonic() + timeout
        while True:
            raw = await asyncio.wait_for(self.sock.recv(), max(0.1, t_end - time.monotonic()))
            msg = self.pw.decode_server(raw)
            if msg.get("type") in (expect, "error"):
                return msg

    async def upload(self, flat: dict, kind: str, expect: str = "result_ready") -> dict:
        """Send `flat` whole, or sharded in UploadChunk windows of `kind` when the frame is
        over HITL_CHUNK_BYTES (the netstack's per-record budget), as the app does."""
        from map_upload_core import window_plan

        frame = self.pw.encode_client(flat)
        windows = window_plan(len(frame))
        if len(windows) <= 1:
            return await self.send_raw(frame, expect)
        self.upload_id += 1
        r: dict = {}
        for seq, off, end, last in windows:
            r = await self.call(
                {
                    "type": "upload_chunk",
                    "upload_id": self.upload_id,
                    "seq": seq,
                    "last": last,
                    "kind": kind,
                    "payload": _b64(frame[off:end]),
                },
                expect if last else "chunk_ack",
            )
            if r.get("type") == "error":
                return r
        return r

    async def control(self, action: int, **kw) -> dict:
        r = await self.call({"type": "fx_debug_control", "action": action, **kw}, "fx_debug")
        return r.get("state") or {}

    async def section(self, name: str, deck: int = 0) -> bytes:
        out = bytearray()
        while True:
            r = await self.call(
                {
                    "type": "get_fx_snapshot",
                    "section": name,
                    "deck": deck,
                    "offset": len(out),
                    "maxLen": CHUNK,
                },
                "fx_debug",
            )
            if r.get("type") == "error":
                raise RuntimeError(f"get_fx_snapshot {name}: {r}")
            c = r.get("chunk") or {}
            data = core.b64(c.get("data"))
            out += data
            if not data or len(out) >= int(c.get("totalLen", 0) or 0):
                return bytes(out)

    async def close(self) -> None:
        try:
            await asyncio.wait_for(self.sock.close(), 10)
        except Exception:  # noqa: BLE001
            pass


async def connect(url: str, settle: float) -> Conn:
    from hitl_led_capture import _connect_ws

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return Conn(await _connect_ws(url, ctx, settle_s=settle))


def line_map(n: int, map_id: str) -> dict:
    leds = [{"id": i, "xyz": [i / max(1, n - 1), 0.0, 0.0]} for i in range(n)]
    return {"type": "submit_map", "map": {"map_id": map_id, "led_count": n, "leds": leds}}


async def hello(c: Conn) -> dict:
    return await c.call({"type": "hello", "client": "led_groups", "app_version": "1"}, "welcome")


async def submit_groups(c: Conn, doc: dict) -> tuple[dict, int]:
    """submit_groups, then the groups_hash the device computed (get_stored_map)."""
    r = await c.upload({"type": "submit_groups", "groups": doc}, "GROUPS")
    if r.get("type") != "result_ready":
        return r, 0
    s = await c.call({"type": "get_stored_map", "offset": 0, "max_len": 1}, "stored_map_chunk")
    return r, int(s.get("groupsHash", s.get("groups_hash", 0)) or 0)


async def submit_module(c: Conn, fxm: bytes) -> dict:
    return await c.upload({"type": "submit_module", "fxm": _b64(fxm)}, "MODULE")


async def submit_effect(c: Conn, eid: str, fxb: bytes) -> dict:
    return await c.upload(
        {"type": "submit_effect", "effect_id": eid, "fxb": _b64(fxb), "activate": True}, "EFFECT"
    )


async def link_of(c: Conn) -> dict | None:
    return core.deck_link(await c.call({"type": "list_effects"}, "effect_list"))


async def paused_output(c: Conn, n: int) -> list:
    """Let a few frames render, pause, read SECTION_OUTPUT, resume."""
    await asyncio.sleep(0.5)
    await c.control(1, holdMs=HOLD_MS)
    try:
        out = await c.section("SECTION_OUTPUT")
    finally:
        await c.control(2)
    return core.pixels(out, n)


async def heap_min(c: Conn) -> int | None:
    # The report is empty until perf is on (BASIC), as hitl_led_capacity reads it.
    try:
        await c.call({"type": "set_perf", "mode": "BASIC", "interval_ms": 0}, "perf_report")
        await asyncio.sleep(2.0)
        r = await c.call({"type": "get_perf_report"}, "perf_report")
    except Exception:  # noqa: BLE001
        return None
    v = r.get("heapMinFree", r.get("heap_min_free"))
    return int(v) if v else None


def check_pattern(run: core.Run, phase: str, name: str, px, tip1) -> bool:
    probs = core.pattern_problems(px, core.tip_ids(tip1), tip1)
    return run.check(phase, name, not probs, "; ".join(probs))


async def phase_main(
    run: core.Run,
    url: str,
    fx_compile: str,
    reboot: Callable[[], str] | None,
    la: Callable[[], list | None] | None,
    info: dict,
) -> str | None:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    fw = None
    try:
        w = await hello(c)
        fw = w.get("fwVersion")
        run.reached = True
        P = "setup"
        feats = w.get("features") or []
        ok = run.check(P, "features", {"led_groups", "fx_link"} <= set(feats), f"features {feats}")
        fmt = int(w.get("fxbFormat", w.get("fxb_format", 0)) or 0)
        ok = run.check(P, "fxb_format", fmt >= 6, f"fxb_format {fmt}") and ok
        if not ok:
            return fw
        r = await c.upload(line_map(core.LEDS, core.MAP_ID), "MAP")
        run.check(P, "map", r.get("type") == "result_ready", str(r))
        await c.call({"type": "set_led_count", "led_count": core.LEDS}, "led_count_state")

        P = "link"
        g1 = core.groups_doc(core.TIP1)
        r, gh1 = await submit_groups(c, g1)
        if not run.check(
            P, "groups", r.get("type") == "result_ready" and gh1 != 0, f"{r} hash={gh1}"
        ):
            return fw
        fxb, fxm1, rep = compile_group(fx_compile, core.EFFECT, g1, core.LEDS, gh1)
        run.check(P, "module_built", len(fxm1) > 0 and not rep.get("missing"), str(rep))
        r = await submit_module(c, fxm1)
        run.check(P, "module_ok", r.get("type") == "result_ready", str(r))
        r = await submit_effect(c, "__grp", fxb)
        run.check(P, "effect_ok", r.get("type") == "result_ready", str(r))
        px = await paused_output(c, core.LEDS)
        check_pattern(run, P, "output", px, core.TIP1)
        lk = await link_of(c)
        run.check(P, "link_ok", lk and lk["link"] == core.LINK_OK, str(lk))
        want = int(rep.get("module_hash") or core.fnv1a32(fxm1))
        run.check(P, "module_hash", lk and lk["module_hash"] == want, f"{lk} vs {want:08x}")
        region = await c.section("SECTION_LINK")
        hdr = core.region_header(region)
        run.check(
            P, "region", hdr is not None and hdr[0] == 2 and hdr[1] == 1, f"{hdr} {len(region)} B"
        )

        if la is not None:
            P = "la"
            try:
                probs, cap, tries = await asyncio.to_thread(
                    core.la_judge, la, core.tip_ids(core.TIP1), core.LEDS
                )
            except BaseException as e:  # noqa: BLE001 (capture raises SystemExit)
                probs, cap, tries = None, None, 0
                info["la"] = f"error {type(e).__name__}: {e}"
            if cap is None:
                info.setdefault("la", "none")
            elif probs is None:
                info["la"] = f"short capture ({len(cap)} px)"
            else:
                info["la"] = "ok" if not probs else "mismatch"
                info["la_captures"] = tries
                if probs:
                    _log(f"[grp] la: first 24 px {list(cap[:24])}")
                run.check(P, "wire", not probs, "; ".join(probs))

        P = "reboot"
        if reboot is None:
            _log(f"[grp] {P}: not run (--device-ws: no reservation to drive it)")
        else:
            await c.close()
            await asyncio.to_thread(reboot)
            try:
                c = await connect(url, hitl_ws.RECONNECT_SETTLE)
                await hello(c)
            except Exception as e:  # noqa: BLE001
                run.skip(P, f"no reconnect after reboot ({type(e).__name__})")
                return fw
            lk = await link_of(c)
            run.check(P, "link_ok", lk and lk["link"] == core.LINK_OK, f"after reboot {lk}")
            px = await paused_output(c, core.LEDS)
            check_pattern(run, P, "output", px, core.TIP1)

        P = "stale"
        g2 = core.groups_doc(core.TIP1_NEW)
        r, gh2 = await submit_groups(c, g2)
        run.check(
            P, "groups", r.get("type") == "result_ready" and gh2 not in (0, gh1), f"{r} {gh2}"
        )
        lk = await link_of(c)
        run.check(P, "stale", lk and lk["link"] == core.LINK_STALE, str(lk))
        px = await paused_output(c, core.LEDS)
        check_pattern(run, P, "old_output_kept", px, core.TIP1)
        _, fxm2, _ = compile_group(fx_compile, core.EFFECT, g2, core.LEDS, gh2)
        r = await submit_module(c, fxm2)
        run.check(P, "module_ok", r.get("type") == "result_ready", str(r))
        lk = await link_of(c)
        run.check(P, "relinked", lk and lk["link"] == core.LINK_OK and lk["id"] == "__grp", str(lk))
        px = await paused_output(c, core.LEDS)
        check_pattern(run, P, "new_output", px, core.TIP1_NEW)

        P = "refuse"
        _, bad, _ = compile_group(fx_compile, core.EFFECT, g2, core.LEDS, (gh2 + 1) & 0xFFFFFFFF)
        r = await submit_module(c, bad)
        run.check(P, "stale_module", r.get("code") == "stale_module", str(r))
        lk = await link_of(c)
        run.check(P, "kept_link", lk and lk["link"] == core.LINK_OK, str(lk))

        P = "missing"
        fxb_n, fxm_n, rep = compile_group(fx_compile, core.EFFECT_MISSING, g2, core.LEDS, gh2)
        run.check(
            P, "no_module", len(fxm_n) == 0 and "nope" in (rep.get("missing") or []), str(rep)
        )
        r = await submit_effect(c, "__grp_nope", fxb_n)
        run.check(P, "deployed", r.get("type") == "result_ready", str(r))
        lk = await link_of(c)
        run.check(P, "no_module_state", lk and lk["link"] == core.LINK_NO_MODULE, str(lk))
        probs = core.all_blue_problems(await paused_output(c, core.LEDS))
        run.check(P, "all_blue", not probs, "; ".join(probs))

        P = "bake"
        bake_map = "__grp_bake"
        r = await c.upload(line_map(core.BAKE_LEDS, bake_map), "MAP")
        if not run.check(P, "map", r.get("type") == "result_ready", str(r)):
            return fw
        gb = core.bake_groups_doc(bake_map)
        r, ghb = await submit_groups(c, gb)
        run.check(P, "groups", r.get("type") == "result_ready" and ghb != 0, f"{r} {ghb}")
        fxb_b, fxm_b, rep = compile_group(fx_compile, core.BAKE_EFFECT, gb, core.BAKE_LEDS, ghb)
        info["bake_module_bytes"] = len(fxm_b)
        slots = [(x.get("sym"), x.get("state")) for x in rep.get("slots") or []]
        info["bake_slots"] = len(slots)
        run.check(
            P,
            "module_built",
            len(fxm_b) > 0 and len(slots) == 6 and all(st == "ok" for _, st in slots),
            str(rep),
        )
        r = await submit_effect(c, "__grp_bake", fxb_b)
        run.check(P, "effect_ok", r.get("type") == "result_ready", str(r))
        await asyncio.sleep(1.0)
        info["heap_min_before"] = await heap_min(c)
        r = await submit_module(c, fxm_b)
        run.check(P, "module_ok", r.get("type") == "result_ready", str(r))
        await asyncio.sleep(1.0)
        info["heap_min_after"] = await heap_min(c)
        lk = await link_of(c)
        info["bake_link"] = lk and lk["link"]
        run.check(P, "linked", lk and lk["link"] in (core.LINK_OK, core.LINK_PARTIAL), str(lk))
        # A reload bakes again (from the store this time): a second sample.
        r = await submit_effect(c, "__grp_bake", fxb_b)
        run.check(P, "reload_ok", r.get("type") == "result_ready", str(r))
        w = await hello(c)
        run.check(P, "still_serving", w.get("type") == "welcome", str(w.get("type")))
        return fw
    finally:
        await c.close()


def grade_bake(run: core.Run, serial_text: str, info: dict, captured: bool) -> None:
    """The bake time off the serial log (fetched at release)."""
    b = core.bake_result(core.parse_bake_lines(serial_text))
    if b is None:
        info["bake_us"] = "unmeasured"
        if captured and any(c.phase == "bake" for c in run.checks):
            run.check(
                "bake", "bake_logged", False, "no `[gm] bake` line at 2048 LEDs in the serial log"
            )
        return
    info.update(
        bake_us=b["us"],
        bake_max_us=b["max_us"],
        bake_leds=b["leds"],
        bake_all_us=b["all_us"],
        bake_lanes=b["lanes"],
        bake_live=b["live"],
    )
    run.check(
        "bake",
        "under_one_frame",
        b["us"] < core.BAKE_LIMIT_US,
        f"{b} (limit {core.BAKE_LIMIT_US} us)",
    )


def run(args) -> int:
    info: dict = {}
    if args.device_ws:
        run_ = core.Run()
        fw = asyncio.run(phase_main(run_, args.device_ws, args.fx_compile, None, None, info))
        _log(core.result_line(run_, fw, info))
        for f in core.failures(run_):
            _log(f"[grp] FAIL {f}")
        return 0 if core.verdict(run_) == core.PASS else 1

    from hitl_client import Reservation, ReserveError
    from hitl_led_capture import capture_via_daemon
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[grp] FAIL: no DUT ({e})")
        return 1
    run_ = core.Run()
    unreached = 0
    fw = None
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("grp", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "grp", f"flash failed rc={fp.returncode}", (fp.stdout or "") + (fp.stderr or "")
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("grp", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")

        def reboot() -> str:
            p = r.ssh_serialized("hitl-monitor --reset --seconds 25", capture=True, timeout=120)
            out = (p.stdout or "") + (p.stderr or "")
            _log("[grp] reboot log tail:\n" + out[-1500:])
            return out

        def la() -> list | None:
            if args.no_capture or not has_analyzer(r.server, r._unit):
                info["la"] = "none"
                return None
            return capture_via_daemon(r.server, r._unit or "", 0)

        with r.forward(host, port) as lp:
            fw = asyncio.run(
                phase_main(run_, f"wss://localhost:{lp}/ws", args.fx_compile, reboot, la, info)
            )
    except Exception as e:  # noqa: BLE001
        if run_.reached:
            run_.check("driver", "exception", False, f"{type(e).__name__}: {e}")
        else:
            unreached = setup_failed("grp", f"never reached the DUT ({type(e).__name__}: {e})")
    finally:
        r.release()
        logs = getattr(r, "serial_logs", {}) or {}
        grade_bake(run_, "\n".join(logs.values()), info, bool(logs))
        _log(core.result_line(run_, fw, info))
        _log("[grp] " + json.dumps(info, default=str))
        if core.verdict(run_) == core.FAIL:
            for f in core.failures(run_):
                _log(f"[grp] FAIL {f}")
            _log(r.serial_tail())
    return 1 if unreached or core.verdict(run_) != core.PASS else 0


def has_analyzer(server: str | None, unit: str | None) -> bool:
    """Whether the logic analyzer taps THIS unit's LED strip: the unit advertises
    `logic-analyzer-led-strip` and the rig's analyzer is present. A rig can have an
    analyzer wired to another unit (rig 1's taps its Pi player): capturing that strip
    would grade someone else's wire."""
    import urllib.request

    if not server or not unit:
        return False
    try:
        with urllib.request.urlopen(server.rstrip("/") + "/status", timeout=10) as resp:
            st = json.loads(resp.read())
    except Exception:  # noqa: BLE001
        return False
    return core.unit_has_analyzer(st, unit)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument(
        "--device-ws", help="a reachable player wss (skip reserve/flash/provision/reboot)"
    )
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "led-groups"))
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
    ap.add_argument("--no-capture", action="store_true", help="skip the logic-analyzer wire check")
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
