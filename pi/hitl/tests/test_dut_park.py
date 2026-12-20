"""Offline tests for the release-time DUT park (harness/dut_park.py + its call in
hitl_client.Reservation.release). The shipped parker runs for real under sh with a fake
esptool on PATH; no hardware."""

from __future__ import annotations

import os
import shlex
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import dut_park
import hitl_client

PY = f"PY={shlex.quote(sys.executable)}; "


class WhichDutsTests(unittest.TestCase):
    def test_native_usb_c6_units_are_parked(self) -> None:
        self.assertEqual(dut_park.park_indexes({"HITL_UNIT_TYPE": "esp32c6"}), [0])
        # A Mac bench unit names its C6 only by its USB serial (the chip MAC).
        mac = {"HITL_UNIT_TYPE": "android-phone", "HITL_ADAPTER_SERIAL": "98:88:E0:71:1B:88"}
        self.assertEqual(dut_park.park_indexes(mac), [0])

    def test_uart_bridge_boards_are_left_alone(self) -> None:
        p4 = {"HITL_UNIT_TYPE": "esp32p4", "HITL_ADAPTER_SERIAL": "5A7B012345"}
        self.assertEqual(dut_park.park_indexes(p4), [])

    def test_mixed_unit_parks_only_its_native_usb_duts(self) -> None:
        env = {
            "HITL_TTY": "/dev/ttyACM0",
            "HITL_ESPTOOL_BEFORE": "usb_reset",
            "HITL_TTY_1": "/dev/ttyACM1",
            "HITL_ESPTOOL_BEFORE_1": "default_reset",
            "HITL_TTY_2": "/dev/ttyACM2",
            "HITL_ADAPTER_SERIAL_2": "98:88:E0:71:5F:C8",
        }
        self.assertEqual(dut_park.park_indexes(env), [0, 2])

    def test_fixtures_are_never_parked_whatever_the_catalog_says(self) -> None:
        mac = {"HITL_ADAPTER_SERIAL": "98:88:E0:71:5F:C8"}
        # By name or type alone: no HITL_FIXTURE_IMAGE, no opt-out in the env.
        for name, utype in (
            ("coil", "coil"),
            ("coil", "esp32c6"),  # the mirror catalog types it as a plain pool board
            ("android-2m+coil", "android-phone-coil"),
            ("ios-15+coil", "ios-phone-coil"),
            ("lamp-1", "fixture"),
        ):
            env = dict(mac, HITL_UNIT_TYPE=utype)
            self.assertTrue(dut_park.is_fixture(env, name), (name, utype))
            self.assertEqual(dut_park.park_indexes(env, name), [], (name, utype))
        image = dict(mac, HITL_UNIT_TYPE="android-phone", HITL_FIXTURE_IMAGE="/x/coil.bin")
        self.assertEqual(dut_park.park_indexes(image, "android-2m"), [])
        # An ordinary lamp is parked.
        plain = dict(mac, HITL_UNIT_TYPE="android-phone")
        self.assertFalse(dut_park.is_fixture(plain, "android-2m"))
        self.assertEqual(dut_park.park_indexes(plain, "android-2m"), [0])

    def test_catalog_opt_out_per_dut(self) -> None:
        one = {"HITL_UNIT_TYPE": "esp32c6", "HITL_PARK_ON_RELEASE": "0"}
        self.assertEqual(dut_park.park_indexes(one, "c6-red"), [])
        two = {
            "HITL_TTY": "/dev/ttyACM0",
            "HITL_TTY_1": "/dev/ttyACM1",
            "HITL_UNIT_TYPE": "esp32c6",
            "HITL_PARK_ON_RELEASE_1": "0",
        }
        self.assertEqual(dut_park.park_indexes(two, "pair"), [0])

    def test_opt_out(self) -> None:
        self.assertTrue(dut_park.enabled({}))
        self.assertTrue(dut_park.enabled({"HITL_PARK_ON_RELEASE": "1"}))
        for off in ("0", "false", "off", "no"):
            self.assertFalse(dut_park.enabled({"HITL_PARK_ON_RELEASE": off}), off)


