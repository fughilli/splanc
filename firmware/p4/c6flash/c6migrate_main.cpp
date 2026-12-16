// Bring-up and bench image (docs/design/c6-sdio-dfu.md §6): move the board's C6 onto our
// flasher + front end without the IO9 bodge, and run the recovery drills, one console
// command at a time. Nothing happens until a command: every step is the operator's call.
// The P4 player never migrates a C6 (link_transport.cpp): only this image does, until the
// whole path has been proven on hardware.
//
// Console (one line each, on the CH343 UART or the P4's USB):
//   C6 STATUS   who answers on SDIO: the front end (its image SHA, features) or the flasher
//   C6 MIGRATE  factory C6 (ESP-Hosted) -> flasher + our table -> front end (one time)
//   C6 DFU      ask the front end for the flasher (else the D2 strap + reset), write the front
//               end, boot it: the player's regular update
//   C6 RECOVER  D2 strap + reset only (a stuck front end), then as C6 DFU
//   C6 STUCK    install a front end stand-in that hangs (C6 RECOVER must get it back)
//   C6 TEAR     start a front-end write and cut it (4 KB of 0xFF at ota_0), then reset: the
//               C6 must come back in the flasher
//   C6 BRINGUP  boards WITH the IO9 bodge only: the ROM path writes the full bundle
//   C6 RESET    EN pulse, no strap
//   C6 PROBE    D2 held high through a reset, then report each second for 45 s whether the
//               C6 answers SDIO card init
#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_log.h>
#include <stdio.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"
#include "firmware/p4/c6flash/c6_bundle_full_res.h"
#include "firmware/p4/c6flash/c6_bundle_stuck_res.h"
#include "firmware/p4/c6flash/c6_bundle_tear_res.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/p4/c6flash/c6dfu_client.h"

namespace {

const C6Bundle kFull = {reinterpret_cast<const uint8_t*>(c6_full_bin), c6_full_bin_len};
const C6Bundle kStuck = {reinterpret_cast<const uint8_t*>(c6_stuck_bin), c6_stuck_bin_len};
const C6Bundle kTear = {reinterpret_cast<const uint8_t*>(c6_tear_bin), c6_tear_bin_len};
constexpr const C6Pins& kPins = kWaveshareP4Wifi6;

char g_line[96];
size_t g_n = 0;

bool is(const char* l, const char* cmd) { return strstr(l, cmd) != nullptr; }

void hex8(const uint8_t* p) {
  for (int i = 0; p && i < 4; i++) printf("%02x", p[i]);
}

int status() {
  uint8_t features = 0, sha[32] = {};
  const int rc = c6dfu_hello(kPins, 20000, &features, sha, printf);
  c6dfu_close();
  if (rc) return rc;
  printf("c6migrate: HELLO from %s, image ", features & LK_FE_FLASHER ? "the FLASHER" : "a front end");
  hex8(sha);
  printf(" (this P4 carries front end ");
  hex8(c6_bundle_app_sha(kFull));
  printf("), features 0x%02x\n", features);
  return 0;
}

// Into the flasher, write `bundle`'s front-end-side images, boot ota_0.
int dfu(const C6Bundle& bundle, bool strap_only) {
  C6DfuInfo info = {};
  int rc;
  if (strap_only) {
    c6dfu_strap_reset(kPins);
    rc = c6dfu_open(kPins, 10000, &info, printf);
  } else {
    rc = c6dfu_enter(kPins, &info, printf);
  }
  if (rc) return rc;
  rc = c6dfu_install(bundle, printf);
  if (rc) c6dfu_close();
  return rc;
}

int tear() {
  C6DfuInfo info = {};
  int rc = c6dfu_enter(kPins, &info, printf);
  if (rc) return rc;
  uint32_t size = 0;
  const uint8_t* md5 = nullptr;
  uint8_t* img = c6_bundle_inflate(kTear, 0x70000, &size, &md5);
  rc = img ? c6dfu_write_image(0x70000, img, size, md5, nullptr, printf) : C6DFU_R_BUNDLE;
  free(img);
  c6dfu_close();
  if (rc) return rc;
  printf("c6migrate: ota_0 torn; resetting the C6 (no strap)\n");
  c6_reset_normal(kPins);
  rc = c6dfu_open(kPins, 15000, &info, printf);
  if (rc == 0) printf("c6migrate: back in the flasher after the torn write: PASS\n");
  c6dfu_close();
  return rc;
}

void command(const char* l) {
  int rc = 0;
  printf(">>> %s\n", l);
  if (is(l, "C6 STATUS")) {
    rc = status();
  } else if (is(l, "C6 MIGRATE")) {
    rc = c6_migrate_hosted(kPins, kFull, printf);
  } else if (is(l, "C6 DFU")) {
    rc = dfu(kFull, false);
  } else if (is(l, "C6 RECOVER")) {
    rc = dfu(kFull, true);
  } else if (is(l, "C6 STUCK")) {
    rc = dfu(kStuck, false);
  } else if (is(l, "C6 TEAR")) {
    rc = tear();
  } else if (is(l, "C6 BRINGUP")) {
    rc = c6_flash(kWaveshareP4Wifi6Bodged, kFull, printf);
  } else if (is(l, "C6 RESET")) {
    c6_reset_normal(kPins);
  } else if (is(l, "C6 PROBE")) {
    // D2 driven high through the reset: no strap can be seen.
    const gpio_num_t d2 = (gpio_num_t)kPins.d2;
    c6_reset_normal(kPins);
    gpio_reset_pin(d2);
    gpio_set_direction(d2, GPIO_MODE_OUTPUT);
    gpio_set_level(d2, 1);
    for (int t = 1; t <= 45; t++) {
      vTaskDelay(pdMS_TO_TICKS(1000));
      esp_log_level_set("*", ESP_LOG_NONE);
      const bool up = c6_card_answers(kPins);
      esp_log_level_set("*", ESP_LOG_ERROR);
      printf("c6migrate: t=%2d s SDIO %s\n", t, up ? "ANSWERS" : "-");
    }
  } else {
    printf("c6migrate: commands: C6 STATUS | C6 MIGRATE | C6 DFU | C6 RECOVER | C6 STUCK | C6 TEAR | C6 BRINGUP |"
           " C6 RESET | C6 PROBE\n");
    return;
  }
  printf("c6migrate: %s -> RESULT %d\n", l, rc);
}

}  // namespace

// Lines come from either console: UART0 (the board's USB-UART bridge; Serial0 with
// ARDUINO_USB_CDC_ON_BOOT) or the P4's own USB (Serial).
void take(int ch) {
  if (ch == '\r' || ch == '\n') {
    g_line[g_n] = 0;
    if (g_n) command(g_line);
    g_n = 0;
  } else if (g_n + 1 < sizeof g_line) {
    g_line[g_n++] = (char)ch;
  }
}

void setup() {
  Serial.begin(115200);
  Serial0.begin(115200);
  delay(300);
  const uint8_t* sha = c6_bundle_app_sha(kFull);
  printf("c6migrate: front end bundle %u B, app ELF sha ", (unsigned)kFull.len);
  for (int i = 0; sha && i < 8; i++) printf("%02x", sha[i]);
  printf("\n");
  command("help");
}

void loop() {
  while (Serial0.available()) take(Serial0.read());
  while (Serial.available()) take(Serial.read());
  delay(10);
}
