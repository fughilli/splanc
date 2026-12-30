"""Static memory attribution of a firmware ELF, down to objects and symbols.

Pure stdlib: reads the linked ELF and the archives/objects that went into the link
(listed by `bazel aquery`, see snapshot.py) and attributes every allocated byte:

  region     iram / dram_data / dram_bss / rtc / psram (RAM) or flash_text / flash_rodata
  component  where the code came from: a Bazel target (//firmware/player_app:player_app),
             a Rust crate (rust:ledmapper_player_ffi), a vendor SDK archive
             (sdk:libnet80211.a) or the toolchain (toolchain:libc)
  object     the archive member (.o, i.e. a source file) or, for Rust, the crate
  symbol     the ELF symbol, demangled

The image is built without DWARF and without a link map, so attribution goes by symbol:
every defined symbol of every link input is indexed by name (and size, for local
symbols whose names repeat across files); each sized symbol of the final ELF is matched
against that index. Bytes no symbol covers (alignment, linker-placed tables, stacks the
linker script reserves) stay in their section as "<unattributed>".
"""

from __future__ import annotations

import re
import shutil
import struct
import subprocess
from collections import defaultdict

# Address ranges per chip (from the ESP-IDF memory maps). `ram` is the internal SRAM
# the heap is carved from: every static byte there is a byte the boot heap doesn't get.
CHIPS = {
    "esp32c6": {
        "ram": [(0x40800000, 0x40880000)],  # HP SRAM 512 KB (IRAM + DRAM, one bus)
        "rtc": [(0x50000000, 0x50004000)],  # LP SRAM 16 KB (heap too on the player)
        "psram": [],
        "sram_bytes": 512 * 1024,
    },
    "esp32c3": {
        "ram": [(0x3FC80000, 0x3FCE0000), (0x4037C000, 0x403E0000)],  # DRAM / IRAM views
        "rtc": [(0x50000000, 0x50002000)],
        "psram": [],
        "sram_bytes": 400 * 1024,
    },
    "esp32p4": {
        "ram": [(0x4FF00000, 0x4FFC0000), (0x30100000, 0x30102000)],  # L2MEM 768 KB + TCM 8 KB
        "rtc": [(0x50108000, 0x50110000)],  # LP SRAM 32 KB
        "psram": [(0x48000000, 0x4C000000)],
        "sram_bytes": 768 * 1024,
    },
}

RAM_REGIONS = ("iram", "dram_data", "dram_bss", "rtc")
REGIONS = RAM_REGIONS + ("psram", "flash_text", "flash_rodata")

SHF_WRITE, SHF_ALLOC, SHF_EXECINSTR = 0x1, 0x2, 0x4
SHT_NOBITS, SHT_SYMTAB = 8, 2
STT_OBJECT, STT_FUNC = 1, 2
STB_LOCAL = 0


def _in(ranges, addr):
    return any(lo <= addr < hi for lo, hi in ranges)


# ---------------------------------------------------------------------------- ELF


class Elf:
    """A 32-bit little-endian ELF (the RISC-V ESP32 images and their objects)."""

    def __init__(self, data: bytes):
        if data[:4] != b"\x7fELF" or data[4] != 1 or data[5] != 1:
            raise ValueError("not a 32-bit little-endian ELF")
        self.data = data
        shoff = struct.unpack_from("<I", data, 0x20)[0]
        shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x2E)
        raw = [struct.unpack_from("<10I", data, shoff + i * shentsize) for i in range(shnum)]
        strtab_off = raw[shstrndx][4] if shnum else 0
        # name, type, flags, addr, offset, size, link, info, align, entsize
        self.sections = [(self._cstr(strtab_off + s[0]),) + s[1:] for s in raw]

    def _cstr(self, off):
        end = self.data.index(b"\0", off)
        return self.data[off:end].decode("utf-8", errors="replace")

    def symbols(self):
        """(name, value, size, type, bind, shndx) of every named symbol."""
        for sec in self.sections:
            if sec[1] != SHT_SYMTAB:
                continue
            strtab = self.sections[sec[6]]
            stroff = strtab[4]
            for o in range(sec[4], sec[4] + sec[5], 16):
                st_name, value, size, info, _other, shndx = struct.unpack_from(
                    "<IIIBBH", self.data, o
                )
                if not st_name:
                    continue
                yield self._cstr(stroff + st_name), value, size, info & 0xF, info >> 4, shndx


# ------------------------------------------------------------------- ar archives


