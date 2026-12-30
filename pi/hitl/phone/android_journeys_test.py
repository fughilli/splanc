"""Offline tests for the Android CI rep's DUT console handling (no reservation/hardware)."""

from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from unittest import mock

import android_journeys as aj


class _FakeRes:
    """Stands in for hitl_client.Reservation: the journey ssh and the log read-back."""

    def __init__(self, journey, dut_log: str) -> None:
        self.journey = journey
        self.dut_log = dut_log
        self.cmds: list[str] = []

    def ssh(self, cmd: str, capture: bool = False, timeout: float | None = None):
        self.cmds.append(cmd)
        if cmd == f"cat {aj.REMOTE_DUT_LOG}":
            return subprocess.CompletedProcess(cmd, 0, self.dut_log, "")
        return self.journey(cmd, timeout)


class DutExcerptTests(unittest.TestCase):
    def test_short_log_is_printed_whole(self) -> None:
        lines = [f"l{i}" for i in range(150)]
        self.assertEqual(aj.dut_excerpt(lines, failed=False), lines)
        self.assertEqual(aj.dut_excerpt(lines, failed=True), lines)

    def test_pass_keeps_head_and_tail(self) -> None:
        lines = [f"l{i}" for i in range(1000)]
        out = aj.dut_excerpt(lines, failed=False)
        self.assertEqual(out[: aj.DUT_PASS_LINES], lines[: aj.DUT_PASS_LINES])
        self.assertEqual(out[-aj.DUT_PASS_LINES :], lines[-aj.DUT_PASS_LINES :])
        self.assertIn("800 DUT lines omitted", out[aj.DUT_PASS_LINES])

    def test_failure_prints_far_more_than_a_pass(self) -> None:
        lines = [f"l{i}" for i in range(3000)]
        self.assertEqual(aj.dut_excerpt(lines, failed=True), lines)
        big = [f"l{i}" for i in range(20000)]
        out = aj.dut_excerpt(big, failed=True)
        self.assertEqual(len(out), aj.DUT_FAIL_HEAD + 1 + aj.DUT_FAIL_LINES)
        self.assertEqual(out[-1], "l19999")


class RunJourneysLogTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        env = mock.patch.dict(os.environ, {"TEST_UNDECLARED_OUTPUTS_DIR": self.tmp.name})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self.tmp.cleanup)
        self.saved = os.path.join(self.tmp.name, "android_dut_serial.log")
        self.log = "".join(f"dut line {i}\n" for i in range(1200))

    def _run(self, res):
        return aj._run_journeys(res, "wss://x/ws", "connect", "real", "", "ap", "pw")

    def test_failure_saves_the_whole_dut_log(self) -> None:
        res = _FakeRes(
            lambda c, t: subprocess.CompletedProcess(c, 1, "[phone] boom\n", ""), self.log
        )
        with self.assertRaises(SystemExit):
            self._run(res)
        with open(self.saved) as f:
            self.assertEqual(f.read(), self.log)
        # The journey command no longer truncates the log in-band.
        self.assertNotIn("truncated", res.cmds[0])
        self.assertIn(aj.REMOTE_DUT_LOG, res.cmds[0])

    def test_timeout_still_fetches_the_dut_log(self) -> None:
        def hang(c, t):
            raise subprocess.TimeoutExpired(c, t)

        with self.assertRaises(subprocess.TimeoutExpired):
            self._run(_FakeRes(hang, self.log))
        with open(self.saved) as f:
            self.assertEqual(f.read(), self.log)

    def test_pass_returns_the_passed_journeys_and_saves_the_log(self) -> None:
        ok = subprocess.CompletedProcess("", 0, "[phone] PASS connect\n", "")
        self.assertEqual(self._run(_FakeRes(lambda c, t: ok, self.log)), ["connect"])
        self.assertTrue(os.path.exists(self.saved))


