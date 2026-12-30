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
//   C6 ROMERASE <off>,<len>  boards WITH the IO9 bodge only: the ROM path erases that range
//               (hex, 4 KB-aligned; len 0 = only report its MD5, a probe of the wire), resets
//   C6 RESET    EN pulse, no strap
//   C6 PEEK     bench diagnostics on a running flasher (no reset): which 4 KB sectors of the
//               factory slot hold the bundle's flasher, are erased, or hold something else;
//               then one timed erase + write + MD5 on a scratch sector (0x6F000)
//   C6 SCRATCH <hex>[,<hex>]  scratch erase/write/MD5 at each offset (a running flasher)
//   C6 MD5 <off>,<len>[,...]  the flasher's MD5 of each range (a running flasher)
//   C6 BLIND    recovery: replace a flasher that can't read (see blind())
//   C6 CHECK    into the flasher, then read only: the layout, and the MD5 of the bootloader,
//               the table and the flasher against this image's
//   C6 WIPE [<MD5>[,<MD5>]]  CHECK, then erase all but those three and read it back blank
//               (c6_wipe.h). Nothing is erased unless the layout and the table are ours. A
//               flasher or bootloader that isn't this image's (an older migration's flasher,
//               the factory's bootloader) must be named by its full MD5. The C6 stays in the
//               flasher
//   C6 PROBE    D2 held high through a reset, then report each second for 45 s whether the
//               C6 answers SDIO card init
#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_log.h>
#include <esp_rom_md5.h>
#include <esp_timer.h>
#include <stdio.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"
#include "firmware/p4/c6flash/c6_bundle_full_res.h"
#include "firmware/p4/c6flash/c6_bundle_stuck_res.h"
#include "firmware/p4/c6flash/c6_bundle_tear_res.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/p4/c6flash/c6_wipe.h"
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

void md5_local(const uint8_t* p, size_t n, uint8_t out[16]) {
  md5_context_t c;
  esp_rom_md5_init(&c);
  esp_rom_md5_update(&c, p, n);
  esp_rom_md5_final(out, &c);
}

// Erase one sector at `kScratch`, check it is blank, write 4000 B of `img`, check them.
void scratch(uint32_t kScratch, const uint8_t* img) {
  static uint8_t ff[C6DFU_SECTOR];
  memset(ff, 0xff, sizeof ff);
  int rc;
  printf("c6migrate: scratch sector 0x%x\n", (unsigned)kScratch);
  // One scratch sector, inside the factory slot past the flasher image (ESP-Hosted's ota_0,
  // already overwritten): erase, check blank, write 4000 B of the flasher, check.
  uint8_t have[16], want[16], blank[16];
  md5_local(ff, C6DFU_SECTOR, blank);
  md5_local(img, C6DFU_WRITE_MAX, want);
  int64_t t = esp_timer_get_time();
  rc = c6dfu_erase(kScratch, C6DFU_SECTOR, printf);
  printf("c6migrate: scratch erase rc %d in %u us\n", rc, (unsigned)(esp_timer_get_time() - t));
  rc = c6dfu_md5(kScratch, C6DFU_SECTOR, have, printf);
  printf("c6migrate: scratch after erase: %s\n", rc ? "no reply" : !memcmp(have, blank, 16) ? "BLANK" : "NOT blank");
  t = esp_timer_get_time();
  rc = c6dfu_write(kScratch, img, C6DFU_WRITE_MAX, printf);
  printf("c6migrate: scratch write rc %d in %u us\n", rc, (unsigned)(esp_timer_get_time() - t));
  rc = c6dfu_md5(kScratch, C6DFU_WRITE_MAX, have, printf);
  printf("c6migrate: scratch after write: %s (", rc ? "no reply" : !memcmp(have, want, 16) ? "MATCHES" : "DIFFERS");
  hex8(have);
  printf(" vs ");
  hex8(want);
  printf(")\n");
  // The same 4000 B read back in 500-byte pieces: where it differs.
  for (uint32_t at = 0; at < C6DFU_WRITE_MAX; at += 500) {
    uint8_t w[16];
    md5_local(img + at, 500, w);
    if (c6dfu_md5(kScratch + at, 500, have, printf) == 0 && memcmp(have, w, 16)) {
      uint8_t b[16];
      md5_local(ff, 500, b);
      printf("c6migrate:   +%u..%u differs%s\n", (unsigned)at, (unsigned)(at + 500), memcmp(have, b, 16) ? "" : " (still erased)");
    }
  }
}

