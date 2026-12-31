/*
 * One pause per stretch of drawing (#867), ESP32-C6 player only.
 *
 * With hardware auto-suspend the controller pauses a flash erase for a cache miss (75h) and
 * resumes it (7Ah) right after the read. Each miss then costs the drawing task about 55 us, and
 * a frame drawn during an erase has hundreds: 8 ms of drawing took 35 to 50 ms, a visible
 * freeze at almost every save. Here the controller still pauses for the first miss, but does
 * NOT resume: every later miss finds the flash readable at once. The task that waits for the
 * erase resumes it the next time it runs, which is when nothing more urgent wants the CPU.
 *
 * It replaces one entry of the flash chip driver, wait_idle, for operations that run with the
 * cache on. It is written against ESP-IDF v5.5.4's spi_flash_chip_generic_wait_idle; the checks
 * below stop the build when that no longer fits.
 *
 * A reset during a pause: the flash isn't reset with the chip, so the erase is still paused.
 * The second-stage bootloader (the same in every published C6 package) sends 7Ah and waits
 * until the flash is idle before any program starts (bootloader_spi_flash_resume).
 */
#include "sdkconfig.h"
#if CONFIG_IDF_TARGET_ESP32C6

#include <stddef.h>

#include "esp_attr.h"
#include "esp_flash.h"
#include "esp_idf_version.h"
#include "hal/spi_flash_hal.h"
#include "hal/spimem_flash_ll.h"
#include "lm_one_pause.h"
#include "lm_pause.h"
#include "spi_flash/spi_flash_defs.h"
#include "spi_flash_chip_driver.h"
#include "spi_flash_chip_generic.h"

#if ESP_IDF_VERSION != ESP_IDF_VERSION_VAL(5, 5, 4)
#error "lm_one_pause.c: compare with this ESP-IDF's spi_flash_chip_generic_wait_idle, spi_flash_hal_setup_auto_suspend_mode and bootloader_spi_flash_resume, then run the save_freeze board test"
#endif
#if CONFIG_SPI_FLASH_SOFTWARE_RESUME || CONFIG_SPI_FLASH_AUTO_SUSPEND
#error "lm_one_pause.c: ESP-IDF now drives the flash's suspend itself"
#endif
#if !CONFIG_FREERTOS_UNICORE || CONFIG_FREERTOS_HZ != 1000
#error "lm_one_pause.c: needs one core (whoever waits for the erase and whoever draws share it) and a 1 ms tick"
#endif
_Static_assert(offsetof(spi_flash_chip_t, wait_idle) == 84 && sizeof(spi_flash_chip_t) == 124, "spi_flash_chip_t changed");

static DRAM_ATTR spi_flash_chip_t s_drv;    // the chip's driver with our wait_idle
static DRAM_ATTR volatile lm_pause_t s_op;  // the running erase or program
static DRAM_ATTR volatile bool s_on = false;

#define ALWAYS static inline __attribute__((always_inline))

ALWAYS spi_mem_dev_t *spi1(void) { return spimem_flash_ll_get_hw(SPI1_HOST); }
ALWAYS bool spi1_free(spi_mem_dev_t *dev) { return spimem_flash_ll_host_idle(dev) && spimem_flash_ll_cmd_is_done(dev); }

static IRAM_ATTR __attribute__((noinline)) uint32_t lm_pause_read_status(esp_flash_t *chip, uint8_t cmd)
{
    uint8_t v = 0;
    spi_flash_trans_t t = {.command = cmd, .miso_len = 1, .miso_data = &v};
    chip->host->driver->common_command(chip->host, &t);
    return v;
}

ALWAYS void resume(spi_mem_dev_t *dev)
{
    spimem_flash_ll_resume(dev);
    while (!spimem_flash_ll_cmd_is_done(dev) || dev->flash_sus_ctrl.flash_per) {
    }
}

