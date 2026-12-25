# FX engine on the ESP32-P4: the lane executor and PIE SIMD

Status: implemented. The engine and the bench are in `firmware/fx_vm/src/lanes.rs`,
`firmware/fx_vm/pie/pie_kernels.S` and `firmware/fx_perf_bench` (`fx_simd_bench_esp32p4`).
The player switches over in a follow-up change (`lm_fx_shade_batch`). Measured on an
ESP32-P4 rev 3.2 at 400 MHz.

This is the "PIE tier" from [p4-c6-split.md](p4-c6-split.md) §3.4 and the P4 survey in
[fx-gpu-lowering.md](fx-gpu-lowering.md) §9. The rule from those docs is unchanged: the P4
must give the same RGB as the host and the C6, bit for bit.

## 1. Profile: where the P4's time goes

The bench renders the full fx_perf_bench corpus (234 effects: the 13 study effects, 209
agent-written effects, the 8 fx_bench calibration programs and the user's 4 effects) on a
1024-LED helix (the calibration programs use their own linear map). Each effect renders 5
frames. The first frame is not timed because it warms the memo cache. Numbers are CPU
cycles at 400 MHz.

| stage | cycles per LED | notes |
|---|---|---|
| `shade()` on the scalar VM | **7852** (all-effect mean) | 873 (solid) to 39723 |
| output: colour-correction LUT + brightness (`cc_apply`) | 25 | |
| crossfade blend, linear RGB (`keypoint::blend_rgb8`) | 186 | only while two decks are live |
| crossfade blend, HSV | 5746 | as costly as a whole effect; see §6 |
| `update()` (per frame, not per LED) | 88 to 207k per frame | negligible except for particle-style effects |

`shade()` takes almost all of the time. Inside it, the interpreter's per-instruction
dispatch costs as much as the arithmetic: each op is a decode, a jump table, a stack
access and a bounds check, done for every LED. The P4 has PIE, a 128-bit SIMD unit
with 8 vector registers that does integer work only (8/16/32-bit lanes). PIE can't help
the f32 maths, which is most of an effect, and it can't do the 32×32→64 multiply that
`MulFix` needs. So the main gain has to come from paying the dispatch once for many LEDs.

## 2. Design

**Lane executor (`fx_vm::lanes`).** `Vm::run_shade_lanes` runs one `shade()` for
L = 16 LEDs at once. Each VM slot becomes a row of 16 lanes, and rows are 64-byte aligned
in `LaneScratch` (16 KB). Every opcode is decoded once per batch and then applied to all
16 lanes. The memo cache, the LED cache, link imports, buffers and textures all work in
lanes. `led.*` is read per lane.

**Bit-exact by construction.** Every float op in lanes calls the same scalar helper the
interpreter calls (`sinf`, `fract`, `mix`, …), lane by lane. The only ops that run as
real vector code are integer and move ops, where the result has only one correct
answer. Anything lanes can't run exactly returns a `Bail`, and the caller reruns that
batch on the scalar VM:

- `Unsupported`: an op with side effects the lanes can't order (a write to a single
  `state` variable from `shade()`, `PaintTex`, `FloodFrom`, phases, I²C). The program
  never runs in lanes.
- `Diverged`: a batch the lanes can't run exactly: a read of another LED's element of
  a buffer `shade()` writes, or (in the fast executor) the lanes splitting at a branch.
- `Unusual`: a fault, a budget or deadline stop, or a stack overflow. The scalar VM
  handles those, so its outcome stays the reference.

**Per-LED writes (`buf[led.idx] = v`).** Effects cache per-LED values in buffers and
`state` arrays indexed by their own LED. The scalar VM runs the LEDs in order, so LED
*i* sees memory as LEDs 0..*i*−1 left it. In a batch each lane only touches its own
element, so no other lane in the batch can see or change it. Each lane's writes go to a
per-lane log, and a later read of the same element in that lane is forwarded from the
log. When the batch succeeds, the logs are committed in lane order. That gives the
same memory, and the same reads, as the scalar order. The VM learns which buffers and
`state` words `shade()` writes (`LaneW`, reset when the program changes). Any read of
those regions that is not at the lane's own index bails, so the batch runs scalar. The
first write to a region not yet learned also bails, because the batch's earlier reads
weren't checked; the batch is rerun at once with what was learned. Writing a plain
`state` variable from `shade()` (one value shared by every LED) stays `Unsupported`.

