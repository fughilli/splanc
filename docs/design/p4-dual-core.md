# FX engine on the ESP32-P4: both HP cores, and the rest of the chip

Status: implemented. Engine: `firmware/fx_vm/src/smp.rs` and `lanes.rs`
(`run_shade_lanes_ro`). Player: `firmware/player_app/fx_smp.rs` and the render loop in
`main.cpp`. Bench: `firmware/fx_perf_bench` (`fx_periph_bench_esp32p4`, `periph_*`). The
toolchain fix is #923, on main. Measured on an ESP32-P4 rev 3.2 at
400 MHz, stacked on the lane executor, PIE and lane state-write work in
[p4-pie-simd.md](p4-pie-simd.md) (#909, #912, #922).

The rule is unchanged: the P4 gives the same RGB as the host and the C6, bit for bit.

## 1. Results

What was measured, per candidate. Gains are over the #922 player (lanes, PIE and lane state
writes, one core). "Frame" means a whole 1024-LED frame: update, shade, colour correction and wire
encode.

| candidate | measured | verdict |
|---|---|---|
| **Second HP core** (split `shade()`) | shade ×2.02 median on the 198 of 234 effects that qualify; the other 36 run as before (×1.00). Whole frame ×1.72 (geomean, all effects). 234/234 digests equal the host. | **Shipped** |
| **`-Os` for the P4's C/C++** (toolchain bug) | `cc_apply` 109 → 29 cycles/LED, PARLIO wire encode 252 → 62 cycles/LED, identical wire bytes. Output was 18% of a frame (median). Whole frame ×1.17. | **Shipped** |
| Both together | whole frame ×2.02 geomean, ×2.20 median. Plasma 5.5 → 2.5 ms, noise 7.0 → 3.3 ms, cylinder 3.5 → 1.5 ms per frame. | |
| Hardware FPU | Already in use: the image has 300 `fadd.s`, 444 `fmul.s`, 56 `fdiv.s` and no soft-float calls. `fsqrt.s` would change results (the VM's `sqrtf` is a fixed Newton sequence that the host and the C6 also run), so it stays out. | No change |
| Memory placement (TCM, IRAM, L2MEM, PSRAM) | All render data is already in L2MEM, which is cached by L1. The two cores share one L2 and still scale ×2.02, so `shade()` is compute-bound. TCM is 8 KB, too small for the VM loop plus its state. | No change |
| LP RISC-V core | No FPU, no PIE, much slower clock. The per-frame housekeeping it could take (`update()`, link polling) is small next to `shade()`, except for particle effects, which need the full VM. | Not worth it |
| PARLIO + BitScrambler encode | After `-Os` the CPU encode is 62 cycles/LED (0.16 ms per 1024-LED frame, under 2% of the median frame), and it already runs in its own transmit task. | Not now |
| CORDIC | The P4 has none (`soc_caps.h`). | n/a |
| JPEG, H.264, ISP | These decode images and video into textures. They don't make `shade()` faster; they matter only for texture streaming. | n/a for render speed |
| PPA | Covered in [p4-pie-simd.md](p4-pie-simd.md) §6 (blend not bit-exact; fill slower at LED sizes). | — |

**Since these measurements (rebased 2026-12-25).** `-Os` is on main (#923), so only the
second core is still to gain. Low-brightness dithering (#977) added a pass that runs on
one core, `pdm::quantize`: about 35 instructions per channel in the P4 image, so roughly
100–150 cycles/LED (estimated from the disassembly, not measured). The split itself covers
the new 16-bit frame and the straight-line default layout. The ×2 on `shade()` doesn't
depend on either change; on the averages above (2059 → 1182 cycles/LED) the whole frame
comes to about ×1.6 instead of ×1.7. The device numbers have not been re-measured.

## 2. Two cores, one frame

`shade()` runs once per LED, and for most effects each LED is independent. The frame is
cut into 16-LED chunks, the lane width from [p4-pie-simd.md](p4-pie-simd.md). Each core
takes the next chunk from an atomic counter until none are left. The render task stays
on core 0. A worker task, pinned to core 1 at the render priority, is woken once per
frame and signals when it runs out of chunks. Waking it and getting the signal back
costs about 4,700 cycles (12 µs) per frame.

**Which effects qualify.** Both cores read the same deck VM, so the program must not
write anything a later LED can see. `smp::shade_parallel_safe` walks every path from
the shade entry (branches, the memo-cache branch and calls). It rejects the program if
any reachable op writes state or a buffer, paints a texture, steps a phase or touches
I2C. On anything it can't decode it answers "no", so a wrong answer can only cost
speed, never correctness. 198 of the 234 bench effects qualify. The others (flood fill,
state machines, trails) run on one core exactly as before.

**Why the result is bit-exact.** Each LED's colour depends only on the program, the
frame and that LED, never on which core shaded it or in what order:

- Per-frame work (`prep_frame`: the hoisted invariants and the memo-cache stamp) runs
  once on core 0 before the split.
- The lanes path then takes `&Vm` (`run_shade_lanes_ro`), with per-core scratch and
  a per-core copy of what the lanes learned about the program (`LaneW`: its write set
  and the switch to the SIMT executor). On one core that lives in the VM, as before.
  A qualifying program has no writes; if a batch ever tried one, the pass would bail
  and commit nothing.
- A chunk that leaves lanes falls back to the scalar VM, which needs `&mut Vm`. Each
  core does that on its own copy of the deck VM, taken once per frame.
- The per-LED memo cache had one global "active" binding, which two cores would fight
  over. It is now one slot per core.

**Where it is switched off.** The player splits a frame only when every live deck
qualifies and lanes are on. It does not split in the full-perf benchmark mode, and a
crossfade between a qualifying and a non-qualifying deck runs on one core. A status
line, `[smp] fx smp=1 frames split=… one=…`, is logged every 10 s.

**Load on core 1.** The Arduino loop task, which runs the C6 link, also lives on core 1
at a lower priority. The worker only runs while a frame is shading and blocks between
frames, and frames now finish in about half the time, so the loop task gets more idle
time than before. The one exception is an effect too slow for its frame period, which
keeps both cores busy. Even then, the loop task gets core 1 during update, colour
correction and encode.

**Stack.** The core-1 worker's stack peaked at 2,704 bytes across the whole bench, which
runs the same lanes and scalar-fallback path. The player gives it 6,144.

## 3. The `-Os` bug

The esp32c6 and esp32c3 cc toolchains got `-Os` in `embedded-toolchain-os.patch`, and
their Arduino cores got it in `embedded-firmware-os.patch`. The esp32p4 toolchain and
the P4 Arduino core were added later and missed both. As a result, every C and C++ file
in the P4 image compiled at `-O0`: the render loop, `cc_apply`, the PARLIO encode, the
link transport and the Arduino core.

#923 added the same `-Os` to both. Rust code was not affected, since it has its own `opt-level`.

## 4. Bench

`fx_periph_bench_esp32p4` runs every corpus effect twice: on core 0 alone, then on both
cores. It checks that both runs give the same per-frame digest, and the host test
`periph_digest_test` checks the same digests on the host. They also equal the
`fx_simd_bench` digests from #909, so host = P4 one core = P4 two cores. The bench also
times a copy of the player's `cc_apply` and wire encode, and the worker's wake-up round
trip.

Two lessons from bringing it up:

- When L2MEM runs short, a task stack allocated from the heap can land in LP SRAM, and
  PIE's vector loads fault there. The bench now uses static stacks, as the player
  already did.
- `Some(vm.clone())` builds the 8 KB VM on the stack first. Both the bench and the
  player copy it in place instead.

## 5. Not yet done

- An LED-backed run of the player's dual-core path. The bench covers the engine on the
  device, and `shade_smp_test` covers the player's split on the host, including
  crossfades, the memo cache and stateful effects. The board used here had no map, so
  its render loop never shaded. The `LM_FXDG` test image now digests split frames too, in LED
  order, so its check against the host (p4-pie-simd.md) covers this path once it is run.
  The player did boot cleanly with the worker running.
