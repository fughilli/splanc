"""Offline tests for fixture_restore: command construction and the restore flow on a
fake reservation (no hardware)."""

import subprocess
import unittest

import fixture_restore as fr


class FakeRes:
    """Records ssh commands; answers by the first matching (needle, rc, stdout) rule."""

    def __init__(self, rules):
        self.rules = rules
        self.cmds = []

    def ssh(self, cmd, capture=False, timeout=None):
        self.cmds.append(cmd)
        for needle, rc, out in self.rules:
            if needle in cmd:
                return subprocess.CompletedProcess(cmd, rc, out, "")
        return subprocess.CompletedProcess(cmd, 0, "", "")


IMG = "/var/lib/hitl/fixtures/coil-98888E715FC8.bin"


class TestCommands(unittest.TestCase):
    def test_restore_writes_the_whole_image_at_zero_to_the_resolved_port(self):
        cmd = fr.restore_cmd(IMG)
        self.assertIn(
            f"write_flash --flash_mode keep --flash_freq keep --flash_size keep 0x0 {IMG}", cmd
        )
        self.assertIn('--port "$PORT"', cmd)
        self.assertIn("--before usb_reset --after hard_reset", cmd)
        self.assertIn("HITL_ADAPTER_SERIAL", cmd)  # port from the board's serial, not a fixed path
        self.assertTrue(cmd.startswith("set -e;"))

    def test_restore_quotes_the_image_path(self):
        self.assertIn("'/tmp/a b.bin'", fr.restore_cmd("/tmp/a b.bin"))

    def test_target_of(self):
        self.assertEqual(fr.target_of("wss://192.168.4.20/ws"), ("192.168.4.20", 443))
        self.assertEqual(fr.target_of("wss://coil.local:8443/ws"), ("coil.local", 8443))
        self.assertEqual(fr.target_of("ws://10.0.0.5/ws"), ("10.0.0.5", 80))
        with self.assertRaises(ValueError):
            fr.target_of("not a url")

    def test_reachable_cmd_polls_the_host_port(self):
        cmd = fr.reachable_cmd("192.168.4.20", 443, 90)
        self.assertIn("create_connection(('192.168.4.20',443)", cmd)
        self.assertIn("end=time.time()+90", cmd)


class TestFlow(unittest.TestCase):
    def test_no_fixture_image_is_a_no_op(self):
        res = FakeRes([("HITL_FIXTURE_IMAGE", 0, "")])
        self.assertFalse(fr.restore_fixture(res, "wss://192.168.4.20/ws", log=lambda s: None))
        self.assertEqual(len(res.cmds), 1)  # only the env query

    def test_restore_then_wait_for_the_socket(self):
        res = FakeRes(
            [
                ("HITL_FIXTURE_IMAGE", 0, IMG + "\n"),
                ("write_flash", 0, "ok"),
                ("create_connection", 0, ""),
            ]
        )
        self.assertTrue(fr.restore_fixture(res, "wss://192.168.4.20/ws", log=lambda s: None))
        self.assertEqual(len(res.cmds), 3)
        self.assertIn("write_flash", res.cmds[1])
        self.assertIn("create_connection(('192.168.4.20',443)", res.cmds[2])

    def test_fixture_unit_needs_device_ws(self):
        res = FakeRes([("HITL_FIXTURE_IMAGE", 0, IMG)])
        with self.assertRaises(SystemExit):
            fr.restore_fixture(res, "", log=lambda s: None)

    def test_flash_failure_fails_the_run(self):
        res = FakeRes([("HITL_FIXTURE_IMAGE", 0, IMG), ("write_flash", 4, "")])
        with self.assertRaises(SystemExit):
            fr.restore_fixture(res, "wss://192.168.4.20/ws", log=lambda s: None)

    def test_unreachable_after_restore_fails_the_run(self):
        res = FakeRes(
            [("HITL_FIXTURE_IMAGE", 0, IMG), ("write_flash", 0, ""), ("create_connection", 1, "")]
        )
        with self.assertRaises(SystemExit):
            fr.restore_fixture(res, "wss://192.168.4.20/ws", log=lambda s: None)


if __name__ == "__main__":
    unittest.main()
