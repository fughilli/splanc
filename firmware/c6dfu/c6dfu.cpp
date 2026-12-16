// See c6dfu.h.
#include "firmware/c6dfu/c6dfu.h"

#include <esp_rom_sys.h>
#include <hal/gpio_ll.h>
#include <soc/gpio_struct.h>
#include <soc/io_mux_reg.h>
#include <soc/lp_aon_reg.h>
#include <soc/soc.h>

namespace {
int strap_level() { return gpio_ll_get_level(&GPIO, C6DFU_STRAP_GPIO); }
void rom_delay(uint32_t us) { esp_rom_delay_us(us); }
}  // namespace

extern "C" void c6dfu_enter_rom_download(void) {
  REG_SET_BIT(LP_AON_SYS_CFG_REG, LP_AON_FORCE_DOWNLOAD_BOOT);
  esp_rom_software_reset_system();
  while (true) {
  }
}

extern "C" int c6dfu_strap_asserted(void) {
  gpio_ll_func_sel(&GPIO, C6DFU_STRAP_GPIO, PIN_FUNC_GPIO);
  gpio_ll_output_disable(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_pulldown_dis(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_pullup_en(&GPIO, C6DFU_STRAP_GPIO);
  gpio_ll_input_enable(&GPIO, C6DFU_STRAP_GPIO);
  esp_rom_delay_us(20);  // the pull-up charges the line before the first read
  return c6dfu_strap_held(strap_level, rom_delay, C6DFU_STRAP_HOLD_US, C6DFU_STRAP_STEP_US);
}

extern "C" int c6dfu_clear_force_download(void) {
  const int was = (REG_READ(LP_AON_SYS_CFG_REG) & LP_AON_FORCE_DOWNLOAD_BOOT) != 0;
  if (was) REG_CLR_BIT(LP_AON_SYS_CFG_REG, LP_AON_FORCE_DOWNLOAD_BOOT);
  return was;
}
