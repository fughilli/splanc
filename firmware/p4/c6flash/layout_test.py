"""The P4 board's C6 flash layout and bundle hold what ships (docs/design/c6-sdio-dfu.md):
the front end and the flasher fit their slots with headroom, the shared partitions keep
huge_app's offsets (a C6 already on huge_app keeps its data), the flasher is the one factory
app, the full bundle writes the images in the order that keeps every moment bootable, and
the player's bundle carries the front end alone."""

import hashlib
import os
import re
import struct
import unittest

import c6_bundle
import gen_partitions


def rf(var):
    p = os.environ[var]
    base = os.environ.get("RUNFILES_DIR") or os.environ.get("TEST_SRCDIR") or ""
    for cand in (os.path.join(base, "_main", p), p):
        if os.path.exists(cand):
            return cand
    raise FileNotFoundError(p)


def bin_of(var):
    """The .bin among a firmware_binary's outputs ($(rootpaths ...))."""
    for p in os.environ[var].split():
        if p.endswith(".bin"):
            os.environ["_ONE"] = p
            return rf("_ONE")
    raise FileNotFoundError(var)


def table_entries(blob):
    """{name: (type, subtype, offset, size)} from a partition table binary."""
    out = {}
    for i in range(0, len(blob), 32):
        e = blob[i : i + 32]
        if e[:2] != b"\xaa\x50":
            break
        typ, sub, off, size = struct.unpack_from("<BBLL", e, 2)
        out[e[12:28].rstrip(b"\0").decode()] = (typ, sub, off, size)
    return out


def bundle_images(blob):
    """[(offset, data)] in the order the bundle writes them, md5-checked."""
    assert blob[:4] == b"C6B1"
    (count,) = struct.unpack_from("<I", blob, 4)
    at = 40 + count * 28
    out = []
    for i in range(count):
        off, size, zsize = struct.unpack_from("<III", blob, 40 + i * 28)
        md5 = blob[40 + i * 28 + 12 : 40 + i * 28 + 28]
        packing, size = size >> 24, size & 0xFFFFFF
        data = c6_bundle.unpack_image(blob[at : at + zsize], packing)
        assert len(data) == size and hashlib.md5(data).digest() == md5
        # The ROM path sends the full bundle to the stub as it is: plain zlib only.
        assert packing == (0 if count > 1 else c6_bundle.PACK_RV_ADDR)
        out.append((off, data))
        at += zsize
    return out, blob[8:40]


