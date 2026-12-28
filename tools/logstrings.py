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

The decoding is the ONE decoder, shared/deflog (Rust), loaded with ctypes from its C ABI
library (//shared/deflog:deflog_abi, libsplanc_deflog_abi.so / .dylib): this module only
binds it. The library is found at $SPLANC_DEFLOG_LIB, beside this file (the rig image's
hitl-monitor), in Bazel runfiles (a target depending on //tools:logstrings_lib), or in a
checkout's bazel-bin (after `bazel build //shared/deflog:deflog_abi`). Without it, importing
this module raises ImportError (rig readers then pass the console through undecoded).
Stdlib only otherwise; pyserial only for `monitor`.
"""

from __future__ import annotations

import argparse
import ctypes
import os
import struct
import sys
import threading
import time
from typing import Callable, Iterable

MAGIC = b"LMLS1\0\0\0"
# The app descriptor heading the read-only data: not in the CRC (deflog.h kAppDescBytes).
APP_DESC_BYTES = 256
FRAME_START = 0x02
KIND_FMT = 0
KIND_TEXT = 1
# A live reader's timing (shared/deflog/src/decoder.rs): re-ask after RETRY_S, show held
# records undecoded after GIVE_UP_S.
RETRY_S = 1.0
GIVE_UP_S = 4.0

# -- the library -----------------------------------------------------------------------------

LIB_NAME = "libsplanc_deflog_abi" + (".dylib" if sys.platform == "darwin" else ".so")


def library_path() -> str:
    """Where the decoder library is (see the module doc), or ImportError."""
    env = os.environ.get("SPLANC_DEFLOG_LIB")
    if env:
        return env
    here = os.path.dirname(os.path.abspath(__file__))
    cands = [os.path.join(here, LIB_NAME), os.path.join(here, "..", "shared", "deflog", LIB_NAME)]
    for root in (os.environ.get("RUNFILES_DIR"), os.environ.get("TEST_SRCDIR"), sys.argv[0] + ".runfiles"):
        if root:
            cands.append(os.path.join(root, "_main", "shared", "deflog", LIB_NAME))
    cands.append(os.path.join(here, "..", "bazel-bin", "shared", "deflog", LIB_NAME))
    for c in cands:
        if os.path.exists(c):
            return c
    raise ImportError(
        f"the deferred-log decoder library {LIB_NAME} isn't here: set SPLANC_DEFLOG_LIB, depend on "
        "//tools:logstrings_lib, or `bazel build //shared/deflog:deflog_abi`"
    )


_P = ctypes.c_void_p
_B = ctypes.POINTER(ctypes.c_uint8)
_SZ = ctypes.c_size_t
_SIGS = {
    "deflog_crc8": ([_B, _SZ], ctypes.c_uint8),
    "deflog_crc32": ([_B, _SZ, ctypes.c_uint32], ctypes.c_uint32),
    "deflog_renderer_new": ([], _P),
    "deflog_renderer_free": ([_P], None),
    "deflog_renderer_put": ([_P, ctypes.c_uint64, _B, _SZ], None),
    "deflog_renderer_render": ([_P, _B, _SZ], ctypes.c_int),
    "deflog_renderer_text": ([_P, ctypes.POINTER(_SZ)], _B),
    "deflog_renderer_t_ms": ([_P], ctypes.c_uint64),
    "deflog_renderer_missing": ([_P], ctypes.c_uint64),
    "deflog_bytes": ([_P, ctypes.POINTER(_SZ)], _B),
    "deflog_bytes_free": ([_P], None),
    "deflog_table_parse": ([_B, _SZ, _B, ctypes.POINTER(_P)], ctypes.c_int),
    "deflog_table_file": ([_B, _B, _SZ], _P),
    "deflog_decoder_new": ([ctypes.c_int, ctypes.c_int, ctypes.c_double, ctypes.c_double, ctypes.c_char_p], _P),
    "deflog_decoder_free": ([_P], None),
    "deflog_decoder_set_ask": ([_P, ctypes.c_int, ctypes.c_int], None),
    "deflog_decoder_add_table": ([_P, _B, _B, _SZ], None),
    "deflog_decoder_feed": ([_P, _B, _SZ, ctypes.c_double], None),
    "deflog_decoder_poll": ([_P, ctypes.c_double], None),
    "deflog_decoder_give_up": ([_P], None),
    "deflog_decoder_port_lost": ([_P, ctypes.c_double], None),
    "deflog_decoder_save_cache": ([_P], None),
    "deflog_decoder_next_text": ([_P, ctypes.POINTER(ctypes.c_double), ctypes.POINTER(_B), ctypes.POINTER(_SZ)], ctypes.c_int),
    "deflog_decoder_next_request": ([_P, ctypes.POINTER(ctypes.POINTER(ctypes.c_uint64)), ctypes.POINTER(_SZ)], ctypes.c_int),
    "deflog_decoder_stat": ([_P, ctypes.c_uint32], ctypes.c_uint64),
    "deflog_decoder_build": ([_P, _B], ctypes.c_int),
    "deflog_decoder_held": ([_P, _SZ, ctypes.POINTER(ctypes.c_double), ctypes.POINTER(_B), ctypes.POINTER(_SZ)], ctypes.c_int),
    "deflog_decoder_pending": ([_P, ctypes.POINTER(_SZ)], _B),
    "deflog_decoder_put_string": ([_P, _B, ctypes.c_uint64, _B, _SZ, ctypes.c_int], None),
}


def _load() -> ctypes.CDLL:
    path = library_path()
    try:
        lib = ctypes.CDLL(path)
    except OSError as e:
        raise ImportError(f"{path}: {e}") from e
    for name, (args, res) in _SIGS.items():
        f = getattr(lib, name)
        f.argtypes, f.restype = args, res
    return lib


_L = _load()


def _in(b: bytes):
    """bytes -> a pointer the call may read (kept alive by the caller's reference)."""
    return ctypes.cast(ctypes.c_char_p(b), _B) if b else None


def _out(p, n: int) -> bytes:
    return ctypes.string_at(p, n) if n else b""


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

    def to_bytes(self) -> bytes:
        return struct.pack("<III", *self)

    @classmethod
    def parse(cls, s: str | bytes) -> "BuildId":
        if isinstance(s, (bytes, bytearray)) and len(s) == 12:
            return cls(*struct.unpack("<III", bytes(s)))
        if isinstance(s, (bytes, bytearray)):
            s = s.decode()
        b, n, c = s.split(":")
        return cls(int(b, 16), int(n), int(c, 16))


_TABLE_ERRORS = {1: "not a string table", 2: "not a little-endian ELF32", 3: "no _rodata_start/_rodata_end symbols", 4: "corrupt"}


def _parse_table(raw: bytes, what: str = "table") -> tuple[BuildId, bytes]:
    build = (ctypes.c_uint8 * 12)()
    data = _P()
    st = _L.deflog_table_parse(_in(raw), len(raw), build, ctypes.byref(data))
    if st:
        raise ValueError(f"{what}: {_TABLE_ERRORS.get(st, st)}")
    try:
        n = _SZ()
        p = _L.deflog_bytes(data, ctypes.byref(n))
        return BuildId.parse(bytes(build)), _out(p, n.value)
    finally:
        _L.deflog_bytes_free(data)


def table_from_elf(elf: bytes) -> tuple[BuildId, bytes]:
    """The image's read-only data [_rodata_start, _rodata_end) as the device sees it."""
    if elf[:4] != b"\x7fELF":
        raise ValueError("not a little-endian ELF32")
    return _parse_table(elf, "ELF")


class Table:
    """Strings by offset into one image's read-only data (`data`; None: a build known only
    by its id, whose strings come from the board)."""

    def __init__(self, build: BuildId, data: bytes | None = None):
        self.build = BuildId(*build)
        self.data = data
        self.extra: dict[int, bytes | None] = {}  # strings from elsewhere (a cache)

    @classmethod
    def load(cls, path: str) -> "Table":
        with open(path, "rb") as f:
            return cls(*_parse_table(f.read(), path))

    def save(self, path: str) -> None:
        assert self.data is not None
        h = _L.deflog_table_file(_in(self.build.to_bytes()), _in(self.data), len(self.data))
        try:
            n = _SZ()
            raw = _out(_L.deflog_bytes(h, ctypes.byref(n)), n.value)
        finally:
            _L.deflog_bytes_free(h)
        with open(path, "wb") as f:
            f.write(raw)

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
    b = bytes(b)
    return _L.deflog_crc8(_in(b), len(b))


class Unknown(Exception):
    """A string the table doesn't have: `off` is what to look up."""

    def __init__(self, off: int):
        super().__init__(off)
        self.off = off


_RENDER_ERRORS = {2: "bad record", 3: "truncated", 4: "a conversion records don't carry"}
_tls = threading.local()


def render(rec: bytes, lookup: Callable[[int], bytes | None]) -> tuple[int, str]:
    """(t_ms, text) of one record. Raises Unknown for a string the lookup lacks, ValueError
    for a record that doesn't render."""
    rec = bytes(rec)
    r = getattr(_tls, "renderer", None)
    if r is None:
        r = _tls.renderer = _Handle(_L.deflog_renderer_new(), _L.deflog_renderer_free)
    _L.deflog_renderer_free(r.h)
    r.h = _L.deflog_renderer_new()  # forget the last record's strings
    for _ in range(256):
        st = _L.deflog_renderer_render(r.h, _in(rec), len(rec))
        if st == 0:
            n = _SZ()
            text = _out(_L.deflog_renderer_text(r.h, ctypes.byref(n)), n.value)
            return _L.deflog_renderer_t_ms(r.h), text.decode("utf-8", "replace")
        if st != 1:
            raise ValueError(_RENDER_ERRORS.get(st, st))
        off = _L.deflog_renderer_missing(r.h)
        s = lookup(off)
        if s is None:
            raise Unknown(off)
        s = bytes(s)
        _L.deflog_renderer_put(r.h, off, _in(s), len(s))
    raise ValueError("bad record")


class _Handle:
    def __init__(self, h, free):
        self.h, self._free = h, free

    def __del__(self):
        if self.h and self._free:
            self._free(self.h)
            self.h = None


# -- the serial stream ---------------------------------------------------------------------


class Decoder:
    """Bytes from a console in, text out: frames decoded, other bytes passed through
    (shared/deflog/src/decoder.rs).

    `tables`: candidate string tables (the one matching the board's build line is used; the
    only one given is used from the first record).
    `ask(offsets)`: optional, sends LOGSTR for strings no table has (a live port); until the
    answer comes, records waiting on it are held (in order). `ask_build()`: optional, sends
    LOG ID, asked first while the build is unknown.
    `cache_dir`: keep the board's answers there per build (the next reader asks nothing).

    feed(data) -> [text]. A reader that owns a live port also uses the timed calls, which
    return [(arrival time, text)]: feed_timed(data, now), poll(now) while the port is quiet
    (stale frame starts, re-asks, giving up), give_up(), port_lost(now) / close(now).
    """

    def __init__(
        self,
        tables: Iterable[Table] = (),
        ask: Callable[[list[int]], None] | None = None,
        *,
        ask_build: Callable[[], None] | None = None,
        cache_dir: str | None = None,
        retry_s: float = RETRY_S,
        give_up_s: float = GIVE_UP_S,
    ):
        tables = list(tables)
        self.tables = {t.build: t for t in tables}
        self._h = _Handle(
            _L.deflog_decoder_new(
                ask is not None, ask_build is not None, retry_s, give_up_s, cache_dir.encode() if cache_dir else None
            ),
            _L.deflog_decoder_free,
        )
        self._ask, self._ask_build = ask, ask_build
        for t in tables:
            b = t.build.to_bytes()
            if t.data is not None:
                _L.deflog_decoder_add_table(self._h.h, _in(b), _in(t.data), len(t.data))
            for off, s in t.extra.items():
                s = b"" if s is None else bytes(s)
                _L.deflog_decoder_put_string(self._h.h, _in(b), off, _in(s), len(s), 1)

    # -- asking the board (settable after construction) -------------------------------------

    @property
    def ask(self):
        return self._ask

    @ask.setter
    def ask(self, fn) -> None:
        self._ask = fn
        _L.deflog_decoder_set_ask(self._h.h, fn is not None, self._ask_build is not None)

    @property
    def ask_build(self):
        return self._ask_build

    @ask_build.setter
    def ask_build(self, fn) -> None:
        self._ask_build = fn
        _L.deflog_decoder_set_ask(self._h.h, self._ask is not None, fn is not None)

    # -- what the decoder says ----------------------------------------------------------------

    def _drain(self) -> list:
        d = self._h.h
        out = []
        t, p, n = ctypes.c_double(), _B(), _SZ()
        while _L.deflog_decoder_next_text(d, ctypes.byref(t), ctypes.byref(p), ctypes.byref(n)):
            out.append((t.value, _out(p, n.value).decode("utf-8", "replace")))
        offs = ctypes.POINTER(ctypes.c_uint64)()
        while True:
            k = _L.deflog_decoder_next_request(d, ctypes.byref(offs), ctypes.byref(n))
            if k < 0:
                break
            if k == 0:
                if self.ask_build is not None:
                    self.ask_build()
            elif self.ask is not None:
                self.ask([offs[i] for i in range(n.value)])
        return out

    def _stat(self, i: int) -> int:
        return _L.deflog_decoder_stat(self._h.h, i)

    @property
    def bad_frames(self) -> int:
        return self._stat(0)

    @property
    def records(self) -> int:
        return self._stat(1)

    @property
    def gave_up(self) -> int:
        """Records shown undecoded (`<?fmt @off rec=<hex>>`)."""
        return self._stat(2)

    @property
    def held(self) -> list:
        """What waits for a string answer, oldest first: record bytes, or text after them."""
        out = []
        t, p, n = ctypes.c_double(), _B(), _SZ()
        i = 0
        while True:
            k = _L.deflog_decoder_held(self._h.h, i, ctypes.byref(t), ctypes.byref(p), ctypes.byref(n))
            if k < 0:
                return out
            b = _out(p, n.value)
            out.append(b if k == 1 else b.decode("utf-8", "replace"))
            i += 1

    @property
    def buf(self) -> bytes:
        """The bytes of a frame still being received."""
        n = _SZ()
        return _out(_L.deflog_decoder_pending(self._h.h, ctypes.byref(n)), n.value)

    @property
    def table(self) -> Table | None:
        """The table in use (the build the board named, or the only one given)."""
        b = (ctypes.c_uint8 * 12)()
        if not _L.deflog_decoder_build(self._h.h, b):
            return None
        build = BuildId.parse(bytes(b))
        return self.tables.get(build) or Table(build)

    # -- the stream -----------------------------------------------------------------------------

    def feed_timed(self, data: bytes, now: float = 0.0) -> list:
        data = bytes(data)
        _L.deflog_decoder_feed(self._h.h, _in(data), len(data), now)
        return self._drain()

    def feed(self, data: bytes) -> list:
        return [s for _, s in self.feed_timed(data)]

    def poll(self, now: float) -> list:
        _L.deflog_decoder_poll(self._h.h, now)
        return self._drain()

    def give_up(self) -> list:
        _L.deflog_decoder_give_up(self._h.h)
        return self._drain()

    def port_lost(self, now: float = 0.0) -> list:
        _L.deflog_decoder_port_lost(self._h.h, now)
        return self._drain()

    def close(self, now: float = 0.0) -> list:
        return self.port_lost(now)

    def save_cache(self) -> None:
        _L.deflog_decoder_save_cache(self._h.h)


# -- CLI -----------------------------------------------------------------------------------


def _cmd_table(a) -> None:
    with open(a.elf, "rb") as f:
        b, data = table_from_elf(f.read())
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
    for _, s in d.close():
        sys.stdout.write(s)
    sys.stdout.flush()


def _cmd_monitor(a) -> None:
    import serial  # pyserial

    # Open without resetting the board: pyserial raises DTR and RTS on open, and DTR low
    # with RTS high drives a C6's EN low. RTS off first, then DTR, then open.
    port = serial.Serial()
    port.port, port.baudrate, port.timeout = a.port, 115200, 0.1
    port.rts = False
    port.dtr = False
    port.open()
    d = Decoder(
        find_tables(a.t),
        ask=lambda offs: port.write(("LOGSTR " + " ".join(map(str, offs)) + "\n").encode()),
        ask_build=lambda: port.write(b"LOG ID\n"),
    )
    port.write(b"LOG TEXT\n" if a.text else b"LOG ID\n")
    try:
        while True:
            chunk = port.read(4096)
            now = time.monotonic()
            for _, s in d.feed_timed(chunk, now) if chunk else d.poll(now):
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
