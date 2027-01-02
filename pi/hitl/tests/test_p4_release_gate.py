"""Offline tests for the P4 release gate (pi/hitl/harness/hitl_p4_release_gate.py).

A fake board serves the player socket over plain ws behind a fake reservation, so the
gate's board handling runs without a rig:

- it talks only to the board bound from this reservation's own serial (front-end MAC +
  name), never to a board found by name on the shared AP;
- the trial-boot case that went wrong on the rig: the board goes away after
  ota_finish and ANOTHER board answers at its address. The gate must stop there,
  having sent that board nothing but a hello;
- the serial is read without stopping the reservation's capture.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import os
import signal
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

import hitl_p4_release_gate as g
import ota_core as oc
import serial_capture
import websockets.asyncio.server as wss

OURS = ("02:00:00:00:00:a1", "Led Widget A1A1A1")
OTHER_SAME_NAME = ("02:00:00:00:00:b2", "Led Widget A1A1A1")
OTHER = ("02:00:00:00:00:c3", "Led Widget C3C3C3")


def console(mac: str, name: str) -> str:
    return (
        '10:00:00.000Z [player] identity 02:00:00:00:00:ff / "x" build 0\n'
        f'10:00:01.000Z [player] identity from the front end: {mac.upper()} "{name}"\n'
    )


def package(version: int, size: int = 9000) -> bytes:
    image = bytes(i & 0xFF for i in range(size))
    head = struct.pack("<II", version, size) + hashlib.sha256(image).digest()
    head += struct.pack("<I", 0) + bytes(oc.MANIFEST_LEN - 44)
    return head + image


class FakeBoard:
    """One player socket; `who` is the board currently answering at that address."""

    def __init__(self, who):
        self.who = who
        self.up = True
        self.version = 1019003
        self.seen: dict[tuple, list[str]] = {}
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

    async def _handle(self, ws):
        who = self.who
        log = self.seen.setdefault(who, [])
        async for raw in ws:
            m = oc.pb.ClientMessage.FromString(raw)
            arm = m.WhichOneof("msg")
            log.append(arm)
            out = oc.pb.ServerMessage()
            if arm == "hello":
                out.welcome.mac, out.welcome.device_name = who
                out.welcome.features.append("ota_inapp")
            elif arm == "ota_begin":
                out.ota_status.state = oc.RECEIVING
                out.ota_status.offset = 0
                out.ota_status.max_chunk = 4096
                out.ota_status.slot_size = 1 << 20
            elif arm == "ota_chunk":
                out.ota_status.state = oc.RECEIVING
                out.ota_status.offset = m.ota_chunk.offset + len(m.ota_chunk.data)
                out.ota_status.slot_size = 1 << 20
            elif arm == "ota_finish":
                out.ota_status.state = oc.INSTALLED
                out.ota_status.slot_size = 1 << 20
                await ws.send(out.SerializeToString())
                self.on_finish()
                return
            elif arm == "get_ota_status":
                out.ota_status.mode = oc.MODE_APP
                out.ota_status.slot_size = 1 << 20
                out.ota_status.last_result = "ok"
                out.ota_status.app_version = self.version
            else:
                continue
            await ws.send(out.SerializeToString())

    def on_finish(self):
        pass


class FakeReservation:
    """Only what the gate's board handling uses. ssh runs locally, except the
    reachability probe, which answers from the fake board's state."""

    def __init__(self, board: FakeBoard, serial_dir: str):
        self.board = board
        self.forwards: list[tuple[str, int]] = []
        self.ssh_cmds: list[str] = []
        self.dir = serial_dir
        self.tmp = serial_dir

    def ssh(self, cmd, capture=False, timeout=None, **_):
        self.ssh_cmds.append(cmd)
        if "/dev/tcp/" in cmd:
            return subprocess.CompletedProcess(cmd, 0, "up\n" if self.board.up else "down\n", "")
        return subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=timeout)

    def forward(self, host, port):
        self.forwards.append((host, port))
        return contextlib.nullcontext(self.board.port)

    def _serial_dir(self):
        return self.dir


def args(**kw):
    a = argparse.Namespace(
        scheme="ws", min_console_lines=40, prep_tar=None, log_dir=tempfile.mkdtemp()
    )
    for k, v in kw.items():
        setattr(a, k, v)
    return a


