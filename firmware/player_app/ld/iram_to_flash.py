"""Rewrite ESP-IDF's ldgen-generated sections.ld to move chosen input sections
out of internal RAM (.iram0.text / .dram0.data) and into flash.

The SDK is prebuilt with a fixed sdkconfig, so its IRAM placement Kconfigs
(CONFIG_RINGBUF_PLACE_FUNCTIONS_INTO_FLASH, CONFIG_ESP_WIFI_SLP_IRAM_OPT, ...)
can't be turned; but those options only change sections.ld, which this does
directly. Each rule names input files (`lib.a` or `lib.a:object`) and,
optionally, the input sections it applies to. For a rule:

  1. in the RAM output sections, every input-section line whose file pattern
     the rule matches is DELETED (for a section-filtered rule, only lines that
     place one of those sections);
  2. in the flash output sections, the rule's files are removed from every
     EXCLUDE_FILE list (for a section-filtered rule, only in statements that
     name one of those sections), so the generic flash catch-alls pick them up.

  3. an OBJECT rule with sections (`lib.a:obj .sec ...`) whose sections the RAM
     side places library-wide (`*lib.a:(.sec .sec.*)`, no per-object line) is
     carved out instead: the object is EXCLUDE_FILE'd from that RAM statement
     and an explicit `*lib.a:obj.*(.sec .sec.*)` statement is added at the top
     of .flash.text (the flash catch-alls exclude the whole library).

The reverse also exists, for our own hot code that must NOT pay flash-cache
misses (the per-LED fx shade path):

  4. an `iram:` rule (`iram: <input-section glob> ...`) adds `*(<globs>)` to
     .iram0.text right after the `*(.iram1 .iram1.*)` statement. Output
     statements match in script order and .iram0.text precedes .flash.text, so
     those input sections land in IRAM; the flash catch-alls never see them.
     Our code is built with -ffunction-sections, so a glob names functions
     (`.text.lm_fx_shade`, `.text._ZN15ledmapper_fx_vm7Program5parse*`).

  5. a `flash-first:` rule (`flash-first: <input-section glob> ...`) adds
     `*(<globs>)` at the start of .flash.text's code, right after its
     `_text_start = ABSOLUTE(.);` (several rules: one statement each, in rule
     order, ahead of every other input section), so those input sections
     sit at a fixed address at the start of flash code instead of wherever the link
     order puts them. For the per-frame render path that stays in flash this makes
     its flash-cache footprint independent of how much app code precedes it in link
     order (growing main.cpp / netstack_transport.cpp used to shift the whole Rust
     player and move fx_bench's per-frame cost by ~9 k cycles, e.g. sweep16 +16%).

  6. an `rtc-first:` rule (`rtc-first: <input-section glob> ...`) adds `*(<globs>)` at the
     start of .rtc_noinit, right after its `_rtc_noinit_start = ABSOLUTE(.);`, so those
     input sections open the app's RTC no-init block whatever the link order. The OTA
     loader keeps only the block's first boot_mark.h kKeepBytes out of its heap: what must
     survive a loader stay (the boot mark, the incident ring, ...) is pinned there
     (tests/test_rtc_keep.py).

  7. a `rodata-first:` rule adds one statement at the start of .flash.rodata, right after its
     `_flash_rodata_start = ABSOLUTE(.);` (several rules: one statement each, in rule order): the
     rule's text as written when it names its input files (`*lib.a:obj*(.rodata .rodata.*)`), else
     `*(<globs>)`. The frame's read-only data (the fx_vm interpreter's jump table and LUTs, read
     per opcode per LED) then sits at a fixed address too, instead of behind every other object's
     rodata, where any app change moved it through the flash cache's sets. After the rules'
     statements comes one derived from the `flash-first:` rules (frame_rodata_statement): the
     pinned functions' own jump and switch tables, so pinning a function's code pins its
     tables too. Then `_lm_rodata_pinned_end`, which frame_path_pinned_test reads.
  8. an `rtc-last:` rule (`rtc-last: <input-section glob> ...`) adds `*(<globs>)` at the end
     of .rtc_noinit, right before its `_rtc_noinit_end = ABSOLUTE(.);`. Its sections must not
     match the SDK's `.rtc_noinit.*` catch-all (name them `.rtc_noinit_last.*`), so they
     follow everything else and move nothing an older version left there (the heap-failure
     records, main.cpp g_heap_fail_slots).

Nothing else changes; the link runs with --orphan-handling=warn, so a section
that ends up placed nowhere is a loud warning, and the caller asserts every rule
matched something.

usage: iram_to_flash.py RULES IN_SECTIONS_LD OUT_SECTIONS_LD
RULES lines: `<file>[ <section> ...]`, `iram: <section> ...`,
`flash-first: <section> ...`, `rtc-first: <section> ...`, `rodata-first: <statement or
section> ...` or `rtc-last: <section> ...`, `#` comments.
"""

