"""What c6_bundle.py packs, the lamp's code unpacks bit for bit, whatever the bytes are; and a
bundle that is cut short or packed in an unknown way is refused (rv_addr.h,
c6_bundle_format.h, run through c6_unpack_tool).

More images to check: FRONT_ENDS=<file>:<file> (raw C6 images, e.g. of published releases).
"""

import os
import random
import struct
import subprocess
import unittest
import zlib

import c6_bundle
import rv_addr


def rf(var):
    p = os.environ[var]
    base = os.environ.get("RUNFILES_DIR") or os.environ.get("TEST_SRCDIR") or ""
    for cand in (os.path.join(base, "_main", p), p):
        if os.path.exists(cand):
            return cand
    raise FileNotFoundError(p)


def jal(rd, dist):
    d = dist & 0x1FFFFF
    imm = (d >> 20) << 31 | (d >> 1 & 0x3FF) << 21 | (d >> 11 & 1) << 20 | (d >> 12 & 0xFF) << 12
    return struct.pack("<I", 0x6F | rd << 7 | imm)


def pair(rd, dist, op=0x67, rd2=1):
    hi = (dist + 0x800) & 0xFFFFF000
    return struct.pack("<II", 0x17 | rd << 7 | hi, op | rd2 << 7 | rd << 15 | (dist & 0xFFF) << 20)


