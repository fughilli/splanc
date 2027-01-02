"""Gate: the C6 player image leaves enough boot heap for 1024+1024 LEDs.

`led_store_begin` (main.cpp) sizes the LED buffers from the heap free at boot. A
1024+1024 lamp needs, before those buffers:

    led_buffers(2048) + kRuntimeHeapReserve + kHeapFloor

and otherwise board.max_leds falls under 2048 and the lamp refuses its own config. On
the C6, every byte of static RAM (IRAM code, .data, .bss, RTC statics) comes straight
out of that boot heap. The margin is small, so a PR that adds a few hundred bytes of
statics used to show up only as a HITL loaded_tls failure (set_led_count refused)
once it was merged together with others.

This test predicts the boot heap from the ELF alone:

    predicted = calibration.boot_heap
                - (_heap_start - calibration.heap_start)        # HP SRAM statics
                - (rtc_static_end - calibration.rtc_static_end)  # LP SRAM statics
                                                                 # (LP RAM is heap too)

`calibration` is one image whose "[led] capacity ... heap N before" line was read on a
real DUT (same value on every C6 DUT: train 1220-119 booted 151,848 B on three).
Heap the firmware allocates before led_store_begin is not in the ELF; if that grows,
HITL drifts from this prediction, so re-calibrate after any change to early boot.

kRuntimeHeapReserve and kHeapFloor are read from main.cpp. On failure it prints how much
the budget is exceeded by and which sections and symbols grew versus `reference`
(boot_heap_budget.json), so the PR can see what to shrink.

Re-calibrate (after a measured HITL boot of the image you built; rewrites calibration
and reference from that ELF):

    python3 firmware/player_app/tests/test_boot_heap_budget.py --update \
        bazel-bin/firmware/player_app/esp32c6_netstack.elf \
        firmware/player_app/boot_heap_budget.json <boot heap from the DUT log>
"""

import json
import os
import re
import struct
import sys
import unittest

SRAM = (0x40800000, 0x40880000)  # HP SRAM (IRAM + DRAM share it on the C6)
LP_SRAM = (0x50000000, 0x50004000)
MIN_SYM = 64  # reference symbols kept in the manifest


def runfile(rel):
    from python.runfiles import runfiles

    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    return p


def read_elf(path, hp=SRAM, lp=LP_SRAM):
    f = open(path, "rb").read()
    assert f[:4] == b"\x7fELF" and f[4] == 1 and f[5] == 1, "not a 32-bit LE ELF"
    shoff = struct.unpack_from("<I", f, 0x20)[0]
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", f, 0x2E)
    secs = [struct.unpack_from("<10I", f, shoff + i * shentsize) for i in range(shnum)]
    shstr = secs[shstrndx][4]

    def cstr(off):
        return f[off : f.index(b"\0", off)].decode(errors="replace")

    named = [(cstr(shstr + s[0]),) + s for s in secs]
    # name, sh_name, type, flags, addr, offset, size, link, info, align, entsize
    sections = {}
    for s in named:
        name, flags, addr, size = s[0], s[3], s[4], s[6]
        if flags & 0x2 and size and (hp[0] <= addr < hp[1] or lp[0] <= addr < lp[1]):
            sections[name] = size
    symtab = next(s for s in named if s[2] == 2)  # SHT_SYMTAB
    strtab = named[symtab[7]]
    syms, abs_syms = {}, {}
    for o in range(symtab[5], symtab[5] + symtab[6], 16):
        st_name, value, size, info, _other, shndx = struct.unpack_from("<IIIBBH", f, o)
        name = cstr(strtab[5] + st_name)
        if not name:
            continue
        if shndx == 0xFFF1 or (info & 0xF) == 0:  # SHN_ABS or NOTYPE: linker symbols
            abs_syms[name] = value
        if (info & 0xF) in (1, 2) and size and (hp[0] <= value < hp[1] or lp[0] <= value < lp[1]):
            syms[name] = syms.get(name, 0) + size
    return sections, syms, abs_syms


# ns_mesh_size()'s constant, read as mesh_block_budget_test reads it (the firmware link's
# section GC drops NS_MESH_SIZE_BYTES itself).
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


