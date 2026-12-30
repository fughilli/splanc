// Stop the radio before the loader's heap exists.
//
// A reset of the HP core alone (the USB-serial host's reset, rst:0x15 USB_UART_HPSYS) does
// not reset the modem domain: the Wi-Fi/BLE MAC and baseband the app left running keep their
// DMA going. esp_restart() resets them on purpose before every software restart
// (esp_system_reset_modules_on_exit); a hardware reset of only the core skips that, so radio
// DMA can write into RAM the loader has just made its heap (probably the 1.19.5 loader's start
// crash "insert_free_block heap_tlsf.c:261", 1 in 24 USB resets; see DESIGN-1.20 P-3).
//
// esp_perip_clk_init() is the last hook in call_start_cpu0 that runs before the heap is set
// up; the link wraps it (-Wl,--wrap=esp_perip_clk_init) so this resets the modem first and
// then does the stock clock setup. A power-on or full chip reset already left the modem in
// reset, so this changes nothing there.
#include "sdkconfig.h"

#if defined(CONFIG_IDF_TARGET_ESP32C6)
#include "hal/modem_lpcon_ll.h"
#include "hal/modem_syscon_ll.h"
#include "soc/pcr_reg.h"
#include "soc/soc.h"
#endif

extern "C" void __real_esp_perip_clk_init(void);
extern "C" void loader_count_start(void);  // start_guard.cpp

extern "C" void __wrap_esp_perip_clk_init(void) {
  loader_count_start();  // before anything that could fail
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  // The modem's APB bus clock on, then its reset pulsed, then the MAC/baseband/coex blocks
  // reset through the modem's own system and LP controllers (as esp_restart does).
  SET_PERI_REG_MASK(PCR_MODEM_APB_CONF_REG, PCR_MODEM_APB_CLK_EN);
  SET_PERI_REG_MASK(PCR_MODEM_APB_CONF_REG, PCR_MODEM_RST_EN);
  CLEAR_PERI_REG_MASK(PCR_MODEM_APB_CONF_REG, PCR_MODEM_RST_EN);
  modem_syscon_ll_reset_all(&MODEM_SYSCON);
  modem_lpcon_ll_reset_all(&MODEM_LPCON);
#endif
  __real_esp_perip_clk_init();
}
