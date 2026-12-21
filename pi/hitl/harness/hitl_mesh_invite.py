"""Mesh invitations on hardware (docs/design/mesh-discovery-invite.md §13): a lamp in no mesh
is discovered by the mesh and joins on the owner's invite, delivered by the mesh (not the
phone); a foreign mesh cannot adopt a member; the gateway's control link is unaffected.

Three C6s on one rig (`:esp32c6_netstack_meshdev`; the dev console's `MESH FORGE INV` /
`FORGE WINDOW` stand in for a foreign mesh's member and for time passing), all on the rig AP
(T1b is the on-channel case: T1/T4-T6 need the BLE link leg). The admin side is
//firmware/mesh:mesh_admin_tool; everything reaches the gateway over wss as the app's
`mesh_admin`:

  form       a and b form a closed mesh (site secret), a is unlocked with a grant
  nearby     c (no mesh, pairing window open) shows up in a's MeshState.nearby with the key
             hash and nonce an invite names
  t3         control RTT on a's wss (time_sync_ping at 20 Hz), quiet (BLE scans capped to 0,
             Nearby off) vs busy (members scanning, Nearby watched, an invite in flight), in
             interleaved blocks so the shared AP's own hiccups (a TCP retransmission timeout)
             land on both: p50 within 2 ms, the median block p99 within 10 ms, no drops.
             Timed at the rig: a's wss runs through rig_record_relay.py in a's reservation
             container, which stamps each ping and pong record on the rig's clock, so the
             runner's ssh tunnel (+100..+210 ms tails on a hosted runner, quiet and busy
             alike) is not in the comparison; the runner's own timings are kept as `tunnel`.
             --t3-inject-stall-ms N holds a's loopTask N ms every second in busy blocks only
             (fault injection: the gate must fail)
  invite    (T1b) the owner signs an invite for c; the members that hear c deliver it; c joins
             by itself, then answers mesh_send
  foreign    (T2) a second admin's mesh F invites c (now in A): refused as foreign, c stays
  held       (T2) c leaves; with its pairing window closed, A's invite is held, not taken;
             MESH CONFIRM (the touch) lets it in. With --touch, a simulated touch on c's
             bound touch sensor (the TTP223 driver, GPIO pull flipped as in lamp_power)
             confirms it instead, and the lamp's power does not toggle

With --ble, c is a Bluetooth-only lamp (`MESH AIR off` from boot, `MESH IP off`: it hears
and sends nothing on Wi-Fi, though it stays on the AP for its console's effect load), and the
run checks the BLE leg instead (design §13):

  nearby     (T1) c is listed with its key hash via Bluetooth, read over b's discovery link
  invite     (T1, T6) the invite reaches c over a link from b (the gateway cannot hear c); c
             joins over it
  control    (T4) mesh_send set_brightness from the gateway: c answers 8/8 over the link
  topology   (T4) the gateway's MeshState shows c's Bluetooth link
  effect     mesh_send{submit_effect meshStorm} through the gateway with control every
             300 ms meanwhile: c applies it within 2 s of the share, every control reaches
             c, and neither b nor c drops a time or control frame on the link
  time       (T5) c's mesh time against a's at the rig AP's beacons: p95 <= 5 ms

The effect keeps running throughout; every DUT's serial log is under --out. Writes
results.json + results.md; exit 0 iff mesh_invite_core.verdict passes.

    bazel run //pi/hitl/harness:mesh_invite -- --server http://<rig>:8087 \\
        --units c6-123170 c6-711130 c6-711f48 --out /tmp/mesh_invite
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack

from hitl_mesh_apply_at_skew import TimeDut, _hello
from hitl_mesh_gateway import Gw, _dec, _enc, mesh_send
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_apply_at_skew_core import agreement, ap_pairs
from mesh_gang import acquire_gang
from mesh_invite_core import (
    CAMP_RE,
    VIA_BLE,
    ble_links,
    camp_channel,
    camp_home,
    drops_delta,
    forge_parts,
    inv_stats,
    invitable,
    joined_ap,
    mesh_info,
    near_rtts,
    nearby_entry,
    rtt_summary,
    stat_delta,
    t3_summary,
    verdict,
    verdict_ble,
    verdict_camp,
    verdict_member_ota,
    verdict_member_ota_multihop,
)
from mesh_join_admin_core import admin_error, member_status, membership
from mesh_smoke_core import is_reset, render
from provision import ble_advertising
from rig_relay import RigRelay

_HERE = os.path.dirname(os.path.abspath(__file__))
LABELS = "abc"
TOUCH_GPIO = 2  # as lamp_power: a free pin whose pull the firmware flips (sim_gpio)
BRIGHT = (
    {"type": "set_brightness", "brightness": 0.55},
    {"type": "set_brightness", "brightness": 0.45},
)


def _log(msg: str) -> None:
    print(f"[mesh_invite] {msg}", flush=True)


def _b64(h: str | bytes) -> str:
    return base64.b64encode(bytes.fromhex(h) if isinstance(h, str) else h).decode("ascii")


def _unb64(s: str | None) -> bytes:
    return base64.b64decode(s) if s else b""


def client_frame(arm: str, **body) -> bytes:
    """An encoded ClientMessage for the member's loader (through the tunnel)."""
    return _enc({"type": arm, **body})


def admin_msg(op: str, **body) -> dict:
    return {"type": "mesh_admin", op: body}