def ar_members(data: bytes):
    """(member name, bytes) of a System V / GNU ar archive (.a, .rlib)."""
    if not data.startswith(b"!<arch>\n"):
        raise ValueError("not an ar archive")
    off, longnames = 8, b""
    while off + 60 <= len(data):
        hdr = data[off : off + 60]
        name = hdr[:16].decode("utf-8", errors="replace").rstrip()
        size = int(hdr[48:58].decode().strip() or 0)
        body = data[off + 60 : off + 60 + size]
        off += 60 + size + (size & 1)
        if name in ("/", "/SYM64/", "__.SYMDEF", "__.SYMDEF SORTED"):
            continue
        if name == "//":
            longnames = body
            continue
        if name.startswith("/") and name[1:].isdigit():
            start = int(name[1:])
            end = longnames.index(b"\n", start)
            name = longnames[start:end].decode("utf-8", errors="replace")
        elif name.startswith("#1/"):  # BSD long name: stored at the start of the body
            n = int(name[3:])
            name, body = body[:n].rstrip(b"\0").decode(), body[n:]
        yield name.rstrip("/"), body


# ------------------------------------------------------------- naming / grouping

_RUST_HASH = re.compile(r"17h[0-9a-f]{16}E$")


def stable_name(name: str) -> str:
    """Drop the per-build hashes (`.llvm.<n>`, Rust `h<hash>`) so names compare across commits."""
    name = re.sub(r"\.llvm\.\d+$", "", name)
    return _RUST_HASH.sub("E", name)


def _demangle_nested(s, i):
    """Parse <len><id>... up to 'E' (Itanium nested-name / Rust legacy); returns (parts, i)."""
    parts = []
    while i < len(s) and s[i] != "E":
        if s[i] in "rVKL":  # cv-qualifiers / internal linkage on a nested name
            i += 1
            continue
        m = re.match(r"\d+", s[i:])
        if not m:
            return None, i
        n = int(m.group())
        i += len(m.group())
        part = s[i : i + n]
        i += n
        if part.startswith("_GLOBAL__N"):
            part = "(anon)"
        parts.append(part)
    return parts, i + 1


def _rust_unescape(p: str) -> str:
    for a, b in (
        ("$LT$", "<"),
        ("$GT$", ">"),
        ("$u20$", " "),
        ("$u7b$", "{"),
        ("$u7d$", "}"),
        ("$RF$", "&"),
        ("$BP$", "*"),
        ("$C$", ","),
        ("..", "::"),
        ("$u27$", "'"),
    ):
        p = p.replace(a, b)
    return p


def demangle_lite(name: str) -> str:
    """A small demangler for what shows up as RAM symbols (good enough without c++filt):
    _ZN..E nested names (C++ and Rust legacy), _ZL static names, _ZZ function-local statics."""
    name = stable_name(name)
    suffix = ""
    m = re.match(r"^(.*?)(\.\w+(?:\.\d+)*)$", name)
    if m and name.startswith("_Z"):
        name, suffix = m.group(1), m.group(2)
    try:
        if name.startswith("_ZN"):
            parts, _ = _demangle_nested(name, 3)
            if parts:
                return "::".join(_rust_unescape(p) for p in parts) + suffix
        if name.startswith("_ZL"):
            m2 = re.match(r"_ZL(\d+)", name)
            if m2:
                n = int(m2.group(1))
                return name[3 + len(m2.group(1)) : 3 + len(m2.group(1)) + n] + suffix
        if name.startswith("_ZZ"):
            s = name[3:]
            if s.startswith("N"):
                fn, i = _demangle_nested(s, 1)
            elif s.startswith("L"):
                m2 = re.match(r"L(\d+)", s)
                n = int(m2.group(1))
                fn, i = [s[1 + len(m2.group(1)) : 1 + len(m2.group(1)) + n]], 1 + len(
                    m2.group(1)
                ) + n
            else:
                m2 = re.match(r"(\d+)", s)
                n = int(m2.group(1))
                fn, i = [s[len(m2.group(1)) : len(m2.group(1)) + n]], len(m2.group(1)) + n
            j = s.index("E", i)  # skip the parameter types
            rest = s[j + 1 :]
            if rest.startswith("_"):
                rest = rest[1:].lstrip("0123456789_")
            m3 = re.match(r"(\d+)", rest)
            local = rest[len(m3.group(1)) : len(m3.group(1)) + int(m3.group(1))] if m3 else rest
            return "::".join(fn or []) + "()::" + local + suffix
    except (ValueError, AttributeError, TypeError):
        pass
    return name + suffix


