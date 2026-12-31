"""Gate: what the app keeps in RTC no-init RAM survives an OTA-loader stay.

The OTA loader puts LP RAM into its heap, all but `g_rtc` (firmware/loader/start_guard.cpp):
the app's block first, at least boot_mark.h kKeepBytes of `.rtc_noinit`, then the loader's own
start count. What of the app's lies past kKeepBytes isn't promised to survive a loader boot (an
update, a crash-loop recovery, a rollback), and its magic + crc then reject it without a
word: the incident ring at offset 3336 lost every record across a rollback this way.

So every `.rtc_noinit` object of the app must end inside the kept prefix, except the
retained device log (`g_keep_store`, 3 KB, which can't fit and is placed last on purpose:
ld/esp32c6_iram_to_flash.txt `rtc-first:`). The boot mark stays at offset 0.

Reads the ELFs directly (no tools), as test_data_bss.py."""

import os
import re
import struct
import unittest

# Objects allowed past the kept prefix (mangled-name substrings): the retained device log
# (too big; its crc rejects it after a loader stay), and netstack_transport.cpp's join
# records, which the loader links too: pinned into the app's prefix they open the LOADER's
# .rtc_noinit (no rtc-first rule there) and push its g_rtc off the app's base.
# Lost across a loader stay they read invalid: the radio's sequence carry falls back to a
# random start (lm_join::carry_unpack), WIFI DEAF (a bench fault injection) is not armed.
# The heap-failure records (main.cpp g_heap_fail_slots, heap_fail_log.h Slots) are cleared at
# every boot and need not survive anything: they go past everything else.
ALLOW_PAST = ("g_keep_store", "s_seq_carryE", "s_deaf_next_bootE", "g_heap_fail_slots")
# Where the kept records and the retained device log sit (offset, size into .rtc_noinit) in
# 1.20.0. Safe start's g_kept (#1880) took the place of 1.19.5's OTA crash counter at +0x3E8,
# and grew to 16 B with #2456, which moved the clock carry and the device log after it (each
# has a magic and a check: across that update they read empty, never wrong). A device that
# updates reads what the old version left at these offsets, so nothing may move them without
# a reviewed edit here.
PINNED = {
    "_ZL11g_boot_mark": (0x000, 0x18),
    "_ZN12_GLOBAL__N_17g_storeE": (0x018, 0x3D0),
    "_ZN12_GLOBAL__N_16g_keptE": (0x3E8, 0x10),
    "_ZL13g_clock_carry": (0x3F8, 0x1C),
    "_ZN9lm_devlogL13g_close_storeE": (0x414, 0xB0),
    "_ZN9lm_devlogL12g_keep_storeE": (0x4D8, 0xC18),
}
# Objects the C6 player must keep (mangled-name substrings).
MUST_KEEP = ("g_boot_mark", "N12_GLOBAL__N_17g_storeE", "N12_GLOBAL__N_16g_keptE")


def runfile(rel):
    from python.runfiles import runfiles

    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    return p


def rtc_noinit_objects(path):
    """(section address, [(name, addr, size)]) of the STT_OBJECT symbols in .rtc_noinit."""
    with open(path, "rb") as fh:
        f = fh.read()
    assert f[:4] == b"\x7fELF" and f[4] == 1 and f[5] == 1, "not a 32-bit LE ELF"
    shoff = struct.unpack_from("<I", f, 0x20)[0]
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", f, 0x2E)
    secs = [struct.unpack_from("<10I", f, shoff + i * shentsize) for i in range(shnum)]
    strtab = secs[shstrndx][4]

    def sname(off):
        return f[strtab + off : f.index(b"\0", strtab + off)].decode()

    names = [sname(s[0]) for s in secs]
    rtc_i = names.index(".rtc_noinit")
    rtc_addr = secs[rtc_i][3]
    symtab = secs[names.index(".symtab")]
    sym_off, sym_size, sym_link = symtab[4], symtab[5], symtab[6]
    str_off = secs[sym_link][4]
    out = []
    for o in range(sym_off, sym_off + sym_size, 16):
        st_name, value, size, info, _other, shndx = struct.unpack_from("<IIIBBH", f, o)
        if shndx != rtc_i or (info & 0xF) != 1 or size == 0:  # STT_OBJECT
            continue
        out.append((f[str_off + st_name : f.index(b"\0", str_off + st_name)].decode(), value, size))
    return rtc_addr, out


def keep_bytes():
    with open(runfile(os.environ["BOOT_MARK_H"])) as fh:
        src = fh.read()
    return int(re.search(r"constexpr size_t kKeepBytes = (\d+);", src).group(1))


class RtcKeepTest(unittest.TestCase):
    def setUp(self):
        self.keep = keep_bytes()
        self.base, self.objs = rtc_noinit_objects(runfile(os.environ["ELF"]))
        self.assertTrue(self.objs, "no .rtc_noinit objects: wrong ELF?")

    def test_loader_keeps_the_prefix(self):
        # One object of the loader starts where the app's block does and covers all of the kept
        # bytes; its own count lies behind them (start_guard.cpp static_assert). Nothing else of
        # the loader's may reach into them.
        lbase, lobjs = rtc_noinit_objects(runfile(os.environ["LOADER_ELF"]))
        end = self.base + self.keep
        inside = [(n, a, s) for n, a, s in lobjs if a < end and a + s > self.base]
        self.assertEqual(len(inside), 1, "only the loader's g_rtc: %s" % inside)
        name, addr, size = inside[0]
        self.assertIn("g_rtc", name)
        self.assertEqual(addr, self.base)
        self.assertGreater(size, self.keep, "the loader must keep the app's first kKeepBytes")
        self.assertEqual(lbase, self.base)

    def test_kept_objects_lie_inside_the_prefix(self):
        end = self.base + self.keep
        past = [
            "%s at +%d..+%d" % (n, a - self.base, a + s - self.base)
            for n, a, s in self.objs
            if a + s > end and not any(x in n for x in ALLOW_PAST)
        ]
        self.assertEqual(
            past,
            [],
            "past the loader-kept %d B of .rtc_noinit (lost on every loader stay): "
            "give them an `.rtc_noinit.lm_kept.N` section (ld/esp32c6_iram_to_flash.txt)"
            % self.keep,
        )

    def test_player_records_are_kept(self):
        names = [n for n, _, _ in self.objs]
        for want in MUST_KEEP:
            self.assertTrue(any(want in n for n in names), "%s not in .rtc_noinit" % want)

    def test_kept_records_do_not_move(self):
        at = {n: (a - self.base, s) for n, a, s in self.objs}
        moved = {
            n: "at +0x%x size 0x%x, was +0x%x size 0x%x" % (at[n] + want) if n in at else "missing"
            for n, want in PINNED.items()
            if at.get(n) != want
        }
        self.assertEqual(moved, {}, "a kept RTC record moved: an update would misread it")

    def test_heap_fail_records_go_last(self):
        # rtc-last: (ld/esp32c6_iram_to_flash.txt): after everything an older version left.
        slots = [(a, s) for n, a, s in self.objs if "g_heap_fail_slots" in n]
        self.assertEqual(len(slots), 1, "g_heap_fail_slots not in .rtc_noinit")
        others = [a + s for n, a, s in self.objs if "g_heap_fail_slots" not in n]
        self.assertGreaterEqual(slots[0][0], max(others))

    def test_boot_mark_at_offset_0(self):
        mark = [a for n, a, _ in self.objs if "g_boot_mark" in n]
        self.assertEqual(mark, [self.base])


if __name__ == "__main__":
    unittest.main()