def elf_function(elf, name):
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


def class_ceil(n):
    """The heap (ESP-IDF TLSF) size class a request of n heap bytes searches from
    (mesh_block_class.h: 32 classes per power of two above 128 B)."""
    if n < 128:
        return n
    step = 1 << (n.bit_length() - 1 - 5)
    return (n + step - 1) & ~(step - 1)


def mesh_block_heap(ns_mesh_size, tick_stack=14 * 1024, lock=96, overhead=12):
    """MESH ON's whole allocation in heap bytes (mesh_glue.h alloc_len, sized to a class
    start, plus heap poisoning's 12): the block a largest_free_block must reach."""
    block_len = (ns_mesh_size + 15) & ~15
    return class_ceil(block_len + tick_stack + lock + overhead)


def stable_name(name):
    # Rust's `.llvm.<hash>` / `h<hash>E` suffixes and anon.<hash> change every build.
    name = re.sub(r"\.llvm\.\d+$", "", name)
    name = re.sub(r"17h[0-9a-f]{16}E$", "", name)
    return name


def layout(path, hp=SRAM, lp=LP_SRAM):
    sections, syms, abs_syms = read_elf(path, hp, lp)
    heap_start = abs_syms["_heap_start"]
    rtc_end = max(
        v
        for k, v in abs_syms.items()
        if k.startswith("_rtc_") and k.endswith("_end") and lp[0] <= v < lp[1]
    )
    merged = {}
    for k, v in syms.items():
        if k.startswith("anon."):
            k = "anon.*"
        k = stable_name(k)
        merged[k] = merged.get(k, 0) + v
    return heap_start, rtc_end, sections, merged


def main_cpp_const(src, name):
    m = re.search(r"static const uint32_t %s = ([0-9 *]+);" % name, src)
    assert m, "%s not found in main.cpp" % name
    return eval(m.group(1), {"__builtins__": {}})  # "62 * 1024"


def budget(elf, manifest, main_cpp):
    heap_start, rtc_end, sections, syms = layout(elf)
    cal = manifest["calibration"]
    predicted = (
        cal["boot_heap"]
        - (heap_start - int(cal["heap_start"], 16))
        - (rtc_end - int(cal["rtc_static_end"], 16))
    )
    reserve = main_cpp_const(main_cpp, "kRuntimeHeapReserve")
    floor = main_cpp_const(main_cpp, "kHeapFloor")
    need = manifest["led_buffers_bytes"] + reserve + floor
    return predicted, need, reserve, floor, sections, syms


def growth_report(manifest, sections, syms, top=25):
    ref = manifest["reference"]
    lines = ["RAM sections vs reference (%s):" % ref["source"]]
    for name in sorted(set(sections) | set(ref["sections"])):
        a, b = ref["sections"].get(name, 0), sections.get(name, 0)
        if a != b:
            lines.append("  %-28s %8d -> %8d  (%+d B)" % (name, a, b, b - a))
    deltas = []
    for name in set(syms) | set(ref["symbols"]):
        a, b = ref["symbols"].get(name, 0), syms.get(name, 0)
        if b >= MIN_SYM or a:
            if a != b:
                deltas.append((b - a, name, a, b))
    deltas.sort(reverse=True)
    lines.append("largest symbol growth (>= %d B, vs reference):" % MIN_SYM)
    for d, name, a, b in deltas[:top]:
        if d <= 0:
            break
        lines.append("  %+6d B  %s (%d -> %d)" % (d, name[:100], a, b))
    return "\n".join(lines)


