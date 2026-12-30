// Diagnostic: time littlefs's flash operations (esp_partition_erase_range / _write / _read,
// the only flash calls libjoltwallet__littlefs makes) for the task that set lm_fsft_task, so
// "[fs] wrote" can split a save into erase, program, read and the rest (CPU and waiting for it).
#include <stdint.h>

#include "esp_partition.h"
#include "firmware/player_app/fs_write_core.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern "C" {

// {erase n, erase us, erase cpu us, prog n, prog us, prog cpu us, read n, read us, read cpu us}
volatile uint32_t lm_fsft[9];
void *volatile lm_fsft_task = nullptr;

esp_err_t __real_esp_partition_erase_range(const esp_partition_t *p, size_t off, size_t size);
esp_err_t __real_esp_partition_write(const esp_partition_t *p, size_t dst, const void *src, size_t size);
esp_err_t __real_esp_partition_read(const esp_partition_t *p, size_t src, void *dst, size_t size);

}  // extern "C"

namespace {

uint32_t cpu_us() {
  TaskStatus_t st;
  vTaskGetInfo(nullptr, &st, pdFALSE, eRunning);
  return (uint32_t)st.ulRunTimeCounter;
}

// `cpu`: also the task's CPU in it (a vTaskGetInfo each side). Erases and programs only: a
// save reads far more often (littlefs's metadata), and a read is short (#2181).
struct Timed {
  int slot;
  bool on, cpu;
  uint32_t t0 = 0, c0 = 0;
  Timed(int s, bool with_cpu)
      : slot(s), on(lm_fswrite::timed(lm_fsft_task, xTaskGetCurrentTaskHandle())), cpu(with_cpu) {
    if (on) {
      t0 = (uint32_t)esp_timer_get_time();
      if (cpu) c0 = cpu_us();
    }
  }
  ~Timed() {
    if (!on) return;
    lm_fsft[slot] += 1;
    lm_fsft[slot + 1] += (uint32_t)esp_timer_get_time() - t0;
    if (cpu) lm_fsft[slot + 2] += cpu_us() - c0;
  }
};

}  // namespace

extern "C" esp_err_t __wrap_esp_partition_erase_range(const esp_partition_t *p, size_t off, size_t size) {
  Timed t(0, true);
  return __real_esp_partition_erase_range(p, off, size);
}
extern "C" esp_err_t __wrap_esp_partition_write(const esp_partition_t *p, size_t dst, const void *src, size_t size) {
  Timed t(3, true);
  return __real_esp_partition_write(p, dst, src, size);
}
extern "C" esp_err_t __wrap_esp_partition_read(const esp_partition_t *p, size_t src, void *dst, size_t size) {
  Timed t(6, false);
  return __real_esp_partition_read(p, src, dst, size);
}