class LayoutTest(unittest.TestCase):
    def setUp(self):
        self.parts = {r[0]: r for r in gen_partitions.parse(rf("CSV"))}

    def slot(self, name):
        _, _, _, off, size, _ = self.parts[name]
        return off, size

    def test_table_binary_matches_csv(self):
        rows = gen_partitions.parse(rf("CSV"))
        with open(rf("PT_BIN"), "rb") as f:
            self.assertEqual(f.read(), gen_partitions.encode(rows))

    def test_shared_partitions_keep_huge_app_offsets(self):
        with open(rf("HUGE_APP_BIN"), "rb") as f:
            huge = table_entries(f.read())
        with open(rf("PT_BIN"), "rb") as f:
            ours = table_entries(f.read())
        for name in ("nvs", "otadata", "spiffs", "coredump"):
            self.assertEqual(ours[name], huge[name], name)

    def test_huge_app_check_matches_the_table_bodged_boards_run(self):
        # c6_flash_huge_app writes the front end into a bodged board's app0 only when the
        # C6's table entries hash to kHugeAppEntriesMd5: the table firmware-v1.18/1.19 wrote.
        with open(rf("HUGE_APP_BIN"), "rb") as f:
            blob = f.read()
        huge = table_entries(blob)
        self.assertEqual(len(huge), 5)
        self.assertEqual(huge["app0"][:3], (0, 0x10, 0x10000))
        self.assertGreaterEqual(huge["app0"][3], 0x2A0000)  # our front end's slot fits in it
        with open(rf("FLASHER_CPP")) as f:
            src = f.read()
        body = src.split("kHugeAppEntriesMd5[16] = {", 1)[1].split("}", 1)[0]
        want = bytes(int(x, 16) for x in body.replace("\n", " ").split(",") if x.strip())
        self.assertEqual(hashlib.md5(blob[:160]).digest(), want)

    def test_flasher_is_the_factory_app(self):
        _, typ, sub, _, _, _ = self.parts["flasher"]
        self.assertEqual((typ, sub), ("app", "factory"))
        self.assertEqual([r[0] for r in self.parts.values() if r[2] == "factory"], ["flasher"])
        self.assertEqual(self.parts["app0"][2], "ota_0")
        # No test slot: the bootloader's fallback order must end at the flasher.
        self.assertFalse(any(r[2] == "test" for r in self.parts.values()))

    def test_wipe_ranges_are_the_table_s(self):
        with open(rf("WIPE_H")) as f:
            src = f.read()

        def ranges(name):
            body = src.split(name + "[] = {", 1)[1].split("};", 1)[0]
            rows = re.findall(r'\{"(\w+)", (0x[0-9A-Fa-f]+), (0x[0-9A-Fa-f]+)\}', body)
            return {n: (int(o, 16), int(size, 16)) for n, o, size in rows}

        keep, erase = ranges("kC6WipeKeep"), ranges("kC6WipeErase")
        self.assertEqual(keep.pop("bootloader"), (0, 0x8000))
        self.assertEqual(keep.pop("table"), (0x8000, 0x1000))
        self.assertEqual(keep, {"flasher": self.slot("flasher")})
        self.assertEqual(erase, {n: self.slot(n) for n in self.parts if n != "flasher"})

    def test_front_end_fits_with_headroom(self):
        _, size = self.slot("app0")
        n = os.path.getsize(bin_of("APP_BINS"))
        self.assertLessEqual(n, size - 64 * 1024, "front end is %d B in a %d B slot" % (n, size))

    def test_flasher_fits_with_headroom(self):
        _, size = self.slot("flasher")
        n = os.path.getsize(bin_of("FLASHER_BINS"))
        self.assertLessEqual(n, size - 16 * 1024, "flasher is %d B in a %d B slot" % (n, size))

    def test_full_bundle_order_and_contents(self):
        with open(rf("FULL_BUNDLE"), "rb") as f:
            images, sha = bundle_images(f.read())
        flasher_off, _ = self.slot("flasher")
        app_off, _ = self.slot("app0")
        # Flasher and front end first, the bootloader last (§5.1).
        self.assertEqual([o for o, _ in images], [flasher_off, app_off, 0xE000, 0x8000, 0x0])
        with open(bin_of("APP_BINS"), "rb") as f:
            app = f.read()
        self.assertEqual(images[1][1][: len(app)], app)
        self.assertEqual(sha, app[c6_bundle.ELF_SHA_AT : c6_bundle.ELF_SHA_AT + 32])
        with open(bin_of("FLASHER_BINS"), "rb") as f:
            self.assertEqual(images[0][1][: os.path.getsize(f.name)], f.read())
        with open(rf("PT_BIN"), "rb") as f:
            self.assertEqual(images[3][1], f.read())

    def test_player_bundle_is_the_front_end_alone(self):
        with open(rf("BUNDLE"), "rb") as f:
            images, sha = bundle_images(f.read())
        app_off, _ = self.slot("app0")
        self.assertEqual([o for o, _ in images], [app_off])
        with open(bin_of("APP_BINS"), "rb") as f:
            app = f.read()
        self.assertEqual(images[0][1][: len(app)], app)
        self.assertEqual(sha, app[c6_bundle.ELF_SHA_AT : c6_bundle.ELF_SHA_AT + 32])


if __name__ == "__main__":
    unittest.main()