class BootHeapBudgetTest(unittest.TestCase):
    def test_1024_per_channel_fits(self):
        manifest = json.load(open(runfile(os.environ["MANIFEST"])))
        main_cpp = open(runfile(os.environ["MAIN_CPP"])).read()
        predicted, need, reserve, floor, sections, syms = budget(
            runfile(os.environ["ELF"]), manifest, main_cpp
        )
        margin = manifest["min_headroom"]
        headroom = predicted - need
        summary = (
            "predicted boot heap %d B; 1024+1024 needs %d B (LED buffers %d + "
            "kRuntimeHeapReserve %d + kHeapFloor %d) + min_headroom %d: headroom %+d B"
            % (predicted, need, manifest["led_buffers_bytes"], reserve, floor, margin, headroom)
        )
        print(summary)
        print(growth_report(manifest, sections, syms))
        if headroom < margin:
            self.fail(
                "boot-heap budget exceeded by %d B: %s\n%s\n"
                "Every byte of static RAM (IRAM, .data, .bss, RTC) comes out of the boot heap "
                "that sizes the LED buffers. Shrink the growth above, or reclaim elsewhere "
                "(docs/design/ram-budget.md)."
                % (margin - headroom, summary, growth_report(manifest, sections, syms))
            )


class MeshAt580Test(unittest.TestCase):
    """MESH ON's block fits at 580+580 LEDs, with a margin (coordinator 2026-12-27).

    The 1024+1024 budget above never looked at the mesh: main went from 1.19.6's zero
    margin to failing MESH ON at 580+580 on a C6 (largest block 53,236 B, the block 54,272
    heap bytes) while that test stayed green, because ~2 KB of new statics still left the
    1024+1024 headroom. This predicts, from the ELF, the largest block before MESH ON and the
    heap left after it on the calibration board (`mesh_580` in boot_heap_budget.json: one
    measured HITL boot at 580+580 with the mesh on), and requires:

    - the largest block at least `block_margin` (1 KB) above MESH ON's block (reported
      largest blocks are class starts - 12; the block is a class start), and
    - the free heap after MESH ON no lower than `min_after_on` (1.19.6's measured
      after_on free on the same board).

    Static RAM moves both one for one (it comes out of the region the block is cut from); a
    bigger mesh moves the block a whole heap class at a time. Heap drawn before MESH ON is
    not in the ELF: re-calibrate after a change to what boots before it.
    """

    def test_mesh_on_fits_at_580_per_channel(self):
        manifest = json.load(open(runfile(os.environ["MANIFEST"])))
        cal = manifest["mesh_580"]
        elf = runfile(os.environ["ELF"])
        heap_start, rtc_end, _, _ = layout(elf)
        # Boot heap moves with static RAM (HP and LP) against the calibration image.
        delta = -(heap_start - int(cal["heap_start"], 16)) - (
            rtc_end - int(cal["rtc_static_end"], 16)
        )
        block = mesh_block_heap(
            returned_constant(elf_function(open(elf, "rb").read(), "ns_mesh_size"))
        )
        largest = cal["before_on_largest"] + 12 + delta  # heap bytes of the largest block
        after = cal["after_on_free"] + delta - (block - cal["block_heap"])
        summary = (
            "580+580 on %s: MESH ON's block %d heap bytes; predicted largest block before it "
            "%d (+%d B over the block, %d needed); free after it %d (%d needed)"
            % (
                cal["board"],
                block,
                largest,
                largest - block,
                cal["block_margin"],
                after,
                cal["min_after_on"],
            )
        )
        print(summary)
        if largest - block < cal["block_margin"] or after < cal["min_after_on"]:
            self.fail(
                "MESH ON at 580+580 no longer fits with its margin: %s\n"
                "Static RAM comes out of the region MESH ON's block is cut from; state a lamp "
                "needs only with a feature on belongs on the heap while it is (ram.rs, "
                "mesh_heap.rs HeapBox), and the Mesh struct under its heap class "
                "(mesh_ffi.rs BLOCK_MAX ledger)." % summary
            )