class Tool:
    """mesh_admin_tool with this run's throwaway admin secret."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.new = self._run("new")
        self.mesh_id = int(self.new["mesh_id"], 16)

    def _run(self, *argv: str) -> dict:
        p = subprocess.run([self.path, *argv], capture_output=True, text=True, timeout=30)
        if p.returncode != 0:
            raise RuntimeError(f"mesh_admin_tool {argv[0]}: {p.stderr.strip()}")
        return json.loads(p.stdout)

    def grant(self, session: int, node: int, device_key: bytes, not_after: int) -> bytes:
        g = self._run(
            "grant",
            self.new["admin_secret"],
            self.new["mesh_id"],
            str(session),
            f"{node:04x}",
            device_key.hex(),
            str(not_after),
        )
        return bytes.fromhex(g["grant"])

    def invite(self, channel: int, mode: str, node: int, key_hash: str, nonce: int) -> dict:
        return self._run(
            "invite",
            self.new["admin_secret"],
            self.new["mesh_id"],
            str(channel),
            mode,
            f"{node:04x}",
            key_hash,
            str(nonce),
            "0",
        )


def compile_src(fx_compile: str, src: str) -> bytes:
    with tempfile.TemporaryDirectory() as d:
        sp, op = os.path.join(d, "e.fx"), os.path.join(d, "e.fxb")
        with open(sp, "w") as f:
            f.write(src)
        subprocess.run([fx_compile, sp, op], check=True)
        with open(op, "rb") as f:
            return f.read()


def touch_driver_src(path: str, gpio: int) -> str:
    """The canonical TTP223 driver (GPIO 3) retargeted to `gpio` (as hitl_lamp_power)."""
    with open(path) as f:
        src = f.read()
    return src.replace("gpio_mode(3,", f"gpio_mode({gpio},").replace(
        "gpio_read(3)", f"gpio_read({gpio})"
    )


def forge_invite(d, frame_hex: str) -> None:
    for line in forge_parts(frame_hex):
        d.cmd(line, "ok", 5.0)


def _mode_name(mode) -> str:
    if mode in (2, "MESH_MODE_OPEN"):
        return "open"
    if mode in (1, "MESH_MODE_LOCKED"):
        return "locked"
    return "closed"


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    tool_path = _runfile(args.tool)
    tool = Tool(tool_path)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    with open(_runfile(args.storm), "rb") as fh:
        storm = fh.read()
    shipped = [os.path.join(_HERE, n) for n in ("mesh_serial_bridge.py", "rig_record_relay.py")]
    record: dict = {"args": dict(vars(args)), "units": {}, "mesh_id": tool.new["mesh_id"]}
    phases: dict[str, dict] = {}
    errors: dict[str, str] = {}
    duts: list[TimeDut] = []

    async def phase(name: str, fn) -> None:
        """One phase, in the run's single event loop (the gateway's wss lives across them)."""
        t0 = time.monotonic()
        marks = {d.label: d.mark() for d in duts}
        p = phases.setdefault(name, {})
        try:
            await fn(p)
        except Exception as e:  # noqa: BLE001 — recorded, judged by verdict()
            errors[name] = repr(e)
            _log(f"{name}: FAILED {e!r}")
        p["seconds"] = round(time.monotonic() - t0, 1)
        p["render"] = {d.label: render(d.since(marks[d.label])) for d in duts}
        _log(f"{name}: {json.dumps(p, default=str)[:1500]}")

    def info(d: TimeDut) -> tuple[dict, dict, dict]:
        """(membership, [mesh] info, [inv]) from one MESH INFO."""
        for attempt in (1, 2):
            m = d.mark()
            d.send("MESH INFO")
            try:
                d.wait_raw(r"\[mesh\] infoend", 8.0, m)
                lines = d.since(m)
                return membership(lines), mesh_info(lines), inv_stats(lines)
            except TimeoutError:
                if attempt == 2:
                    return {}, {}, {}
        return {}, {}, {}

    with ExitStack() as stack:
        units = args.units or [None] * 3
        for i, r in enumerate(acquire_gang(stack, units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, LABELS[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        a, b, c = duts

        def air_off(d: TimeDut) -> None:
            """c as a Bluetooth-only lamp (re-applied: a new mesh block starts with the air on).
            The air goes off before discovery starts: a hello heard on Wi-Fi first would
            give the members c's key hash (and an air path) the BLE leg should provide."""
            try:
                d.cmd("MESH AIR off", "ok", 5.0)
                d.cmd("MESH IP off", "ok", 5.0)
            except TimeoutError as e:  # the mesh not up yet: applied again later
                _log(f"{d.label}: MESH AIR off not taken yet ({e!r})")
            d.send("MESH DISCOVER on")
            time.sleep(1.0)

        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("[mesh_invite] the rig serves no AP")
        ssid, psk = wifi

        # ---- flash (littlefs erased: no mesh state) + boot + the rig AP + the effect -------
        boot: dict[str, str] = {}

        def flash(d: TimeDut) -> None:
            boot[d.label] = _flash(d.res, bundle, d.label)

        ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        for d in duts:
            if d.label not in boot:
                raise SystemExit(f"[mesh_invite] {d.label}: flash did not complete")
            if not ble_advertising(boot[d.label]):
                p = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                boot[d.label] = (p.stdout or "") + (p.stderr or "")
            with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                f.write(boot[d.label])
            if not ble_advertising(boot[d.label]):
                raise SystemExit(f"[mesh_invite] {d.label}: app never came up")
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)
            if args.ble and d is c:
                air_off(d)

        fwd: dict[str, ExitStack] = {}
        relay: dict[str, RigRelay] = {}

        def lease(d: TimeDut, since: int) -> None:
            d.ip = _wait_lease(d, since, args.lease_timeout)
            if d.label in fwd:
                fwd.pop(d.label).close()
            es = ExitStack()
            if d is a:
                # The gateway's wss goes through a relay in a's reservation container, which
                # stamps every TLS record on the rig's clock: T3 times control there, not
                # across the runner's tunnel (rig_record_relay.py).
                if "a" in relay:
                    relay.pop("a").close()
                relay["a"] = RigRelay(d.res, f"{d.ip}:443", args.bridge_seconds)
                es.callback(relay["a"].close)
                port = es.enter_context(d.res.forward("127.0.0.1", relay["a"].port))
            else:
                port = es.enter_context(d.res.forward(d.ip, 443))
            fwd[d.label] = es
            stack.callback(es.close)
            d.url = f"wss://localhost:{port}/ws"
            _log(f"{d.label} ({d.res._unit}) leased {d.ip}")

        for d in duts:
            m = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            lease(d, m)
            if args.ble and d is c:
                air_off(d)
        for d in duts:
            asyncio.run(_load_effect(d.url, fxb, args.leds))
            if not d.alive():  # resized its LED buffers: a reboot before any mesh state
                m0 = d.mark()
                d.proc = None
                d.start(args.bridge_seconds)
                d.send(f"PROV {ssid} {psk}", secret=True)
                lease(d, m0)
                if args.ble and d is c:
                    air_off(d)
        time.sleep(args.settle)
        record["units"] = {d.label: {"unit": d.res._unit, "ip": d.ip} for d in duts}
        start = {d.label: d.mark() for d in duts}
        st: dict = {"session": secrets.randbits(31) | 1}

        async def get_state(gw: Gw, topology: bool = False) -> dict:
            req = {"type": "get_mesh", "topology": True} if topology else {"type": "get_mesh"}
            _, msg = await gw.request(req)
            return msg.get("state") or {}

        def node_of(d: TimeDut) -> int:
            return int(mesh_info_of(d).get("id", 0))

        def mesh_info_of(d: TimeDut) -> dict:
            return info(d)[1]

        # ---- form + unlock --------------------------------------------------------------
        async def form(p: dict) -> None:
            for d in (a, b):
                gw = Gw(await _hello(d.url))
                _, rep = await gw.request(
                    admin_msg(
                        "provision",
                        mesh_id=tool.mesh_id,
                        site_secret=_b64(tool.new["site_secret"]),
                        admin_key=_b64(tool.new["admin_key"]),
                    )
                )
                p[f"{d.label}_error"] = admin_error(rep)
                await gw.close()
            end = time.monotonic() + args.form_timeout
            while time.monotonic() < end:
                ma, mb = info(a)[0], info(b)[0]
                if ma.get("phase") == mb.get("phase") == "member":
                    break
                await asyncio.sleep(1.0)
            st["ids"] = {d.label: node_of(d) for d in duts}
            gw = Gw(await _hello(a.url))
            st["gw"] = gw
            s = {}
            while time.monotonic() < end + args.form_timeout:
                s = await get_state(gw)
                if st["ids"]["b"] in {int(x.get("node", 0)) for x in s.get("members", [])}:
                    break
                await asyncio.sleep(1.0)
            g = tool.grant(
                st["session"],
                int(s.get("node", 0)),
                _unb64(s.get("deviceKey")),
                int(s.get("meshS", 0)) + 3600,
            )
            _, rep = await gw.request(admin_msg("unlock", grant=base64.b64encode(g).decode()))
            p["unlock_error"] = admin_error(rep)
            st["state"] = await get_state(gw)
            p["formed"] = (
                p.get("a_error") == p.get("b_error") == "MESH_ADMIN_OK"
                and p["unlock_error"] in ("MESH_ADMIN_OK", None)
                and st["ids"]["b"]
                in {int(x.get("node", 0)) for x in st["state"].get("members", [])}
            )
            p["ids"] = {k: f"{v:04x}" for k, v in st["ids"].items()}

        def gw_rto() -> int:
            """The gateway's TCP retransmission timeouts so far (its last `[net]` line)."""
            for _, line in reversed(list(a.lines)):
                if "[net] t=" in line and (m := re.search(r" rto=(\d+)", line)):
                    return int(m.group(1))
            return 0

        async def stall_injector(ms: int, every: float) -> None:
            """Fault injection for proving the gate (--t3-inject-stall-ms): hold a's
            loopTask `ms` every `every` s, as a busy-only slowdown of control would."""
            while True:
                a.send(f"STALL {ms}")
                await asyncio.sleep(every)

        async def rtt_block(n: int, cond: str) -> dict:
            gw: Gw = st["gw"]
            samples, drops, busy = [], 0, 0
            r0 = gw_rto()
            rl = relay["a"]
            k0 = rl.mark()
            inj = None
            if cond == "busy" and args.t3_inject_stall_ms > 0:
                inj = asyncio.create_task(
                    stall_injector(args.t3_inject_stall_ms, args.t3_inject_every_s)
                )
            for _ in range(n):
                t0 = time.monotonic()
                try:
                    dt, rep = await gw.request(
                        {"type": "time_sync_ping", "t0": time.time() * 1000.0}, 2.0
                    )
                    samples.append(dt * 1000.0)
                    busy += "BUSY" in json.dumps(rep)
                except asyncio.TimeoutError:
                    drops += 1
                await asyncio.sleep(max(0.0, 0.05 - (time.monotonic() - t0)))
            if inj is not None:
                inj.cancel()
            await asyncio.sleep(1.0)  # the last records' lines are on their way from the rig
            near = near_rtts(rl.since(k0))
            await asyncio.sleep(4.5)  # the next [net] line (every 5 s) covers the block
            ns = near["samples_ms"]
            return {
                **rtt_summary(ns, drops, busy),
                "samples": [round(x, 2) for x in ns],
                "at_us": near["at_us"],
                "unpaired": near["unpaired"],
                "rec_len": [near["up_len"], near["down_len"]],
                "tunnel": {
                    **rtt_summary(samples, drops, busy),
                    "samples": [round(x, 2) for x in samples],
                },
                "rto": gw_rto() - r0,
            }

        # ---- Nearby: c (no mesh, window open) listed by the gateway -----------------------
        async def wait_listed(p: dict, timeout: float, via: int | None = None) -> dict | None:
            gw: Gw = st["gw"]
            _, rep = await gw.request(admin_msg("nearby", on=True))
            p["watch_error"] = admin_error(rep)
            t0, e, s = time.monotonic(), None, {}
            while time.monotonic() - t0 < timeout:
                s = await get_state(gw)
                e = nearby_entry(s, st["ids"]["c"])
                if invitable(e) and (via is None or e["via"] == via):
                    p["listed_s"] = round(time.monotonic() - t0, 1)
                    p["nearby_meshes"] = s.get("nearbyMeshes", [])
                    break
                await asyncio.sleep(2.0)
            p["entry"] = e
            if not invitable(e):
                # What the gateway listed instead (node, rssi, heard by, key?), and every
                # lamp's discovery counters ([disc]: hellos sent/heard) and invite counters
                # ([inv]) in its serial log: did c's hellos go out, and who heard them?
                p["nearby_listed"] = [
                    {
                        "node": f"{int(x.get('node', 0)):04x}",
                        "rssi": int(x.get("rssi", 0)),
                        "by": f"{int(x.get('heardBy', x.get('heard_by', 0))):04x}",
                        "key": bool(x.get("keyHash") or x.get("key_hash")),
                        "age": int(x.get("age", x.get("ageS", 0)) or 0),
                    }
                    for x in (s.get("nearby", []) or [])
                ]
                for d in duts:
                    d.send("MESH INFO")
                    d.send("MESH NB")
                await asyncio.sleep(2.0)
            return e

        async def nearby(p: dict) -> None:
            for d in duts:
                d.cmd("MESH SCAN auto", "ok", 5.0)
            c.send("MESH DISCOVER on")
            if args.ble:
                air_off(c)
            if (
                not args.member_ota
            ):  # the release-like image has no forge hooks (D-911: no window needed)
                c.cmd(f"MESH FORGE WINDOW {args.window_ms}", "ok", 5.0)
            e = await wait_listed(p, args.listed_timeout, VIA_BLE if args.ble else None)
            p["listed"] = e is not None
            p["invitable"] = invitable(e) and bool(e and e["invitable"])
            st["c_entry"] = e

        async def t3(p: dict) -> None:
            gw: Gw = st["gw"]
            mode, ch = _mode_name(st["state"].get("mode")), int(st["state"].get("channel", 0))
            blocks: dict[str, list[dict]] = {"quiet": [], "busy": []}
            n = max(10, args.rtt_n // args.t3_blocks)
            for i in range(args.t3_blocks):
                for cond in ("quiet", "busy") if i % 2 == 0 else ("busy", "quiet"):
                    if cond == "quiet":
                        await gw.request(admin_msg("nearby", on=False))
                        for d in duts:
                            d.cmd("MESH SCAN 0", "ok", 5.0)
                    else:
                        for d in duts:
                            d.cmd("MESH SCAN auto", "ok", 5.0)
                        # Nearby watched (members at the boosted scan), and an invite in flight
                        # (to a node nobody hears: flooded, carried, never delivered).
                        await gw.request(admin_msg("nearby", on=True))
                        kh = secrets.token_hex(8)
                        sig = tool.invite(ch, mode, 0x7A7A, kh, 1234 + i)["sig"]
                        _, rep = await gw.request(
                            admin_msg(
                                "invite",
                                node=0x7A7A,
                                key_hash=_b64(kh),
                                nonce=1234 + i,
                                not_after=0,
                                sig=_b64(sig),
                            )
                        )
                        p["decoy_error"] = admin_error(rep)
                    await asyncio.sleep(2.0)
                    blocks[cond].append(await rtt_block(n, cond))
            # quiet/busy: the round trips timed at the rig (what the gate compares); tunnel:
            # the same pings timed on the runner, across its ssh tunnel (context only: its
            # jitter is the tunnel's, in quiet and busy blocks alike).
            p["tunnel"] = {}
            for cond, bl in blocks.items():
                p[cond] = t3_summary(bl)
                p[cond].pop("samples", None)
                p["tunnel"][cond] = t3_summary([{**b["tunnel"], "rto": 0} for b in bl])
                p["tunnel"][cond].pop("samples", None)
                p["tunnel"][cond].pop("rto", None)
            # The blocks keep their samples (results.json): a p99 is a block's second-worst
            # ping, so a failing T3 needs them to tell one air stall from a shift.
            p["blocks"] = blocks

        # ---- T1b: the invite ------------------------------------------------------------
        async def invite(p: dict) -> None:
            gw: Gw = st["gw"]
            e = st["c_entry"]
            s = st["state"]
            mode, ch = _mode_name(s.get("mode")), int(s.get("channel", 0))
            p["mesh_id"] = tool.mesh_id
            before = {d.label: info(d)[2] for d in duts}
            sig = tool.invite(ch, mode, e["node"], e["key_hash"], e["nonce"])["sig"]
            mc = c.mark()
            t0 = time.monotonic()
            _, rep = await gw.request(
                admin_msg(
                    "invite",
                    node=e["node"],
                    key_hash=_b64(e["key_hash"]),
                    nonce=e["nonce"],
                    not_after=0,
                    sig=_b64(sig),
                )
            )
            p["error"] = admin_error(rep)
            joined = False
            while time.monotonic() - t0 < args.join_timeout:
                mm, mi, _ = info(c)
                if mm.get("phase") == "member" and mi.get("mesh_id") == tool.mesh_id:
                    joined = True
                    break
                await asyncio.sleep(1.0)
            p["joined"] = joined
            p["join_s"] = round(time.monotonic() - t0, 1)
            p["c_joined_line"] = any("[mesh] joined" in t for t in c.since(mc))
            after = {d.label: info(d) for d in duts}
            p["c_mesh_id"] = after["c"][1].get("mesh_id")
            p["accepted"] = stat_delta(before["c"], after["c"][2], "accepted")
            p["delivered"] = sum(stat_delta(before[x], after[x][2], "delivered") for x in "ab")
            p["delivered_by"] = {x: stat_delta(before[x], after[x][2], "delivered") for x in "ab"}
            p["heard_by"] = f"{e['heard_by']:04x}"
            p["b_id"] = f"{st['ids']['b']:04x}"
            p["a_id"] = f"{st['ids']['a']:04x}"
            p["via"] = e["via"]

        async def control(p: dict) -> None:
            gw: Gw = st["gw"]
            await asyncio.sleep(args.settle)
            sent, ok = 0, 0
            cid = st["ids"]["c"]
            # The gateway asks for results from the members on its roster: c is on it once
            # its first status arrives (a control sent before that reaches c, unawaited).
            t0, on = time.monotonic(), False
            while not on and time.monotonic() - t0 < args.join_timeout:
                members = (await get_state(gw)).get("members", []) or []
                on = any(int(m.get("node", 0)) == cid for m in members)
                if not on:
                    await asyncio.sleep(1.0)
            p["roster_s"] = round(time.monotonic() - t0, 1)
            for r in range(args.rounds):
                op = 500 + r
                t0 = time.monotonic()
                try:
                    await gw.request(mesh_send(BRIGHT[r % 2], op, timeout_ms=3000))
                except asyncio.TimeoutError:
                    # camp-r2: the gateway's TX stopped completing mid-phase (RX still fine).
                    # Its radio and mesh state now, before anything else moves.
                    p["timeout_op"] = op
                    for d in (a, b, c):
                        d.send("MESH INFO")
                        d.send("MESH STATS")
                    await asyncio.sleep(3.0)
                    raise
                res = await gw.result(op, 6.0)
                sent += 1
                ok += member_status(res[1] if res else None).get(cid) == "MESH_MEMBER_OK"
                await asyncio.sleep(max(0.0, 1.2 - (time.monotonic() - t0)))
            p["sent"], p["ok"] = sent, ok

        # ---- T2: a foreign mesh, and outside the pairing window -------------------------
        async def foreign(p: dict) -> None:
            e = st["c_entry"]
            f = Tool(tool_path)
            frame = f.invite(
                int(st["state"].get("channel", 0)), "closed", e["node"], e["key_hash"], e["nonce"]
            )["frame"]
            before = info(c)[2]
            forge_invite(c, frame)
            await asyncio.sleep(3.0)
            mm, mi, inv = info(c)
            p["foreign"] = stat_delta(before, inv, "foreign")
            p["stayed"] = mm.get("phase") == "member" and mi.get("mesh_id") == tool.mesh_id
            p["c_mesh_id"] = mi.get("mesh_id")

        async def bind_touch(p: dict) -> Gw:
            """c gets the touch driver and binds it as the power toggle (sim pull: released)."""
            g = Gw(await _hello(c.url))
            drv = compile_src(
                _runfile(args.fx_compile), touch_driver_src(_runfile(args.touch_driver), TOUCH_GPIO)
            )
            _, r = await g.request(
                {
                    "type": "submit_driver",
                    "fxb": base64.b64encode(drv).decode(),
                    "poll_interval_ms": 10,
                }
            )
            p["driver"] = r.get("type")
            _, r = await g.request(
                {
                    "type": "set_power_config",
                    "toggle_trigger": "touch_tap",
                    "sim_gpio": TOUCH_GPIO,
                    "sim_pull": 2,
                }
            )
            p["bound"] = r.get("toggleTrigger") == "touch_tap"
            await asyncio.sleep(2.0)  # the driver's power-up calibration
            return g

        async def touch(g: Gw) -> dict:
            """A 300 ms touch; returns the power state after it."""
            await g.request({"type": "set_power_config", "sim_gpio": TOUCH_GPIO, "sim_pull": 1})
            await asyncio.sleep(0.3)
            await g.request({"type": "set_power_config", "sim_gpio": TOUCH_GPIO, "sim_pull": 2})
            await asyncio.sleep(1.0)
            _, r = await g.request({"type": "get_power"})
            return r

        async def held(p: dict) -> None:
            # c joined by invite, so it camps (design §18: no AP): leaving the mesh brings it
            # back onto the rig AP, and the touch driver goes over its own wss after that.
            ml = c.mark()
            c.cmd("MESH LEAVE", "ok", 6.0)
            if args.touch:
                await asyncio.to_thread(lease, c, ml)
            tg = await bind_touch(p) if args.touch else None
            await asyncio.sleep(3.0)
            c.send("MESH DISCOVER on")
            await asyncio.sleep(2.0)
            c.cmd("MESH FORGE WINDOW 0", "ok", 5.0)
            e = await wait_listed(p, args.listed_timeout)
            if not invitable(e):
                raise RuntimeError("c not listed again after leaving")
            p["invitable_flag_closed"] = e["invitable"]
            s = st["state"]
            frame = tool.invite(
                int(s.get("channel", 0)),
                _mode_name(s.get("mode")),
                e["node"],
                e["key_hash"],
                e["nonce"],
            )["frame"]
            before = info(c)[2]
            forge_invite(c, frame)
            await asyncio.sleep(args.held_wait)
            mm, mi, inv = info(c)
            p["held"] = stat_delta(before, inv, "held")
            p["joined_unconfirmed"] = mm.get("phase") == "member"
            if tg is not None:
                _, before_pw = await tg.request({"type": "get_power"})
                after_pw = await touch(tg)
                p["touch_toggled"] = bool(before_pw.get("on")) != bool(after_pw.get("on"))
                p["touch_count"] = int(after_pw.get("triggerCount", 0)) - int(
                    before_pw.get("triggerCount", 0)
                )
                await tg.close()
            else:
                c.cmd("MESH CONFIRM", "ok", 5.0)
            t0 = time.monotonic()
            joined = False
            while time.monotonic() - t0 < args.join_timeout:
                mm, mi, _ = info(c)
                if mm.get("phase") == "member" and mi.get("mesh_id") == tool.mesh_id:
                    joined = True
                    break
                await asyncio.sleep(1.0)
            p["joined_confirmed"] = joined
            if not joined:
                # touch-r1: c sat in `joining` with 4.5 KB of heap; the envelope/membership
                # counters (adverts heard, join requests sent and heard) say where it stopped.
                for d in (c, a, b):
                    d.send("MESH STATS")
                    d.send("MESH NB")
                await asyncio.sleep(2.0)
            p["confirm_join_s"] = round(time.monotonic() - t0, 1)

        # ---- T4/T5: the Bluetooth-only member ----------------------------------------------
        def ble_line(d: TimeDut) -> str:
            m = d.mark()
            d.send("MESH INFO")
            try:
                d.wait_raw(r"\[mesh\] infoend", 8.0, m)
            except TimeoutError:
                return ""
            return next((t for t in d.since(m) if "[ble] " in t), "")

        async def topology(p: dict) -> None:
            gw: Gw = st["gw"]
            t0, links = time.monotonic(), []
            while time.monotonic() - t0 < args.listed_timeout:
                links = ble_links(await get_state(gw, topology=True), st["ids"]["c"])
                if links:
                    break
                await asyncio.sleep(2.0)
            p["c_ble_links"] = [f"{x:04x}" for x in links]
            p["ble"] = {d.label: ble_line(d) for d in duts}

        # ---- an effect over the BLE leg, with control meanwhile (owner: effect sends are
        # fast, control never loses to mesh traffic) ------------------------------------
        async def effect_ble(p: dict) -> None:
            gw: Gw = st["gw"]
            await asyncio.sleep(args.settle)
            before = {"b": ble_line(b), "c": ble_line(c)}
            cid = st["ids"]["c"]
            op = 0x7A02
            inner = {
                "type": "submit_effect",
                "effect_id": "blestorm",
                "fxb": base64.b64encode(storm).decode(),
                "activate": True,
                "deck": 0,
            }
            mark = c.mark()
            t0 = time.monotonic()
            _, rep = await gw.request(mesh_send(inner, op, timeout_ms=12000), 10.0)
            p["share_reply"] = rep.get("type")
            # Control every 300 ms while the effect streams to c over the link.
            ctl, sent, ok, worst = [], 0, 0, 0.0
            while time.monotonic() - t0 < args.effect_ctl_s:
                k = sent
                t1 = time.monotonic()
                await gw.request(mesh_send(BRIGHT[k % 2], 0x7A10 + k, timeout_ms=3000))
                sent += 1
                ctl.append((0x7A10 + k, t1))
                await asyncio.sleep(max(0.0, 0.3 - (time.monotonic() - t1)))
            for o, t1 in ctl:
                res = await gw.result(o, 6.0)
                good = member_status(res[1] if res else None).get(cid) == "MESH_MEMBER_OK"
                ok += good
                if good and res:
                    worst = max(worst, res[0] - t1)
            res = await gw.result(op, 20.0)
            p["share_result"] = member_status(res[1] if res else None)
            try:
                c.wait_raw(r"\[mesh\] fx applied", 15.0, mark)
            except TimeoutError:
                pass
            ts = [t for t, line in c.lines[mark:] if "[mesh] fx applied" in line]
            p["c_applied_s"] = round(ts[0] - t0, 2) if ts else None
            p["ctl_sent"], p["ctl_ok"], p["ctl_result_worst_s"] = sent, ok, round(worst, 2)
            after = {"b": ble_line(b), "c": ble_line(c)}
            p["drops"] = {x: drops_delta(before[x], after[x]) for x in "bc"}
            # The gateway's MESH INFO too (its serial log: sends, outbox, air queue), for a
            # control that never left it.
            after["a"] = ble_line(a)
            p["ble"] = after

        async def time_ble(p: dict) -> None:
            await asyncio.sleep(args.settle)
            t0 = time.monotonic()
            await asyncio.sleep(args.time_seconds)
            ag = agreement({"a": ap_pairs(a.window(t0)), "c": ap_pairs(c.window(t0))})
            p["agree"] = ag.summary()
            p["c_time"] = c.time_report()

        async def flow_ble() -> None:
            try:
                await phase("form", form)
                await phase("nearby", nearby)
                await phase("invite", invite)
                if args.ble:
                    air_off(c)  # the join may have restarted the mesh block
                await phase("control", control)
                await phase("topology", topology)
                await phase("effect", effect_ble)
                await phase("time", time_ble)
            finally:
                gw = st.get("gw")
                if gw is not None:
                    try:
                        await gw.close()
                    except Exception:  # noqa: BLE001
                        pass

        # ---- mesh-only members (design §18): c, invited, camps on the mesh channel --------
        def camp_lines(since: int) -> list[str]:
            return [t for t in c.since(since) if CAMP_RE.search(t)]

        async def camp_on(p: dict) -> None:
            """c joined by invite: it leaves the rig AP and camps; nothing joins it back."""
            m0 = st["invite_mark"]
            t0 = time.monotonic()
            while time.monotonic() - t0 < args.join_timeout and not camp_lines(m0):
                await asyncio.sleep(1.0)
            p["camp_lines"] = camp_lines(m0)[:4]
            ch = camp_channel(p["camp_lines"])
            p["camp_ch"], p["mesh_ch"] = ch, int(st["state"].get("channel", 0))
            await asyncio.sleep(args.camp_quiet_s)
            p["joins_after"] = [t for t in c.since(m0) if joined_ap(t)][:4]
            # The gateway's view still lists c. One client per lamp: a second hello to a
            # would take over st["gw"] (camp-r1: "taken over by another client").
            s = await get_state(st["gw"])
            p["c_member"] = st["ids"]["c"] in {int(x.get("node", 0)) for x in s.get("members", [])}

        async def camp_reboot(p: dict) -> None:
            """A camped member reboots: back as a camped member, never onto the saved AP."""
            m0 = c.mark()
            c.send("CLOCK RESTART")
            t0 = time.monotonic()
            back = False
            while time.monotonic() - t0 < args.join_timeout + 30:
                await asyncio.sleep(2.0)
                if any("[mesh] camp: on ch" in t for t in c.since(m0)):
                    mm, mi, _ = info(c)
                    if mm.get("phase") == "member" and mi.get("mesh_id") == tool.mesh_id:
                        back = True
                        break
            p["back_s"] = round(time.monotonic() - t0, 1)
            p["back_member"] = back
            await asyncio.sleep(args.camp_quiet_s)
            p["rebooted"] = any(is_reset(t) for t in c.since(m0))
            p["camp_lines"] = camp_lines(m0)[:4]
            p["joins_after"] = [t for t in c.since(m0) if joined_ap(t)][:4]
            # One boot prints several banner lines (ESP-ROM:, rst:0x): all of them are planned.
            st["planned_resets"] = st.get("planned_resets", 0) + sum(
                is_reset(t) for t in c.since(m0)
            )

        async def camp_sweep(p: dict) -> None:
            """c's home moved to a channel the mesh is not on: it sweeps and finds it again."""
            mesh_ch = int(st["state"].get("channel", 0))
            away = 13 if mesh_ch != 13 else 1
            m0 = c.mark()
            t0 = time.monotonic()
            c.cmd(f"MESH CAMP ch {away}", "camp", 5.0)
            found = None
            while time.monotonic() - t0 < args.sweep_timeout:
                await asyncio.sleep(0.5)
                hit = [t for t in c.since(m0) if "[mesh] camp: home ch" in t]
                if hit:
                    found = hit[0]
                    break
            p["away"], p["mesh_ch"] = away, mesh_ch
            p["found_line"] = found
            p["found_s"] = round(time.monotonic() - t0, 1) if found else None
            p["found_ch"] = camp_home(found) if found else None
            p["joins_after"] = [t for t in c.since(m0) if joined_ap(t)][:4]

        # ---- a camped member's firmware update over the mesh (design §19) -----------------
        async def tunnel_rpc(gw: Gw, node: int, frame: bytes, p: dict) -> dict:
            """One OTA message to the member's loader through the gateway's proxy; the
            loader's decoded ServerMessage."""
            lk: asyncio.Lock = st["gw_lock"]
            # Through a relay (§19.7) the gateway resends on its own (5 tries, 6 s apart):
            # wait those out, and out-wait a BUSY (an earlier message still going).
            wait_s = 40.0 if args.multihop else 10.0
            for attempt in range(4):
                async with lk:
                    _, rep = await gw.request(admin_msg("ota_tunnel", node=node, frame=_b64(frame)))
                if admin_error(rep) == "MESH_ADMIN_BUSY" and args.multihop:
                    p["tunnel_busy"] = p.get("tunnel_busy", 0) + 1
                    await asyncio.sleep(1.0)
                    continue
                if admin_error(rep) != "MESH_ADMIN_OK":
                    raise RuntimeError(f"ota_tunnel refused: {admin_error(rep)}")
                end = time.monotonic() + wait_s
                while time.monotonic() < end:
                    await asyncio.sleep(0.02)
                    async with lk:
                        _, rep = await gw.request(admin_msg("ota_tunnel", node=node))
                    a_ = rep.get("admin", {})
                    v = int(a_.get("value", 0))
                    if v == 2:
                        return _dec(_unb64(a_.get("reply")))
                    if v == 3:
                        break
                    if v == 4:
                        raise RuntimeError("the relay lost the member (tunnel unreachable)")
                p["tunnel_resends"] = p.get("tunnel_resends", 0) + 1
            raise TimeoutError("the member's loader never answered")

        async def hold_control(stop: asyncio.Event, p: dict) -> None:
            """The phone's link held at 60 Hz on the gateway (time_sync_ping, 1 s = a drop),
            and a relayed brightness to b every 0.5 s (its result counted). The same link as
            the update (the app drives both; the gateway takes one client): requests take
            turns on it."""
            g: Gw = st["gw"]
            lk: asyncio.Lock = st["gw_lock"]
            rtts, drops, busy, sent, ok = [], 0, 0, 0, 0
            ops: list[int] = []
            bid = st["ids"]["b"]
            k = 0
            try:
                while not stop.is_set():
                    t0 = time.monotonic()
                    try:
                        async with lk:
                            t1 = time.monotonic()
                            _, rep = await g.request(
                                {"type": "time_sync_ping", "t0": time.time() * 1000.0}, 1.0
                            )
                        rtts.append((time.monotonic() - t1) * 1000.0)
                        busy += "BUSY" in json.dumps(rep)
                    except asyncio.TimeoutError:
                        drops += 1
                    k += 1
                    if k % 30 == 0:
                        op = 0x6000 + k
                        async with lk:
                            _, rep = await g.request(
                                mesh_send(BRIGHT[k % 2], op, timeout_ms=3000), 1.0
                            )
                        busy += "BUSY" in json.dumps(rep)
                        sent += 1
                        ops.append(op)
                    await asyncio.sleep(max(0.0, 1 / 60 - (time.monotonic() - t0)))
                for op in ops:
                    res = await g.result(op, 3.0)
                    ok += member_status(res[1] if res else None).get(bid) == "MESH_MEMBER_OK"
            except Exception as e:  # noqa: BLE001 — the link closed: every later tick is a drop
                p["control_error"] = repr(e)
                drops += 1
            p["control"] = {
                **rtt_summary(rtts, drops, busy),
                "relayed_sent": sent,
                "relayed_ok": ok,
            }

        async def deaf(p: dict) -> None:
            """a and c drop each other's Wi-Fi frames (`MESH DEAF`): a reaches c only through
            b (§19.7). Then the gateway's neighbour entry for c lapses (LIVE 5 s) and b's
            topology, which lists c, reaches a."""
            ids = st["ids"]
            p["a"] = a.cmd(f"MESH DEAF {ids['c']:04x}", "ok", 5.0)
            p["c"] = c.cmd(f"MESH DEAF {ids['a']:04x}", "ok", 5.0)
            await asyncio.sleep(12.0)
            p["deaf"] = True

        async def member_ota(p: dict) -> None:
            gw: Gw = st["gw"]
            cid = st["ids"]["c"]
            ma = a.mark()
            with open(_runfile(args.ota_pkg), "rb") as fh:
                pkg = fh.read()
            manifest, image = pkg[:108], pkg[108:]
            version, size = struct.unpack_from("<II", manifest, 0)
            p["version"], p["size"] = version, size
            st["gw_lock"] = asyncio.Lock()
            stop = asyncio.Event()
            ctl = asyncio.create_task(hold_control(stop, p))
            try:
                await asyncio.sleep(3.0)
                mc, mb = c.mark(), b.mark()
                t0 = time.monotonic()
                async with st["gw_lock"]:
                    _, rep = await gw.request(
                        admin_msg("ota_handoff", node=cid, manifest=_b64(manifest))
                    )
                p["handoff_error"] = admin_error(rep)
                if p["handoff_error"] != "MESH_ADMIN_OK":
                    return
                if args.multihop:
                    # The gateway picked a relay, and the relay armed (its report sent the
                    # handoff); not a direct proxy.
                    try:
                        b.wait_raw(r"\[mesh\] ota relay: for .*: ready", 20.0, mb)
                        p["relay_ready"] = True
                    except TimeoutError:
                        p["relay_ready"] = False
                        return
                    finally:
                        p["relay_line"] = next(
                            (t for t in a.since(ma) if "[mesh] ota relay:" in t and "through" in t),
                            None,
                        )
                c.wait_raw(r"mesh handoff: tunnel from", 45.0 if args.multihop else 30.0, mc)
                p["handoff_s"] = round(time.monotonic() - t0, 1)
                t1 = time.monotonic()
                stt = await tunnel_rpc(
                    gw, cid, client_frame("ota_begin", manifest=_b64(manifest)), p
                )
                o = stt
                if o.get("state") == "STATE_FAILED":
                    p["begin_error"] = o.get("error")
                    return
                off, chunk = int(o.get("offset", 0)), min(
                    int(o.get("maxChunk", 4096) or 4096), 4096
                )
                while off < size:
                    end = min(off + chunk, size)
                    stt = await tunnel_rpc(
                        gw, cid, client_frame("ota_chunk", offset=off, data=_b64(image[off:end])), p
                    )
                    o = stt
                    if o.get("state") == "STATE_FAILED" and o.get("error") != "out_of_order":
                        p["chunk_error"] = o.get("error")
                        return
                    off = int(o.get("offset", off))
                p["transfer_s"] = round(time.monotonic() - t1, 1)
                stt = await tunnel_rpc(gw, cid, client_frame("ota_finish"), p)
                p["finish"] = stt.get("state")
                t2 = time.monotonic()
                healthy = False
                while time.monotonic() - t2 < 240:
                    await asyncio.sleep(2.0)
                    if any("[ota] healthy" in t for t in c.since(mc)):
                        healthy = True
                        break
                p["healthy"] = healthy
                p["boot_to_healthy_s"] = round(time.monotonic() - t2, 1)
                if args.multihop:
                    # c restarted (RAM list gone): deaf to a again, so control_after reaches
                    # c through b too.
                    c.cmd(f"MESH DEAF {st['ids']['a']:04x}", "ok", 5.0)
                mm, mi, _ = info(c)
                p["back_member"] = mm.get("phase") == "member" and mi.get("mesh_id") == tool.mesh_id
                p["camped_after"] = any("[mesh] camp: on ch" in t for t in c.since(mc))
                p["joins_after"] = [t for t in c.since(mc) if joined_ap(t)][:4]
                p["total_s"] = round(time.monotonic() - t0, 1)
            finally:
                stop.set()
                await ctl

        async def flow_member_ota() -> None:
            try:
                await phase("form", form)
                await phase("nearby", nearby)
                st["invite_mark"] = c.mark()
                await phase("invite", invite)
                await phase("camp", camp_on)
                await phase("control", control)
                if args.multihop:
                    await phase("deaf", deaf)
                await phase("member_ota", member_ota)
                await phase("control_after", control)
            finally:
                gw = st.get("gw")
                if gw is not None:
                    try:
                        await gw.close()
                    except Exception:  # noqa: BLE001
                        pass

        async def flow_camp() -> None:
            try:
                await phase("form", form)
                await phase("nearby", nearby)
                st["invite_mark"] = c.mark()
                await phase("invite", invite)
                await phase("camp", camp_on)
                await phase("control", control)
                await phase("reboot", camp_reboot)
                await phase("control_reboot", control)
                await phase("sweep", camp_sweep)
                await phase("control_sweep", control)
            finally:
                gw = st.get("gw")
                if gw is not None:
                    try:
                        await gw.close()
                    except Exception:  # noqa: BLE001
                        pass

        async def flow() -> None:
            if args.ble:
                return await flow_ble()
            if args.member_ota:
                return await flow_member_ota()
            if args.camp:
                return await flow_camp()
            try:
                await phase("form", form)
                await phase("nearby", nearby)
                await phase("t3", t3)
                await phase("invite", invite)
                await phase("control", control)
                await phase("foreign", foreign)
                await phase("held", held)
            finally:
                gw = st.get("gw")
                if gw is not None:
                    try:
                        await gw.close()
                    except Exception:  # noqa: BLE001
                        pass

        try:
            asyncio.run(flow())
        finally:
            for d in duts:
                try:
                    d.cmd("MESH DEAF clear", "ok", 5.0)
                    d.cmd("MESH SCAN auto", "ok", 5.0)
                    d.cmd("MESH AIR on", "ok", 5.0)
                    d.cmd("MESH LEAVE", "ok", 6.0)
                except Exception as e:  # noqa: BLE001
                    _log(f"{d.label}: cleanup {e!r}")

        resets = {d.label: [t for t in d.since(start[d.label]) if is_reset(t)] for d in duts}
        if args.camp:  # c's planned reboot (the reboot phase) is not a crash
            resets["c"] = resets["c"][st.get("planned_resets", 0) :]
        judge = (
            verdict_ble
            if args.ble
            else (
                verdict_member_ota_multihop
                if args.multihop
                else (
                    verdict_member_ota
                    if args.member_ota
                    else verdict_camp if args.camp else verdict
                )
            )
        )
        ok, why = judge(phases, resets, errors)
        record.update(
            {
                "phases": phases,
                "resets": resets,
                "errors": errors,
                "verdict": {"pass": ok, "reasons": why},
            }
        )
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = [
            "# mesh_invite"
            + (" --ble" if args.ble else "")
            + (" --camp" if args.camp else "")
            + (" --member-ota" if args.member_ota else "")
            + (" --multihop" if args.multihop else ""),
            "",
            f"**{'PASS' if ok else 'FAIL'}** {why}",
            "",
        ]
        for name, p in phases.items():
            q = {k: v for k, v in p.items() if k not in ("render", "nearby_meshes", "blocks")}
            lines.append(f"- **{name}**: `{json.dumps(q, default=str)}`")
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        print("\n".join(lines))
        if not ok:
            for d in duts:
                _log(f"serial log ({d.label}, {d.res._unit}): {d.log.name}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_invite"))
    ap.add_argument("--units", nargs=3, default=None, help="3 C6 unit names (a, b, c)")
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
    ap.add_argument(
        "--fxb", default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTint.fxb")
    )
    ap.add_argument(
        "--storm",
        default=os.environ.get("MESH_STORM_RUNFILE", "_main/pi/hitl/harness/meshStorm.fxb"),
        help="the effect the BLE run shares (2-4 KB)",
    )
    ap.add_argument("--effect-ctl-s", type=float, default=2.4, help="control during the share")
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=40.0)
    ap.add_argument("--listed-timeout", type=float, default=60.0)
    ap.add_argument("--join-timeout", type=float, default=30.0)
    ap.add_argument("--window-ms", type=int, default=600_000)
    ap.add_argument("--held-wait", type=float, default=8.0)
    ap.add_argument("--rtt-n", type=int, default=300, help="T3 pings per condition")
    ap.add_argument("--t3-blocks", type=int, default=3, help="T3 blocks per condition")
    ap.add_argument(
        "--t3-inject-stall-ms",
        type=int,
        default=0,
        help="fault injection: STALL a's loopTask this long in busy T3 blocks (proves the gate)",
    )
    ap.add_argument("--t3-inject-every-s", type=float, default=1.0)
    ap.add_argument("--rounds", type=int, default=8)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3000.0)
    ap.add_argument(
        "--ble", action="store_true", help="c Bluetooth-only: T1/T4/T5/T6 over the BLE leg"
    )
    ap.add_argument("--time-seconds", type=float, default=60.0, help="T5's measuring span")
    ap.add_argument(
        "--camp",
        action="store_true",
        help="mesh-only members (design §18): c camps after its invite, reboots, sweeps",
    )
    ap.add_argument("--camp-quiet-s", type=float, default=20.0, help="watch for an AP join")
    ap.add_argument(
        "--member-ota",
        action="store_true",
        help="design §19: camped c updated over the mesh while a holds 60 Hz control",
    )
    ap.add_argument(
        "--multihop",
        action="store_true",
        help="with --member-ota: a and c can't hear each other (MESH DEAF); b relays (§19.7)",
    )
    ap.add_argument("--ota-pkg", default=os.environ.get("MESH_OTA_PKG_RUNFILE", ""))
    ap.add_argument("--sweep-timeout", type=float, default=40.0)
    ap.add_argument(
        "--touch", action="store_true", help="held: a simulated touch confirms, not MESH CONFIRM"
    )
    ap.add_argument(
        "--fx-compile", default=os.environ.get("FX_COMPILE_RUNFILE", "_main/fx_compiler/fx_compile")
    )
    ap.add_argument(
        "--touch-driver",
        default=os.environ.get(
            "TOUCH_DRIVER_RUNFILE", "_main/firmware/sensor/drivers/ttp223_touch.fx"
        ),
    )
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_invite")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