def write_capture(d: str, text: str) -> None:
    with open(os.path.join(d, "dut0.log"), "w") as f:
        f.write(text)


class IdentityTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        write_capture(self.dir, console(*OURS))
        self.board = FakeBoard(OURS)
        self.res = FakeReservation(self.board, self.dir)
        self.gate = g.Gate(args(), res=self.res)
        self.gate.bind(console(*OURS))
        self.gate.host = "10.0.0.36"

    def test_binds_the_last_front_end_identity(self):
        text = console(*OTHER) + console(*OURS)
        self.assertEqual(g.fe_identity(text), OURS)
        self.assertIsNone(g.fe_identity('[player] identity 02:00:00:00:00:ff / "x"'))

    def test_own_board_is_accepted(self):
        self.gate.verify({"mac": OURS[0].upper(), "deviceName": OURS[1]})

    def test_same_name_other_board_aborts(self):
        with self.assertRaises(g.IdentityMismatch):
            self.gate.verify({"mac": OTHER_SAME_NAME[0], "deviceName": OTHER_SAME_NAME[1]})

    def test_new_identity_on_own_serial_is_taken(self):
        new = ("02:00:00:00:00:a2", OURS[1])
        write_capture(self.dir, console(*OURS) + console(*new))
        self.gate.verify({"mac": new[0], "deviceName": new[1]})
        self.assertEqual(self.gate.identity, new)

    def test_port_never_searches(self):
        self.board.up = False
        with self.assertRaises(ConnectionError):
            self.gate.port()
        self.assertEqual(self.res.forwards, [])
        self.board.up = True
        self.gate.port()
        self.assertEqual(self.res.forwards, [("10.0.0.36", 443)])

    def test_session_to_other_board_aborts(self):
        self.board.who = OTHER

        async def go():
            await g.Conn.open(self.gate.port(), 10, self.gate.verify)

        with self.assertRaises(g.IdentityMismatch):
            asyncio.run(go())
        self.assertEqual(self.board.seen[OTHER], ["hello"])

    def test_trial_boot_another_board_takes_the_address(self):
        """Gate run 5: during the trial boot another DUT answered at the address. The gate
        must stop with nothing sent to it but hello: no reads, no ota_begin."""
        board = self.board

        def finish():
            board.up = False

            def later():
                time.sleep(3)
                board.who = OTHER_SAME_NAME
                board.up = True

            threading.Thread(target=later, daemon=True).start()

        board.on_finish = finish
        link = g.WssLink(self.gate)
        with self.assertRaises(g.IdentityMismatch):
            asyncio.run(g.push_inapp(link, package(1019099), allow_downgrade=False, health_s=30))
        self.assertIn("ota_begin", board.seen[OURS])
        self.assertTrue(board.seen[OTHER_SAME_NAME])
        self.assertEqual(set(board.seen[OTHER_SAME_NAME]), {"hello"})
        self.assertEqual({h for h, _ in self.res.forwards}, {"10.0.0.36"})

    def test_trial_boot_own_board_comes_back(self):
        board = self.board

        def finish():
            board.up = False
            board.version = 1019099

            def later():
                time.sleep(3)
                board.up = True

            threading.Thread(target=later, daemon=True).start()

        board.on_finish = finish
        r = asyncio.run(
            g.push_inapp(g.WssLink(self.gate), package(1019099), allow_downgrade=False, health_s=30)
        )
        self.assertEqual(r["outcome"], "ok")
        self.assertEqual(set(board.seen), {OURS})


