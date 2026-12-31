// The decisions of the C6's one-pause erase (#867), without hardware; lm_one_pause.c drives the
// flash with them, lm_pause_test.cc walks through every order of events.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Paused time in all that one erase or program may collect. After that it goes on as before
// #867 (the controller resumes it after every cache miss), so it always ends, also under an
// effect that never stops drawing.
enum { LM_PAUSE_CAP_MS = 60 };

typedef struct {
  bool running, capped;
  uint32_t paused_ms;
} lm_pause_t;

typedef enum { LM_PAUSE_DONE, LM_PAUSE_WAIT, LM_PAUSE_BY_CHIP } lm_pause_verdict_t;

// Inlined into code that has to be in IRAM.
#define LM_PAUSE_INLINE static inline __attribute__((always_inline))

LM_PAUSE_INLINE void lm_pause_begin(volatile lm_pause_t *p) {
  p->paused_ms = 0;
  p->capped = false;
  p->running = true;
}
// The counts end with the operation: the next erase can be paused before the wait for it begins,
// and a tick in between must not take the last one's 60 ms for its own.
LM_PAUSE_INLINE void lm_pause_end(volatile lm_pause_t *p) {
  p->paused_ms = 0;
  p->capped = false;
  p->running = false;
}

// One look at the flash, in this order: the controller's pause flag, BUSY (sr1), the chip's own
// SUS bit (sr2), BUSY again (sr1b), the pause flag again. A paused chip shows BUSY = 0, so BUSY
// alone proves nothing. The second BUSY is for the tick interrupt, which may end a pause between
// the first BUSY and SUS: the erase then runs and shows BUSY = 1.
LM_PAUSE_INLINE lm_pause_verdict_t lm_pause_look(bool before, uint32_t sr1, uint32_t sr2, uint32_t sr1b, bool after) {
  if (before || after || (sr1 & 1u) || (sr1b & 1u)) return LM_PAUSE_WAIT;
  return sr2 & 0x80u ? LM_PAUSE_BY_CHIP : LM_PAUSE_DONE;
}

// Once a millisecond. true: resume now, and let the controller resume by itself from here on.
LM_PAUSE_INLINE bool lm_pause_tick(volatile lm_pause_t *p, bool paused) {
  if (!p->running && !paused) return false;  // (a pause can start before the wait for it does)
  if (paused) p->paused_ms = p->paused_ms + 1;
  if (p->paused_ms < LM_PAUSE_CAP_MS) return false;
  p->capped = true;
  return true;
}

#ifdef __cplusplus
}
#endif
