"""The USB flash launchers (`p4_flash`, `ota_flash`) apply the storage rule (#2041): run each
against a stand-in esptool and look at the commands it gets."""

import os
import subprocess
import tempfile
import unittest

HEAD = 2 * 4096


def named(block):
    h = bytearray(b"\x5a" * HEAD)
    h[block * 4096 + 8 : block * 4096 + 16] = b"littlefs"
    return bytes(h)


class Launchers(unittest.TestCase):
    def calls(self, launcher, head):
        with tempfile.TemporaryDirectory() as d:
            log, path = os.path.join(d, "log"), os.path.join(d, "head")
            with open(path, "wb") as f:
                f.write(head)
            subprocess.run(
                [os.environ[launcher], "--port", "/dev/x"],
                env={**os.environ, "FAKE_LOG": log, "FAKE_HEAD": path},
                check=True,
            )
            with open(log) as f:
                return f.read().splitlines()

    def check(self, launcher, chip, area):
        def erases(calls):
            return [c for c in calls if "erase" in c]

        foreign = self.calls(launcher, b"\x5a" * HEAD)
        self.assertEqual(len(erases(foreign)), 1)
        self.assertTrue(foreign[2].endswith("erase-region " + area), foreign)
        # Read, read, erase, then the write: all to the same port and chip.
        self.assertEqual(len(foreign), 4)
        self.assertIn(" write-flash ", foreign[3])
        for c in foreign:
            self.assertIn("--port /dev/x", c)
            self.assertIn("--chip " + chip, c)
        for keep in (named(0), named(1), b"\xff" * HEAD, b"\x5a" * 100):
            calls = self.calls(launcher, keep)
            self.assertEqual(erases(calls), [])
            self.assertIn(" write-flash ", calls[-1])

    def test_p4(self):
        self.check("P4_LAUNCHER", "esp32p4", "0x310000 0xe0000")

    def test_c6_ota_layout(self):
        self.check("C6_LAUNCHER", "esp32c6", "0x160000 0x60000")


if __name__ == "__main__":
    unittest.main()
