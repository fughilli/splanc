// Vendor task stacks sized from measurement (docs/design/ram-refactor.md C1).
//
// The prebuilt IDF/Arduino libraries create their tasks with the stack sizes compiled into
// their sdkconfig, sized for every product: esp_timer 8.5 KB, the Wi-Fi task 6.5 KB, the BLE
// controller 5 KB. On this player they never come close.
// A wrap of xTaskCreatePinnedToCore (task_stacks.cpp) gives each the size below at creation
// (IDF takes the depth in bytes). esp_timer is created before setup(), so what it frees is
// boot heap, which sizes the LED buffers; the Wi-Fi and BLE tasks come up in setup(), so
// theirs is runtime heap. (The FreeRTOS timer service, 260 of 2,048 B used, is created
// static from vApplicationGetTimerTaskMemory, which this wrap doesn't see; 512 B wasn't
// worth a second wrap.)
//
// `used` is the most each task has ever used: stack size - the lowest high-water mark over
// the HITL run on rig-5 c6-70dba8 (2026-12-22): boot, 1024+1024 LEDs, an effect under load,
// 3 TLS reconnects and an ImprovBLE re-provision. Its 19 status lines covered the radios'
// busiest phases: boot scan, association, both Improv provisions and the coex tick. The
// [stack] status line keeps reporting each one (esp_timer= wifi= ble_ll=, and tmrsvc=), so the
// RAM dashboard sees any growth toward the new size before it matters.
//
// The margin rule (task_stacks_test): bytes >= 1.5 x used + 1 KB. That covers interrupt
// frames (this port takes them on the interrupted task's stack until the switch to the ISR
// stack) and paths no run took. A task overflowing its stack trips the FreeRTOS canary check
// and panics; it is never silent.
#pragma once

#include <stdint.h>
#include <string.h>

namespace lm_task_stacks {

struct Override {
  const char *name;    // the task name the library passes
  uint32_t asked;      // the sdkconfig size the library asks for (bytes)
  uint32_t bytes;      // the size it gets instead
  uint32_t used;       // measured peak use (bytes)
  bool before_setup;   // created before setup(): the saving is boot heap
};

constexpr Override kOverrides[] = {
    // esp_timer callbacks: the vendor radios' timers and coex_timer_cb (netstack_transport).
    {"esp_timer", 8704, 2048, 408, true},
    // The vendor Wi-Fi task: boot scan and the vendor's event path; idle once the netstack
    // drives the MAC.
    {"wifi", 6656, 4096, 1936, false},
    // The BLE link-layer controller task.
    {"ble_ll_task", 5120, 2560, 944, false},
};

constexpr bool margin_ok(const Override &o) {
  return o.bytes <= o.asked && o.bytes >= o.used * 3 / 2 + 1024;
}

// The stack a task named `name` gets when the library asks for `requested` bytes: never
// more than it asked for, and unchanged for every task not in the table.
inline uint32_t stack_for(const char *name, uint32_t requested) {
  if (name == nullptr) return requested;
  for (const Override &o : kOverrides) {
    if (strcmp(o.name, name) == 0) return o.bytes < requested ? o.bytes : requested;
  }
  return requested;
}

// The boot heap these overrides free (the tasks created before setup()).
constexpr uint32_t boot_heap_freed() {
  uint32_t n = 0;
  for (const Override &o : kOverrides) {
    if (o.before_setup) n += o.asked - o.bytes;
  }
  return n;
}

}  // namespace lm_task_stacks
