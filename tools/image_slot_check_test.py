"""image_slot_check: partition sizes from the real tables, and the over/under verdict."""

import os
import tempfile
import unittest

import image_slot_check as isc

P4 = """# Name,   Type, SubType,  Offset,   Size
nvs,      data, nvs,      0x9000,   0x5000
app0,     app,  ota_0,    0x10000,  0x300000
spiffs,   data, spiffs,   0x310000, 0xE0000
app1,     app,  ota_1,    0x400000, 0x300000
"""


class SlotCheckTest(unittest.TestCase):
    def test_parses_sizes(self):
        s = isc.slot_sizes(P4)
        self.assertEqual(s["app0"], 3 * 1024 * 1024)
        self.assertEqual(s["spiffs"], 0xE0000)
        self.assertEqual(
            isc.slot_sizes("a, app, ota_0, 0x10000, 1M\nb, data, nvs, , 24K")["a"], 1 << 20
        )
        self.assertEqual(isc.slot_sizes("b, data, nvs, 0x9000, 24K")["b"], 24 * 1024)

    def test_v1192_p4_image_is_over(self):
        # firmware-v1.19.2's P4 image: refused by every P4 lamp (too_large).
        slot, room = isc.check(3_147_472, isc.slot_sizes(P4), ["app0", "app1"])
        self.assertEqual((slot, room), (0x300000, -1744))
        self.assertGreater(isc.check(3_130_368, isc.slot_sizes(P4), ["app0", "app1"])[1], 0)

    def test_smallest_slot_wins_and_unknown_slot_fails(self):
        s = {"a": 100, "b": 90}
        self.assertEqual(isc.check(95, s, ["a", "b"]), (90, -5))
        with self.assertRaises(ValueError):
            isc.check(1, s, ["c"])

    def test_main_exit_codes(self):
        with tempfile.TemporaryDirectory() as d:
            csv = os.path.join(d, "p.csv")
            with open(csv, "w") as f:
                f.write("app0, app, ota_0, 0x10000, 0x10\n")
            ok, big = os.path.join(d, "ok.bin"), os.path.join(d, "big.bin")
            with open(ok, "wb") as f:
                f.write(b"\0" * 16)
            with open(big, "wb") as f:
                f.write(b"\0" * 17)
            self.assertEqual(isc.main([ok, csv, "app0"]), 0)
            self.assertEqual(isc.main([ok, csv, "app0", big, csv, "app0"]), 1)
            self.assertEqual(isc.main([ok, csv]), 2)
            self.assertEqual(isc.main(["--report-only", ok, csv, "app0", big, csv, "app0"]), 0)


if __name__ == "__main__":
    unittest.main()