static IRAM_ATTR __attribute__((noinline)) esp_err_t lm_pause_wait_idle(esp_flash_t *chip, uint32_t timeout_us)
{
    spi_mem_dev_t *dev = spi1();
    const bool limited = timeout_us != ESP_FLASH_CHIP_GENERIC_NO_TIMEOUT;
    esp_err_t ret = ESP_ERR_TIMEOUT;
    lm_pause_begin(&s_op);
    while (!spi1_free(dev)) {
    }
    spimem_flash_ll_auto_resume_init(dev, false);  // the tick may have switched it on since
    // The flash's own table asks for 512 us between a resume and the next suspend (so that the
    // erase gets on), its data sheet for 22 us after a suspend. The controller has one count for
    // both, each with its own unit of 4 or 128 SPI clocks: 25 us and 800 us.
    const uint32_t mhz = ((spi_flash_hal_context_t *)chip->host)->freq_mhz, count = dev->ctrl1.cs_hold_dly_res;
    dev->ctrl1.cs_hold_dly_res = (25 * mhz + 3) / 4;
    dev->sus_status.flash_pes_dly_128 = 0;
    bool clean = false;
    for (uint32_t left = timeout_us;;) {
        while (!spi1_free(dev)) {
        }
        const bool before = spimem_flash_ll_sus_status(dev);
        if (before) resume(dev);
        const uint32_t sr1 = before ? 1u : lm_pause_read_status(chip, CMD_RDSR);
        const uint32_t sr2 = sr1 & 1u ? 0u : lm_pause_read_status(chip, CMD_RDSR2);
        const uint32_t sr1b = sr1 & 1u ? 1u : lm_pause_read_status(chip, CMD_RDSR);
        const lm_pause_verdict_t v = lm_pause_look(before, sr1, sr2, sr1b, spimem_flash_ll_sus_status(dev));
        if (v == LM_PAUSE_DONE && s_op.capped && !clean) {
            // With the automatic resume back on, two short pauses could hide a running erase from
            // one look. The flash isn't paused again within 800 us of a resume: look twice.
            clean = true;
            continue;
        }
        clean = false;
        if (v == LM_PAUSE_DONE) {
            // WEL still set: the flash didn't take the command (as the stock wait reports it).
            ret = chip->busy == 1 && (sr1 & 2u) != 0 ? ESP_ERR_NOT_SUPPORTED : ESP_OK;
            chip->busy = 0;
            break;
        }
        if (v == LM_PAUSE_BY_CHIP) resume(dev);  // paused, and the controller doesn't know
        if (limited && left == 0) break;
        const uint32_t d = limited && left < 20 ? left : 20;
        chip->os_func->delay_us(chip->os_func_data, d);
        if (limited) left -= d;
    }
    lm_pause_end(&s_op);
    while (!spi1_free(dev)) {
    }
    dev->ctrl1.cs_hold_dly_res = count;
    dev->sus_status.flash_pes_dly_128 = 1;
    return ret;
}

IRAM_ATTR void lm_one_pause_tick(void)
{
    if (!s_on) return;
    spi_mem_dev_t *dev = spi1();
    const bool paused = spimem_flash_ll_sus_status(dev);
    if (paused && !spi1_free(dev)) return;  // in a millisecond
    if (lm_pause_tick(&s_op, paused)) {
        // This can hit the wait's own change of the same register: then the next tick does it
        // again, and a second resume command does nothing to a flash that runs.
        spimem_flash_ll_auto_resume_init(dev, true);  // until the next operation sets the mode
        if (paused) spimem_flash_ll_resume(dev);
    }
}

void lm_one_pause_install(esp_flash_t *chip)
{
    s_drv = *chip->chip_drv;
    s_drv.wait_idle = lm_pause_wait_idle;
    chip->chip_drv = &s_drv;
    ((spi_flash_hal_context_t *)chip->host)->flags &= ~SPI_FLASH_HOST_CONTEXT_FLAG_AUTO_RESUME;
    s_on = true;
}

#endif  // CONFIG_IDF_TARGET_ESP32C6