def demangle_all(names):
    """{mangled: readable}; c++filt when the host has it (CI does), else demangle_lite."""
    names = list(names)
    out = {n: demangle_lite(n) for n in names}
    cxxfilt = shutil.which("c++filt")
    if cxxfilt and names:
        stable = [stable_name(n) for n in names]
        try:
            res = subprocess.run(
                [cxxfilt], input="\n".join(stable), capture_output=True, text=True, timeout=60
            )
            lines = res.stdout.splitlines()
            if res.returncode == 0 and len(lines) == len(names):
                for n, s, d in zip(names, stable, lines):
                    if d != s:
                        out[n] = re.sub(r"::h[0-9a-f]{16}$", "", d)
        except (OSError, subprocess.SubprocessError):
            pass
    return out


def rust_crate(name: str) -> str | None:
    """The crate of a Rust legacy-mangled symbol (`_ZN<len><crate>...17h<hash>E`)."""
    if not name.startswith("_ZN") or not re.search(r"17h[0-9a-f]{16}E", name):
        return None
    m = re.match(r"_ZN(\d+)", name)
    if not m:
        return None
    crate = name[len(m.group()) : len(m.group()) + int(m.group(1))]
    if crate.startswith("_$LT$"):  # <impl Trait for Type>: name the type's crate
        m2 = re.match(r"_\$LT\$([A-Za-z0-9_]+)", crate)
        return m2.group(1) if m2 else None
    return crate


def component_of(path: str) -> str:
    """A readable component name for a link input path.

    bazel-out/<cfg>/bin/firmware/player_app/libplayer_app.a -> //firmware/player_app:player_app
    bazel-out/<cfg>/bin/external/firmware+/libs/x/libfoo.a   -> @firmware//libs/x:foo
    external/<repo>/sdk/esp32c6/lib/libnet80211.a             -> sdk:libnet80211.a
    .../libledmapper_player_ffi-123.rlib                        -> rust:ledmapper_player_ffi
    """
    p = path.replace("\\", "/")
    base = p.rsplit("/", 1)[-1]
    if "/riscv32-esp-elf/lib/" in p or "/xtensa-esp" in p and "/lib/" in p:
        return "toolchain:" + re.sub(r"\.(a|o)$", "", base)
    if base.endswith(".rlib"):
        return "rust:" + re.sub(r"^lib", "", base[: -len(".rlib")]).split("-")[0]
    if "/sdk/" in p or "/esp-idf" in p or "/arduino-esp32-libs" in p or "/lib/esp" in p:
        return "sdk:" + base
    m = re.search(r"bazel-out/[^/]+/bin/(.*)$", p)
    rel = m.group(1) if m else p
    repo = ""
    if rel.startswith("external/"):
        _, repo, rel = rel.split("/", 2)
        repo = "@" + repo.rstrip("+").split("+")[-1]
    pkg, _, f = rel.rpartition("/")
    f = re.sub(r"^lib", "", f)
    f = re.sub(r"(\.pic)?\.(a|lo|o)$", "", f)
    if f.endswith(".pic"):
        f = f[:-4]
    if base.endswith(".o"):
        # A bare object: _objs/<target>/<file>.o -> the target.
        m2 = re.search(r"(.*)/_objs/([^/]+)/", rel)
        if m2:
            return f"{repo}//{m2.group(1)}:{m2.group(2)}"
    return f"{repo}//{pkg}:{f}"


def object_of(component: str, member: str) -> str:
    """The object name inside a component: the .o (a source file), or for a Rust codegen
    unit (`<crate>.<crate>.<hash>-cgu.07.rcgu.o`) the crate; Rust symbols are then placed
    in their module by rust_module()."""
    m = re.match(r"^([A-Za-z0-9_]+)[.-].*\.rcgu\.o$", member)
    if m:
        return m.group(1)
    return member


def rust_module(name: str) -> str | None:
    """`crate::module` of a Rust legacy-mangled symbol (the crate alone for a root item)."""
    if not name.startswith("_ZN") or not re.search(r"17h[0-9a-f]{16}E", name):
        return None
    parts, _ = _demangle_nested(stable_name(name), 3)
    if not parts:
        return None
    parts = [_rust_unescape(p) for p in parts if p != "E"]
    if parts and parts[0].startswith("<"):  # <impl Trait for Type>: the type's path
        inner = re.match(r"<([A-Za-z0-9_:]+)", parts[0])
        parts = inner.group(1).split("::") if inner else parts
    path = [p for p in parts[:-1] if re.match(r"^[a-z_][a-z0-9_]*$", p)][:2]
    return "::".join(path) or parts[0]