class SerialTest(unittest.TestCase):
    def test_capture_is_read_without_stopping_it(self):
        d = tempfile.mkdtemp()
        write_capture(
            d, console(*OURS) + "10:00:02.000Z [link] C6 front end up over SDIO (image 0badc0de)\n"
        )
        logger = subprocess.Popen(["sleep", "60"])
        try:
            with open(os.path.join(d, "pid"), "w") as f:
                f.write(str(logger.pid))
            gate = g.Gate(args(), res=FakeReservation(FakeBoard(OURS), d))
            for _ in range(2):
                text = gate.capture_text()
                self.assertIn("identity from the front end", text)
            self.assertIsNone(logger.poll(), "the capture was stopped")
            self.assertTrue(os.path.exists(os.path.join(d, "pid")))
            cmd = gate.res.ssh_cmds[-1]
            self.assertNotIn("logger.py", cmd)
            self.assertNotEqual(cmd, serial_capture.fetch_cmd(d))
        finally:
            logger.send_signal(signal.SIGTERM)
            logger.wait()

    def test_short_console_is_not_verified(self):
        gate = g.Gate(args(), res=FakeReservation(FakeBoard(OURS), tempfile.mkdtemp()))
        gate.identity = OURS
        ph = g.Phase("upgrade")
        ph.check("outcome", True)
        gate.console_checks(ph, "one line\n")
        self.assertEqual(ph.verdict, "NOT_VERIFIED")
        ph2 = g.Phase("upgrade")
        gate.console_checks(ph2, console(*OTHER) * 30)
        self.assertEqual(ph2.verdict, "FAIL")  # another board's identity on our serial

    def test_c6_update_lines(self):
        t = "[link] C6 runs image 8344c287, this P4 carries 121b64f9: flashing the C6\n"
        self.assertEqual(g.C6_UPDATE_RE.findall(t), [("8344c287", "121b64f9", "flashing the C6")])


class MeshMemberLogTest(unittest.TestCase):
    """The mesh member gate's reading of the member's catch-up lines (mesh_blob.rs)."""

    def test_kept_and_applied(self):
        import hitl_p4_mesh_member as mm

        kept = "11:00:00.000Z [c6] [mesh] scene apply op=2bc catch_up=1 kept the local look (change_s=8812)"
        applied = (
            "11:00:00.000Z [c6] [mesh] scene apply op=2bd staged=0 late=0 catch_up=1 skipped=0 ok=1 "
            "code=0 fetch_ms=12 heap_min=70000"
        )
        self.assertEqual(mm.KEPT_RE.findall(kept), ["8812"])
        self.assertEqual(mm.APPLY_RE.findall(kept), [])
        self.assertEqual(mm.APPLY_RE.findall(applied), [("1", "0", "1")])


class RestartsTest(unittest.TestCase):
    """--restarts N: N OTA hand-offs alternating the two main packages; panics are counted
    per hand-off and in a summary, and one panic doesn't stop the loop."""

    def run_restarts(self, consoles):
        gate = g.Gate(
            args(
                restarts=len(consoles),
                alt_pkg="alt.ota",
                alt_commit="aaa",
                new_pkg="new.ota",
                new_commit="nnn",
            ),
            res=FakeReservation(FakeBoard(OURS), tempfile.mkdtemp()),
        )
        calls = []

        def ota(name, pkg, *, allow_downgrade, want, commit, allow_console=()):
            calls.append((name, pkg, commit, allow_console))
            gate.last_console = consoles[len(calls) - 1]
            ph = g.Phase(name)
            ph.check("outcome", True, "ok")
            return ph, {"outcome": "ok"}

        gate.ota = ota
        return gate.restarts(), calls

    def test_alternates_the_packages_and_passes_clean(self):
        phases, calls = self.run_restarts(["boot ok"] * 4)
        self.assertEqual([c[1] for c in calls], ["alt.ota", "new.ota", "alt.ota", "new.ota"])
        self.assertTrue(all("panic" in c[3] for c in calls))
        self.assertEqual([p.verdict for p in phases], ["PASS"] * 5)
        self.assertEqual(phases[-1].name, "restarts")

    def test_a_handoff_panic_fails_its_restart_and_the_summary(self):
        crash = "Guru Meditation Error: Core  1 panic'ed (Store access fault)."
        phases, _ = self.run_restarts(["ok", crash, "ok"])
        self.assertEqual([p.verdict for p in phases], ["PASS", "FAIL", "PASS", "FAIL"])
        self.assertIn("1 panic(s) in 3", phases[-1].checks[0][2])


