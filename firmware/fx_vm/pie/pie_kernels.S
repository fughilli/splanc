/*
 * PIE (ESP32-P4 Xai, 128-bit SIMD) kernels for the fx_vm lane executor
 * (firmware/fx_vm/src/lanes.rs, docs/design/p4-pie-simd.md).
 *
 * Every kernel works on rows of 16 x 32-bit lanes (64 bytes, 64-byte aligned):
 * four q registers per row. They are twins of the portable bodies in
 * lanes::k::portable, which are the reference: the firmware runs
 * lanes::k::pie_selftest at boot and only enables the kernels that match the
 * portable body bit for bit on this chip, so a kernel whose PIE semantics
 * differ (say, a saturating add) simply stays on the portable path.
 *
 * PIE registers are not part of the C ABI (GCC never allocates them) and the
 * IDF FreeRTOS port saves them lazily per task, so the kernels clobber q0-q7
 * and SAR freely. Never call them from an ISR. PIE address operands must be
 * one of the compressed-register set (s0, s1, a0-a5).
 *
 * Assembled with -march=rv32imafc_zicsr_zifencei_xesploop_xespv (the P4 cc
 * toolchain's flags).
 */

    .text
    .align 2

/* Load the row at \p into q\a..q\a+3 (post-incrementing \p by 64). */
.macro LD4 p, a, b, c, d
    esp.vld.128.ip  \a, \p, 16
    esp.vld.128.ip  \b, \p, 16
    esp.vld.128.ip  \c, \p, 16
    esp.vld.128.ip  \d, \p, 16
.endm
.macro ST4 p, a, b, c, d
    esp.vst.128.ip  \a, \p, 16
    esp.vst.128.ip  \b, \p, 16
    esp.vst.128.ip  \c, \p, 16
    esp.vst.128.ip  \d, \p, 16
.endm

.macro FUNC name
    .global \name
    .type \name, @function
    .align 2
\name:
.endm

/* void fxl_copy(float *d, const float *s) */
FUNC fxl_copy
    LD4 a1, q0, q1, q2, q3
    ST4 a0, q0, q1, q2, q3
    ret
    .size fxl_copy, . - fxl_copy

/* void fxl_bcast(float *d, const uint32_t *v): every lane = *v */
FUNC fxl_bcast
    esp.vldbc.32.ip q0, a1, 0
    ST4 a0, q0, q0, q0, q0
    ret
    .size fxl_bcast, . - fxl_bcast

/* a = a OP b, lane-wise, for a three-operand q instruction OP. */
.macro BINOP name, insn
FUNC \name
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    LD4 a1, q4, q5, q6, q7
    \insn   q0, q0, q4
    \insn   q1, q1, q5
    \insn   q2, q2, q6
    \insn   q3, q3, q7
    ST4 a2, q0, q1, q2, q3
    ret
    .size \name, . - \name
.endm

BINOP fxl_add_i, esp.vadd.s32
BINOP fxl_sub_i, esp.vsub.s32
BINOP fxl_min_i, esp.vmin.s32
BINOP fxl_max_i, esp.vmax.s32

/* a = a OP c for a 32-bit constant c (a1), broadcast. */
.macro CONSTOP name, insn
FUNC \name
    addi    sp, sp, -16
    sw      a1, 0(sp)
    mv      a3, sp
    esp.vldbc.32.ip q4, a3, 0
    addi    sp, sp, 16
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    \insn   q0, q0, q4
    \insn   q1, q1, q4
    \insn   q2, q2, q4
    \insn   q3, q3, q4
    ST4 a2, q0, q1, q2, q3
    ret
    .size \name, . - \name
.endm

CONSTOP fxl_xor_c, esp.xorq
CONSTOP fxl_and_c, esp.andq

/* void fxl_neg_i(float *a): a = 0 - a */
FUNC fxl_neg_i
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    esp.zero.q q4
    esp.vsub.s32 q0, q4, q0
    esp.vsub.s32 q1, q4, q1
    esp.vsub.s32 q2, q4, q2
    esp.vsub.s32 q3, q4, q3
    ST4 a2, q0, q1, q2, q3
    ret
    .size fxl_neg_i, . - fxl_neg_i

/* void fxl_abs_i(float *a) */
FUNC fxl_abs_i
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    esp.vabs.32 q0, q0
    esp.vabs.32 q1, q1
    esp.vabs.32 q2, q2
    esp.vabs.32 q3, q3
    ST4 a2, q0, q1, q2, q3
    ret
    .size fxl_abs_i, . - fxl_abs_i

/* void fxl_shl(float *a, uint32_t s): logical left shift by s (0..31) */
FUNC fxl_shl
    esp.movx.w.sar a1
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    esp.vsl.32 q0, q0
    esp.vsl.32 q1, q1
    esp.vsl.32 q2, q2
    esp.vsl.32 q3, q3
    ST4 a2, q0, q1, q2, q3
    ret
    .size fxl_shl, . - fxl_shl

