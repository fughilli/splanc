"""Offline tests for the release-time iPhone Wi-Fi forget (harness/ios_wifi_release.py +
its call in hitl_client.Reservation.release). The shell line runs for real under bash
with a stand-in ios_ui.py; the ssh is faked."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import hitl_client
import ios_wifi_release

IPHONE = {"HITL_IOS_UDID": "00008120-TEST", "HITL_WIFI_SSID": "BenchAP"}


class HelperTests(unittest.TestCase):
    def test_applies_only_to_a_unit_with_an_iphone_and_a_network(self) -> None:
        self.assertTrue(ios_wifi_release.applies(IPHONE))
        self.assertFalse(ios_wifi_release.applies({"HITL_IOS_UDID": "x"}))
        self.assertFalse(ios_wifi_release.applies({"HITL_WIFI_SSID": "BenchAP"}))
        self.assertFalse(ios_wifi_release.applies({"HITL_UNIT_TYPE": "esp32c6"}))

    def test_opt_out(self) -> None:
        self.assertTrue(ios_wifi_release.enabled({}))
        for v in ("0", "false", "off"):
            self.assertFalse(ios_wifi_release.enabled({ios_wifi_release.ENV_OPT_OUT: v}))

    def test_command_names_no_network_and_bounds_the_runner(self) -> None:
        cmd = ios_wifi_release.forget_cmd(ui_path="/tmp/r/ios_ui.py")
        self.assertNotIn("BenchAP", cmd)  # the session's own $HITL_WIFI_SSID
        self.assertIn(f"--runner-timeout {ios_wifi_release.RUNNER_TIMEOUT} wifi-forget", cmd)

    def _run(self, script: str, **kw) -> str:
        with tempfile.TemporaryDirectory() as d:
            ui = os.path.join(d, "sub", "ios_ui.py")
            os.makedirs(os.path.dirname(ui))
            with open(ui, "w") as f:
                f.write(script)
            if kw.pop("search", False):
                cmd = ios_wifi_release.forget_cmd(search_dir=d, **kw)
            else:
                cmd = ios_wifi_release.forget_cmd(ui_path=ui, **kw)
            cmd = cmd.replace("python3", sys.executable)
            out = subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=30)
            return ios_wifi_release.parse(out.stdout)

    def test_reports_the_forget(self) -> None:
        ok = 'print("[ui-runner] url=x"); print("[ui] wifi-forget BenchAP: forgot")\n'
        self.assertEqual(self._run(ok), "BenchAP: forgot")
        self.assertEqual(self._run(ok, search=True), "BenchAP: forgot")

    def test_reports_a_failure_without_raising(self) -> None:
        bad = 'import sys; sys.stderr.write("RuntimeError: no runner URL\\n"); sys.exit(1)\n'
        self.assertEqual(self._run(bad), "failed rc=1: RuntimeError: no runner URL")

    def test_no_ios_ui_is_unavailable(self) -> None:
        cmd = ios_wifi_release.forget_cmd(search_dir="/nonexistent-dir")
        out = subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=30)
        self.assertEqual(ios_wifi_release.parse(out.stdout), "unavailable (no ios_ui.py)")


class ReleaseTests(unittest.TestCase):
    """Reservation.release forgets the network on an iPhone unit, best effort."""

    def _res(self, unit_env):
        r = hitl_client.Reservation.__new__(hitl_client.Reservation)
        r.user, r.id, r.server, r._unit_env = "hitl", "abc123", "", unit_env
        r._unit = "ios-16e"
        r._tmp = "/tmp/hitl-res-abc123"
        r.cmds = []
        r.put = lambda local, name=None: f"{r._tmp}/{name}"

        def ssh(cmd, capture=False, timeout=None, _raw=False):
            r.cmds.append((cmd, timeout, _raw))
            return subprocess.CompletedProcess(cmd, 0, "wifi-forget: BenchAP: forgot\n", "")

        r.ssh = ssh
        return r

    def test_forgets_on_an_iphone_unit(self) -> None:
        r = self._res(dict(IPHONE))
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop(ios_wifi_release.ENV_OPT_OUT, None)
            r._ios_wifi_forget()
        self.assertEqual(len(r.cmds), 1)
        cmd, timeout, raw = r.cmds[0]
        self.assertTrue(raw)
        self.assertEqual(timeout, ios_wifi_release.REMOTE_TIMEOUT)
        self.assertIn("wifi-forget", cmd)

    def test_skips_other_units_opt_out_and_unprobed(self) -> None:
        r = self._res({"HITL_UNIT_TYPE": "esp32c6"})
        r._ios_wifi_forget()
        self.assertEqual(r.cmds, [])
        r = self._res(dict(IPHONE))
        with mock.patch.dict(os.environ, {ios_wifi_release.ENV_OPT_OUT: "0"}):
            r._ios_wifi_forget()
        self.assertEqual(r.cmds, [])
        r = self._res(None)
        r._ios_wifi_forget()
        self.assertEqual(r.cmds, [])

    def test_a_dead_ssh_never_raises(self) -> None:
        r = self._res(dict(IPHONE))

        def boom(*a, **k):
            raise OSError("ssh: connection refused")

        r.ssh = boom
        r._ios_wifi_forget()  # must not raise

    def test_release_forgets_before_the_scratch_dir_goes(self) -> None:
        order = []
        r = self._res(dict(IPHONE))
        r._hold_timer = None
        r._hb_stop = None
        r._keydir = None
        r.id = None  # no daemon POST in this test
        with mock.patch.multiple(
            r,
            _serial_fetch=lambda: order.append("serial"),
            _park_duts=lambda: order.append("park"),
            _ios_wifi_forget=lambda: order.append("forget"),
            _tmp_cleanup=lambda: order.append("tmp"),
            create=True,
        ):
            r.release()
        self.assertEqual(order, ["serial", "park", "forget", "tmp"])


if __name__ == "__main__":
    unittest.main()
