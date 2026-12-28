"""The phone lanes' C6 console readers decode the player's deferred-log records: mac_dut's
Console, ios_serial_diag, ctrl_soak_dut's DutConsole and the Linux journey capture.
Offline, against a fake player console (//pi/hitl/tests:deflog_fake)."""

from __future__ import annotations

import contextlib
import importlib
import io
import os
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

import deflog_fake as fake

PORT = "/dev/fake"


def _image():
    img = fake.Image()
    recs = {
        "boot": img.record(b"[boot] reset_reason=%s\n", ("S", b"USB (11)")),
        "net": img.record(b"[net] t=%u rssi=%d\n", ("u", 42), ("i", -61)),
    }
    return img, recs


def _board(read_size=5):
    img, r = _image()
    script = [b"ESP-ROM:esp32c6\r\n", fake.frame(r["boot"]), b"text line\n", fake.frame(r["net"])]
    return fake.Board(script, img.string, img.build, read_size=read_size)


def _fresh(name: str, smod):
    sys.modules.pop(name, None)
    with mock.patch.dict(sys.modules, {"serial": smod}):
        return importlib.import_module(name)


def _visible(lines):
    return [ln for ln in lines if not ln.startswith(("[log] build=", "[logstr] "))]


WANT = ["ESP-ROM:esp32c6", "[boot] reset_reason=USB (11)", "text line", "[net] t=42 rssi=-61"]


class MacDutTest(unittest.TestCase):
    def test_console_lines_are_decoded(self) -> None:
        board = _board()
        smod = fake.serial_module({PORT: board})
        mac_dut = _fresh("mac_dut", smod)
        self.assertIsNotNone(mac_dut.Reader)
        with mock.patch.object(mac_dut, "open_port", lambda wait=15.0: smod.Serial(PORT, timeout=0.01)):
            con = mac_dut.Console()
            got = list(con.lines(time.monotonic() + 1.0))
        self.assertEqual(_visible(got), WANT)
        self.assertEqual(board.lines[0], "LOG ID")


class IosSerialDiagTest(unittest.TestCase):
    def test_monitor_only_prints_decoded_lines(self) -> None:
        board = _board()
        smod = fake.serial_module({PORT: board})
        disc = types.ModuleType("serial_discovery")
        disc.select_port = lambda *a, **k: types.SimpleNamespace(device=PORT)
        with mock.patch.dict(sys.modules, {"serial_discovery": disc}):
            diag = _fresh("ios_serial_diag", smod)
        out = io.StringIO()
        argv = ["ios_serial_diag.py", "--monitor-only", "--warmup", "0.8", "--seconds", "0.3"]
        with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out):
            self.assertEqual(diag.main(), 0)
        lines = [ln.split("] ", 1)[1] for ln in out.getvalue().splitlines() if ln.startswith("[+")]
        self.assertEqual(_visible(lines), WANT)


class CtrlSoakDutTest(unittest.TestCase):
    def test_dut_console_logs_decoded_lines(self) -> None:
        board = _board()
        smod = fake.serial_module({PORT: board})
        dut = _fresh("ctrl_soak_dut", smod)
        with tempfile.TemporaryDirectory() as d, mock.patch.object(
            dut, "_open", lambda mac, wait: smod.Serial(PORT, timeout=0.01)
        ):
            con = dut.DutConsole("lamp", "aa:bb", d).start()
            self.assertIsNotNone(con.wait(r"\[net\] t=42", 3.0, since=0))
            con.send("MESH INFO")
            con.close()
            with open(os.path.join(d, "lamp.serial.log"), encoding="utf-8") as f:
                log = f.read()
        lines = [s for _, s in con.lines if not s.startswith("[soak]")]
        self.assertEqual(_visible(lines), WANT)
        self.assertIn("[net] t=42 rssi=-61", log)
        self.assertIn("MESH INFO", board.lines)


class JourneyCaptureTest(unittest.TestCase):
    def test_linux_capture_decodes_and_stops_by_pidfile(self) -> None:
        import android_journeys as aj

        start = aj.capture_start(aj.LINUX)
        self.assertIn("'deflog_live'", start)  # dut_console's runner installs the decoder
        self.assertIn(f"echo $! > {aj.LINUX.dut_log}.pid", start)
        self.assertIn(f"> {aj.LINUX.dut_log} 2>&1 &", start)
        stop = aj.capture_stop(aj.LINUX)
        self.assertIn(f"cat {aj.LINUX.dut_log}.pid", stop)
        self.assertIn('kill "$serial_pid"', stop)

    def test_staging_carries_the_decoder(self) -> None:
        import ctrl_soak

        self.assertEqual(sorted(ctrl_soak.decoder_paths()), ["deflog_live.py", "logstrings.py"])


if __name__ == "__main__":
    unittest.main()
