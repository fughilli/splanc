"""Write an ESP-IDF NVS partition image holding a few u8 keys (the workshop flash's
debug flag, docs/design/ota.md "Workshop USB flash").

  gen_nvs.py --size 0x5000 --u8 splanc_ota:debug=1 --out nvs_debug_on.bin

The layout is ESP-IDF's NVS format version 2, as `nvs_partition_gen.py` (the IDF tool,
which isn't in this toolchain) writes it for the same CSV:

  page 0: header (state ACTIVE, seq 0, version 0xFE, CRC32 of bytes 4..28), the entry
          state bitmap (2 bits per entry, 0b10 = written), then 126 32-byte entries:
          one namespace entry (ns 0, type u8, key = the namespace, value = its index 1..)
          per namespace, then the values (ns = that index, type u8 0x01, span 1, chunk
          0xFF, key NUL-padded to 16, data[0] = the value, the rest 0xFF), each with
          CRC32 over bytes 0..4 + 8..32 at offset 4;
  pages 1..: erased (0xFF), the last one the reserve page NVS needs for its GC.

CRC32 is zlib.crc32(data, 0xFFFFFFFF), as the IDF tool and esp_rom_crc32_le(0xFFFFFFFF, ..)
compute it. Stdlib only; //firmware/ota:nvs_image_test reads the image back.
"""

import argparse
import struct
import sys
import zlib

PAGE = 4096
ENTRY = 32
ENTRIES = 126
BITMAP_AT = 32
FIRST_ENTRY_AT = 64
STATE_ACTIVE = 0xFFFFFFFE
VERSION2 = 0xFE
TYPE_U8 = 0x01
CHUNK_ANY = 0xFF


def crc(b):
    return zlib.crc32(bytes(b), 0xFFFFFFFF) & 0xFFFFFFFF


def entry(ns, key, value):
    if not key or len(key.encode()) > 15:
        sys.exit("gen_nvs: key %r: 1..15 bytes" % key)
    if not 0 <= value <= 255:
        sys.exit("gen_nvs: %s=%d: not a u8" % (key, value))
    e = bytearray(b"\xff") * ENTRY
    e[0] = ns
    e[1] = TYPE_U8
    e[2] = 1  # span
    e[3] = CHUNK_ANY
    e[8:24] = b"\x00" * 16
    e[8 : 8 + len(key.encode())] = key.encode()
    e[24] = value
    struct.pack_into("<I", e, 4, crc(e[0:4] + e[8:32]))
    return e


def image(size, items):
    """items: [(namespace, key, u8 value)] in order."""
    if size % PAGE or size < 2 * PAGE:
        sys.exit("gen_nvs: size 0x%x: a multiple of 4096, at least two pages" % size)
    entries = []
    ns_index = {}
    for ns, key, value in items:
        if ns not in ns_index:
            ns_index[ns] = len(ns_index) + 1
            entries.append(entry(0, ns, ns_index[ns]))
        entries.append(entry(ns_index[ns], key, value))
    if len(entries) > ENTRIES:
        sys.exit("gen_nvs: more entries than one page holds")
    page = bytearray(b"\xff") * PAGE
    hdr = bytearray(b"\xff") * 32
    struct.pack_into("<I", hdr, 0, STATE_ACTIVE)
    struct.pack_into("<I", hdr, 4, 0)  # sequence number
    hdr[8] = VERSION2
    struct.pack_into("<I", hdr, 28, crc(hdr[4:28]))
    page[0:32] = hdr
    bitmap = bytearray(b"\xff") * 32
    for i, e in enumerate(entries):
        bitmap[(2 * i) // 8] &= ~(1 << ((2 * i) & 7)) & 0xFF  # 0b11 empty -> 0b10 written
        page[FIRST_ENTRY_AT + ENTRY * i : FIRST_ENTRY_AT + ENTRY * (i + 1)] = e
    page[BITMAP_AT : BITMAP_AT + 32] = bitmap
    return bytes(page) + b"\xff" * (size - PAGE)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", required=True, help="partition size (e.g. 0x5000)")
    ap.add_argument("--u8", action="append", default=[], metavar="NS:KEY=VALUE")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    items = []
    for spec in a.u8:
        try:
            nk, v = spec.split("=", 1)
            ns, key = nk.split(":", 1)
            items.append((ns, key, int(v, 0)))
        except ValueError:
            sys.exit("gen_nvs: --u8 %r: want NS:KEY=VALUE" % spec)
    with open(a.out, "wb") as f:
        f.write(image(int(a.size, 0), items))


if __name__ == "__main__":
    main()
