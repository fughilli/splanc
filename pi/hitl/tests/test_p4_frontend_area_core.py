"""p4_frontend_area_core: payload split, the table with a squatter, late frames by phase
and the boot-log checks."""

import struct
import unittest

from p4_frontend_area_core import (
    PerfSample,
    bundle_at,
    check_boot,
    frames,
    image_len,
    late_by_phase,
    late_mark,
    late_verdict,
    table_with,
)


def image(n: int) -> bytes:
    hdr = bytearray(24)
    hdr[0], hdr[1], hdr[23] = 0xE9, 1, 1
    img = bytes(hdr) + struct.pack("<II", 0x40000000, n) + b"a" * n
    return img + b"\0" * (((len(img) + 1 + 15) & ~15) - len(img)) + b"h" * 32


def entry(label, typ, sub, off, size):
    return (
        b"\xaa\x50"
        + struct.pack("<BBII", typ, sub, off, size)
        + label.encode().ljust(16, b"\0")
        + b"\0" * 4
    )


class FrontEndAreaCoreTest(unittest.TestCase):
    def test_bundle_at(self):
        img = image(5000)
        self.assertEqual(image_len(img), len(img))
        pay = img + b"\xff" * ((-len(img)) % 0x1000) + b"C6B1zz"
        self.assertEqual(bundle_at(pay), 0x2000)
        self.assertIsNone(bundle_at(img))  # an older payload: the image alone

    def test_table_with(self):
        t = entry("app0", 0, 0x10, 0x10000, 0x300000) + b"\xeb\xeb" + b"\xff" * 14 + b"\0" * 16
        out = table_with(t, "squatter", 0x800000, 0x10000)
        self.assertEqual(len(out), 0xC00)
        self.assertEqual(struct.unpack_from("<BBII", out, 32 + 2), (1, 0x99, 0x800000, 0x10000))
        self.assertEqual(out[64:66], b"\xeb\xeb")

    def test_late_by_phase(self):
        # overruns are per report (the firmware resets them on each drain).
        s = [
            PerfSample(o, ov, 0, 100, 50) for o, ov in [(0, 0), (10, 1), (20, 1), (30, 2), (40, 0)]
        ]
        late = late_by_phase(s, 20)
        self.assertEqual((late.slot.reports, late.slot.late), (3, 2))
        self.assertEqual((late.area.reports, late.area.late), (2, 2))
        self.assertIn("too few", late_verdict(late))
        more = [PerfSample(i * 10, 1, 0, 1, 1) for i in range(10)]
        self.assertIsNone(late_verdict(late_by_phase(more, 45)))
        # Late frames that go up and down per window still count: the area's 3 per report
        # is worse than the slot's 1 though no report has more than its predecessor.
        worse = [
            PerfSample(i * 10, 1 if i < 5 else (5 if i % 2 else 1), 0, 1, 1) for i in range(10)
        ]
        self.assertIn("area", late_verdict(late_by_phase(worse, 45)))

    def test_late_by_phase_reports_a_resets_reboot_apart(self):
        # Slot: session 0, one late frame per report. Area: three forced resets, each new
        # session 9 late per report for its first 10 s (the reboot), then 1 like the slot.
        s = [PerfSample(i * 10, 1, 0, 1, 1, 0, 20 + i) for i in range(6)]
        for n in range(1, 4):
            for k in range(8):
                s.append(PerfSample(100 + n * 100 + k, 9 if k < 3 else 1, 0, 1, 1, n, k * 5.0))
        late = late_by_phase(s, 60)
        self.assertEqual(late.slot.reports, 6)
        self.assertEqual(late.area.reports, 3 * 5)  # t >= 15 s
        self.assertEqual(late.area.per_report(), 1.0)
        self.assertEqual(late.resumed.reports, 3 * 3)  # t 0, 5, 10 s
        self.assertEqual(late.resumed.per_report(), 9.0)
        self.assertIsNone(late_verdict(late))
        # Without the settle the reboots would be charged to writing the area.
        flat = [PerfSample(x.offset, x.overruns, 0, 1, 1) for x in s]
        self.assertIn("area", late_verdict(late_by_phase(flat, 60)))

    def test_late_mark(self):
        # Slot 20 reports alternating 0/2 (mean 1, spread ~1.03); area at 2.0 is within
        # 1 + 1.03, at 2.2 it isn't; 19 area reports are too few.
        slot = [PerfSample(i, 2 * (i % 2), 0, 1, 1) for i in range(20)]
        ok = slot + [PerfSample(100 + i, 2, 0, 1, 1) for i in range(20)]
        self.assertIsNone(late_mark(late_by_phase(ok, 50)))
        bad = slot + [PerfSample(100 + i, 3 if i < 4 else 2, 0, 1, 1) for i in range(20)]
        self.assertIn("spread", late_mark(late_by_phase(bad, 50)))
        few = slot + [PerfSample(100 + i, 0, 0, 1, 1) for i in range(19)]
        self.assertIn("too few", late_mark(late_by_phase(few, 50)))
        # No reset before session 0: its first seconds count (no settle).
        self.assertEqual(late_by_phase([PerfSample(0, 1, 0, 1, 1, 0, 0.0)], 50).slot.reports, 1)

    def test_frames(self):
        s = [
            PerfSample(-1, 1, 0, 0, 0, 0, 1.0, [100, 200, 300]),
            PerfSample(-1, 0, 1, 0, 0, 0, 2.0, [13_000_000]),
        ]
        f = frames(s)
        self.assertEqual(
            (f.reports, f.frames, f.median, f.worst, f.late, f.over_31ms),
            (2, 4, 300, 13_000_000, 2, 1),
        )
        self.assertEqual(frames([]).frames, 0)
        # The late scenario's phases keep their reports for these stats.
        late = late_by_phase([PerfSample(10, 0, 0, 1, 1), PerfSample(90, 0, 0, 1, 1)], 50)
        self.assertEqual((len(late.slot_samples), len(late.area_samples)), (1, 1))

    def test_check_boot(self):
        ok_area = (
            "Loaded app from partition at offset 0x400000\n"
            "[c6] front-end areas: flash 16 MB, 6 partitions: usable\n"
            "[link] C6 front end up over SDIO, image 01020304 (matches)\n"
        )
        self.assertEqual(check_boot(ok_area, areas=True, from_slot=False), [])
        self.assertTrue(check_boot(ok_area, areas=True, from_slot=True))
        slot = ok_area + "[c6] bundle: after the image in app1 (+0x2e5000)\n"
        self.assertEqual(check_boot(slot, areas=True, from_slot=True), [])
        refused = slot.replace(
            ": usable", ": NOT usable: the front end stays after the image in the slot"
        )
        self.assertEqual(check_boot(refused, areas=False, from_slot=True), [])
        self.assertTrue(
            check_boot(ok_area.replace("[link]", "[nolink]"), areas=True, from_slot=False)
        )


if __name__ == "__main__":
    unittest.main()
