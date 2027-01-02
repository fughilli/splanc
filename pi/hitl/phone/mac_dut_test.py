"""Offline tests for mac_dut.py, the Mac bench's C6 console tools (no board, no port)."""

from __future__ import annotations

import os
import tempfile
import unittest

import mac_dut

MANIFEST = {
    "chip": "esp32c6",
    "flash_mode": "dio",
    "images": [
        {"offset": "0x0", "file": "boot.bin"},
        {"offset": "0x10000", "file": "app.bin"},
    ],
}


class EsptoolCmdTests(unittest.TestCase):
    def test_port_holders_parse_and_logger_match(self) -> None:
        self.assertEqual(mac_dut.parse_holders("p93037\nf5\np101\n"), [(93037, ""), (101, "")])
        self.assertEqual(mac_dut.parse_holders(""), [])
        d = "/tmp/hitl-serial-f2386315a73eadad"
        lg = f"/nix/store/x-python3/bin/python3 {d}/logger.py start {d}"
        self.assertTrue(mac_dut.LOGGER_CMD.search(lg))
        self.assertFalse(mac_dut.LOGGER_CMD.search("python3 -u ctrl_soak_env.py --lamps a=c6-blue"))
        self.assertFalse(mac_dut.LOGGER_CMD.search("esptool.py --port /dev/cu.usbmodem31101"))

    def test_v4_full_erase_native_usb_reset_and_every_image(self) -> None:
        cmd = mac_dut.esptool_cmd(MANIFEST, "/w", "/dev/cu.usbmodem1101", "4.8.1")
        self.assertEqual(cmd[:4], ["esptool.py", "--chip", "esp32c6", "--port"])
        self.assertIn("/dev/cu.usbmodem1101", cmd)
        self.assertEqual(cmd[cmd.index("--before") + 1], "usb_reset")
        self.assertEqual(cmd[cmd.index("--after") + 1], "hard_reset")
        self.assertIn("write_flash", cmd)
        self.assertIn("--erase-all", cmd)  # hitl-flash --erase-fs: the HITL clean slate
        self.assertEqual(cmd[cmd.index("--flash_mode") + 1], "dio")
        self.assertEqual(cmd[cmd.index("--flash_size") + 1], "keep")
        self.assertEqual(cmd[-4:], ["0x0", "/w/boot.bin", "0x10000", "/w/app.bin"])

    def test_v5_spells_everything_with_dashes(self) -> None:
        cmd = mac_dut.esptool_cmd(MANIFEST, "/w", "/dev/x", "5.0.2")
        for want in ("write-flash", "--flash-mode", "--flash-size", "usb-reset", "hard-reset"):
            self.assertIn(want, cmd)
        self.assertNotIn("write_flash", cmd)

    def test_p4_uses_esptool5_and_the_classic_reset(self) -> None:
        p4 = dict(MANIFEST, chip="esp32p4")
        cmd = mac_dut.esptool_cmd(p4, "/w", "/dev/cu.usbmodem5C94008577", "5.6.0")
        self.assertEqual(cmd[:3], ["esptool5", "--chip", "esp32p4"])
        self.assertEqual(cmd[cmd.index("--before") + 1], "default-reset")  # CH343 DTR/RTS
        self.assertEqual(cmd[cmd.index("--after") + 1], "hard-reset")
        self.assertIn("write-flash", cmd)
        self.assertIn("--erase-all", cmd)
        self.assertEqual(mac_dut.esptool_tool(MANIFEST), "esptool.py")

    def test_is_p4_by_bundle_chip_or_unit_env(self) -> None:
        old = os.environ.pop("HITL_CHIP", None)
        try:
            self.assertTrue(mac_dut.is_p4("esp32p4"))
            self.assertFalse(mac_dut.is_p4("esp32c6"))
            self.assertFalse(mac_dut.is_p4())
            os.environ["HITL_CHIP"] = "esp32p4"
            self.assertTrue(mac_dut.is_p4())
        finally:
            os.environ.pop("HITL_CHIP", None)
            if old is not None:
                os.environ["HITL_CHIP"] = old


class BootTests(unittest.TestCase):
    def test_a_lamp_that_listens_for_an_open_mesh_is_told_to_stop(self) -> None:
        said: list[bytes] = []

        class Port:
            left = [
                b"[mesh] discovery: heard nothing\r\n[mesh] discovery: in no me",
                b"sh (boot); listening for an open mesh to join\r\n[end]\r\n",
            ]

            def read(self, n):
                return self.left.pop(0) if self.left else b""

            def write(self, d):
                said.append(d)

            def flush(self):
                pass

        con = mac_dut.Console.__new__(mac_dut.Console)
        con.sp, con.buf = Port(), b""
        for line in con.lines(mac_dut.time.monotonic() + 5):
            if line == "[end]":
                break
        self.assertEqual(said, [b"MESH DISCOVER off\n"])

    def test_rom_line_or_app_banner_proves_the_boot(self) -> None:
        self.assertTrue(mac_dut.booted("rst:0x15 (USB_UART_HPSYS),boot:0xc (SPI_FAST_FLASH_BOOT)"))
        self.assertTrue(mac_dut.booted('[ble] advertising "Led Widget 4F56" as 98:88:E0'))
        self.assertFalse(mac_dut.booted("rst:0x15,boot:0x0 (USB_BOOT)\nwaiting for download"))

    def test_joined_lines_match_provisions(self) -> None:
        for line in (
            "[netstack] DHCP LEASE ACQUIRED — IP 192.168.2.23",
            "[netstack] TCP LISTEN on 192.168.2.23:443",
            "[wire] PROV re-received at IP 192.168.2.23",
        ):
            self.assertTrue(mac_dut.JOINED.search(line), line)


class TxattenTests(unittest.TestCase):
    def test_absent_empty_capped(self) -> None:
        self.assertEqual(mac_dut.txatten_db("/nonexistent/txatten"), 0)
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "db")
            for text, want in (("", 0), ("20\n", 20), ("40", 25)):
                with open(p, "w") as f:
                    f.write(text)
                self.assertEqual(mac_dut.txatten_db(p), want)


class ArgsTests(unittest.TestCase):
    def test_prov_takes_the_psk_from_a_file_never_argv(self) -> None:
        # Commands that use the port are logged by the serial capture: no PSK in argv.
        with self.assertRaises(SystemExit):
            mac_dut.main(["prov", "--ssid", "ap", "--pass", "x"])
        with self.assertRaises(SystemExit):
            mac_dut.main(["prov", "--ssid", "ap"])  # --pass-file is required


if __name__ == "__main__":
    unittest.main()
