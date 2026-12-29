// The ESP-IDF surface the P4 <-> C6 link code uses (frontend_link.cpp on the C6,
// link_transport.cpp on the P4), faked for the host link simulation (link_sim.h). Both
// chips' sources compile against this unchanged; sim.cc implements it over one in-memory
// SDIO bus and one virtual clock.
//
// Only what those two files touch is here. The C6 side uses the SDIO slave driver; the
// P4 side uses the SDMMC host + ESSL. The calls are disjoint, which is how the bus knows
// which chip is calling.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_INVALID_ARG 0x102
#define ESP_ERR_NOT_FOUND 0x105
#define ESP_ERR_TIMEOUT 0x107
#define ESP_ERR_NOT_FINISHED 0x10c

// -- clock ---------------------------------------------------------------------------
int64_t esp_timer_get_time(void);

// -- heap ----------------------------------------------------------------------------
#define MALLOC_CAP_DMA (1 << 3)
#define MALLOC_CAP_8BIT (1 << 2)
#define MALLOC_CAP_INTERNAL (1 << 11)
#define MALLOC_CAP_SPIRAM (1 << 10)
extern bool g_no_dma_heap;  // sim.cc: internal DMA allocations fail
inline void *heap_caps_malloc(size_t n, uint32_t caps) {
  return (caps & MALLOC_CAP_DMA) && g_no_dma_heap ? nullptr : malloc(n);
}
void heap_caps_free(void *p);  // sim.cc: counts the card's aligned buffers
// 64 KiB free (room for the P4's shared-effect load stack), none of DMA when g_no_dma_heap.
inline size_t heap_caps_get_free_size(uint32_t caps) { return (caps & MALLOC_CAP_DMA) && g_no_dma_heap ? 0 : 64 * 1024; }
inline size_t heap_caps_get_largest_free_block(uint32_t) { return 0; }

// -- FreeRTOS (one thread: mutexes always succeed; a delay runs the other chip) --------
typedef uint32_t TickType_t;
typedef int BaseType_t;
#define pdTRUE 1
#define pdFALSE 0
#define portMAX_DELAY 0xffffffffu
#define pdMS_TO_TICKS(ms) ((TickType_t)(ms))
struct FakeSemaphore {
  int held;
};
typedef FakeSemaphore *SemaphoreHandle_t;
typedef FakeSemaphore StaticSemaphore_t;
inline SemaphoreHandle_t xSemaphoreCreateMutex(void) { return new FakeSemaphore{0}; }
inline SemaphoreHandle_t xSemaphoreCreateMutexStatic(StaticSemaphore_t *m) {
  m->held = 0;
  return m;
}
inline BaseType_t xSemaphoreTake(SemaphoreHandle_t, TickType_t) { return pdTRUE; }
inline BaseType_t xSemaphoreGive(SemaphoreHandle_t) { return pdTRUE; }
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define taskENTER_CRITICAL(mux) ((void)(mux))
#define taskEXIT_CRITICAL(mux) ((void)(mux))
void vTaskDelay(TickType_t ticks);  // P4 side only (sdio_open, netstack_setup)

// -- app description (the C6's HELLO carries its ELF SHA-256) ------------------------
struct esp_app_desc_t {
  uint8_t app_elf_sha256[32];
};
const esp_app_desc_t *esp_app_get_description(void);

// -- C6: SDIO slave ------------------------------------------------------------------
typedef enum { SDIO_SLAVE_SEND_STREAM = 0, SDIO_SLAVE_SEND_PACKET = 1 } sdio_slave_sending_mode_t;
#define SDIO_SLAVE_FLAG_INTERNAL_PULLUP (1 << 3)
struct sdio_slave_config_t {
  sdio_slave_sending_mode_t sending_mode;
  int send_queue_size;
  size_t recv_buffer_size;
  uint32_t flags;
};
typedef void *sdio_slave_buf_handle_t;
esp_err_t sdio_slave_initialize(sdio_slave_config_t *cfg);
esp_err_t sdio_slave_start(void);
sdio_slave_buf_handle_t sdio_slave_recv_register_buf(uint8_t *start);
esp_err_t sdio_slave_recv_load_buf(sdio_slave_buf_handle_t h);
esp_err_t sdio_slave_recv_packet(sdio_slave_buf_handle_t *h, TickType_t wait);
uint8_t *sdio_slave_recv_get_buf(sdio_slave_buf_handle_t h, size_t *len);
esp_err_t sdio_slave_send_queue(uint8_t *addr, size_t len, void *arg, TickType_t wait);
esp_err_t sdio_slave_send_get_finished(void **arg, TickType_t wait);

