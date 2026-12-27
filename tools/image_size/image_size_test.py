"""image_size on hand-built partition tables and bundles."""

import io
import json
import os
import re
import struct
import tarfile
import unittest

from image_size import (
    AREA_SIZE,
    P4_FRONTEND_AREAS,
    Check,
    areas_for,
    image_len,
    ota_image,
    parse_table,
    read_bundle,
    smallest_ota_slot,
    space_at,
    split_payload,
)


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


class FrontEndAreaTest(unittest.TestCase):
    """The P4's front-end areas (firmware/p4/frontend_area) and the update payload."""

    def test_areas(self):
        t = parse_table(TABLE)
        areas = areas_for("esp32p4", t)
        self.assertEqual(areas[0x700000], ("app0's front-end area", AREA_SIZE))
        self.assertEqual(space_at(t, 0x900000, areas), ("app1's front-end area", AREA_SIZE))
        self.assertEqual(areas_for("esp32c6", t), {})
        with self.assertRaises(ValueError):
            space_at(t, 0x900000)  # not without the areas

    def test_area_inside_the_table_is_refused(self):
        big = parse_table(
            entry("app0", 0, 0x10, 0x10000, 0x300000) + entry("app1", 0, 0x11, 0x400000, 0x400000)
        )
        with self.assertRaises(ValueError):
            areas_for("esp32p4", big)

    def test_split_payload(self):
        hdr = bytearray(24)
        hdr[0], hdr[1], hdr[23] = 0xE9, 1, 1
        img = bytes(hdr) + struct.pack("<II", 0x40000000, 5000) + b"a" * 5000
        img += b"\0" * (((len(img) + 1 + 15) & ~15) - len(img)) + b"h" * 32
        self.assertEqual(image_len(img), len(img))
        bundle_blob = b"C6B1" + b"z" * 10
        pay = img + b"\xff" * ((-len(img)) % 0x1000) + bundle_blob
        self.assertEqual(split_payload(pay), (img, bundle_blob))
        self.assertEqual(split_payload(img), (img, b""))  # an older payload: the image alone

    def test_matches_the_firmware(self):
        """The same areas as frontend_area.h, which the lamp uses."""
        path = os.environ.get("FRONTEND_AREA_H")
        if not path:
            self.skipTest("FRONTEND_AREA_H not set")
        with open(path) as f:
            h = f.read()

        def const(name):
            return int(re.search(rf"{name} = (0x[0-9a-fA-F]+);", h).group(1), 16)

        self.assertEqual(
            P4_FRONTEND_AREAS, {const("kSlot0"): const("kArea0"), const("kSlot1"): const("kArea1")}
        )
        self.assertEqual(AREA_SIZE, const("kAreaSize"))


if __name__ == "__main__":
    unittest.main()