# ------------------------------------------------------------------ link index


# The owner of a local symbol that several link inputs define with the same name and size.
SHARED = ("<shared>", "<shared>")


class LinkIndex:
    """Every defined FUNC/OBJECT symbol of the link inputs: name -> [(component, object, size, local)]."""

    def __init__(self):
        self.by_name: dict[str, list] = defaultdict(list)
        self.inputs = 0

    def add_object(self, component, obj, data):
        try:
            elf = Elf(data)
        except (ValueError, struct.error, IndexError):
            return
        for name, _value, size, typ, bind, shndx in elf.symbols():
            if typ not in (STT_OBJECT, STT_FUNC) or shndx == 0 or shndx >= 0xFF00:
                continue
            self.by_name[name].append((component, obj, size, bind == STB_LOCAL))

    def add_path(self, path, data):
        comp = component_of(path)
        self.inputs += 1
        if data.startswith(b"!<arch>\n"):
            for member, body in ar_members(data):
                if member.endswith(".o") or member.endswith(".obj") or body[:4] == b"\x7fELF":
                    obj = object_of(comp, member)
                    # A Rust codegen unit: its unmangled (#[no_mangle]) symbols belong to the crate.
                    c = "rust:" + obj if member.endswith(".rcgu.o") else comp
                    self.add_object(c, obj, body)
        elif data[:4] == b"\x7fELF":
            self.add_object(comp, path.rsplit("/", 1)[-1], data)

    def lookup(self, name, size, local):
        cands = self.by_name.get(name)
        if not cands:
            return None
        if len(cands) > 1:
            same = [c for c in cands if c[3] == local] or cands
            sized = [c for c in same if c[2] == size] or same
            cands = sized
            # A local name several inputs define (`__func__.3`, `_ZL5s_tag`, `.LC0`-style
            # constants) that size can't narrow to one input: the image's symbol table doesn't
            # say whose copy this is, so don't guess (the first input found would collect every
            # copy, as libbt once collected the P4's `__func__.N`).
            if local and len({c[0] for c in cands}) > 1:
                return SHARED
        return cands[0][:2]


TOOLCHAIN_HINTS = (
    (
        re.compile(
            r"^(_?_?(impure|global_impure|sf|lock_|sinit|malloc|reent|env|tz|atexit|on_exit|ctype|"
            r"locale|stdio|errno|getreent|vfprintf|svfprintf|dtoa)|_\w+_r$|__s?fp|__lock___)"
        ),
        "toolchain:newlib",
    ),
    (
        re.compile(
            r"^__(div|mod|udiv|umod|mul|ashl|ashr|lshr|clz|ctz|popcount|ffs|bswap|extend|trunc|fix|float|add|sub|"
            r"cmp|eq|ne|lt|le|gt|ge|unord|neg)\w*[sdt]f\d?$|^__\w+di3$|^__\w+si2$|^__\w+[sd]f\d$"
        ),
        "toolchain:libgcc",
    ),
)


def guess_component(name):
    crate = rust_crate(name)
    if crate:
        return "rust:" + crate, "rust:" + crate
    for rx, comp in TOOLCHAIN_HINTS:
        if rx.search(name):
            return comp, comp
    return "<unattributed>", "<unattributed>"


# ----------------------------------------------------------------- attribution


def classify_section(chip, name, typ, flags, addr):
    """The region of an allocated section, or None for a non-allocated / empty one."""
    if not flags & SHF_ALLOC or name == ".dram0.dummy":
        # .dram0.dummy (C3) reserves the DRAM-bus alias of IRAM: the same bytes as .iram0.*.
        return None
    c = CHIPS[chip]
    if _in(c["rtc"], addr):
        return "rtc"
    if _in(c["psram"], addr):
        return "psram"
    if _in(c["ram"], addr):
        if flags & SHF_EXECINSTR or name.startswith(".iram"):
            return "iram"
        if typ == SHT_NOBITS:
            return "dram_bss"
        return "dram_data"  # .data and the read-only tables kept in DRAM
    if typ == SHT_NOBITS:
        # A NOBITS section in the flash map (.flash_rodata_dummy reserving the rodata
        # window's MMU pages, .flash.rodata_noload) takes no bytes in the image.
        return None
    if flags & SHF_EXECINSTR:
        return "flash_text"
    if addr == 0:
        return None
    return "flash_rodata"


