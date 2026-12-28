"""Gate (#2012): nothing that runs with the flash cache OFF lies in flash.

lm_flash_auto_suspend_enable() (flash_suspend/spi_flash_os_func_app.c) runs on every boot of
every lamp, and parts of it run between spi1_start() and spi1_end(): the flash cache is off
there, so one instruction fetched from flash, or one constant read from flash, is a "Cache
error" panic at boot. The first version of the #2012 guard did exactly that (a status read
inside a function placed in flash) and boot-looped the bench lamp. Whether the compiler
inlines a helper, emits a jump table, or calls a libgcc routine depends on the build flags,
so this checks the LINKED image, not the source:

  - roots: the functions that open a cache-off window themselves (they call spi1_start
    and spi1_end) - every one of them must be in IRAM;
  - from each root, every call is followed (direct calls objdump annotates, plus the
    indirect calls through the flash driver tables listed in INDIRECT), transitively;
    every function reached must be in IRAM or the mask ROM;
  - in every function reached, no instruction may form a flash address (a `lui` whose
    upper bits land in the flash window, or a pc-relative target objdump annotates
    there): that is a constant, a string or a jump table in .flash.rodata / .flash.text.

The windows' callees that stock IDF provides (the HAL, the chip drivers) are checked the
same way: they are IRAM in the stock build, and this keeps it so under our flags.
"""

import os
import re
import subprocess
import unittest

IRAM = (0x40800000, 0x40880000)  # HP SRAM (IRAM/DRAM, one address space on the C6)
ROM = (0x40000000, 0x40050000)  # mask ROM
FLASH = (0x42000000, 0x44000000)  # flash, I and D (cached)

# The functions that open a cache-off window (spi1_start ... spi1_end) in
# flash_suspend/spi_flash_os_func_app.c. A new window function must be added here; the
# test also fails if a function that calls spi1_start is missing from this list.
ROOTS = ("suspend_setup", "read_status_iram", "settle_window", "spi1_start", "spi1_end")
# Callers of spi1_start that are the stock lock itself (the os_func table entries, run by
# the IDF flash driver): their cache-off code is the IDF driver's, IRAM by the stock build.
STOCK_CALLERS = ("main_flash_op_status",)

# Indirect calls made inside the windows (`jalr reg`), and what they reach: the host
# driver table (esp_flash_default_host, in DRAM) and the chip driver's sus_setup.
INDIRECT = (
    "spi_flash_hal_common_command",
    "spi_flash_hal_device_config",
    re.compile(r"^spi_flash_chip_\w*suspend_cmd_conf$"),
)

FN = re.compile(r"^([0-9a-f]{8}) <(.+)>:$")
TGT = re.compile(r"([0-9a-f]{8}) <(.+?)(\+0x[0-9a-f]+)?>\s*$")
LUI = re.compile(r"^\w+,(0x[0-9a-f]+|\d+)$")
CALLS = ("jal", "jalr", "c.jal", "c.jalr", "call", "j", "c.j", "tail", "jr", "c.jr")
# Failure paths: an assert / abort with its message in .flash.rodata panics anyway (the
# panic handler re-enables the cache first), so a flash address formed within a few
# instructions before a call to one of these is not a cache-off access on the good path.
NORETURN = ("__assert_func", "abort", "esp_system_abort", "panic_abort", "__wrap_abort")
ASSERT_WINDOW = 12
# Edges that are not on the cache-off path, by construction of the stock lock: spi1_start /
# spi1_end take the s_spi1_flash_mutex only when auto-suspend is ON, and then the cache stays
# on (the flash controller suspends the erase for each miss); the cache-off branch never
# takes it. A change to spi1_start/spi1_end that moves these calls needs a look here.
EXEMPT = {
    ("spi1_start", "_lock_acquire"),
    ("spi1_end", "_lock_release"),
}
# (function, flash callee) -> ("before"|"after", the call that turns the cache off/on).
ORDERED = {
    ("spi_flash_disable_interrupts_caches_and_other_cpu", "spi_flash_op_lock"): (
        "before",
        "spi_flash_disable_cache",
    ),
    ("spi_flash_enable_interrupts_caches_and_other_cpu", "spi_flash_op_unlock"): (
        "after",
        "spi_flash_restore_cache",
    ),
}


def runfile(rel):
    from python.runfiles import runfiles

    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    return p


def inside(addr, rng):
    return rng[0] <= addr < rng[1]