int peek() {
  C6DfuInfo info = {};
  int rc = c6dfu_open(kPins, 5000, &info, printf);
  if (rc) return rc;
  uint32_t size = 0;
  const uint8_t* md5 = nullptr;
  uint8_t* img = c6_bundle_inflate(kFull, C6_FLASHER_OFFSET, &size, &md5);
  static uint8_t ff[C6DFU_SECTOR];
  memset(ff, 0xff, sizeof ff);
  if (!img) return C6DFU_R_BUNDLE;
  // Sector map of the factory slot against the bundle's flasher: '=' its bytes, '.' erased,
  // 'x' anything else, '?' no reply.
  char map[128] = {};
  const uint32_t secs = (size + C6DFU_SECTOR - 1) / C6DFU_SECTOR;
  int same = 0, erased = 0, other = 0;
  for (uint32_t i = 0; i < secs && i < sizeof map - 1; i++) {
    const uint32_t n = size - i * C6DFU_SECTOR < C6DFU_SECTOR ? size - i * C6DFU_SECTOR : C6DFU_SECTOR;
    uint8_t have[16], want[16], blank[16];
    md5_local(img + i * C6DFU_SECTOR, n, want);
    md5_local(ff, n, blank);
    if (c6dfu_md5(C6_FLASHER_OFFSET + i * C6DFU_SECTOR, n, have, printf)) {
      map[i] = '?';
    } else if (!memcmp(have, want, 16)) {
      map[i] = '=';
      same++;
    } else if (!memcmp(have, blank, 16)) {
      map[i] = '.';
      erased++;
    } else {
      map[i] = 'x';
      other++;
    }
  }
  printf("c6migrate: 0x%x map (%u sectors: %d flasher, %d erased, %d other)\nc6migrate: %s\n",
         (unsigned)C6_FLASHER_OFFSET, (unsigned)secs, same, erased, other, map);
  scratch(0x6F000, img);
  free(img);
  c6dfu_close();
  return 0;
}