class ParkerTests(unittest.TestCase):
    """The shipped parker end to end, with a fake esptool.py that logs its argv."""

    def _run(self, indexes: list[int], env: dict[str, str], esptool_out: str, rc: int = 0):
        with tempfile.TemporaryDirectory() as d:
            calls = os.path.join(d, "calls")
            fake = os.path.join(d, "esptool.py")
            with open(fake, "w") as f:
                f.write(
                    "#!/bin/sh\n"
                    f'echo "$@" >> {shlex.quote(calls)}\n'
                    f"printf '%s\\n' {shlex.quote(esptool_out)}\n"
                    f"exit {rc}\n"
                )
            os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
            full = {"PATH": d + os.pathsep + os.environ.get("PATH", ""), **env}
            full["PYTHONPATH"] = os.pathsep.join(sys.path)  # pyserial, as the toolbox has it
            with mock.patch.object(dut_park.serial_capture, "PY_SELECT", PY):
                cmd = dut_park.park_cmd(indexes)
            p = subprocess.run(
                ["sh", "-c", cmd], env=full, capture_output=True, text=True, timeout=60
            )
            argv: list[str] = []
            if os.path.exists(calls):
                with open(calls) as f:
                    argv = f.read().splitlines()
        return p, dut_park.parse(p.stdout), argv

    def test_parks_each_named_dut_on_its_own_port(self) -> None:
        env = {"HITL_TTY": "/dev/ttyFAKE0", "HITL_TTY_1": "/dev/ttyFAKE1"}
        p, lines, argv = self._run([0, 1], env, "Hard resetting...\nStaying in bootloader.")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(
            lines, ["park: dut0 /dev/ttyFAKE0 parked", "park: dut1 /dev/ttyFAKE1 parked"]
        )
        self.assertEqual(len(argv), 2)
        for a, port in zip(argv, ("/dev/ttyFAKE0", "/dev/ttyFAKE1")):
            self.assertIn(f"--port {port}", a)
            self.assertIn("--before usb_reset --after no_reset chip_id", a)

    def test_only_the_named_duts(self) -> None:
        env = {"HITL_TTY": "/dev/ttyFAKE0", "HITL_TTY_1": "/dev/ttyFAKE1"}
        _, lines, argv = self._run([1], env, "Staying in bootloader.")
        self.assertEqual(lines, ["park: dut1 /dev/ttyFAKE1 parked"])
        self.assertEqual(len(argv), 1)

    def test_a_failed_connect_is_reported_after_one_retry(self) -> None:
        _, lines, argv = self._run(
            [0], {"HITL_TTY": "/dev/ttyFAKE0"}, "No serial data received.", rc=2
        )
        self.assertEqual(len(argv), 2)  # one retry, then report
        self.assertEqual(len(lines), 1)
        self.assertTrue(lines[0].startswith("park: dut0 /dev/ttyFAKE0 rc=2"), lines)

    def test_no_port_is_reported_not_raised(self) -> None:
        _, lines, argv = self._run([3], {"HITL_TTY": "/dev/ttyFAKE0"}, "")
        self.assertEqual(lines, ["park: dut3 - no port"])
        self.assertEqual(argv, [])


class ReleaseTests(unittest.TestCase):
    """Reservation.release parks before the POST, and never lets the park fail it."""

    def _res(self, unit_env):
        r = hitl_client.Reservation.__new__(hitl_client.Reservation)
        r.user, r.id, r.server, r._unit_env = "hitl", "abc123", "", unit_env
        r._unit = "c6-red"
        r.cmds = []

        def ssh(cmd, capture=False, timeout=None, _raw=False):
            r.cmds.append((cmd, timeout, _raw))
            return subprocess.CompletedProcess(cmd, 0, "park: dut0 /dev/ttyACM0 parked\n", "")

        r.ssh = ssh
        return r

    def test_parks_native_usb_units(self) -> None:
        r = self._res({"HITL_UNIT_TYPE": "esp32c6"})
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("HITL_PARK_ON_RELEASE", None)
            r._park_duts()
        self.assertEqual(len(r.cmds), 1)
        cmd, timeout, raw = r.cmds[0]
        self.assertTrue(raw)  # never wrapped in a serial-capture pause/resume
        self.assertEqual(timeout, dut_park.REMOTE_TIMEOUT)

    def test_skips_opt_out_non_native_and_unprobed(self) -> None:
        r = self._res({"HITL_UNIT_TYPE": "esp32c6"})
        with mock.patch.dict(os.environ, {"HITL_PARK_ON_RELEASE": "0"}):
            r._park_duts()
        self.assertEqual(r.cmds, [])
        r = self._res({"HITL_UNIT_TYPE": "esp32p4"})
        r._park_duts()
        self.assertEqual(r.cmds, [])
        r = self._res({"HITL_UNIT_TYPE": "esp32c6", "HITL_ADAPTER_SERIAL": "98:88:E0:71:5F:C8"})
        r._unit = "coil"  # mac-2's COIL, even where its catalog entry lacks the opt-out
        r._park_duts()
        self.assertEqual(r.cmds, [])
        r = self._res(None)  # the acquire-time probe never ran
        r._park_duts()
        self.assertEqual(r.cmds, [])

    def test_a_dead_ssh_never_raises(self) -> None:
        r = self._res({"HITL_UNIT_TYPE": "esp32c6"})

        def boom(*a, **k):
            raise OSError("ssh: connection refused")

        r.ssh = boom
        r._park_duts()  # must not raise


if __name__ == "__main__":
    unittest.main()