import re
import sys

RAM_SECTIONS = (".iram0.text", ".dram0.data")
FLASH_SECTIONS = (".flash.text", ".flash.rodata")


def parse_rules(text):
    rules = []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        rules.append((parts[0], tuple(parts[1:])))
    return rules


def file_regex(spec):
    """`libpp.a` matches `*libpp.a` and `*libpp.a:obj.*`; `libhal.a:gpspi`
    matches `*libhal.a:gpspi.*` only."""
    if ":" in spec:
        lib, obj = spec.split(":", 1)
        return re.compile(r"\*" + re.escape(lib) + ":" + re.escape(obj) + r"\.\*")
    return re.compile(r"\*" + re.escape(spec) + r"(:[^\s()]*)?(?=[\s()]|$)")


def names_section(stmt, sections):
    return any(
        re.search(r"(^|[\s(])" + re.escape(s) + r"(\.\*)?(?=[\s)]|$)", stmt) for s in sections
    )


def carve(src, rules, hits):
    """Rule kind 3 (see the module doc): object carve-outs from library-wide RAM
    statements. Idempotent: a statement already carrying an EXCLUDE_FILE is left
    alone."""
    carves = [r for r in rules if ":" in r[0] and r[1]]
    lines = src.splitlines(keepends=True)
    region = None
    flash_adds = []
    for i, line in enumerate(lines):
        m = re.match(r"\s*(\.[\w.]+)\s*:", line)
        if m:
            region = m.group(1)
        stmt = line.strip()
        if region not in RAM_SECTIONS or "EXCLUDE_FILE" in stmt:
            continue
        m = re.fullmatch(r"\*([\w.-]+\.a):\(([^()]*)\)", stmt)
        if not m:
            continue
        lib, pats = m.group(1), m.group(2).split()
        mine = [r for r in carves if r[0].split(":", 1)[0] == lib and names_section(stmt, r[1])]
        if not mine:
            continue
        objs = " ".join("*" + r[0] + ".*" for r in mine)
        secs = {x for r in mine for x in r[1]}
        new = [f"EXCLUDE_FILE({objs}) {p}" if p.removesuffix(".*") in secs else p for p in pats]
        lines[i] = line[: len(line) - len(line.lstrip())] + f"*{lib}:({' '.join(new)})\n"
        for r in mine:
            hits[r] += 1
            add = "    *" + r[0] + ".*(" + " ".join(f"{x} {x}.*" for x in r[1]) + ")\n"
            if add not in flash_adds:
                flash_adds.append(add)
    if flash_adds:
        for i, line in enumerate(lines):
            if re.match(r"\s*\.flash\.text\s*:", line):
                j = i + 1
                while j < len(lines) and "{" not in lines[j - 1]:
                    j += 1
                lines[j:j] = flash_adds
                break
        else:
            raise SystemExit("iram_to_flash: no .flash.text section")
    return "".join(lines)


IRAM_ANCHOR = re.compile(r"^(\s*)\*\(\.iram1 \.iram1\.\*\)\s*$")


def to_iram(src, rules, hits):
    """Rule kind 4 (see the module doc): pin input sections into .iram0.text.
    Idempotent: an identical statement already present is not added again."""
    pins = [r for r in rules if r[0] == "iram:"]
    if not pins:
        return src
    lines = src.splitlines(keepends=True)
    region = None
    for i, line in enumerate(lines):
        m = re.match(r"\s*(\.[\w.]+)\s*:", line)
        if m:
            region = m.group(1)
        a = IRAM_ANCHOR.match(line)
        if region == ".iram0.text" and a:
            adds = []
            for r in pins:
                add = f"{a.group(1)}*({' '.join(r[1])})\n"
                hits[r] += 1
                if add not in lines and add not in adds:
                    adds.append(add)
            lines[i + 1 : i + 1] = adds
            return "".join(lines)
    raise SystemExit("iram_to_flash: no `*(.iram1 .iram1.*)` statement in .iram0.text")


FLASH_TEXT = re.compile(r"^\s*\.flash\.text\s*:")


TEXT_START = re.compile(r"^\s*_text_start\s*=\s*ABSOLUTE\(\.\)\s*;")


