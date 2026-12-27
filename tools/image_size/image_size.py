"""Firmware images against the partitions they are written into (pure, host-tested).

An ESP-IDF bootloader refuses an app image longer than its partition ("Image length N
doesn't fit in partition length M") and boots nothing else; the OTA writers refuse an
update whose image is longer than the slot. What counts is the image file as flashed:
esptool's elf2image output, which already holds the segment padding, the checksum and the
appended SHA-256.

Partition sizes come from the partition table that is flashed with the image (the bundle's
own table at 0x8000, built from the repo's CSV), never from a copied number. An image below
the table (the second-stage bootloader) has the room up to the table's offset.
"""

from __future__ import annotations

import io
import json
import struct
import tarfile
from dataclasses import dataclass

TABLE_OFFSET = 0x8000
TABLE_MAX = 0xC00  # ESP-IDF's partition table: at most 0xC00 bytes at its offset
_MAGIC = b"\xaa\x50"
APP, DATA = 0x00, 0x01
FACTORY, OTA_0, OTA_15 = 0x00, 0x10, 0x1F


@dataclass(frozen=True)
class Partition:
    label: str
    type: int
    subtype: int
    offset: int
    size: int

    @property
    def is_ota_slot(self) -> bool:
        return self.type == APP and OTA_0 <= self.subtype <= OTA_15


def parse_table(blob: bytes) -> list[Partition]:
    """The entries of an ESP-IDF partition table binary (32 bytes each, up to the first
    that isn't an entry: the MD5 line or 0xFF)."""
    out = []
    for i in range(0, len(blob) - 31, 32):
        e = blob[i : i + 32]
        if e[:2] != _MAGIC:
            break
        typ, sub, off, size = struct.unpack_from("<BBII", e, 2)
        label = e[12:28].split(b"\0", 1)[0].decode("ascii", "replace")
        out.append(Partition(label, typ, sub, off, size))
    return out


@dataclass(frozen=True)
class Bundle:
    chip: str
    images: dict[int, bytes]  # offset -> image as flashed
    names: dict[int, str]  # offset -> file name in the bundle
    table: list[Partition]


def read_bundle(data: bytes) -> Bundle:
    """A flash bundle (//tools:flash_bundle): flash.json + the images it names."""
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        files = {m.name: t.extractfile(m).read() for m in t.getmembers() if m.isfile()}
    manifest = json.loads(files["flash.json"])
    images, names = {}, {}
    for img in manifest["images"]:
        off = int(img["offset"], 16)
        images[off] = files[img["file"]]
        names[off] = img["file"]
    if TABLE_OFFSET not in images:
        raise ValueError("the bundle has no partition table at 0x8000")
    return Bundle(manifest.get("chip", "?"), images, names, parse_table(images[TABLE_OFFSET]))


def space_at(table: list[Partition], offset: int) -> tuple[str, int]:
    """(what, bytes) an image written at `offset` may take: the partition starting there,
    the table itself, or the room below the table."""
    if offset == TABLE_OFFSET:
        return ("partition table", TABLE_MAX)
    if offset < TABLE_OFFSET:
        return ("below the partition table", TABLE_OFFSET - offset)
    for p in table:
        if p.offset == offset:
            return (f"partition {p.label}", p.size)
    raise ValueError(f"no partition starts at {offset:#x}")


@dataclass(frozen=True)
class Check:
    name: str  # the image_size_budget.json key
    what: str  # where it goes
    size: int
    space: int
    margin: int  # fail below this much headroom
    warn: int = 0  # warn below this much (at least the margin)

    @property
    def headroom(self) -> int:
        return self.space - self.size

    @property
    def ok(self) -> bool:
        return self.headroom >= self.margin

    @property
    def low(self) -> bool:
        """Still passing, but under the warning level."""
        return self.ok and self.headroom < self.warn

    def __str__(self) -> str:
        verdict = "FAIL" if not self.ok else "WARN" if self.low else "ok"
        need = f"needs {self.margin:,}" + (
            f", warns under {self.warn:,}" if self.warn > self.margin else ""
        )
        return (
            f"{verdict:4} {self.name}: {self.size:,} B in {self.what} of {self.space:,} B, "
            f"headroom {self.headroom:,} B ({need})"
        )


def smallest_ota_slot(table: list[Partition]) -> Partition:
    """The smallest app slot an update may be written into."""
    slots = [p for p in table if p.is_ota_slot]
    if not slots:
        raise ValueError("the table has no OTA app slot")
    return min(slots, key=lambda p: p.size)


def ota_image(package: bytes, manifest_len: int = 108) -> bytes:
    """The image an .ota package carries after its signed manifest (firmware/ota: the
    manifest goes to ota_begin, the rest into the slot)."""
    return package[manifest_len:]
