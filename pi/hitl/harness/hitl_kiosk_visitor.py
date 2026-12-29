"""HITL gate: kiosk v2 visitors on a real netstack C6 (docs/design/kiosk-mode.md "Visitors").

1. reserve a netstack C6, flash (erase-fs), provision, tunnel its wss;
2. setup (kiosk off): a small map, two stored effects (__calm, __secret), the ATTRACT
   effect on deck A (gain 0.5), brightness 0.3; `kiosk_pass` in welcome.features;
3. enable: set_kiosk_config{enabled, owner_secret, idle_timeout_s, rotate_guest_pass,
   kiosk_effects [__calm]} from the owner (kiosk off): the reply carries the 16-byte pass;
4. pass (a visitor's connection): play is refused (kiosk_pass_required); a wrong pass is
   refused (kiosk_bad_pass) and rate limited; the right one makes it a visitor;
5. effects: load_stored_effect __secret is refused (kiosk_not_allowed), __calm plays;
6. scratch: the visitor's own effect on the hidden deck, faded in (scratch_active);
7. return: the visitor leaves; after idle_timeout_s a watching connection gets REVERTED,
   the crossfade GLIDES back (sampled mid-fade, never a cut), the visitor's effect is then
   unloaded (scratch_active false) and the attract show runs at its brightness;
8. back: a visitor's loop_control{resume} ("Back to the show") returns at once;
9. rotate: the owner rotates the pass; the old one is refused;
9b. ai_off (D-751): with "AI for visitors" off the lamp refuses a visitor's own effect
   (kiosk_not_allowed) while the kiosk's list still plays; switched on again, it plays;
10. adv: the BLE scan response carries the kiosk marker (0xFFFF 'K', on + pass required);
11. takeover (D-719): a BLE visitor that plays then idles is released after ~60 s.

Verdict (kiosk_visitor_core): PASS / FAIL (a failed assertion on a reached DUT, a phase cut
short, no DUT, a rig without an AP, or a failed flash or provisioning; D-648, never a SKIP).
DUT serial is captured with the reservation and its tail printed on FAIL.

    bazel run //pi/hitl/harness:kiosk_visitor_netstack
    bazel run //pi/hitl/harness:kiosk_visitor_netstack -- --device-ws wss://<ip>/ws   (no BLE)
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import shlex
import sys
import time
from typing import Callable

import hitl_kiosk as hk
import hitl_ws
import kiosk_visitor_core as core
from ble_lock_core import PROVISION_LOCK_WAIT_S

SECRET = "hitl-boo"
TIMEOUT_S = 15

CALM = """uniform float level : 0.0 .. 1.0 = 0.4;
void update() {}
vec3 shade(Led led) { return vec3(0.0, 0.0, level); }
"""

SECRET_FX = """void update() {}
vec3 shade(Led led) { return vec3(1.0, 1.0, 0.0); }
"""

# Rig-side: the DUT's (argv --address) adverts and scan responses, manufacturer data
# included: every report in the window ("reports", oldest first), not the snapshot at its
# end. The advert's mesh beacon and the scan response's kiosk marker share company id
# 0xFFFF and BlueZ keeps one entry per id, so the snapshot holds whichever came last
# (kiosk_visitor_core.kiosk_adv_reports).
ADV_SCAN = """
import asyncio, json, sys
from bleak import BleakScanner
from hitl_improv import _adapter_kwargs, _adapter_lock
want = sys.argv[sys.argv.index("--address") + 1].lower()
async def main():
    reports, name, seen = [], None, False
    def on_report(dev, a):
        nonlocal name, seen
        if dev.address.lower() != want:
            return
        seen, name = True, dev.name or name
        md = {str(k): bytes(v).hex() for k, v in (a.manufacturer_data or {}).items()}
        if md and (not reports or reports[-1] != md):
            reports.append(md)
    for _ in range(4):
        async with BleakScanner(detection_callback=on_report, **_adapter_kwargs()):
            await asyncio.sleep(6)
        if reports or (_ == 3 and seen):
            return {"ok": True, "seen": True, "mfr": reports[-1] if reports else {},
                    "reports": reports, "name": name}
    return {"ok": False, "seen": False, "error": "DUT not seen in 4 scans"}
