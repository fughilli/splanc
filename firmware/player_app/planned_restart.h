// The one way to restart on purpose. Every planned restart (console, LED resize, update,
// rollback) goes through it, so none can skip a step:
//   1. The DMA users (LED; on the P4 also DDP and Ethernet) stop (restart_quiesce.h has why).
//      A soft reset stops neither the Ethernet MAC nor the LED output by itself.
//   2. The lamp leaves its Wi-Fi AP and keeps its MAC (join_guard.h).
// tests/test_planned_restart.py fails on an esp_restart() anywhere else in the player.
// Call it on the loop task.
#pragma once

#ifdef __cplusplus
extern "C" {
#endif

// The steps alone, for a caller that must do something between them and the reset (select
// the boot partition). Nothing runs normally afterwards: reset right away.
void lm_planned_restart_prepare(void);
void lm_planned_restart(void) __attribute__((noreturn));

#ifdef __cplusplus
}
#endif
