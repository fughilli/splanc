"""Gate: the per-frame render path stays pinned at the start of .flash.text.

ld/esp32c6_iram_to_flash.txt's `flash-first:` rules put the frame's code at fixed addresses
so unrelated app code can't shift it through the flash cache (#311, #366 and #1173 each moved
fx_bench's sweep16 by a constant 5-9 k cycles per frame with nothing changed on the frame
path). This checks the rules still cover the frame: every flash function a pinned function
calls directly must itself sit in the pinned block, unless it is listed as off the per-frame
path in COLD below (error/panic paths, effect loading, periodic diagnostics). A new per-frame
callee fails here until it is pinned (or listed, with why). Calls include far calls
(auipc + jalr), which LLVM emits to `.text.unlikely.*` copies and distant callees.

The frame's read-only tables too: every jump table or lookup table a pinned function indexes
must sit in the pinned head of .flash.rodata (before `_lm_rodata_pinned_end`), not with link
order. Strings and panic Locations are not tables, and data that only feeds a COLD call (a
log format) is skipped. So a frame that reads anything placed by the rest of the image fails
here, before hardware (docs/design/flash-auto-suspend.md, "Layout-independent lock").
"""

import fnmatch
import os
import re
import subprocess
import sys

# Called from pinned frame code, but not every frame (or not on a plain effect's frame).
COLD = [
    r"panic",
    r"_fail",
    r"expect_failed",
    r"unwrap_failed",
    r"fmt",
    r"Formatter",  # errors
    r"^_Z3Logv$",
    r"Print6printf",
    r"^lm_perf_",
    r"heap_caps_",
    r"esp_get_.*free_heap",
    r"esp_execute_shared_stack_function",  # periodic [ft]/[stack] diagnostics
    r"identify_blink_frame",  # identify mode only
    r"^lm_sched_wake_ms$",  # idle passes only (no effect frame rendered): the sleep's cap
    r"rebuild_(room|topo)",
    r"fx_push_graph",
    r"bind_arena_src",
    r"fx_memo_rebind",
    r"fx_latch_crossfade",
    r"fx_update_catchup",
    r"tex_store",
    r"Module5parse",
    r"copy_within",
    r"partition_point",  # effect (re)load, texture upload
    r"fill_frame_imu",
    r"imu_export",  # sensor effects only
    r"FpsController(5reset|8set_leds|11set_wire_us)",  # on a config change
    r"lm_fps_(set_reserve|reserved)",
    r"^lm_fps_telemetry$",  # once a second, where the [ft] window closes (#1424)
    r"^_ZNK5lm_tm9Telemetry6totalsEv$",  # once a second, the [ft] line's since-boot totals (#1424)
    r"lm_pattern_color",
    r"lm_counting_(color|channel|color_order)$",
    r"ws2812_reconfigure",
    r"ensure_unit",
    r"drop_unit",
    r"park_low",  # output reconfigure
    r"lm_mesh_on_tick_stack",
    r"Morph7advance",
    r"Rules5rules",  # mesh/morph: own paths
    # Far calls (auipc + jalr), checked since the general frame-lock fix: each runs only when
    # the effect or the device uses the feature, never on a plain effect's frame.
    r"ledmapper_osc",
    r"from_utf8",
    r"trim_matches",
    r"starts_with",
    r"FnMut",  # OSC input (lm_osc_drain)
    r"osc_bind_deck",
    r"slice3cmp",  # OSC targets
    r"ledmapper_view",
    r"client_arm",
    r"apply_set_(effect|uniforms)",
    r"note_xf_toward",
    r"start_xf_ramp",
    r"set_crossfade",
    r"power_ffi7request",  # schedule / loop steps (sched_apply_frame acts on a due step only)
    r"uniform_pool(10entry_name|11out_publish|11publish_new|13dynamic_value)",
    r"fx_set_uniform",
    r"sensor_ffi8snapshot",
    r"to_euler",
    r"memchr",  # bound or published uniforms (uniform_pool: an effect with bindings)
    r"ledmapper_clock",
    r"clock_ffi8mono_now",  # clock-bound uniforms (pool_refresh, once a second)
    r"ApplyQueue",  # a queued apply_at only
    r"xf_key",  # a crossfade only
    r"fx_clear",  # power off only
    r"IntoIter",  # Vm::each_shared_word: the mesh shared-state writer
    r"^esp_log$",  # driver error logs (parlio_tx_unit_transmit)
    r"dbg15led_elem_ranges",  # the FX debugger
    r"^lm_power_target$",  # after a pause only: a frame of over 100 ms (long_frame.h)
    r"^lm_incident_capture$",  # an effect that leaves LEDs without a colour, once per load
]