/* void fxl_sar(float *a, uint32_t s): arithmetic right shift by s (0..31) */
FUNC fxl_sar
    esp.movx.w.sar a1
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    esp.vsr.s32 q0, q0
    esp.vsr.s32 q1, q1
    esp.vsr.s32 q2, q2
    esp.vsr.s32 q3, q3
    ST4 a2, q0, q1, q2, q3
    ret
    .size fxl_sar, . - fxl_sar

/*
 * void fxl_cmp_i(float *a, const float *b, uint32_t kind)
 * a = (a CMP b) ? 1.0f : 0.0f, kind 0lt 1le 2gt 3ge 4eq 5ne.
 * le/ge/ne are the negations of gt/lt/eq: result = one ^ (mask & one).
 */
FUNC fxl_cmp_i
    li      t0, 0x3f800000
    addi    sp, sp, -16
    sw      t0, 0(sp)
    mv      a3, sp
    esp.vldbc.32.ip q7, a3, 0          /* q7 = 1.0f in every lane */
    addi    sp, sp, 16
    mv      a4, a0
    li      t2, 4                       /* 4 vectors of 4 lanes */
1:
    esp.vld.128.ip q0, a0, 16
    esp.vld.128.ip q1, a1, 16
    li      t0, 0
    beq     a2, t0, 10f
    li      t0, 1
    beq     a2, t0, 11f
    li      t0, 2
    beq     a2, t0, 12f
    li      t0, 3
    beq     a2, t0, 13f
    li      t0, 4
    beq     a2, t0, 14f
    esp.vcmp.eq.s32 q2, q0, q1          /* ne */
    j       21f
10: esp.vcmp.lt.s32 q2, q0, q1          /* lt */
    j       20f
11: esp.vcmp.gt.s32 q2, q0, q1          /* le = !gt */
    j       21f
12: esp.vcmp.gt.s32 q2, q0, q1          /* gt */
    j       20f
13: esp.vcmp.lt.s32 q2, q0, q1          /* ge = !lt */
    j       21f
14: esp.vcmp.eq.s32 q2, q0, q1          /* eq */
20: esp.andq q3, q2, q7
    j       22f
21: esp.andq q2, q2, q7
    esp.xorq q3, q2, q7
22: esp.vst.128.ip q3, a4, 16
    addi    t2, t2, -1
    bnez    t2, 1b
    ret
    .size fxl_cmp_i, . - fxl_cmp_i

/*
 * void fxl_clamp_i(float *x, const float *lo, const float *hi)
 * x = x < lo ? lo : (x > hi ? hi : x)   (ClampI's order, also when lo > hi)
 */
FUNC fxl_clamp_i
    mv      a4, a0
    li      t2, 4
1:
    esp.vld.128.ip q0, a0, 16           /* x */
    esp.vld.128.ip q1, a1, 16           /* lo */
    esp.vld.128.ip q2, a2, 16           /* hi */
    esp.vcmp.gt.s32 q3, q0, q2          /* m2 = x > hi */
    esp.andq q4, q2, q3                 /* hi & m2 */
    esp.notq q3, q3
    esp.andq q5, q0, q3                 /* x & ~m2 */
    esp.orq  q4, q4, q5                 /* t = m2 ? hi : x */
    esp.vcmp.lt.s32 q3, q0, q1          /* m1 = x < lo */
    esp.andq q5, q1, q3                 /* lo & m1 */
    esp.notq q3, q3
    esp.andq q4, q4, q3                 /* t & ~m1 */
    esp.orq  q4, q4, q5
    esp.vst.128.ip q4, a4, 16
    addi    t2, t2, -1
    bnez    t2, 1b
    ret
    .size fxl_clamp_i, . - fxl_clamp_i

/*
 * void fxl_scale8_64(uint8_t *buf, uint32_t scale)
 * The output brightness (main.cpp Rgb::nscale8) over 64 bytes (21 LEDs + 1):
 * buf[i] = (buf[i] * scale) >> 8, on 16 x u8 lanes per vector.
 */
FUNC fxl_scale8_64
    addi    sp, sp, -16
    sb      a1, 0(sp)
    mv      a3, sp
    esp.vldbc.8.ip q4, a3, 0
    addi    sp, sp, 16
    li      a5, 8
    esp.movx.w.sar a5
    mv      a2, a0
    LD4 a0, q0, q1, q2, q3
    esp.vmul.u8 q0, q0, q4
    esp.vmul.u8 q1, q1, q4
    esp.vmul.u8 q2, q2, q4
    esp.vmul.u8 q3, q3, q4
    ST4 a2, q0, q1, q2, q3
    ret
    .size fxl_scale8_64, . - fxl_scale8_64
