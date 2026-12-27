"""The flashed images carry .eh_frame as one zero word (IMAGE_ZERO_SECTIONS, BUILD.bazel).

start_cpu0 registers __eh_frame with __register_frame_info, which reads its first word
and stops at zero. If the image ended at __eh_frame instead, that read would land on
whatever flash follows the image (an older image's bytes after an update), and libgcc
would register them as unwind tables. Each image must hold a zero word at __eh_frame and
nothing of the table after it; its ELF must still hold the whole table (crash decoding).
"""

import os
import struct
import sys
import unittest

from python.runfiles import runfiles

SHT_SYMTAB = 2


def elf_sections_and_symbol(data: bytes, want: str):
    shoff = struct.unpack_from("<I", data, 0x20)[0]
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x2E)
    raw = [struct.unpack_from("<10I", data, shoff + i * shentsize) for i in range(shnum)]

    def cstr(off):
        return data[off : data.index(b"\0", off)].decode()

    names = {cstr(raw[shstrndx][4] + s[0]): s for s in raw}
    value = None
    for s in raw:
        if s[1] != SHT_SYMTAB:
            continue
        stroff = raw[s[6]][4]
        for o in range(s[4], s[4] + s[5], 16):
            st_name, st_value = struct.unpack_from("<II", data, o)
            if st_name and cstr(stroff + st_name) == want:
                value = st_value
    return names, value


def image_segments(img: bytes):
    """(load address, bytes) of an ESP app image's segments."""
    count = img[1]
    pos, out = 24, []
    for _ in range(count):
        addr, size = struct.unpack_from("<II", img, pos)
        out.append((addr, img[pos + 8 : pos + 8 + size]))
        pos += 8 + size
    return out


class EhFrameZeroTest(unittest.TestCase):
    def test_images(self):
        r = runfiles.Create()
        pairs = [p.split("=") for p in os.environ["PAIRS"].split()]
        self.assertTrue(pairs)
        for elf_path, bin_path in pairs:
            with self.subTest(image=os.path.basename(bin_path)):
                elf = open(r.Rlocation(elf_path), "rb").read()
                img = open(r.Rlocation(bin_path), "rb").read()
                sections, eh = elf_sections_and_symbol(elf, "__eh_frame")
                self.assertIsNotNone(eh, "no __eh_frame symbol")
                self.assertGreater(sections[".eh_frame"][5], 4, "the ELF lost its unwind table")
                seg = [(a, d) for a, d in image_segments(img) if a <= eh < a + len(d) + 1]
                self.assertEqual(len(seg), 1, f"no image segment reaches __eh_frame {eh:#x}")
                addr, data = seg[0]
                word = data[eh - addr : eh - addr + 4]
                self.assertEqual(word, b"\0\0\0\0", f"word at __eh_frame {eh:#x}: {word.hex()}")
                tail = len(data) - (eh - addr)
                self.assertLessEqual(tail, 16, f"{tail} B of the segment after __eh_frame")


if __name__ == "__main__":
    sys.exit(unittest.main())
