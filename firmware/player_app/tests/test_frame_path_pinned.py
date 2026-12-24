"""Gate: the per-frame render path stays pinned at the start of .flash.text.

ld/esp32c6_iram_to_flash.txt's `flash-first:` rules put the frame's code at fixed addresses
so unrelated app code can't shift it through the flash cache (#311, #366 and #1173 each moved
fx_bench's sweep16 by a constant 5-9 k cycles per frame with nothing changed on the frame
path). This checks the rules still cover the frame: every flash function a pinned function
calls directly must itself sit in the pinned block, unless it is listed as off the per-frame
path in COLD below (error/panic paths, effect loading, periodic diagnostics). A new per-frame
callee fails here until it is pinned (or listed, with why).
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
        m = re.search(r"\s(?:jal|j|call|tail)\s.*?<([^>+]+)(?:\+0x[0-9a-f]+)?>", line)
        if m and cur:
            g.setdefault(cur, set()).add(m.group(1))
    return g


def pin_globs(rules_text):
    globs = []
    for line in rules_text.splitlines():
        if line.startswith("flash-first:"):
            globs += [
                p[len(".text.") :] for p in line.split(":", 1)[1].split() if p.startswith(".text.")
            ]
    return globs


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
    bad = {}
    for n in sorted(block):
        for c in g.get(n, ()):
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
