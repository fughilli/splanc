// LED-badge bring-up probe: see BUILD.bazel.
#include <Arduino.h>
#include <FastLED.h>
#include <driver/i2c_master.h>

namespace {
constexpr int kLedPin = 8;
constexpr int kLeds = 100;
CRGB g_leds[kLeds];
// Free GPIOs on the badge (0/1/3 mic, 8 LEDs, 9 BOOT, 18/19 USB, 20/21 UART0).
const int kFree[] = {2, 4, 5, 6, 7, 10};

void scan(int sda, int scl) {
  i2c_master_bus_config_t bc = {};
  bc.i2c_port = 0;
  bc.sda_io_num = (gpio_num_t)sda;
  bc.scl_io_num = (gpio_num_t)scl;
  bc.clk_source = I2C_CLK_SRC_DEFAULT;
  bc.glitch_ignore_cnt = 7;
  bc.flags.enable_internal_pullup = true;
  i2c_master_bus_handle_t bus = nullptr;
  if (i2c_new_master_bus(&bc, &bus) != ESP_OK) {
    Serial.printf("[probe] sda %d scl %d: bus create failed\n", sda, scl);
    return;
  }
  String found;
  for (int a = 0x08; a < 0x78; a++) {
    if (i2c_master_probe(bus, a, 20) == ESP_OK) {
      char b[8];
      snprintf(b, sizeof b, " %02x", a);
      found += b;
      if (a == 0x6A || a == 0x6B) {
        i2c_device_config_t dc = {};
        dc.dev_addr_length = I2C_ADDR_BIT_LEN_7;
        dc.device_address = a;
        dc.scl_speed_hz = 100000;
        i2c_master_dev_handle_t d;
        if (i2c_master_bus_add_device(bus, &dc, &d) == ESP_OK) {
          uint8_t reg = 0x0F, who = 0;
          const esp_err_t e = i2c_master_transmit_receive(d, &reg, 1, &who, 1, 50);
          Serial.printf("[probe]   0x%02x WHO_AM_I = %02x (%s) e=%d\n", a, who,
                        who == 0x69 ? "LSM6DS3" : who == 0x6A ? "LSM6DSL/DS3TR-C" :
                        who == 0x6C ? "LSM6DSO" : "?", e);
          i2c_master_bus_rm_device(d);
        }
      }
    }
  }
  i2c_del_master_bus(bus);
  gpio_reset_pin((gpio_num_t)sda);
  gpio_reset_pin((gpio_num_t)scl);
  if (found.length()) Serial.printf("[probe] sda %d scl %d:%s\n", sda, scl, found.c_str());
}
}  // namespace

void setup() {
  Serial.begin(115200);
  FastLED.addLeds<WS2812B, kLedPin, GRB>(g_leds, kLeds);
  FastLED.setBrightness(255);
  // Dim corners: 0 red, 9 green, 90 blue, 99 white (raster order = top-left, row by row).
  g_leds[0] = CRGB(12, 0, 0);
  g_leds[9] = CRGB(0, 12, 0);
  g_leds[90] = CRGB(0, 0, 12);
  g_leds[99] = CRGB(6, 6, 6);
  FastLED.show();
}

void loop() {
  Serial.printf("[probe] scan start (t=%lu ms)\n", (unsigned long)millis());
  for (int s : kFree)
    for (int c : kFree)
      if (s != c) scan(s, c);
  Serial.printf("[probe] scan done\n");
  delay(3000);
}