def attribute(
    elf_bytes: bytes, chip: str, index: LinkIndex | None, *, top_symbols=400, min_symbol=16
):
    """Attribute an image. Returns a dict (see snapshot.py for the schema)."""
    elf = Elf(elf_bytes)
    sections = {}
    region_of_shndx = {}
    for i, s in enumerate(elf.sections):
        name, typ, flags, addr, size = s[0], s[1], s[2], s[3], s[5]
        region = classify_section(chip, name, typ, flags, addr)
        if region is None or not size:
            continue
        region_of_shndx[i] = region
        sections[name] = {"addr": addr, "size": size, "region": region}

    abs_syms = {}
    raw = []
    for name, value, size, typ, bind, shndx in elf.symbols():
        if shndx == 0xFFF1 or typ == 0:
            abs_syms[name] = value
        if typ not in (STT_OBJECT, STT_FUNC) or not size or shndx not in region_of_shndx:
            continue
        raw.append((name, value, size, bind == STB_LOCAL, shndx))

    # Aliases (two names, one address: e.g. weak + strong, or ICF-folded functions) count once.
    seen = set()
    syms = []
    for name, value, size, local, shndx in sorted(raw, key=lambda r: (r[1], r[3], r[0])):
        if (value, size) in seen:
            continue
        seen.add((value, size))
        syms.append((name, value, size, local, shndx))

    region_totals = defaultdict(int)
    for s in sections.values():
        region_totals[s["region"]] += s["size"]

    per_sec_attr = defaultdict(int)
    objects = defaultdict(int)  # (region, component, object) -> bytes
    symrows = []
    matched = unmatched = 0
    for name, value, size, local, shndx in syms:
        region = region_of_shndx[shndx]
        sec = elf.sections[shndx][0]
        per_sec_attr[sec] += size
        hit = index.lookup(name, size, local) if index else None
        if hit:
            comp, obj = hit
            matched += size
        else:
            comp, obj = guess_component(name)
            unmatched += size
        mod = rust_module(name)
        if mod:  # Rust: the crate is the component, its module the object
            comp, obj = "rust:" + mod.split("::")[0], mod
        objects[(region, comp, obj)] += size
        symrows.append((region, comp, obj, name, size))

    # What no symbol covers: string literals and other unnamed constants, alignment padding,
    # blocks the linker script reserves.
    for sec, s in sections.items():
        gap = s["size"] - per_sec_attr.get(sec, 0)
        if gap > 0:
            objects[(s["region"], "<no symbol>", sec)] += gap

    names = demangle_all({r[3] for r in symrows})
    # Keep the RAM symbols >= min_symbol, the biggest `top_symbols` flash ones; the rest are
    # summed into one "<small symbols>" row per object so totals still add up.
    keep = []
    small = defaultdict(int)
    flash = sorted((r for r in symrows if r[0] not in RAM_REGIONS), key=lambda r: -r[4])
    flash_keep = {id(r) for r in flash[:top_symbols]}
    for r in symrows:
        is_ram = r[0] in RAM_REGIONS
        if (is_ram and r[4] >= min_symbol) or id(r) in flash_keep:
            keep.append(
                {
                    "region": r[0],
                    "component": r[1],
                    "object": r[2],
                    "symbol": names[r[3]],
                    "raw": stable_name(r[3]),
                    "bytes": r[4],
                }
            )
        else:
            small[(r[0], r[1], r[2])] += r[4]
    for (region, comp, obj), b in small.items():
        keep.append(
            {
                "region": region,
                "component": comp,
                "object": obj,
                "symbol": "<small symbols>",
                "raw": "",
                "bytes": b,
            }
        )
    keep.sort(key=lambda r: (-r["bytes"], r["symbol"]))

    # Merge rows that differ only in their raw name (same demangled name, e.g. two
    # `anon.*` constants) so a symbol is one row per object across commits.
    return {
        "chip": chip,
        "sram_bytes": CHIPS[chip]["sram_bytes"],
        "sections": sections,
        "regions": {r: region_totals.get(r, 0) for r in REGIONS},
        "static_ram": sum(region_totals.get(r, 0) for r in RAM_REGIONS),
        "objects": [
            {"region": k[0], "component": k[1], "object": k[2], "bytes": v}
            for k, v in sorted(objects.items(), key=lambda kv: -kv[1])
        ],
        "symbols": keep,
        "coverage": {
            "matched_bytes": matched,
            "guessed_bytes": unmatched,
            "link_inputs": index.inputs if index else 0,
        },
        "abs": {
            k: v
            for k, v in abs_syms.items()
            if k in ("_heap_start",) or (k.startswith("_rtc_") and k.endswith("_end"))
        },
    }
