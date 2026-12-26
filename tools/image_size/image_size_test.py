"""image_size on hand-built partition tables and bundles."""

import io
import json
import struct
import tarfile
import unittest

from image_size import Check, ota_image, parse_table, read_bundle, smallest_ota_slot, space_at


def entry(label, typ, sub, off, size):
    return (
        b"\xaa\x50"
        + struct.pack("<BBII", typ, sub, off, size)
        + label.encode().ljust(16, b"\0")
        + b"\0" * 4
    )


TABLE = (
    entry("nvs", 1, 2, 0x9000, 0x5000)
    + entry("otadata", 1, 0, 0xE000, 0x2000)
    + entry("app0", 0, 0x10, 0x10000, 0x300000)
    + entry("spiffs", 1, 0x82, 0x310000, 0xE0000)
    + entry("app1", 0, 0x11, 0x400000, 0x2F0000)
    + b"\xeb\xeb"
    + b"\xff" * 14
    + b"\0" * 16  # the MD5 line ends the entries
    + b"\xff" * 64
)


def bundle(images):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        manifest = {
            "chip": "esp32p4",
            "images": [{"offset": hex(o), "file": n} for o, n, _ in images],
        }
        for name, data in [("flash.json", json.dumps(manifest).encode())] + [
            (n, d) for _, n, d in images
        ]:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class ImageSizeTest(unittest.TestCase):
    def test_table_entries_stop_at_the_md5_line(self):
        t = parse_table(TABLE)
        self.assertEqual([p.label for p in t], ["nvs", "otadata", "app0", "spiffs", "app1"])
        self.assertEqual((t[2].offset, t[2].size), (0x10000, 0x300000))

    def test_space_by_offset(self):
        t = parse_table(TABLE)
        self.assertEqual(space_at(t, 0x10000), ("partition app0", 0x300000))
        self.assertEqual(space_at(t, 0x2000), ("below the partition table", 0x6000))
        self.assertEqual(space_at(t, 0x8000), ("partition table", 0xC00))
        with self.assertRaises(ValueError):
            space_at(t, 0x20000)

    def test_an_update_goes_into_the_smaller_slot(self):
        self.assertEqual(smallest_ota_slot(parse_table(TABLE)).label, "app1")

    def test_bundle_images_and_its_own_table(self):
        b = read_bundle(
            bundle(
                [
                    (0x2000, "bootloader.bin", b"b" * 100),
                    (0x8000, "t.bin", TABLE),
                    (0x10000, "app.bin", b"a" * 7),
                ]
            )
        )
        self.assertEqual(b.chip, "esp32p4")
        self.assertEqual(len(b.images[0x10000]), 7)
        self.assertEqual(b.table[2].label, "app0")

    def test_margin_and_headroom(self):
        c = Check("x", "partition app0", 3_140_100, 3_145_728, 4096)
        self.assertEqual(c.headroom, 5628)
        self.assertTrue(c.ok)
        self.assertFalse(Check("x", "p", 3_150_528, 3_145_728, 0).ok)  # the rig-4 boot loop

    def test_two_levels(self):
        ok = Check("x", "p", 3_123_536, 3_145_728, 8192, 16384)  # 22,192 B left
        self.assertTrue(ok.ok and not ok.low)
        low = Check("x", "p", 3_133_000, 3_145_728, 8192, 16384)  # 12,728 B left
        self.assertTrue(low.ok and low.low)
        self.assertTrue(str(low).startswith("WARN"))
        bad = Check("x", "p", 3_140_000, 3_145_728, 8192, 16384)  # 5,728 B left
        self.assertFalse(bad.ok or bad.low)
        self.assertTrue(str(bad).startswith("FAIL"))

    def test_ota_image_follows_the_manifest(self):
        self.assertEqual(ota_image(b"M" * 108 + b"IMG", 108), b"IMG")


if __name__ == "__main__":
    unittest.main()