def disassemble(objdump, elf):
    """{name: (addr, [(insn_addr, mnemonic, operands)])} for every function in .iram0.text
    and .flash.text, plus {name: addr} of every symbol (ROM functions are absolute)."""
    out = subprocess.run(
        [objdump, "-d", "--no-show-raw-insn", "-j", ".iram0.text", "-j", ".flash.text", elf],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    funcs, cur = {}, None
    ins = re.compile(r"^\s*([0-9a-f]+):\s+(\S+)\s*(.*)$")
    for line in out.splitlines():
        m = FN.match(line)
        if m:
            # Static functions can share a name (an IRAM and a flash copy of one inline
            # helper): the first keeps the plain name, the others get " @<addr>".
            cur = m.group(2) if m.group(2) not in funcs else f"{m.group(2)} @{m.group(1)}"
            funcs[cur] = (int(m.group(1), 16), [])
            continue
        m = ins.match(line)
        if m and cur:
            funcs[cur][1].append((int(m.group(1), 16), m.group(2), m.group(3)))
    # Symbols from `objdump -t` (no separate nm: the toolchain's objdump runfile may be a
    # wrapper with no nm beside it).
    syms = {}
    tab = subprocess.run([objdump, "-t", elf], check=True, capture_output=True, text=True).stdout
    for line in tab.splitlines():
        p = line.split()
        if len(p) >= 2 and re.fullmatch(r"[0-9a-f]{8}", p[0]):
            syms.setdefault(p[-1], int(p[0], 16))
    return funcs, syms


def _to_noreturn(insns, i, lo, hi):
    """True when the code from insns[i] reaches a NORETURN call within ASSERT_WINDOW
    instructions, following jumps inside the function (compilers share one assert tail:
    each check loads its strings, then `j` to the common call)."""
    index = {a: k for k, (a, _m, _o) in enumerate(insns)}
    k, steps, hops = i, 0, 0
    while k < len(insns) and steps < ASSERT_WINDOW:
        _a, mn, ops = insns[k]
        if mn in CALLS and any(f"<{n}>" in ops for n in NORETURN):
            return True
        if mn in ("j", "c.j"):
            t = TGT.search(ops)
            if not t or hops >= 3:
                return False
            ta = int(t.group(1), 16)
            if not (lo <= ta < hi) or ta not in index:
                return False
            k, hops = index[ta], hops + 1
        else:
            k += 1
        steps += 1
    return False


def flash_refs(insns, lo, hi):
    """Flash addresses an instruction sequence forms: `lui` upper bits, annotated targets
    outside the function itself ([lo, hi): its own branches are not data), except on the
    way into an assert/abort (NORETURN)."""
    bad = []
    for i, (a, mn, ops) in enumerate(insns):
        flash = False
        if mn in ("lui", "c.lui"):
            m = LUI.match(ops.replace(" ", ""))
            flash = bool(m and inside(int(m.group(1), 0) << 12, FLASH))
        t = TGT.search(ops)
        if t and inside(int(t.group(1), 16), FLASH) and not (lo <= int(t.group(1), 16) < hi):
            flash = flash or mn not in CALLS  # calls are checked as edges, with ORDERED
        if flash and not _to_noreturn(insns, i, lo, hi):
            bad.append(f"{a:08x}: {mn} {ops}")
    return bad


def _first_call(insns, prefix):
    for k, (_a, mn, ops) in enumerate(insns):
        t = TGT.search(ops)
        if mn in CALLS and t and t.group(2).startswith(prefix):
            return k
    return None


def ordered_ok(fn, insns, callee):
    """The stock lock's flash callees run while the cache is still ON: spi_flash_op_lock
    before the cache goes off, spi_flash_op_unlock after it is back. Checked on the image."""
    rule = ORDERED.get((fn, callee))
    if rule is None:
        return False
    when, other = rule
    kc, ko = _first_call(insns, callee), _first_call(insns, other)
    if kc is None or ko is None:
        return False
    return kc < ko if when == "before" else kc > ko


def callees(insns):
    out = []
    for _a, mn, ops in insns:
        if mn in CALLS:
            t = TGT.search(ops)
            if t:
                out.append((int(t.group(1), 16), t.group(2)))
    return out


def base(n):
    """A function's source name: without GCC's clone suffixes (read_status_iram.constprop.0,
    foo.isra.0, foo.part.1) and without the " @addr" a duplicate name gets here."""
    return re.split(r"[. ]", n, maxsplit=1)[0]


def check(funcs, syms):
    """List of problems (empty = pass) and the set of functions checked."""
    problems = []
    by_addr = {a: n for n, (a, _) in funcs.items()}
    # Every function that opens a window must be a declared root (or the stock lock).
    for n, (_a, insns) in funcs.items():
        if base(n) in ROOTS or base(n) in STOCK_CALLERS:
            continue
        if any(t == "spi1_start" for _x, t in callees(insns)):
            problems.append(
                f"{n} calls spi1_start but is not in ROOTS: add it (and keep it in IRAM)"
            )
    # A root may be in the image only as a GCC clone (read_status_iram.constprop.0): check
    # every function whose source name is a root.
    start = [n for n in funcs if base(n) in ROOTS]
    start += [r for r in ROOTS if not any(base(n) == r for n in funcs)]  # reported missing
    for pat in INDIRECT:
        hits = [n for n in funcs if (pat.match(n) if hasattr(pat, "match") else n == pat)]
        if not hits:
            problems.append(
                f"indirect target {getattr(pat, 'pattern', pat)} not found in the image"
            )
        start += hits
    seen, todo, parent = set(), list(start), {}

    def path(n):
        chain = [n]
        while chain[-1] in parent and len(chain) < 12:
            chain.append(parent[chain[-1]])
        return " <- ".join(chain)

    while todo:
        n = todo.pop()
        if n in seen:
            continue
        seen.add(n)
        if n not in funcs:
            a = syms.get(n)
            if a is None:
                problems.append(f"{n}: not found in the image")
            elif not (inside(a, ROM) or inside(a, IRAM)):
                problems.append(f"{n} at {a:08x}: called with the cache off, but not in IRAM/ROM")
            continue
        a, insns = funcs[n]
        if not inside(a, IRAM):
            problems.append(f"{n} at {a:08x}: runs with the cache off, but lies in flash")
            continue
        hi = insns[-1][0] + 4 if insns else a
        for ref in flash_refs(insns, a, hi):
            problems.append(f"{path(n)}: forms a flash address with the cache off: {ref}")
        for ta, tn in callees(insns):
            if (n, tn) in EXEMPT:
                continue
            if inside(ta, ROM) or (a <= ta < hi):
                continue  # mask ROM (never in flash), or a jump inside the function
            name = by_addr.get(ta, tn)
            if tn in NORETURN:
                continue  # the failure path: panics (the handler turns the cache back on)
            if not inside(ta, IRAM):
                if ordered_ok(n, insns, tn):
                    continue
                problems.append(
                    f"{name} at {ta:08x}: a call into flash with the cache off, from {path(n)}"
                )
                continue
            parent.setdefault(name, n)
            todo.append(name)
    return problems, seen


class CacheOffIram(unittest.TestCase):
    def test_nothing_in_flash_while_the_cache_is_off(self):
        funcs, syms = disassemble(runfile(os.environ["OBJDUMP"]), runfile(os.environ["ELF"]))
        problems, seen = check(funcs, syms)
        names = {base(n) for n in funcs}
        for r in ROOTS:
            # (Not assertIn on funcs: its failure message would print every function.)
            self.assertTrue(r in names, f"window function {r} not in the image (renamed? inlined?)")
        self.assertGreater(len(seen), len(ROOTS), "followed no calls: the parser is broken")
        self.assertEqual(problems, [], "\n".join(problems))


class Selftest(unittest.TestCase):
    """The checker itself, on synthetic disassembly (no ELF needed)."""

    def test_catches_a_flash_call_a_flash_constant_and_a_flash_root(self):
        funcs = {
            "spi1_start": (0x40800100, []),
            "spi1_end": (0x40800110, []),
            "suspend_setup": (0x40800200, [(0x40800200, "jal", "42001000 <helper>")]),
            "read_status_iram": (0x40800300, [(0x40800300, "lui", "a5,0x421e0")]),
            "settle_window": (0x42005000, []),
            "spi_flash_hal_common_command": (0x40801000, []),
            "spi_flash_hal_device_config": (0x40801100, []),
            "spi_flash_chip_generic_suspend_cmd_conf": (0x40801200, []),
            "helper": (0x42001000, []),
            "sneaky": (0x40802000, [(0x40802000, "jal", "408004d0 <spi1_start>")]),
        }
        problems, _ = check(funcs, {})
        text = "\n".join(problems)
        self.assertIn(
            "helper at 42001000: a call into flash with the cache off, from suspend_setup", text
        )
        self.assertIn("read_status_iram: forms a flash address", text)
        self.assertIn("settle_window at 42005000", text)
        self.assertIn("sneaky calls spi1_start but is not in ROOTS", text)

    def test_rom_and_iram_calls_pass(self):
        funcs = {
            "spi1_start": (0x40800100, []),
            "spi1_end": (0x40800110, []),
            "suspend_setup": (0x40800200, [(0x40800200, "jal", "400004a8 <memset>")]),
            "read_status_iram": (0x40800300, [(0x40800300, "lui", "a5,0x4081b")]),
            "settle_window": (0x40800400, [(0x40800400, "jal", "40800300 <read_status_iram>")]),
            "spi_flash_hal_common_command": (0x40801000, []),
            "spi_flash_hal_device_config": (0x40801100, []),
            "spi_flash_chip_generic_suspend_cmd_conf": (0x40801200, []),
        }
        problems, _ = check(funcs, {})
        self.assertEqual(problems, [])


if __name__ == "__main__":
    unittest.main()
