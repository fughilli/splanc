"""bundle_id.py and payload.py: the identity header and the update payload layout."""

import hashlib
import struct
import unittest

import bundle_id
import payload


class FrontendAreaPy(unittest.TestCase):
    def test_header(self):
        blob = b"C6B1" + bytes(range(60))
        h = bundle_id.header(blob)
        self.assertIn(f"kCarriedBundleLen = {len(blob)};", h)
        self.assertIn("0x%02x, 0x%02x" % tuple(hashlib.sha256(blob).digest()[:2]), h)

    @staticmethod
    def image(data_len: int) -> bytes:
        """An ESP app image: header, one segment, checksum padding, appended hash."""
        hdr = bytearray(24)
        hdr[0], hdr[1], hdr[23] = 0xE9, 1, 1
        body = bytes(hdr) + struct.pack("<II", 0x40000000, data_len) + b"a" * data_len
        body += b"\0" * (((len(body) + 1 + 15) & ~15) - len(body))
        return body + b"h" * 32

    def test_payload(self):
        app = self.image(4945)
        self.assertEqual(payload.image_len(app), len(app))
        self.assertEqual(len(app), 5024)
        bundle = b"C6B1" + b"b" * 100
        p = payload.payload(app, bundle)
        # The bundle starts on the next 4 KB boundary after the image, padded with 0xFF
        # (frontend_area.h: fe_area::bundle_offset).
        self.assertEqual(p[:5024], app)
        self.assertEqual(p[5024:8192], b"\xff" * (8192 - 5024))
        self.assertEqual(p[8192:], bundle)
        with self.assertRaises(ValueError):  # trailing bytes: not what the lamp would find
            payload.payload(app + b"x", bundle)


if __name__ == "__main__":
    unittest.main()