class JoinWifiTests(unittest.TestCase):
    def _res(self, out: str) -> _FakeRes:
        return _FakeRes(lambda cmd, timeout: subprocess.CompletedProcess(cmd, 0, out, ""), "")

    def test_join_ok_passes_the_pin_through(self) -> None:
        res = self._res("before: ssid=HomeNet\nafter: ssid=amd-rig-ap\n")
        with mock.patch.object(aj, "_log"):
            aj._join_wifi(res, "amd-rig-ap", "pw", "1234")
        self.assertIn("HITL_ANDROID_PIN=1234", res.cmds[0])
        self.assertIn("ensure_phone_on_ap.py --ensure --ssid amd-rig-ap", res.cmds[0])

    def test_already_on_the_ap_passes(self) -> None:
        res = self._res("before: ssid=amd-rig-ap\nafter: ssid=amd-rig-ap (already on it)\n")
        with mock.patch.object(aj, "_log"):
            aj._join_wifi(res, "amd-rig-ap", "pw")

    def test_ui_confirmed_join_passes_when_the_ssid_is_unreadable(self) -> None:
        res = self._res(
            "before: ssid=unknown\njoining through the Settings UI\n"
            "after: ssid=amd-rig-ap (confirmed by the Settings-UI join)\n"
        )
        with mock.patch.object(aj, "_log"):
            aj._join_wifi(res, "amd-rig-ap", "pw")

    def test_failed_join_is_fatal_not_a_later_cert_error(self) -> None:
        res = self._res("before: ssid=HomeNet\nafter: ssid=HomeNet (could not join 'amd-rig-ap')\n")
        with mock.patch.object(aj, "_log"), self.assertRaises(SystemExit) as cm:
            aj._join_wifi(res, "amd-rig-ap", "pw", "1234")
        self.assertIn("amd-rig-ap", str(cm.exception))


MAC = aj.Session(root="/tmp/hitl-res-abc/android", darwin=True)


class MacSessionTests(unittest.TestCase):
    """A hitl-rig-mac-2 session: shared /tmp, no hitl-flash/ttyACM0, mac_dut.py instead."""

    def test_session_for_picks_the_reservations_own_dir_on_a_mac(self) -> None:
        class Res:
            tmp = "/tmp/hitl-res-abc"

        self.assertEqual(aj.session_for(Res(), {"os": "Linux"}), aj.LINUX)
        sess = aj.session_for(Res(), {"os": "Darwin"})
        self.assertEqual(sess, MAC)
        self.assertEqual(sess.dut_log, "/tmp/hitl-res-abc/android/android-dut.log")
        self.assertEqual(aj.LINUX.dut_log, aj.REMOTE_DUT_LOG)  # the container path is unchanged

    def test_journey_capture_uses_mac_dut_not_the_linux_tty(self) -> None:
        mac, linux = aj.capture_start(MAC), aj.capture_start(aj.LINUX)
        self.assertIn("mac_dut.py capture --out /tmp/hitl-res-abc/android/android-dut.log", mac)
        self.assertNotIn("/dev/ttyACM0", mac)
        self.assertNotIn("timeout ", mac)  # no GNU timeout on macOS
        self.assertIn("serial_pid=$!", mac)
        self.assertIn("/dev/ttyACM0", linux)

    def test_mac_journeys_run_in_the_reservation_dir_and_pin_the_improv_pick(self) -> None:
        ok = subprocess.CompletedProcess("", 0, "[phone] PASS connect\n", "")
        res = _FakeRes(lambda c, t: ok, "")
        res.dut_log_path = MAC.dut_log

        def ssh(cmd, capture=False, timeout=None):
            res.cmds.append(cmd)
            return ok

        res.ssh = ssh
        with mock.patch.object(aj, "_log"), mock.patch.object(aj, "_report_dut_log"):
            passed = aj._run_journeys(
                res, "wss://192.168.2.20/ws", "connect", "real", "", "ap", "pw", MAC, "LW 4F56"
            )
        self.assertEqual(passed, ["connect"])
        self.assertIn("cd /tmp/hitl-res-abc/android/phone", res.cmds[0])
        self.assertIn("--improv-name 'LW 4F56'", res.cmds[0])
        self.assertEqual(res.cmds[1], f"cat {MAC.dut_log}")

    def test_mac_provision_ships_the_psk_as_a_file_and_parses_the_lease(self) -> None:
        log = "[mac-dut] sending wired PROV\n[netstack] DHCP LEASE ACQUIRED — IP 192.168.2.23\n"
        res = _FakeRes(lambda c, t: subprocess.CompletedProcess(c, 0, log, ""), "")
        shipped = {}

        def put(local, name):
            with open(local) as f:
                shipped[name] = f.read()
            return f"/tmp/hitl-res-abc/{name}"

        res.put = put
        with mock.patch("sys.stdout"):
            url = aj._provision(res, "hitl-rig-mac-2", "s3 cret", 240, MAC)
        self.assertEqual(url, "http://192.168.2.23/")
        self.assertEqual(shipped, {"wifi.psk": "s3 cret"})
        self.assertNotIn("s3 cret", res.cmds[0])  # never on a logged command line
        self.assertIn("mac_dut.py prov --ssid hitl-rig-mac-2", res.cmds[0])
        self.assertIn("--pass-file /tmp/hitl-res-abc/wifi.psk", res.cmds[0])
        self.assertIn("rm -f /tmp/hitl-res-abc/wifi.psk", res.cmds[0])

    def test_mac_flash_failure_is_fatal(self) -> None:
        res = _FakeRes(lambda c, t: subprocess.CompletedProcess(c, 3, "no boot\n", ""), "")
        with mock.patch.object(aj, "_log"), self.assertRaises(SystemExit):
            aj._flash(res, 8.0, sess=MAC)
        self.assertIn("mac_dut.py flash /tmp/hitl-res-abc/android/fw/bundle.tar", res.cmds[0])

    def test_improv_name_from_the_boot_banner(self) -> None:
        log = '[ble] advertising "Led Widget 0B88" as x\nreboot\n[ble] advertising "HITL 7" as x\n'
        self.assertEqual(aj.improv_name(log), "HITL 7")
        self.assertEqual(aj.improv_name("no banner"), "")