**Divergence (SIMT).** A branch the 16 lanes disagree on runs both sides under a lane
mask. The fall-through lanes run first, then the taken lanes from a snapshot of the
operand stack. The two groups merge at the reconvergence point: the same pc at the same
call depth, after which both run the same code. Every op still computes all 16 lanes;
only state that lanes can see is masked (locals, the memo cache, the per-lane writes,
the stack at the merge). Returns inside a branch retire their lanes. Nesting depth (6)
and stack depth at a branch (12 rows) are bounded; deeper bails. `run_lanes` is generic
over `SIMT`. Programs start on the fast instance, which has no masks and no merge checks.
Two consecutive batches that split move the program to the SIMT instance for good, and
the batch that triggers the switch is rerun there at once. Programs that never split
pay nothing for it.

**`LanePolicy`.** This is the per-deck rule for when to try lanes. A program that hits
`Unsupported` stays off lanes until it is reloaded. If most batches in a frame diverged,
the next 30 frames run scalar, then one frame tries lanes again. Within a trial frame,
3 diverged batches before any success stop lanes for the rest of that frame. The bench
uses the same policy, so the bench measures what the player does.

**PIE kernels (`pie/pie_kernels.S`).** These are hand-written assembly; LLVM can't emit
PIE. There are 15 kernels over a 16-lane row: copy, broadcast, int add/sub/min/max/compare/
neg/abs/and/shift/clamp, and float neg/abs (sign-bit ops). Each one has a portable Rust
twin. At boot, a self-test runs each kernel on edge values and random vectors and turns
on only the kernels whose output matches the Rust twin bit for bit. On the P4 that is
11 of 15 (mask `0x6df3`). PIE's `vadd.s32`, `vsub.s32` and `vneg` saturate, but the VM
wraps. `vsl.32` saturates too, where the VM shifts. Those four stay portable. The
self-test catches this automatically, so no kernel can return a wrong value.

**Where it plugs in.** The P4 build of `fx_vm` gets `--cfg fx_lanes --cfg fx_pie`
(`fx_wide.bzl` `FX_VM_FLAGS`). The host gets `fx_lanes`, which keeps the portable kernels
under test. The C6 and C3 get neither, so their code is unchanged. In the player, the P4
render loop calls `lm_fx_shade_batch` once per 16 mapped LEDs. That function frames each
LED with the same `fx_frame_led` the scalar path uses, shades each live deck in a batch,
and blends per LED exactly like `fx_shade_decks`. `PERF_FULL` (opcode counting) always
runs scalar.

## 3. Bit-exactness evidence

- Host: `//firmware/fx_vm:fx_vm_lanes_test` covers 604 programs (303 sources, optimised
  and unoptimised) on a 300-LED helix with two decks over 6 frames. Every LED of every
  frame matches the scalar VM. `divergence_and_owned_writes` adds hand-written programs
  for the masked-divergence and per-LED-write paths: early returns, nested if/else,
  per-LED loop trip counts, a buffer cache filled under a branch, an owned `state` array,
  a neighbour read of a written buffer (falls back), a scalar `state` accumulator
  (unsupported), and write-then-read-back. Each must match the scalar VM, and each
  program must land on the expected executor (fast or SIMT).
  `//firmware/fx_perf_bench:simd_digest_test` runs the bench engine on the host (scalar
  vs lanes, FNV-1a over every LED of every frame) and prints the digests.
- P4: for all 234 effects, the scalar, lanes and lanes+PIE digests are equal, and each
  one equals the host digest (234 of 234), on every bench run.
- P4 player, real render path: `:esp32p4_player_c6_fxdg` (`-DLM_FXDG`, a test image) maps a
  synthetic fixture at boot and plays the owner's four effects through `render_once`. It
  then runs a two-deck crossfade on the CPU blend and on the PPA. Every frame logs a digest
  of its colours with the exact time/dt it rendered at. `fxdg_replay` replays the log through
  the host's scalar `lm_fx_shade`. Run it as `bazel run -c opt
  //firmware/player_app:fxdg_replay -- <log> <name>=<fxb>...`; the board B log is
  `player_app/tools/fxdg_board_b.log`.
  - Board B, 512 LEDs, 90 frames per phase: 540 of 540 frames equal the host.
  - The effects ran in lanes: 23036 batches, 4 of them scalar fallbacks.
  - fire_helix_moving writes state per LED, so this covers the owned-write path.
  - In the PPA phase the digest is of the CPU blend of the same two deck outputs (exact).
    The PPA's own output was off by at most 1 on 18.7% of channels.

