"""flash_server's /logs: the player's deferred-log records come out as text (strings
from the board when no table matches), ?raw=1 streams the bytes untouched. A fake port
stands in for the board; no serial device, no bazel."""

from __future__ import annotations

import os
import sys
import threading
import unittest
import urllib.request
import zlib
from http.server import ThreadingHTTPServer
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import flash_server  # noqa: E402
import logstrings  # noqa: E402

# A fake image's read-only data: the app descriptor, then one format string.
FMT = b"[net] t=%u ip=%s\n"
DATA = b"\0" * logstrings.APP_DESC_BYTES + FMT + b"\0"
BUILD = logstrings.BuildId(0x42000020, len(DATA), zlib.crc32(DATA[logstrings.APP_DESC_BYTES :]))


def _uv(v: int) -> bytes:
    out = bytearray()
    while True:
        b, v = v & 0x7F, v >> 7
        out.append(b | (0x80 if v else 0))
        if not v:
            return bytes(out)


def _frame(body: bytes, kind: int = logstrings.KIND_FMT) -> bytes:
    rec = bytes([len(body) + 2, kind]) + body
    return b"\x02" + rec + bytes([logstrings.crc8(rec)])


RECORD = _frame(_uv(5) + _uv(logstrings.APP_DESC_BYTES) + _uv(42) + _uv(len(b"10.0.0.7") << 1) + b"10.0.0.7")
CONSOLE = b"boot text\n" + RECORD + b"after\n"


class FakePort:
    """The board: CONSOLE, then answers to LOG ID / LOGSTR (as plain text lines)."""

    def __init__(self, *_a) -> None:
        self.out = bytearray(CONSOLE)
        self.inbox = b""
        self.lines: list[str] = []
        FakePort.last = self

    def write(self, data: bytes) -> None:
        self.inbox += data
        while b"\n" in self.inbox:
            line, self.inbox = self.inbox.split(b"\n", 1)
            self.lines.append(line.decode())
            w = line.decode().split()
            if w[:2] == ["LOG", "ID"]:
                self.out += b"[log] build=%08x:%d:%08x (records)\n" % BUILD
            elif w[:1] == ["LOGSTR"]:
                for off in map(int, w[1:]):
                    s = DATA[off : DATA.index(b"\0", off)]
                    self.out += b"[logstr] %d %s\n" % (off, s.hex().encode())

    def read_some(self, timeout: float = 0.2) -> bytes:
        data, self.out = bytes(self.out[:7]), self.out[7:]
        return data

    def close(self) -> None:
        pass


class LogsTest(unittest.TestCase):
    def setUp(self) -> None:
        flash_server.CFG.update(port="/dev/fake", baud=115200, tables=[])
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), flash_server.Handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def _get(self, query: str) -> str:
        url = f"http://127.0.0.1:{self.srv.server_address[1]}/logs?seconds=1{query}"
        with mock.patch.object(flash_server, "_Serial", FakePort):
            with urllib.request.urlopen(url, timeout=20) as r:
                return r.read().decode("utf-8", "replace")

    def test_records_are_decoded_with_strings_from_the_board(self) -> None:
        body = self._get("")
        self.assertIn("records decoded", body)
        self.assertIn("boot text\n", body)
        self.assertIn("[net] t=42 ip=10.0.0.7\nafter\n", body)
        self.assertEqual(FakePort.last.lines[0], "LOG ID")
        self.assertIn(f"LOGSTR {logstrings.APP_DESC_BYTES}", FakePort.last.lines)

    def test_a_matching_table_needs_no_lookups(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            logstrings.Table(BUILD, DATA).save(os.path.join(d, "app.logstrings"))
            flash_server.CFG["tables"] = [d]
            body = self._get("")
        self.assertIn("[net] t=42 ip=10.0.0.7\n", body)
        self.assertEqual(FakePort.last.lines, ["LOG ID"])

    def test_raw_streams_the_bytes(self) -> None:
        body = self._get("&raw=1")
        self.assertIn("records NOT decoded (raw)", body)
        self.assertIn("\x02", body)
        self.assertNotIn("[net] t=42", body)
        self.assertEqual(FakePort.last.lines, [])


if __name__ == "__main__":
    unittest.main()
