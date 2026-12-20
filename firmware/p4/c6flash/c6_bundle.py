"""Pack the C6 images into one blob the P4 image carries (docs/design/p4-c6-split.md §5.1).

    c6_bundle.py [--app 0x70000] out.bin 0x10000=flasher.bin 0x70000=app.bin 0xe000=otadata.bin \
        0x8000=partitions.bin 0x0=bootloader.bin

The images are written in the order given (docs/design/c6-sdio-dfu.md §4): flasher and app
first, the bootloader last, so every moment of a reflash leaves something bootable.
--app names the front end's offset (its ELF SHA-256 is the bundle's identity); default
0x10000 (huge_app).

Layout (little-endian), read by c6_flasher.cpp:
    "C6B1"                      magic
    u32 count
    u8[32] app_elf_sha256       from the app image's esp_app_desc_t (the image at --app)
    count x { u32 offset, u32 size, u32 zsize, u8[16] md5 }   md5 of the uncompressed image
    the images, zlib-compressed (what the flasher stub's FLASH_DEFL_* takes), in order
"""

import argparse
import hashlib
import struct
import zlib

import zopfli.zlib

APP_OFFSET = 0x10000
# esp_image_header_t (24 B) + the first segment header (8 B), then esp_app_desc_t:
# magic u32, secure_version u32, reserv1 u32[2], version[32], project_name[32], time[16],
# date[16], idf_ver[32], app_elf_sha256[32].
APP_DESC_AT = 24 + 8
ELF_SHA_AT = APP_DESC_AT + 4 + 4 + 8 + 32 + 32 + 16 + 16 + 32
APP_DESC_MAGIC = 0xABCD5432


def build(app_offset: int, args: list) -> tuple:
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
        return _pack(images, elf_sha)
    apps = [d for o, d in images if o == app_offset]
    if len(apps) != 1:
        raise SystemExit(f"need exactly one image at the app offset 0x{app_offset:x}")
    app = apps[0]
    (magic,) = struct.unpack_from("<I", app, APP_DESC_AT)
    if magic != APP_DESC_MAGIC:
        raise SystemExit(f"no esp_app_desc_t in the app image (magic 0x{magic:08x})")
    elf_sha = app[ELF_SHA_AT : ELF_SHA_AT + 32]
    return _pack(images, elf_sha)


def _pack(images: list, elf_sha: bytes) -> tuple:
    head = b"C6B1" + struct.pack("<I", len(images)) + elf_sha
    body = b""
    for off, data in images:
        # zopfli: a standard zlib stream (the stub's FLASH_DEFL_* inflates it like any other)
        # about 1.6% smaller than zlib -9, which keeps the P4 image inside its 3 MiB slot.
        z = zopfli.zlib.compress(data, numiterations=5)
        if zlib.decompress(z) != data:
            raise SystemExit("zopfli round-trip mismatch")
        head += struct.pack("<III", off, len(data), len(z)) + hashlib.md5(data).digest()
        body += z
    return head + body, elf_sha, sum(len(d) for _, d in images), len(images)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", type=lambda v: None if v == "none" else int(v, 0), default=APP_OFFSET)
    ap.add_argument("out")
    ap.add_argument("images", nargs="+")
    a = ap.parse_args()
    blob, elf_sha, total, count = build(a.app, a.images)
    with open(a.out, "wb") as f:
        f.write(blob)
    print(
        f"c6 bundle: {count} images, {total} B -> {len(blob)} B, app elf sha {elf_sha.hex()[:16]}"
    )


if __name__ == "__main__":
    main()
