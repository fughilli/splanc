#include "firmware/c6dfu/c6dfu.h"

#include <esp_partition.h>
#include <esp_rom_sys.h>
#include <esp_system.h>
#include <hal/gpio_ll.h>
#include <soc/gpio_struct.h>
#include <soc/io_mux_reg.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"

namespace {
int strap_level() { return gpio_ll_get_level(&GPIO, C6DFU_STRAP_GPIO); }
void rom_delay(uint32_t us) { esp_rom_delay_us(us); }
}  // namespace

extern "C" int c6dfu_strap_asserted(void) {
  gpio_ll_func_sel(&GPIO, C6DFU_STRAP_GPIO, PIN_FUNC_GPIO);
  gpio_ll_output_disable(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_pulldown_dis(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_pullup_en(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_input_enable(&GPIO, C6DFU_STRAP_GPIO);
  esp_rom_delay_us(20);  // the pull-up charges the line before the first read
  return c6dfu_strap_held(strap_level, rom_delay, C6DFU_STRAP_HOLD_US, C6DFU_STRAP_STEP_US);
}

extern "C" int c6dfu_have_flasher(void) {
  return esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_FACTORY, C6DFU_FLASHER_LABEL) !=
         nullptr;
}

extern "C" int c6dfu_boot_flasher(void) {
  if (!c6dfu_have_flasher()) return 0;
  const esp_partition_t *otadata =
      esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_OTA, nullptr);
  if (otadata == nullptr || esp_partition_erase_range(otadata, 0, otadata->size) != ESP_OK) return 0;
  esp_restart();
}
