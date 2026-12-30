"""Offline tests for the P4 mesh member gate (pi/hitl/harness/hitl_p4_mesh_member.py).

Two fake boards (a gateway and a member) share one fake mesh. The member's catch-up
behaviour is either the fixed rule (#1416: a newer local load is kept) or the old one
(a catch-up puts the gateway's look back), and the gate must tell them apart. The
member's catch-up lines go to its reservation's serial capture, as on the rig.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import os
import subprocess
import tempfile
import threading
import time
import unittest

import hitl_p4_mesh_member as mm
import hitl_p4_release_gate as rg
import ota_core as oc
import websockets.asyncio.server as wss

GW = ("02:00:00:00:00:a1", "Led Widget A1A1A1")
MB = ("02:00:00:00:00:b2", "Led Widget B2B2B2")


class FakeMesh:
    """The mesh both fake boards are in."""

    def __init__(self, member_rule: str, mesh_time: bool = True, gw_stamps: bool = True) -> None:
        self.rule = member_rule  # "fixed" | "old"
        self.mesh_time = mesh_time
        self.gw_stamps = gw_stamps  # False: an older gateway (no change time in its catch-ups)
        self.provisioned: set[str] = set()
        self.look = {"gateway": "", "member": ""}
        self.local_newer = False  # the member's effect was loaded on it after the last share
        self.op = 0x100
        self.logs: dict[str, str] = {}
        self.app_leave_works = True
        self.explode_on: str | None = None  # a request arm that kills the gate's connection
        self.console_leaves: list[str] = []
        self.stale_until = 0.0  # the member's front-end copy of fx.pb is stale until then
        self.clock = 0  # the member's render ticks (fake capture timestamps)
        self.groups = 0  # the member's stored groups' hash (0 = none)
        self.map_keeps_groups = False  # True: a same-map re-upload keeps them (#1453)
        self.stored: set[str] = set()

    def serial(self, who: str, line: str) -> None:
        with open(self.logs[who], "a") as f:
            f.write(f"11:00:00.000Z [c6] {line}\n")

    def render(self, n: int) -> None:
        """The member renders: frame-timing lines, one a second."""
        with open(self.logs["member"], "a") as f:
            for _ in range(n):
                self.clock += 1
                f.write(
                    f"11:{self.clock // 60:02d}:{self.clock % 60:02d}.000Z [ft] r200:1/2/3 dt5 fps=200\n"
                )

    def catch_up(self) -> None:
        """The gateway catches the member up to its look."""
        if "member" not in self.provisioned or self.look["member"] == self.look["gateway"]:
            return
        self.op += 1
        if self.rule == "fixed" and time.monotonic() < self.stale_until:
            # The copy is stale: the catch-up waits for it (it comes in), then decides.
            self.serial(
                "member",
                f"[mesh] catch-up op={self.op:x} waited_ms=310 for this fixture's effect: known",
            )
        if self.rule == "fixed" and self.local_newer:
            known = self.mesh_time and self.gw_stamps  # unknown times keep the old rule
            if known:
                self.serial(
                    "member",
                    f"[mesh] scene apply op={self.op:x} catch_up=1 kept the local look (change_s=1234)",
                )
                return
        self.look["member"] = self.look["gateway"]
        self.local_newer = False
        self.serial(
            "member",
            f"[mesh] scene apply op={self.op:x} staged=0 late=0 catch_up=1 skipped=0 ok=1 code=0 fetch_ms=5 heap_min=1",
        )


class FakeBoard:
    def __init__(self, mesh: FakeMesh, role: str, who) -> None:
        self.mesh, self.role, self.who = mesh, role, who
        self.loop = asyncio.new_event_loop()
        ready = threading.Event()
        threading.Thread(target=self._run, args=(ready,), daemon=True).start()
        ready.wait(10)

    def _run(self, ready):
        asyncio.set_event_loop(self.loop)

        async def main():
            self.server = await wss.serve(self._handle, "127.0.0.1", 0)
            self.port = self.server.sockets[0].getsockname()[1]
            ready.set()
            await asyncio.Future()

        self.loop.run_until_complete(main())

    def _state(self, out) -> None:
        st = out.mesh.state
        mesh = self.mesh
        st.on = self.role in mesh.provisioned
        st.member = st.on
        st.phase = 3 if st.on else 0
        st.node = 1 if self.role == "gateway" else 2
        st.sync = 2 if mesh.mesh_time else 0
        st.mesh_s = 5000
        st.device_key = bytes(65)
        if self.role == "gateway" and "member" in mesh.provisioned:
            st.members.add(node=2)

    async def _handle(self, ws):
        mesh = self.mesh
        async for raw in ws:
            m = oc.pb.ClientMessage.FromString(raw)
            arm = m.WhichOneof("msg")
            out = oc.pb.ServerMessage()
            if arm == mesh.explode_on:
                raise RuntimeError(f"fake: {arm} blew up")
            if arm == "hello":
                out.welcome.mac, out.welcome.device_name = self.who
                out.welcome.features.append("mesh")
            elif arm == "get_mesh":
                self._state(out)
            elif arm == "mesh_admin":
                op = m.mesh_admin.WhichOneof("op")
                if op == "provision":
                    mesh.provisioned.add(self.role)
                    out.mesh.admin.provisioner_token = b"tok-" + self.role.encode()
                elif op == "unlock":
                    assert self.role == "gateway"
                    mesh.catch_up()  # a new app session: the gateway catches its members up
                elif op == "leave":  # the provisioner's token, or LOCKED (no unlocked session here)
                    if (
                        not mesh.app_leave_works
                        or m.mesh_admin.leave.provisioner_token != b"tok-" + self.role.encode()
                    ):
                        out.mesh.admin.error = 2
                        await ws.send(out.SerializeToString())
                        continue
                    mesh.provisioned.discard(self.role)
                else:
                    raise AssertionError(f"admin op {op!r}")
                out.mesh.admin.error = 0
            elif arm == "mesh_send":
                inner = oc.pb.ClientMessage.FromString(m.mesh_send.inner)
                eid = inner.submit_effect.effect_id
                mesh.look["gateway"] = mesh.look["member"] = eid
                mesh.local_newer = False
                out.mesh.result.op_id = m.mesh_send.op_id
                out.mesh.result.complete = True
                out.mesh.result.members.add(node=2)
            elif arm == "submit_effect":
                assert self.role == "member"
                if m.submit_effect.store:  # `store` keeps it, no load
                    mesh.stored.add(m.submit_effect.effect_id)
                    out.result_ready.map_id = m.submit_effect.effect_id  # as 1.19.3 answers
                    await ws.send(out.SerializeToString())
                    continue
                if m.submit_effect.activate:
                    mesh.look["member"] = m.submit_effect.effect_id
                    mesh.local_newer = True
                    mesh.stale_until = time.monotonic() + 0.6  # fx.pb rewritten
                    mesh.render(2)
                out.result_ready.map_id = m.submit_effect.effect_id
            elif arm == "load_stored_effect":
                eid = m.load_stored_effect.effect_id
                if eid not in mesh.stored:
                    out.error.code = "not_found"
                else:
                    mesh.look["member"] = eid
                    mesh.local_newer = True
                    out.result_ready.map_id = eid
            elif arm == "submit_groups":
                mesh.groups = 0x1234ABCD
                out.result_ready.map_id = m.submit_groups.groups.map_id
            elif arm == "get_stored_map":
                out.stored_map_chunk.total_len = 10
                out.stored_map_chunk.has_groups = mesh.groups != 0
                out.stored_map_chunk.groups_hash = mesh.groups
            elif arm == "get_hardware_config":
                out.hardware_config_state.channels.add(led_count=60)
            elif arm == "upload_chunk":
                if m.upload_chunk.last:
                    if not mesh.map_keeps_groups:
                        mesh.groups = 0  # a map upload drops the stored groups (1.19.3)
                    out.result_ready.map_id = "__meshmap"
                else:
                    out.chunk_ack.upload_id = m.upload_chunk.upload_id
                    out.chunk_ack.seq = m.upload_chunk.seq
            elif arm == "get_effect_uniforms":
                out.effect_uniforms.effect_id = mesh.look[self.role]
            else:
                continue
            await ws.send(out.SerializeToString())


class FakeReservation:
    def __init__(self, board: FakeBoard, serial_dir: str) -> None:
        self.board, self.dir = board, serial_dir
        self.forwards: list[str] = []

    def ssh(self, cmd, capture=False, timeout=None, **_):
        if "/dev/tcp/" in cmd:
            return subprocess.CompletedProcess(cmd, 0, "up\n", "")
        return subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=timeout)

    def acquire(self):
        self.held = True

    def release(self):
        self.held = False

    id = "fake"
    _unit = "u"

    def ssh_serialized(self, cmd, capture=False, timeout=None, **_):
        mesh = self.board.mesh
        if "MESH LEAVE" in cmd:  # typed on this unit's own console
            mesh.console_leaves.append(self.board.role)
            mesh.provisioned.discard(self.board.role)
            return subprocess.CompletedProcess(
                cmd,
                0,
                "[link] console -> front end: MESH LEAVE\n[c6] [mesh] left the mesh (console)\n",
                "",
            )
        assert cmd.startswith("hitl-monitor --reset"), cmd
        # The member reboots: its front end prints its identity, then the gateway catches it up.
        self.board.mesh.catch_up()
        return subprocess.CompletedProcess(
            cmd, 0, identity_line(getattr(self.board, "sku", "esp32p4-c6"), self.board.who), ""
        )

    def forward(self, host, port):
        self.forwards.append(host)
        return contextlib.nullcontext(self.board.port)

    def _serial_dir(self):
        return self.dir


def args(**kw):
    a = argparse.Namespace(
        scheme="ws",
        min_console_lines=0,
        prep_tar=None,
        log_dir=tempfile.mkdtemp(),
        server="x",
        owner="t",
        mesh_admin_tool=os.environ.get("MESH_ADMIN_TOOL", "/bin/false"),
        form_timeout=10,
        sync_timeout=10,
        catchup_timeout=6,
        play_timeout=4,
        reboots=1,
        race=0,
        race_timeout=20,
        race_burst=3,
        workarounds="",
    )
    for k, v in kw.items():
        setattr(a, k, v)
    return a


class FakeTool:
    mesh_id = 0x1234
    new = {"site_secret": "00" * 32, "admin_key": "04" + "00" * 64}

    def grant(self, *a):
        return b"g" * 16


def identity_line(sku: str, who) -> str:
    if sku == "esp32p4-c6":  # the P4 prints its front end's identity
        return f'[player] identity from the front end: {who[0].upper()} "{who[1]}"\n'
    return f'[player] identity {who[0]} / "{who[1]}"\n'  # a C6 player, its own


def gate(
    rule: str,
    mesh_time: bool = True,
    gw_stamps: bool = True,
    skus: tuple[str, str] = ("esp32p4-c6", "esp32p4-c6"),
) -> tuple[mm.MeshGate, FakeMesh]:
    mesh = FakeMesh(rule, mesh_time, gw_stamps)
    units = []
    for (role, who), sku in zip((("gateway", GW), ("member", MB)), skus):
        d = tempfile.mkdtemp()
        mesh.logs[role] = os.path.join(d, "dut0.log")
        with open(mesh.logs[role], "w") as f:
            f.write("11:00:00.000Z " + identity_line(sku, who))
        board = FakeBoard(mesh, role, who)
        board.sku = sku
        u = mm.Unit(role, args(), "u", sku, "x.tar", res=FakeReservation(board, d))
        u.host = "10.0.0.5" if role == "gateway" else "10.0.0.6"
        with open(mesh.logs[role]) as f:
            u.bind(f.read())
        units.append(u)
    mm.Tool = lambda path: FakeTool()  # noqa: E731 — no admin tool offline
    g = mm.MeshGate(args(), units=tuple(units), fx={"E1": b"1", "E2": b"2", "E3": b"3"})
    return g, mesh


def flow(g: mm.MeshGate) -> dict[str, str]:
    asyncio.run(g.flow())
    return {p.name: p.verdict for p in g.phases}


class MeshMemberFlowTest(unittest.TestCase):
    def test_fixed_member_passes(self):
        g, mesh = gate("fixed")
        v = flow(g)
        self.assertEqual(set(v.values()), {"PASS"}, v)
        self.assertEqual(mesh.look["member"], "E3")
        self.assertEqual(mesh.provisioned, set())

    def test_old_rule_member_fails_the_catch_ups(self):
        g, _ = gate("old")
        v = flow(g)
        self.assertEqual(v["session"], "FAIL", v)
        self.assertEqual(v["newer"], "PASS", v)
        for name in ("form", "synced", "share", "local", "leave"):
            self.assertEqual(v[name], "PASS", (name, v))

    def test_unsynced_mesh_time_is_not_a_pass(self):
        g, _ = gate("fixed", mesh_time=False)
        v = flow(g)
        self.assertEqual(v["synced"], "FAIL", v)
        self.assertNotEqual(v["session"], "PASS", v)

    def run_e2e(self, g):
        """run() as on hardware, flashing aside: acquire, setup (maps), every phase, the
        leave, the finally cleanup, release."""

        def bring_up(u, ph):
            ph.note(f"{u.label}: fake bring-up, bound to {u.identity}")

        for u in (g.g, g.m):
            u.bring_up = (lambda uu: lambda ph: bring_up(uu, ph))(u)
        rc = g.run()
        return rc, {p.name: p.verdict for p in g.phases}

    def workarounds(self, rule: str, keeps: bool = False):
        g, mesh = gate(rule)
        mesh.map_keeps_groups = keeps
        g.args.workarounds = "direct,store,map"
        rc, v = self.run_e2e(g)
        checks = {p.name: {c[0]: c[1] for c in p.checks} for p in g.phases}
        self.assertEqual(mesh.provisioned, set())
        return v, checks

    def test_workarounds_on_the_old_rule(self):
        v, c = self.workarounds("old")
        self.assertEqual(v["groups"], "PASS", v)
        for md in ("direct", "store", "map"):
            self.assertTrue(c[f"wa-{md}"]["e2_plays"], c)
            self.assertFalse(c[f"wa-{md}"]["e2_survives_catch_up"], c)  # every way clobbered
        self.assertTrue(c["wa-direct"]["groups_kept"], c)
        self.assertTrue(c["wa-store"]["groups_kept"], c)
        self.assertFalse(c["wa-map"]["groups_kept"], c)  # the map re-send drops them

    def test_workarounds_with_the_fix_survive(self):
        v, c = self.workarounds("fixed", keeps=True)
        self.assertEqual(set(v.values()), {"PASS"}, v)

    def test_end_to_end_run_passes_and_hands_back_clean(self):
        g, mesh = gate("fixed")
        rc, v = self.run_e2e(g)
        self.assertEqual(rc, 0, v)
        for name in (
            "setup",
            "form",
            "synced",
            "share",
            "local",
            "session",
            "reboot",
            "newer",
            "leave",
        ):
            self.assertEqual(v.get(name), "PASS", (name, v))
        self.assertEqual(mesh.provisioned, set())
        self.assertEqual(mesh.console_leaves, [])  # the app leave worked
        self.assertFalse(g.g.res.held or g.m.res.held)

    def test_reboot_loop_checks_every_reboot_and_records_timing(self):
        g, mesh = gate("fixed")
        g.args.reboots = 3
        orig = FakeReservation.ssh_serialized

        def with_timing(res, cmd, **kw):
            p = orig(res, cmd, **kw)
            if cmd.startswith("hitl-monitor --reset"):
                p = subprocess.CompletedProcess(
                    cmd,
                    0,
                    p.stdout
                    + "[link] C6 HELLO after 3949 ms\n"
                    + "[c6] [relay] fx copy gen=0 len=51 fetch_ms=12 boot_ms=4210\n",
                    "",
                )
            return p

        FakeReservation.ssh_serialized = with_timing
        try:
            rc, v = self.run_e2e(g)
        finally:
            FakeReservation.ssh_serialized = orig
        self.assertEqual(rc, 0, v)
        for name in ("reboot", "reboot-2", "reboot-3"):
            self.assertEqual(v.get(name), "PASS", (name, v))
        notes = [n for p in g.phases if p.name == "reboot-2" for n in p.notes]
        self.assertTrue(any("fetch_ms=12" in n for n in notes), notes)
        self.assertTrue(any("C6 HELLO after 3949" in n for n in notes), notes)
        self.assertEqual(mesh.provisioned, set())

    def test_race_forces_the_wait_keeps_e2_and_rendering(self):
        g, mesh = gate("fixed")
        g.args.race = 2
        rc, v = self.run_e2e(g)
        self.assertEqual(rc, 0, v)
        for name in ("race-1", "race-2"):
            self.assertEqual(v.get(name), "PASS", (name, v))
        self.assertEqual(mesh.look["member"], "E3")  # the newer share after the races
        self.assertEqual(mesh.provisioned, set())

    def test_race_fails_when_the_catch_up_clobbers(self):
        g, mesh = gate("old")
        g.args.race = 1
        g.args.race_timeout = 3
        rc, v = self.run_e2e(g)
        self.assertEqual(v["race-1"], "FAIL", v)
        self.assertEqual(mesh.provisioned, set())

    def test_app_leave_refused_falls_back_to_the_console(self):
        g, mesh = gate("fixed")
        mesh.app_leave_works = False
        rc, v = self.run_e2e(g)
        self.assertEqual(v["leave"], "PASS", v)
        self.assertEqual(sorted(mesh.console_leaves), ["gateway", "member"])
        self.assertEqual(mesh.provisioned, set())

    def test_a_crash_mid_run_still_leaves_the_mesh(self):
        g, mesh = gate("fixed")
        mesh.explode_on = "submit_effect"  # the local load dies mid-run
        rc, v = self.run_e2e(g)
        self.assertEqual(rc, 1, v)
        self.assertEqual(mesh.provisioned, set(), v)
        self.assertFalse(g.g.res.held or g.m.res.held)

    def test_a_kill_mid_run_still_leaves_the_mesh(self):
        g, mesh = gate("fixed")

        async def killed():
            raise SystemExit("signal 15")

        g.local = killed
        with self.assertRaises(SystemExit):
            self.run_e2e(g)
        self.assertEqual(mesh.provisioned, set())
        self.assertFalse(g.g.res.held or g.m.res.held)

    def test_a_broken_leave_phase_is_backstopped_before_release(self):
        g, mesh = gate("fixed")

        async def broken():
            raise SystemExit("signal 15 during the leave")

        g.leave = broken
        with self.assertRaises(SystemExit):
            self.run_e2e(g)
        self.assertEqual(sorted(mesh.console_leaves), ["gateway", "member"])
        self.assertEqual(mesh.provisioned, set())
        self.assertFalse(g.g.res.held or g.m.res.held)

    def test_mixed_ma_new_gateway_old_c6_member(self):
        """MA: gateway on the candidate, member a C6 on the previous release (old rule)."""
        g, mesh = gate("old", skus=("esp32p4-c6", "esp32c6"))
        rc, v = self.run_e2e(g)
        self.assertEqual(rc, 1, v)
        self.assertEqual(v["session"], "FAIL", v)  # the finding: the old member is clobbered
        for name in ("setup", "form", "synced", "share", "local", "newer", "leave"):
            self.assertEqual(v[name], "PASS", (name, v))
        self.assertEqual(mesh.provisioned, set())

    def test_mixed_mb_old_c6_gateway_new_member(self):
        """MB: gateway a C6 on the previous release (no change time), member on the candidate."""
        g, mesh = gate("fixed", gw_stamps=False, skus=("esp32c6", "esp32p4-c6"))
        rc, v = self.run_e2e(g)
        self.assertEqual(v["session"], "FAIL", v)  # unknown time: the old rule applies
        for name in ("setup", "form", "synced", "share", "local", "newer", "leave"):
            self.assertEqual(v[name], "PASS", (name, v))
        self.assertEqual(mesh.provisioned, set())

    def test_never_talks_to_another_board(self):
        g, _ = gate("fixed")
        g.m.identity = ("02:00:00:00:00:c3", "Led Widget C3C3C3")
        with open(g.m.res.dir + "/dut0.log", "w") as f:
            f.write('[player] identity from the front end: 02:00:00:00:00:C3 "Led Widget C3C3C3"\n')
        with self.assertRaises(rg.IdentityMismatch):
            asyncio.run(g.m.playing())

    def test_render_gaps_across_midnight(self):
        ft = "[ft] r80:1/2/3 w80:1/1/1 dt13 fps=%d sl=3-3\n"
        log = "23:59:58.500Z " + ft % 80 + "23:59:59.500Z " + ft % 60
        log += "boot\n00:00:01.500Z " + ft % 80
        self.assertEqual(mm.render_gaps(log), (3, 2.0, 60))


if __name__ == "__main__":
    unittest.main(verbosity=2)
