"""tools/logstrings.py: records built here (a tiny encoder after deflog.h's layout) round
trip through Decoder/render to the text C's printf would print."""

from __future__ import annotations

import struct
import unittest

import logstrings as ls

APP = b"\0" * ls.APP_DESC_BYTES


def uv(v: int) -> bytes:
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def sv(v: int) -> bytes:
    return uv((v << 1) ^ (v >> 63) if v < 0 else v << 1)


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

    def table(self) -> ls.Table:
        import zlib

        d = bytes(self.data)
        return ls.Table(ls.BuildId(0x42000020, len(d), zlib.crc32(d[ls.APP_DESC_BYTES :])), d)


def record(img: Image, fmt: bytes, *args, t_ms: int = 1234) -> bytes:
    """A fmt record: args are ("i", v) / ("u", v) / ("f", x) / ("s", bytes) inline /
    ("S", bytes) by offset into the image."""
    body = uv(t_ms) + uv(img.put(fmt))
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
            body += uv((img.put(v) << 1) | 1)
    rec = bytes([0, ls.KIND_FMT]) + body
    return bytes([len(rec)]) + rec[1:]


def text_record(text: bytes, t_ms: int = 7) -> bytes:
    rec = bytes([0, ls.KIND_TEXT]) + uv(t_ms) + text
    return bytes([len(rec)]) + rec[1:]


def frame(rec: bytes) -> bytes:
    return b"\x02" + rec + bytes([ls.crc8(rec)])


class RenderTests(unittest.TestCase):
    CASES = [
        (b"[net] t=%lu segs=%u\n", [("u", 123456), ("u", 12)], "[net] t=123456 segs=12\n"),
        (b"d=%d neg=%d i=%i\n", [("i", 5), ("i", -0x7880), ("i", 0)], None),
        (b"x=%x X=%X #x=%#x 02x=%02x\n", [("u", 0xBEEF), ("u", 0xBEEF), ("u", 255), ("u", 7)], None),
        (b"%s/%s!\n", [("s", b"inline"), ("S", b"by-offset")], "inline/by-offset!\n"),
        (b"c=%c%c\n", [("u", ord("W")), ("u", ord("!"))], "c=W!\n"),
        (b"%.1f %.3f %f\n", [("f", 28.8), ("f", 0.0123), ("f", -45.21)], None),
        (b"%e %.2E\n", [("f", 12345.678), ("f", -0.00012)], None),
        (b"%g %g %.3g\n", [("f", 0.0001), ("f", 123456789.0), ("f", 3.14159)], None),
        (b"100%% done %d%%\n", [("i", 95)], "100% done 95%\n"),
        (b"[%5d|%-5d|%05d]\n", [("i", 42), ("i", 42), ("i", -42)], None),
        (b"[%8s|%-8s|%.3s]\n", [("s", b"ab"), ("s", b"cd"), ("s", b"truncate")], "[      ab|cd      |tru]\n"),
        (b"[%.5d|%8.3f]\n", [("i", 42), ("f", 3.14159)], None),
        (b"[%*d|%-*d|%.*f]\n", [("i", 6), ("i", 7), ("i", 4), ("i", 8), ("i", 2), ("f", 2.71828)], "[     7|8   |2.72]\n"),
        (b"[%*d]\n", [("i", -4), ("i", 3)], "[3   ]\n"),
        (b"%lu.%02lu frame=%lu\n", [("u", 11), ("u", 3), ("u", 643)], "11.03 frame=643\n"),
    ]

    @staticmethod
    def _c(fmt: bytes, args) -> str:
        """What C's printf prints (Python's %-formatting agrees for these)."""
        py = fmt.decode().replace("%lu", "%u").replace("%i", "%d").replace("%u", "%d")
        vals = [v.decode() if isinstance(v, bytes) else v for _, v in args]
        return py % tuple(vals)

    def test_round_trip(self) -> None:
        img = Image()
        recs = [(record(img, f, *a), f, a, want) for f, a, want in self.CASES]
        t = img.table()
        for rec, f, a, want in recs:
            t_ms, text = ls.render(rec, t.string)
            self.assertEqual(t_ms, 1234)
            self.assertEqual(text, want if want is not None else self._c(f, a), f)

    def test_unknown_string(self) -> None:
        img = Image()
        rec = record(img, b"x %s\n", ("S", b"elsewhere"))
        with self.assertRaises(ls.Unknown) as e:
            ls.render(rec, lambda off: b"x %s\n" if off == img.at[b"x %s\n"] else None)
        self.assertEqual(e.exception.off, img.at[b"elsewhere"])

    def test_truncated_record(self) -> None:
        img = Image()
        rec = record(img, b"%d %d\n", ("i", 1))  # one arg short
        with self.assertRaises(ValueError):
            ls.render(rec, img.table().string)


class DecoderTests(unittest.TestCase):
    def test_frames_text_and_partial_reads_with_one_table(self) -> None:
        img = Image()
        r1 = record(img, b"[a] %d\n", ("i", -3))
        r2 = record(img, b"[b] %s\n", ("S", b"ok"))
        stream = b"ESP-ROM:esp32c6\r\n" + frame(r1) + b"plain\n" + frame(text_record(b"[t] hi\n")) + frame(r2)
        d = ls.Decoder([img.table()])  # one table: used from the first record
        out = "".join(s for i in range(len(stream)) for s in d.feed(stream[i : i + 1]))
        self.assertEqual(out, "ESP-ROM:esp32c6\r\n[a] -3\nplain\n[t] hi\n[b] ok\n")
        self.assertEqual(d.records, 3)

    def test_corrupt_frame_is_text(self) -> None:
        img = Image()
        f = bytearray(frame(record(img, b"[a] %d\n", ("i", 1))))
        f[-1] ^= 0xFF
        d = ls.Decoder([img.table()])
        # A byte that looked like a frame start waits for a frame's worth of bytes: the
        # stream that follows lets it go.
        out = "".join(d.feed(bytes(f) + b"\n" + b"x" * 300 + b"END\n"))
        self.assertTrue(out.startswith("\x02"))  # shown, not dropped
        self.assertGreaterEqual(d.bad_frames, 1)
        self.assertTrue(out.endswith("END\n"))

    def test_logstr_answers_drive_decoding(self) -> None:
        img = Image()
        rec = record(img, b"[a] %s=%u\n", ("S", b"key"), ("u", 9))
        t = img.table()
        asked: list[list[int]] = []
        d = ls.Decoder(ask=asked.append)
        build = b"[log] build=%08x:%d:%08x (records; LOG TEXT for text)\n" % tuple(t.build)
        out = "".join(d.feed(build + frame(rec) + b"after\n"))
        self.assertEqual(out, build.decode())  # the record (and the text after it) wait
        self.assertEqual(asked, [[img.at[b"[a] %s=%u\n"]]])

        def answer(off: int) -> bytes:
            return b"[logstr] %d %s\n" % (off, t.string(off).hex().encode())

        out = "".join(d.feed(frame(text_record(answer(asked[0][0])))))
        self.assertEqual(asked[1], [img.at[b"key"]])
        out += "".join(d.feed(frame(text_record(answer(asked[1][0])))))
        self.assertIn("[a] key=9\nafter\n", out)
        self.assertLess(out.index("[a] key=9"), out.index("after"))


if __name__ == "__main__":
    unittest.main()
