// The boot-progress mark: how far the app's last boot got, kept in RTC no-init RAM so the
// NEXT boot (the app's, or the OTA loader's after a rollback) can say where a boot died.
//
// Why: 2026-12-20 ota_gate caught app A dying on the loader -> app handback with nothing but
// `rst:0x8 (TG1_WDT_HPSYS)` and a ROM "Saved PC" inside the panic handler's register save: the
// panic handler itself never ran, the async log ring never drained, and the rollback then put
// the loader in charge. Field lamps rolled back the same way on 1.19.0. The mark turns the
// next such reset into "died at step N (<name>), reset reason X, PC Y".
//
// Rules:
// - The app writes `step` as setup() advances (one store + a crc, no locks: any core state
//   is fine), sets kClean once it has run kStableMs past setup() or before a planned
//   esp_restart (the shutdown handler), and leaves anything else for the next boot to find.
// - The loader (firmware/loader/loader_main.cpp) keeps the app's RTC no-init block out of its
//   heap (kKeepBytes at the start of LP RAM, where both images put .rtc_noinit), finds the
//   mark by magic + crc, stamps the reset reason and the ROM's saved PC it saw, and logs it.
// - The app's next boot reports it once (log + incident record, kind kIncidentKind) and
//   starts a fresh mark.
// Pure and host-testable (boot_mark_test.cc): no IDF.
#ifndef FIRMWARE_PLAYER_APP_BOOT_MARK_H_
#define FIRMWARE_PLAYER_APP_BOOT_MARK_H_

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

namespace lm_bootmark {

constexpr uint32_t kMagic = 0x4b4d4231u;  // "1BMK"
// The step that means "this boot finished (or restarted on purpose)": nothing to report.
constexpr uint16_t kClean = 0xffff;
// After setup() returns, the boot counts as finished once it has run this long.
constexpr uint32_t kStableMs = 30000;
// The bytes at the start of LP RAM the loader keeps out of its heap for the app's
// .rtc_noinit: this mark, the incident ring, the crash counter, the clock carry and the close
// store, pinned there in that order (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt;
// gate tests/test_rtc_keep.py). The retained device log follows them and is not kept.
constexpr size_t kKeepBytes = 2048;
// The incident ring's record kind for "the previous boot died" (incident_ring.h Kind).
constexpr uint8_t kIncidentKind = 10;

// Where a boot got to. Append-only (a field report names steps by number).
enum Step : uint16_t {
  kNone = 0,
  kStartup = 1,          // C++ constructors (before app_main / setup)
  kSetup = 2,            // setup() entered
  kConsole = 3,          // Serial + the log drain task
  kFlashSuspend = 4,     // lm_flash_auto_suspend_enable
  kOtaBoot = 5,          // ota_app_boot (otadata, NVS, crash counter)
  kLedStore = 6,         // led_store_begin
  kLedInit = 7,          // ws2812_init + the strip blank
  kPlayerInit = 8,       // mutexes, lm_player_init, board caps
  kFsRestore = 9,        // littlefs mount + restore
  kColorClock = 10,      // color correction, NVS prefs, clock, schedule, loops
  kIdentity = 11,        // MAC, names
  kHardwareConfig = 12,  // hardware_config_begin
  kSensors = 13,         // the sensor bus
  kBle = 14,             // improv_ble_begin
  kTls = 15,             // device key / cert
  kNetwork = 16,         // credentials, Wi-Fi policy, TX attenuation, netstack_setup
  kTasks = 17,           // power, render / xmit tasks, the rest of setup()
  kLoop = 18,            // setup() returned; the first kStableMs of loop()
  kSteps,
};

inline const char *step_name(uint16_t s) {
  static const char *const kNames[kSteps] = {
      "none",      "startup", "setup",   "console",  "flash_suspend", "ota_boot", "led_store",
      "led_init",  "player",  "fs",      "clock",    "identity",      "hw_config", "sensors",
      "ble",       "tls",     "network", "tasks",    "loop",
  };
  if (s == kClean) return "clean";
  return s < kSteps ? kNames[s] : "?";
}

// Mark.flags
enum Flag : uint8_t {
  kFlagLoaderSeen = 1 << 0,  // the loader found it (and stamped rst / pc)
  kFlagPanicPc = 1 << 1,     // pc came from the panic handler (else the ROM's saved PC)
};

// 24 B, little-endian; crc32 (IEEE, reflected) over bytes 0..19.
struct Mark {
  uint32_t magic;
  uint16_t step;
  uint16_t boots;  // boots counted while the mark stayed valid (a power-on restarts it)
  uint8_t rst;     // esp_reset_reason_t of the reset that ended the boot (0 = not known yet)
  uint8_t flags;
  uint16_t exc;    // panic exception, when the panic handler saw it (0 = none)
  uint32_t pc;     // the PC the boot died at (panic handler, or the ROM's saved PC)
  uint32_t fw;     // the firmware that wrote the mark (first 4 bytes of its git hash)
  uint32_t crc;
};
static_assert(sizeof(Mark) == 24, "boot mark v1 is 24 B");

inline uint32_t crc32(const void *data, size_t n) {
  const uint8_t *p = static_cast<const uint8_t *>(data);
  uint32_t c = 0xffffffffu;
  for (size_t i = 0; i < n; i++) {
    c ^= p[i];
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1u)));
  }
  return ~c;
}

