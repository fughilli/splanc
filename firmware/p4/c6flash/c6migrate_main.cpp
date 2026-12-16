// Bring-up and bench image (docs/design/c6-sdio-dfu.md): bring the board's C6 onto the
// front end this image carries, without the IO9 bodge, then take commands on the console.
//
// Nothing happens until a command (a bench tool: each step is the operator's call). The P4
// player runs the same sequence at boot by itself (link_transport.cpp).
//
// Console (one line each):
//   C6 BRINGUP  what the player does: strap + reset and flash (our C6 images enter the ROM
//               downloader on the SDIO D2 strap; a C6 in its rescue app is already there);
//               no downloader answering = a factory C6: the ESP-Hosted migration
//   C6 DFU      strap + reset, then flash the front end bundle
//   C6 MIGRATE  the ESP-Hosted migration (a factory C6)
//   C6 RESET    EN pulse, no strap
//   C6 STUCK    flash a front end stand-in that hangs (the strap must get it back: C6 DFU)
//   C6 TEAR     erase the front end's first 4 KB (the bootloader falls back to the rescue app)
#include <Arduino.h>
#include <stdio.h>
#include <string.h>

#include "firmware/p4/c6flash/c6_bundle_frontend_res.h"
#include "firmware/p4/c6flash/c6_bundle_stuck_res.h"
#include "firmware/p4/c6flash/c6_bundle_tear_res.h"
#include "firmware/p4/c6flash/c6_flasher.h"

namespace {

const C6Bundle kFrontend = {reinterpret_cast<const uint8_t*>(c6_bundle_bin), c6_bundle_bin_len};
const C6Bundle kStuck = {reinterpret_cast<const uint8_t*>(c6_stuck_bin), c6_stuck_bin_len};
const C6Bundle kTear = {reinterpret_cast<const uint8_t*>(c6_tear_bin), c6_tear_bin_len};

int bring_up() {
  int rc = c6_flash(kWaveshareP4Wifi6, kFrontend, C6_ENTER_STRAP, printf);
  if (c6_flash_no_downloader(rc)) {
    printf("c6migrate: no ROM downloader on the strap: trying the ESP-Hosted migration\n");
    rc = c6_migrate_hosted(kWaveshareP4Wifi6, kFrontend, printf);
  }
  printf("c6migrate: RESULT %d\n", rc);
  return rc;
}

char g_line[64];
size_t g_n = 0;

void command(const char* l) {
  int rc = 0;
  if (!strcmp(l, "C6 DFU")) {
    rc = c6_flash(kWaveshareP4Wifi6, kFrontend, C6_ENTER_STRAP, printf);
  } else if (!strcmp(l, "C6 MIGRATE")) {
    rc = c6_migrate_hosted(kWaveshareP4Wifi6, kFrontend, printf);
  } else if (!strcmp(l, "C6 BRINGUP")) {
    rc = bring_up();
  } else if (!strcmp(l, "C6 RESET")) {
    c6_reset_normal(kWaveshareP4Wifi6);
  } else if (!strcmp(l, "C6 STUCK")) {
    rc = c6_flash(kWaveshareP4Wifi6, kStuck, C6_ENTER_STRAP, printf);
  } else if (!strcmp(l, "C6 TEAR")) {
    rc = c6_flash(kWaveshareP4Wifi6, kTear, C6_ENTER_STRAP, printf);
  } else {
    printf("c6migrate: commands: C6 DFU | C6 MIGRATE | C6 BRINGUP | C6 RESET | C6 STUCK | C6 TEAR\n");
    return;
  }
  printf("c6migrate: %s -> RESULT %d\n", l, rc);
}

}  // namespace

void setup() {
  Serial.begin(115200);
  delay(300);
  const uint8_t* sha = c6_bundle_app_sha(kFrontend);
  printf("c6migrate: front end bundle %u B, app ELF sha ", (unsigned)kFrontend.len);
  for (int i = 0; sha && i < 8; i++) printf("%02x", sha[i]);
  printf("\n");
  command("help");
}

void loop() {
  while (Serial.available()) {
    const int ch = Serial.read();
    if (ch == '\r' || ch == '\n') {
      g_line[g_n] = 0;
      if (g_n) command(g_line);
      g_n = 0;
    } else if (g_n + 1 < sizeof g_line) {
      g_line[g_n++] = (char)ch;
    }
  }
  delay(10);
}