def flash_first(src, rules, hits):
    """Rule kind 5 (see the module doc): place input sections first in .flash.text's code,
    right after its `_text_start = ABSOLUTE(.);` (after `_instruction_reserved_start`,
    which the MMU driver takes as the start of the text it keeps mapped. Pins placed ahead
    of it only worked while they ended inside the first 64 KB MMU page: #674's longer pin
    set pushed it to 0x42010b48 and the image boot-looped on a "Cache error" panic in
    do_system_init_fn). Idempotent: an identical statement already present is not added
    again."""
    pins = [r for r in rules if r[0] == "flash-first:"]
    if not pins:
        return src
    lines = src.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if FLASH_TEXT.match(line):
            j = i + 1
            while j < len(lines) and "{" not in lines[j - 1]:
                j += 1
            k = j
            while k < len(lines) and not lines[k].strip().startswith("}"):
                if TEXT_START.match(lines[k]):
                    j = k + 1
                    break
                k += 1
            adds = []
            for r in pins:
                add = f"    *({' '.join(r[1])})\n"
                hits[r] += 1
                if add not in lines and add not in adds:
                    adds.append(add)
            lines[j:j] = adds
            return "".join(lines)
    raise SystemExit("iram_to_flash: no .flash.text section")


RTC_NOINIT = re.compile(r"^\s*\.rtc_noinit\s*(\(NOLOAD\))?\s*:")
RTC_NOINIT_START = re.compile(r"^\s*_rtc_noinit_start\s*=\s*ABSOLUTE\(\.\)\s*;")


def rtc_first(src, rules, hits):
    """Rule kind 6 (see the module doc): place input sections first in .rtc_noinit, right
    after its `_rtc_noinit_start = ABSOLUTE(.);`, one statement per rule in rule order.
    Idempotent, like flash_first."""
    pins = [r for r in rules if r[0] == "rtc-first:"]
    if not pins:
        return src
    lines = src.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if RTC_NOINIT.match(line):
            k = i + 1
            while k < len(lines) and not lines[k].strip().startswith("}"):
                if RTC_NOINIT_START.match(lines[k]):
                    adds = []
                    for r in pins:
                        add = f"    *({' '.join(r[1])})\n"
                        hits[r] += 1
                        if add not in lines and add not in adds:
                            adds.append(add)
                    lines[k + 1 : k + 1] = adds
                    return "".join(lines)
                k += 1
            break
    raise SystemExit("iram_to_flash: no `_rtc_noinit_start` in a .rtc_noinit section")


FLASH_RODATA = re.compile(r"^\s*\.flash\.rodata\s*:")
FLASH_RODATA_START = re.compile(r"^\s*_flash_rodata_start\s*=\s*ABSOLUTE\(\.\)\s*;")


RODATA_PINNED_END = "    _lm_rodata_pinned_end = ABSOLUTE(.);\n"


def rodata_statement(secs):
    """A `rodata-first:` rule's statement: as written when it names its input files (its text
    has a `(`), else `*(<globs>)`."""
    text = " ".join(secs)
    return f"    {text}\n" if "(" in text else f"    *({text})\n"


def frame_rodata_statement(rules):
    """The read-only data of every function a `flash-first:` rule pins (rule kind 7's derived
    statement): LLVM and GCC put a function's jump tables (`match`/`switch`) and LLVM its
    switch lookup tables in sections named after it, `.rodata.<fn>`,
    `.rodata.unlikely.<fn>` and `.rodata..Lswitch.table.<fn>[.N]`. The frame indexes them
    every frame, so they follow the frame's code to the pinned head of .flash.rodata instead
    of floating with link order. None without flash-first rules."""
    globs = []
    for kind, secs in rules:
        if kind != "flash-first:":
            continue
        for sec in secs:
            for pre in (".text.unlikely.", ".text."):
                if sec.startswith(pre):
                    fn = sec[len(pre) :]
                    break
            else:
                continue
            for g in (
                f".rodata.{fn}",
                f".rodata.unlikely.{fn}",
                f".rodata..Lswitch.table.{fn}",
                f".rodata..Lswitch.table.{fn}.*",
            ):
                if g not in globs and not (fn.endswith("*") and g.endswith(".*")):
                    globs.append(g)
    return f"    *({' '.join(globs)})\n" if globs else None


def rodata_first(src, rules, hits):
    """Rule kind 7 (see the module doc): place input sections first in .flash.rodata, right
    after its `_flash_rodata_start = ABSOLUTE(.);`, one statement per rule in rule order.
    Idempotent, like flash_first."""
    pins = [r for r in rules if r[0] == "rodata-first:"]
    derived = frame_rodata_statement(rules)
    if not pins and derived is None:
        return src
    lines = src.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if FLASH_RODATA.match(line):
            k = i + 1
            while k < len(lines) and not lines[k].strip().startswith("}"):
                if FLASH_RODATA_START.match(lines[k]):
                    adds = []
                    for r in pins:
                        add = rodata_statement(r[1])
                        hits[r] += 1
                        if add not in lines and add not in adds:
                            adds.append(add)
                    if derived is not None and derived not in lines:
                        adds.append(derived)
                    # Where the pinned rodata ends: frame_path_pinned_test checks that the
                    # frame's tables lie before it.
                    if RODATA_PINNED_END not in lines:
                        adds.append(RODATA_PINNED_END)
                    lines[k + 1 : k + 1] = adds
                    return "".join(lines)
                k += 1
            break
    raise SystemExit("iram_to_flash: no `_flash_rodata_start` in a .flash.rodata section")


