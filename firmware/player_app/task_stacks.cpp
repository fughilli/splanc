// The xTaskCreatePinnedToCore wrap (docs/design/ram-refactor.md C1): the vendor tasks in
// task_stacks.h get their measured stack sizes. Linked with
// -Wl,--wrap=xTaskCreatePinnedToCore, so every library's call across objects passes here
// (esp_timer_init, the Wi-Fi and BLE OS adapters' task_create wrappers, Arduino's loopTask,
// xTaskCreate's inline).
#include "task_stacks.h"

#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

extern "C" BaseType_t __real_xTaskCreatePinnedToCore(TaskFunction_t fn, const char *const name,
                                                      const uint32_t depth, void *const arg,
                                                      UBaseType_t prio, TaskHandle_t *const out,
                                                      const BaseType_t core);

extern "C" BaseType_t __wrap_xTaskCreatePinnedToCore(TaskFunction_t fn, const char *const name,
                                                      const uint32_t depth, void *const arg,
                                                      UBaseType_t prio, TaskHandle_t *const out,
                                                      const BaseType_t core) {
  return __real_xTaskCreatePinnedToCore(fn, name, lm_task_stacks::stack_for(name, depth), arg,
                                        prio, out, core);
}
