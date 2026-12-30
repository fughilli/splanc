"""Pack the C6 images into one blob the P4 image carries (docs/design/p4-c6-split.md §5.1).

    c6_bundle.py [--app 0x70000] [--rv-addr] out.bin 0x10000=flasher.bin 0x70000=app.bin 0xe000=otadata.bin \
        0x8000=partitions.bin 0x0=bootloader.bin

The images are written in the order given (docs/design/c6-sdio-dfu.md §4): flasher and app
first, the bootloader last, so every moment of a reflash leaves something bootable.
--app names the front end's offset (its ELF SHA-256 is the bundle's identity); default
0x10000 (huge_app).

Layout (little-endian), read by c6_flasher.cpp:
    "C6B1"                      magic
    u32 count
    u8[32] app_elf_sha256       from the app image's esp_app_desc_t (the image at --app)
    count x { u32 offset, u32 size | packing << 24, u32 zsize, u8[16] md5 }   md5 of the image
    the packed images, in order

Packing (c6_bundle_format.h; firmware refuses one it doesn't know):
    0  zlib: what the ROM path's flasher stub takes (FLASH_DEFL_*)
    1  --rv-addr: rv_addr.py's encode(), then zlib, then its `keep` list as u32s. About 5%
       smaller, which keeps the P4 update inside the 3 MiB slot a 1.19.x lamp writes it to
"""

import argparse
import hashlib
import struct
import zlib

import rv_addr
import zopfli.zlib

APP_OFFSET = 0x10000
# esp_image_header_t (24 B) + the first segment header (8 B), then esp_app_desc_t:
# magic u32, secure_version u32, reserv1 u32[2], version[32], project_name[32], time[16],
# date[16], idf_ver[32], app_elf_sha256[32].
APP_DESC_AT = 24 + 8
ELF_SHA_AT = APP_DESC_AT + 4 + 4 + 8 + 32 + 32 + 16 + 16 + 32
APP_DESC_MAGIC = 0xABCD5432


PACK_ZLIB, PACK_RV_ADDR = 0, 1


def build(app_offset: int, args: list, packing: int = PACK_ZLIB) -> tuple:
    """(bundle bytes, app ELF sha, total uncompressed) for `args` = ["0x..=path", ...]."""
    images = []
    for arg in args:
        off, path = arg.split("=", 1)
        data = open(path, "rb").read()
        if len(data) % 4:
            data += b"\xff" * (4 - len(data) % 4)
        images.append((int(off, 0), data))
    offsets = [o for o, _ in images]
    if len(set(offsets)) != len(offsets):
        raise SystemExit("two images at the same offset")
    if app_offset is None:  # a bench bundle with no app identity (c6migrate's STUCK / TEAR)
        elf_sha = b"\0" * 32
        return _pack(images, elf_sha, packing)
    apps = [d for o, d in images if o == app_offset]
    if len(apps) != 1:
        raise SystemExit(f"need exactly one image at the app offset 0x{app_offset:x}")
    app = apps[0]
    (magic,) = struct.unpack_from("<I", app, APP_DESC_AT)
    if magic != APP_DESC_MAGIC:
        raise SystemExit(f"no esp_app_desc_t in the app image (magic 0x{magic:08x})")
    elf_sha = app[ELF_SHA_AT : ELF_SHA_AT + 32]
    return _pack(images, elf_sha, packing)


def _pack(images: list, elf_sha: bytes, packing: int = PACK_ZLIB) -> tuple:
    head = b"C6B1" + struct.pack("<I", len(images)) + elf_sha
    body = b""
    for off, data in images:
        z = pack_image(data, packing)
        if unpack_image(z, packing) != data:
            raise SystemExit("packing round-trip mismatch")
        head += struct.pack("<III", off, len(data) | packing << 24, len(z))
        head += hashlib.md5(data).digest()
        body += z
    return head + body, elf_sha, sum(len(d) for _, d in images), len(images)


def pack_image(data: bytes, packing: int) -> bytes:
    keep: list = []
    if packing == PACK_RV_ADDR:
        data, keep = rv_addr.encode(data)
    # zopfli: a standard zlib stream (any inflater takes it) about 1.6% smaller than zlib -9.
    return zopfli.zlib.compress(data, numiterations=5) + struct.pack(f"<{len(keep)}I", *keep)


def unpack_image(z: bytes, packing: int) -> bytes:
    d = zlib.decompressobj()
    data = d.decompress(z)
    if not d.eof:
        raise ValueError("the zlib stream is cut short")
    if packing == PACK_ZLIB:
        return data
    if packing != PACK_RV_ADDR:
        raise ValueError(f"unknown packing {packing}")
    return rv_addr.decode(data, list(struct.unpack(f"<{len(d.unused_data) // 4}I", d.unused_data)))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", type=lambda v: None if v == "none" else int(v, 0), default=APP_OFFSET)
    ap.add_argument("--rv-addr", action="store_true", help="packing 1")
    ap.add_argument("out")
    ap.add_argument("images", nargs="+")
    a = ap.parse_args()
    blob, elf_sha, total, count = build(a.app, a.images, PACK_RV_ADDR if a.rv_addr else PACK_ZLIB)
    with open(a.out, "wb") as f:
        f.write(blob)
    print(
        f"c6 bundle: {count} images, {total} B -> {len(blob)} B, app elf sha {elf_sha.hex()[:16]}"
    )


if __name__ == "__main__":
    main()
