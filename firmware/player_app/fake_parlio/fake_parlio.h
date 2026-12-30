// What ws2812_parlio.cpp needs of the SDK, for ws2812_parlio_test.cc: every transmit lands in
// g_wire. Host only.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

#include <vector>

typedef int esp_err_t;
#define ESP_OK 0

typedef int gpio_num_t;
#define GPIO_NUM_NC (-1)
#define GPIO_MODE_OUTPUT 2
inline int gpio_set_direction(gpio_num_t, int) { return 0; }
inline int gpio_set_level(gpio_num_t, uint32_t) { return 0; }
#define SIG_GPIO_OUT_IDX 128
#define PARL_TX_DATA0_IDX 47
extern int g_data0_gpio;  // where a one-lane unit's data goes
inline void esp_rom_gpio_connect_out_signal(int gpio, int sig, bool, bool) {
  if (sig == PARL_TX_DATA0_IDX) g_data0_gpio = gpio;
}

#define MALLOC_CAP_DMA 1
#define MALLOC_CAP_INTERNAL 2
// The driver's one buffer, with a guard behind it.
extern uint8_t *g_guard;
constexpr size_t kGuard = 32;
inline void *heap_caps_aligned_alloc(size_t, size_t n, int) {
  uint8_t *p = static_cast<uint8_t *>(calloc(1, n + kGuard));
  g_guard = p + n;
  for (size_t i = 0; i < kGuard; i++) g_guard[i] = 0xA5;
  return p;
}

#define PARLIO_CLK_SRC_DEFAULT 0
#define PARLIO_SAMPLE_EDGE_POS 0
#define PARLIO_BIT_PACK_ORDER_LSB 0
struct parlio_tx_unit_config_t {
  int clk_src, clk_in_gpio_num;
  uint32_t output_clk_freq_hz;
  size_t data_width;
  int data_gpio_nums[2];
  int clk_out_gpio_num, valid_gpio_num;
  size_t trans_queue_depth, max_transfer_size;
  int sample_edge, bit_pack_order;
};
struct parlio_transmit_config_t {
  uint32_t idle_value;
};
struct FakeUnit {
  size_t width;
  uint32_t hz;
};
typedef FakeUnit *parlio_tx_unit_handle_t;
struct Wire {
  size_t width;
  uint32_t hz;
  int gpio;  // lane 0
  std::vector<uint8_t> bytes;
};
extern std::vector<Wire> g_wire;
inline esp_err_t parlio_new_tx_unit(const parlio_tx_unit_config_t *c, parlio_tx_unit_handle_t *u) {
  *u = new FakeUnit{c->data_width, c->output_clk_freq_hz};
  g_data0_gpio = c->data_gpio_nums[0];
  return ESP_OK;
}
inline esp_err_t parlio_tx_unit_enable(parlio_tx_unit_handle_t) { return ESP_OK; }
inline esp_err_t parlio_tx_unit_disable(parlio_tx_unit_handle_t) { return ESP_OK; }
inline esp_err_t parlio_del_tx_unit(parlio_tx_unit_handle_t u) {
  delete u;
  return ESP_OK;
}
inline esp_err_t parlio_tx_unit_transmit(parlio_tx_unit_handle_t u, const void *p, size_t bits,
                                         const parlio_transmit_config_t *) {
  const uint8_t *b = static_cast<const uint8_t *>(p);
  g_wire.push_back({u->width, u->hz, g_data0_gpio, std::vector<uint8_t>(b, b + bits / 8)});
  return ESP_OK;
}
inline esp_err_t parlio_tx_unit_wait_all_done(parlio_tx_unit_handle_t, int) { return ESP_OK; }
