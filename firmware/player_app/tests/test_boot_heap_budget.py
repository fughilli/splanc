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
    """The mesh still starts at 580+580 LEDs (manifest `mesh_580`).

    At 580+580 the mesh asks for one block of 55,284 B at its start, and the C6's main heap
    is at a size-class edge there: 208 B more .bss (1.19.6 v7, the heap-failure records) and
    the largest free block fell to 54,260 in 3 of 11 boots, mesh off. The block comes out of
    HP SRAM, so HP static RAM (_heap_start) may not pass the image last measured to start
    the mesh in every boot. LP statics don't count here (a separate heap region).
    """

    def test_hp_statics_at_most_the_measured_image(self):
        manifest = json.load(open(runfile(os.environ["MANIFEST"])))
        heap_start, _rtc_end, sections, syms = layout(runfile(os.environ["ELF"]))
        cal = manifest["mesh_580"]
        limit = int(cal["heap_start"], 16)
        print(
            "_heap_start 0x%08x; mesh at 580+580 measured up to 0x%08x (%+d B)"
            % (heap_start, limit, heap_start - limit)
        )
        if heap_start > limit:
            self.fail(
                "HP static RAM %d B past the last image that started the mesh at 580+580 in "
                "every boot (%s)\n%s\nGive the bytes back, or run 580+580 on the board "
                "(20 restarts, mesh on in all) and move mesh_580 with its result."
                % (heap_start - limit, cal["source"], growth_report(manifest, sections, syms))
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