class PhoneLogcatTests(unittest.TestCase):
    """The phone's logcat for the run is saved next to the DUT serial log."""

    def _res(self, replies: dict[str, tuple[int, str]]):
        def journey(cmd, _timeout):
            for key, (rc, out) in replies.items():
                if key in cmd:
                    return subprocess.CompletedProcess(cmd, rc, out, "")
            raise AssertionError(f"unexpected ssh: {cmd}")

        return _FakeRes(journey, "")

    def test_clock_is_read_from_the_phone_and_validated(self) -> None:
        res = self._res({"shell": (0, "12-20 06:38:07.000\n")})
        self.assertEqual(aj.phone_clock(res), "12-20 06:38:07.000")
        self.assertIn('adb -s "$HITL_ANDROID_SERIAL"', res.cmds[0])
        bad = self._res({"shell": (1, "error: device not found\n")})
        self.assertEqual(aj.phone_clock(bad), "")

    def test_dump_covers_the_run_or_falls_back_to_a_line_count(self) -> None:
        self.assertIn("-T '12-20 06:38:07.000'", aj.logcat_command("12-20 06:38:07.000"))
        self.assertIn("-b all", aj.logcat_command(""))
        self.assertIn("-t 20000", aj.logcat_command(""))

    def test_saved_to_the_test_outputs(self) -> None:
        res = self._res({"logcat": (0, "line1\nline2\n")})
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(
            os.environ, {"TEST_UNDECLARED_OUTPUTS_DIR": d}
        ):
            path = aj.save_phone_logcat(res, "12-20 06:38:07.000")
            self.assertEqual(path, os.path.join(d, aj.PHONE_LOGCAT))
            with open(path, encoding="utf-8") as f:
                self.assertEqual(f.read(), "line1\nline2\n")

    def test_a_dead_ssh_never_raises(self) -> None:
        def journey(cmd, _timeout):
            raise OSError("ssh: connection refused")

        res = _FakeRes(journey, "")
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(
            os.environ, {"TEST_UNDECLARED_OUTPUTS_DIR": d}
        ):
            self.assertEqual(aj.save_phone_logcat(res, ""), "")
        self.assertEqual(aj.phone_clock(res), "")


if __name__ == "__main__":
    unittest.main()
