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

import hashlib
import os
import re
import subprocess
import unittest

# CHIP: the image's target. The C6 player by default; the P4 player (#2082) with CHIP=esp32p4.
CHIP = os.environ.get("CHIP", "esp32c6")
if CHIP == "esp32p4":
    IRAM = (0x4FF00000, 0x4FFC0000)  # HP L2MEM (IRAM/DRAM)
    ROM = (0x4FC00000, 0x4FC20000)  # mask ROM
    FLASH = (0x40000000, 0x44000000)  # flash, I and D (cached)
else:
    IRAM = (0x40800000, 0x40880000)  # HP SRAM (IRAM/DRAM, one address space on the C6)
    ROM = (0x40000000, 0x40050000)  # mask ROM
    FLASH = (0x42000000, 0x44000000)  # flash, I and D (cached)

# The functions that open a cache-off window (spi1_start ... spi1_end) in
# flash_suspend/spi_flash_os_func_app.c. A new window function must be added here; the
# test also fails if a function that calls spi1_start is missing from this list.
ROOTS = ("suspend_setup", "spi1_start", "spi1_end")
if CHIP == "esp32p4":
    ROOTS += ("sfdp_read",)  # the P4's SFDP reads before the switch-on (#2082)
# Code that runs when the flash may be unreadable without opening a window itself: the
# panic vector's wrapped stubs (panic_nest.c). Their only flash edge is the hand-over to the
# stock handler on the first entry (EXEMPT); a fault there re-enters them and resets.
NOFLASH = ("__wrap_xt_unhandled_exception", "__wrap_panicHandler") if CHIP != "esp32p4" else ()
# Code that interrupts a flash operation (#2109): a FreeRTOS tick hook, or an interrupt
# allocated with ESP_INTR_FLAG_IRAM, runs while the flash can't be read (any read, write or
# erase with the cache suspended, and the switch-on of auto-suspend). Everything it reaches
# must be in IRAM/ROM, or behind a check of the cache's hardware state (GUARDED). The clock
# check (#815) ran from flash behind spi_flash_cache_enabled(), which stays set while a flash
# operation has the cache suspended: the fetch faulted and the panic handler after it.
# Tick hooks are also found in the image (the handler of every TICK_REGISTER call); IRAM
# interrupt handlers are listed, as their flags are often a variable.
ISR_ROOTS = (
    "_ZN2cw9tick_hookEv",  # clock_watch.h: the systimer guard (#815)
    "esp_vApplicationTickHook",  # runs the registered tick hooks
    "tick_hook",  # IDF interrupt watchdog
    "usb_serial_jtag_sof_tick_hook",
    "timer_alarm_isr",  # esp_timer (ESP_INTR_FLAG_IRAM)
    "parlio_tx_default_isr",  # the LED output (CONFIG_PARLIO_ISR_IRAM_SAFE)
    "rtc_brownout_isr_handler",
    "suspend_isr",  # the P4's suspend-done counter (#2082), where present
    # Not an interrupt: the wait for an erase (#867) runs with the cache on, but fetched from
    # flash it would pause the erase it waits for. Its tick part is in cw::tick_hook.
    "lm_pause_wait_idle",
)
# Roots an image may lack. The P4 player registers no tick hook of its own (the clock check is
# the C6's) and has no panic wrap (panic_nest.c is C6-only); its suspend-done counter is
# required there.
OPTIONAL_ROOTS = (
    ("suspend_isr",)
    if CHIP != "esp32p4"
    else tuple(r for r in ISR_ROOTS if r not in ("suspend_isr", "timer_alarm_isr"))
)
TICK_REGISTER = ("esp_register_freertos_tick_hook", "esp_register_freertos_tick_hook_for_cpu")
# A flash call that happens only while the cache runs: (function, flash callee) -> the
# upper bits (lui) of the hardware register the guard reads before the call, checked in the
# image. EXTMEM_L1_CACHE_CTRL_REG (0x600C8004): its SHUT_IBUS/SHUT_DBUS bits are set while a
# flash operation has the cache suspended (#1372).
GUARDED = {
    ("_ZN2cw9tick_hookEv", "_ZN2cw4tickEv"): 0x600C8,
}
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