def symbols(objdump, elf):
    out = subprocess.run([objdump, "-t", elf], capture_output=True, text=True, check=True).stdout
    syms = {}
    for line in out.splitlines():
        # Rust functions another crate calls (fx_vm's, from the player FFI) are `.hidden`
        # globals: one more column, before the name.
        f = [x for x in line.split() if x != ".hidden"]
        if len(f) >= 6 and f[-3] == ".flash.text" and "F" in f[1:-3]:
            syms[f[-1]] = (int(f[0], 16), int(f[-2], 16))
    return syms


def calls(objdump, elf):
    out = subprocess.run(
        [objdump, "-d", "--no-show-raw-insn", "-j", ".flash.text", elf],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    g, cur = {}, None
    for line in out.splitlines():
        m = re.match(r"^[0-9a-f]+ <(.+)>:", line)
        if m:
            cur = m.group(1)
            continue
        m = re.search(r"\s(?:jalr|jal|j|call|tail)\s.*?<([^>+]+)(?:\+0x[0-9a-f]+)?>", line)
        if m and cur:
            g.setdefault(cur, set()).add(m.group(1))
    return g


def iram_globs(rules_text):
    globs = []
    for line in rules_text.splitlines():
        if line.startswith("iram:"):
            globs += [
                p[len(".text.") :] for p in line.split(":", 1)[1].split() if p.startswith(".text.")
            ]
    return globs


def iram_calls(objdump, elf, globs):
    """{iram function: flash callees} for the functions the `iram:` rules pin (the per-LED shade
    entry), including tail calls (`jr`): lm_fx_shade hands a two-deck frame to fx_shade_decks
    with one, which the flash-only call graph above never saw."""
    out = subprocess.run(
        [objdump, "-d", "--no-show-raw-insn", "-j", ".iram0.text", elf],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    g, cur = {}, None
    for line in out.splitlines():
        m = re.match(r"^[0-9a-f]+ <(.+)>:", line)
        if m:
            cur = m.group(1) if any(fnmatch.fnmatchcase(m.group(1), x) for x in globs) else None
            continue
        m = re.search(r"\s(?:jalr|jal|jr|j|call|tail)\s.*?<([^>+]+)(?:\+0x[0-9a-f]+)?>", line)
        if m and cur:
            g.setdefault(cur, set()).add(m.group(1))
    return g


def section(objdump, elf, name):
    """(address, bytes) of an ELF section."""
    out = subprocess.run(
        [objdump, "-s", "-j", name, elf], capture_output=True, text=True, check=True
    ).stdout
    base, data = None, bytearray()
    for line in out.splitlines():
        m = re.match(r"^ ([0-9a-f]{8}) ((?:[0-9a-f]{2,8} ){1,4})", line)
        if m:
            if base is None:
                base = int(m.group(1), 16)
            data += bytes.fromhex(m.group(2).replace(" ", ""))
    return base, bytes(data)


def symbol(objdump, elf, name):
    out = subprocess.run([objdump, "-t", elf], capture_output=True, text=True, check=True).stdout
    for line in out.splitlines():
        f = line.split()
        if f and f[-1] == name:
            return int(f[0], 16)
    return None


def disasm(objdump, elf, start, end):
    return subprocess.run(
        [
            objdump,
            "-d",
            "--no-show-raw-insn",
            f"--start-address={start:#x}",
            f"--stop-address={end:#x}",
            "-j",
            ".flash.text",
            elf,
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout


# Calls that never come back: what follows one in the listing isn't reached from it.
NORETURN = re.compile(r"panic|_fail|expect_failed|unwrap_failed|abort|assert_func|_Unwind_Resume")
CALLER_SAVED = {"ra", *(f"t{i}" for i in range(7)), *(f"a{i}" for i in range(8))}
LOADS = {"lb", "lbu", "lh", "lhu", "lw", "flw"}
STORES = {"sb", "sh", "sw", "fsw"}


def functions(text):
    """[(name, [(address, mnemonic, [operand], target name or None)])] of an objdump listing.
    objdump's `# <address>` notes are dropped (see resolve()), except a far call's target when
    the auipc it belongs to is the instruction right before it."""
    fns = []
    for line in text.splitlines():
        m = re.match(r"^[0-9a-f]+ <([^>+]+)(?:\+0x[0-9a-f]+)?>:", line)
        if m:
            fns.append((m.group(1), []))
            continue
        m = re.match(r"^\s*([0-9a-f]+):\s+(\S+)\s*(.*)$", line)
        if m and fns:
            insns, op = fns[-1][1], m.group(2)
            ops, _, note = m.group(3).partition("#")
            if op in ("jalr", "jr") and insns and insns[-1][1] == "auipc":
                if f"({insns[-1][2][0]})" in ops:
                    ops += re.sub(r"^\s*[0-9a-f]+", "", note)
            sym = re.search(r"<([^>+]+)", ops)
            ops = [o.strip() for o in re.sub(r"<.*?>", "", ops).split(",") if o.strip()]
            insns.append((int(m.group(1), 16), op, ops, sym and sym.group(1)))
    return fns


def number(s):
    try:
        return int(s, 0)
    except ValueError:
        return None


def step(insn, regs):
    """Run one instruction over `regs` ({register: upper address halves it may hold}) in place.
    Returns the addresses it forms: a lui/auipc half plus the low half in an addi or a load."""
    addr, op, ops, _ = insn
    if op in ("lui", "auipc"):
        page = (number(ops[1]) & 0xFFFFF) << 12
        regs[ops[0]] = frozenset({(page + (addr if op == "auipc" else 0)) & 0xFFFFFFFF})
        return set()
    if op in ("jal", "jalr", "call"):
        for r in CALLER_SAVED:
            regs.pop(r, None)
        return set()
    if op in STORES or op[0] in "bj" or op in ("ret", "tail") or not ops:
        return set()
    refs, out = set(), None
    if op == "addi" and len(ops) == 3:
        refs = {(p + number(ops[2])) & 0xFFFFFFFF for p in regs.get(ops[1], ())}
    elif op in LOADS:
        m = re.match(r"(-?\w+)\((\w+)\)", ops[1])
        if m:
            refs = {(p + number(m.group(1))) & 0xFFFFFFFF for p in regs.get(m.group(2), ())}
    elif op == "mv":
        out = regs.get(ops[1])
    elif op == "add":  # upper half + index: the low half follows in the load
        out = regs.get(ops[1], frozenset()) | regs.get(ops[2], frozenset())
    regs.pop(ops[0], None)
    if out:
        regs[ops[0]] = out
    return refs


def successors(insns, i, at, tables):
    """Indices of the instructions that can run after insns[i]."""
    _, op, ops, sym = insns[i]
    after = [i + 1] if i + 1 < len(insns) else []
    if op in ("ret", "tail"):
        return []
    if op == "jr":
        return [] if sym else tables  # a far tail call leaves the function
    if op == "j":
        t = number("0x" + ops[-1])
        return [at[t]] if t in at else []
    if op in ("jal", "jalr", "call"):
        return [] if sym and NORETURN.search(sym) else after
    if op[0] == "b":
        t = number("0x" + ops[-1])
        return after + ([at[t]] if t in at else [])
    return after


def resolve(insns, rodata):
    """[addresses formed] per instruction, along the function's own control flow.

    objdump's `# <address>` note can't stand in for this. It reads the listing top to bottom and
    adds an instruction's immediate to the last lui/auipc written to that register, wherever that
    was: a loop counter's `addi a2,a2,1` gets an address from a lui on a path that never reaches
    it. Whether such a made-up address lands on table-like bytes depends on the layout of the
    whole image. It also leaves real ones out (no note on a compressed load)."""
    base, data = rodata
    at = {x[0]: i for i, x in enumerate(insns)}
    tables = []
    while True:
        # Which instructions have a known way in; the rest (the function's entry aside) can only
        # be the target of a jump through a register.
        ways = {k for i in range(len(insns)) for k in successors(insns, i, at, [])}
        jumps = sorted(set(tables) | {i for i in range(1, len(insns)) if i not in ways})
        states, refs, todo = {0: {}}, [set() for _ in insns], [0] if insns else []
        while todo:
            i = todo.pop()
            regs = dict(states[i])
            refs[i] = step(insns[i], regs)
            for k in successors(insns, i, at, jumps):
                old = states.get(k)
                new = dict(old or {})
                for r, v in regs.items():
                    new[r] = new.get(r, frozenset()) | v
                if old is None or new != old:
                    states[k] = new
                    todo.append(k)
        # The jump tables found so far name more ways in; look again until none is new.
        found = set(tables)
        for a in set().union(*refs) if refs else ():
            o = a - base
            while 0 <= o <= len(data) - 4:
                t = int.from_bytes(data[o : o + 4], "little")
                if t not in at:
                    break
                found.add(at[t])
                o += 4
        if found == set(tables):
            return refs
        tables = sorted(found)


def data_refs(text, rodata, cold):
    """{function: {rodata address}} for each address a listed function forms, except one that
    only feeds a call to a COLD function (a panic's Location, a log format)."""
    refs = {}
    for name, insns in functions(text):
        pend = set()
        for (_, op, _, sym), formed in zip(insns, resolve(insns, rodata)):
            if op in ("jal", "jalr", "call", "tail") or (op == "jr" and sym):
                if not (sym and cold.search(sym)):
                    refs.setdefault(name, set()).update(pend)
                pend = set()
            elif op in ("ret", "jr") or op[0] in "bj":
                refs.setdefault(name, set()).update(pend | formed)
                pend = set()
            else:
                pend |= formed
        refs.setdefault(name, set()).update(pend)
    return refs


def stray_tables(text, rodata, ro_end, block, cold):
    """{rodata address: function} for tables a pinned function reads past the pinned head."""
    bad = {}
    for fn, addrs in data_refs(text, rodata, cold).items():
        if fn not in block or cold.search(fn):
            continue
        for a in sorted(addrs):
            if ro_end <= a < rodata[0] + len(rodata[1]) and is_table(rodata, a):
                bad.setdefault(a, fn)
    return bad


def is_table(rodata, addr):
    """Data the frame indexes (a jump table, a LUT), not a string or a panic Location."""
    base, data = rodata
    o = addr - base
    head = data[o : o + 64]
    if not head or head[0] == 0:
        return False  # an empty string / a zero-length slice's dangling pointer
    nul = head.find(0)
    text = head[: nul if nul > 0 else 16]
    if all(32 <= c < 127 or c in (9, 10, 13) for c in text):
        return False  # a string (log text, a name; Rust's are not NUL-terminated)
    if len(head) >= 12:
        w0, w1, w2 = (int.from_bytes(head[i : i + 4], "little") for i in (0, 4, 8))
        if base <= w0 < base + len(data) and w1 < 4096 and 0 < w2 < 1_000_000:
            return False  # core::panic::Location { file, line, col }
    return True


def pin_globs(rules_text):
    globs = []
    for line in rules_text.splitlines():
        if line.startswith("flash-first:"):
            globs += [
                p[len(".text.") :] for p in line.split(":", 1)[1].split() if p.startswith(".text.")
            ]
    return globs


# The header line in ld/esp32c6_iram_to_flash.txt that opens main.cpp's own frame code: the
# `flash-first:` lines after it must be the block's last. main.cpp grows in most firmware PRs,
# and anything pinned behind its frame code moved with it: #1638 and #1649 grew render_task by
# 238 B, which moved the group path's fx_vm functions and fx_bench_groups' G2 rose ~7%.
MAIN_GROUP = "# --- main.cpp's own frame code, LAST"


def main_group_globs(rules_text):
    """The pin globs after MAIN_GROUP (None if the header is missing)."""
    i = rules_text.find(MAIN_GROUP)
    if i < 0:
        return None
    return pin_globs(rules_text[i:])


def main_group_last(syms, block, rules_text):
    """Pinned functions outside main.cpp's group that sit after its first function: each moves
    whenever main.cpp's frame code grows. Returns {name: why}."""
    globs = main_group_globs(rules_text)
    if globs is None:
        return {"(rules)": f"missing the {MAIN_GROUP!r} header in ld/esp32c6_iram_to_flash.txt"}
    group = {n for n in block if any(fnmatch.fnmatchcase(n, g) for g in globs)}
    if not group:
        return {"(rules)": "main.cpp's group pins nothing (render_task renamed?)"}
    first = min(syms[n][0] for n in group)
    return {
        n: f"pinned after main.cpp's frame code (starts {first:#x}): move its rule above the group"
        for n in block - group
        if syms[n][0] >= first
    }


# The per-LED shade loop (main.cpp shade_leds): its own function, pinned outside main.cpp's group.
# Inlined into render_task, the lines that run once per LED moved with every change to the code
# ahead of render_task: #2633's +94 B in cache_lock.h moved them 98 B and fx_bench_groups'
# grp_helper rose ~16 % locked with nothing changed on the group path.
SHADE_LOOP = "_ZL10shade_leds"
SHADE_ENTRY = "lm_fx_shade"


def shade_loop_pinned(syms, block, g, rules_text):
    """{name: why} for a shade loop that is missing, unpinned, in main.cpp's group, or inlined
    back into a function of that group (which then calls lm_fx_shade itself)."""
    loop = [n for n in syms if n.startswith(SHADE_LOOP)]
    bad = {
        n: "not in the pinned block: pin it in ld/esp32c6_iram_to_flash.txt"
        for n in loop
        if n not in block
    }
    if not loop:
        bad[SHADE_LOOP] = "missing: the per-LED loop was inlined or renamed (keep it noinline)"
    globs = main_group_globs(rules_text) or []
    group = {n for n in block if any(fnmatch.fnmatchcase(n, x) for x in globs)}
    for n in loop:
        if n in group:
            bad[n] = "pinned in main.cpp's group: it moves whenever that code grows"
    for n in sorted(group):
        if SHADE_ENTRY in g.get(n, ()):
            bad[n] = (
                f"calls {SHADE_ENTRY} itself: the per-LED loop is back in main.cpp's frame code"
            )
    return bad


def check(objdump, elf, rules_text):
    syms = symbols(objdump, elf)
    globs = pin_globs(rules_text)
    start = min(a for a, _ in syms.values())
    pinned = {n for n in syms if any(fnmatch.fnmatchcase(n, g) for g in globs)}
    # The block: pinned functions in the first 128 KB of .flash.text (a glob can also match
    # a cold `.text.unlikely.*` copy the linker places elsewhere; that one isn't the block).
    block = {n for n in pinned if syms[n][0] < start + 0x20000}
    end = max(syms[n][0] + syms[n][1] for n in block)
    cold = re.compile("|".join(COLD))
    g = calls(objdump, elf)
    bad = main_group_last(syms, block, rules_text)
    bad.update(shade_loop_pinned(syms, block, g, rules_text))
    for n in sorted(block):
        for c in g.get(n, ()):
            if c in syms and syms[c][0] >= end and not cold.search(c):
                bad.setdefault(c, n)
    # ...and the flash functions the IRAM shade entry calls per LED (the two-deck frame's
    # fx_shade_decks, a tail call from lm_fx_shade): #1568 moved it 4.7 KB with nothing changed
    # on that path and relock_force's two-deck frame cost +31 %.
    for n, cs in iram_calls(objdump, elf, iram_globs(rules_text)).items():
        for c in cs:
            if c in syms and syms[c][0] >= end and not cold.search(c):
                bad.setdefault(c, n)
    # The whole fx_vm crate (the interpreter, the memo, group imports) is frame code: none of it
    # may sit past the block. LLVM emits some of it as `.text.unlikely.*`, which a `.text.*`
    # pin misses, and its far calls (auipc + jalr) are not in `g` above: #1160 moved
    # link::live_word, the per-LED path of a group import in a helper, and fx_bench_groups'
    # G2 rose ~9% with nothing changed on that path.
    for n in sorted(syms):
        if n.startswith("_ZN15ledmapper_fx_vm") and syms[n][0] >= end and not cold.search(n):
            bad.setdefault(n, "(fx_vm crate)")
    # The frame's read-only tables too: a jump table or LUT a pinned function indexes must lie
    # in the pinned head of .flash.rodata (`rodata-first:` rules, up to _lm_rodata_pinned_end).
    # Left to link order, any app change moves it through the flash cache's sets.
    rodata = section(objdump, elf, ".flash.rodata")
    ro_end = symbol(objdump, elf, "_lm_rodata_pinned_end")
    if ro_end is None:
        bad["_lm_rodata_pinned_end"] = (
            "(missing: ld/iram_to_flash.py emits it after the rodata pins)"
        )
        return bad, end
    text = disasm(objdump, elf, start, end)
    for a, fn in stray_tables(text, rodata, ro_end, block, cold).items():
        bad.setdefault(f"rodata {a:#x}", fn)
    return bad, end


def main():
    from python.runfiles import runfiles

    r = runfiles.Create()
    elf = r.Rlocation(os.environ["ELF"])
    objdump = r.Rlocation(os.environ["OBJDUMP"])
    rules = open(r.Rlocation(os.environ["RULES"])).read()
    bad, end = check(objdump, elf, rules)
    if bad:
        print(
            f"per-frame callees outside the pinned block (ends {end:#x}); pin them in "
            "ld/esp32c6_iram_to_flash.txt (flash-first:) or list them in COLD with why:"
        )
        for c, frm in sorted(bad.items()):
            print(f"  {c}   <- {frm}")
        sys.exit(1)
    print(f"frame path pinned: block ends {end:#x}")


if __name__ == "__main__":
    main()
