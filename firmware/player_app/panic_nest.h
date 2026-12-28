// The first exception of the last panic, kept in RTC memory (panic_nest.c, #2109).
#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define LM_PANIC_NOTE_FIRST 0x504e3146u   // a panic began
#define LM_PANIC_NOTE_NESTED 0x504e3246u  // ... and its handler faulted: reset by panic_nest.c

typedef struct {
  uint32_t magic;
  uint32_t mepc, mcause, mtval;  // the first exception
  uint32_t nested_mepc;          // where the handler faulted (NESTED only)
} lm_panic_note_t;

extern lm_panic_note_t lm_panic_note;

#ifdef __cplusplus
}
#endif