// -- P4: SDMMC host + ESSL -----------------------------------------------------------
typedef int gpio_num_t;
#define GPIO_NUM_NC (-1)
#define SDMMC_HOST_SLOT_1 1
#define SDMMC_FREQ_DEFAULT 20000
#define SDMMC_HOST_FLAG_4BIT (1 << 1)
#define SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF (1 << 6)
#define SDMMC_SLOT_FLAG_INTERNAL_PULLUP (1 << 0)
struct sdmmc_host_t {
  int slot;
  int max_freq_khz;
  uint32_t flags;
  void *dma_aligned_buffer;  // sdmmc_card_init allocates it (ALLOC_ALIGNED_BUF); IDF never frees it
};
#define SDMMC_HOST_DEFAULT() (sdmmc_host_t{0, SDMMC_FREQ_DEFAULT, 0, nullptr})
struct sdmmc_slot_config_t {
  gpio_num_t clk, cmd, d0, d1, d2, d3, d4, d5, d6, d7;
  int width;
  uint32_t flags;
};
#define SDMMC_SLOT_CONFIG_DEFAULT() (sdmmc_slot_config_t{})
struct sdmmc_card_t {
  sdmmc_host_t host;  // a copy of the host config, as in IDF
};
esp_err_t sdmmc_host_init(void);
esp_err_t sdmmc_host_init_slot(int slot, const sdmmc_slot_config_t *cfg);
esp_err_t sdmmc_host_deinit(void);
esp_err_t sdmmc_card_init(const sdmmc_host_t *host, sdmmc_card_t *card);
#define SD_IO_CCCR_FN_ENABLE 0x02
#define SD_IO_CCCR_FN_READY 0x03
esp_err_t sdmmc_io_read_byte(sdmmc_card_t *card, uint32_t function, uint32_t reg, uint8_t *out_byte);
esp_err_t sdmmc_io_write_byte(sdmmc_card_t *card, uint32_t function, uint32_t reg, uint8_t in_byte, uint8_t *out_byte);

struct essl_dev_t;
typedef essl_dev_t *essl_handle_t;
struct essl_sdio_config_t {
  sdmmc_card_t *card;
  int recv_buffer_size;
};
esp_err_t essl_sdio_init_dev(essl_handle_t *out, const essl_sdio_config_t *cfg);
esp_err_t essl_sdio_deinit_dev(essl_handle_t h);
esp_err_t essl_init(essl_handle_t h, uint32_t wait_ms);
esp_err_t essl_get_rx_data_size(essl_handle_t h, uint32_t *out, uint32_t wait_ms);
esp_err_t essl_get_packet(essl_handle_t h, void *out, size_t size, size_t *got, uint32_t wait_ms);
esp_err_t essl_send_packet(essl_handle_t h, const void *start, size_t len, uint32_t wait_ms);

// -- P4: console UART (never has input here) -----------------------------------------
#define UART_NUM_0 0
#define UART_PIN_NO_CHANGE (-1)
#define U0RXD_GPIO_NUM 38
inline bool uart_is_driver_installed(int) { return true; }
inline esp_err_t uart_driver_install(int, int, int, int, void *, int) { return ESP_OK; }
inline esp_err_t uart_set_pin(int, int, int, int, int) { return ESP_OK; }
inline int uart_read_bytes(int, uint8_t *, uint32_t, TickType_t) { return 0; }

// -- P4: a function on a stack of its own (runs in place here) -----------------------
inline void esp_execute_shared_stack_function(SemaphoreHandle_t, void *, size_t, void (*fn)(void)) { fn(); }