# lm_one_pause.c replaces this vendor function (#867) and was written against this code of it.
# On a mismatch: compare the two again, run the save_freeze board test, then update the hash.
VENDOR_WAIT = "spi_flash_chip_generic_wait_idle"
VENDOR_WAIT_SHA = "a19e0bac5037101a"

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
    ("__wrap_xt_unhandled_exception", "xt_unhandled_exception"),
    ("__wrap_panicHandler", "panicHandler"),
}
# (function, flash callee) -> ("before"|"after", the call that turns the cache off/on).
ORDERED = {
    ("spi_flash_disable_interrupts_caches_and_other_cpu", "spi_flash_op_lock"): (
        "before",
        "spi_flash_disable_cache",
    ),
    # Dual-core (the P4): the other CPU is parked through IPC while this one's cache is on.
    ("spi_flash_disable_interrupts_caches_and_other_cpu", "esp_ipc_call_nonblocking"): (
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


BRANCHES = (
    "beq",
    "bne",
    "blt",
    "bge",
    "bltu",
    "bgeu",
    "beqz",
    "bnez",
    "blez",
    "bgez",
    "bltz",
    "bgtz",
    "bgt",
    "ble",
    "bgtu",
    "bleu",
    "c.beqz",
    "c.bnez",
)
STORES = ("sb", "sh", "sw", "c.sw", "c.swsp")


def _base_reg(ops):
    """The register an annotated load/store/addi forms its address from: the one in
    parentheses (`lw a5,-20(a5)`), else the second operand (`addi a3,a3,-1`)."""
    ops = ops.split("#")[0].replace(" ", "")
    m = re.search(r"\((\w+)\)", ops)
    if m:
        return m.group(1)
    parts = ops.split(",")
    return parts[1] if len(parts) > 1 else None


def _annotation_from_auipc(insns, i, ops):
    """Whether objdump's `# <addr>` on a non-call instruction is a pc-relative address: an
    `auipc` of its base register earlier in the same straight line (the `la` pair). objdump
    pairs an instruction with the last `lui`/`auipc` of that register in address order,
    across jumps and branch targets: after a `lui` on another path (an assert's string,
    #2180) it printed a "flash address" for a plain counter. A `lui` is checked where it
    stands, so only an `auipc` pair needs the annotation."""
    reg = _base_reg(ops)
    if not reg:
        return True  # unparsed: keep the strict reading
    for k in range(i - 1, -1, -1):
        _a, mn, o = insns[k]
        if mn in CALLS or mn in BRANCHES:
            return False  # another path may meet here: no pc-relative pair in this line
        if mn not in STORES and o.split(",")[0].strip() == reg:
            return mn == "auipc"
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
            if mn in CALLS:
                pass  # calls are checked as edges, with ORDERED
            elif _annotation_from_auipc(insns, i, ops):
                flash = True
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


def guarded_ok(fn, insns, callee):
    """A GUARDED edge: the function reads the listed hardware register before the call."""
    hi = GUARDED.get((base(fn), callee))
    if hi is None:
        return False
    kc = _first_call(insns, callee)
    for _a, mn, ops in insns[: kc if kc is not None else 0]:
        m = LUI.match(ops.replace(" ", "")) if mn in ("lui", "c.lui") else None
        if m and int(m.group(1), 0) == hi:
            return True
    return False


def tick_hooks(funcs):
    """The handlers passed to TICK_REGISTER, from the `a0` set up before each call (objdump
    annotates the address), and a problem for each call whose handler it can't tell."""
    hooks, problems = [], []
    for n, (_a, insns) in funcs.items():
        if base(n) in TICK_REGISTER:
            continue  # the wrappers pass their argument on
        for k, (a, mn, ops) in enumerate(insns):
            t = TGT.search(ops) if mn in CALLS else None
            if not (t and t.group(2) in TICK_REGISTER):
                continue
            h = None
            for _pa, _pm, pops in reversed(insns[max(0, k - 12) : k]):
                if pops.replace(" ", "").startswith("a0,"):
                    pt = TGT.search(pops)
                    h = pt.group(2) if pt and not pt.group(3) else None
                    break
            if h is None:
                problems.append(
                    f"{n} registers a tick hook at {a:08x} that this check can't resolve: "
                    "add the handler to ISR_ROOTS"
                )
            elif h not in hooks:
                hooks.append(h)
    return hooks, problems


def callees(insns):
    out = []
    for _a, mn, ops in insns:
        if mn in CALLS:
            t = TGT.search(ops)
            if t:
                out.append((int(t.group(1), 16), t.group(2)))
    return out


def base(n):
    """A function's source name: without GCC's clone suffixes (suspend_setup.constprop.0,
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
    # A root may be in the image only as a GCC clone (suspend_setup.constprop.0): check
    # every function whose source name is a root.
    start = [n for n in funcs if base(n) in ROOTS + NOFLASH + ISR_ROOTS]
    required = ROOTS + NOFLASH + tuple(r for r in ISR_ROOTS if r not in OPTIONAL_ROOTS)
    start += [r for r in required if not any(base(n) == r for n in funcs)]  # missing
    hooks, unresolved = tick_hooks(funcs)
    problems += unresolved
    start += [h for h in hooks if h not in start]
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
                if ordered_ok(n, insns, tn) or guarded_ok(n, insns, tn):
                    continue
                problems.append(
                    f"{name} at {ta:08x}: a call into flash with the cache off, from {path(n)}"
                )
                continue
            parent.setdefault(name, n)
            todo.append(name)
    return problems, seen


def code_sha(addr, insns):
    """A hash of a function's code that doesn't depend on where it was linked."""
    text = "\n".join(
        f"{mn} {re.sub(r'[0-9a-f]{8} <.*', lambda m: hex(int(m.group()[:8], 16) - addr), ops)}"
        for _a, mn, ops in insns
    )
    return hashlib.sha256(text.encode()).hexdigest()[:16]


class CacheOffIram(unittest.TestCase):
    @unittest.skipIf(CHIP != "esp32c6", "lm_one_pause.c is the C6 player's")
    def test_the_vendors_wait_is_the_one_we_replaced(self):
        funcs, _ = disassemble(runfile(os.environ["OBJDUMP"]), runfile(os.environ["ELF"]))
        self.assertIn(VENDOR_WAIT, set(funcs))
        self.assertEqual(code_sha(*funcs[VENDOR_WAIT]), VENDOR_WAIT_SHA)

    def test_nothing_in_flash_while_the_cache_is_off(self):
        funcs, syms = disassemble(runfile(os.environ["OBJDUMP"]), runfile(os.environ["ELF"]))
        problems, seen = check(funcs, syms)
        names = {base(n) for n in funcs}
        for r in ROOTS + NOFLASH + tuple(r for r in ISR_ROOTS if r not in OPTIONAL_ROOTS):
            # (Not assertIn on funcs: its failure message would print every function.)
            self.assertTrue(r in names, f"window function {r} not in the image (renamed? inlined?)")
        self.assertGreater(len(seen), len(ROOTS), "followed no calls: the parser is broken")
        self.assertEqual(problems, [], "\n".join(problems))


@unittest.skipIf(CHIP != "esp32c6", "synthetic C6 addresses: run in cache_off_iram_test")
class Selftest(unittest.TestCase):
    """The checker itself, on synthetic disassembly (no ELF needed)."""

    @staticmethod
    def isr_stubs(skip=()):
        """Empty IRAM functions for the required interrupt roots (the other tests' subject)."""
        out, addr = {}, 0x40810000
        for r in ISR_ROOTS:
            if r not in OPTIONAL_ROOTS and r not in skip:
                out[r] = (addr, [])
                addr += 0x100
        return out

    def window_stubs(self):
        return {
            "spi1_start": (0x40800100, []),
            "spi1_end": (0x40800110, []),
            "suspend_setup": (0x40800200, []),
            "spi_flash_hal_common_command": (0x40801000, []),
            "spi_flash_hal_device_config": (0x40801100, []),
            "spi_flash_chip_generic_suspend_cmd_conf": (0x40801200, []),
            "__wrap_xt_unhandled_exception": (0x40800500, []),
            "__wrap_panicHandler": (0x40800700, []),
        }

    def test_a_tick_hook_into_flash_fails_unless_guarded_by_the_cache_register(self):
        # #2109: the clock check behind spi_flash_cache_enabled() only.
        funcs = {**self.window_stubs(), **self.isr_stubs(skip=("_ZN2cw9tick_hookEv",))}
        funcs["_ZN2cw4tickEv"] = (0x4201B068, [])
        funcs["spi_flash_cache_enabled"] = (0x40800942, [])
        funcs["_ZN2cw9tick_hookEv"] = (
            0x408002D8,
            [
                (0x408002DC, "jal", "40800942 <spi_flash_cache_enabled>"),
                (0x408002EA, "jr", "4201b068 <_ZN2cw4tickEv>"),
            ],
        )
        problems, _ = check(funcs, {})
        self.assertTrue(any("_ZN2cw4tickEv at 4201b068: a call into flash" in p for p in problems))
        # #1372: the bus-shut bits of EXTMEM_L1_CACHE_CTRL read first.
        funcs["_ZN2cw9tick_hookEv"] = (
            0x408002D8,
            [
                (0x408002D8, "lui", "a5,0x600c8"),
                (0x408002DC, "lw", "a5,4(a5)"),
                (0x408002EA, "jr", "4201b068 <_ZN2cw4tickEv>"),
            ],
        )
        problems, _ = check(funcs, {})
        self.assertEqual(problems, [])

    def test_registered_tick_hooks_are_found_and_checked(self):
        funcs = {**self.window_stubs(), **self.isr_stubs()}
        funcs["setup"] = (
            0x42010000,
            [
                (0x42010000, "lui", "a0,0x42020"),
                (0x42010004, "addi", "a0,a0,16 # 42020010 <my_hook>"),
                (0x42010008, "jal", "421cee3c <esp_register_freertos_tick_hook>"),
                (0x4201000C, "mv", "a0,s1"),
                (0x42010010, "jal", "421cee3c <esp_register_freertos_tick_hook>"),
            ],
        )
        funcs["esp_register_freertos_tick_hook"] = (0x421CEE3C, [])
        funcs["my_hook"] = (0x42020010, [])
        problems, seen = check(funcs, {})
        self.assertIn("my_hook", seen)
        self.assertTrue(any("my_hook at 42020010: runs with the cache off" in p for p in problems))
        self.assertTrue(any("can't resolve" in p for p in problems))

    def test_catches_a_flash_call_a_flash_constant_and_a_flash_root(self):
        funcs = {
            "spi1_start": (0x40800100, []),
            "spi1_end": (0x42005000, []),
            "suspend_setup": (
                0x40800200,
                [(0x40800200, "lui", "a5,0x421e0"), (0x40800204, "jal", "42001000 <helper>")],
            ),
            "spi_flash_hal_common_command": (0x40801000, []),
            "spi_flash_hal_device_config": (0x40801100, []),
            "spi_flash_chip_generic_suspend_cmd_conf": (0x40801200, []),
            "helper": (0x42001000, []),
            "sneaky": (0x40802000, [(0x40802000, "jal", "408004d0 <spi1_start>")]),
            "__wrap_xt_unhandled_exception": (
                0x40800500,
                [(0x40800500, "jal", "42004000 <esp_restart>")],
            ),
            "esp_restart": (0x42004000, []),
            "__wrap_panicHandler": (0x40800700, []),
            **self.isr_stubs(),
        }
        problems, _ = check(funcs, {})
        text = "\n".join(problems)
        self.assertIn(
            "helper at 42001000: a call into flash with the cache off, from suspend_setup", text
        )
        self.assertIn("suspend_setup: forms a flash address", text)
        self.assertIn("spi1_end at 42005000", text)
        self.assertIn("sneaky calls spi1_start but is not in ROOTS", text)
        self.assertIn("esp_restart at 42004000: a call into flash", text)

    def test_objdump_pairing_across_paths_is_not_a_flash_address(self):
        # bootloader_flash_execute_command_common in #2180's image: a3 holds an assert's
        # string only on the path into __assert_func; on the other, the caller's dummy
        # count. objdump still annotates the count's `addi` with the string's address.
        insns = [
            (0x408006E2, "lui", "a3,0x421cd"),
            (0x408006EA, "addi", "a3,a3,12 # 421cd00c <_lm_rodata_pinned_end+0xa538>"),
            (0x408006F2, "li", "a1,812"),
            (0x408006F6, "jal", "40813fc0 <__assert_func>"),
            (0x408006F8, "lui", "s0,0x60003"),
            (0x408007A0, "add", "a3,a3,a5"),
            (0x408007B6, "beqz", "a3,408007c8 <f+0x126>"),
            (0x408007B8, "lw", "a5,28(s0)"),
            (0x408007BA, "addi", "a3,a3,-1 # 421ccfff <_lm_rodata_pinned_end+0xa52b>"),
            (0x408007BC, "andi", "a3,a3,63"),
        ]
        self.assertEqual(flash_refs(insns, 0x408006A2, 0x40800800), [])

    def test_a_pc_relative_flash_address_is_caught(self):
        insns = [
            (0x40800300, "auipc", "a0,0x1a00"),
            (0x40800304, "addi", "a0,a0,-16 # 422002f0 <some_rodata>"),
            (0x40800308, "lw", "a1,0(a0)"),
        ]
        self.assertEqual(
            flash_refs(insns, 0x40800300, 0x40800310),
            ["40800304: addi a0,a0,-16 # 422002f0 <some_rodata>"],
        )

    def test_rom_and_iram_calls_pass(self):
        funcs = {
            "spi1_start": (0x40800100, []),
            "spi1_end": (0x40800110, []),
            "suspend_setup": (0x40800200, [(0x40800200, "jal", "400004a8 <memset>")]),
            "spi_flash_hal_common_command": (0x40801000, []),
            "spi_flash_hal_device_config": (0x40801100, []),
            "spi_flash_chip_generic_suspend_cmd_conf": (0x40801200, []),
            # The stock stubs hand over to the flash handler: exempt, not followed.
            "__wrap_xt_unhandled_exception": (
                0x40800500,
                [(0x40800500, "jal", "40800600 <xt_unhandled_exception>")],
            ),
            "xt_unhandled_exception": (
                0x40800600,
                [(0x40800600, "jal", "42003000 <panic_handler>")],
            ),
            "__wrap_panicHandler": (0x40800700, [(0x40800700, "jal", "40800800 <panicHandler>")]),
            "panicHandler": (0x40800800, [(0x40800800, "jal", "42003000 <panic_handler>")]),
            **self.isr_stubs(),
        }
        problems, _ = check(funcs, {})
        self.assertEqual(problems, [])


if __name__ == "__main__":
    unittest.main()