class RuntimeReserveTest(unittest.TestCase):
    """kRuntimeHeapReserve tracks the measured worst-state draw (ram-refactor.md C2).

    `runtime_draw` in the manifest is the heap the running board takes after its boot-time
    LED buffers in the heaviest state measured on HITL (boot heap - LED buffers - min free;
    by-design borrows that the floor covers, like #1108's big-record loans, excluded). The
    reserve may not fall below it plus `margin`, so a PR that adds runtime draw must
    re-measure. It may not sit a whole KB above that either, so a cut that lowers the draw
    hands its bytes to the LED buffers instead of leaving them in a stale reserve.
    """

    def test_reserve_tracks_measured_draw(self):
        manifest = json.load(open(runfile(os.environ["MANIFEST"])))
        main_cpp = open(runfile(os.environ["MAIN_CPP"])).read()
        reserve = main_cpp_const(main_cpp, "kRuntimeHeapReserve")
        draw = manifest["runtime_draw"]
        low = draw["bytes"] + draw["margin"]
        print(
            "kRuntimeHeapReserve %d B; measured worst draw %d B (%s) + margin %d = %d"
            % (reserve, draw["bytes"], draw["state"], draw["margin"], low)
        )
        self.assertGreaterEqual(
            reserve,
            low,
            "kRuntimeHeapReserve is below the measured worst-state draw + margin: the LED "
            "buffers would be sized into heap the running board needs",
        )
        self.assertLess(
            reserve - low,
            1024,
            "kRuntimeHeapReserve is a whole KB above the measured draw + margin: lower it "
            "(the bytes belong to the LED buffers), or record the heavier state measured",
        )


class LpDriverFitTest(unittest.TestCase):
    """The driver's VM, task stack and TCB still fit in low-power RAM (#2225).

    On the C6 a driver takes low-power RAM first (sensor_bus.cpp drv_alloc: its VM and
    program; drv_task_lp: its task's stack and TCB), which neither Wi-Fi nor Bluetooth can
    use. What doesn't fit goes to the main heap: a task that lost its TCB to 196 B of new RTC
    statics took 3,676 B of the DMA-capable heap instead (#1973's first version). The
    boot-heap budget above can't see that: it counts low-power RAM as heap like the rest.

    Predicted from the ELF against one measured boot (`lp_driver` in boot_heap_budget.json):
    the low-power heap free at boot moves one for one with the RTC statics' end, and the
    need moves with kDrvTaskStack (sensor_bus.cpp). A bigger driver VM (driver_ffi.rs
    Driver) or TCB is not in the ELF: re-measure after changing either.
    """

    def test_driver_fits_in_low_power_ram(self):
        cal = json.load(open(runfile(os.environ["MANIFEST"])))["lp_driver"]
        _, rtc_end, _, _ = layout(runfile(os.environ["ELF"]))
        m = re.search(r"kDrvTaskStack = (\d+);", open(runfile(os.environ["SENSOR_BUS_CPP"])).read())
        self.assertTrue(m, "kDrvTaskStack not found in sensor_bus.cpp")
        free = cal["lp_free"] - (rtc_end - int(cal["rtc_static_end"], 16))
        need = cal["need"] + int(m.group(1)) - cal["drv_task_stack"]
        summary = (
            "low-power RAM at boot: predicted %d B free (RTC statics end at 0x%08x); the driver's "
            "VM, program, task stack and TCB need %d B: %+d B" % (free, rtc_end, need, free - need)
        )
        print(summary)
        if free < need:
            self.fail(
                "the driver no longer fits in low-power RAM by %d B: %s\n"
                "What doesn't fit goes to the main heap the Wi-Fi and the BLE controller draw on "
                "(#2225). Put state that needn't survive a restart in .bss, not RTC no-init."
                % (need - free, summary)
            )


def update(elf, manifest_path, boot_heap):
    heap_start, rtc_end, sections, syms = layout(elf)
    m = json.load(open(manifest_path))
    source = "%s, %d B before the LED buffers on HITL" % (os.path.basename(elf), boot_heap)
    m["calibration"] = {
        "heap_start": "0x%08x" % heap_start,
        "rtc_static_end": "0x%08x" % rtc_end,
        "boot_heap": boot_heap,
        "source": source,
    }
    m["reference"] = {
        "source": "calibration image",
        "sections": dict(sorted(sections.items())),
        "symbols": dict(sorted((k, v) for k, v in syms.items() if v >= MIN_SYM)),
    }
    with open(manifest_path, "w") as fh:
        json.dump(m, fh, indent=1)
        fh.write("\n")


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--update":
    # --update <elf> <manifest> <boot heap measured on HITL>
    update(sys.argv[2], sys.argv[3], int(sys.argv[4]))
elif __name__ == "__main__":
    unittest.main()
