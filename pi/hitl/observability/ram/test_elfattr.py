"""elfattr: ELF/ar parsing, attribution of a synthetic image to its link inputs."""

import struct
import unittest

import elfattr as e


def make_elf(sections, symbols):
    """A minimal 32-bit LE ELF. sections: [(name, type, flags, addr, size)];
    symbols: [(name, value, size, type, bind, section index (1-based into `sections`))]."""
    shstr = (
        b"\0" + b"".join(s[0].encode() + b"\0" for s in sections) + b".symtab\0.strtab\0.shstrtab\0"
    )
    strtab = b"\0" + b"".join(s[0].encode() + b"\0" for s in symbols)
    symtab = b"\0" * 16
    so = 1
    for name, value, size, typ, bind, shndx in symbols:
        symtab += struct.pack("<IIIBBH", so, value, size, (bind << 4) | typ, 0, shndx)
        so += len(name) + 1
    data_off = 52
    blobs = [symtab, strtab, shstr]
    offs = []
    off = data_off
    for b in blobs:
        offs.append(off)
        off += len(b)
    shoff = off
    names, no = [], 1
    for s in sections:
        names.append(no)
        no += len(s[0]) + 1
    n_sym, n_str, n_shs = no, no + len(".symtab") + 1, no + len(".symtab") + len(".strtab") + 2
    shdrs = [b"\0" * 40]
    for (name, typ, flags, addr, size), nm in zip(sections, names):
        shdrs.append(struct.pack("<10I", nm, typ, flags, addr, 0, size, 0, 0, 4, 0))
    nsec = len(sections)
    shdrs.append(struct.pack("<10I", n_sym, 2, 0, 0, offs[0], len(symtab), nsec + 2, 1, 4, 16))
    shdrs.append(struct.pack("<10I", n_str, 3, 0, 0, offs[1], len(strtab), 0, 0, 1, 0))
    shdrs.append(struct.pack("<10I", n_shs, 3, 0, 0, offs[2], len(shstr), 0, 0, 1, 0))
    hdr = bytearray(52)
    hdr[:6] = b"\x7fELF\x01\x01"
    struct.pack_into("<I", hdr, 0x20, shoff)
    struct.pack_into("<HHH", hdr, 0x2E, 40, len(shdrs), len(shdrs) - 1)
    return bytes(hdr) + b"".join(blobs) + b"".join(shdrs)


def make_ar(members):
    out = b"!<arch>\n"
    longnames = b""
    entries = []
    for name, body in members:
        if len(name) > 15:
            entries.append(("/%d" % len(longnames), body))
            longnames += name.encode() + b"/\n"
        else:
            entries.append((name + "/", body))
    if longnames:
        out += (
            b"//".ljust(16)
            + b" " * 32
            + str(len(longnames)).encode().ljust(10)
            + b"`\n"
            + longnames
        )
        if len(longnames) & 1:
            out += b"\n"
    for name, body in entries:
        out += (
            name.encode().ljust(16) + b" " * 32 + str(len(body)).encode().ljust(10) + b"`\n" + body
        )
        if len(body) & 1:
            out += b"\n"
    return out


ALLOC, WRITE, EXEC = 0x2, 0x1, 0x4
OBJ, FUNC, LOCAL, GLOBAL = 1, 2, 0, 1
RUST = "_ZN20ledmapper_player_ffi8FX_ARENA17h0123456789abcdefE"


