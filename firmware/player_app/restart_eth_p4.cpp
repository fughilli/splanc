// Every software reset of the P4 also resets the Ethernet MAC. ESP-IDF's own list
// (esp_system_reset_modules_on_exit) resets the DMA engines and SDMMC but not the EMAC, whose
// DMA can then keep writing received frames into RAM while the ROM and the bootloader load.
// Seen on boards: a bootloader crash on an instruction that isn't in the bootloader image.
//
// esp_restart() and the panic handler both end in esp_restart_noos(), called across objects,
// so --wrap reaches it (BUILD.bazel :restart_eth_p4). A planned restart stops Ethernet in
// order first (main.cpp lm_quiesce_for_restart); this covers a panic, and a stop that ran
// out of time.
#include "esp_attr.h"
#include "soc/lp_clkrst_struct.h"

extern "C" {

void __real_esp_restart_noos(void) __attribute__((noreturn));

// In IRAM and register writes only: the cache may be off.
IRAM_ATTR void __attribute__((noreturn)) __wrap_esp_restart_noos(void) {
  // emac_ll_reset_register(), without the clock lock its wrapper macro wants.
  LP_AON_CLKRST.hp_sdmmc_emac_rst_ctrl.rst_en_emac = 1;
  LP_AON_CLKRST.hp_sdmmc_emac_rst_ctrl.rst_en_emac = 0;
  __real_esp_restart_noos();
}

}  // extern "C"