# The rig's adapter lock, as provisioning takes it (BlueZ refuses a second discovery:
# org.bluez.Error.InProgress, which failed other runs' provisioning on the same rig).
try:
    with _adapter_lock(timeout=float(sys.argv[sys.argv.index("--lock-wait") + 1])):
        print(json.dumps(asyncio.run(main())))
except Exception as e:
    print(json.dumps({"ok": False, "seen": False, "error": f"transport: {type(e).__name__}: {e}"}))
"""

# Rig-side: a BLE visitor that plays (frames, argv --frames-b64) and then idles: how long
# until the kiosk releases the link (D-719).
BLE_HOLD = """
import asyncio, base64, json, sys, time
from hitl_ble_player import PLAYER_RX, PLAYER_TX, WRITE_CHUNK, Reassembler, frame_with_length
from hitl_improv import _adapter_lock, _connect, find
argv = sys.argv
want = argv[argv.index("--address") + 1]
frames = [base64.b64decode(f) for f in argv[argv.index("--frames-b64") + 1].split(",") if f]
async def main():
    dev, _ = await find(want, "", 8.0)
    if dev is None:
        return {"ok": False, "error": "transport: DUT not found"}
    lost = asyncio.Event()
    got = asyncio.Queue()
    reasm = Reassembler()
    client = await _connect(dev, 5, 12.0, disconnected_callback=lambda _c: lost.set())
    await client.start_notify(PLAYER_TX, lambda _h, d: [got.put_nowait(f) for f in reasm.push(bytes(d))])
    replies = []
    for f in frames:
        w = frame_with_length(f)
        for o in range(0, len(w), WRITE_CHUNK):
            await client.write_gatt_char(PLAYER_RX, w[o:o + WRITE_CHUNK], response=True)
        replies.append(base64.b64encode(await asyncio.wait_for(got.get(), 20)).decode())
    t0 = time.monotonic()
    try:
        await asyncio.wait_for(lost.wait(), 150)
        dt = time.monotonic() - t0
    except asyncio.TimeoutError:
        dt = None
    try:
        await client.disconnect()
    except Exception:
        pass
    return {"ok": True, "replies_b64": replies, "released_after_s": dt}
try:
    # Held for the scan and the link, as provisioning (above).
    with _adapter_lock(timeout=float(argv[argv.index("--lock-wait") + 1])):
        print(json.dumps(asyncio.run(main())))
except Exception as e:
    print(json.dumps({"ok": False, "error": f"transport: {type(e).__name__}: {e}"}))