// Recovery for a flasher that can't read its flash (the QIO-read bug, c6dfu_flash_dio.cpp)
// running on ESP-Hosted's layout from a slot clear of 0x10000: its writes and erases land,
// only its reads (MD5, image checks) are garbage. Write the bundle's flasher at 0x10000
// without verifying, blank 0x9000..0x10000 (ESP-Hosted's nvs/otadata/phy_init), restart: the
// bootloader boots ota_0 = the new flasher (if that image were bad, it falls back to the old
// one). Then check by MD5 that the new one reads. C6 MIGRATE carries on from there.
int blind() {
  C6DfuInfo info = {};
  int rc = c6dfu_open(kPins, 5000, &info, printf);
  if (rc) return rc;
  uint32_t size = 0;
  const uint8_t* md5 = nullptr;
  uint8_t* img = c6_bundle_inflate(kFull, C6_FLASHER_OFFSET, &size, &md5);
  if (!img) return C6DFU_R_BUNDLE;
  if (info.layout != C6DFU_LAYOUT_FOREIGN || info.run_off < C6_FLASHER_OFFSET + size) {
    printf("c6migrate: C6 BLIND is for a flasher on ESP-Hosted's layout above 0x%x\n", (unsigned)(C6_FLASHER_OFFSET + size));
    free(img);
    c6dfu_close();
    return C6DFU_R_LAYOUT;
  }
  const int64_t t0 = esp_timer_get_time();
  rc = c6dfu_erase(C6_FLASHER_OFFSET, size, printf);
  for (uint32_t at = 0; rc == 0 && at < size; at += C6DFU_WRITE_MAX)
    rc = c6dfu_write(C6_FLASHER_OFFSET + at, img + at, size - at < C6DFU_WRITE_MAX ? size - at : C6DFU_WRITE_MAX, printf);
  printf("c6migrate: blind write of the flasher at 0x%x: rc %d in %u ms\n", (unsigned)C6_FLASHER_OFFSET, rc,
         (unsigned)((esp_timer_get_time() - t0) / 1000));
  if (rc == 0) rc = c6dfu_erase(0x9000, 0x7000, printf);
  printf("c6migrate: 0x9000..0x10000 erased: rc %d; restarting the C6\n", rc);
  if (rc) {
    free(img);
    c6dfu_close();
    return rc;
  }
  if (c6dfu_boot(C6DFU_BOOT_RESTART, printf)) c6_reset_normal(kPins);
  rc = c6dfu_open(kPins, 20000, &info, printf);
  if (rc == 0) {
    uint8_t have[16];
    rc = c6dfu_md5(C6_FLASHER_OFFSET, size, have, printf);
    const bool ok = rc == 0 && !memcmp(have, md5, 16);
    printf("c6migrate: flasher at 0x%x reads back %s\n", (unsigned)C6_FLASHER_OFFSET, ok ? "RIGHT (MD5 matches)" : "WRONG");
    if (rc == 0 && !ok) rc = C6DFU_R_VERIFY;
  }
  free(img);
  c6dfu_close();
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

// The C6's MD5 over the bundle's image at `off`, next to the bundle's: 1 same, 0 different,
// < 0 an error. `hex` (33 bytes) gets the C6's.
int same_as_bundle(const char* name, uint32_t off, char* hex) {
  uint32_t size = 0, zsize = 0;
  const uint8_t *z = nullptr, *want = nullptr;
  if (!c6_bundle_image(kFull, off, &size, &z, &zsize) || !c6_bundle_md5(kFull, off, &want)) return C6DFU_R_BUNDLE;
  uint8_t have[16];
  if (const int rc = c6dfu_md5(off, size, have, printf)) return rc;
  for (int i = 0; i < 16; i++) snprintf(hex + 2 * i, 3, "%02x", have[i]);
  const bool same = memcmp(have, want, 16) == 0;
  printf("c6migrate: %s 0x%x+%u md5 %s: %s\n", name, (unsigned)off, (unsigned)size, hex,
         same ? "this image's" : "NOT this image's");
  return same;
}

// The session is left open on 0. `named`: MD5s to accept for a flasher or a bootloader that
// isn't this image's.
int check(const char* named, bool strict) {
  C6DfuInfo info = {};
  const int rc = c6dfu_enter(kPins, &info, printf);
  if (rc) return rc;
  if (info.layout != C6DFU_LAYOUT_OURS || info.flash_size != C6_WIPE_FLASH_END) return C6DFU_R_LAYOUT;
  char table_md5[33] = "", flasher_md5[33] = "", boot_md5[33] = "";
  const int table = same_as_bundle("table", 0x8000, table_md5);
  const int flasher = same_as_bundle("flasher", C6_FLASHER_OFFSET, flasher_md5);
  const int boot = same_as_bundle("bootloader", 0x0, boot_md5);
  for (int r : {table, flasher, boot})
    if (r < 0) return r;
  if (!strict) return 0;
  return table && (flasher || strstr(named, flasher_md5)) && (boot || strstr(named, boot_md5)) ? 0 : C6DFU_R_VERIFY;
}

// The MD5 of everything C6 WIPE keeps, whole regions (not only our images' lengths).
int kept_md5(uint8_t out[3][16]) {
  static_assert(sizeof kC6WipeKeep / sizeof kC6WipeKeep[0] == 3);
  for (int k = 0; k < 3; k++) {
    if (const int rc = c6dfu_md5(kC6WipeKeep[k].off, kC6WipeKeep[k].len, out[k], printf)) return rc;
    printf("c6migrate: kept %s 0x%x+0x%x md5 ", kC6WipeKeep[k].name, (unsigned)kC6WipeKeep[k].off,
           (unsigned)kC6WipeKeep[k].len);
    for (int i = 0; i < 16; i++) printf("%02x", out[k][i]);
    printf("\n");
  }
  return 0;
}

int wipe(const char* named) {
  uint8_t before[3][16], after[3][16];
  int rc = check(named, true);
  if (rc == 0) rc = kept_md5(before);
  if (rc) {
    printf("c6migrate: NOTHING erased\n");
    return rc;
  }
  const C6WipeOps ops = {
      nullptr,
      [](void*, uint32_t off, uint32_t len) { return c6dfu_erase(off, len, printf); },
      [](void*, uint32_t off, uint32_t len, uint8_t out[16]) { return c6dfu_md5(off, len, out, printf); },
      [](void*, uint32_t len, uint8_t out[16]) {
        static uint8_t ff[C6DFU_SECTOR];
        memset(ff, 0xff, sizeof ff);
        md5_context_t c;
        esp_rom_md5_init(&c);
        for (uint32_t at = 0; at < len; at += sizeof ff) esp_rom_md5_update(&c, ff, sizeof ff);
        esp_rom_md5_final(out, &c);
      },
      [](void*) {
        c6dfu_close();
        c6_reset_normal(kPins);
        C6DfuInfo info = {};
        const int r = c6dfu_open(kPins, 15000, &info, printf);
        printf("c6migrate: restarted with a blank otadata: %s\n", r ? "NO flasher, stopping here" : "the flasher answers");
        return r ? r : info.layout == C6DFU_LAYOUT_OURS ? 0 : (int)C6DFU_R_LAYOUT;
      },
      [](void*, const C6Range& r) {
        printf("c6migrate: %s 0x%x+0x%x BLANK\n", r.name, (unsigned)r.off, (unsigned)r.len);
      },
  };
  const int64_t t0 = esp_timer_get_time();
  rc = c6_wipe(ops);
  printf("c6migrate: wipe rc %d in %u ms\n", rc, (unsigned)((esp_timer_get_time() - t0) / 1000));
  if (rc == 0) rc = kept_md5(after);
  if (rc) return rc;
  const bool same = memcmp(before, after, sizeof before) == 0;
  printf("c6migrate: bootloader, table and flasher %s\n", same ? "UNCHANGED" : "CHANGED");
  return same ? 0 : (int)C6DFU_R_VERIFY;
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
  } else if (is(l, "C6 ROMERASE")) {
    char* e;
    const char* p = strstr(l, "ROMERASE") + 8;
    const unsigned long off = strtoul(p, &e, 16);
    const unsigned long len = *e == ',' ? strtoul(e + 1, &e, 16) : 0;
    rc = c6_rom_erase(kWaveshareP4Wifi6Bodged, (uint32_t)off, (uint32_t)len, printf);
  } else if (is(l, "C6 RESET")) {
    c6_reset_normal(kPins);
  } else if (is(l, "C6 SCRATCH")) {
    // C6 SCRATCH <hex offset>[,<hex offset>...]: scratch() on each, on a running flasher.
    C6DfuInfo info = {};
    rc = c6dfu_open(kPins, 5000, &info, printf);
    uint32_t size = 0;
    const uint8_t* md5 = nullptr;
    uint8_t* img = rc ? nullptr : c6_bundle_inflate(kFull, C6_FLASHER_OFFSET, &size, &md5);
    for (const char* p = strstr(l, "SCRATCH") + 7; img && *p;) {
      char* e;
      const unsigned long off = strtoul(p, &e, 16);
      if (e == p) break;
      scratch((uint32_t)off & ~(C6DFU_SECTOR - 1), img);
      p = *e ? e + 1 : e;
    }
    free(img);
    c6dfu_close();
  } else if (is(l, "C6 MD5")) {
    // C6 MD5 <hex off>,<hex len>[,<hex off>,<hex len>...]: the flasher's MD5 of each range,
    // next to the bundle flasher's MD5 over the same length (a running flasher).
    C6DfuInfo info = {};
    rc = c6dfu_open(kPins, 5000, &info, printf);
    uint32_t size = 0;
    const uint8_t* md5 = nullptr;
    uint8_t* img = rc ? nullptr : c6_bundle_inflate(kFull, C6_FLASHER_OFFSET, &size, &md5);
    for (const char* p = strstr(l, "MD5") + 3; img && *p;) {
      char* e;
      const unsigned long off = strtoul(p, &e, 16);
      if (e == p || *e != ',') break;
      const unsigned long len = strtoul(e + 1, &e, 16);
      uint8_t have[16], want[16];
      const int r1 = c6dfu_md5(off, len, have, printf);
      md5_local(img, len < size ? len : size, want);
      printf("c6migrate: md5 0x%lx+0x%lx: ", off, len);
      if (r1) printf("rc %d", r1);
      for (int i = 0; !r1 && i < 16; i++) printf("%02x", have[i]);
      printf("  (bundle flasher[0..0x%lx]: ", len < size ? len : (unsigned long)size);
      for (int i = 0; i < 16; i++) printf("%02x", want[i]);
      printf(")\n");
      p = *e ? e + 1 : e;
    }
    free(img);
    c6dfu_close();
  } else if (is(l, "C6 TRACE")) {
    c6dfu_trace = !c6dfu_trace;
    printf("c6migrate: SDIO trace %s\n", c6dfu_trace ? "on" : "off");
  } else if (is(l, "C6 BLIND")) {
    rc = blind();
  } else if (is(l, "C6 PEEK")) {
    rc = peek();
  } else if (is(l, "C6 CHECK")) {
    rc = check("", false);
    c6dfu_close();
  } else if (is(l, "C6 WIPE")) {
    rc = wipe(strstr(l, "WIPE") + 4);
    c6dfu_close();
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
           " C6 ROMERASE | C6 RESET | C6 PEEK | C6 MD5 | C6 SCRATCH | C6 BLIND | C6 PROBE | C6 CHECK | C6 WIPE\n");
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
