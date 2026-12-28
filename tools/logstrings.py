#!/usr/bin/env python3
"""Deferred log records (firmware/player_app/deflog.h) on the host: string tables and the
serial decoder. docs/design/device-log.md "Deferred records".

A firmware image logs records: a printf format string's offset into the image's read-only
data plus the raw arguments. Turning them back into text needs that image's strings:

  * a string table: `logstrings.py table app.elf -o app.logstrings` — the read-only data
    (`_rodata_start`.. `_rodata_end`) with its address, size and CRC-32. The firmware prints
    the same three on its console at boot ("[log] build=<base>:<size>:<crc>"), and get_device_log
    RECORDS returns them (DeviceLog.build): a table is for an image when they match.
  * or the board itself: a decoder without the table asks `LOGSTR <offset>` on the console
    (get_log_strings over wss) for the strings it meets.

The console carries each record as a frame: 0x02, the record, its CRC-8. Everything else
on the port is text (the ROM, direct Serial writes, a panic dump), passed through.

  logstrings.py table   ELF [-o OUT]                 write a string table
  logstrings.py id      ELF|TABLE                    print its build id
  logstrings.py decode  [-t TABLE|DIR]... [FILE]     decode a capture (stdin by default)
  logstrings.py monitor PORT [-t TABLE|DIR]... [--text]
                                                     a live console, decoded (looks strings
                                                     up on the board when no table matches;
                                                     --text switches the board to LOG TEXT)

Pure Python (struct, zlib); pyserial only for `monitor`.
"""

from __future__ import annotations

import argparse
import math
import os
import re
import struct
import sys
import zlib
from typing import Callable, Iterable, Iterator

MAGIC = b"LMLS1\0\0\0"
# The app descriptor heading the read-only data: not in the CRC (deflog.h kAppDescBytes;
# the image tool patches the ELF's SHA-256 into it after the link).
APP_DESC_BYTES = 256
FRAME_START = 0x02
KIND_FMT = 0
KIND_TEXT = 1
BUILD_RE = re.compile(rb"\[log\] build=([0-9a-f]{8}):(\d+):([0-9a-f]{8})")
LOGSTR_RE = re.compile(rb"\[logstr\] (\d+) ([0-9a-f]*|\?)\s*$")


# -- build ids and tables ------------------------------------------------------------------


class BuildId(tuple):
    """(base, size, crc) of an image's read-only data."""

    def __new__(cls, base: int, size: int, crc: int):
        return super().__new__(cls, (base, size, crc))

    @property
    def base(self) -> int:
        return self[0]

    def __str__(self) -> str:
        return f"{self[0]:08x}:{self[1]}:{self[2]:08x}"

    @classmethod
    def parse(cls, s: str | bytes) -> "BuildId":
        if isinstance(s, (bytes, bytearray)) and len(s) == 12:
            return cls(*struct.unpack("<III", bytes(s)))
        if isinstance(s, (bytes, bytearray)):
            s = s.decode()
        b, n, c = s.split(":")
        return cls(int(b, 16), int(n), int(c, 16))


def _elf_sections(data: bytes):
    if data[:4] != b"\x7fELF" or data[4] != 1 or data[5] != 1:
        raise ValueError("not a little-endian ELF32")
    shoff, = struct.unpack_from("<I", data, 0x20)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x2E)
    secs = []
    for i in range(shnum):
        name, typ, flags, addr, off, size, link, info, align, entsize = struct.unpack_from(
            "<IIIIIIIIII", data, shoff + i * shentsize
        )
        secs.append(dict(name=name, type=typ, flags=flags, addr=addr, off=off, size=size, link=link, entsize=entsize))
    strtab = secs[shstrndx]
    for s in secs:
        end = data.index(b"\0", strtab["off"] + s["name"])
        s["name"] = data[strtab["off"] + s["name"] : end].decode()
    return secs