"""


def _log(msg: str) -> None:
    print(msg, flush=True)


async def hello(c: hk.Conn) -> dict:
    return await c.call({"type": "hello", "client": "kiosk-visitor", "app_version": "1"}, "welcome")


async def visitor_hello(c: hk.Conn, pass_b64: str, gen: int) -> dict:
    return await c.call(
        {"type": "kiosk_visitor_hello", "pass": pass_b64, "gen": gen}, "kiosk_status", timeout=10
    )


async def crossfade(c: hk.Conn) -> float:
    return float((await hello(c)).get("crossfade") or 0.0)


async def owner_kiosk(url: str, change: dict, run, phase: str, tag: str) -> None:
    """The owner unlocks on a connection of its own and changes the kiosk config."""
    c = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
    try:
        await hello(c)
        r = await c.call({"type": "kiosk_unlock", "secret": SECRET}, "kiosk_status")
        run.check(phase, f"unlocked_{tag}", r.get("ownerUnlocked"), str(r))
        s = await c.call({"type": "set_kiosk_config", **change}, "kiosk_status")
        want = {"visitor_ai": "visitorAi"}
        ok = all(bool(s.get(want.get(k, k))) == v for k, v in change.items())
        run.check(phase, f"config_{tag}", ok, str(s)[:200])
    finally:
        await c.close()


async def phase_main(
    run: core.Run,
    url: str,
    fxb: dict[str, bytes],
    leds: int,
    adv: Callable[[], dict] | None = None,
    hold: Callable[[list[bytes]], dict] | None = None,
) -> str | None:
    c = await hk.connect(url, hitl_ws.CONNECT_SETTLE)
    fw = None
    pass_b64 = ""
    try:
        w = await hello(c)
        fw = w.get("fwVersion")
        run.reached = True
        P = "setup"
        feats = w.get("features") or []
        run.check(P, "feature_kiosk_pass", "kiosk_pass" in feats, str(feats))
        await c.call(hk.line_map(leds), "result_ready")
        await c.call({"type": "set_led_count", "led_count": leds}, "led_count_state")
        for eid in ("__calm", "__secret"):
            r = await c.call(
                {
                    "type": "submit_effect",
                    "effect_id": eid,
                    "fxb": hk._b64(fxb[eid]),
                    "store": True,
                },
                None,
            )
            run.check(P, f"stored_{eid}", r.get("type") != "error", str(r)[:200])
        r = await c.call(
            {
                "type": "submit_effect",
                "effect_id": "__attract",
                "fxb": hk._b64(fxb["attract"]),
                "activate": True,
            },
            "result_ready",
        )
        run.check(P, "attract_loaded", r.get("type") == "result_ready", str(r))
        await c.call(
            {"type": "set_uniforms", "values": [{"slot": hk.GAIN_SLOT, "value": [0.5]}]},
            "playback_state",
        )
        await c.call({"type": "set_brightness", "brightness": 0.3}, "welcome")

        P = "enable"
        s = await c.call(
            {
                "type": "set_kiosk_config",
                "enabled": True,
                "idle_timeout_s": TIMEOUT_S,
                "owner_secret": SECRET,
                "rotate_guest_pass": True,
                "kiosk_effects": {"effect_ids": ["__calm"]},
            },
            "kiosk_status",
        )
        pass_b64 = s.get("guestPass") or ""
        gen = int(s.get("guestPassGen", 0))
        ok = (
            s.get("type") == "kiosk_status"
            and s.get("enabled")
            and s.get("guestPassRequired")
            and gen == 1
            and len(base64.b64decode(pass_b64 or "")) == 16
            and int(s.get("kioskEffectMask", 0)) != 0
        )
        run.check(P, "enabled_with_pass", ok, str(s))
        await asyncio.sleep(1.5)  # the snapshot + record land on flash
        await c.close()

        # -- a visitor ----------------------------------------------------------------
        v = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        c = v
        P = "pass"
        await hello(v)
        st = await hk.status(v)
        run.check(
            P, "status_no_pass", not st.get("guestPass") and st.get("guestPassRequired"), str(st)
        )
        r = await v.call({"type": "set_brightness", "brightness": 0.9}, None, timeout=10)
        run.check(P, "play_needs_pass", core.error_code(r) == "kiosk_pass_required", str(r))
        bad = base64.b64encode(bytes(16 * [7])).decode()
        r = await visitor_hello(v, bad, gen)
        run.check(P, "bad_pass", core.error_code(r) == "kiosk_bad_pass", str(r))
        r = await visitor_hello(v, pass_b64, gen)
        run.check(P, "rate_limited", core.error_code(r) == "kiosk_bad_pass", str(r))
        await asyncio.sleep(2.5)
        r = await visitor_hello(v, pass_b64, gen)
        run.check(P, "visitor_ok", r.get("type") == "kiosk_status" and r.get("visitorOk"), str(r))

        P = "effects"
        r = await v.call(
            {"type": "load_stored_effect", "effect_id": "__secret", "deck": 1, "activate": True},
            None,
        )
        run.check(P, "not_a_kiosk_effect", core.error_code(r) == "kiosk_not_allowed", str(r))
        r = await v.call(
            {"type": "load_stored_effect", "effect_id": "__calm", "deck": 1, "activate": True}, None
        )
        run.check(P, "kiosk_effect_plays", r.get("type") != "error", str(r)[:200])

        P = "scratch"
        r = await v.call(
            {
                "type": "submit_effect",
                "effect_id": "__mine",
                "fxb": hk._b64(fxb["visitor"]),
                "deck": 1,
                "activate": True,
            },
            "result_ready",
        )
        run.check(P, "own_effect", r.get("type") == "result_ready", str(r))
        await v.call({"type": "set_crossfade", "position": 1.0}, None)
        await v.call({"type": "set_brightness", "brightness": 0.9}, "welcome")
        st = await hk.status(v)
        run.check(
            P, "scratch_active", st.get("scratchActive") and not st.get("attractActive"), str(st)
        )

        # -- the visitor leaves: the return to the show --------------------------------
        P = "return"
        await v.close()
        t0 = time.monotonic()
        c = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        await hello(c)
        push = await c.wait_push("KIOSK_EVENT_REVERTED", TIMEOUT_S + 20)
        dt = time.monotonic() - t0
        run.check(P, "reverted_push", push is not None and dt >= TIMEOUT_S - 3, f"dt={dt:.1f}s")
        samples = []
        t1 = time.monotonic()
        while time.monotonic() - t1 < 3.0:
            samples.append(await crossfade(c))
        _log(f"[kiosk_visitor] return crossfade samples: {[round(x, 2) for x in samples]}")
        run.check(
            P, "crossfade_glides", core.faded(samples, 0.0), str([round(x, 2) for x in samples])
        )
        await asyncio.sleep(1.0)
        st = await hk.status(c)
        run.check(
            P, "scratch_wiped", not st.get("scratchActive") and st.get("attractActive"), str(st)
        )
        eid, gain, br = await hk.show(c)
        run.check(P, "attract_effect", eid == "__attract", eid)
        run.check(P, "attract_uniforms", core.near(gain, 0.5), str(gain))
        run.check(P, "show_brightness", core.near(br, 0.3), str(br))
        await c.close()

        # -- "Back to the show" ---------------------------------------------------------
        P = "back"
        v = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        c = v
        await hello(v)
        r = await visitor_hello(v, pass_b64, gen)
        run.check(P, "visitor_again", r.get("visitorOk"), str(r))
        # The show is on deck A now (crossfade 0): the visitor's effect on deck B.
        await v.call(
            {
                "type": "submit_effect",
                "effect_id": "__mine",
                "fxb": hk._b64(fxb["visitor"]),
                "deck": 1,
                "activate": True,
            },
            "result_ready",
        )
        await v.call({"type": "set_crossfade", "position": 1.0}, None)
        v.pushes.clear()
        t0 = time.monotonic()
        await v.call({"type": "loop_control", "action": 5}, None)
        push = await v.wait_push("KIOSK_EVENT_REVERTED", 5)
        run.check(P, "returns_at_once", push is not None, f"dt={time.monotonic() - t0:.1f}s")
        await asyncio.sleep(3.5)
        st = await hk.status(v)
        run.check(
            P, "attract_back", st.get("attractActive") and not st.get("scratchActive"), str(st)
        )
        await v.close()

        # -- the owner rotates the pass -------------------------------------------------
        P = "rotate"
        c = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        await hello(c)
        r = await c.call({"type": "kiosk_unlock", "secret": SECRET}, "kiosk_status")
        run.check(P, "unlocked", r.get("ownerUnlocked"), str(r))
        s = await c.call({"type": "set_kiosk_config", "rotate_guest_pass": True}, "kiosk_status")
        new_b64 = s.get("guestPass") or ""
        run.check(
            P,
            "rotated",
            int(s.get("guestPassGen", 0)) == 2 and new_b64 not in ("", pass_b64),
            str(s),
        )
        await c.close()
        c = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        await hello(c)
        r = await visitor_hello(c, pass_b64, 1)
        run.check(P, "old_pass_refused", core.error_code(r) == "kiosk_bad_pass", str(r))
        await asyncio.sleep(2.5)
        r = await visitor_hello(c, new_b64, 2)
        run.check(P, "new_pass_ok", r.get("visitorOk"), str(r))
        pass_b64 = new_b64
        await c.close()

        # -- D-751: "AI for visitors" off: the lamp refuses a visitor's own effect ------
        P = "ai_off"
        await owner_kiosk(url, {"visitor_ai": False}, run, P, "off")
        v = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        c = v
        await hello(v)
        r = await visitor_hello(v, pass_b64, 2)
        run.check(P, "visitor_ok", r.get("visitorOk"), str(r))
        own = {
            "type": "submit_effect",
            "effect_id": "__mine",
            "fxb": hk._b64(fxb["visitor"]),
            "deck": 1,
            "activate": True,
        }
        r = await v.call(own, None)
        run.check(P, "own_effect_refused", core.error_code(r) == "kiosk_not_allowed", str(r)[:200])
        r = await v.call(
            {"type": "load_stored_effect", "effect_id": "__calm", "deck": 1, "activate": True}, None
        )
        run.check(P, "kiosk_effect_plays", r.get("type") != "error", str(r)[:200])
        await v.close()
        await owner_kiosk(url, {"visitor_ai": True}, run, P, "on")
        v = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        c = v
        await hello(v)
        await visitor_hello(v, pass_b64, 2)
        r = await v.call(own, "result_ready")
        run.check(P, "own_effect_after_on", r.get("type") == "result_ready", str(r)[:200])
        # Leave the show as it was: back to it at once.
        await v.call({"type": "loop_control", "action": 5}, None)
        await asyncio.sleep(3.5)
        await v.close()

        # -- BLE ------------------------------------------------------------------------
        if adv is not None:
            P = "adv"
            a = await asyncio.to_thread(adv)
            if not a.get("seen"):
                run.skip(P, f"adv scan ({a.get('error')})")
            else:
                flags = core.kiosk_adv_reports(a.get("reports") or [a.get("mfr") or {}])
                _log(
                    f"[kiosk_visitor] adv: {len(a.get('reports') or [])} report(s) {a.get('reports')}"
                )
                run.check(
                    P,
                    "kiosk_marker",
                    flags is not None and flags & core.ADV_ON and flags & core.ADV_PASS,
                    f"flags={flags} {a}",
                )
        if hold is not None:
            P = "takeover"
            enc = c.pw.encode_client
            frames = [
                enc({"type": "hello", "client": "kiosk-ble", "app_version": "1"}),
                enc({"type": "kiosk_visitor_hello", "pass": pass_b64, "gen": 2}),
                enc({"type": "set_brightness", "brightness": 0.6}),
            ]
            res = await asyncio.to_thread(hold, frames)
            # A link lost well before the 60 s window is the radio (HCI 0x08 supervision
            # timeout on a busy rig; the DUT logs no "[kiosk] idle visitor"), not the
            # takeover: hold once more. A release inside the window passes either way.
            early = core.EARLY_DROP_S
            if res.get("ok") and (res.get("released_after_s") or 0) < early:
                print(
                    f"[kiosk_visitor] BLE link lost after {res.get('released_after_s')} s; holding again"
                )
                res = await asyncio.to_thread(hold, frames)
            if not res.get("ok"):
                run.skip(P, f"ble transport ({res.get('error')})")
            else:
                replies = [c.pw.decode_server(base64.b64decode(x)) for x in res["replies_b64"]]
                types = [m.get("type") for m in replies]
                run.check(P, "ble_visitor_played", types[-1] == "welcome", str(types))
                dt = res.get("released_after_s")
                run.check(P, "released_after_idle", core.takeover_ok(dt), f"released_after_s={dt}")

        # -- tidy: the owner turns the kiosk off --------------------------------------
        c = await hk.connect(url, hitl_ws.RECONNECT_SETTLE)
        await hello(c)
        await c.call({"type": "kiosk_unlock", "secret": SECRET}, "kiosk_status")
        await c.call({"type": "set_kiosk_config", "enabled": False}, "kiosk_status")
        return fw
    finally:
        await c.close()


def compile_all(fx_compile: str) -> dict[str, bytes]:
    return {
        "attract": hk.compile_src(fx_compile, hk.ATTRACT),
        "visitor": hk.compile_src(fx_compile, hk.VISITOR),
        "__calm": hk.compile_src(fx_compile, CALM),
        "__secret": hk.compile_src(fx_compile, SECRET_FX),
    }


def run(args) -> int:
    fxb = compile_all(args.fx_compile)
    if args.device_ws:
        run_ = core.Run()
        fw = asyncio.run(phase_main(run_, args.device_ws, fxb, args.leds))
        _log(core.result_line(run_, fw))
        for f in core.failures(run_):
            _log(f"[kiosk_visitor] FAIL {f}")
        return 0 if core.verdict(run_) == core.PASS else 1

    from hitl_client import Reservation, ReserveError
    from provision import (
        _BLE_MAC_RE,
        _IDENTITY_MAC_RE,
        HarnessError,
        dut_target,
        no_ap,
        provision_dut,
        setup_failed,
        wire_provision_dut,
    )

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[kiosk_visitor] FAIL: no DUT ({e})")
        return 1
    run_ = core.Run()
    unreached = 0
    fw = None
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("kiosk_visitor", r)
        dut: dict[str, str] = {}
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            out = (fp.stdout or "") + (fp.stderr or "")
            if fp.returncode != 0:
                return setup_failed("kiosk_visitor", f"flash failed rc={fp.returncode}", out)
            m = _BLE_MAC_RE.search(out) or _IDENTITY_MAC_RE.search(out)
            if m:
                dut["mac"] = m.group(1).lower()
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            _log(f"[kiosk_visitor] wired provisioning failed ({e}); falling back to ImprovBLE")
            try:
                redirect = provision_dut(r, ssid, pw, 90)
            except Exception as e2:  # noqa: BLE001
                return setup_failed("kiosk_visitor", f"provisioning failed ({e2})")
        host, port = dut_target(redirect, "wss")
        if "mac" not in dut:
            p = r.ssh_serialized("hitl-monitor --reset --seconds 25", capture=True, timeout=120)
            out = (p.stdout or "") + (p.stderr or "")
            m = _BLE_MAC_RE.search(out) or _IDENTITY_MAC_RE.search(out)
            if m:
                dut["mac"] = m.group(1).lower()

        here = os.path.dirname(os.path.abspath(__file__))
        r.scp_to(
            [os.path.join(here, f) for f in ("hitl_ble_player.py", "hitl_improv.py", "improv.py")]
        )
        rt = r.tmp

        def _rig_json(cmd: str, timeout: float) -> dict:
            """Run a rig-side BLE script (`timeout`: its own run). It first waits for the rig's
            BLE adapter as long as a provisioning does: another test may hold it for minutes."""
            if "mac" not in dut:
                return {"ok": False, "error": "transport: no DUT BLE MAC from the boot log"}
            p = r.ssh(
                f"{cmd} --address {dut['mac']} --lock-wait {PROVISION_LOCK_WAIT_S:g}",
                capture=True,
                timeout=timeout + PROVISION_LOCK_WAIT_S,
            )
            out = (p.stdout or "").strip()
            _log(f"[kiosk_visitor] rig: {(p.stderr or '')[-600:]}")
            try:
                return json.loads(out.splitlines()[-1])
            except (ValueError, IndexError):
                return {"ok": False, "error": f"transport: no JSON ({out[-200:]!r})"}

        def adv() -> dict:
            return _rig_json(f"PYTHONPATH={rt} python3 -c " + shlex.quote(ADV_SCAN), 120)

        def hold(frames: list[bytes]) -> dict:
            b64 = ",".join(base64.b64encode(f).decode("ascii") for f in frames)
            return _rig_json(
                f"PYTHONPATH={rt} python3 -c " + shlex.quote(BLE_HOLD) + f" --frames-b64 {b64}", 300
            )

        with r.forward(host, port) as lp:
            fw = asyncio.run(
                phase_main(run_, f"wss://localhost:{lp}/ws", fxb, args.leds, adv, hold)
            )
    except Exception as e:  # noqa: BLE001
        if run_.reached:
            run_.check("driver", "exception", False, f"{type(e).__name__}: {e}")
        else:
            unreached = setup_failed(
                "kiosk_visitor", f"never reached the DUT ({type(e).__name__}: {e})"
            )
    finally:
        r.release()
        _log(core.result_line(run_, fw))
        if core.verdict(run_) == core.FAIL:
            for f in core.failures(run_):
                _log(f"[kiosk_visitor] FAIL {f}")
            _log(r.serial_tail())
    return 1 if unreached or core.verdict(run_) != core.PASS else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--device-ws", help="a reachable player wss (skip reserve/flash/provision/BLE)")
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "kiosk_visitor"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument(
        "--bundle",
        default=hk._rlocation(
            os.environ.get(
                "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
            )
        ),
    )
    ap.add_argument("--no-bundle", dest="bundle", action="store_const", const=None)
    ap.add_argument(
        "--fx-compile", default=hk._rlocation("_main/fx_compiler/fx_compile") or "fx_compile"
    )
    ap.add_argument("--leds", type=int, default=30)
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
