"""A lamp alone in its mesh plays effects (#708, desk D-634), on hardware.

#708: with "Control the whole mesh" on, the app wraps effect, slider and brightness changes
in `mesh_send`. When nobody else is in the gateway's session (every other member off), the
send has no recipients, and before #708 the gateway refused it (NO_MEMBERS) without applying
it itself: the lamp ignored every change. This runs the owner's check on two C6s of one rig,
both tapped by the rig's logic analyzer, so every change is read off the LED wire:

  form      a (the lamp) and b get one closed mesh (dev admin key, mesh_admin_tool)
  off       b goes dark: its chip is parked in the ROM bootloader (esptool --after
            no_reset), so its radio is off, as if unplugged. a stays up
  lone      a fresh client on a unlocks it as the gateway (the session has nobody else,
            as when the phone opens the lamp). Through mesh_send only, as the app sends
            with whole-mesh control on:
              effect_red / effect_green   submit_effect, one mesh packet (relayed control)
              park_b                      submit red to deck B, parked (green stays)
              set_effect_b / crossfade_a  set_effect activates parked red on B + cut to B
                                          (the app's crossfade / rollback path), cut back
              effect_blue                 submit_effect with a slider (effect sharing, M6)
              brightness_down / _up       set_brightness 1.0 -> 0.35 -> 1.0
              slider                      set_uniforms gain 1.0 -> 0.3 (committed)
            Each change: no refusal in the replies (no toast in the app), and the analyzer
            reads it on a's wire (the probe effects are solid colours: which bytes are lit
            says which effect, their level says the slider and the brightness)
  back      b comes back (reset, rejoins the AP and the mesh): within --catchup-timeout it
            catches up to a's effect and slider (b's wire shows blue at the slider's level),
            then the next change (gain 0.3 -> 0.8) reaches both (per-member result OK, both
            wires brighter)
  leave     both DUTs leave the mesh (the rig as found)

The effect keeps running throughout (nothing is paused or parked). Every DUT's console is
saved under --out (serial-<label>-<unit>.log): a failure comes with its firmware log.
Writes results.json + results.md; exit 0 iff mesh_lone_gateway_core.verdict passes.

    bazel run //pi/hitl/harness:mesh_lone_gateway -- --server http://hitl-rig-2:8087 \\
        --units c6-003f08 c6-fa0324 --out /tmp/mesh_lone_gateway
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

from hitl_led_capture import capture
from hitl_mesh_apply_at_skew import TimeDut, _hello
from hitl_mesh_gateway import Gw, mesh_send
from hitl_mesh_join_admin import Tool, _b64, _unb64, admin_msg
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_gang import acquire_gang
from mesh_join_admin_core import member_status, membership
from mesh_lone_gateway_core import (
    admin_refusal,
    check_effect,
    check_scaled,
    level,
    lit,
    reply_error,
    verdict,
    whole_frame,
)
from mesh_smoke_core import is_reset
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
LABELS = "ab"


def _log(msg: str) -> None:
    print(f"[mesh_lone_gateway] {msg}", flush=True)


def submit(effect_id: str, fxb: bytes) -> dict:
    return {
        "type": "submit_effect",
        "effect_id": effect_id,
        "fxb": base64.b64encode(fxb).decode("ascii"),
        "activate": True,
        "deck": 0,
    }


async def send_change(gw: Gw, inner: dict, op: int, settle: float) -> dict:
    """One whole-mesh change as the app sends it: mesh_send{inner}, want_reply, a short lead.
    Collects every direct reply and the pushed result for `settle` seconds."""
    n = len(gw.replies)
    t0 = time.monotonic()
    await gw.sock.send(_enc(mesh_send(inner, op, lead_ms=150)))
    res = await gw.result(op, settle)
    left = settle - (time.monotonic() - t0)
    if left > 0:
        await asyncio.sleep(left)
    replies = [m for _, m in gw.replies[n:]]
    return {
        "replies": [m.get("type") for m in replies],
        "refused": reply_error(replies),
        "result": member_status(res[1]) if res else None,
        "result_ms": round((res[0] - t0) * 1000) if res else None,
        "raw": [json.dumps(m, default=str)[:300] for m in replies],
    }


def _enc(flat: dict) -> bytes:
    from server import proto_wire

    return proto_wire.encode_client(flat)


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    bundle = _runfile(args.bundle)
    tool = Tool(_runfile(args.tool))
    fx = {}
    for name in ("red", "green", "blue", "tint"):
        with open(_runfile(getattr(args, f"fxb_{name}")), "rb") as fh:
            fx[name] = fh.read()
    shipped = [os.path.join(_HERE, "mesh_serial_bridge.py")]
    record: dict = {"args": dict(vars(args)), "units": {}}
    steps: list[dict] = []
    duts: list[TimeDut] = []
    t_start = time.time()

    def wire(d: TimeDut, tag: str) -> list:
        """The analyzer's read of d's LED wire, saved under --out. A failed capture raises
        RuntimeError (hitl_led_capture raises SystemExit, which would skip the verdict)."""
        aborts = 0
        for attempt in (1, 2, 3):
            try:
                raw = capture(d.res, d.res._unit, args.samples)
            except SystemExit as e:
                # The analyzer daemon reports sigrok exiting 0 with an EMPTY .sr (an fx2lafw
                # USB acquisition abort on a busy rig bus) as "never fired" with no
                # "after Ns"; a real no-trigger waits out its deadline and says "after".
                # Only the abort is retried, once; the DUT is rendering throughout.
                aborted = "never fired" in str(e) and " after " not in str(e)
                aborts += 1
                if aborts == 2 or attempt == 3 or not aborted:
                    raise RuntimeError(f"wire {d.label} {tag}: {e}") from None
                _log(f"wire {d.label} {tag}: analyzer acquisition aborted (empty capture); again")
                continue
            # The capture can start mid-frame (the analyzer arms on any rising edge): grade
            # one whole frame, never the first --leds decoded pixels (whole_frame).
            px = whole_frame(raw, args.leds)
            if px is not None:
                break
            _log(f"wire {d.label} {tag}: no two identical frames in {len(raw)} px (changing?)")
            if attempt == 3:  # the strip changes every frame: grade what it shows now
                px = list(raw[: args.leds])
                break
        with open(os.path.join(args.out, f"wire-{d.label}-{tag}.json"), "w") as f:
            json.dump(px, f)
        _log(f"wire {d.label} {tag}: {len(px)} px, lit {lit(px)}, first {px[:2]}")
        return px

    def step(name: str, fail: str | None, **detail) -> dict:
        s = {"name": name, "fail": fail, **detail}
        steps.append(s)
        _log(
            f"{name}: {'PASS' if not fail else 'FAIL ' + fail} {json.dumps(detail, default=str)[:900]}"
        )
        return s

    def info(d: TimeDut) -> dict:
        m = d.mark()
        d.send("MESH INFO")
        try:
            d.wait_raw(r"\[mesh\] infoend", 8.0, m)
        except TimeoutError:
            return {}
        return membership(d.since(m))

    def wait_info(d: TimeDut, cond, timeout: float) -> dict:
        end = time.monotonic() + timeout
        m: dict = {}
        while time.monotonic() < end:
            m = info(d)
            if cond(m):
                return m
            time.sleep(1.0)
        return m

    with ExitStack() as stack:
        # One rig's DUTs, all or none (mesh_gang: no split rigs, no deadlock in CI).
        for i, r in enumerate(acquire_gang(stack, args.units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, LABELS[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        a, b = duts
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("[mesh_lone_gateway] the rig serves no AP")
        ssid, psk = wifi

        for d in duts:
            boot = _flash(d.res, bundle, d.label)
            for _ in range(2):
                if ble_advertising(boot):
                    break
                _log(f"{d.label}: app silent after flash; resetting")
                pr = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                boot = (pr.stdout or "") + (pr.stderr or "")
            with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                f.write(boot)
            if not ble_advertising(boot):
                raise SystemExit(f"[mesh_lone_gateway] {d.label}: app never came up")
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)

        fwd: dict[str, ExitStack] = {}

        def lease(d: TimeDut, since: int) -> None:
            d.ip = _wait_lease(d, since, args.lease_timeout)
            if d.label in fwd:
                fwd.pop(d.label).close()
            es = ExitStack()
            port = es.enter_context(d.res.forward(d.ip, 443))
            fwd[d.label] = es
            stack.callback(es.close)
            d.url = f"wss://localhost:{port}/ws"
            _log(f"{d.label} ({d.res._unit}) leased {d.ip} (wss {d.url})")

        def stop_bridge(d: TimeDut) -> None:
            if d.proc:
                try:
                    d.proc.stdin.close()  # type: ignore[union-attr]
                    d.proc.wait(timeout=10)
                except Exception:  # noqa: BLE001
                    d.proc.kill()
            d.proc = None

        for d in duts:
            m = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            lease(d, m)
        for d in duts:
            asyncio.run(_load_effect(d.url, fx["tint"], args.leds))
        time.sleep(args.settle)
        record["units"] = {d.label: {"unit": d.res._unit, "ip": d.ip} for d in duts}
        site, akey = tool.new["site_secret"], tool.new["admin_key"]
        st: dict = {}

        async def unlock(d: TimeDut) -> tuple[Gw, dict]:
            # A new connection opens a new gateway session (as the phone opening the lamp).
            session = secrets.randbits(31) | 1
            gw = Gw(await _hello(d.url))
            _, msg = await gw.request({"type": "get_mesh"})
            s = msg.get("state") or {}
            g = tool.grant(
                session,
                int(s["node"]),
                _unb64(s.get("deviceKey")),
                int(s.get("meshS", 0)) + 12 * 3600,
            )
            _, rep = await gw.request(admin_msg("unlock", grant=base64.b64encode(g).decode()))
            if admin_refusal(rep):
                raise RuntimeError(f"unlock refused: {admin_refusal(rep)}")
            return gw, s

        async def flow() -> None:
            # -- form ------------------------------------------------------------------
            for d in duts:
                gw = Gw(await _hello(d.url))
                _, rep = await gw.request(
                    admin_msg(
                        "provision",
                        mesh_id=tool.mesh_id,
                        site_secret=_b64(site),
                        admin_key=_b64(akey),
                    )
                )
                await gw.close()
                if admin_refusal(rep):
                    step("form", f"{d.label} provision refused: {admin_refusal(rep)}")
                    return
            phases = {
                d.label: wait_info(d, lambda m: m.get("phase") == "member", args.form_timeout).get(
                    "phase"
                )
                for d in duts
            }
            if any(p != "member" for p in phases.values()):
                step("form", f"not both members: {phases}")
                return
            # b must be in a's mesh view before it goes dark, or "alone" proves nothing.
            # (MeshState.members lists the other members: a itself is not in it.)
            gw, s = await unlock(a)
            end = time.monotonic() + args.form_timeout
            while time.monotonic() < end and not s.get("members"):
                await asyncio.sleep(1.0)
                _, msg = await gw.request({"type": "get_mesh"})
                s = msg.get("state") or {}
            await gw.close()
            seen_b = bool(s.get("members"))
            step(
                "form",
                None if seen_b else f"b not in a's view: members {s.get('members')}",
                members=[x.get("node") for x in s.get("members", [])],
            )
            if not seen_b:
                return

            # -- off -------------------------------------------------------------------
            stop_bridge(b)
            park = (
                f"--chip esp32c6 --port /dev/ttyACM0 --before {b.res.esptool_before}"
                " --after no_reset chip_id"
            )
            pr = b.res.ssh(
                f"esptool.py {park} || esptool {park}",
                capture=True,
                timeout=90,
            )
            out = (pr.stdout or "") + (pr.stderr or "")
            with open(os.path.join(args.out, "off-b.log"), "w") as f:
                f.write(out)
            parked = pr.returncode == 0 and "Staying in bootloader" in out
            st["parked"] = parked
            step("off", None if parked else f"b not parked rc={pr.returncode}: {out[-300:]}")
            if not parked:
                return
            # Long enough for a to stop hearing b (it shows as offline in a's view).
            await asyncio.sleep(args.off_settle)

            # -- lone ------------------------------------------------------------------
            gw, s = await unlock(a)
            record["lone_state"] = {
                "members": s.get("members"),
            }
            marks = a.mark()
            op = 0x7000

            async def change(name: str, inner: dict, check) -> list | None:
                nonlocal op
                op += 1
                r = await send_change(gw, inner, op, args.change_settle)
                px = await asyncio.to_thread(wire, a, name)
                fail = r["refused"] and f"refused {r['refused']}"
                if not fail:
                    fail = check(px)
                step(
                    name,
                    fail,
                    replies=r["replies"],
                    result=r["result"],
                    raw=r["raw"],
                    lit=lit(px),
                    level=[level(px, i) for i in range(3)],
                )
                return px

            seen: list[tuple[int, ...]] = []

            def new_primary(px: list) -> str | None:
                # One byte position lit, and not one an earlier probe effect lit.
                got = lit(px)
                if len(got) != 1 or got in seen:
                    return f"lit {got} (earlier effects lit {seen})"
                seen.append(got)
                return check_effect(px, got)

            await change("effect_red", submit("loneRed", fx["red"]), new_primary)
            await change("effect_green", submit("loneGreen", fx["green"]), new_primary)
            red_pos = seen[0] if seen else (-1,)
            green_pos = seen[1] if len(seen) > 1 else (-1,)
            # set_effect activates what a deck already holds (the firmware keeps no library
            # by id): the app's and bridge's crossfade / rollback path. Park red on deck B
            # (green stays on the wire), activate it and cut to B, then cut back to A.
            parked = submit("loneRed", fx["red"])
            parked.update(deck=1, activate=False)
            await change("park_b", parked, lambda px: check_effect(px, green_pos))
            op += 1
            r = await send_change(
                gw, {"type": "set_effect", "effect_id": "loneRed", "deck": 1}, op, 0.5
            )
            await change(
                "set_effect_b",
                {"type": "set_crossfade", "position": 1.0},
                lambda px: (r["refused"] and f"set_effect refused {r['refused']}")
                or check_effect(px, red_pos),
            )
            await change(
                "crossfade_a",
                {"type": "set_crossfade", "position": 0.0},
                lambda px: check_effect(px, green_pos),
            )
            blue = await change("effect_blue", submit("loneBlue", fx["blue"]), new_primary)
            bpos = seen[2][0] if len(seen) > 2 else 2
            # Brightness first, at full gain: after the colour LUT, gain 0.3 leaves the probe
            # at ~9/255, and 0.35 brightness on top of that drops under the "lit" threshold.
            down = await change(
                "brightness_down",
                {"type": "set_brightness", "brightness": 0.35},
                lambda px: check_scaled(blue or [], px, bpos, 0.35),
            )
            up = await change(
                "brightness_up",
                {"type": "set_brightness", "brightness": 1.0},
                lambda px: check_scaled(down or [], px, bpos, 1 / 0.35),
            )
            await change(
                "slider",
                {"type": "set_uniforms", "values": [{"slot": 0, "value": [0.3]}], "commit": True},
                lambda px: check_scaled(up or [], px, bpos, 0.3),
            )
            record["lone_gw_lines"] = [t for t in a.since(marks) if "[mesh]" in t][-60:]

            # -- back ------------------------------------------------------------------
            pr = b.res.ssh("hitl-monitor --reset --seconds 20", capture=True, timeout=120)
            st["parked"] = False
            boot_text = (pr.stdout or "") + (pr.stderr or "")
            with open(os.path.join(args.out, "back-b.log"), "w") as f:
                f.write(boot_text)
            m0 = b.mark()
            t0 = time.monotonic()
            b.start(args.bridge_seconds)
            b.send(f"PROV {ssid} {psk}", secret=True)
            lease(b, m0)
            # Caught up = b's wire shows a's effect at a's slider level.
            want_a = await asyncio.to_thread(wire, a, "back_a")
            caught = None
            last: list = []
            end = time.monotonic() + args.catchup_timeout
            while time.monotonic() < end:
                last = await asyncio.to_thread(wire, b, "back_b")
                if lit(last) == lit(want_a) and abs(level(last, bpos) - level(want_a, bpos)) <= max(
                    12, 0.25 * level(want_a, bpos)
                ):
                    caught = round(time.monotonic() - t0, 1)
                    break
                await asyncio.sleep(5.0)
            step(
                "catch_up",
                (
                    None
                    if caught is not None
                    else f"b shows lit {lit(last)} level "
                    f"{level(last, bpos) if last else None}, a shows lit {lit(want_a)} level "
                    f"{level(want_a, bpos)}"
                ),
                seconds=caught,
                scene=[t for t in b.since(m0) if "[mesh] scene" in t][-6:],
            )
            # The next change reaches both: the phone's session stays open; b joins it when
            # it hears it (`session synced`), then gain 0.3 -> 0.8 on both wires, with b's
            # member result OK.
            end = time.monotonic() + args.sync_timeout
            while time.monotonic() < end:
                if any("[mesh] session synced" in t for t in b.since(m0)):
                    break
                await asyncio.sleep(1.0)
            before = {d.label: await asyncio.to_thread(wire, d, "next_before") for d in duts}
            op += 1
            r = await send_change(
                gw,
                {"type": "set_uniforms", "values": [{"slot": 0, "value": [0.8]}], "commit": True},
                op,
                args.change_settle,
            )
            after = {d.label: await asyncio.to_thread(wire, d, "next_after") for d in duts}
            fails = []
            if r["refused"]:
                fails.append(f"refused {r['refused']}")
            if not r["result"] or any(v != "MESH_MEMBER_OK" for v in r["result"].values()):
                fails.append(f"members {r['result']}")
            for d in duts:
                f = check_scaled(before[d.label], after[d.label], bpos, 0.8 / 0.3)
                if f:
                    fails.append(f"{d.label}: {f}")
            step(
                "next_change_both",
                "; ".join(fails) or None,
                replies=r["replies"],
                result=r["result"],
            )
            await gw.close()

        try:
            asyncio.run(flow())
        except Exception as e:  # noqa: BLE001
            step("run", repr(e))
        finally:
            left = {}
            if st.get("parked"):  # never leave b in the bootloader
                b.res.ssh("hitl-monitor --reset --seconds 5", capture=True, timeout=60)
            for d in duts:
                try:
                    if not d.alive():
                        d.proc = None
                        d.start(args.bridge_seconds)
                    left[d.label] = d.cmd("MESH LEAVE", "ok", 6.0) is not None
                    time.sleep(1.5)
                except Exception as e:  # noqa: BLE001
                    left[d.label] = repr(e)
            record["leave"] = left

        resets = {d.label: sum(1 for t in d.since(0) if is_reset(t)) for d in duts}
        ok, why = verdict(steps)
        # b's reset is the test's own (back); any other reset is a crash.
        if resets.get("a"):
            ok, why = False, why + [f"a reset {resets['a']}x"]
        record.update(
            {
                "steps": steps,
                "resets": resets,
                "verdict": {"pass": ok, "reasons": why},
                "elapsed_s": round(time.time() - t_start),
            }
        )
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = ["# mesh_lone_gateway", "", f"verdict: {'PASS' if ok else 'FAIL'} {why}", ""]
        for s in steps:
            lines.append(
                f"- {s['name']}: {'PASS' if not s['fail'] else 'FAIL ' + s['fail']}"
                f"{' lit=' + str(s['lit']) if 'lit' in s else ''}"
                f"{' level=' + str(s['level']) if 'level' in s else ''}"
                f"{' replies=' + str(s['replies']) if 'replies' in s else ''}"
            )
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        if not ok:
            for d in duts:
                _log(f"serial log ({d.label}, {d.res._unit}): {d.log.name}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_lone_gateway"))
    ap.add_argument(
        "--units",
        nargs=2,
        default=["c6-003f08", "c6-fa0324"],
        help="2 C6 units the rig's logic analyzer taps (a = the lamp, b = the other fixture)",
    )
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    for name in ("red", "green", "blue", "tint"):
        fxb = "meshTint" if name == "tint" else f"lone{name.capitalize()}"
        ap.add_argument(
            f"--fxb-{name}",
            default=os.environ.get(
                f"MESH_FXB_{name.upper()}_RUNFILE", f"_main/pi/hitl/harness/{fxb}.fxb"
            ),
        )
    ap.add_argument("--leds", type=int, default=16)
    ap.add_argument("--samples", type=int, default=0, help="analyzer samples (0 = default)")
    ap.add_argument("--change-settle", type=float, default=2.5)
    ap.add_argument("--off-settle", type=float, default=35.0)
    ap.add_argument("--form-timeout", type=float, default=40.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--catchup-timeout", type=float, default=90.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3000.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_lone_gateway")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
