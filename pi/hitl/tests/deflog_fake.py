"""Test helpers: deferred-log records built after firmware/player_app/deflog.h's layout, a
fake player console that answers `LOG ID` / `LOGSTR` / `LOG BENCH`, and an in-memory
stand-in for pyserial's Serial on it (so the rig readers run unchanged, without a pty)."""

from __future__ import annotations

import struct
import threading
import time
import types
import zlib

import logstrings as ls

APP = b"\0" * ls.APP_DESC_BYTES
BENCH_LINE = (
    b"[logbench] lines=5 iters=500 encode=28924ns vsnprintf=90200ns render=125488ns "
    b"bytes=158/370 mismatches=0\n"
)


def uv(v: int) -> bytes:
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        out.append(b | 0x80 if v else b)
        if not v:
            return bytes(out)


def sv(v: int) -> bytes:
    return uv((-v << 1) - 1 if v < 0 else v << 1)


class Image:
    """A fake image's read-only data: strings placed after the app descriptor."""

    def __init__(self):
        self.data = bytearray(APP)
        self.at: dict[bytes, int] = {}

    def put(self, s: bytes) -> int:
        if s not in self.at:
            self.at[s] = len(self.data)
            self.data += s + b"\0"
        return self.at[s]

    @property
    def build(self) -> ls.BuildId:
        d = bytes(self.data)
        return ls.BuildId(0x42000020, len(d), zlib.crc32(d[ls.APP_DESC_BYTES :]))

    def string(self, off: int) -> bytes | None:
        if off >= len(self.data):
            return None
        return bytes(self.data[off : self.data.index(b"\0", off)])

    def record(self, fmt: bytes, *args, t_ms: int = 1234) -> bytes:
        """("i", v) / ("u", v) / ("f", x) / ("s", bytes) inline / ("S", bytes) by offset."""
        body = uv(t_ms) + uv(self.put(fmt))
        for kind, v in args:
            if kind == "i":
                body += sv(v)
            elif kind == "u":
                body += uv(v)
            elif kind == "f":
                body += struct.pack("<d", v)
            elif kind == "s":
                body += uv(len(v) << 1) + v
            elif kind == "S":
                body += uv((self.put(v) << 1) | 1)
        return bytes([len(body) + 2, ls.KIND_FMT]) + body


def text_record(text: bytes, t_ms: int = 7) -> bytes:
    body = uv(t_ms) + text
    return bytes([len(body) + 2, ls.KIND_TEXT]) + body


def frame(rec: bytes) -> bytes:
    return b"\x02" + rec + bytes([ls.crc8(rec)])


def build_line(b, mode: str = "records") -> bytes:
    return b"[log] build=%08x:%d:%08x (%s) ring hwm=1/4096 drops=0\n" % (b[0], b[1], b[2], mode.encode())


def units(raw: bytes) -> list[bytes]:
    """A console capture cut into what the firmware writes whole: frames and text runs."""
    out, i = [], 0
    while i < len(raw):
        if raw[i] == 2 and i + 1 < len(raw) and raw[i + 1] >= 3 and i + raw[i + 1] + 2 <= len(raw):
            n = raw[i + 1]
            if ls.crc8(raw[i + 1 : i + 1 + n]) == raw[i + 1 + n]:
                out.append(raw[i : i + n + 2])
                i += n + 2
                continue
        j = raw.find(b"\x02", i + 1)
        j = len(raw) if j < 0 else j
        out.append(raw[i:j])
        i = j
    return out


class Board:
    """A player console: one serial stream of `script` units (each written whole, as the
    firmware writes a frame or a line) and its answers to console lines, which go out
    only between units, never inside a frame. A read returns at most `read_size` bytes
    (None: the rest of the current unit), so frames still split across reads.

    `strings(off)` -> bytes | None looks a string up (None: answers `?`); `build` is
    what LOG ID reports; `answer=False` makes it deaf to LOGSTR."""

    def __init__(self, script, strings, build, answer: bool = True, read_size=None):
        self.script = list(script)
        self.read_size = read_size
        self.current = b""
        self.replies: list[bytes] = []
        self.strings, self.build, self.answer = strings, build, answer
        self.inbox = bytearray()
        self.lines: list[str] = []
        self.lock = threading.Lock()
        self.text_mode = False

    def written(self, data: bytes) -> None:
        with self.lock:
            self.inbox += data
            while b"\n" in self.inbox:
                line, _, rest = bytes(self.inbox).partition(b"\n")
                self.inbox = bytearray(rest)
                self._command(line.decode())

    def _reply(self, text: bytes) -> None:
        self.replies.append(text if self.text_mode else frame(text_record(text)))

    def _command(self, line: str) -> None:
        self.lines.append(line)
        w = line.split()
        if w[:1] == ["LOGSTR"] and self.answer:
            for o in w[1:]:
                s = self.strings(int(o))
                if s is None:
                    self._reply(b"[logstr] %s ?\n" % o.encode())
                    continue
                # As serial_log.h log_console: the hex in chunks, each its own text record.
                self._reply(b"[logstr] %s " % o.encode())
                h = s.hex().encode() + b"\n"
                for i in range(0, len(h), 128):
                    self._reply(h[i : i + 128])
        elif w[:2] == ["LOG", "ID"]:
            self._reply(build_line(self.build, "text" if self.text_mode else "records"))
        elif w[:2] == ["LOG", "TEXT"]:
            self.text_mode = True
            self._reply(build_line(self.build, "text"))
        elif w[:2] == ["LOG", "BIN"]:
            self.text_mode = False
            self._reply(build_line(self.build, "records"))
        elif w[:2] == ["LOG", "BENCH"]:
            self._reply(BENCH_LINE)

    def read(self, n: int) -> bytes:
        with self.lock:
            if not self.current:
                if self.replies:
                    self.current = self.replies.pop(0)
                elif self.script:
                    self.current = self.script.pop(0)
            k = n
            if self.read_size is not None:
                k = min(n, self.read_size() if callable(self.read_size) else self.read_size)
            data, self.current = self.current[:k], self.current[k:]
            return data


def serial_module(boards: dict) -> types.ModuleType:
    """A `serial` module whose Serial(port) talks to boards[port]."""

    class Serial:
        # Serial(port, ...) opens at once; Serial() opens at open(), with .port set.
        def __init__(self, port=None, baudrate=115200, timeout=None, write_timeout=None):
            self.port, self.baudrate, self.timeout = port, baudrate, timeout or 0.01
            self.rts = self.dtr = True
            self.board = None
            if port is not None:
                self.open()

        def open(self) -> None:
            if self.port not in boards:
                raise OSError(f"no such port {self.port}")
            self.board = boards[self.port]

        def read(self, n: int) -> bytes:
            data = self.board.read(n)
            if not data:
                time.sleep(min(self.timeout, 0.02))
            return data

        @property
        def in_waiting(self) -> int:
            return 0

        def write(self, b: bytes) -> int:
            self.board.written(b)
            return len(b)

        def flush(self) -> None:
            pass

        def reset_input_buffer(self) -> None:
            pass

        def close(self) -> None:
            pass

    m = types.ModuleType("serial")
    m.Serial = Serial
    m.SerialException = OSError
    return m
