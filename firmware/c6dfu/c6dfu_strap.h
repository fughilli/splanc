// The SDIO D2 "virtual strap" (docs/design/c6-sdio-dfu.md §1.2): the P4 holds the C6's
// SDIO D2 line (C6 GPIO22) low across a reset to ask the C6 for its ROM downloader. This
// header is the pure decision, shared by the front end's boot hook, the rescue app and the
// host test; the pin reads and the delay are passed in.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// The C6 GPIO the strap is read on: SDIO D2. Idle high (the P4 slot's pull-ups, and ours
// while we read it); it only moves during a data transfer, a few tens of µs per block.
#define C6DFU_STRAP_GPIO 22
// How long the line must stay low to count. A 512-byte block at 20 MHz holds a data line
// for ~50 µs, so traffic interrupted by a reset can't look like a strap.
#define C6DFU_STRAP_HOLD_US 20000
#define C6DFU_STRAP_STEP_US 500

// True when the strap is asserted: `level()` reads 0 at the first look and at every
// `step_us` for `hold_us` after it. A high first read returns at once (the normal boot:
// one read). `delay_us` waits.
static inline int c6dfu_strap_held(int (*level)(void), void (*delay_us)(uint32_t), uint32_t hold_us, uint32_t step_us) {
  if (level() != 0) return 0;
  for (uint32_t t = 0; t < hold_us; t += step_us) {
    delay_us(step_us);
    if (level() != 0) return 0;
  }
  return 1;
}

#ifdef __cplusplus
}
#endif
