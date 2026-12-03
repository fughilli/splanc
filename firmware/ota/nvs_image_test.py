"""The workshop flash's NVS image (docs/design/ota.md "Workshop USB flash") reads back as
the loader and the app read it: Preferences("splanc_ota").getUChar("debug") == 1.

A reader written against ESP-IDF's NVS page format (nvs_page.hpp / nvs_types.hpp), not
against gen_nvs.py: page header and its CRC, the entry state bitmap, each entry's CRC, the
namespace table (ns 0 entries), then the key lookup with its type check (a u8 read of a
key stored with another type fails in IDF, so the type must be exactly u8).
"""

import os
import struct
import unittest
import zlib

import gen_nvs

PAGE = 4096


def crc32_le(b):
    # esp_rom_crc32_le(0xFFFFFFFF, b) == zlib.crc32(b, 0xFFFFFFFF) (IDF Page::CRC32).
    return zlib.crc32(bytes(b), 0xFFFFFFFF) & 0xFFFFFFFF


class NvsReader:
    """Reads primitive entries the way nvs_flash does: only pages in state ACTIVE or FULL,
    header CRC checked, entries whose bitmap state is WRITTEN (0b10) and whose CRC holds.
    """

    ACTIVE, FULL, EMPTY = 0xFFFFFFFE, 0xFFFFFFFC, 0xFFFFFFFF

    def __init__(self, data):
        assert len(data) % PAGE == 0
        self.values = {}  # (ns index, key) -> (type, data8)
        self.namespaces = {}
        self.pages = []
        for p in range(len(data) // PAGE):
            page = data[p * PAGE : (p + 1) * PAGE]
            state, seq = struct.unpack_from("<II", page, 0)
            self.pages.append(state)
            if state == self.EMPTY:
                assert page == b"\xff" * PAGE, "an EMPTY page must be erased"
                continue
            assert state in (self.ACTIVE, self.FULL), hex(state)
            assert page[8] == 0xFE, "format version 2"
            assert struct.unpack_from("<I", page, 28)[0] == crc32_le(page[4:28]), "header CRC"
            bitmap = page[32:64]
            for i in range(126):
                st = (bitmap[i // 4] >> ((i % 4) * 2)) & 3
                if st == 3:  # EMPTY: the rest is unwritten
                    break
                if st != 2:  # ERASED
                    continue
                e = page[64 + 32 * i : 64 + 32 * (i + 1)]
                ns, typ, span, chunk = e[0], e[1], e[2], e[3]
                assert struct.unpack_from("<I", e, 4)[0] == crc32_le(e[0:4] + e[8:32]), (
                    "entry %d CRC" % i
                )
                assert span == 1 and chunk == 0xFF
                key = e[8:24].split(b"\x00", 1)[0].decode()
                if ns == 0:
                    self.namespaces[key] = e[24]
                else:
                    self.values[(ns, key)] = (typ, e[24:32])

    def get_u8(self, namespace, key):
        idx = self.namespaces.get(namespace)
        if idx is None:
            return None
        v = self.values.get((idx, key))
        if v is None or v[0] != 0x01:  # ItemType::U8
            return None
        return v[1][0]


def runfile(rel):
    for base in (os.environ.get("RUNFILES_DIR", ""), os.environ.get("TEST_SRCDIR", "")):
        for cand in (os.path.join(base, "_main", rel), os.path.join(base, rel)):
            if base and os.path.exists(cand):
                return cand
    return rel


class NvsImageTest(unittest.TestCase):
    def test_the_workshop_image_turns_debug_mode_on(self):
        data = open(runfile(os.environ["NVS_DEBUG_ON"]), "rb").read()
        self.assertEqual(
            len(data),
            0x5000,
            "the nvs partition (partitions_ota.csv / partitions_p4_ota.csv)",
        )
        r = NvsReader(data)
        self.assertEqual(r.get_u8("splanc_ota", "debug"), 1)
        # Nothing else: the loader's key state starts fresh (kepoch 0, sfloor 0).
        self.assertEqual(r.get_u8("splanc_ota", "kepoch"), None)
        self.assertEqual(r.get_u8("splanc_ota", "sfloor"), None)
        # One active page, the rest erased (the last is NVS's reserve page for GC).
        self.assertEqual(r.pages, [NvsReader.ACTIVE] + [NvsReader.EMPTY] * 4)

    def test_round_trip_several_namespaces(self):
        items = [
            ("splanc_ota", "debug", 1),
            ("ledmapper", "x", 7),
            ("splanc_ota", "other", 255),
        ]
        r = NvsReader(gen_nvs.image(0x5000, items))
        for ns, key, v in items:
            self.assertEqual(r.get_u8(ns, key), v)
        self.assertEqual(r.namespaces, {"splanc_ota": 1, "ledmapper": 2})
        self.assertIsNone(r.get_u8("splanc_ota", "missing"))
        self.assertIsNone(r.get_u8("nope", "debug"))

    def test_golden_entry_bytes(self):
        # The namespace entry exactly as IDF's nvs_partition_gen writes it for
        # "splanc_ota,namespace,," (ns 0, U8, span 1, chunk 0xFF, key, index 1, 0xFF pad).
        page = gen_nvs.image(0x2000, [("splanc_ota", "debug", 1)])[:PAGE]
        e = page[64:96]
        self.assertEqual(e[0:4], bytes([0, 1, 1, 0xFF]))
        self.assertEqual(e[8:24], b"splanc_ota" + b"\x00" * 6)
        self.assertEqual(e[24:32], bytes([1]) + b"\xff" * 7)
        self.assertEqual(
            page[32:34], bytes([0xFA, 0xFF]), "entries 0 and 1 WRITTEN, the rest EMPTY"
        )
        self.assertEqual(page[0:4], b"\xfe\xff\xff\xff")
        self.assertEqual(page[4:9], b"\x00\x00\x00\x00\xfe")

    def test_a_corrupted_entry_is_not_read(self):
        data = bytearray(gen_nvs.image(0x5000, [("splanc_ota", "debug", 1)]))
        data[64 + 32 + 24] = 0  # the value byte, without fixing the CRC
        with self.assertRaises(AssertionError):
            NvsReader(bytes(data))


if __name__ == "__main__":
    unittest.main()
