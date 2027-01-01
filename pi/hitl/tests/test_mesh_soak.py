"""The long mesh run (pi/hitl/harness/hitl_mesh_soak.py) on three fake lamps and a fake rig,
and its judgement (mesh_soak_core) on console lines at given times."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import subprocess
import tempfile
import threading
import time
import unittest

import hitl_mesh_soak as ms
import hitl_p4_mesh_member as mm
import mesh_soak_core as core
import ota_core as oc
import websockets.asyncio.server as wss
from hitl_client import RigLost

WHO = {
    "p4": ("02:00:00:00:00:a1", "Led Widget A1"),
    "c6-a": ("02:00:00:00:00:b2", "Led Widget B2"),
    "c6-b": ("02:00:00:00:00:c3", "Led Widget C3"),
}


def stamp(line: str) -> str:
    t = time.time()
    return time.strftime("%H:%M:%S", time.gmtime(t)) + f".{int(t % 1 * 1000):03d}Z {line}\n"


class FakeRig:
    """Three lamps in one mesh, and the rig's queue. `commands` counts what reached the mesh;
    `on_command` runs at each one, so a fault comes at a fixed point of the run."""

    def __init__(self) -> None:
        self.nodes = {label: i + 1 for i, label in enumerate(WHO)}
        self.provisioned: set[str] = set()
        self.playing = ""
        self.deaf: set[str] = set()  # answer no mesh command
        self.down: set[str] = set()  # answer nobody
        self.lost = False  # the rig ended the hold
        self.queue = 0
        self.commands = 0
        self.entered: list[str] = []
        self.on_command = lambda n: None
        self.logs: dict[str, str] = {}
        self.boards = {label: FakeBoard(self, label) for label in WHO}

    def serial(self, label: str, line: str) -> None:
        with open(self.logs[label], "a") as f:
            f.write(stamp(line))


class FakeBoard:
    def __init__(self, rig: FakeRig, label: str) -> None:
        self.rig, self.label = rig, label
        self.result = None
        ready = threading.Event()
        threading.Thread(target=self._run, args=(ready,), daemon=True).start()
        assert ready.wait(10)

    def _run(self, ready) -> None:
        async def main():
            async with wss.serve(self._handle, "127.0.0.1", 0) as server:
                self.port = server.sockets[0].getsockname()[1]
                ready.set()
                await asyncio.Future()

        asyncio.run(main())

    async def _handle(self, ws) -> None:
        rig = self.rig
        async for raw in ws:
            if self.label in rig.down:
                return
            m = oc.pb.ClientMessage.FromString(raw)
            arm, out = m.WhichOneof("msg"), oc.pb.ServerMessage()
            if arm == "hello":
                out.welcome.mac, out.welcome.device_name = WHO[self.label]
            elif arm == "get_hardware_config":
                out.hardware_config_state.channels.add(led_count=60)
            elif arm == "upload_chunk":
                if m.upload_chunk.last:
                    out.result_ready.map_id = "__meshmap"
                else:
                    out.chunk_ack.upload_id = m.upload_chunk.upload_id
                    out.chunk_ack.seq = m.upload_chunk.seq
            elif arm == "get_effect_uniforms":
                out.effect_uniforms.effect_id = rig.playing
            elif arm == "get_mesh":
                st = out.mesh.state
                st.on = self.label in rig.provisioned
                st.node = rig.nodes[self.label]
                st.phase, st.sync = (3, 2) if st.on else (0, 0)
                st.device_key = bytes(65)
                for other in rig.provisioned - {self.label}:
                    st.members.add(node=rig.nodes[other])
                if self.result is not None:
                    st.last_result.CopyFrom(self.result)
            elif arm == "mesh_admin":
                op = m.mesh_admin.WhichOneof("op")
                if op == "provision":
                    rig.provisioned.add(self.label)
                    out.mesh.admin.provisioner_token = b"tok"
                elif op == "leave":
                    rig.provisioned.discard(self.label)
                out.mesh.admin.error = 0
            elif arm == "mesh_send":
                self._send(m.mesh_send)
                out.mesh.state.on = True  # taken; the result comes with a later get_mesh
            else:
                raise AssertionError(arm)
            await ws.send(out.SerializeToString())

    def _send(self, send) -> None:
        rig = self.rig
        inner = oc.pb.ClientMessage.FromString(send.inner)
        if inner.WhichOneof("msg") == "submit_effect":
            rig.playing = inner.submit_effect.effect_id
        else:
            rig.commands += 1
            rig.entered.append(self.label)
            rig.on_command(rig.commands)
        res = oc.pb.ServerMessage().mesh.result
        res.op_id = send.op_id
        for other in rig.provisioned - {self.label}:
            missing = other in rig.deaf | rig.down
            res.members.add(node=rig.nodes[other], status=1 if missing else 0)
        self.result = res


class FakeReservation:
    id, _unit = "fake", "u"

    def __init__(self, rig: FakeRig, label: str, serial_dir: str) -> None:
        self.rig, self.label, self.dir = rig, label, serial_dir

    def ssh(self, cmd, capture=False, timeout=None, **_):
        if self.rig.lost:
            raise RigLost("rig-lost: fake")
        if "/dev/tcp/" in cmd:
            up = "down" if self.label in self.rig.down else "up"
            return subprocess.CompletedProcess(cmd, 0, up + "\n", "")
        return subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=timeout)

    def ssh_serialized(self, cmd, capture=False, timeout=None, **_):
        raise RuntimeError("fake: no console")  # only a lamp that is down gets this far

    def forward(self, host, port):
        return contextlib.nullcontext(self.rig.boards[self.label].port)

    def _serial_dir(self):
        return self.dir


class FakeTool:
    mesh_id = 0x1234
    new = {"site_secret": "00" * 32, "admin_key": "04" + "00" * 64}

    def grant(self, *a):
        return b"g" * 16


class TickSoak(ms.Soak):
    """Its time is the commands that reached the mesh, so a slow machine changes nothing."""

    def now(self) -> float:
        return max(0, self.rig.commands - 1) * self.args.period


class RunTest(unittest.TestCase):
    def soak(self, rig: FakeRig, seconds: float = 1.0, **kw) -> tuple[int, dict, str]:
        self.out = tempfile.mkdtemp()
        args = ms.parse_args(
            ["--server", "x", "--units", "p", "a", "b", "--p4-tar", "x", "--c6-tar", "x"]
            + ["--out", self.out, "--scheme", "ws", "--soak-seconds", str(seconds)]
            + ["--period", "0.05", "--report-every", "0.2", "--yield-after", "0"]
            + ["--read-every", "0.3"]
            + ["--form-timeout", "5"]
        )
        lamps = []
        for label in WHO:
            d = tempfile.mkdtemp()
            rig.logs[label] = os.path.join(d, "dut0.log")
            rig.serial(label, "rst:0x1 (POWERON)")  # setup's own restart must not count
            sku = "esp32p4-c6" if label == "p4" else "esp32c6"
            u = mm.Unit(label, args, "u", sku, "x", res=FakeReservation(rig, label, d))

            def bring_up(ph, u=u, label=label):
                u.identity, u.host = WHO[label], "10.0.0.5"
                ph.check(f"{label}_up", True)

            u.bring_up = bring_up
            lamps.append(ms.Lamp(u))
        soak = TickSoak(args, lamps, FakeTool(), b"fxb", lambda: rig.queue)
        soak.rig = rig
        rc = soak.run()
        with open(os.path.join(self.out, "results.json")) as f:
            rec = json.load(f)
        with open(os.path.join(self.out, "summary.txt")) as f:
            return rc, rec, f.read()

    def failed(self, rec: dict) -> list[str]:
        return [c["name"] for c in rec["checks"] if c["verdict"] == "FAIL"]

    def test_clean_run_passes_and_sends_through_every_lamp(self):
        rig = FakeRig()
        rig.on_command = lambda n: [rig.serial(x, f"[mesh] line {n}") for x in WHO]
        rc, rec, text = self.soak(rig)
        self.assertEqual((rc, rec["verdict"], rec["ended"]), (0, "PASS", "full time"), text)
        self.assertEqual(set(rig.entered), set(WHO))
        for label, lamp in rec["lamps"].items():
            self.assertEqual(lamp["commands_by_hour"], {"0": rig.commands}, label)
            self.assertEqual(lamp["missed_by_hour"], {})
            self.assertEqual(lamp["restarts"], [])
            self.assertGreater(lamp["console_lines"], 0)
            self.assertTrue(os.path.exists(os.path.join(self.out, f"serial-{label}.log")))
        self.assertEqual(rig.provisioned, set())  # every lamp left the mesh
        shown = {c["name"]: c["verdict"] for c in rec["checks"]}
        self.assertEqual(shown["group_key_renewals"], "NOT_SHOWN")
        self.assertEqual(shown["lease_renewals"], "NOT_SHOWN")

    def test_a_restart_fails(self):
        rig = FakeRig()

        def at(n):
            rig.serial("c6-b", "rst:0xc (SW_CPU)" if n == 5 else "[mesh] fine")

        rig.on_command = at
        rc, rec, text = self.soak(rig)
        self.assertEqual(rc, 1, text)
        self.assertEqual(self.failed(rec), ["c6-b.no_restart"])

    def test_a_deaf_member_is_its_own_miss_only(self):
        rig = FakeRig()
        rig.on_command = lambda n: rig.deaf.add("c6-a") if n == 4 else None
        _, rec, _ = self.soak(rig)
        self.assertTrue(rec["lamps"]["c6-a"]["missed_by_hour"])
        self.assertEqual(rec["lamps"]["p4"]["missed_by_hour"], {})
        self.assertEqual(rec["lamps"]["c6-b"]["missed_by_hour"], {})

    def test_a_lamp_that_is_gone_does_not_stop_the_others(self):
        rig = FakeRig()
        rig.on_command = lambda n: rig.down.add("p4") if n == 4 else None
        rc, rec, _ = self.soak(rig)
        self.assertEqual(rc, 1)  # it may still be in the mesh
        self.assertEqual(rec["phases"][-1]["verdict"], "FAIL")
        self.assertTrue(rec["lamps"]["p4"]["missed_by_hour"])
        self.assertTrue(rec["lamps"]["p4"]["reconnects"])
        self.assertEqual(rec["lamps"]["c6-a"]["missed_by_hour"], {})
        self.assertGreater(rig.commands, 6)

    def test_a_lamp_out_of_the_mesh_fails(self):
        rig = FakeRig()
        rig.on_command = lambda n: rig.provisioned.discard("c6-b") if n == 4 else None
        rc, rec, _ = self.soak(rig)
        self.assertEqual(rc, 1)
        self.assertIn("c6-b.in_mesh", self.failed(rec))

    def test_gives_the_boards_back_to_somebody_who_waits(self):
        rig = FakeRig()
        rig.on_command = lambda n: setattr(rig, "queue", 1) if n == 5 else None
        rc, rec, text = self.soak(rig, seconds=60)
        self.assertEqual((rc, rec["verdict"]), (3, "NO_FAULT_SO_FAR"), text)
        self.assertIn("waits", rec["ended"])
        self.assertLess(rec["ran_s"], 30)
        self.assertEqual(rig.provisioned, set())

    def test_a_hold_the_rig_ended_keeps_what_ran(self):
        rig = FakeRig()
        rig.on_command = lambda n: setattr(rig, "lost", True) if n == 5 else None
        rc, rec, text = self.soak(rig, seconds=60)
        self.assertEqual((rc, rec["verdict"]), (3, "NO_FAULT_SO_FAR"), text)
        self.assertEqual(rec["ended"], "the rig ended the hold")
        self.assertGreaterEqual(rec["lamps"]["p4"]["commands_by_hour"]["0"], 5)


HEAP = "[player-netstack] map=60 leds heap=40000 max={} min={} rekeys={} tls=1/2"
STACK = "[stack] free loopTask={} render=900 wifi=0 internal=5000 dma_max=4000"


class JudgeTest(unittest.TestCase):
    def watch(self, *lines) -> core.LampWatch:
        w = core.LampWatch("c6-a")
        for t, text in lines:
            w.line(t, text)
        return w

    def verdicts(self, w: core.LampWatch, ran: float) -> dict[str, str]:
        for t in range(0, int(ran) + 1, 10):
            w.command(t, True)
        w.membership(10, "")
        return {c.name.removeprefix("c6-a."): c.verdict for c in core.judge([w], ran)}

    def test_low_marks_settle_in_the_first_hour(self):
        lines = [(10, HEAP.format(9000, 30000, 0)), (3500, HEAP.format(9000, 20000, 0))]
        self.assertEqual(
            self.verdicts(self.watch(*lines, (7300, HEAP.format(9000, 18976, 0))), 7300)[
                "low_marks"
            ],
            "PASS",
        )
        self.assertEqual(
            self.verdicts(self.watch(*lines, (7300, HEAP.format(9000, 18975, 0))), 7300)[
                "low_marks"
            ],
            "FAIL",
        )

    def test_a_short_run_does_not_show_the_low_marks(self):
        v = self.verdicts(self.watch((10, HEAP.format(9000, 30000, 0))), 3000)
        self.assertEqual(v["low_marks"], "NOT_SHOWN")

    def test_stack_and_dma_marks(self):
        w = self.watch((10, STACK.format(3000)), (4000, STACK.format(1900)))
        self.assertEqual(w.lows["stack.loopTask"].fall, 1100)
        self.assertNotIn("stack.wifi", w.lows)
        self.assertNotIn("stack.internal", w.lows)
        w = self.watch((1, "[ram] dma=9 dma_min=7 lp=1 lp_min=1"))
        self.assertEqual(w.lows["dma"].now, 7)
        w = self.watch((1, "[ram] DMA heap free=9 min=6"))
        self.assertEqual(w.lows["dma"].now, 6)

    def test_a_lost_boot_banner_is_still_a_restart(self):
        w = self.watch((10, HEAP.format(9, 20000, 0)), (100, HEAP.format(9, 30000, 0)))
        self.assertEqual(w.resets, [100])
        # with the banner: one restart, not two
        w = self.watch(
            (10, HEAP.format(9, 20000, 0)), (95, "rst:0x3"), (100, HEAP.format(9, 30000, 0))
        )
        self.assertEqual(w.resets, [95])

    def test_the_two_chips_of_a_p4_are_kept_apart(self):
        w = self.watch((1, HEAP.format(9, 300, 0)), (2, "[c6] " + HEAP.format(9, 900, 0)))
        self.assertEqual((w.resets, w.lows["heap"].now, w.lows["c6.heap"].now), ([], 300, 900))

    def test_renewals_are_logged_with_their_time(self):
        w = self.watch(
            (10, HEAP.format(9, 900, 3)),
            (3600, HEAP.format(9, 900, 5)),
            (4000, "[dhcp] lease RENEWED 10.0.0.5 (lease=3600s)"),
        )
        self.assertEqual(w.events["group_key_renewed"], [3600, 3600])
        self.assertEqual(w.events["lease_renewed"], [4000])
        v = self.verdicts(w, 4100)
        self.assertEqual((v["group_key_renewals"], v["lease_renewals"]), ("PASS", "PASS"))

    def test_silence_counts_up_to_the_end(self):
        w = self.watch((1, "[mesh] x"))
        w.command(10, True)
        w.command(20, False, "missing")
        self.assertEqual(
            {c.name: c.verdict for c in core.judge([w], 40)}["c6-a.not_silent"], "PASS"
        )
        self.assertEqual(
            {c.name: c.verdict for c in core.judge([w], 41)}["c6-a.not_silent"], "FAIL"
        )

    def test_no_console_shows_nothing_about_restarts(self):
        self.assertEqual(self.verdicts(core.LampWatch("c6-a"), 100)["no_restart"], "NOT_SHOWN")
        w = self.watch((1, "[capture] log size cap reached; capture truncated"))
        self.assertEqual(self.verdicts(w, 100)["no_restart"], "NOT_SHOWN")

    def test_yield_only_after_a_lasting_wait(self):
        y = core.YieldWatch(60)
        self.assertEqual(
            [y.wanted(t, n) for t, n in [(0, 1), (40, 1), (50, 0), (60, 1), (119, 1), (120, 1)]],
            [False] * 5 + [True],
        )


if __name__ == "__main__":
    unittest.main()