def _elf_symbols(data: bytes, secs, wanted: set[str]) -> dict[str, int]:
    out = {}
    for s in secs:
        if s["type"] != 2:  # SHT_SYMTAB
            continue
        strs = secs[s["link"]]
        for k in range(s["size"] // 16):
            name, value, size, info, other, shndx = struct.unpack_from("<IIIBBH", data, s["off"] + 16 * k)
            end = data.index(b"\0", strs["off"] + name)
            n = data[strs["off"] + name : end].decode(errors="replace")
            if n in wanted:
                out[n] = value
    return out


def table_from_elf(elf: bytes) -> tuple[BuildId, bytes]:
    """The image's read-only data [_rodata_start, _rodata_end) as the device sees it."""
    secs = _elf_sections(elf)
    sym = _elf_symbols(elf, secs, {"_rodata_start", "_rodata_end"})
    if "_rodata_start" not in sym or "_rodata_end" not in sym:
        raise ValueError("no _rodata_start/_rodata_end symbols")
    lo, hi = sym["_rodata_start"], sym["_rodata_end"]
    img = bytearray(hi - lo)
    for s in secs:
        if not (s["flags"] & 2) or s["size"] == 0:  # SHF_ALLOC
            continue
        a, b = max(lo, s["addr"]), min(hi, s["addr"] + s["size"])
        if a >= b:
            continue
        if s["type"] == 8:  # NOBITS
            continue
        img[a - lo : b - lo] = elf[s["off"] + (a - s["addr"]) : s["off"] + (b - s["addr"])]
    data = bytes(img)
    return BuildId(lo, len(data), zlib.crc32(data[APP_DESC_BYTES:])), data


class Table:
    """Strings by offset into one image's read-only data."""

    def __init__(self, build: BuildId, data: bytes | None = None):
        self.build = build
        self.data = data
        self.extra: dict[int, bytes | None] = {}  # looked up on the board

    @classmethod
    def load(cls, path: str) -> "Table":
        raw = open(path, "rb").read()
        if raw[:4] == b"\x7fELF":
            return cls(*table_from_elf(raw))
        if raw[: len(MAGIC)] != MAGIC:
            raise ValueError(f"{path}: not a string table")
        b = BuildId(*struct.unpack_from("<III", raw, len(MAGIC)))
        data = raw[len(MAGIC) + 12 :]
        if len(data) != b[1] or zlib.crc32(data[APP_DESC_BYTES:]) != b[2]:
            raise ValueError(f"{path}: corrupt")
        return cls(b, data)

    def save(self, path: str) -> None:
        assert self.data is not None
        with open(path, "wb") as f:
            f.write(MAGIC + struct.pack("<III", *self.build) + self.data)

    def string(self, off: int) -> bytes | None:
        if self.data is not None:
            if off >= len(self.data):
                return None
            end = self.data.find(b"\0", off)
            return self.data[off : end if end >= 0 else len(self.data)]
        return self.extra.get(off)


def find_tables(paths: Iterable[str]) -> list[Table]:
    out = []
    for p in paths:
        names = [os.path.join(p, n) for n in sorted(os.listdir(p))] if os.path.isdir(p) else [p]
        for n in names:
            if n.endswith((".logstrings", ".elf")) or not os.path.isdir(p):
                try:
                    out.append(Table.load(n))
                except (ValueError, OSError):
                    pass
    return out


# -- records -------------------------------------------------------------------------------


def crc8(b: bytes) -> int:
    c = 0
    for x in b:
        c ^= x
        for _ in range(8):
            c = ((c << 1) ^ 0x07) & 0xFF if c & 0x80 else (c << 1) & 0xFF
    return c


class _In:
    def __init__(self, b: bytes, i: int):
        self.b, self.i = b, i

    def uv(self) -> int:
        v = s = 0
        while True:
            if self.i >= len(self.b):
                raise ValueError("truncated")
            x = self.b[self.i]
            self.i += 1
            v |= (x & 0x7F) << s
            if not x & 0x80:
                return v
            s += 7

    def sv(self) -> int:
        u = self.uv()
        return (u >> 1) ^ -(u & 1)

    def f64(self) -> float:
        if self.i + 8 > len(self.b):
            raise ValueError("truncated")
        v, = struct.unpack_from("<d", self.b, self.i)
        self.i += 8
        return v


SPEC_RE = re.compile(rb"%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|h|ll|l|z|j|t|L)?([diouxXcspfFeEgGaA%])")


class Unknown(Exception):
    """A string the table doesn't have: `off` is what to look up."""

    def __init__(self, off: int):
        super().__init__(off)
        self.off = off


def _fmt_int(conv: str, flags: str, width: int | None, prec: int | None, v: int) -> str:
    neg = v < 0
    mag = -v if neg else v
    base = {"x": 16, "X": 16, "p": 16, "o": 8}.get(conv, 10)
    digits = "" if mag == 0 and prec == 0 else (format(mag, {16: "x", 8: "o", 10: "d"}[base]))
    if conv == "X":
        digits = digits.upper()
    if prec is not None and len(digits) < prec:
        digits = "0" * (prec - len(digits)) + digits
    if conv == "o" and "#" in flags and not digits.startswith("0"):
        digits = "0" + digits
    pre = ""
    if conv in "di":
        pre = "-" if neg else "+" if "+" in flags else " " if " " in flags else ""
    elif conv == "p" or ("#" in flags and mag and conv in "xX"):
        pre = "0X" if conv == "X" else "0x"
    return _pad(pre, digits, width, flags, prec is None)


def _pad(pre: str, body: str, width: int | None, flags: str, zero_ok: bool) -> str:
    n = (width or 0) - len(pre) - len(body)
    if n <= 0:
        return pre + body
    if "-" in flags:
        return pre + body + " " * n
    if "0" in flags and zero_ok:
        return pre + "0" * n + body
    return " " * n + pre + body


def _fmt_float(conv: str, flags: str, width: int | None, prec: int | None, x: float) -> str:
    if conv in "aA":
        conv = "E" if conv == "A" else "e"
    pyflags = "".join(f for f in flags if f in "+ #")
    if math.isnan(x) or math.isinf(x):
        s = ("-" if math.copysign(1, x) < 0 else "+" if "+" in flags else " " if " " in flags else "") + (
            "nan" if math.isnan(x) else "inf"
        )
        if conv.isupper():
            s = s.upper()
        return _pad("", s, width, flags, False)
    p = 6 if prec is None else prec
    body = ("%" + pyflags + "." + str(p) + conv) % x  # Python's %-format is C's for these
    sign = ""
    if body[:1] in "+- ":
        sign, body = body[0], body[1:]
    return _pad(sign, body, width, flags, True)


def render(rec: bytes, lookup: Callable[[int], bytes | None]) -> tuple[int, str]:
    """(t_ms, text) of one record. Raises Unknown for a string the lookup lacks."""
    if len(rec) < 3 or rec[0] != len(rec):
        raise ValueError("bad record")
    kind = rec[1]
    i = _In(rec, 2)
    t_ms = i.uv()
    if kind == KIND_TEXT:
        return t_ms, rec[i.i :].decode("utf-8", "replace")
    if kind != KIND_FMT:
        raise ValueError("bad kind")
    fo = i.uv()
    fmt = lookup(fo)
    if fmt is None:
        raise Unknown(fo)
    out = []
    pos = 0
    for m in SPEC_RE.finditer(fmt):
        out.append(fmt[pos : m.start()].decode("utf-8", "replace"))
        pos = m.end()
        flags, w, p, ln, conv = m.group(1).decode(), m.group(2), m.group(3), m.group(4), m.group(5).decode()
        if conv == "%":
            out.append("%")
            continue
        width = prec = None
        if w == b"*":
            width = i.sv()
            if width < 0:
                flags += "-"
                width = -width
        elif w:
            width = int(w)
        if p == b"*":
            prec = i.sv()
            if prec < 0:
                prec = None
        elif p is not None:
            prec = int(p or b"0")
        if conv in "di":
            out.append(_fmt_int(conv, flags, width, prec, i.sv()))
        elif conv in "uxXop":
            out.append(_fmt_int(conv, flags, width, prec, i.uv()))
        elif conv == "c":
            out.append(_pad("", chr(i.uv()), width, flags, False))
        elif conv == "s":
            h = i.uv()
            if h & 1:
                s = lookup(h >> 1)
                if s is None:
                    raise Unknown(h >> 1)
            else:
                n = h >> 1
                s = rec[i.i : i.i + n]
                i.i += n
            if prec is not None:
                s = s[:prec]
            out.append(_pad("", s.decode("utf-8", "replace"), width, flags, False))
        else:
            out.append(_fmt_float(conv, flags, width, prec, i.f64()))
    out.append(fmt[pos:].decode("utf-8", "replace"))
    return t_ms, "".join(out)


# -- the serial stream ---------------------------------------------------------------------


class Decoder:
    """Bytes from a console in, text out: frames decoded, other bytes passed through.

    `tables`: candidate string tables (the one matching the board's build line is used).
    `ask(offsets)`: optional, sends LOGSTR for strings no table has (a live port); until the
    answer comes, records waiting on it are held (in order).
    """

    def __init__(self, tables: Iterable[Table] = (), ask: Callable[[list[int]], None] | None = None):
        self.tables = {t.build: t for t in tables}
        # One table given: use it from the first record (a capture that starts mid-run has no
        # build line yet); a build line naming another image switches away from it.
        self.table: Table | None = next(iter(self.tables.values())) if len(self.tables) == 1 else None
        self.ask = ask
        self.buf = bytearray()
        self.held: list[bytes | str] = []  # records waiting on a lookup, and text after them
        self.asked: set[int] = set()
        self.bad_frames = 0
        self.records = 0
        self.line = bytearray()  # the current text line (build / LOGSTR lines)

    def _use(self, b: BuildId) -> None:
        t = self.tables.get(b)
        if t is None:
            t = self.tables[b] = Table(b)  # strings come from the board
        self.table = t

    def _lookup(self, off: int) -> bytes | None:
        return self.table.string(off) if self.table else None

    def _text(self, raw: bytes) -> str:
        # The build line and LOGSTR answers may come in pieces (several text records, or
        # reads): look at whole lines.
        self.line += raw
        while b"\n" in self.line:
            line, _, rest = bytes(self.line).partition(b"\n")
            self.line = bytearray(rest)
            m = BUILD_RE.search(line)
            if m:
                self._use(BuildId(int(m.group(1), 16), int(m.group(2)), int(m.group(3), 16)))
            m = LOGSTR_RE.search(line)
            if m and self.table is not None and self.table.data is None:
                off = int(m.group(1))
                self.table.extra[off] = b"" if m.group(2) == b"?" else bytes.fromhex(m.group(2).decode())
        if len(self.line) > 4096:
            del self.line[:-4096]
        return raw.decode("utf-8", "replace")

    def _record(self, rec: bytes) -> Iterator[str]:
        self.records += 1
        if rec[1] == KIND_TEXT:
            text = self._text(rec[2 + len(_uv_bytes(rec, 2)) :])  # header: len, kind, t_ms
            yield from self._emit(text)
            return
        self.held.append(rec)
        yield from self._flush()

    def _emit(self, text: str) -> Iterator[str]:
        """Text in order: after any records held before it (an answer it carried may let
        them go now)."""
        self.held.append(text)
        yield from self._flush()

    def _flush(self) -> Iterator[str]:
        while self.held:
            if isinstance(self.held[0], str):
                yield self.held.pop(0)
                continue
            try:
                _, text = render(self.held[0], self._lookup)
            except Unknown as u:
                if self.ask is None or (self.table and self.table.data is not None):
                    yield f"<?fmt @{u.off:#x}> "
                    self.held.pop(0)
                    continue
                if u.off not in self.asked:
                    self.asked.add(u.off)
                    self.ask([u.off])
                return
            except ValueError:
                text = "<?record>\n"
            self.held.pop(0)
            yield text

    def feed(self, data: bytes) -> Iterator[str]:
        self.buf += data
        while self.buf:
            i = self.buf.find(FRAME_START)
            if i != 0:
                text = bytes(self.buf if i < 0 else self.buf[:i])
                # Hold a partial last line back only while it could still be a build/logstr line.
                if i < 0:
                    del self.buf[:]
                else:
                    del self.buf[:i]
                yield from self._emit(self._text(text))
                continue
            if len(self.buf) < 2:
                return
            n = self.buf[1]
            if n < 3:
                self.bad_frames += 1
                del self.buf[:1]
                continue
            if len(self.buf) < n + 2:
                return
            rec = bytes(self.buf[1 : 1 + n])
            if crc8(rec) != self.buf[1 + n]:
                self.bad_frames += 1
                del self.buf[:1]  # not a frame (or a split one): the byte is text
                yield "\x02"
                continue
            del self.buf[: n + 2]
            yield from self._record(rec)


def _uv_bytes(rec: bytes, at: int) -> bytes:
    j = at
    while rec[j] & 0x80:
        j += 1
    return rec[at : j + 1]


# -- CLI -----------------------------------------------------------------------------------


def _cmd_table(a) -> None:
    b, data = table_from_elf(open(a.elf, "rb").read())
    out = a.o or os.path.splitext(a.elf)[0] + ".logstrings"
    Table(b, data).save(out)
    print(f"{out}: build {b}, {len(data)} bytes")


def _cmd_id(a) -> None:
    print(Table.load(a.path).build)


def _cmd_decode(a) -> None:
    d = Decoder(find_tables(a.t))
    src = open(a.file, "rb") if a.file else sys.stdin.buffer
    while True:
        chunk = src.read(4096)
        if not chunk:
            break
        for s in d.feed(chunk):
            sys.stdout.write(s)
    sys.stdout.flush()


def _cmd_monitor(a) -> None:
    import serial  # pyserial

    port = serial.Serial(a.port, 115200, timeout=0.1)
    port.dtr = False  # don't reset a native-USB C6 on open (RTS low first)
    d = Decoder(find_tables(a.t), ask=lambda offs: port.write(("LOGSTR " + " ".join(map(str, offs)) + "\n").encode()))
    port.write(b"LOG TEXT\n" if a.text else b"LOG ID\n")
    try:
        while True:
            for s in d.feed(port.read(4096)):
                sys.stdout.write(s)
            sys.stdout.flush()
    except KeyboardInterrupt:
        pass


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("table")
    p.add_argument("elf")
    p.add_argument("-o")
    p.set_defaults(fn=_cmd_table)
    p = sub.add_parser("id")
    p.add_argument("path")
    p.set_defaults(fn=_cmd_id)
    p = sub.add_parser("decode")
    p.add_argument("-t", action="append", default=[])
    p.add_argument("file", nargs="?")
    p.set_defaults(fn=_cmd_decode)
    p = sub.add_parser("monitor")
    p.add_argument("port")
    p.add_argument("-t", action="append", default=[])
    p.add_argument("--text", action="store_true")
    p.set_defaults(fn=_cmd_monitor)
    a = ap.parse_args(argv)
    a.fn(a)
    return 0


if __name__ == "__main__":
    sys.exit(main())
