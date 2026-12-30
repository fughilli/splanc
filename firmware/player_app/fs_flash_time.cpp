// Diagnostic: time littlefs's flash erases and programs (esp_partition_erase_range / _write)
// for the task that set lm_fsft_task, so "[fs] wrote" can split a save into erase, program and
// the rest (CPU and waiting for it). Reads are not wrapped at all (#2181): a save reads far more
// often than it writes (a failing one on full storage ~20,000 times), and even a clock read per
// read showed in the loop's longest hold.
#include <stdint.h>

#include "esp_partition.h"
#include "firmware/player_app/fs_write_core.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern "C" {

// {erase n, erase us, erase cpu us, prog n, prog us, prog cpu us}
volatile uint32_t lm_fsft[6];
void *volatile lm_fsft_task = nullptr;

esp_err_t __real_esp_partition_erase_range(const esp_partition_t *p, size_t off, size_t size);
esp_err_t __real_esp_partition_write(const esp_partition_t *p, size_t dst, const void *src, size_t size);

}  // extern "C"

namespace {

uint32_t cpu_us() {
  TaskStatus_t st;
  vTaskGetInfo(nullptr, &st, pdFALSE, eRunning);
  return (uint32_t)st.ulRunTimeCounter;
}

struct Timed {
  int slot;
  bool on;
  uint32_t t0 = 0, c0 = 0;
  explicit Timed(int s) : slot(s), on(lm_fswrite::timed(lm_fsft_task, xTaskGetCurrentTaskHandle())) {
    if (on) {
      t0 = (uint32_t)esp_timer_get_time();
      c0 = cpu_us();
    }
  }
  ~Timed() {
    if (!on) return;
    lm_fsft[slot] += 1;
    lm_fsft[slot + 1] += (uint32_t)esp_timer_get_time() - t0;
    lm_fsft[slot + 2] += cpu_us() - c0;
  }
};

}  // namespace

extern "C" esp_err_t __wrap_esp_partition_erase_range(const esp_partition_t *p, size_t off, size_t size) {
  Timed t(0);
  return __real_esp_partition_erase_range(p, off, size);
}
extern "C" esp_err_t __wrap_esp_partition_write(const esp_partition_t *p, size_t dst, const void *src, size_t size) {
  Timed t(3);
  return __real_esp_partition_write(p, dst, src, size);
}