class ElfAttrTest(unittest.TestCase):
    def image(self):
        sections = [
            (".iram0.text", 1, ALLOC | EXEC, 0x40800000, 0x100),
            (".dram0.data", 1, ALLOC | WRITE, 0x40810000, 0x40),
            (".dram0.bss", 8, ALLOC | WRITE, 0x40810040, 0x2000),
            (".rtc_noinit", 8, ALLOC | WRITE, 0x50000000, 0x10),
            (".flash.text", 1, ALLOC | EXEC, 0x42000000, 0x1000),
            (".flash.rodata", 1, ALLOC, 0x42800000, 0x800),
            # NOBITS in the flash map (the rodata window's MMU reservation): no image bytes.
            (".flash_rodata_dummy", 8, ALLOC | WRITE, 0x42000000, 0x8000),
        ]
        symbols = [
            ("isr_fn", 0x40800000, 0x80, FUNC, GLOBAL, 1),
            ("g_table", 0x40810000, 0x20, OBJ, GLOBAL, 2),
            ("_ZL4g_tx", 0x40810040, 0x800, OBJ, LOCAL, 3),
            (RUST, 0x40810840, 0x1000, OBJ, GLOBAL, 3),
            ("s_retain", 0x50000000, 0x10, OBJ, LOCAL, 4),
            ("flash_fn", 0x42000000, 0x400, FUNC, GLOBAL, 5),
            ("alias_of_flash_fn", 0x42000000, 0x400, FUNC, GLOBAL, 5),
            ("_heap_start", 0x40812040, 0, 0, GLOBAL, 0xFFF1),
        ]
        return make_elf(sections, symbols)

    def index(self):
        main_o = make_elf(
            [(".bss.g_tx", 8, ALLOC | WRITE, 0, 0x800), (".text", 1, ALLOC | EXEC, 0, 0x80)],
            [("_ZL4g_tx", 0, 0x800, OBJ, LOCAL, 1), ("isr_fn", 0, 0x80, FUNC, GLOBAL, 2)],
        )
        sdk_o = make_elf(
            [(".data", 1, ALLOC | WRITE, 0, 0x20)], [("g_table", 0, 0x20, OBJ, GLOBAL, 1)]
        )
        rust_o = make_elf(
            [(".bss", 8, ALLOC | WRITE, 0, 0x1000)], [(RUST, 0, 0x1000, OBJ, GLOBAL, 1)]
        )
        idx = e.LinkIndex()
        idx.add_path(
            "bazel-out/k8-opt/bin/firmware/player_app/libplayer_app_netstack.a",
            make_ar([("main.o", main_o)]),
        )
        idx.add_path(
            "external/x/sdk/esp32c6/lib/libpp.a", make_ar([("a_rather_long_member_name.o", sdk_o)])
        )
        idx.add_path(
            "bazel-out/k8-opt/bin/firmware/player_app/libledmapper_player_ffi.a",
            make_ar([("ledmapper_player_ffi.ledmapper_player_ffi.abc-cgu.00.rcgu.o", rust_o)]),
        )
        return idx

    def test_regions_and_totals(self):
        a = e.attribute(self.image(), "esp32c6", self.index())
        self.assertEqual(a["regions"]["iram"], 0x100)
        self.assertEqual(a["regions"]["dram_data"], 0x40)
        self.assertEqual(a["regions"]["dram_bss"], 0x2000)
        self.assertEqual(a["regions"]["rtc"], 0x10)
        self.assertEqual(a["regions"]["flash_text"], 0x1000)
        self.assertEqual(a["regions"]["flash_rodata"], 0x800)
        self.assertEqual(a["static_ram"], 0x100 + 0x40 + 0x2000 + 0x10)
        self.assertEqual(a["abs"]["_heap_start"], 0x40812040)
        # Objects add up to the sections (gaps go to <no symbol>).
        for region in e.REGIONS:
            got = sum(o["bytes"] for o in a["objects"] if o["region"] == region)
            self.assertEqual(got, a["regions"][region], region)

    def test_attribution(self):
        a = e.attribute(self.image(), "esp32c6", self.index())
        by = {(s["symbol"]): s for s in a["symbols"]}
        self.assertEqual(by["g_tx"]["component"], "//firmware/player_app:player_app_netstack")
        self.assertEqual(by["g_tx"]["object"], "main.o")
        self.assertEqual(by["g_table"]["component"], "sdk:libpp.a")
        self.assertEqual(by["g_table"]["object"], "a_rather_long_member_name.o")
        self.assertEqual(
            by["ledmapper_player_ffi::FX_ARENA"]["component"], "rust:ledmapper_player_ffi"
        )
        self.assertEqual(by["ledmapper_player_ffi::FX_ARENA"]["object"], "ledmapper_player_ffi")
        # The alias is counted once.
        flash = [s for s in a["symbols"] if s["region"] == "flash_text"]
        self.assertEqual(sum(s["bytes"] for s in flash), 0x400)
        self.assertEqual(a["coverage"]["guessed_bytes"], 0x10 + 0x400)  # s_retain, flash_fn

    def test_shared_local_names(self):
        """A local name two inputs define is "<shared>" unless its size picks one input."""

        def obj(size):
            return make_elf(
                [(".rodata", 1, ALLOC, 0, 0x40)], [("__func__.3", 0, size, OBJ, LOCAL, 1)]
            )

        idx = e.LinkIndex()
        idx.add_path("external/x/sdk/esp32p4/lib/libbt.a", make_ar([("a.o", obj(0x10))]))
        idx.add_path("external/x/sdk/esp32p4/lib/libmain.a", make_ar([("b.o", obj(0x10))]))
        idx.add_path("external/x/sdk/esp32p4/lib/libspi.a", make_ar([("c.o", obj(0x18))]))
        self.assertEqual(idx.lookup("__func__.3", 0x10, True), e.SHARED)
        self.assertEqual(idx.lookup("__func__.3", 0x18, True), ("sdk:libspi.a", "c.o"))
        # Same name, same size, one input (two members of one library): still that library.
        one = e.LinkIndex()
        one.add_path(
            "external/x/sdk/esp32p4/lib/libbt.a", make_ar([("a.o", obj(0x10)), ("b.o", obj(0x10))])
        )
        self.assertEqual(one.lookup("__func__.3", 0x10, True)[0], "sdk:libbt.a")

    def test_component_names(self):
        self.assertEqual(
            e.component_of("bazel-out/k8-opt-ST-1/bin/firmware/netstack/libwifi_sta_ffi.a"),
            "//firmware/netstack:wifi_sta_ffi",
        )
        self.assertEqual(
            e.component_of(
                "external/rules_nixpkgs_core~~_nix_pkg~firmware~~nix_pkg~arduino_esp32/"
                "sdk/esp32c6/lib/libnet80211.a"
            ),
            "sdk:libnet80211.a",
        )
        self.assertEqual(
            e.component_of(
                "external/x~~nix_pkg~riscv_gcc/riscv32-esp-elf/lib/rv32imac/ilp32/libc_nano.a"
            ),
            "toolchain:libc_nano",
        )
        self.assertEqual(
            e.component_of("bazel-out/k8-opt/bin/external/firmware+/libs/foo/_objs/bar/x.pic.o"),
            "@firmware//libs/foo:bar",
        )

    def test_demangle_lite(self):
        self.assertEqual(e.demangle_lite("_ZN12_GLOBAL__N_110g_slot_memE"), "(anon)::g_slot_mem")
        self.assertEqual(e.demangle_lite("_ZZ5setupvE12render_stack"), "setup()::render_stack")
        self.assertEqual(
            e.demangle_lite("_ZZN12_GLOBAL__N_1L6tx_l2_EPKhS1_iPKcE3enc"), "(anon)::tx_l2_()::enc"
        )
        self.assertEqual(e.demangle_lite(RUST), "ledmapper_player_ffi::FX_ARENA")
        self.assertEqual(
            e.rust_module("_ZN20ledmapper_player_ffi10sensor_ffi3HUB17h0123456789abcdefE"),
            "ledmapper_player_ffi::sensor_ffi",
        )
        self.assertEqual(e.stable_name("foo.llvm.123"), "foo")


if __name__ == "__main__":
    unittest.main()
