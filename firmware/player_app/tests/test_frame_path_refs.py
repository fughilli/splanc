"""frame_path_pinned_test's reading of the code: which flash data a pinned function reads.

LISTING is real objdump output of a few hand-written functions. Its `# <address>` note on the
counter in `counts` is wrong (that a2 never held the lui's value), which failed the gate for any
image whose layout put table-like bytes at the made-up address."""

import re
import struct
import unittest

import test_frame_path_pinned as gate

LISTING = """
42000000 <counts>:
42000000:	beqz	a1,42000006 <counts+0x6>
42000002:	li	a2,0
42000004:	j	4200000e <counts+0xe>
42000006:	lui	a2,0x42100
4200000a:	sw	a2,0(a0)
4200000c:	ret
4200000e:	lbu	a3,0(a0)
42000012:	add	a4,a4,a3
42000014:	addi	a2,a2,1 # 42100001 <core_panic+0xfff85>
42000016:	bne	a2,a1,4200000e <counts+0xe>
4200001a:	mv	a0,a4
4200001c:	ret

4200001e <reads_table>:
4200001e:	slli	a0,a0,0x2
42000020:	lui	a5,0x42100
42000024:	add	a5,a5,a0
42000026:	lw	a0,256(a5) # 42100100 <core_panic+0x100084>
4200002a:	ret

4200002c <reads_twice>:
4200002c:	lui	a5,0x42100
42000030:	lw	a0,32(a5)
42000032:	lw	a1,256(a5) # 42100100 <core_panic+0x100084>
42000036:	add	a0,a0,a1
42000038:	ret

4200003a <reads_past_branch>:
4200003a:	lui	a5,0x42100
4200003e:	beqz	a0,42000044 <reads_past_branch+0xa>
42000040:	li	a5,0
42000042:	ret
42000044:	addi	a5,a5,256 # 42100100 <core_panic+0x100084>
42000048:	lw	a0,0(a5)
4200004a:	ret

4200004c <switches>:
4200004c:	slli	a0,a0,0x2
4200004e:	lui	a4,0x42100
42000052:	lui	a5,0x42100
42000056:	add	a5,a5,a0
42000058:	lw	a5,16(a5)
4200005a:	jr	a5
4200005c:	li	a0,0
4200005e:	ret
42000060:	addi	a4,a4,256 # 42100100 <core_panic+0x100084>
42000064:	lw	a0,0(a4)
42000066:	ret

42000068 <checks>:
42000068:	bnez	a0,4200007a <checks+0x12>
4200006a:	lui	a0,0x42100
4200006e:	addi	a0,a0,256 # 42100100 <core_panic+0x100084>
42000072:	auipc	ra,0x0
42000076:	jalr	10(ra) # 4200007c <core_panic>
4200007a:	ret

4200007c <core_panic>:
4200007c:	j	4200007c <core_panic>
"""

BASE = 0x42100000
PINNED_END = BASE + 0x80  # the pinned head of .flash.rodata; everything past it is unpinned
TABLE = BASE + 0x100
CASES = (0x4200005C, 0x42000060)  # `switches`' two cases


def rodata():
    """Table-like bytes everywhere, the switch's jump table at 0x10."""
    d = bytearray(b"\x81\x92\xa3\xb4" * 0x80)
    struct.pack_into("<2I", d, 0x10, *CASES)
    return BASE, bytes(d)


def stray(*pinned, data=None):
    return gate.stray_tables(
        LISTING, data or rodata(), PINNED_END, set(pinned), re.compile("|".join(gate.COLD))
    )


class FramePathRefs(unittest.TestCase):
    def test_a_counter_is_not_an_address(self):
        self.assertIn("addi\ta2,a2,1 # 42100001", LISTING, "objdump's wrong note")
        refs = gate.data_refs(LISTING, rodata(), re.compile("panic"))
        self.assertEqual(refs["counts"], set())
        # Not even with nothing pinned at all, where the made-up address would count.
        self.assertEqual(
            gate.stray_tables(LISTING, rodata(), BASE, {"counts"}, re.compile("panic")), {}
        )

    def test_a_render_function_that_reads_an_unpinned_table_fails(self):
        self.assertEqual(stray("reads_table"), {TABLE: "reads_table"})

    def test_every_read_through_one_upper_half_counts(self):
        refs = gate.data_refs(LISTING, rodata(), re.compile("panic"))
        self.assertEqual(refs["reads_twice"], {BASE + 0x20, TABLE})
        self.assertEqual(stray("reads_twice"), {TABLE: "reads_twice"})

    def test_an_upper_half_is_followed_over_a_branch(self):
        self.assertEqual(stray("reads_past_branch"), {TABLE: "reads_past_branch"})

    def test_a_switch_case_is_followed_through_its_jump_table(self):
        self.assertEqual(stray("switches"), {TABLE: "switches"})

    def test_data_for_a_panic_only_is_skipped(self):
        self.assertEqual(stray("checks"), {})

    def test_only_pinned_functions_count(self):
        self.assertEqual(stray(), {})


RULES = """flash-first: .text._ZL10shade_leds* .text.lm_fx_update
# --- main.cpp's own frame code, LAST
flash-first: .text._ZL11render_taskPv
"""
LOOP = "_ZL10shade_ledsmbPN12lm_longframe4HoldEm.constprop.0"


class ShadeLoop(unittest.TestCase):
    """frame_path_pinned_test's check that the per-LED loop stays out of main.cpp's frame code."""

    def run_check(self, syms, block, g):
        return gate.shade_loop_pinned(syms, block, g, RULES)

    def test_a_pinned_loop_passes(self):
        syms = {LOOP: (0x100, 80), "_ZL11render_taskPv": (0x9000, 4000)}
        g = {LOOP: {"lm_fx_shade"}, "_ZL11render_taskPv": {LOOP}}
        self.assertEqual(self.run_check(syms, set(syms), g), {})

    def test_an_inlined_loop_fails(self):
        syms = {"_ZL11render_taskPv": (0x9000, 4000)}
        g = {"_ZL11render_taskPv": {"lm_fx_shade"}}
        bad = self.run_check(syms, set(syms), g)
        self.assertIn("_ZL10shade_leds", bad)
        self.assertIn("_ZL11render_taskPv", bad)

    def test_an_unpinned_loop_fails(self):
        syms = {LOOP: (0x40000, 80), "_ZL11render_taskPv": (0x9000, 4000)}
        bad = self.run_check(syms, {"_ZL11render_taskPv"}, {LOOP: {"lm_fx_shade"}})
        self.assertEqual(list(bad), [LOOP])


if __name__ == "__main__":
    unittest.main()