RTC_NOINIT_END = re.compile(r"^\s*_rtc_noinit_end\s*=\s*ABSOLUTE\(\.\)\s*;")


def rtc_last(src, rules, hits):
    """Rule kind 8 (see the module doc): place input sections last in .rtc_noinit, right
    before its `_rtc_noinit_end = ABSOLUTE(.);` (and the `. = ALIGN(4);` ahead of it), one
    statement per rule in rule order. Idempotent."""
    pins = [r for r in rules if r[0] == "rtc-last:"]
    if not pins:
        return src
    lines = src.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if RTC_NOINIT.match(line):
            k = i + 1
            while k < len(lines) and not lines[k].strip().startswith("}"):
                if RTC_NOINIT_END.match(lines[k]):
                    at = k - 1 if lines[k - 1].strip() == ". = ALIGN(4);" else k
                    adds = []
                    for r in pins:
                        add = f"    *({' '.join(r[1])})\n"
                        hits[r] += 1
                        if add not in lines and add not in adds:
                            adds.append(add)
                    lines[at:at] = adds
                    return "".join(lines)
                k += 1
            break
    raise SystemExit("iram_to_flash: no `_rtc_noinit_end` in a .rtc_noinit section")


def rewrite(src, rules):
    out, hits = [], {r: 0 for r in rules}
    src = to_iram(src, rules, hits)
    src = rtc_first(src, rules, hits)
    src = rodata_first(src, rules, hits)
    src = rtc_last(src, rules, hits)
    rules_ram_to_flash = [
        r
        for r in rules
        if r[0] not in ("iram:", "flash-first:", "rtc-first:", "rodata-first:", "rtc-last:")
    ]
    src = carve(src, rules_ram_to_flash, hits)
    # After carve: carve also inserts at the top of .flash.text, and these must lead.
    src = flash_first(src, rules, hits)
    rules = rules_ram_to_flash
    region = None
    for line in src.splitlines(keepends=True):
        m = re.match(r"\s*(\.[\w.]+)\s*:", line)
        if m and "{" not in line and not line.strip().startswith("*"):
            region = m.group(1)
        elif m:
            region = m.group(1)
        stripped = line.strip()
        if region in RAM_SECTIONS and stripped.startswith("*") and "EXCLUDE_FILE" not in line:
            head = stripped.split("(", 1)[0]
            drop = False
            for r in rules:
                spec, secs = r
                if file_regex(spec).fullmatch(head) or (
                    ":" not in spec and file_regex(spec).match(head)
                ):
                    if not secs or names_section(stripped, secs):
                        hits[r] += 1
                        drop = True
            if drop:
                continue
        if region in FLASH_SECTIONS and "EXCLUDE_FILE" in line:
            for r in rules:
                spec, secs = r
                if secs and not names_section(line, secs):
                    continue
                rx = file_regex(spec)
                new = re.sub(
                    r"EXCLUDE_FILE\(([^)]*)\)",
                    lambda m: "EXCLUDE_FILE("
                    + " ".join(t for t in m.group(1).split() if not rx.fullmatch(t))
                    + ")",
                    line,
                )
                if new != line:
                    hits[r] += 1
                    line = new
            line = line.replace("EXCLUDE_FILE() ", "")
        out.append(line)
    return "".join(out), hits


def main():
    rules = parse_rules(open(sys.argv[1]).read())
    for r in rules:
        if (
            r[0] in ("iram:", "flash-first:", "rtc-first:", "rodata-first:", "rtc-last:")
            and not r[1]
        ):
            sys.exit(f"iram_to_flash: a `{r[0]}` rule needs at least one section")
    text, hits = rewrite(open(sys.argv[2]).read(), rules)
    dead = [r for r, n in hits.items() if n == 0]
    if dead:
        sys.exit(f"iram_to_flash: rules matched nothing (SDK changed?): {dead}")
    open(sys.argv[3], "w").write(text)
    for r, n in hits.items():
        print(f"{n:3d} edits  {r[0]} {' '.join(r[1])}", file=sys.stderr)


if __name__ == "__main__":
    main()
