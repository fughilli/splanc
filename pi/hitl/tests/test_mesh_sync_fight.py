"""Offline tests for the mesh sync / fight gate (pi/hitl/harness/hitl_mesh_sync_fight.py).

The whole flow runs against a fake mesh of fake boards in LOGICAL time: a discrete-event
clock advances only when every task of the flow waits, so a 30-minute soak takes a second
and every run is identical. The fake mesh prints what the firmware prints (`[mt] ap`,
`[mt] st`, `[mt] step`, `[fx] t=`, `[ft]`, load lines) into each board's serial capture,
stamped with the capture's time of day, and serves the gate's wss requests (get_mesh,
mesh_admin, mesh_send, submit_effect, get_effect_uniforms, get_fx_snapshot).

A healthy mesh must pass every phase; each injected firmware bug must fail the phase that
is meant to catch it, and the mesh must be left on every exit path.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import heapq
import math
import struct
import tempfile
import unittest

import hitl_mesh_sync_fight as sf
import hitl_p4_release_gate as rg
import mesh_sync_fight_core as core
from server import proto_wire

E_INT = sf.INT_ID
T_START = 86_400.0 - 600.0  # ten minutes before midnight: the run crosses it
MESH0 = 7_000_000_000  # mesh time - true time (µs), any constant
TSF0 = 123_000_000


def stamp(t: float) -> str:
    s = t % core.DAY
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    return f"{int(h):02d}:{int(m):02d}:{sec:06.3f}Z"


class FNode:
    def __init__(self, label: str, kind: str, idx: int, bias_us: int) -> None:
        self.label, self.kind, self.idx = label, kind, idx
        self.node_id = 0x100 + idx
        self.bias = bias_us  # where its mesh time settles, vs the truth (µs)
        self.err = float(bias_us)
        self.drift_ppm = 40.0 if idx % 2 else -35.0
        self.lines: list[str] = []
        self.up = True
        self.provisioned = False
        self.mesh_on = True
        self.synced = False
        self.sync_at = math.inf
        self.boot_at = 0.0
        self.look = ""
        self.local_newer = False
        self.integ_start: float | None = None
        self.had_look = False
        self.fps = 200 if kind == "p4" else 80
        self.ramp: list[int] = []
        self.steps = 0
        self.slewed = 0.0
        self.frame = 0
        self.writes = 0
        self.wall: tuple[int, int, int, float] | None = None  # (origin, gen, err, at)
        self.capture_from = -math.inf  # the rig's capture of this unit starts then (true time)
        self.txatten = 20  # WIFI TXATTEN (dB): the bench rigs cap every DUT at 20
        self.txp_fixed = False  # MESH TXP fixed

    def say(self, t: float, text: str, chip: str = "mesh") -> None:
        """A line on this unit's console, stamped by the capture when its last byte
        arrives (USB on a C6, the P4's UART). On a P4 the mesh runs on its C6 front end."""
        lat = 0.006 if self.kind == "p4" else 0.0015
        if t + lat < self.capture_from:
            return
        pre = "[c6] " if self.kind == "p4" and chip == "mesh" else ""
        self.lines.append(f"{stamp(t + lat)} {pre}{text}")


class FakeMesh:
    TICK = 0.1

    def __init__(self, faults: set[str] = frozenset()) -> None:
        self.faults = set(faults)
        # late_capture: the gateway's capture starts 30 s before midnight, the members' at it.
        self.T = core.DAY - 30.0 if "late_capture" in self.faults else T_START
        self.nodes: list[FNode] = []
        self.sessions: set[str] = set()
        self.epoch: float | None = None  # the show epoch (true time)
        self.events: list[tuple[float, int, str, tuple]] = []
        self.seq = 0
        self.op = 0x500
        self.mesh_look = ""
        self.last_catchup = 0.0
        self.stepped_others = False
        self.popped = False
        # Wall clock (RTC PR-8): every node that ever held the app session keeps its grant
        # (D-534) and originates a record every 30 s; err_us as its SNTP gave it.
        self.grants: dict[str, int] = {}
        self.wall_gen: dict[str, int] = {}

    # --- the world ------------------------------------------------------------------
    def add(self, label: str, kind: str) -> FNode:
        n = FNode(label, kind, len(self.nodes), bias_us=(-40, 25, 60, -10, 35)[len(self.nodes) % 5])
        if "late_capture" in self.faults and n.idx > 0:
            # Rig-4 run 7: the gateway's capture started before midnight (granted first,
            # held while the others queued); every member's started after it.
            n.capture_from = core.DAY
        self.nodes.append(n)
        return n

    def at(self, when: float, what: str, *args) -> None:
        self.seq += 1
        heapq.heappush(self.events, (when, self.seq, what, args))

    def advance_to(self, t_end: float) -> None:
        while self.T < t_end - 1e-9:
            nxt = min(t_end, math.floor(self.T / self.TICK + 1 + 1e-9) * self.TICK)
            while self.events and self.events[0][0] <= nxt:
                when, _, what, args = heapq.heappop(self.events)
                self._step(max(self.T, when))
                getattr(self, "ev_" + what)(*args)
            self._step(nxt)

    def _step(self, t: float) -> None:
        dt = t - self.T
        if dt <= 0:
            return
        prev = self.T
        self.T = t
        for n in self.nodes:
            if not n.up:
                continue
            if n.provisioned and n.mesh_on and not n.synced and t >= n.sync_at:
                self._sync(n)
            if n.provisioned and n.mesh_on and n.synced:
                d = n.bias - n.err
                lim = 500e-6 * dt * 1e6  # MAX_SLEW_PPM
                mv = max(-lim, min(lim, d))
                n.err += mv
                n.slewed += abs(mv)
            else:
                n.err += n.drift_ppm * dt
            if (
                "pop" in self.faults
                and not self.popped
                and n.idx == 2
                and self.mesh_look == E_INT
                and t > T_START + 900
            ):
                self.popped = True
                n.err += 200_000  # a 200 ms jump of the time base
            for s in range(math.floor(prev) + 1, math.floor(t) + 1):
                self._second(n, float(s))
        for s in range(math.floor(prev) + 1, math.floor(t) + 1):
            if s % 30 == 0:
                self._wall(float(s))

    def _wall(self, s: float) -> None:
        """Each granted node sends its wall record. A member keeps the record of the origin
        with the lower (err, node id) and takes another origin's only when the held one went
        30+ s stale; with "wall_alternate" (the firmware of run 2) it takes every record, so
        two gateways' records alternate. Logged as mesh_ffi.rs does: the first record from a
        sender, or a gen that is not the next one."""
        senders = [
            n for n in self.nodes if n.label in self.grants and n.up and n.synced and n.mesh_on
        ]
        for o in senders:
            self.wall_gen[o.label] = self.wall_gen.get(o.label, 0) + 1
            gen, err = self.wall_gen[o.label], self.grants[o.label]
            for m in self.nodes:
                if m is o or m.label in self.grants or not (m.up and m.synced and m.mesh_on):
                    continue
                held = m.wall
                if "wall_alternate" not in self.faults and held is not None:
                    h_origin, h_gen, h_err, h_at = held
                    if (
                        h_origin != o.node_id
                        and s - h_at < 31
                        and (h_err, h_origin) <= (err, o.node_id)
                    ):
                        continue
                if held is None or held[0] != o.node_id or held[1] + 1 != gen:
                    m.say(
                        s,
                        f"[mt] clock taken gen={gen} origin={o.node_id:04x} wmm=0 err_us={err} src=1 zone_changed=0",
                    )
                m.wall = (o.node_id, gen, err, s)

    def _sync(self, n: FNode) -> None:
        n.synced = True
        if abs(n.err - n.bias) > 50_000:
            n.say(self.T, f"[mt] step {int(n.bias - n.err)} us")
            n.steps += 1
            n.err = float(n.bias)
        n.say(self.T, "[mt] state synced off=0 joined=1 founded=0")
        if "step_others" in self.faults and not self.stepped_others and n.boot_at > 0:
            self.stepped_others = True
            o = next(x for x in self.nodes if x is not n and x.up)
            o.say(self.T, "[mt] step 61000 us")
            o.steps += 1
        # A member back in sync is caught up by the gateway (its session).
        if (
            self.mesh_look
            and n.look == self.mesh_look
            and n.look == E_INT
            and "no_restore" not in self.faults
        ):
            src = next(x for x in self.nodes if x is not n and x.look == E_INT and x.up)
            n.integ_start = src.integ_start
            self.op += 1
            n.say(
                self.T,
                f"[mesh] scene apply op={self.op:x} staged=0 late=0 catch_up=1 skipped=1 ok=1 code=0",
            )

    def fx_time(self, n: FNode) -> float:
        if self.epoch is None or not n.synced:
            return self.T - n.boot_at
        return self.T - self.epoch + n.err / 1e6

    def _second(self, n: FNode, s: float) -> None:
        if n.provisioned and n.mesh_on:
            tsf = TSF0 + int((s - T_START) * 1e6)
            mesh = int(s * 1e6) + MESH0 + int(n.err)
            st = "synced" if n.synced else "unsynced"
            n.say(
                s,
                f"[mt] ap tsf={tsf} rx={int((s - n.boot_at) * 1e6)} hw=0 mesh={mesh} st={st} lag=3",
            )
            if int(s) % 2 == 0:
                n.say(
                    s,
                    f"[mt] st {st} now=1 mesh={mesh} off=0 err=40 agree=3 conf=high "
                    f"slewed={int(n.slewed)} steps={n.steps} peers=3 hw=1 floor=0",
                )
        if n.look:
            n.frame += 60
            j = 0.004 * ((int(s) * 7 + n.idx * 3) % 5) / 4  # when in the second it prints
            n.say(
                s + j,
                f"[fx] t={self.fx_time(n):.2f} frame={n.frame} update=ok shade_cancelled=0/120",
                "render",
            )
            fps = n.ramp.pop(0) if n.ramp else n.fps
            n.say(s + j + 0.001, f"[ft] r60:1/2/3 w60:1/2/3 dt12 fps={fps} sl=1-2", "render")

    def load(self, n: FNode, eid: str, how: str) -> None:
        n.look = eid
        n.ramp = [30, 45, 60]
        if eid == E_INT:
            n.integ_start = self.fx_time(n)
            if "idle_first_share" in self.faults and how == "mesh" and not n.had_look:
                # Run 5: onto an idle lamp the load lands on its next idle-cadence frame.
                n.integ_start += 0.018 * n.idx
        n.had_look = True
        n.writes += 1
        n.say(self.T, f"[fs] wrote /lfs/fx.pb {40 + len(eid)} B")
        self.op += 1
        if how == "mesh":
            n.say(self.T, f"[mesh] fx applied us=1 k={int(self.T * 80)} ms=1 load_us=900")
        elif how == "catch_up":
            n.say(
                self.T,
                f"[mesh] scene apply op={self.op:x} staged=0 late=0 catch_up=1 skipped=0 ok=1 code=0",
            )

    # --- events ---------------------------------------------------------------------
    def ev_apply(self, eid: str, order: int) -> None:
        for n in self.live():
            if "arrival_order" in self.faults and n.idx % 2 and order:
                continue  # odd members keep the first one they got: the mesh splits
            n.local_newer = False
            self.load(n, eid, "mesh")
        self.mesh_look = eid

    def ev_boot(self, n: FNode) -> None:
        n.up = True
        n.boot_at = self.T
        n.synced = False
        n.err = 4_000_000.0  # its own clock until it hears the mesh
        n.sync_at = self.T + 12.0
        if n.look == E_INT:
            n.integ_start = 0.0  # the effect restarts from fx.pb: acc from 0 at boot time
        n.say(self.T, "[mt] state unsynced off=0 joined=0 founded=0")

    def ev_reload_loop(self) -> None:
        for n in self.live():
            if n.local_newer:
                n.local_newer = False
                self.load(n, self.mesh_look, "catch_up")
        self.at(self.T + 10.0, "reload_loop")

    def live(self) -> list[FNode]:
        return [n for n in self.nodes if n.up and n.provisioned and n.mesh_on]

    # --- requests -------------------------------------------------------------------
    def catch_up(self, gw: FNode) -> None:
        for n in self.live():
            if n is gw or n.look == gw.look:
                continue
            self.op += 1
            if n.local_newer and "old_rule" not in self.faults:
                n.say(
                    self.T,
                    f"[mesh] scene apply op={self.op:x} catch_up=1 kept the local look (change_s=4321)",
                )
                continue
            n.local_newer = False
            self.load(n, gw.look, "catch_up")

    def handle(self, n: FNode, msg: dict) -> dict:
        typ = msg["type"]
        if typ == "get_mesh":
            return {
                "type": "mesh",
                "state": {
                    "on": n.provisioned,
                    "phase": 3 if n.provisioned else 0,
                    "node": n.node_id,
                    "sync": 2 if n.synced else 0,
                    "timeErrUs": 40,
                    "meshS": 5000,
                    "deviceKey": base64.b64encode(bytes(65)).decode(),
                    "members": [
                        {
                            "node": x.node_id,
                            "lanIpv4": base64.b64encode(bytes([10, 42, 0, x.idx])).decode(),
                        }
                        for x in self.nodes
                        if x is not n and x.provisioned and not self.weak_gone(x)
                    ],
                },
            }
        if typ == "mesh_admin":
            if "provision" in msg:
                n.provisioned = True
                n.sync_at = self.T + 10.0
                if self.epoch is None:
                    self.epoch = self.T + 12.0
                return {"type": "mesh", "admin": {"provisionerToken": "dG9r"}}
            if "unlock" in msg:
                self.sessions.add(n.label)
                self.grants.setdefault(n.label, 50_000 - 30_000 * n.idx)
                self.catch_up(n)
                if "reload_loop" in self.faults and not any(
                    e[2] == "reload_loop" for e in self.events
                ):
                    self.at(self.T + 10.0, "reload_loop")
                return {"type": "mesh", "admin": {}}
            if "leave" in msg:
                n.provisioned = False
                n.say(self.T, "[mesh] left the mesh")
                return {"type": "mesh", "admin": {}}
        if typ == "mesh_send":
            if n.label not in self.sessions:
                return {"type": "mesh", "result": {"error": "MESH_SEND_NO_SESSION"}}
            inner = proto_wire.decode_client(base64.b64decode(msg["inner"]))
            if inner["type"] == "submit_effect":
                eid = inner["effectId"]
                lead = int(msg.get("lead_ms") or 250) / 1000
                pending = sum(1 for e in self.events if e[2] == "apply")
                self.at(self.T + lead, "apply", eid, pending)
            if inner["type"] == "set_uniforms" and inner.get("seq"):
                return {"type": "control_ack", "seq": inner["seq"]}
            return {"type": "mesh", "result": {"opId": msg["op_id"], "complete": True}}
        if typ == "submit_effect":
            n.local_newer = True
            self.load(n, msg["effect_id"], "local")
            return {"type": "result_ready", "mapId": msg["effect_id"]}
        if typ == "get_effect_uniforms":
            return {"type": "effect_uniforms", "effectId": n.look}
        if typ == "get_fx_snapshot":
            if n.kind == "p4" and "p4_no_snapshot" in self.faults:
                return {"type": "error", "code": "unsupported"}
            if n.look != E_INT:
                return {"type": "error", "code": "no_effect"}
            tt = self.fx_time(n)
            acc = (tt - (n.integ_start or 0.0)) % core.ACC_WRAP
            secs = float(int(acc))
            data = struct.pack("<3f", secs, acc - secs, tt)
            return {
                "type": "fx_debug",
                "chunk": {"data": base64.b64encode(data).decode(), "frame": n.frame},
            }
        raise AssertionError(f"fake: unexpected {typ}")

    def console(self, n: FNode, typed: str) -> str:
        """The lines typed (CR LF separated). On a P4 the port open leaves a stray byte that
        prefixes the first line (run 2's lost MESH OFF): that line is junk."""
        out = ""
        for i, line in enumerate(typed.split("\r\n")):
            if n.kind == "p4" and i == 0 and "console_junk" in self.faults:
                line = "\xff" + line
            if line:
                out += self.console_one(n, line)
        return out

    def weak_gone(self, x: FNode) -> bool:
        """weak_drop: a capped member drops off the gateway's list 40 s of every 120 s."""
        return "weak_drop" in self.faults and x.txatten > 20 and self.T % 120 < 40

    def console_one(self, n: FNode, line: str) -> str:
        if line.startswith("WIFI TXATTEN"):
            if "txatten_mute" in self.faults:
                return ""
            if line.split()[-1].isdigit():
                n.txatten = int(line.split()[-1])
            return (
                f"[wifi] TXATTEN {n.txatten} dB (power byte 0x{max(0, 80 - 4 * n.txatten):02x})\n"
            )
        if line == "MESH TXP fixed" or line == "MESH TXP auto":
            n.txp_fixed = line.endswith("fixed")
            return "[mesh] ok txp\n"
        if line.startswith("MESH PWR "):
            return "[mesh] ok pwr\n"
        if line == "MESH RANGE":
            return "[mesh] range rxv settled=12 changed=1 phase_changed=0 unsettled=0\n"
        if line == "MESH NB":
            return "".join(
                f"[mesh] nb id={x.node_id:04x} mac=00:00:00:00:00:{x.idx:02x} rssi=-40 rssi_avg=-41 "
                f"age_ms=10 first_ms=1000 rx=50 tx_ok=40 tx_fail=1 retries=2 ch=6 advert=1 "
                f"advert_age_ms=500 adv_ch=6 pwr={0 if n.txp_fixed else 80} "
                # The firmware has no estimate with the adaptive loop off.
                f"pwr_est={-1 if n.txp_fixed else 60} pwr_windows=3 pwr_changes=1\n"
                for x in self.nodes
                if x is not n
            )
        if line == "MESH OFF" and "off_ignored" in self.faults:
            return ""
        if line == "MESH OFF":
            n.mesh_on = False
        elif line == "MESH ON":
            n.mesh_on = True
        elif line == "MESH LEAVE":
            n.provisioned = False
            n.say(self.T, "[mesh] left the mesh")
        else:
            return ""  # not a command: the console ignores it
        return f"[mesh] ok {line.split()[-1].lower()}\n"  # as mesh_glue.h: "[mesh] ok off"


class FakeClock:
    """Logical time: sleep() parks the caller until the clock reaches its wake time; the
    clock moves to the earliest wake only once every runnable task has run."""

    def __init__(self, mesh: FakeMesh) -> None:
        self.mesh = mesh
        self.q: list = []
        self.seq = 0

    def stamp(self) -> float:
        return self.mesh.T

    def mono(self) -> float:
        return self.mesh.T

    async def sleep(self, s: float) -> None:
        fut = asyncio.get_running_loop().create_future()
        self.seq += 1
        heapq.heappush(self.q, (self.mesh.T + max(0.0, s), self.seq, fut))
        await fut

    async def ticker(self) -> None:
        while True:
            for _ in range(50):
                await asyncio.sleep(0)
            if not self.q:
                continue
            wake, _, fut = heapq.heappop(self.q)
            self.mesh.advance_to(wake)
            fut.set_result(None)


class FakeNode(sf.Node):
    def __init__(self, mesh: FakeMesh, fn: FNode, log_dir: str, mismatch_on: str | None = None):
        self.mesh, self.fn = mesh, fn
        self.label, self.kind = fn.label, fn.kind
        self.conn = None
        self.session_id = 0
        self.evs = []
        self.meshed = False
        self.token = None
        self.read = 0
        self.log_dir = log_dir
        self.mismatch_on = mismatch_on
        self.saved: dict[str, str] = {}

    async def session(self):
        if not self.fn.up:
            raise ConnectionError("not answering")
        if self.conn is None:
            self.conn = self  # the fake board is its own wss session
        return self.conn

    async def close(self) -> None:
        self.conn = None
        self.session_id = 0
        self.mesh.sessions.discard(self.label)

    async def call(self, msg: dict, expect: str, timeout: float = 15.0) -> dict:
        await self.session()
        if self.mismatch_on and msg["type"] == self.mismatch_on:
            raise rg.IdentityMismatch("fake: another board answered")
        return self.mesh.handle(self.fn, msg)

    async def pull(self, tag: str):
        text = "\n".join(self.fn.lines[self.read :])
        self.read = len(self.fn.lines)
        new = core.parse_capture(text, self.evs[-1].t if self.evs else None, ref=self.now())
        self.evs.extend(new)
        return new

    async def console_line(self, line: str) -> str:
        return self.mesh.console(self.fn, line)

    async def reboot(self, tag: str) -> str:
        await self.close()
        self.fn.up = False
        self.mesh.at(self.mesh.T + 4.0, "boot", self.fn)
        return "ESP-ROM:esp32c6-20220919\nrst:0x1 (POWERON)\n"

    def booted(self, console: str) -> bool:
        return "ESP-ROM" in console

    def save(self, name: str, text: str) -> None:
        self.saved[name] = text


class FakeTool:
    mesh_id = 0x5EED
    new = {"site_secret": "00" * 32, "admin_key": "11" * 65}

    def grant(self, *a) -> bytes:
        return b"grant"


def args(**kw) -> argparse.Namespace:
    a = sf.parse_args(
        ["--fx-compile", "x", "--mesh-admin-tool", "x", "--log-dir", tempfile.mkdtemp()]
    )
    for k, v in kw.items():
        setattr(a, k, v)
    return a


def run_flow(faults=(), phases=None, mismatch=None, **kw):
    mesh = FakeMesh(set(faults))
    a = args(**kw)
    if phases:
        a.phases = phases
    nodes = []
    for label, kind in (("gw", "c6"), ("m1", "c6"), ("m2", "c6"), ("p4a", "p4")):
        fn = mesh.add(label, kind)
        nodes.append(
            FakeNode(
                mesh,
                fn,
                a.log_dir,
                mismatch_on=(mismatch[1] if mismatch and mismatch[0] == label else None),
            )
        )
    clock = FakeClock(mesh)
    fx = {k: k.encode() for k in list(sf.SOLIDS) + [E_INT]}
    gate = sf.SyncFight(a, nodes, clock, FakeTool(), fx)

    async def main():
        tick = asyncio.create_task(clock.ticker())
        try:
            await gate.flow()
        finally:
            tick.cancel()

    try:
        asyncio.run(main())
    except rg.IdentityMismatch:
        gate.raised = True
    rc = gate.report(a.log_dir)
    return gate, rc, mesh


def verdicts(gate) -> dict[str, str]:
    return {p.name: p.verdict for p in gate.phases}


def failed(gate, phase: str) -> list[str]:
    ph = next(p for p in gate.phases if p.name == phase)
    return [w for w, ok, _ in ph.checks if not ok]


class HealthyMesh(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gate, cls.rc, cls.mesh = run_flow()

    def test_every_phase_passes(self):
        v = verdicts(self.gate)
        self.assertEqual(self.rc, 0, v)
        for name in (
            "form",
            "synced",
            "phase",
            "reboot-m1",
            "reboot-p4a",
            "rf",
            "gateway",
            "split",
            "fight-local",
            "fight-two",
            "soak",
            "leave",
        ):
            self.assertEqual(v.get(name), "PASS", (name, v))

    def test_measured_numbers(self):
        m = self.gate.metrics
        self.assertLessEqual(m["phase"]["agree_us"]["max"], 120)  # the fake's biases: 100 us apart
        self.assertGreater(m["phase"]["agree_us"]["n"], 60)
        self.assertLess(m["phase"]["fx_phase_ms"], 15)
        self.assertIsNotNone(m["reboot-m1"]["reconverge_s"]["m1"])
        self.assertLess(m["reboot-m1"]["reconverge_s"]["m1"], 30)
        (rejoin,) = m["reboot-m1"]["steps"]["m1"]  # its one rejoin step, from its own clock
        self.assertAlmostEqual(rejoin, -4_000_000, delta=1000)
        self.assertEqual(m["reboot-m1"]["steps"]["gw"], [])
        self.assertEqual(m["fight-two"]["rule"], "last_sender")
        self.assertGreaterEqual(m["soak"]["window_s"], 30 * 60 - 5)
        self.assertGreater(m["soak"]["drives"]["ack"], 300)

    def test_left_the_mesh(self):
        self.assertTrue(all(not n.provisioned for n in self.mesh.nodes))

    def test_crossed_midnight_in_order(self):
        evs = self.gate.nodes[0].evs
        self.assertGreater(evs[-1].t, core.DAY)
        self.assertTrue(all(a.t <= b.t + 0.01 for a, b in zip(evs, evs[1:])))


class InjectedBugs(unittest.TestCase):
    def test_captures_started_either_side_of_midnight_share_one_time_scale(self):
        # Run 7: each capture unwrapped midnight on its own, so the gateway's lines (its
        # capture began at 23:59) were a day later than the members' and fell out of every
        # window ("gw: 0 [fx] t= lines"). Lines take the day nearest the harness clock.
        gate, rc, _ = run_flow({"late_capture"}, phases="reboot")
        self.assertEqual(rc, 0, [(p.name, p.verdict) for p in gate.phases])
        self.assertTrue(all(p.verdict == "PASS" for p in gate.phases))
        firsts = [n.evs[0].t for n in gate.nodes]
        self.assertLess(firsts[0], core.DAY)
        self.assertTrue(all(core.DAY <= t < core.DAY + 600 for t in firsts[1:]), firsts)

    def test_a_bystander_steps_when_a_member_rejoins(self):
        gate, rc, _ = run_flow({"step_others"}, phases="reboot")
        self.assertEqual(rc, 1)
        self.assertIn("gw_steps", failed(gate, "reboot-m1"))

    def test_shared_state_not_restored_after_reboot(self):
        gate, rc, _ = run_flow({"no_restore"}, phases="reboot")
        self.assertEqual(rc, 1)
        self.assertIn("integrator_phase", failed(gate, "reboot-m1"))

    def test_a_p4_console_junk_byte_does_not_lose_mesh_off(self):
        # Run 2: a P4's port open left a stray byte that ate `MESH OFF`. The harness types a
        # bare CR LF first, so the split really takes the P4's radio down.
        gate, rc, _ = run_flow({"console_junk"}, phases="split")
        self.assertEqual(rc, 0, failed(gate, "split"))

    def test_a_radio_that_never_went_off_fails_the_phase(self):
        gate, rc, _ = run_flow({"off_ignored"}, phases="rf")
        self.assertEqual(rc, 1)
        self.assertIn("m2_radio_off", failed(gate, "rf"))

    def test_first_share_onto_idle_lamps_starts_integrators_apart(self):
        gate, rc, _ = run_flow({"idle_first_share"}, phases="rf")
        self.assertEqual(rc, 1)
        self.assertIn("integrator_phase", failed(gate, "phase"))

    def test_phase_pop_in_the_soak(self):
        gate, rc, _ = run_flow({"pop"}, phases="soak")
        self.assertEqual(rc, 1)
        self.assertIn("m2_no_phase_pop", failed(gate, "soak"))

    def test_p4_without_snapshots_is_not_a_pass_of_its_integrator(self):
        gate, rc, _ = run_flow({"p4_no_snapshot"}, phases="soak", soak_min=2)
        self.assertEqual(rc, 0, verdicts(gate))
        self.assertIn("integrator state not readable on ['p4a']", " ".join(gate.phases[2].notes))


class Cleanup(unittest.TestCase):
    def test_weak_soak_on_a_healthy_mesh(self):
        gate, rc, mesh = run_flow(phases="soak", soak_min=3, weak="m2")
        v = verdicts(gate)
        self.assertEqual(v.get("weak-soak"), "PASS", v)
        self.assertEqual(rc, 0, v)
        m = gate.metrics["weak-soak"]
        self.assertEqual(m["health"]["members"]["m2"]["gw_drops"], 0)
        self.assertEqual(set(m["rssi_start"]["gw"]), {"0101", "0102", "0103"})
        self.assertEqual(gate.metrics["form"]["joined_s"].keys(), {"m1", "m2", "p4a"})
        self.assertEqual(mesh.nodes[2].txatten, 20)  # undone on the way out
        # Each soak's link snapshots carry the settle counters and the members' addresses.
        rxv = gate.metrics["rxv_settle"]["weak-soak-end"]
        self.assertEqual(
            rxv["gw"], {"settled": 12, "changed": 1, "phase_changed": 0, "unsettled": 0}
        )
        addr = gate.metrics["member_addr"]["weak-soak-end"]
        self.assertEqual(addr["0102"], base64.b64encode(bytes([10, 42, 0, 2])).decode())

    def test_a_weak_member_dropping_out_fails_its_check(self):
        gate, rc, mesh = run_flow({"weak_drop"}, phases="soak", soak_min=5, weak="m2")
        self.assertIn("m2_stayed_listed", failed(gate, "weak-soak"))
        h = gate.metrics["weak-soak"]["health"]["members"]
        self.assertGreaterEqual(h["m2"]["gw_drops"], 2)
        self.assertIn(h["m2"]["gw_drops"] - h["m2"]["gw_rejoins"], (0, 1))  # may end unlisted
        self.assertGreater(h["m2"]["gw_unlisted_s"], 60)
        self.assertEqual(h["m1"]["gw_drops"], 0)
        self.assertEqual(verdicts(gate).get("soak"), "PASS")  # the strong soak before it
        self.assertEqual(mesh.nodes[2].txatten, 20)

    def test_pinned_mesh_power_is_set_and_undone(self):
        gate, rc, mesh = run_flow(phases="soak", soak_min=2, weak="m2", weak_pwr=0)
        self.assertEqual(verdicts(gate).get("weak-soak"), "PASS", verdicts(gate))
        ph = next(p for p in gate.phases if p.name == "weak-soak")
        self.assertIn("weak_pwr_pinned", [w for w, ok, _ in ph.checks if ok])
        self.assertFalse(mesh.nodes[2].txp_fixed)  # back to adaptive on the way out
        self.assertEqual(mesh.nodes[2].txatten, 20)

    def test_both_ends_of_a_link_are_pinned_and_undone(self):
        gate, rc, mesh = run_flow(phases="soak", soak_min=2, weak="gw,m2", weak_pwr=0)
        self.assertEqual(verdicts(gate).get("weak-soak"), "PASS", verdicts(gate))
        self.assertEqual(rc, 0)
        wd = gate.metrics["weak-soak"]["weak_db"]
        self.assertEqual(wd, {"base": {"gw": 20, "m2": 20}, "cap": 25, "pwr": 0})
        for i in (0, 2):  # gw and m2: back to the rig's cap, adaptive power again
            self.assertEqual(mesh.nodes[i].txatten, 20)
            self.assertFalse(mesh.nodes[i].txp_fixed)
        self.assertEqual(mesh.nodes[1].txatten, 20)  # m1 never touched
        # Pinned units still report their links (pwr_est=-1 must not drop the rows).
        links = gate.metrics["weak-soak"]["rssi_start"]
        self.assertEqual(len(links["gw"]), len(mesh.nodes) - 1, links)
        self.assertEqual(links["m2"][f"{mesh.nodes[0].node_id:04x}"]["pwr"], 0)

    def test_an_unconfirmed_cap_is_reported_and_not_soaked(self):
        gate, rc, _ = run_flow({"txatten_mute"}, phases="soak", soak_min=1, weak="m2")
        self.assertIn("weak_applied", failed(gate, "weak-soak"))
        self.assertIn("cleanup-weak", verdicts(gate))  # TXATTEN 0 never confirmed either
        self.assertEqual(rc, 1)

    def test_identity_mismatch_still_leaves_every_unit(self):
        gate, rc, mesh = run_flow(phases="fight-two", mismatch=("m1", "get_fx_snapshot"))
        self.assertEqual(rc, 1)
        self.assertEqual(verdicts(gate).get("identity"), "FAIL")
        self.assertTrue(
            all(not n.provisioned for n in mesh.nodes),
            [n.label for n in mesh.nodes if n.provisioned],
        )


class Core(unittest.TestCase):
    def test_nb_rows_without_a_power_estimate_are_kept(self):
        # A pinned unit (MESH TXP fixed) reports pwr_est=-1; the rig run r7 lost every row.
        txt = (
            "[mesh] nb id=226c mac=00:00:00:00:00:01 rssi=-29 rssi_avg=-28 age_ms=62 "
            "first_ms=-8164 rx=19138 tx_ok=3870 tx_fail=53 retries=1891 ch=11 advert=1 "
            "advert_age_ms=313 adv_ch=11 pwr=0 pwr_est=-1 pwr_windows=0 pwr_changes=0\r\n"
            "[mesh] nb id=f914 mac=00:00:00:00:00:02 rssi=-29 rssi_avg=-29 age_ms=108 "
            "first_ms=-1 rx=20186 tx_ok=3925 tx_fail=2 retries=307 ch=11 advert=1 "
            "advert_age_ms=802 adv_ch=11 pwr=8 pwr_est=93 pwr_windows=11 pwr_changes=10\r\n"
        )
        nb = core.nb_rssi(txt)
        self.assertEqual(set(nb), {"226c", "f914"})
        self.assertEqual(
            nb["226c"],
            {
                "rssi_avg": -28,
                "tx_ok": 3870,
                "tx_fail": 53,
                "retries": 1891,
                "pwr": 0,
                "pwr_changes": 0,
            },
        )
        self.assertEqual(nb["f914"]["pwr_changes"], 10)

    def test_capture_lines_take_the_day_nearest_the_pull(self):
        # Pulled just after midnight: a line from before it is yesterday's, one after today's.
        evs = core.parse_capture("23:59:59.900Z a\n00:00:00.100Z b", ref=core.DAY + 1.0)
        self.assertEqual([round(e.t, 1) for e in evs], [86399.9, 86400.1])
        # A capture whose first line is after midnight (no earlier line to unwrap from).
        evs = core.parse_capture("00:00:05.000Z c", ref=core.DAY + 6.0)
        self.assertEqual([e.t for e in evs], [core.DAY + 5.0])
        # Two days in: still the nearest day.
        evs = core.parse_capture("23:59:58.000Z d", ref=2 * core.DAY + 3.0)
        self.assertEqual([e.t for e in evs], [2 * core.DAY - 2.0])

    def test_capture_unwraps_midnight_and_splits_the_front_end(self):
        evs = core.parse_capture(
            "23:59:59.900Z [c6] [mt] step 5 us\n00:00:00.100Z [fx] t=1.00 frame=1\nnoise"
        )
        self.assertEqual([round(e.t, 1) for e in evs], [86399.9, 86400.1])
        self.assertEqual([e.src for e in evs], ["c6", "main"])
        self.assertEqual(core.steps(evs), [(evs[0].t, 5)])

    def test_agreement_compares_offsets_of_one_second(self):
        aps = {
            "a": [core.Ap(1.0, 5_000_000, 9_000_000, "synced")],
            "b": [core.Ap(1.0, 5_102_400, 9_102_700, "synced")],  # another beacon of that second
        }
        self.assertEqual(core.agreement(core.by_second(aps), ["a", "b"]), [(5, 300.0)])

    def test_reconverge_needs_a_run_in_gate(self):
        rel = [(10, 5000), (11, 200), (12, 3000), (13, 100), (14, 50), (15, 20)]
        self.assertEqual(core.reconverge(rel, 9.0, 1000, 3), 4.0)
        self.assertIsNone(core.reconverge(rel[:4], 9.0, 1000, 3))

    def test_integrator_start_wraps(self):
        a, b = core.Integ(0, 10.0, 3599.99), core.Integ(1, 11.0, 0.99)
        self.assertAlmostEqual(core.circ(b.start, a.start), 0.0, places=6)
        self.assertEqual(core.integ_reloads([a, b]), [])

    def test_fps_reset_counts_a_load(self):
        self.assertEqual(core.fps_resets([(0, 80), (1, 80), (2, 30), (3, 45), (4, 80)]), [2])


if __name__ == "__main__":
    unittest.main()
