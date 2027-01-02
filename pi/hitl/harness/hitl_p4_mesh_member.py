"""A P4 + C6 mesh member keeps an effect loaded on it directly (#1416), on hardware.

Two esp32p4-c6 units of one rig, both on the candidate's USB bundle: the gateway (g) and the
member (m). Each is bound to its own reservation's serial (hitl_p4_release_gate.Gate: the
front-end MAC and name its P4 prints), reached only at its provisioned address, and every
Welcome is checked against that identity.

  setup     USB-flash both (--erase-fs), Improv onto the rig AP, a map on each
  form      mesh_admin provision (this run's mesh id, site secret, admin key: a closed mesh)
            on both; m is a member and g lists it; g's admin session unlocked with a grant
  synced    both report mesh time synced (the ordering rule needs it: scene_s 0 keeps the
            old rule)
  share     E1 through g only (mesh_send{submit_effect}): m answers OK and plays E1
  local     E2 submitted to m directly (activate + store): m plays E2
  session   a NEW app session on g (a new connection, a new grant): g queues a catch-up for m.
            m must log `catch_up=1 kept the local look` and keep playing E2
  reboot    m's P4 is reset (its C6 with it): m rejoins, is caught up, and still plays E2
            (the local load persisted across the reboot)
  newer     E3 through g: the newer mesh-wide change reaches m, which plays E3
  leave     both leave the mesh (the rig as found)

Prints one `RESULT phase=<p> verdict=PASS|FAIL|NOT_VERIFIED` per phase; exit 0 only when
every phase passes.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import secrets
import shlex
import signal
import subprocess
import sys
import time

import hitl_p4_release_gate as rg
from hitl_client import Reservation
from log_time import stamped
from mesh_join_admin_core import admin_error
from p4_eth_runtime_core import ble_address
from provision import _BLE_MAC_RE as BLE_MAC_RE
from provision import HarnessError, dut_target, ensure_booted, provision_dut

LEDS = 120
KEPT_RE = re.compile(
    r"\[mesh\] scene apply op=[0-9a-f]+ catch_up=1 kept the local look \(change_s=(\d+)\)"
)
APPLY_RE = re.compile(
    r"\[mesh\] scene apply op=[0-9a-f]+ staged=\S+ late=\S+ catch_up=(\d) skipped=(\d+) ok=(\d+)"
)


# The app's mesh messages (as //pi/hitl/harness:mesh_join_admin and :mesh_gateway send
# them; kept here so this gate needs only the harness library).
def _b64(h: str) -> str:
    return base64.b64encode(bytes.fromhex(h)).decode("ascii")


def _unb64(s: str | None) -> bytes:
    return base64.b64decode(s) if s else b""


def admin_msg(op: str, **body) -> dict:
    return {"type": "mesh_admin", op: body}


def mesh_send(inner: dict, op: int, **kw) -> dict:
    from server import proto_wire

    m = {
        "type": "mesh_send",
        "op_id": op,
        "targets": {},
        "inner": base64.b64encode(proto_wire.encode_client(inner)).decode("ascii"),
        "want_reply": True,
    }
    m.update(kw)
    return m


class Tool:
    """The admin side (//firmware/mesh:mesh_admin_tool): this run's throwaway admin secret."""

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


def effect_src(r: float, g: float, b: float) -> str:
    return f"void update() {{}}\nvec3 shade(Led led) {{ return vec3({r}, {g}, {b}); }}\n"


def log(msg: str) -> None:
    print(msg, flush=True)


PLAYER_IDENTITY_RE = re.compile(r'\[player\] identity ([0-9A-Fa-f:]{17}) / "([^"]+)"')


HELLO_RE = re.compile(r"C6 HELLO after (\d+) ms")
FX_COPY_RE = re.compile(r"\[relay\] fx copy gen=\d+ len=-?\d+ fetch_ms=(\d+) boot_ms=(\d+)")
WAITED_RE = re.compile(
    r"\[mesh\] catch-up op=[0-9a-f]+ waited_ms=(\d+) for this fixture's effect: [^\n]*"
)


# Rendering on the P4 member: its frame-timing line (fps) and effect line, timestamped by the capture.
FT_RE = re.compile(r"^\[ft\] .*?fps=(\d+)")


def render_gaps(text: str) -> tuple[int, float, int]:
    """(frame-timing lines, the longest gap between them in s, the lowest fps) in `text`."""
    ts, low = [], 1 << 30
    for t, line in stamped(text):
        if m := FT_RE.match(line):
            ts.append(t)
            low = min(low, int(m.group(1)))
    gap = max((b - a for a, b in zip(ts, ts[1:])), default=0.0)
    return len(ts), gap, (low if ts else 0)


def player_identity(text: str) -> tuple[str, str] | None:
    """A C6 player's own identity line: (MAC, name), the last one printed."""
    m = PLAYER_IDENTITY_RE.findall(text or "")
    return (m[-1][0].lower(), m[-1][1]) if m else None


class Unit(rg.Gate):
    """One unit, bound to its own reservation (the release gate's board handling): an
    esp32p4-c6 (identified by its front end) or a C6 player (by its own identity line)."""

    def __init__(self, label: str, args, device: str, sku: str, tar: str, res=None) -> None:
        ns = argparse.Namespace(**vars(args))
        ns.log_dir = os.path.join(args.log_dir, label)
        super().__init__(
            ns, res=res or Reservation(server=args.server, owner=args.owner, sku=sku, device=device)
        )
        self.label, self.sku, self.tar = label, sku, tar
        # Set before the provision request goes out, cleared once it has left: while it is set
        # the unit must not be handed back (run() makes it leave on every exit path).
        self.meshed = False
        self.n_leds, self.map_msg = 0, None

    def identity_of(self, text: str) -> tuple[str, str] | None:
        if self.sku == "esp32p4-c6":
            return rg.fe_identity(text)
        return player_identity(text)

    def console_line(self, line: str) -> str:
        """Type `line` on this reservation's own console (physical access: "MESH LEAVE" is the
        recovery when the admin key is gone). The port is opened without touching DTR/RTS
        (no reset); the capture is paused around it."""
        # Open as the capture's logger does (serial_capture: the kernel raises DTR+RTS together,
        # then RTS drops before DTR), so the board is not reset; if it was anyway, wait for its
        # link to come up before typing (a line sent while it boots is lost).
        script = (
            "import os,re,serial,time\n"
            "s=serial.Serial(os.environ['HITL_TTY'],115200,timeout=0.2)\n"
            "s.rts=False; s.dtr=False\n"
            "out=b''; end=time.time()+3\n"
            "while time.time()<end: out+=s.read(4096)\n"
            "if b'ESP-ROM' in out or b'rst:' in out:\n"
            "  end=time.time()+40\n"
            "  up=rb'C6 HELLO|front end up over SDIO|\\[player\\] identity'\n"
            "  while time.time()<end and not re.search(up, out): out+=s.read(4096)\n"
            "  end=time.time()+3\n"
            "  while time.time()<end: out+=s.read(4096)\n"
            "time.sleep(0.5)\n"
            f"for ch in {(line + chr(13) + chr(10)).encode()!r}: s.write(bytes([ch])); time.sleep(0.005)\n"
            "s.flush()\n"
            "end=time.time()+6\n"
            "while time.time()<end: out+=s.read(4096)\n"
            "s.close(); print(out.decode('utf-8','replace'))\n"
        )
        p = self.res.ssh_serialized(
            f"python3 -c {shlex.quote(script)} # $HITL_TTY", capture=True, timeout=60
        )
        return (p.stdout or "") + (p.stderr or "")

    async def flat(self, msg: dict, expect: str, timeout: float = 15.0) -> dict:
        port = await asyncio.to_thread(self.port)
        c, _ = await rg.Conn.open(port, 120, self.verify)
        try:
            return await c.call(msg, expect, timeout)
        finally:
            await c.close()

    async def mesh_state(self) -> dict:
        r = await self.flat({"type": "get_mesh"}, "mesh", 10)
        return r.get("state") or {}

    async def playing(self) -> str:
        r = await self.flat({"type": "get_effect_uniforms"}, "effect_uniforms", 10)
        return r.get("effectId") or r.get("effect_id") or ""

    def bring_up(self, ph: rg.Phase) -> None:
        flog = self.flash(ph, self.tar, "flash")
        flog = ensure_booted(self.res, flog, 60)
        if self.sku == "esp32p4-c6":
            addr = ble_address(flog)
        else:
            m = BLE_MAC_RE.search(flog)
            addr = m.group(1).lower() if m else None
        self.bind(flog if self.identity_of(flog) else self.console(60, "bind"))
        creds = self.res.wifi()
        redirect = provision_dut(self.res, creds[0], creds[1], 120, address=addr)
        self.host, _ = dut_target(redirect, "wss")
        ph.note(f"{self.label}: provisioned, bound to {self.identity}")
        self.alone()

    def alone(self) -> None:
        """Out of every mesh and not listening for one (Dut.alone, for a unit without a mesh
        console of its own: a P4 passes the lines on, and only its state answers)."""
        for line in ("MESH LEAVE", "MESH DISCOVER off"):
            self.console_line(line)
        s = asyncio.run(self.mesh_state())
        mesh_id = int(s.get("meshId") or s.get("mesh_id") or 0)
        if mesh_id:
            raise RuntimeError(f"{self.label}: bench: still in mesh {mesh_id:08x}")


class MeshGate:
    def __init__(
        self, args, units: tuple[Unit, Unit] | None = None, fx: dict | None = None
    ) -> None:
        self.args = args
        self.g, self.m = units or (
            Unit("gateway", args, args.gateway, args.gateway_sku, args.gateway_tar or args.tar),
            Unit("member", args, args.member, args.member_sku, args.member_tar or args.tar),
        )
        self.phases: list[rg.Phase] = []
        self.tool = Tool(args.mesh_admin_tool)
        self.fx = fx or {
            k: rg.compile_fx(args.fx_compile, effect_src(*c))
            for k, c in {
                "E1": (0.8, 0.1, 0.1),
                "E2": (0.1, 0.8, 0.1),
                "E3": (0.1, 0.1, 0.8),
            }.items()
        }
        self.gw_conn = None
        self.op = 700

    # --- gateway session -----------------------------------------------------------
    async def open_session(self) -> str | None:
        """A new app session on g: a new connection, get_mesh, and a grant for a new session."""
        if self.gw_conn is not None:
            await self.gw_conn.close()
        port = await asyncio.to_thread(self.g.port)
        self.gw_conn, _ = await rg.Conn.open(port, 120, self.g.verify)
        s = (await self.gw_conn.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
        session = secrets.randbits(31) | 1
        grant = self.tool.grant(
            session,
            int(s.get("node", 0)),
            _unb64(s.get("deviceKey")),
            int(s.get("meshS", 0)) + 3600,
        )
        rep = await self.gw_conn.call(
            admin_msg("unlock", grant=base64.b64encode(grant).decode()), "mesh", 15
        )
        return admin_error(rep)

    async def share(self, eid: str) -> dict:
        self.op += 1
        inner = {
            "type": "submit_effect",
            "effect_id": eid,
            "fxb": base64.b64encode(self.fx[eid]).decode(),
            "activate": True,
            "deck": 0,
        }
        rep = await self.gw_conn.call(mesh_send(inner, self.op, timeout_ms=6000), "mesh", 20)
        end = time.monotonic() + 30
        res = rep.get("result") or {}
        while int(res.get("opId", 0) or 0) != self.op and time.monotonic() < end:
            try:
                r = await self.gw_conn.call({"type": "get_mesh"}, "mesh", 5)
            except Exception:  # noqa: BLE001
                break
            res = ((r.get("state") or {}).get("lastResult")) or {}
            await asyncio.sleep(1.0)
        return res

    async def wait_play(self, unit: Unit, eid: str, timeout: float) -> str:
        end = time.monotonic() + timeout
        got = ""
        while time.monotonic() < end:
            try:
                got = await unit.playing()
                if got == eid:
                    return got
            except rg.IdentityMismatch:
                raise
            except Exception as e:  # noqa: BLE001
                got = f"({type(e).__name__})"
            await asyncio.sleep(2.0)
        return got

    # --- phases ----------------------------------------------------------------------
    def setup(self) -> rg.Phase:
        ph = rg.Phase("setup")
        for u in (self.g, self.m):
            u.bring_up(ph)

        async def maps():
            for u in (self.g, self.m):
                port = await asyncio.to_thread(u.port)
                u._c, w = await rg.Conn.open(port, 120, u.verify)
                ph.note(
                    f"{u.label}: fw {w.get('fwVersion')} {str(w.get('fwGitCommit'))[:10]} features {w.get('features')}"
                )
                ph.note(f"{u.label}: welcome says mesh={'mesh' in (w.get('features') or [])}")
                hw = await u._c.call({"type": "get_hardware_config"}, "hardware_config_state", 15)
                n = sum(int(c.get("ledCount", 0) or 0) for c in hw.get("channels", [])) or LEDS
                leds = [{"id": i, "xyz": [i / max(1, n - 1), 0.0, 0.0]} for i in range(n)]
                u.map_msg = {
                    "type": "submit_map",
                    "map": {"map_id": "__meshmap", "led_count": n, "leds": leds},
                }
                u.n_leds = n
                r = await u._submit_map(u.map_msg)
                ph.check(
                    f"{u.label}_map", r.get("type") == "result_ready", f"{n} LEDs: {str(r)[:160]}"
                )
                await u._drop()

        asyncio.run(maps())
        return ph

    # The gateway's app session (gw_conn) lives across the phases: a new connection to the
    # gateway is a new app session, which itself queues catch-ups. So every phase after
    # setup runs in ONE event loop (flow()).
    async def form(self) -> rg.Phase:
        ph = rg.Phase("form")
        body = {
            "mesh_id": self.tool.mesh_id,
            "site_secret": _b64(self.tool.new["site_secret"]),
            "admin_key": _b64(self.tool.new["admin_key"]),
        }
        for u in (self.g, self.m):
            u.meshed = True  # from here on it may be in the mesh, even if the reply is lost
            rep = await u.flat(admin_msg("provision", **body), "mesh", 15)
            u.token = (rep.get("admin") or {}).get("provisionerToken")  # leave() needs it
            ph.check(
                f"{u.label}_provision",
                admin_error(rep) in (None, "MESH_ADMIN_OK"),
                str(admin_error(rep)),
            )
        end = time.monotonic() + self.args.form_timeout
        ms = gs = {}
        while time.monotonic() < end:
            ms = await self.m.mesh_state()
            gs = await self.g.mesh_state()
            if int(ms.get("phase", 0)) == 3 and int(ms.get("node", 0)) in {
                int(x.get("node", 0)) for x in gs.get("members", [])
            }:
                break
            await asyncio.sleep(2.0)
        ph.check(
            "member_joined",
            int(ms.get("phase", 0)) == 3,
            f"phase {ms.get('phase')} node {ms.get('node')}",
        )
        ph.check(
            "gateway_lists_member",
            int(ms.get("node", 0)) in {int(x.get("node", 0)) for x in gs.get("members", [])},
            f"{len(gs.get('members', []))} members",
        )
        err = await self.open_session()
        ph.check("unlock", err in (None, "MESH_ADMIN_OK"), str(err))
        return ph

    async def synced(self) -> rg.Phase:
        ph = rg.Phase("synced")
        end = time.monotonic() + self.args.sync_timeout
        gs = ms = {}
        while time.monotonic() < end:
            gs = (await self.gw_conn.call({"type": "get_mesh"}, "mesh", 5)).get("state") or {}
            ms = await self.m.mesh_state()
            if int(gs.get("sync", 0)) == 2 and int(ms.get("sync", 0)) == 2:
                break
            await asyncio.sleep(2.0)
        ph.check(
            "gateway_synced",
            int(gs.get("sync", 0)) == 2,
            f"sync {gs.get('sync')} err {gs.get('timeErrUs')} us",
        )
        ph.check(
            "member_synced",
            int(ms.get("sync", 0)) == 2,
            f"sync {ms.get('sync')} err {ms.get('timeErrUs')} us",
        )
        return ph

    async def share_phase(self, name: str, eid: str) -> rg.Phase:
        ph = rg.Phase(name)
        res = await self.share(eid)
        ph.note(f"result {json.dumps(res)[:300]}")
        ph.check(
            "shared",
            res.get("error", "MESH_SEND_OK") == "MESH_SEND_OK" and bool(res),
            str(res.get("error")),
        )
        got = await self.wait_play(self.m, eid, self.args.play_timeout)
        ph.check("member_plays", got == eid, f"playing {got!r} (want {eid})")
        self.m.console_checks(ph, self.m.console_since(name))
        return ph

    async def local(self) -> rg.Phase:
        ph = rg.Phase("local")
        # A plain load onto deck A (persisted as fx.pb), as the app's "load on this lamp". Not
        # `store`: that keeps it in the effect store INSTEAD of loading it.
        r = await self.m.flat(
            {
                "type": "submit_effect",
                "effect_id": "E2",
                "fxb": base64.b64encode(self.fx["E2"]).decode(),
                "activate": True,
                "deck": 0,
            },
            "result_ready",
            30,
        )
        ph.check("submitted", r.get("type") != "error", json.dumps(r)[:200])
        got = await self.wait_play(self.m, "E2", self.args.play_timeout)
        ph.check("member_plays", got == "E2", f"playing {got!r}")
        self.m.console_checks(ph, self.m.console_since("local"))
        return ph

    async def race(self, name: str) -> rg.Phase:
        """Force the catch-up's wait for fx.pb (mesh_blob.rs CATCHUP_WAIT_US) on hardware.

        A rebooting member only joins after its mesh search (SEARCH_US, 5 s), by when its
        front end's copy of fx.pb is current (~4.3 s), so the gateway can't land a catch-up
        in the boot window. The wait is the same whatever makes the copy stale: each rewrite
        of fx.pb (E2 again: the same effect, so the record keeps its time) leaves it stale
        until the front end fetches it again (<= ~0.6 s). So: bursts of E2 rewrites around a
        new gateway session (which queues a catch-up), until the member logs a catch-up that
        waited. Checks: it waited and then knew fx.pb, the look stayed E2, and the effect kept
        rendering (the member's frame-timing lines, no gap, fps > 0)."""
        ph = rg.Phase(name)
        self.m.console_since(f"{name}-before")
        e2 = {
            "type": "submit_effect",
            "effect_id": "E2",
            "fxb": base64.b64encode(self.fx["E2"]).decode(),
            "activate": True,
            "deck": 0,
        }
        port = await asyncio.to_thread(self.m.port)
        c, _ = await rg.Conn.open(port, 120, self.m.verify)
        text, bursts, rewrites = "", 0, 0
        end = time.monotonic() + self.args.race_timeout
        try:
            while time.monotonic() < end and not WAITED_RE.search(text):
                bursts += 1
                session = asyncio.create_task(self.open_session())
                for _ in range(self.args.race_burst):
                    r = await c.call(e2, "result_ready", 15)
                    rewrites += r.get("type") == "result_ready"
                    await asyncio.sleep(0.2)
                await session
                await asyncio.sleep(3.0)  # the copy settles; the catch-up's outcome is logged
                text += await asyncio.to_thread(self.m.console_since, f"{name}-poll")
        finally:
            await c.close()
        await asyncio.sleep(3.0)
        text += await asyncio.to_thread(self.m.console_since, f"{name}-poll")
        waits = WAITED_RE.findall(text)
        ph.note(f"{bursts} bursts, {rewrites} rewrites of E2")
        for m in WAITED_RE.finditer(text):
            ph.note(f"catch_up_wait: {m.group(0)}")
        ph.check(
            "catch_up_waited",
            bool(waits),
            f"{len(waits)} waits, ms={waits}" if waits else "no catch-up landed in a stale window",
        )
        ph.check(
            "wait_ended_known",
            bool(waits)
            and "still unknown" not in " ".join(m.group(0) for m in WAITED_RE.finditer(text)),
            "fx.pb was known before the bound" if waits else "-",
        )
        applied = [a for a in APPLY_RE.findall(text) if a[0] == "1" and a[1] == "0"]
        ph.check(
            "kept_e2",
            bool(KEPT_RE.search(text)) and not applied,
            f"kept={len(KEPT_RE.findall(text))} applied={len(applied)}",
        )
        got = await self.wait_play(self.m, "E2", self.args.play_timeout)
        ph.check("member_plays_e2", got == "E2", f"playing {got!r}")
        n, gap, low = render_gaps(text)
        ph.check(
            "kept_rendering",
            n >= 5 and gap <= 2.5 and low > 0,
            f"{n} frame-timing lines, longest gap {gap:.2f} s, lowest fps {low}",
        )
        self.m.save(f"serial-{name}.log", text)
        self.m.console_checks(ph, text)
        return ph

    async def groups_hash(self) -> tuple[bool, int]:
        r = await self.m.flat(
            {"type": "get_stored_map", "offset": 0, "max_len": 64}, "stored_map_chunk", 15
        )
        return bool(r.get("hasGroups")), int(r.get("groupsHash", 0) or 0)

    async def groups(self) -> rg.Phase:
        """Stores LED groups on the member, so the workarounds can show whether they keep them."""
        ph = rg.Phase("groups")
        n = self.m.n_leds
        r = await self.m.flat(
            {
                "type": "submit_groups",
                "groups": {
                    "map_id": "__meshmap",
                    "groups": [
                        {"path": "lo", "ranges": [0, max(1, n // 2)]},
                        {"path": "hi", "ranges": [max(1, n // 2), n - max(1, n // 2)]},
                    ],
                },
            },
            "result_ready",
            20,
        )
        ph.check("groups_stored", r.get("type") == "result_ready", json.dumps(r)[:200])
        has, h = await self.groups_hash()
        self.m.groups_hash0 = h
        ph.check("groups_hash", has and h != 0, f"has_groups={has} groups_hash={h:08x}")
        return ph

    async def workaround(self, mode: str) -> rg.Phase:
        """One way of loading E2 on the member as the field workaround, then a new gateway
        session (which queues a catch-up). `direct`: submit_effect (deck 0, activate). `store`:
        submit_effect{store}, then load_stored_effect. `map`: the same map again, then
        submit_effect, in one session. Records whether E2 played, whether it survived the
        catch-up, and whether the member's LED groups (groupsHash) survived the load."""
        name = f"wa-{mode}"
        ph = rg.Phase(name)
        if self.m.n_leds and not (await self.groups_hash())[0]:
            ph.note("groups re-stored first: " + (await self.groups()).verdict)
        res = await self.share("E1")
        got = await self.wait_play(self.m, "E1", self.args.play_timeout)
        ph.check("mesh_look_e1", got == "E1", f"share {res.get('error')}, playing {got!r}")
        e2 = {
            "type": "submit_effect",
            "effect_id": "E2",
            "fxb": base64.b64encode(self.fx["E2"]).decode(),
            "activate": True,
            "deck": 0,
        }
        _, before = await self.groups_hash()
        port = await asyncio.to_thread(self.m.port)
        self.m._c, _ = await rg.Conn.open(port, 120, self.m.verify)
        try:
            if mode == "map":
                r = await self.m._submit_map(self.m.map_msg)
                ph.note(f"map again: {json.dumps(r)[:160]}")
            if mode == "store":
                r = await self.m._c.call(dict(e2, store=True), "result_ready", 30)
                ph.note(f"stored: {json.dumps(r)[:200]}")
                r = await self.m._c.call(
                    {"type": "load_stored_effect", "effect_id": "E2", "deck": 0, "activate": True},
                    "result_ready",
                    30,
                )
            else:
                r = await self.m._c.call(e2, "result_ready", 30)
            ph.note(f"load: {json.dumps(r)[:160]}")
        finally:
            await self.m._drop()
        got = await self.wait_play(self.m, "E2", self.args.play_timeout)
        ph.check("e2_plays", got == "E2", f"playing {got!r}")
        has, after = await self.groups_hash()
        ph.check(
            "groups_kept",
            has and after == before != 0,
            f"groups_hash {before:08x} -> {after:08x} (has_groups={has})",
        )
        self.m.console_since(f"{name}-before")
        err = await self.open_session()
        ph.note(f"new gateway session: {err}")
        text = ""
        end = time.monotonic() + self.args.catchup_timeout
        while time.monotonic() < end:
            text += self.m.console_since(f"{name}-poll")
            if KEPT_RE.search(text) or any(c == "1" for c, _, _ in APPLY_RE.findall(text)):
                break
            await asyncio.sleep(3.0)
        await asyncio.sleep(5.0)
        text += self.m.console_since(f"{name}-tail")
        got = await self.m.playing()
        ph.note(
            f"catch-up: applied={[a for a in APPLY_RE.findall(text) if a[0] == '1']}"
            f" kept={KEPT_RE.findall(text)}"
        )
        ph.check("e2_survives_catch_up", got == "E2", f"playing {got!r} after the catch-up")
        self.m.save(f"serial-{name}.log", text)
        return ph

    async def new_session(self, ph: rg.Phase) -> str:
        err = await self.open_session()
        ph.check("new_session_unlocked", err in (None, "MESH_ADMIN_OK"), str(err))
        return ""

    async def reboot(self, ph: rg.Phase) -> str:
        await self.m._drop()
        boot = self.m.console(60, "reboot", True)
        ident = self.m.identity_of(boot)
        ph.check("member_rebooted", ident is not None, f"identity {ident}")
        return boot

    async def catchup(self, name: str, trigger) -> rg.Phase:
        ph = rg.Phase(name)
        self.m.console_since(f"{name}-before")  # only what follows the trigger counts
        text = await trigger(ph) or ""  # a reset's own console (the capture pauses around it)
        end = time.monotonic() + self.args.catchup_timeout
        while time.monotonic() < end:
            text += self.m.console_since(f"{name}-poll")
            if KEPT_RE.search(text) or any(c == "1" for c, _, _ in APPLY_RE.findall(text)):
                break
            await asyncio.sleep(3.0)
        kept = KEPT_RE.findall(text)
        applied = [a for a in APPLY_RE.findall(text) if a[0] == "1"]
        ph.check(
            "catch_up_kept_local",
            bool(kept) and not applied,
            f"kept change_s={kept} applied_catchups={len(applied)}",
        )
        if kept and all(int(k) == 0 for k in kept):
            ph.unverified.append("change_s=0: mesh time was not synced, the old rule applied")
        got = await self.wait_play(self.m, "E2", self.args.play_timeout)
        ph.check("member_still_plays_local", got == "E2", f"playing {got!r}")
        # Timing behind the catch-up's wait for fx.pb (mesh_blob.rs CATCHUP_WAIT_US): the P4's
        # link up, the front end's fx copy fetches, and any wait.
        for rx, what in (
            (HELLO_RE, "link_up_ms"),
            (FX_COPY_RE, "fx_copy"),
            (WAITED_RE, "catch_up_wait"),
        ):
            for m in rx.finditer(text):
                ph.note(f"{what}: {m.group(0)}")
        self.m.save(f"serial-{name}.log", text)
        self.m.console_checks(ph, text, allow=("link_reopen",) if name.startswith("reboot") else ())
        return ph

    async def leave(self) -> rg.Phase:
        """Both units leave: the app leave with the provisioner token, else "MESH LEAVE" on
        the unit's own console. Each unit independently: one failing never skips the other."""
        ph = rg.Phase("leave")
        if self.gw_conn is not None:
            try:
                await self.gw_conn.close()
            except Exception:  # noqa: BLE001
                pass
            self.gw_conn = None
        mismatch: BaseException | None = None
        for u in (self.g, self.m):
            if not u.meshed:
                ph.check(f"{u.label}_left", True, "never provisioned")
                continue
            err = "no provisioner token"
            try:
                if getattr(u, "token", None):
                    rep = await u.flat(admin_msg("leave", provisioner_token=u.token), "mesh", 15)
                    err = admin_error(rep)
            except rg.IdentityMismatch as e:  # not our board on that address: console only
                mismatch, err = e, "identity mismatch on the network"
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"
            if err in (None, "MESH_ADMIN_OK"):
                u.meshed = False
                ph.check(f"{u.label}_left", True, "app leave (provisioner token)")
            else:
                left = await asyncio.to_thread(self.console_leave, u)
                ph.check(
                    f"{u.label}_left", left, f"app leave: {err}; MESH LEAVE on its own console"
                )
        if mismatch is not None:
            self.phases.append(ph)
            raise mismatch
        return ph

    def ensure_left(self) -> None:
        """Last line (run()'s finally): any unit still possibly in the mesh leaves through its
        own console before its reservation is released. Never raises."""
        stuck = [u for u in (self.g, self.m) if u.meshed]
        if not stuck:
            return
        ph = rg.Phase("cleanup")
        for u in stuck:
            ph.check(f"{u.label}_left", self.console_leave(u), "MESH LEAVE on its own console")
            if u.meshed:
                log(
                    f"[cleanup] {u.label}: STILL IN THE MESH after MESH LEAVE: needs a manual leave"
                )
        self.phases.append(ph)

    def console_leave(self, u: Unit) -> bool:
        """Leave through the unit's own console; True once its mesh says it left."""
        try:
            u.console_since(f"{u.label}-leave-before")
            text = u.console_line("MESH LEAVE")
        except Exception as e:  # noqa: BLE001
            log(f"[leave] {u.label}: console unreachable: {type(e).__name__}: {e}")
            return False  # what the console printed while we held the port
        end = time.monotonic() + 20
        while time.monotonic() < end:
            text += u.console_since(f"{u.label}-leave")
            if re.search(r"\[mesh\] left the mesh", text):
                break
            time.sleep(2.0)
        u.save(f"console-{u.label}-leave.log", text)
        left = bool(re.search(r"\[mesh\] left the mesh", text))
        if left:
            u.meshed = False
        log(
            f"[leave] {u.label}: console {'says it left' if left else 'shows no leave'}"
            f"{' (forwarded to the front end)' if 'console -> front end: MESH LEAVE' in text else ''}"
        )
        return left

    def cleanup(self) -> int:
        """Only take both units out of any mesh (their own consoles), e.g. after a run that
        could not leave."""
        ph = rg.Phase("cleanup")
        for u in (self.m, self.g):  # one unit at a time: never hold one while queued for the other
            try:
                u.res.acquire()
                ph.check(f"{u.label}_left", self.console_leave(u), "MESH LEAVE on its own console")
            finally:
                os.environ["HITL_SERIAL_LOG_DIR"] = u.args.log_dir
                try:
                    u.res.release()
                except Exception as e:  # noqa: BLE001
                    log(f"[release] {u.label}: {e}")
        self.phases.append(ph)
        return self.report()

    async def flow(self) -> None:
        """Every phase after setup, on one gateway session; always leaves the mesh."""
        if self.args.workarounds:
            steps = (
                self.form,
                self.synced,
                lambda: self.share_phase("share", "E1"),
                self.groups,
                *[
                    (lambda md: lambda: self.workaround(md))(md)
                    for md in self.args.workarounds.split(",")
                ],
            )
            return await self._steps(steps)
        steps = (
            self.form,
            self.synced,
            lambda: self.share_phase("share", "E1"),
            self.local,
            lambda: self.catchup("session", self.new_session),
            *[
                (lambda n: lambda: self.catchup(n, self.reboot))(
                    "reboot" if k == 0 else f"reboot-{k + 1}"
                )
                for k in range(self.args.reboots)
            ],
            *[(lambda n: lambda: self.race(n))(f"race-{k + 1}") for k in range(self.args.race)],
            lambda: self.share_phase("newer", "E3"),
        )
        await self._steps(steps)

    async def _steps(self, steps) -> None:
        try:
            for step in steps:
                ph = await step()
                self.phases.append(ph)
                if ph.verdict == "FAIL" and ph.name == "form":
                    break
        finally:
            try:
                self.phases.append(await self.leave())
            except BaseException as e:  # noqa: BLE001 - run() still makes any unit left leave
                log(f"[leave] {type(e).__name__}: {e}")
                if not isinstance(e, Exception):  # a kill or a mismatch: run() backstops it
                    raise

    def run(self) -> int:
        def stop(sig, _frame):  # a kill (CI timeout, Ctrl-C) still runs the finally below
            raise SystemExit(f"signal {sig}")

        for sig in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, stop)
        try:
            self.m.res.acquire()
            self.g.res.acquire()
            log(
                f"[mesh] member {self.m.res._unit} ({self.m.res.id}), gateway {self.g.res._unit} ({self.g.res.id})"
            )
            ph = self.setup()
            self.phases.append(ph)
            if ph.verdict != "FAIL":
                asyncio.run(self.flow())
        except rg.IdentityMismatch as e:
            ph = rg.Phase("identity")
            ph.check("same_board", False, str(e))
            self.phases.append(ph)
        except (HarnessError, Exception) as e:  # noqa: BLE001
            ph = rg.Phase("harness")
            ph.check("ran", False, f"{type(e).__name__}: {e}")
            self.phases.append(ph)
            import traceback

            traceback.print_exc()
        finally:
            try:
                self.ensure_left()
            except BaseException as e:  # noqa: BLE001
                log(f"[cleanup] {type(e).__name__}: {e}")
            for u in (self.m, self.g):
                u._close_forward()
                os.environ["HITL_SERIAL_LOG_DIR"] = u.args.log_dir
                try:
                    u.res.release()
                except Exception as e:  # noqa: BLE001
                    log(f"[release] {u.label}: {e}")
        return self.report()

    def report(self) -> int:
        for ph in self.phases:
            log(ph.line())
            for n in ph.notes:
                log(f"    {n}")
        os.makedirs(self.args.log_dir, exist_ok=True)
        with open(os.path.join(self.args.log_dir, "results.json"), "w") as f:
            json.dump(
                [
                    {
                        "phase": p.name,
                        "verdict": p.verdict,
                        "checks": p.checks,
                        "notes": p.notes,
                        "not_verified": p.unverified,
                    }
                    for p in self.phases
                ],
                f,
                indent=1,
            )
        return 0 if all(p.verdict == "PASS" for p in self.phases) else 1


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-4:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "p4-mesh-member")
    ap.add_argument("--gateway", required=True, help="the gateway's unit")
    ap.add_argument("--member", required=True, help="the member's unit")
    ap.add_argument("--tar", help="the USB bundle both units get (the candidate's)")
    ap.add_argument("--gateway-tar", help="the gateway's bundle, if it differs (a mixed mesh)")
    ap.add_argument("--member-tar", help="the member's bundle, if it differs (a mixed mesh)")
    ap.add_argument("--gateway-sku", default="esp32p4-c6")
    ap.add_argument("--member-sku", default="esp32p4-c6")
    ap.add_argument("--fx-compile", required=True)
    ap.add_argument("--mesh-admin-tool", required=True)
    ap.add_argument("--log-dir", required=True)
    ap.add_argument("--form-timeout", type=float, default=120.0)
    ap.add_argument("--sync-timeout", type=float, default=120.0)
    ap.add_argument("--catchup-timeout", type=float, default=90.0)
    ap.add_argument("--play-timeout", type=float, default=60.0)
    ap.add_argument(
        "--reboots", type=int, default=1, help="member reboots, each checked like the first"
    )
    ap.add_argument(
        "--race",
        type=int,
        default=0,
        help="phases that force a catch-up to wait for fx.pb (see MeshGate.race)",
    )
    ap.add_argument("--race-timeout", type=float, default=120.0)
    ap.add_argument(
        "--workarounds",
        default="",
        help="instead of the release phases: comma list of direct,store,map; each loads E2"
        " on the member that way, then opens a new gateway session (a catch-up)",
    )
    ap.add_argument("--race-burst", type=int, default=6, help="E2 rewrites per burst")
    ap.add_argument("--min-console-lines", type=int, default=5)
    ap.add_argument("--cleanup", action="store_true", help="only take both units out of any mesh")
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    ap.add_argument("--prep-tar", default=None, help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    a = parse_args()
    gate = MeshGate(a)
    sys.exit(gate.cleanup() if a.cleanup else gate.run())