inline uint32_t mark_crc(const Mark &m) { return crc32(&m, offsetof(Mark, crc)); }
inline bool valid(const Mark &m) { return m.magic == kMagic && m.crc == mark_crc(m); }
inline void seal(Mark *m) { m->crc = mark_crc(*m); }

// The previous boot did not finish: a mark that is valid and not clean.
inline bool died(const Mark &m) { return valid(m) && m.step != kClean; }

// Boot start (the app): copy the previous boot's mark to *prev (zeroed when invalid) and
// start this boot's at kStartup.
inline void begin(Mark *live, Mark *prev, uint32_t fw) {
  const bool ok = valid(*live);
  if (ok) {
    *prev = *live;
  } else {
    memset(prev, 0, sizeof *prev);
  }
  Mark m = {};
  m.magic = kMagic;
  m.step = kStartup;
  m.boots = ok ? (uint16_t)(live->boots + 1) : 1;
  m.fw = fw;
  seal(&m);
  *live = m;
}

// One store + a crc: cheap enough for every step of setup().
inline void step(Mark *live, uint16_t s) {
  if (live->magic != kMagic) return;
  live->step = s;
  seal(live);
}

// The panic handler's half: remember where it died (first panic only).
inline void panic_pc(Mark *live, uint32_t pc, uint16_t exc) {
  if (!valid(*live) || live->step == kClean || (live->flags & kFlagPanicPc)) return;
  live->pc = pc;
  live->exc = exc;
  live->flags |= kFlagPanicPc;
  seal(live);
}

// The loader: the app's mark inside its kept block (4-byte aligned scan), or nullptr.
inline Mark *find(void *base, size_t len) {
  uint8_t *p = static_cast<uint8_t *>(base);
  for (size_t off = 0; off + sizeof(Mark) <= len; off += 4) {
    Mark *m = reinterpret_cast<Mark *>(p + off);
    if (m->magic == kMagic && valid(*m)) return m;
  }
  return nullptr;
}

// The loader, on a mark that died and hasn't been seen: stamp the reset reason and (unless the
// panic handler already gave one) the ROM's saved PC. True when it was newly seen.
inline bool loader_stamp(Mark *m, uint8_t rst, uint32_t rom_saved_pc) {
  if (!died(*m) || (m->flags & kFlagLoaderSeen)) return false;
  m->rst = rst;
  if (!(m->flags & kFlagPanicPc)) m->pc = rom_saved_pc;
  m->flags |= kFlagLoaderSeen;
  seal(m);
  return true;
}

// "died at step 5 (ota_boot) reset=8 pc=0x40800128 boots=3 fw=3f8dfdec" (the log line and
// the HITL harness's parse: keep the key=value shape).
inline int format(const Mark &m, char *buf, size_t cap) {
  return snprintf(buf, cap, "died at step %u (%s) reset=%u pc=0x%08lx exc=%u boots=%u fw=%08lx%s",
                  (unsigned)m.step, step_name(m.step), (unsigned)m.rst, (unsigned long)m.pc,
                  (unsigned)m.exc, (unsigned)m.boots, (unsigned long)m.fw,
                  (m.flags & kFlagPanicPc) ? " pc_from=panic" : " pc_from=rom");
}

// "8a09e7a0" -> 0x8a09e7a0 (the git hash prefix; 0 if not hex).
inline uint32_t fw_id(const char *short_hash) {
  uint32_t v = 0;
  for (int i = 0; i < 8 && short_hash && short_hash[i]; i++) {
    const char c = short_hash[i];
    const int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
    if (d < 0) return 0;
    v = (v << 4) | (uint32_t)d;
  }
  return v;
}

}  // namespace lm_bootmark

#endif  // FIRMWARE_PLAYER_APP_BOOT_MARK_H_
