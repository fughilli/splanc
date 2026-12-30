"""The C6's MESH ON asks for one piece of heap no larger than mesh_ffi.rs BLOCK_PIECE.

mesh_ffi.rs fails the firmware build when the mesh state is over it. This test reads the
state's real size from the ELF, repeats mesh_glue.h's alloc_len with the constants of the C++
side (so the Rust and C++ numbers can't drift apart), and prints the bytes left.
"""

import os
import re
import struct
import unittest

from python.runfiles import runfiles

HEAP_OVERHEAD = 12  # heap poisoning (mesh_block_class.h kHeapOverhead, light poisoning)


def read(env):
    with open(runfiles.Create().Rlocation(os.environ[env]), "rb") as f:
        return f.read()


def constant(text, pattern):
    """The one integer `pattern` finds in `text` (a product like 14 * 1024 is worked out)."""
    found = re.findall(pattern, text)
    assert len(found) == 1, f"{pattern}: {found}"
    n = 1
    for factor in found[0].replace("_", "").split("*"):
        n *= int(factor)
    return n


def piece(state, tick_stack, lock, sl_log2):
    """mesh_glue.h alloc_len: what MESH ON asks malloc for with a state of `state` bytes."""
    need = ((state + 15) & ~15) + tick_stack + lock + HEAP_OVERHEAD
    step = 1 << (need.bit_length() - 1 - sl_log2)
    return ((need + step - 1) & ~(step - 1)) - HEAP_OVERHEAD


def returned_constant(code):
    """What a riscv32 function that only loads a constant and returns puts in a0."""
    a0 = i = 0
    while i < len(code):
        (h,) = struct.unpack_from("<H", code, i)
        if h & 3 == 3:
            (w,) = struct.unpack_from("<I", code, i)
            i += 4
            imm = (w >> 20) - ((w >> 31) << 12)
            rd, rs1, op = (w >> 7) & 31, (w >> 15) & 31, w & 0x707F
            if w & 0x7F == 0x37 and rd == 10:  # lui a0
                a0 = w & 0xFFFFF000
            elif op == 0x13 and rd == 10 and rs1 in (0, 10):  # addi a0, x0|a0
                a0 = imm + (a0 if rs1 else 0)
            else:
                break
        else:
            i += 2
            if h == 0x8082:  # ret
                return a0 & 0xFFFFFFFF
            imm = ((h >> 2) & 31) - ((h >> 12 & 1) << 5)
            if h & 3 != 1 or (h >> 7) & 31 != 10:
                break
            if h >> 13 == 3:  # c.lui a0
                a0 = imm << 12
            elif h >> 13 == 2:  # c.li a0
                a0 = imm
            elif h >> 13 == 0:  # c.addi a0
                a0 += imm
            else:
                break
    raise AssertionError(f"ns_mesh_size no longer returns a plain constant: {code.hex()}")


def function(elf, name):
    """The code bytes of `name` in a 32-bit little-endian ELF."""
    (shoff,) = struct.unpack_from("<I", elf, 32)
    entsize, count = struct.unpack_from("<HH", elf, 46)
    sections = [struct.unpack_from("<10I", elf, shoff + i * entsize) for i in range(count)]
    for s in (s for s in sections if s[1] == 2):  # SHT_SYMTAB
        names = sections[s[6]][4]
        for off in range(s[4], s[4] + s[5], 16):
            st_name, value, size, _, _, shndx = struct.unpack_from("<IIIBBH", elf, off)
            at = names + st_name
            if size and elf[at : elf.index(b"\0", at)] == name.encode():
                sec = sections[shndx]
                at = sec[4] + value - sec[3]
                return elf[at : at + size]
    raise AssertionError(f"no {name} in the ELF")


class MeshBlockBudget(unittest.TestCase):
    def setUp(self):
        glue, cls = read("MESH_GLUE_H").decode(), read("MESH_BLOCK_CLASS_H").decode()
        self.allowed = constant(
            read("MESH_FFI_RS").decode(), r"const BLOCK_PIECE: usize = ([\d_]+);"
        )
        self.args = (
            constant(glue, r"#else\nconstexpr uint32_t kTickStack = ([\d* ]+);"),
            constant(cls, r"kLockAllowance = (\d+);"),
            constant(cls, r"kSlLog2 = (\d+);"),
        )

        tick_stack, lock, _ = self.args
        self.limit = (self.allowed - tick_stack - lock) & ~15

    def test_limit(self):
        """A state at the limit asks for exactly what is allowed, one byte more for a class more."""
        self.assertEqual(piece(self.limit, *self.args), self.allowed)
        self.assertEqual(piece(self.limit + 1, *self.args), self.allowed + 1024)

    def test_image(self):
        state = returned_constant(function(read("ELF"), "ns_mesh_size"))
        asks = piece(state, *self.args)
        print(
            f"mesh state {state:,} B of {self.limit:,} B: {self.limit - state:,} B left. "
            f"MESH ON asks for {asks:,} B in one piece, {self.allowed:,} B allowed."
        )
        self.assertLessEqual(asks, self.allowed, "over mesh_ffi.rs BLOCK_PIECE")


if __name__ == "__main__":
    unittest.main()