## 4. Speedups (ESP32-P4, `shade()` cycles per LED, 1024 LEDs)

These numbers include `LanePolicy`, so they are what the player gets. "Before" is the
first version of the lane executor (#909), which sent per-LED writes and divergent
branches to the scalar VM.

| group | n | geomean | median | best | slower than scalar | geomean before (#909) |
|---|---|---|---|---|---|---|
| study effects | 13 | ×3.02 | ×3.28 | ×4.98 (particles) | 0 (worst ×1.02) | ×2.54 |
| agent effects | 209 | ×3.70 | ×3.85 | ×5.56 (skill__opus__p08) | 0 (worst ×1.31) | ×2.90 |
| fx_bench calibration | 8 | ×4.51 | ×5.63 | ×7.10 (addM) | 0 (worst ×2.03) | ×4.67 |
| owner effects | 4 | ×3.72 | ×3.66 | ×4.46 (fire_helix_moving) | 0 (worst ×3.22) | ×1.67 |
| **all** | 234 | ×3.68 | ×3.83 | ×7.10 (addM) | 0 (worst ×1.02) | ×2.90 |

Mean per LED: scalar 7838 → lanes 2220 → lanes+PIE 2098 cycles (#909: 7840 → 3427 → 3349). Programs that fell back as Unsupported: 33 → 0.

| effect | scalar | lanes | lanes+PIE | speedup | before (#909) |
|---|---|---|---|---|---|
| owner: fire_helix_moving | 8242 | 1971 | 1849 | ×4.46 | ×1.01 |
| owner: metaballs_sign | 11906 | 3387 | 3255 | ×3.66 | ×3.80 |
| owner: rainbow_overload_sign_2 | 13060 | 3794 | 3586 | ×3.64 (1/320 batches scalar) | ×1.00 |
| owner: rainforest | 8716 | 2774 | 2707 | ×3.22 (2/320 batches scalar) | ×2.05 |
| cylinder | 3164 | 995 | 973 | ×3.25 | ×3.38 |
| gradient | 3318 | 981 | 972 | ×3.41 | ×3.53 |
| noise | 10709 | 2713 | 2336 | ×4.58 | ×4.70 |
| particles | 14929 | 3370 | 2996 | ×4.98 | ×5.13 |
| plasma | 5821 | 1813 | 1774 | ×3.28 | ×3.33 |
| pulses | 2979 | 813 | 776 | ×3.84 | ×3.85 |
| solid | 869 | 269 | 269 | ×3.23 | ×3.44 |
| sparkle | 2920 | 1091 | 1075 | ×2.72 | ×2.70 |
| sweep | 2382 | 680 | 659 | ×3.61 | ×3.68 |
| texture | 1928 | 1135 | 1133 | ×1.70 | ×1.43 |
| flood | 3779 | 1503 | 1462 | ×2.58 | ×1.02 |
| rain | 3734 | 3751 | 3656 | ×1.02 (1/320 batches scalar) | ×1.00 |
| rain_naive | 13502 | 3657 | 3550 | ×3.80 (2/320 batches scalar) | ×1.00 |

Almost all of the gain comes from paying the dispatch once per batch. PIE adds about 5%
on top (up to 14% on integer-heavy effects such as noise and particles). `rain` runs in
lanes but gains nothing: its once-per-16-LEDs cloud update is a branch only one lane
takes, and under a mask all 16 lanes compute it. Effects that never write or diverge
are up to ~5% slower than with #909 (the fast executor's write-log and merge plumbing);
scalar run-to-run noise on the board is about ±3%.

## 5. PPA (the P4's 2-D accelerator)

The PPA was measured on LED-sized buffers (1024 LEDs = 32×32 RGB888):

| op | PPA | CPU | exact? |
|---|---|---|---|
| alpha blend (crossfade) | 26 cycles/LED | 186 cycles/LED (`blend_rgb8`, linear) | **no**: off by 1 on ~50% of channels at alpha 64/128/200 |
| fill | 14655 cycles | 6758 cycles | yes |
| scale 64×64→32×32 | 46k cycles | n/a | n/a |
| scale 640×480→64×48 | 1.98M cycles | n/a | n/a |

The PPA blend is 7× cheaper than the CPU crossfade, but it is not bit-exact with
`blend_rgb8`, and no PPA setting makes it so.

**Why it is off.** `blend_rgb8` computes `a + (b - a) * t` in f32 and rounds, so its
result is always the nearest integer to the exact blend. The PPA does not: the
`ppa_probe` and `ppa_probe2` blocks in `fx_perf_bench/simd_main.cpp` (built with
`--copt=-DFXSB_PPA_PROBE`) swept every
(fg, bg) byte pair and found:

- **There is no rounding control.** The blender has no rounding, dither or precision
  registers, and the driver exposes none.
- **The alpha mode doesn't matter.** A fixed fg alpha, per-pixel ARGB8888 alpha, the
  SCALE mode and a fixed bg alpha all give the same output at the same effective
  alpha. SCALE's effective alpha is `(255 * val) >> 8`, so 255 vs 256 alpha scaling
  isn't the cause.
- **It isn't dither or position.** Uniform blocks give one value everywhere.
- **It is not floor, round or ceil of the exact value.** For example, fg 100 over
  bg 0 at alpha 128 gives 50 (exact 50.2), and fg 3 gives 2 (exact 1.5).
  - fg 7 over bg 9 at alpha 77 gives 9 (exact 8.4).
  - fg 200 over bg 50 at alpha 100 gives 109 (exact 108.8).
- **It looks like a reduced-precision colour path.** When the three channels differ,
  outputs move in steps of 2 at alpha 128 and are non-monotone in fg. That suggests
  a ~7-bit fixed-point intermediate, possibly with cross-channel effects.

Against our blend, about half the channels are off by 1 at mid alphas, and some are
off by 2 at high alphas (200 to 253). Alpha 0 and 255 are exact.

**Experimental option.** `SetCrossfade.ppa_blend` (agent: `crossfade_to`
`ppa_blend: true`) is off by default and is ignored by non-P4 firmware. With it on, a
P4 running a linear-RGB fade between two rendering decks does the following:

1. Shades each deck into its own frame buffer (`lm_fx_shade_batch_decks`).
2. Blends the whole frame in one PPA transaction (`p4_ppa_xfade_*` in `main.cpp`).
3. Gives LEDs that only one deck produced that deck's colour, as the CPU path does.

If the PPA client or buffers can't be set up, the frame uses the CPU blend. The cost
is that mid-fade colours differ by up to 2/255 from the preview and from other lamps.
That is invisible on its own, but the lamps are no longer bit-exact.

A PPA fill loses to a CPU loop at LED sizes. PPA scaling is useful for video/texture
downscaling (a 640×480 frame to an LED texture in ~5 ms), which is a texture-ingest
job, not an effect-engine one.

## 6. What's next

- **Rare branches.** An effect that does expensive work for one LED in 16 (`rain`'s
  cloud cache) gains nothing under a mask. Compacting the taken lanes into their own
  batch would fix it, but that needs a second batch per branch.
- **HSV crossfade.** 5746 cycles/LED, as much as a whole effect. An exact integer
  rewrite of `blend_rgb8`'s HSV path (or caching per-frame constants) is worth more
  during a crossfade than any PIE work.
- **Dual core.** The P4 has two HP cores. Splitting the batches between them would
  roughly double throughput again; that is independent of this change.

## 7. Running the bench

```
bazel build -c opt //firmware/fx_perf_bench:fx_simd_bench_esp32p4
esptool --chip esp32p4 --baud 4000000 write-flash 0xe000 boot_app0.bin \
    0x10000 bazel-bin/firmware/fx_perf_bench/fx_simd_bench_esp32p4.bin
```

The image runs once at boot and prints `fxsb ...` lines on the UART0 console
(115200), ending with `fxsb done`. Reset the board to run it again. The run
behind this document is in `firmware/fx_perf_bench/esp32p4_simd_bench.log`. On the
host, `bazel test //firmware/fx_perf_bench:simd_digest_test --test_output=all` prints
the `fxsb-host <effect> <digest>` lines that the P4's scalar digests must equal.