class Lamp:
    """c6_unpack_tool, kept running."""

    def __init__(self):
        self.p = subprocess.Popen([rf("TOOL")], stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def ask(self, op, a, b=b""):
        self.p.stdin.write(struct.pack("<III", op, len(a), len(b)) + a + b)
        self.p.stdin.flush()
        ok, n = struct.unpack("<II", self.p.stdout.read(8))
        return bool(ok), self.p.stdout.read(n)

    def close(self):
        self.p.stdin.close()
        self.p.stdout.close()
        return self.p.wait(timeout=30)


class BundleTest(unittest.TestCase):
    def setUp(self):
        self.lamp = Lamp()

    def tearDown(self):
        self.assertEqual(self.lamp.close(), 0)

    def round_trip(self, data):
        enc, keep = rv_addr.encode(data)
        self.assertEqual(len(enc), len(data))
        self.assertEqual(rv_addr.decode(enc, keep), data)
        ok, got = self.lamp.ask(0, enc, struct.pack(f"<{len(keep)}I", *keep))
        self.assertTrue(ok)
        self.assertEqual(got, data)
        return enc, keep

    def test_calls_to_one_place_become_the_same_bytes(self):
        nop = b"\x01\x00"
        data = jal(1, 0x5000) + nop + jal(1, 0x5000 - 6) + pair(1, 0x40000) + nop * 4
        enc, keep = self.round_trip(data)
        self.assertEqual(keep, [])
        self.assertEqual(enc[0:4], enc[6:10])
        self.assertEqual(enc[14:18], struct.pack(">I", 0x40000 + 10))

    def test_every_distance_edge(self):
        for dist in (0, 2, -2, 0x7FE, 0x800, -0x800, -0x802, 0xFFFFE, -0x100000):
            for rd in (0, 1):
                self.round_trip(b"\x01\x00" * 3 + jal(rd, dist) + b"\x01\x00" * 4)
        for dist in (0, 1, -1, 0x7FF, 0x800, -0x800, -0x801, 0x7FFFFFFF, -0x80000000):
            for op in (0x67, 0x13, 0x03, 0x23):
                self.round_trip(b"\x01\x00" + pair(5, dist, op) + b"\x01\x00" * 4)

    def test_a_pair_at_every_position_and_cut(self):
        # The end of the data falls on every byte of a pair, at every alignment.
        for lead in range(9):
            whole = b"\x01" * lead + pair(1, -0x1234) + jal(1, 0x800) + pair(6, 99, 0x03)
            for n in range(len(whole) + 1):
                self.round_trip(whole[:n])

    def test_random_bytes(self):
        rnd = random.Random(20261230)
        for n in list(range(0, 24)) * 20 + [rnd.randrange(24, 3000) for _ in range(300)]:
            self.round_trip(rnd.randbytes(n))

    def test_bytes_that_look_encoded_already(self):
        # Mostly AUIPC x0 / JAL: what random bytes seldom have.
        rnd, kept = random.Random(7), 0
        for _ in range(400):
            data = bytearray()
            for _ in range(rnd.randrange(1, 60)):
                w = rnd.getrandbits(32)
                kind = rnd.randrange(5)
                if kind == 0:
                    w = w & ~0xFFF | 0x17
                    w = w & ~(0x7F << 12) | rnd.choice((0x67, 0x13, 0x03)) << 12
                elif kind == 1:
                    w = w & ~0xFFF | rnd.choice((0x6F, 0xEF))
                elif kind == 2:
                    data += pair(rnd.randrange(32), rnd.getrandbits(32), rnd.choice((0x67, 0x13)))
                data += struct.pack("<I", w)[: rnd.choice((2, 4, 4, 4))]
            enc, keep = self.round_trip(bytes(data))
            kept += len(keep)
            self.round_trip(enc)  # encoded twice, undone twice
        self.assertGreater(kept, 100)

    def test_a_wrong_keep_list_is_refused(self):
        enc, keep = rv_addr.encode(struct.pack("<II", 0x17 | (0x67 | 1 << 15) << 12, 0) * 2)
        self.assertEqual(keep, [0, 8])
        for bad in ([0, 8, 16], [8, 0], [4], [0, 0]):
            self.assertFalse(self.lamp.ask(0, enc, struct.pack(f"<{len(bad)}I", *bad))[0], bad)

    def test_images_come_back_bit_for_bit(self):
        with open(rf("BUNDLE"), "rb") as f:
            blob = f.read()
        size, zsize = struct.unpack_from("<II", blob, 44)
        self.assertEqual(size >> 24, c6_bundle.PACK_RV_ADDR)
        images = [c6_bundle.unpack_image(blob[68 : 68 + zsize], size >> 24)]
        for path in filter(None, os.environ.get("FRONT_ENDS", "").split(":")):
            with open(path, "rb") as f:
                images.append(f.read())
        for img in images:
            self.round_trip(img)
            plain = len(c6_bundle.pack_image(img, c6_bundle.PACK_ZLIB))
            packed = len(c6_bundle.pack_image(img, c6_bundle.PACK_RV_ADDR))
            print(
                f"image {len(img)} B: zlib {plain} B, --rv-addr {packed} B: {plain - packed} saved"
            )
            self.assertGreater(plain - packed, 30000)
            ok, stored = self.lamp.ask(1, img)
            self.assertEqual(zlib.decompress(stored), img)

    def test_stored_stream_sizes(self):
        rnd = random.Random(3)
        for n in (1, 2, 65534, 65535, 65536, 131070, 131071, 200000):
            data = rnd.randbytes(n)
            self.assertEqual(zlib.decompress(self.lamp.ask(1, data)[1]), data, n)
        self.assertEqual(zlib.decompress(self.lamp.ask(1, b"\xff" * 100000)[1]), b"\xff" * 100000)

    def test_only_a_whole_bundle_with_a_known_packing_is_one(self):
        images = [(0x70000, b"\x01\x00" * 400), (0x0, b"\xff" * 64)]
        for packing in (0, 1):
            blob = c6_bundle._pack(images, b"\x11" * 32, packing)[0]
            self.assertTrue(self.lamp.ask(2, blob)[0])
            for n in range(len(blob)):
                self.assertFalse(self.lamp.ask(2, blob[:n])[0], n)
            for entry in (0, 1):
                for unknown in (2, 3, 0x80, 0xFF):
                    bad = bytearray(blob)
                    bad[40 + 28 * entry + 7] = unknown
                    self.assertFalse(self.lamp.ask(2, bytes(bad))[0])
            for count in (0, 3, 17, 0xFFFFFFFF):
                bad = blob[:4] + struct.pack("<I", count) + blob[8:]
                self.assertFalse(self.lamp.ask(2, bad)[0], count)
            self.assertFalse(self.lamp.ask(2, b"C6B2" + blob[4:])[0])


if __name__ == "__main__":
    unittest.main()