class OlderPackageTest(unittest.TestCase):
    """The phases that go back: what the new firmware refuses is checked as a refusal."""

    def run_phase(self, phase, running, version):
        d = tempfile.mkdtemp()
        path = os.path.join(d, "old.ota")
        with open(path, "wb") as f:
            f.write(package(version))
        gate = g.Gate(
            args(old_pkg=path, bad_pkg=path, new_pkg="new.ota", old_commit="ooo", new_commit="nnn"),
            res=FakeReservation(FakeBoard(OURS), d),
        )
        gate.running = running
        calls = []

        def ota(name, pkg, *, allow_downgrade, want, commit, allow_console=()):
            calls.append((name, want, commit))
            ph = g.Phase(name)
            ph.check("answer", True, want)
            return ph, {"outcome": want}

        gate.ota = ota
        return getattr(gate, phase)(), calls

    def test_back_to_the_last_release_from_a_development_build(self):
        _, calls = self.run_phase("downgrade", "1.19.5-40-gabcdef0123", 1019005)
        self.assertEqual(calls, [("downgrade", "ok", "ooo"), ("re-upgrade", "ok", "nnn")])

    def test_a_release_with_the_floor_refuses_the_last_one(self):
        for running in ("1.20.0", "1.20.0-rc1", "1.21.3"):
            _, calls = self.run_phase("downgrade", running, 1019005)
            self.assertEqual(calls, [("downgrade", "security_floor", "nnn")], running)
        _, calls = self.run_phase("downgrade", "1.21.3", 1020000)
        self.assertEqual(calls[0], ("downgrade", "ok", "ooo"))

    def test_a_bad_package_the_new_firmware_never_takes_is_not_a_rollback(self):
        phases, calls = self.run_phase("rollback", "0.0.0-dev", 1019000)
        self.assertEqual(calls, [("rollback", "radio_layout", "nnn")])
        self.assertEqual(phases[0].verdict, "NOT_VERIFIED")
        _, calls = self.run_phase("rollback", "0.0.0-dev", 1019901)
        self.assertEqual(calls, [("rollback", "rolled_back", "nnn")])


class DdpReceiverTest(unittest.TestCase):
    """--ddp-receiver: the sender's DDP output is retargeted to the receiver board, and the
    check is the receiver's own ddp_rx_frames delta; the receiver is always released."""

    def make(self, e0, e1, eth_ip="10.0.0.37"):
        gate = g.Gate(
            args(new_pkg="n", new_commit="c", ddp_receiver="p4-d", receiver_tar="t"),
            res=FakeReservation(FakeBoard(OURS), tempfile.mkdtemp()),
        )
        sent = []

        async def one(flat, expect, timeout=10.0):
            sent.append(flat)
            return {"txFrames": 900, "txErrors": 0}

        gate._one = one
        rx = argparse.Namespace(
            args=argparse.Namespace(device="p4-d"),
            eth_ip=eth_ip,
            released=False,
            closed=False,
        )
        reads = [e0, e1]

        async def rx_one(flat, expect, timeout=10.0):
            return reads.pop(0)

        class Res:
            id, _unit = "rid", "p4-d"

            def acquire(self):
                pass

            def release(self):
                rx.released = True

        rx.res = Res()
        rx._one = rx_one
        rx.setup = lambda: g.Phase("setup")
        rx._close_forward = lambda: setattr(rx, "closed", True)
        gate.rx_gate = rx
        return gate, rx, sent

    def test_counted_at_the_receiver(self):
        gate, rx, sent = self.make(
            {"ddpRxFrames": 100, "ddpRxBytes": "1000"},
            {"ddpRxFrames": 7100, "ddpRxBytes": "70001000"},
        )
        with mock.patch.object(g.time, "sleep"):
            ph = gate.ddp_to_board(g.Phase("ddp"))
        self.assertEqual(ph.verdict, "PASS")
        self.assertEqual(sent[0]["output"]["ip"], (10 << 24) | 37)
        self.assertEqual(sent[0]["output"]["port"], 4048)
        self.assertTrue(rx.released and rx.closed)
        self.assertEqual(gate.phases[-1].name, "ddp-receiver-setup")

    def test_a_receiver_address_off_the_link_is_never_sent_to(self):
        # 192.168.68.57 with its bytes swapped: an address on the internet.
        gate, rx, sent = self.make({}, {}, eth_ip="57.68.168.192")
        with mock.patch.object(g.time, "sleep"), self.assertRaisesRegex(ValueError, "57.68"):
            gate.ddp_to_board(g.Phase("ddp"))
        self.assertEqual(sent, [])
        self.assertTrue(rx.released and rx.closed)

    def test_the_container_address_is_the_target(self):
        gate, _, _ = self.make({}, {})
        gate.eth_ip = "10.0.0.36"
        for out, want in (
            ("10.0.0.1\n", (10 << 24) | 1),
            ("8.8.8.8\n", ValueError),
            ("", g.HarnessError),
        ):
            ssh = mock.Mock(return_value=argparse.Namespace(stdout=out, stderr=""))
            with mock.patch.object(gate.res, "ssh", ssh):
                if isinstance(want, int):
                    self.assertEqual(gate.ddp_target_ip(), want)
                else:
                    self.assertRaises(want, gate.ddp_target_ip)

    def test_nothing_arrived_fails(self):
        gate, rx, _ = self.make({"ddpRxFrames": 5}, {"ddpRxFrames": 5})
        with mock.patch.object(g.time, "sleep"):
            ph = gate.ddp_to_board(g.Phase("ddp"))
        self.assertEqual(ph.verdict, "FAIL")
        self.assertTrue(rx.released)

    def test_the_receiver_gate_gets_the_effect_and_its_own_unit(self):
        gate = g.Gate(
            args(
                ddp_receiver="p4-d",
                receiver_tar="rx.tar",
                receiver_commit="rc",
                old_tar="o",
                old_commit="oc",
                device="p4-c",
                server="s",
                owner="o",
            ),
            res=FakeReservation(FakeBoard(OURS), tempfile.mkdtemp()),
        )
        gate.fxb = b"fx"
        with mock.patch.object(g, "Reservation"):
            rx = gate.receiver()
        self.assertEqual(rx.fxb, b"fx")
        self.assertEqual(
            (rx.args.device, rx.args.old_tar, rx.args.old_commit), ("p4-d", "rx.tar", "rc")
        )
        self.assertEqual(gate.args.device, "p4-c")  # the sender's args are untouched

    def test_receiver_without_the_counter_fails(self):
        gate, rx, _ = self.make({}, {"txFrames": 1})
        with mock.patch.object(g.time, "sleep"):
            ph = gate.ddp_to_board(g.Phase("ddp"))
        self.assertEqual(ph.verdict, "FAIL")
        self.assertIn("no ddp_rx_frames", ph.checks[-1][2])


