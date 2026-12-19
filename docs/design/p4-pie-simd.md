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

- `Unsupported`: an op with side effects outside the lane (`state` writes, `StoreBuf`,
  `PaintTex`, `FloodFrom`, phases, I²C). The program never runs in lanes.
- `Diverged`: the 16 lanes took different sides of a branch.
- `Unusual`: a fault, a budget or deadline stop, or a stack overflow. The scalar VM
  handles those, so its outcome stays the reference.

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
  frame matches the scalar VM, and 82% of batches run in lanes.
  `//firmware/fx_perf_bench:simd_digest_test` runs the bench engine on the host (scalar
  vs lanes, FNV-1a over every LED of every frame) and prints the digests.
- P4: for all 234 effects, the scalar, lanes and lanes+PIE digests are equal, and each
  one equals the host digest (234 of 234), on two separate runs.

## 4. Speedups (ESP32-P4, `shade()` cycles per LED, 1024 LEDs)

These numbers include `LanePolicy`, so they are what the player gets.

| group | n | lanes + PIE vs scalar, geomean | median | best | slower than scalar |
|---|---|---|---|---|---|
| study effects | 13 | ×2.54 | ×3.38 | ×5.13 (particles) | 0 |
| agent effects | 209 | ×2.90 | ×3.91 | ×5.76 | 0 |
| fx_bench calibration | 8 | ×4.67 | ×5.12 | ×7.61 | 0 |
| user effects | 4 | ×1.67 | ×1.53 | ×3.80 (metaballs) | 0 |
| **all** | 234 | **×2.90** | **×3.87** | ×7.61 | 0 (worst ×0.99) |

Mean over all effects: scalar 7840 → lanes 3427 → lanes+PIE 3349 cycles per LED. Almost
all of the gain comes from paying the dispatch once per batch. PIE adds about 2% on top
(up to 14% on integer-heavy effects such as noise and particles).

| effect | scalar | lanes | lanes+PIE | speedup |
|---|---|---|---|---|
| cylinder | 3283 | 990 | 971 | ×3.38 |
| gradient | 3406 | 973 | 965 | ×3.53 |
| noise | 11093 | 2730 | 2359 | ×4.70 |
| particles | 15565 | 3423 | 3036 | ×5.13 |
| plasma | 5891 | 1811 | 1768 | ×3.33 |
| pulses | 3053 | 831 | 793 | ×3.85 |
| solid | 877 | 255 | 255 | ×3.44 |
| sparkle | 2901 | 1084 | 1074 | ×2.70 |
| sweep | 2477 | 687 | 673 | ×3.68 |
| texture | 1928 | 1340 | 1349 | ×1.43 |
| flood | 3966 | 3880 | 3880 | ×1.02 (scalar: `FloodFrom`) |
| rain | 3817 | 3830 | 3820 | ×1.00 (scalar: diverges) |
| rain_naive | 13873 | 13821 | 13816 | ×1.00 (scalar: diverges) |
| user: metaballs_sign | 12173 | 3317 | 3201 | ×3.80 |
| user: rainforest | 8890 | 4409 | 4339 | ×2.05 |
| user: fire_helix_moving | 8587 | 8547 | 8539 | ×1.01 (scalar: `state` write in shade) |
| user: rainbow_overload_sign_2 | 13445 | 13454 | 13495 | ×1.00 (scalar: `state` write in shade) |

Without the policy, the 21 programs that diverge or are unsupported ran 1–13% slower,
because they tried lanes on every batch. With the policy, none is more than 1% slower.

## 5. PPA (the P4's 2-D accelerator)

The PPA was measured on LED-sized buffers (1024 LEDs = 32×32 RGB888):

| op | PPA | CPU | exact? |
|---|---|---|---|
| alpha blend (crossfade) | 26 cycles/LED | 186 cycles/LED (`blend_rgb8`, linear) | **no**: off by 1 on ~50% of channels at alpha 64/128/200 |
| fill | 14655 cycles | 6758 cycles | yes |
| scale 64×64→32×32 | 46k cycles | n/a | n/a |
| scale 640×480→64×48 | 1.98M cycles | n/a | n/a |

The PPA blend is 7× cheaper than the CPU crossfade, but its rounding differs from
`blend_rgb8`'s float formula, so the P4 would no longer match the host preview and the
C6. The crossfade stays on the CPU. A PPA fill loses to a CPU loop at LED sizes. PPA
scaling is useful for video/texture downscaling (a 640×480 frame to an LED texture in
~5 ms), which is a texture-ingest job, not an effect-engine one.

## 6. What's next

- **State writes in lanes.** `StoreState` from `shade()` is the biggest reason effects
  stay scalar (2 of the 4 user effects). It can run in lanes when the 16 lanes run in LED
  order and the write is applied per lane in order. That needs care for read-after-write
  inside a batch.
- **Masked divergence.** Rain-style effects branch per LED. Running both sides under a
  lane mask is a known technique, but `if` bodies with side effects or loops make it a
  bigger change. Effects that diverge only sometimes already gain from the policy.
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