class InterruptTest(unittest.TestCase):
    """Ctrl-C stops the run: the link's retry loop re-raises a cancellation (what SIGINT
    becomes under asyncio.run) instead of retrying, and run() still releases."""

    def test_link_open_does_not_swallow_cancellation(self):
        gate = g.Gate(args(), res=FakeReservation(FakeBoard(OURS), tempfile.mkdtemp()))
        gate.port = lambda: 1234
        tries = []

        async def connect(*a, **kw):
            tries.append(1)
            raise asyncio.CancelledError()

        import websockets

        link = g.WssLink(gate)
        with mock.patch.object(websockets, "connect", connect):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(link.open(time.monotonic() + 60))
        self.assertEqual(len(tries), 1)

    def test_sigint_in_a_phase_releases_the_reservation(self):
        res = FakeReservation(FakeBoard(OURS), tempfile.mkdtemp())
        released = []
        res.release = lambda: released.append(1)
        res.acquire = lambda: None
        res.id, res.host, res._unit = "rid", "h", "p4-c"
        gate = g.Gate(args(phases="setup", fx_compile="x"), res=res)
        gate.args.phases = "upgrade"
        gate.setup = mock.Mock(side_effect=KeyboardInterrupt)
        with mock.patch.object(g, "compile_fx", return_value=b""):
            with self.assertRaises(KeyboardInterrupt):
                gate.run()
        self.assertEqual(released, [1])


class BootCleanTest(unittest.TestCase):
    """The setup's Ethernet-off boot check: the first boots after an fs erase must not crash."""

    def test_assert_crash_loop_is_caught(self):
        flog = (
            "[boot] reset_reason=POWERON\n"
            "assert failed: tcpip_send_msg_wait_sem /IDF/components/lwip/lwip/src/api/tcpip.c:454 (Invalid mbox)\n"
            "Guru Meditation Error: Core  1 panic'ed (Breakpoint). Exception was unhandled.\n"
        ) * 3
        self.assertEqual(g.crashes(flog), {"assert": 3, "panic": 3})

    def test_clean_boot_and_link_reopens_are_not_crashes(self):
        self.assertEqual(g.crashes("[eth] disabled\n[net] output ready\nreopening the link\n"), {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
