// LED Mapper ESP32-C6 player app — bring-up build (plan Phases 2/4 partial).
//
//   WiFi soft-AP  ──  HTTP :80  /          the R2 landing page (cert flow;
//                                          a formality until TLS lands)
//                                 /healthz  "ok"
//                 ──  WS   :81  /ws        the ledmapper.v1 player protocol
//                                          (binary frames -> lm_player_handle,
//                                          the Rust session core)
//   RMT WS2812 strip on LED_DATA_PIN: renders the counting pattern, the hue
//   mapping pattern (frame index from the pattern clock), or an idle
//   heartbeat.
//
// Deliberate bring-up scope (documented in README.md):
//  - plain ws:// on its own port (TLS/wss + RFC6455-over-httpd is Phase 4c
//    hardening) — so the CAPTURE app (https origin) cannot connect yet
//    (mixed content); protocol testing uses the wall page / a test client
//    over http, or `tools/player_probe.py`.
//  - one WebSocket client at a time; a second connect replaces the first.
//  - one reassembly buffer bounds the largest inbound message (a ~1024-LED
//    submit_map is ~45 KB); larger -> close 1009 (message too big).
#include <sdkconfig.h>
#if CONFIG_IDF_TARGET_ESP32P4
#include <esp_task_wdt.h>
#endif
#include <Arduino.h>
#include <Preferences.h>
#if !defined(LM_LINK)
#include <WiFi.h>
#endif
#include <esp_cpu.h>
#include <esp_mac.h>
#include <esp_littlefs.h>
#include <esp_partition.h>
#include <esp_rom_crc.h>
#include <esp_rom_sys.h>
#include <esp_heap_caps.h>
#include <esp_expression_with_stack.h>  // a held direct load runs on its own stack (D-680)
#include <esp_memory_utils.h>  // esp_ptr_executable — validate scanned stack words are code
#include <esp_system.h>
#include <soc/soc.h>  // SOC_RTC_DRAM_LOW (the boot mark's RTC block check)
#include <esp_random.h>  // esp_fill_random: the kiosk's guest pass
#include <esp_timer.h>
#include <esp_freertos_hooks.h>
#if CONFIG_IDF_TARGET_ESP32P4
#include "driver/ppa.h"  // the experimental PPA crossfade (p4_ppa_xfade_*)
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C6)
#include "firmware/player_app/clock_watch.h"  // systimer step repair + [mono]
#endif
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#include <errno.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <atomic>  // the dual-core frame's chunk counter (P4)
#include <strings.h>  // strncasecmp (the console "kiosk" command)
#include <unistd.h>  // fsync — flush a persisted file to flash before rename
#include <dirent.h>  // the LED-groups module directory (/lfs/gm)
#include <sys/stat.h>  // mkdir (/lfs/gm)
#include "mbedtls/sha256.h"  // a pair's record names its fx.pb by hash (fs_wq::attach, fs_pair_boot)
#if defined(LM_NETSTACK)
// The heapless-WiFi transport variant: our own MAC/WPA2/CCMP/DHCP/TCP/TLS/WS replaces vendor
// WiFi + esp_https_server + the ws:81 listener + mDNS + the lwIP OSC socket. See main.cpp's
// LM_NETSTACK gates below and netstack_transport.cpp.
#include "netstack_transport.h"
#include "firmware/player_app/welcome_address.h"
#include "tls_region.h"  // TLS region high-waters on the status line
#include "device_cert.h"  // per-device TLS key + cert, generated on first boot
#else
#include <WebServer.h>
#include <esp_https_server.h>
#include <mdns.h>
#include <lwip/sockets.h>
#endif

#include "firmware/landing/landing_page.h"
#include "firmware/player_app/improv_ble.h"
#if !defined(LM_NETSTACK)
#include "selfsigned.h"  // @embedded//libs/tls: on-device keygen + cert re-issuance
#endif
#include "firmware/player_app/build_info.h"  // generated: LM_GIT_COMMIT / LM_GIT_DIRTY
#include "boot_mark.h"  // how far the last boot got (RTC no-init; the loader reads it too)
#include "firmware/player_app/kiosk_gate.h"
#include "firmware/player_app/power_rhythm_core.h"
#include "firmware/player_app/safe_start.h"
#include "firmware/player_app/wifi_creds.h"  // store_pair / finish_pair
#if defined(LM_NETSTACK)
#include "firmware/player_app/agent_bundle.h"  // generated: LM_AGENT_BUNDLE_URL / _SHA256
#endif
#include "firmware/player_app/color_correction.h"
#include "firmware/player_app/identify_blink.h"
#include "firmware/player_app/mesh_grid.h"
#include "firmware/player_app/improv_codec.h"
#include "firmware/player_app/fs_gate.h"     // which messages wait for the fs writer (#2405)
#include "firmware/player_app/upload_ram.h"  // the RAM upload reassembly (effect / groups / module)
#include "firmware/player_app/board_caps_res.h"  // board_caps_binaryproto[] / _len
#include "firmware/player_app/board_id.h"  // which board: the XIAO C6's RF switch (BOARD)
#if defined(LM_NETSTACK) && defined(CONFIG_IDF_TARGET_ESP32C6) && !defined(LM_LINK)
// A C6 player with its own radio: the board setting (board_id.h) applies.
#define LM_BOARD_ID 1
#include "driver/gpio.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "firmware/player_app/board_caps_xiao_res.h"  // board_caps_xiao_binaryproto[] / _len
#endif
#include "firmware/player_app/led_config.h"
#include "firmware/player_app/long_frame.h"
#include "firmware/player_app/ota_app.h"
#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"
#include "firmware/player_app/devlog.h"  // the retained device log (get_device_log)
#include "firmware/player_app/incident.h"  // the incident ring (survives soft resets)
#include "firmware/player_app/telemetry.h"  // render health, always on (#1424)
#include "firmware/player_app/telemetry_record.h"  // the member telemetry record (#1424)
#if defined(LM_FLASH_SUSPEND)
#include "firmware/player_app/flash_suspend/lm_flash_suspend.h"
#include "firmware/player_app/flash_suspend/lm_one_pause.h"
#endif
#if defined(LM_FLASH_SUSPEND) && CONFIG_IDF_TARGET_ESP32C6
#include "firmware/player_app/panic_nest.h"  // the C6's panic note (#2109)
#endif
#include "firmware/player_app/fs_mount_idf.h"  // mounts the storage, never erasing it by mistake
#include "firmware/player_app/fs_room.h"         // what a saved look must leave free
#include "firmware/player_app/look_cleanup.h"    // which effects have saved looks, and removing them
#include "firmware/player_app/fs_write_queue.h"  // littlefs writes off loopTask (C13)
#include "firmware/player_app/fs_write_core.h"  // the save sequence; clears the flash-timing owner on every way out
#include "firmware/player_app/fx_sel_tag.h"  // fx_sel.pb names the fx.pb it belongs to
#include "firmware/player_app/map_reply.h"  // a map upload's reply waits for its flash commit
#include "firmware/player_app/planned_restart.h"
#include "firmware/player_app/restart_quiesce.h"  // planned restart: DMA users stop first
#if defined(LM_SENSORS)
#include "firmware/player_app/sensor_bus.h"  // sensor core: I2C IMU probe + task
#include "firmware/player_app/mini_board.h"  // splanc.mini power path (LM_BOARD_SPLANC_MINI)
#endif
#include "firmware/player_app/unmapped_layout.h"  // a strip with no map yet: a straight line
#if defined(LM_PDM)
#include "firmware/player_app/pdm.h"  // low-brightness temporal dithering
#endif
#include "firmware/player_app/ws2812.h"
#include "firmware/player_app/ws_codec.h"
#include "firmware/player_app/heap_fail_log.h"
#include "firmware/player_app/never_pins.h"
#include "firmware/player_app/player_module.h"  // optional hardware modules (e.g. the P4 tracker)
#if defined(LM_NETOUT)
// Ethernet + network LED outputs on the P4 (docs/design/p4-ethernet-ddp.md).
#include "firmware/player_app/netout_app.h"
#endif
#if CONFIG_IDF_TARGET_ESP32P4
// The C6 link's and Ethernet's memory reserves (docs/design/ram-budget.md, "Reserves").
#include "firmware/player_app/net_arena.h"
#endif

// FUG-125: executable-memory primitives for the on-device JIT. The Rust FFI
// (ffi.rs::fx_build_jit) compiles hot fx_vm blocks to RV32 PIC segments and asks
// the firmware for instruction-bus-reachable memory to copy them into. Internal
// SRAM is not behind the CPU's instruction cache (that cache fronts external
// flash only), so after writing a segment we only need a RISC-V `fence.i` to make
// the core refetch — no cache flush/invalidate.
//
// A BOUNDED W^X exception region for the JIT. The arduino-esp32 C6 build
// ships esp-idf as precompiled libs whose memory protection leaves the data heap
// non-executable and code IRAM non-writable — no RWX anywhere — and a custom
// sdkconfig would need a full IDF-from-source build. Instead we carve out one
// small static region and make just IT read+write+execute using two spare RISC-V
// PMP entries. The runtime PMP dump showed entries 3/4 free + UNLOCKED and, being
// lower-index than the SRAM data-region entries (PMP is lowest-index-wins), an
// RWX entry there overrides the default NX for this range only. W^X stays
// enforced everywhere else.
//
// TOR, not NAPOT: entry 3 (A=OFF) holds the base and entry 4 (A=TOR, RWX) the
// top, so the region needs no power-of-two alignment. NAPOT needed the region
// aligned to its own 2 KB size, which made the whole .dram0.bss output section
// 2048-aligned and cost ~1.8 KB of padding (432 B in front of .bss + 1,416 B
// inside it), all taken straight off the boot heap that sizes max_leds. The C6
// PMP granularity is 4 bytes (IDF's own IRAM/DRAM split is a TOR entry at the
// 4-byte-aligned _iram_text_end). IDF's esp_cpu_configure_region_protection
// leaves entries 3 and 4 unset; entry 5 is an A=OFF base marker for its TOR
// entry 6, so it does not read pmpaddr4 and the spec's lock rule (a locked TOR
// entry i freezes pmpaddr i-1) doesn't apply. Same 2 KB RWX window, same
// lowest-index-wins override of the RW SRAM entry 7.
// This device is heap-critically-tight (mbedtls needs ~28 KB for a TLS session),
// so the region is SMALL and the Rust side compiles its RV32 segments DIRECTLY
// into it (no separate scratch buffer, no copy) — the whole JIT static footprint
// on the firmware is just this 2 KB.
namespace {
constexpr uint32_t kJitRegionSize = 2048;  // 512 RV32 words; any multiple of 4
alignas(4) uint8_t g_jit_region[kJitRegionSize];
bool g_jit_armed = false;

void jit_arm_exec_region() {
  uintptr_t base = (uintptr_t)g_jit_region;  // C6 SRAM data addr == physical
  asm volatile("csrw 0x3b3, %0" ::"r"(base >> 2));                     // pmpaddr3
  asm volatile("csrw 0x3b4, %0" ::"r"((base + kJitRegionSize) >> 2));  // pmpaddr4
  // pmpcfg0 byte 3 = entry 3 = A=OFF (0): just the TOR base. pmpcfg1 byte 0 =
  // entry 4 = A=TOR(1)<<3 | X | W | R = 0x0f (unlocked). The locked entries
  // (0-2, 5-7) ignore the write per the PMP spec; preserve them anyway.
  uint32_t cfg;
  asm volatile("csrr %0, 0x3a0" : "=r"(cfg));
  cfg &= 0x00ffffffu;
  asm volatile("csrw 0x3a0, %0" ::"r"(cfg));
  asm volatile("csrr %0, 0x3a1" : "=r"(cfg));
  cfg = (cfg & 0xffffff00u) | 0x0fu;
  asm volatile("csrw 0x3a1, %0" ::"r"(cfg));
  asm volatile("fence.i" ::: "memory");
  g_jit_armed = true;
}
}  // namespace

extern "C" {
// The Rust side plans + compiles the effect's hot blocks straight into this
// region (as a `&mut [u32]`), then calls lm_jit_arm once + lm_jit_sync_icache.
uint32_t *lm_jit_region_ptr(void) { return reinterpret_cast<uint32_t *>(g_jit_region); }
#if defined(LM_LINK) || defined(LM_CHIP_ESP32C3)
// The P4 runs the interpreter until the scalar digests match the host (p4-c6-split.md
// §3.4); its PMP layout isn't the C6's, so the region is never armed there. Nor on the C3,
// where a data address can't be executed at all (its SRAM has a second address for code):
// a compiled effect panicked at its first frame (#2292).
size_t lm_jit_region_words(void) { return 0; }
#else
size_t lm_jit_region_words(void) { return kJitRegionSize / 4; }
#endif
void lm_jit_arm(void) {
  if (!g_jit_armed) jit_arm_exec_region();
}
void lm_jit_sync_icache(void) { asm volatile("fence.i" ::: "memory"); }
size_t lm_jit_region_size(void) { return kJitRegionSize; }
}

// The CPU clock the cycle counter runs at (ffi.rs PERF_CPU_HZ says the same to the app):
// the C6 at 160 MHz, the P4 player at 400 MHz.
#if defined(LM_LINK)
static constexpr uint32_t kCpuHz = 400000000u;
#else
static constexpr uint32_t kCpuHz = 160000000u;
#endif

// -- player modules (player_module.h) -------------------------------------------------
namespace {
constexpr int kMaxModules = 4;
const LmPlayerModule *g_modules[kMaxModules];
int g_n_modules = 0;
}  // namespace

void lm_register_module(const LmPlayerModule *m) {
  if (g_n_modules < kMaxModules) g_modules[g_n_modules++] = m;
}

bool lm_module_boot_confirmed(void) { return !ota_app_pending(); }

void lm_module_log(const char *fmt, ...) {
  // Big enough for the tracker's status line (~300 B). A longer line is cut, but keeps its
  // newline: cut without one, the next line was glued onto it.
  char buf[512];
  va_list ap;
  va_start(ap, fmt);
  const int n = vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  if (n >= (int)sizeof buf && fmt[0] && fmt[strlen(fmt) - 1] == '\n') buf[sizeof buf - 2] = '\n';
  Log().print(buf);
}

// Post-boot heap census hook (heap_census.cpp, where linked); a no-op otherwise.
extern "C" __attribute__((weak)) void lm_heap_freeze(void) {}

// The player protocol handler (lm_player_handle -> Player::handle) decodes a
// ClientMessage and builds a ServerMessage as by-value protobuf structs on the
// caller's stack, and this path runs in loopTask (ws_poll). Measured frames on
// the -c opt image are large (micropb by-value): lm_player_handle ~4.6 KB +
// Player::handle ~12.5 KB ⇒ a ~17-18 KB peak, so the arduino-esp32 default
// 8 KB loopTask stack overflows (observed: Stack protection fault in
// Player::handle). Size loopTask well above the measured peak. Must be at
// global scope (overrides a weak core getter). If the protobuf frames ever
// grow, re-measure with objdump on the .elf prologues. (The render task has
// its own stack; it only calls the small pure-read accessors + the RMT show.)
#if defined(LM_NETSTACK)
// The netstack loop adds the mbedtls handshake + link-pump nested inside a TLS write on top
// of Player::handle. 24 KB once overflowed — when every by-value ServerMessage carried the
// ~4 KiB board-capabilities catalog (lm_player_handle ~10 KB + hardware_config_state
// ~10 KB frames). With the descriptor spliced in at encode time (Player::encode_reply) the
// static worst-case bound over the ELF call graph (direct calls + the mbedtls bio/RNG
// callbacks + the mask-ROM frames) is ~9.4 KB (stack_bound_test, which gates every task's
// stack against its bound x 1.25 + ISR context = 11.7 KB). The deepest path is an FX
// debugger snapshot shading through a sensor driver's I2C bus recovery, whose Log().printf
// runs ROM vsnprintf (~1.5 KB, uncounted before the bound learned ROM frames). The
// netstack's TX layers build one in-place frame, and its RX frame is a shared static.
// Measured high-water: 4.8 KB (ram_audit worst case), ~4.3 KB (Android phone journeys,
// `[stack]` status line).
SET_LOOP_TASK_STACK_SIZE(12 * 1024);
#else
SET_LOOP_TASK_STACK_SIZE(24 * 1024);
#endif

static const char *kApPassword = "ledmapper";
static const uint16_t kWsPort = 81;

// The player's display / Bluetooth-advertised name. Set in setup() from the
// persisted custom name, or a "Led Widget <6-hex>" default derived from the MAC.
// Reflected to BLE + persisted whenever the app sends set_device_name.
static char g_device_name[33] = "Led Widget";
// The soft-AP SSID and mDNS/DHCP hostname, both derived from g_device_name
// (see names_from_identity): SSID is "<name>-AP"; the hostname is a DNS-label-
// safe slug of the name so that <hostname>.local resolves over mDNS. Recomputed
// on every rename so the AP + hostname track the configured name.
static char g_ap_ssid[33] = "ledmapper-AP";
static char g_hostname[33] = "ledmapper";
// STA join budget before a provisioning attempt is reported failed.
static const uint32_t kStaJoinTimeoutMs = 20000;

// Minimal RGB pixel — replaces FastLED's CRGB now that the WS2812 transmit is our
// own driver (ws2812.h: PARLIO+DMA on the C6, RMT on the C3). Memory layout is
// r,g,b, tightly packed (3 bytes, no padding), so `(const uint8_t *)leds`
// feeds the driver directly (which reorders to the WS2812 GRB wire order).
// nscale8 matches Rgb::nscale8 (scale by scale/256) so the software brightness
// path is unchanged.
struct Rgb {
  uint8_t r = 0, g = 0, b = 0;
  Rgb() = default;
  Rgb(uint8_t r_, uint8_t g_, uint8_t b_) : r(r_), g(g_), b(b_) {}
  void nscale8(uint8_t scale) {
    r = static_cast<uint8_t>((static_cast<uint16_t>(r) * scale) >> 8);
    g = static_cast<uint8_t>((static_cast<uint16_t>(g) * scale) >> 8);
    b = static_cast<uint8_t>((static_cast<uint16_t>(b) * scale) >> 8);
  }
  static const Rgb Black;
};
inline const Rgb Rgb::Black{};
static inline void fill_rgb(Rgb *a, uint32_t n, Rgb v) {
  for (uint32_t i = 0; i < n; i++) a[i] = v;
}

// Largest allocatable contiguous heap block — the real ceiling on a single
// allocation (a TLS handshake needs a big contiguous buffer), logged next to
// free heap so a free-but-fragmented heap is visible in the serial monitor.
static inline unsigned heap_largest() {
  return (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT);
}

// The failed-allocation hook (heap_caps_register_failed_alloc_callback) runs on whatever task
// or interrupt was refused, BLE's 2,560 B ble_ll_task included. It only records (heap_fail_log.h):
// printing there took ~1.7 KB of that stack, and a refused line buffer called the hook again
// without end. loopTask prints the records (heap_fail_print), with the allocator's name, the
// size, the caps, the free heap at the failure and the first code address on the refused
// task's stack (run it through addr2line: the call site, or near it).
static heap_fail::Log g_heap_fails;

// The first word in a short window of the current stack that points into code: a candidate
// return address. No calls and no locals beyond registers: safe on the smallest stack.
// Low-power RAM counts as executable on the C6, but none of the player's code runs there:
// a word pointing into it is data (the driver task's stack and TCB live there), not a caller.
static inline uintptr_t heap_fail_first_pc() {
  const uintptr_t *sp = (const uintptr_t *)__builtin_frame_address(0);
  for (unsigned i = 0; i < 32; i++) {
    void *w = (void *)sp[i];
#if SOC_RTC_FAST_MEM_SUPPORTED
    if (esp_ptr_in_rtc_iram_fast(w)) continue;
#endif
    if (esp_ptr_executable(w)) return sp[i];
  }
  return 0;
}

static void on_heap_alloc_failed(size_t size, uint32_t caps, const char *fn) {
  heap_fail::record(g_heap_fails, (uint32_t)size, caps, fn ? fn : "?", (uint32_t)esp_get_free_heap_size(),
                    heap_fail_first_pc());
}

// loopTask, every pass: the recorded failures, the ones it can't show counted. The same line
// as before ("[heap] alloc FAILED: <n> B caps=..."), which the HITL harnesses read. The same
// size again within a second is counted, not printed (a retry on every tick was 1,025 lines in
// 47 s; HITL c6-86ff9c 12-28); the next line printed says how many it stood for (quiet=).
static void heap_fail_print() {
  if (heap_fail::pending(g_heap_fails) == 0) return;
  const uint32_t lost = heap_fail::drain(g_heap_fails, 8, [](const heap_fail::Rec &r) {
    static int64_t s_last_us = 0;
    static uint32_t s_last_size = 0;
    static uint32_t s_quiet = 0;
    const int64_t now = esp_timer_get_time();
    if (r.size == s_last_size && now - s_last_us < 1000000) {
      s_quiet++;
      return;
    }
    Log().printf("[heap] alloc FAILED: %u B caps=0x%x in %s  (free=%u max=%u) quiet=%u pc 0x%08x\n",
                 (unsigned)r.size, (unsigned)r.caps, r.fn, (unsigned)r.free_b, heap_largest(), (unsigned)s_quiet,
                 (unsigned)r.pc);
    s_last_us = now;
    s_last_size = r.size;
    s_quiet = 0;
  });
  if (lost) Log().printf("[heap] %u more allocation failures not shown (faster than the log)\n", (unsigned)lost);
}

// LED cap (LM_MAX_LEDS, the SSOT in //firmware/player_app:led_caps.bzl): the most
// any config may ask for. The per-LED buffers are NOT sized for it: led_store_begin
// allocates them once at boot (before the radios fragment the heap) for the
// PERSISTED channel counts — `leds` (the render buffer), the PARLIO transmit
// buffer and the player's per-LED store (map positions / topology) — so a
// 300-LED lamp pays for 300 LEDs. A count change past g_led_cap is persisted and
// the player reboots into the new size (lm_set_led_limits / reboot_required).
static const uint32_t kMaxLeds = LM_MAX_LEDS;
// Sized for when no count is persisted (fresh / never configured): the old cap.
static const uint32_t kDefaultLedCapacity = 512;
// Heap the running board takes AFTER the boot-time LED buffers and before its
// low-water mark: the radios, the BLE controller, the netstack, a TLS session
// and an effect (HITL: heap at boot before the LED buffers, minus the buffers,
// minus the min free; docs/design/ram-budget.md). Sized from the heaviest state
// measured, an Improv re-provision at 1024+1024 (led_capacity --improv --reprovision):
// 57,572 B (worst of 3, 2026-12-28; 58,820 B before the BLE player's buffers left the
// heap), + 1 KB. boot_heap_budget.json's runtime_draw records it, and boot_heap_budget_test
// fails if this falls below it or sits a whole KB above (docs/design/ram-refactor.md C2).
static const uint32_t kRuntimeHeapReserve = 58 * 1024;
// Never size the LED buffers so big that the boot-time floor would dip under
// this much free heap: refuse the config instead (board.max_leds).
static const uint32_t kHeapFloor = 24 * 1024;
// The P4's LED buffers come out of its internal DMA heap, after the link's (link_reserve_buffers).
// This much of it stays free for the rest of the boot and the link's driver (16,772 B measured,
// docs/design/p4-c6-split.md §3.2) plus 8 KB. Ethernet is not in it: it starts last and says
// no_memory when it doesn't fit (eth_p4.cpp).
static const uint32_t kP4DmaReserve = 30 * 1024;
static uint32_t g_led_cap = 0;      // LEDs `leds` + the store hold this boot
static uint32_t g_led_dma = 0;      // LEDs the transmit buffer holds (>= g_led_cap)
static uint32_t g_led_max_heap = 0;  // largest total the heap could size at boot
static Rgb *leds = nullptr;
// A count change outgrew this boot's LED buffers (lm_take_reboot_request): the
// config is persisted; restart this long after, once the reply has gone out.
static const uint32_t kResizeRebootDelayMs = 1500;
static uint32_t g_reboot_at_ms = 0;

// --- async LED transmit (FUG-122 hill-climb) --------------------------------
// The WS2812 strip write is ~30 µs/LED (256 LEDs ≈ 7.7 ms), and the transmit
// BLOCKS the caller until the RMT push completes — that used to stall the render
// task for the whole transmit, serializing compute and I/O (frame period = render
// + transmit). The RMT peripheral clocks the bits by interrupt with the CPU idle,
// and rmt_tx_wait_all_done YIELDS, so the push runs on a dedicated higher-priority
// task: the render task stages its frame into the driver (ws2812_stage encodes
// it into the driver's own transmit buffer — that buffer IS the snapshot), kicks
// the transmit task, and immediately renders the NEXT frame WHILE the current one
// clocks out. Net frame period drops to max(render, transmit). The transmit never
// reads the live `leds`.
//
// The WS2812 output is our own driver (ws2812.h; RMT originally) — FastLED was
// dropped once the logic-analyzer HITL (//pi/hitl/harness:led_capture) confirmed
// the driver's WS2812 bit timing (T0H≈0.4µs/T0L≈0.8µs, T1H≈0.8µs/T1L≈0.4µs,
// ≥50µs inter-frame reset), GRB byte order, full-scale output (no hardware
// dimming; calibration patterns reach the wire at their exact values), and — key
// for the async double-buffer — that no torn/half-updated frame goes out (the
// `xmit_done` semaphore prevents a snapshot from racing an in-flight push).
static TaskHandle_t xmit_task_handle = nullptr;
// Given when a transmit completes (and once at boot); the render task takes it
// before staging the next frame, so a snapshot never races an in-flight push.
static SemaphoreHandle_t xmit_done = nullptr;
// Latest transmit span (wall µs), written by the transmit task: the autoscaler's wire
// cost and (× kCpuHz in MHz) the perf ring's show cycles. Wall time, not the CPU cycle counter:
// the counter pauses while the core idles in WFI during the DMA transmit, so it read
// ~3 ms for a 7.5 ms wire frame when idle but the full 7.5 ms when other work kept the
// core busy — the pacing then shifted with background load (wifi_cadence: a 77 fps
// effect ran at 125 fps while PBKDF2 kept the CPU busy).
static volatile uint32_t g_show_us = 0;
static volatile bool g_show_timed = false;
// The staged frame carries, per channel, the ACTIVE strip length (not the whole
// render buffer): channel 0 drives leds[0..len0), channel 1 leds[len0..len0+len1)
// (len1 == 0 = single channel), plus the counting probe's color-order override.
// Both are fixed at ws2812_stage time under the xmit_done gate, so a length change
// never races an in-flight push. Raising kMaxLeds therefore doesn't slow a short
// strip; the calibration probe drives exactly its extent; and a long strip clocks
// out on both channels in parallel.
// defined below render_once
static void led_show_async(bool timed, uint32_t count0, uint32_t count1,
                           const uint8_t *order_override);

// LED rendering is decoupled from loop() (which cooperatively services WiFi,
// HTTP and BLE and can stall for milliseconds during a burst): it runs in its
// own high-priority FreeRTOS task woken close to each frame boundary, so the
// pattern cadence no longer depends on how busy loop() is. The Rust session
// core (player_ffi) is single-threaded by contract, so `player_mutex`
// serializes EVERY call into it — the render task and the loop-task message
// handler take it in turn. Priority sits above the Arduino loopTask (1) but
// well below the WiFi/BLE stacks (~23) so networking still preempts rendering.
static SemaphoreHandle_t player_mutex = nullptr;
// True while render_once holds player_mutex for a frame (render task writes, the loop task
// reads). The netstack loop then only services arrivals (loop()): see "loopTask during a
// render frame" there.
static volatile bool g_render_in_frame = false;
// Render heartbeat for the OTA health check (ota_app_poll): bumped every frame.
static volatile uint32_t g_render_ticks = 0;
// How often loop() polls the RX ring while a render frame is in progress (see loop()).
static constexpr uint32_t kMidFramePollMs = 4;
// Guards only the video jitter queue (lm_tex_ingest on the network task vs
// lm_tex_present on the render task), so a streamed set_texture never waits for
// the player mutex the render task holds across a whole update+shade. Never
// taken while waiting for player_mutex (render takes it INSIDE player_mutex).
static SemaphoreHandle_t tex_mutex = nullptr;
static const UBaseType_t kRenderTaskPrio = 10;   // tune on-device if needed

// Background work that must never delay a frame (PR-40: the mesh's crypto, joins and
// rotations; PR-41: littlefs writes; D-460: a new client's TLS handshake) drops the calling
// task strictly below render for its span; render then preempts it the moment a frame is
// due, whatever priority the data plane gave loopTask (#371).
extern "C" uint32_t lm_prio_below_render() {
  UBaseType_t p = uxTaskPriorityGet(nullptr);
  if (p >= kRenderTaskPrio) vTaskPrioritySet(nullptr, kRenderTaskPrio - 1);
  return (uint32_t)p;
}
extern "C" void lm_prio_restore(uint32_t prio) {
  if (uxTaskPriorityGet(nullptr) != (UBaseType_t)prio) vTaskPrioritySet(nullptr, (UBaseType_t)prio);
}
// Below-render work with a deadline (D-460: a new client's TLS handshake, which the client
// times out) is also counted (g_bg_depth, opened at g_bg_since_us). One still open after
// kReserveAfterUs is waiting on the frames' default share (>= 20% of the wall clock), and
// render holds the reserve for it (render_once: render takes at most half the CPU, the
// effect on a lower steady rung) so it still finishes in its time. Work without a deadline
// (the mesh pass, littlefs writes) is not counted: the default share is its guarantee.
// Nested spans count once, from the outermost.
static volatile uint32_t g_bg_depth = 0;
static volatile uint32_t g_bg_since_us = 0;  // (uint32_t)esp_timer_get_time() at its open
extern "C" void lm_bg_work_begin() {
  if (__atomic_load_n(&g_bg_depth, __ATOMIC_RELAXED) == 0) {
    // The start before the count: render never sees an open span with a stale start.
    g_bg_since_us = (uint32_t)esp_timer_get_time();
  }
  __atomic_fetch_add(&g_bg_depth, 1u, __ATOMIC_RELEASE);
}
extern "C" void lm_bg_work_end() {
  if (__atomic_load_n(&g_bg_depth, __ATOMIC_RELAXED) != 0)
    __atomic_fetch_sub(&g_bg_depth, 1u, __ATOMIC_RELEASE);
}
// render: static bound ~3.9 KB (stack_bound_test; render_once -> the FX VM -> a sensor
// driver's I2C bus recovery, whose Log().printf runs ROM vsnprintf, ~1.5 KB on its own;
// JIT segments use no machine stack), so 5.25 KB is what the gate's x1.25 + ISR context
// needs (5 KB until the lamp-power trigger/GPIO intrinsics put the bound at 3,856 B).
// The measured high-water (~0.8 KB, `[stack]` status line) is NOT a sizing basis.
// The P4 (p4_stack_bound_test): static bound 4.4 KB, its worst path the scheduled
// apply -> lamp power -> fx_clear chain (4.7 KB with #924's two-core shade), so the gate
// needs ~6.1 KB; 7 KB leaves the lane executor room. RAM is plentiful there.
static const uint32_t kRenderTaskStackC6 = 5376;
static const uint32_t kRenderTaskStackP4 = 7168;
// xmit: just stages/sends the LED frame; static bound ~0.9 KB (stack_bound_test; the gate
// needs 1.4 KB), measured ~0.5 KB. It must never format a log line (ROM vsnprintf is
// ~1.5 KB): its outcomes are handed to loop() to log (g_hw_reconfig_result). The P4's
// PARLIO setup allocates a GDMA channel, whose esp_log tag lookup creates the log
// mutex on first use: bound 1,040 B, so the gate needs 1.6 KB there.
static const uint32_t kXmitTaskStackC6 = 1536;
static const uint32_t kXmitTaskStackP4 = 2048;
#if CONFIG_IDF_TARGET_ESP32P4
static const uint32_t kRenderTaskStack = kRenderTaskStackP4;
static const uint32_t kXmitTaskStack = kXmitTaskStackP4;
#else
static const uint32_t kRenderTaskStack = kRenderTaskStackC6;
static const uint32_t kXmitTaskStack = kXmitTaskStackC6;
#endif
// The power rhythm's count while setup() runs (rhythm_task): borrows the front of the render
// task's stack, which nothing uses until setup() is nearly done.
static const uint32_t kRhythmTaskStack = 4096;
alignas(16) static StackType_t g_render_stack[kRenderTaskStack / sizeof(StackType_t)];

// Largest inbound protocol message: a full submit_map for kMaxLeds (~96 B/LED,
// so 256 LEDs ≈ 25 KB; 32 KB leaves headroom). Sized to the LED cap rather than
// the old 1024-LED assumption — the reclaimed static RAM is headroom the
// heap-hungry TLS (wss) handshake needs. Shared by the ws:81 and wss:443 paths.
// Single-frame message buffer: control traffic, one set_texture video frame
// (its quantized cap is 8 KB), or a small unsharded upload. Large map/topology
// uploads do NOT live here — they arrive as UploadChunk windows streamed to a
// temp file (see process_upload_chunk) and decode straight off flash — so this
// shrank 32 KB -> 12 KB (FUG-74 Phase B), handing ~20 KB back to the heap the
// wss TLS handshake needs. Shared by the ws:81 and wss:443 paths.
//
// The netstack build never receives into rx: its transports (WS reassembly in
// g_ws_rx, the BLE frame ring) dispatch every message in place. The only whole
// frames it stages are the two read back off flash — a persisted control/effect
// frame at boot (fs_replay) and a reassembled sharded effect upload — and an
// effect frame is bounded by the player's bytecode cap (ffi.rs FX_MAX_BYTES, from
// led_caps.bzl: 4 KiB on the C6, 16 KiB on the P4) plus its envelope, so 512 B over the cap covers it (a larger effect is refused either
// way). Both are rare, one-shot and run on loopTask, so on that build the stage
// is a heap block of the frame's exact size for the duration of the dispatch
// (rx_stage_get/put) instead of 4.5 KiB of .bss held for the whole process — the
// boot heap that sizes max_leds (led_store_begin runs before the boot replay).
#if defined(LM_NETSTACK)
static const size_t kRxCap = LM_FX_MAX_BYTES + 512;
static uint8_t *rx_stage_get(size_t n) { return static_cast<uint8_t *>(malloc(n ? n : 1)); }
static void rx_stage_put(uint8_t *p) { free(p); }
// A whole effect frame read back (boot replay, a stored effect's load) is staged in the FX
// aux region first (lm_upload_stage: no heap, so a fragmented heap can't refuse it), the
// heap block above only while deck B or a video stream holds the region. A frame that would
// load onto deck B (the region itself) is moved to the heap before it is handled.
static uint8_t *aux_stage_get(size_t n, bool *staged) {
  uint8_t *p = lm_aux_stage(n, (uint32_t)millis());
  *staged = p != nullptr;
  return p != nullptr ? p : rx_stage_get(n);
}
// For a frame known to load onto deck B: the heap first (so the crossfade can take the aux
// region), the aux region only when there is no block (the load then cuts onto deck A).
static uint8_t *aux_stage_get_b(size_t n, bool *staged) {
  uint8_t *h = rx_stage_get(n);
  if (h != nullptr) {
    *staged = false;
    return h;
  }
  uint8_t *p = lm_aux_stage(n, (uint32_t)millis());
  *staged = p != nullptr;
  return p;
}
static void aux_stage_put(uint8_t *p, bool staged) {
  if (staged) {
    lm_aux_unstage();
  } else {
    rx_stage_put(p);
  }
}
// The staged frame `*p` (`n` bytes), moved to the heap when handling it claims deck B (so
// the crossfade gets the region); with no heap block it stays and loads without the fade.
// `off`: where the frame starts in it (past a selection tag, fx_sel_tag).
static bool aux_stage_off_for_deck_b(uint8_t **p, size_t n, bool *staged, size_t off = 0) {
  if (!*staged || off >= n || !lm_fx_frame_deck_b(*p + off, n - off)) return true;
  uint8_t *h = rx_stage_get(n);
  if (h == nullptr) return true;
  memcpy(h, *p, n);
  lm_aux_unstage();
  *p = h;
  *staged = false;
  return true;
}
#else
static const size_t kRxCap = 12288;
static uint8_t rx[kRxCap];      // one whole (non-sharded) message
static uint8_t *rx_stage_get(size_t) { return rx; }
static void rx_stage_put(uint8_t *) {}
static uint8_t *aux_stage_get(size_t n, bool *staged) {
  *staged = false;
  return rx_stage_get(n);
}
static uint8_t *aux_stage_get_b(size_t n, bool *staged) { return aux_stage_get(n, staged); }
static void aux_stage_put(uint8_t *p, bool) { rx_stage_put(p); }
static bool aux_stage_off_for_deck_b(uint8_t **, size_t, bool *, size_t = 0) { return true; }
#endif
// A crossfade target that loaded onto deck A without the fade (the aux region was busy).
static void fx_cut_note_log() {
  if (lm_fx_take_cut_note())
    Log().printf("[fx] crossfade target loaded without the fade: the aux region was busy (largest %u)\n",
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
}

static size_t rx_len = 0;
// Encoded reply frames are control-sized. The 16 bytes in front are headroom for a WS
// frame header, written in place by the netstack transport (kWsSendHeadroom) so it needn't
// stage every reply in a separate copy buffer.
static struct {
  uint8_t ws_headroom[16];
  uint8_t data[2048];
} g_tx;
static uint8_t (&tx)[2048] = g_tx.data;
#if defined(LM_NETSTACK)
static_assert(sizeof g_tx.ws_headroom >= kWsSendHeadroom, "tx needs WS header headroom");
#endif

// -- Live-control latency trace (LM_CTRL_TRACE builds only) -----------------------------
// docs/design/live-control.md "Measuring the budget". A measurement build that stamps every
// stage a control value passes through, in esp_timer microseconds (32-bit):
//   per received WS message / OSC /probe datagram: the last empty RX-ring poll before its
//   frame was reaped, the reap, the TLS record decode, dispatch entry, player_mutex
//   acquired, handled, reply sent;
//   per effect frame: start (uniforms read: OSC drain + update()), shade end, LED transmit
//   start and wire done.
// The rig-side probe (pi/hitl/harness/ctrl_budget_probe.py) arms, stops and pages the rings
// out over the live WS with three in-band messages that start with 0xFF (never a valid
// protobuf key, so they cannot collide with the protocol): "\xFFCTR" + 'R' (reset + arm),
// 'S' (stop), 'D' + u32le offset (one page of the dump). Not in the shipping image.
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
struct TrRx {
  uint32_t idx;  // WS: messages dispatched since the reset (1-based); OSC: the /probe value
  uint8_t kind;  // 1 = WS message, 2 = OSC /probe datagram
  uint8_t flags;  // bit0 live control, bit1 reply sent, bit2 reply dropped
  uint16_t len;
  uint32_t empty_us, reap_us, decoded_us, enter_us, locked_us, handled_us, reply_us;
};
struct TrFrame {
  uint32_t seq, fs_us, fe_us, xs_us, wd_us;
};
static constexpr uint32_t kTrRx = 256, kTrFrames = 512;  // powers of two (ring masks)
static TrRx g_tr_rx[kTrRx];
static TrFrame g_tr_fr[kTrFrames];
static volatile uint32_t g_tr_rx_n = 0, g_tr_fr_n = 0;  // entries recorded (rings wrap)
static volatile bool g_tr_on = false;
static uint32_t g_tr_idx = 0;
static TrRx *g_tr_cur = nullptr;  // the WS message being dispatched (loopTask only)
static volatile uint32_t g_tr_staged_seq = 0;  // frame seq handed to the transmit task
static portMUX_TYPE g_tr_mux = portMUX_INITIALIZER_UNLOCKED;
static inline uint32_t tr_now() { return (uint32_t)esp_timer_get_time(); }

static TrRx *tr_rx_new(uint8_t kind) {
  if (!g_tr_on) return nullptr;
  TrRx *e = &g_tr_rx[g_tr_rx_n & (kTrRx - 1)];
  g_tr_rx_n = g_tr_rx_n + 1;
  memset(e, 0, sizeof *e);
  e->kind = kind;
  return e;
}

static void tr_reply_hook(int outcome) {
  if (g_tr_cur == nullptr) return;
  if (outcome == 1) g_tr_cur->flags |= 2;
  if (outcome == 2) g_tr_cur->flags |= 4;
  g_tr_cur->reply_us = tr_now();
  g_tr_cur = nullptr;
}

static void tr_frame_start(uint32_t seq) {
  if (!g_tr_on) return;
  TrFrame *f = &g_tr_fr[seq & (kTrFrames - 1)];
  taskENTER_CRITICAL(&g_tr_mux);
  f->seq = seq;
  f->fs_us = tr_now();
  f->fe_us = f->xs_us = f->wd_us = 0;
  g_tr_fr_n = g_tr_fr_n + 1;
  taskEXIT_CRITICAL(&g_tr_mux);
}

static void tr_frame_end(uint32_t seq) {
  TrFrame *f = &g_tr_fr[seq & (kTrFrames - 1)];
  if (g_tr_on && f->seq == seq) f->fe_us = tr_now();
}

static void tr_xmit(uint32_t seq, bool done) {
  TrFrame *f = &g_tr_fr[seq & (kTrFrames - 1)];
  if (!g_tr_on || f->seq != seq) return;
  if (done) f->wd_us = tr_now();
  else f->xs_us = tr_now();
}

// An in-band trace command (see above); fills tx and returns the reply length, or -1 when
// `in` isn't one. Dump layout: header "CTR1", u32 now_us, u32 rx_n, u32 fr_n, u32 kTrRx,
// u32 kTrFrames, u32 sizeof(TrRx), u32 sizeof(TrFrame), then the two rings verbatim; each
// 'D' page returns u32 total_len, u32 offset, then up to 1536 bytes of that image.
static int tr_command(const uint8_t *in, size_t len) {
  if (len < 5 || in[0] != 0xFF || in[1] != 'C' || in[2] != 'T' || in[3] != 'R') return -1;
  const char op = (char)in[4];
  if (op == 'R') {
    g_tr_on = false;
    g_tr_rx_n = g_tr_fr_n = 0;
    g_tr_idx = 0;
    g_tr_cur = nullptr;
    g_ns_reply_hook = tr_reply_hook;
    g_tr_on = true;
  } else if (op == 'S') {
    g_tr_on = false;
  } else if (op == 'D' && len >= 9) {
    g_tr_on = false;
    uint32_t off;
    memcpy(&off, in + 5, 4);
    static uint8_t hdr[32];
    uint32_t h[8] = {0x31525443u /* "CTR1" */, tr_now(), g_tr_rx_n, g_tr_fr_n, kTrRx,
                     kTrFrames, (uint32_t)sizeof(TrRx), (uint32_t)sizeof(TrFrame)};
    memcpy(hdr, h, sizeof hdr);
    const uint32_t total = sizeof hdr + sizeof g_tr_rx + sizeof g_tr_fr;
    uint32_t n = 0;
    memcpy(tx, &total, 4);
    memcpy(tx + 4, &off, 4);
    while (off < total && n < 1536) {
      const uint8_t *src;
      uint32_t avail;
      if (off < sizeof hdr) {
        src = hdr + off;
        avail = sizeof hdr - off;
      } else if (off < sizeof hdr + sizeof g_tr_rx) {
        src = reinterpret_cast<const uint8_t *>(g_tr_rx) + (off - sizeof hdr);
        avail = sizeof hdr + sizeof g_tr_rx - off;
      } else {
        src = reinterpret_cast<const uint8_t *>(g_tr_fr) + (off - sizeof hdr - sizeof g_tr_rx);
        avail = total - off;
      }
      uint32_t k = avail < 1536 - n ? avail : 1536 - n;
      memcpy(tx + 8 + n, src, k);
      n += k;
      off += k;
    }
    return (int)(8 + n);
  }
  memcpy(tx, "CTRok", 5);
  return 5;
}
#endif

// Sharded upload (proto UploadChunk): each window's payload is appended to this
// temp file as it arrives; on the last window the reassembled frame is decoded
// straight off flash (Rust BlockReader) and renamed into place — so neither a
// whole upload nor a second copy is ever resident, and persistence is free (the
// file IS the frame). Windows arrive in seq order over one connection; a fresh
// upload (seq 0) or any seq gap resets the accumulator.
static const char *kUploadTmp = "/lfs/upload.tmp";
// A map / topology upload's own temp file (one per kind, so a topology can start while the
// map's commit is still queued). Never removed after a commit: the writer leaves an empty one
// behind, so the next upload's first window opens an EXISTING file. Truncating one is not a
// littlefs metadata commit; creating one is (and a commit can run a 200+ ms compaction).
static const char *kMapUpTmp = "/lfs/map.up";
static const char *kTopoUpTmp = "/lfs/topo.up";
static uint32_t upload_next_seq = 0;  // expected seq of the next window
static int upload_kind = 0;           // 0 = map (submit_map), 1 = topology
static size_t upload_total = 0;       // bytes written to the temp file so far
static bool upload_active = false;    // a window sequence is in progress
#if defined(LM_NETSTACK)
// EFFECT uploads (kind 2) reassemble in RAM instead (owner rule: no blipping): a flash
// write stalls the whole chip, so appending each window to upload.tmp dropped frames on the
// connected fixture. An effect frame is at most kRxCap (4.5 KiB on the C6), held in a heap
// block grown to what has arrived (upload_ram.h), only while its windows arrive (freed at the
// last one, on a reset, or when idle).
static lm_upload_ram::State g_up;
static void *up_realloc(void *p, size_t n) { return realloc(p, n); }
static void up_free(void *p) { free(p); }
static bool fs_wq_drop_lent_save();
// The upload's frame: a free FX aux half; else a heap block if there is one (upload_ram.h
// takes it); else a half freed by dropping a save still queued (a newer effect replaces it).
static uint8_t *up_stage(size_t n) {
  uint8_t *p = lm_upload_stage(n, (uint32_t)millis());
  if (p != nullptr) return p;
  if (heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) >= n + 64) return nullptr;
  if (!fs_wq_drop_lent_save()) return nullptr;
  return lm_upload_stage(n, (uint32_t)millis());
}
static void up_unstage() { lm_upload_unstage(); }
static const lm_upload_ram::Hooks kUpHooks{up_realloc, up_free, up_stage, up_unstage};
static int64_t upload_ram_ms = 0;
static void upload_ram_free() { lm_upload_ram::release(g_up, kUpHooks); }
#endif
#if !defined(LM_NETSTACK)
static uint8_t hs[1024];        // handshake request accumulator
static size_t hs_len = 0;
static uint8_t hdr[16];         // in-progress frame header accumulator
static size_t hdr_len = 0;

static WebServer http(80);
static WiFiServer ws_listener(kWsPort);
static WiFiClient ws;
#endif

// WiFi credentials persisted across boots (BLE-provisioned, Improv).
static Preferences prefs;

// Nonvolatile map/topology store: a LittleFS filesystem over the flash data
// partition (the huge_app layout's `spiffs`-subtype partition, ~960 KB). The
// raw submit_map / submit_topology upload frames are persisted verbatim, so a
// reboot replays them through the SAME decode path a live upload takes; a
// previously-mapped fixture survives a power cycle (get_stored_map / effects
// still work without re-mapping).
static const char *kFsBase = "/lfs";
static const char *kFsPartition = "spiffs";
static const char *kMapPath = "/lfs/map.pb";
static const char *kTopoPath = "/lfs/topo.pb";
// LED groups (docs/design/led-groups.md): the raw submit_groups frame, verbatim like
// map.pb / topo.pb, replayed after them. The player reads the LedGroups body back out
// of it for get_stored_map (lm_groups_read). The group modules built for these groups
// live in kModuleDir (led-groups PR-3); a new map or new groups delete them all.
static const char *kGroupsPath = "/lfs/groups.pb";
static const char *kModuleDir = "/lfs/gm";
// Where the removed native playback effects (pulse/flood) persisted their
// set_playback frame; deleted at mount so an upgraded board doesn't keep it.
static const char *kLegacyPlaybackPath = "/lfs/play.pb";
// The active user effect: the raw submit_effect upload frame (bytecode) and,
// separately, the last effect-control frame (set_effect / set_uniforms) so the
// effect + its live uniforms auto-resume on boot. Replayed through the SAME
// decode path (lm_player_handle) as a live upload, after map+topology.
static const char *kEffectPath = "/lfs/fx.pb";
static const char *kEffectSelPath = "/lfs/fx_sel.pb";
// Wall-clock schedule rules (sched_ffi.rs): written atomically, only on edit.
static const char *kSchedPath = "/lfs/sched.pb";
// The fixture's room pose: the raw set_fixture_pose frame (multi-fixture), replayed
// after the map so the room-frame cache derives from the restored positions.
static const char *kPosePath = "/lfs/pose.pb";
// The sensor driver (driver VM, sensor-core.md §8): the raw submit_driver frame of the
// running driver, replayed after the sensor bus is up so a lamp keeps its driver (a touch
// module, a sensor) across a reboot. remove_driver deletes it.
static const char *kDriverPath = "/lfs/driver.pb";
// Kiosk mode (kiosk_ffi.rs, docs/design/kiosk-mode.md): the config record and the
// attract snapshot (a submit_effect frame + a set_uniforms frame), all written
// atomically (fs_write_file). Boot and the idle revert replay the two frames.
static const char *kKioskCfgPath = "/lfs/kiosk.cfg";
static const char *kKioskFxPath = "/lfs/kiosk_fx.pb";
static const char *kKioskUnPath = "/lfs/kiosk_un.pb";
// Lamp power (power_ffi.rs, docs/design/lamp-power.md): the config record and
// the ON / OFF transition effects (their submit_effect frames, replayed onto
// deck B when a transition starts).
static const char *kPowerCfgPath = "/lfs/power.cfg";
static const char *kPowerOnFxPath = "/lfs/pw_on.pb";
static const char *kPowerOffFxPath = "/lfs/pw_off.pb";
// The connection the message being dispatched came in on (unlock is per connection):
// BLE while lm_player_ble_reply runs, else the wss / ws session.
static uint8_t g_kiosk_src = LM_KIOSK_SRC_WSS;
bool lm_dispatch_over_ble() { return g_kiosk_src == LM_KIOSK_SRC_BLE; }  // ota_app.h
static bool fs_ok = false;
// Protobuf envelope arm numbers (ledmapper.proto oneofs) used to classify
// frames for persistence — see lm_envelope_arm.
static const int32_t kArmSubmitMap = 13;
static const int32_t kArmSubmitTopology = 16;
static const int32_t kArmGetStoredMap = 20;
static const int32_t kArmGetEffectUniforms = 24;
static const int32_t kArmSubmitGroups = 143;
static const int32_t kArmSubmitModule = 144;
static const int32_t kArmResultReady = 8;
static const int32_t kArmPlaybackState = 13;
static const int32_t kArmSubmitEffect = 21;
static const int32_t kArmSetEffect = 22;
static const int32_t kArmSetUniforms = 23;
static const int32_t kArmEffectUniforms = 16;
static const int32_t kArmWelcome = 1;
static const int32_t kArmSetFixturePose = 37;
static const int32_t kArmSetTimeBase = 38;
static const int32_t kArmMeshSend = 99;
#if defined(LM_NETSTACK)
static int dispatch_mesh_upload(const uint8_t *msg, size_t len);  // a sharded mesh_send (M6)
#endif
static const int32_t kArmErrorReply = 9;  // ServerMessage.error
static const int32_t kArmDeviceLogReply = 77;  // ServerMessage.device_log
static const int32_t kArmBlendKeypoints = 44;
static const int32_t kArmLoadStoredEffect = 141;
// Scenes (scene_ffi.rs): cue_scene, store_scene, get_scenes.
static const int32_t kArmCueScene = 171;
static const int32_t kArmGetScenes = 173;
static const int32_t kArmSetLoop = 150;
static const int32_t kArmLoopControl = 153;
static const int32_t kArmSetSchedule = 114;
static const int32_t kArmSubmitDriver = 51;   // ClientMessage.submit_driver
static const int32_t kArmRemoveDriver = 52;   // ClientMessage.remove_driver
static const int32_t kArmDriverState = 29;    // ServerMessage.driver_state
static const int32_t kArmGetSchedule = 116;

// Coalesced effect-control save (set_effect / set_uniforms): slider drags
// re-send set_uniforms on every tick, so writing flash each time would thrash
// it. Stash the latest frame and flush once the stream goes quiet (from loop()).
// The largest such frame is a full uniform set, bounded to kFxSelMax. The frame lives
// on the heap only while a save is pending (exact size): a static 2 KB buffer here was
// boot heap, which sizes the LED buffers (boot_heap_budget_test).
static const size_t kFxSelMax = 2048;
static uint8_t *pending_fx_sel = nullptr;
static size_t pending_fx_sel_len = 0;
static bool fx_sel_dirty = false;
static uint32_t fx_sel_dirty_at = 0;
static const uint32_t kFxSelSaveQuietMs = 1500;
// When the last live-control update (set_uniforms / set_crossfade / blend, committed
// or not) arrived. The coalesced save is held off until the controls have ALSO been
// quiet for kFxSelSaveQuietMs: a littlefs write blocks this (network) task for tens of
// ms, so it must never land in the middle of a knob turn — only once the performer
// lets go (docs/design/live-control.md).
static uint32_t fx_live_at = 0;
// Whether the reply dispatch_plain just produced is a best-effort live-control reply
// (lm_ws_reply_droppable): the transport may drop it instead of blocking on a full
// send window.
static bool g_reply_droppable = false;

// STA join in progress: reports success (Improv redirect) / failure.
static bool sta_joining = false;
static uint32_t sta_join_started = 0;
// After a join we notify Improv PROVISIONED and then still owe the soft-AP
// teardown + cert re-sign. Those churn the radio / block this core long enough
// to kill an active BLE link, so we DEFER them (see provisioning_poll) until the
// central has taken the result and disconnected — hence "pending".
static bool sta_demote_pending = false;
static uint32_t sta_provisioned_at = 0;
// Fallback: if the central never disconnects, demote anyway after this long so
// the wss (which needs the reclaimed heap + LAN cert) still comes up.
static const uint32_t kProvisionGraceMs = 3000;
// The soft-AP is up only until we successfully join a LAN — then it is torn
// down (STA-only) to reclaim its heap for the TLS handshake, which is tight on
// the C6 (a wss handshake needs a ~17 KB buffer). It comes back on the next
// boot if no STA join is stored/succeeds, so the device stays re-provisionable.
static bool softap_up = false;
// STA IP currently baked into the served wss cert's SAN; 0 == the build-time
// cert (no SAN) or "re-issue needed". Full rationale at reissue_cert_for_lan.
#if !defined(LM_NETSTACK)
static uint32_t g_cert_ip = 0;
enum class WsState { kIdle, kHandshake, kOpen };
static WsState ws_state = WsState::kIdle;

// Payload progress of the frame currently being received.
static bool in_frame = false;
static ws_frame_header frame;
static uint64_t frame_got = 0;

static void ws_send_frame(uint8_t opcode, const uint8_t *payload, size_t len) {
  uint8_t h[10];
  size_t n = ws_build_frame_header(opcode, len, h);
  ws.write(h, n);
  if (len > 0) ws.write(payload, len);
}

static void ws_drop(uint16_t close_code) {
  if (ws_state == WsState::kOpen) {
    uint8_t body[2] = {(uint8_t)(close_code >> 8), (uint8_t)close_code};
    ws_send_frame(WS_OP_CLOSE, body, 2);
  }
  ws.stop();
  ws_state = WsState::kIdle;
  hs_len = rx_len = hdr_len = 0;
  in_frame = false;
}
#endif  // !LM_NETSTACK

// Littlefs writes off loopTask (ctrldrop C13): the queue, its writer task and the read-through
// are at the end of this file (out of the code ahead of render_task, whose flash-cache
// layout is load-bearing: docs/design/flash-auto-suspend.md "Code layout").
static int fs_wq_open(const char *path, FILE **out);
static int32_t fs_wq_copy(const char *path, uint8_t *buf, uint32_t cap, uint32_t *len, uint32_t off = 0);
static void fs_wq_drain_here();
static bool g_fs_writer_on = false;  // a writer task exists (or is being made)
// With no heap for the writer task, the loop writes the queue one file per pass (answering
// the phone in between) instead of all of it at once: one save held a C6's loopTask for up
// to 1.7 s measured, over 2 s from its measured parts (fx.pb 1.26 s + mesh_look.bin 1.0 s).
static void fs_wq_loop_pass();
static void fs_map_reply_push();

// Open a littlefs file with stdio buffering OFF. Every access here is a whole buffer
// or a block-sized chunk and littlefs caches internally, so newlib's per-FILE 4 KB
// stdio buffer (malloc'd on first I/O, freed at fclose) was pure heap churn: the heap
// census (#271) caught a 4 KB allocation on every open. A read of a path with a write
// still queued (C13) sees that write.
// The flash only (no queued write seen): writes, and the writer's own opens. The writer path
// (fs_wq_apply) must use this, not fs_open: fs_open's read may wait for (or do) a queued
// write, which would make fs_open reach itself (stack_bound's recursion check).
static FILE *fs_open_flash(const char *path, const char *mode) {
  FILE *f = fopen(path, mode);
  if (f != nullptr) setvbuf(f, nullptr, _IONBF, 0);
  return f;
}

static FILE *fs_open(const char *path, const char *mode) {
  if (mode[0] == 'r') {
    FILE *q = nullptr;
    const int r = fs_wq_open(path, &q);
    if (r > 0) return q;
    if (r < 0) {  // pending, but no heap to copy it: a failed read, never the older file
      errno = ENOMEM;
      return nullptr;
    }
  }
  return fs_open_flash(path, mode);
}

// Atomically persist `data` to `path`, power-loss safe: write the bytes to a
// sibling temp file, flush them all the way to flash (fsync), then rename over
// the destination. littlefs's rename is a single atomic metadata commit, so an
// abrupt reset (HITL inter-test reset, coex/watchdog reboot, or a user yanking
// power) can only ever leave EITHER the intact old file OR the intact new one —
// never a half-written destination. Writing in place (the old behaviour) left a
// truncated map.pb/play.pb/fx.pb after a mid-write reset, and interrupting the
// dir-pair commit for that in-place write is what surfaced as the intermittent
// "esp_littlefs ... Corrupted dir pair at {0x0, 0x1}" on the next mount. The
// temp path is derived from the destination so writers to different keys never
// collide (writes are serialized on this task anyway).
// Set by every littlefs write; the effect store's cached usage is re-measured (below).
static bool g_fs_usage_stale = true;
// Bumped by every write of the persisted effect (kEffectPath): the P4 reports it to its front
// end, whose mesh holds a copy of the frame (link_transport.cpp, lm_link_fx_gen); a C6
// player's mesh reads it (lm_mesh_fx_gen) to notice a new deck-A effect.
static uint32_t g_fx_gen = 0;
// CRC-32 of the persisted deck-A effect's frame (fx.pb; 0: none), what a stored selection is
// tagged with (fx_sel_tag.h): set at boot from the file, and by every effect save.
static uint32_t g_fx_crc = 0;
// Render health and the member telemetry record (telemetry.h, telemetry_record.h; #1424).
static lm_tm::Telemetry g_tm;
// Who is dispatching now (telemetry_record.h LoadSource): this fixture's client unless a
// mesh dispatch, the loop or the schedule says otherwise around its own dispatch; and a
// mesh change's apply_at (mesh ms). loopTask.
static uint8_t g_load_ctx = lm_tm::kLoadApp;
static uint32_t g_load_apply_at = 0;
// Effect time at a render start (the record's phase sample): written by the render task
// each frame, read by loopTask (re-read until the stamp holds still).
static volatile int64_t g_fx_sample_us = 0;
static volatile uint32_t g_fx_sample_ms = 0;
static bool fs_write_parts(const char *path, const uint8_t *data, size_t len, const uint8_t *more,
                           size_t more_len);
static bool fs_write_file(const char *path, const uint8_t *data, size_t len) {
  return fs_write_parts(path, data, len, nullptr, 0);
}

// fs_write_file of `data ++ more` (the effect store writes a record as its header
// and the .fxb it came with, without staging them together).
__attribute__((noinline)) static uint32_t self_cpu_us();
#if defined(CONFIG_IDF_TARGET_ESP32C6)
extern "C" volatile uint32_t lm_fsft[6];  // fs_flash_time.cpp
extern "C" void *volatile lm_fsft_task;
#endif
static bool fs_write_parts_(const char *path, const uint8_t *data, size_t len, const uint8_t *more,
                            size_t more_len, int64_t t0);
// Below the render task (PR-41): a littlefs write is mostly CPU around the flash operations
// (CRCs, a metadata compaction: up to ~200 ms), which at render's priority (loopTask's while
// a client is on a settled link, #371) took turns with frames.
static void fs_wq_supersede(const char *path);
static void fs_changed(const char *path) {
  if (strcmp(path, kEffectPath) == 0) g_fx_gen++;
  safe_start_file_written(path);
}
static bool fs_write_parts(const char *path, const uint8_t *data, size_t len, const uint8_t *more,
                           size_t more_len) {
  fs_wq_supersede(path);  // a queued write of this path is older: it must not land after this
  const uint32_t prio = lm_prio_below_render();
  const bool ok = fs_write_parts_(path, data, len, more, more_len, esp_timer_get_time());
  lm_prio_restore(prio);
  fs_changed(path);
  return ok;
}

static bool fs_write_parts_(const char *path, const uint8_t *data, size_t len, const uint8_t *more,
                            size_t more_len, int64_t t0) {
  const uint32_t c0 = self_cpu_us();
  struct StdioIo {
    void *open(const char *p) { return fs_open_flash(p, "wb"); }
    size_t write(void *f, const uint8_t *b, size_t n) { return fwrite(b, 1, n, static_cast<FILE *>(f)); }
    bool flush_sync(void *f) {
      return fflush(static_cast<FILE *>(f)) == 0 && fsync(fileno(static_cast<FILE *>(f))) == 0;
    }
    bool close(void *f) { return fclose(static_cast<FILE *>(f)) == 0; }
    bool rename(const char *a, const char *b) { return ::rename(a, b) == 0; }
    void remove(const char *p) { ::remove(p); }
  } io;
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  // fs_flash_time.cpp times this task's flash operations while the save runs; write_parts
  // clears the owner on every way out (#2181).
  uint32_t ft0[6];
  for (int i = 0; i < 6; i++) ft0[i] = lm_fsft[i];
  const lm_fswrite::Result r =
      lm_fswrite::write_parts(io, &lm_fsft_task, xTaskGetCurrentTaskHandle(), path, data, len, more, more_len);
#else
  const lm_fswrite::Result r = lm_fswrite::write_parts(io, nullptr, nullptr, path, data, len, more, more_len);
#endif
  switch (r.fail) {
    case lm_fswrite::kOk:
      break;
    case lm_fswrite::kPathTooLong:
      Log().printf("littlefs: path too long for %s\n", path);
      return false;
    case lm_fswrite::kOpen:
      Log().printf("littlefs: open %s for write failed\n", r.tmp);
      return false;
    case lm_fswrite::kWrite:
      Log().printf("littlefs: write %s failed (w=%u/%u sync=%d)\n", r.tmp, (unsigned)r.written, (unsigned)r.len,
                   (int)r.synced);
      return false;
    case lm_fswrite::kRename:
      Log().printf("littlefs: rename %s -> %s failed\n", r.tmp, path);
      return false;
  }
  len = r.len;
  // Every power-loss-safe write, timed (PR-41: the HITL flash_render gate attributes late
  // frames to flash writes with it).
  // cpu=: the writing task's own CPU in it; the rest of us= it waited (for the flash, or for the
  // CPU: render, and loopTask at the writer's priority).
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  // fs_flash_time.cpp: littlefs's erases and programs for this task: n/wall ms(cpu ms). Reads
  // are not timed (#2181).
  uint32_t ft[6];
  for (int i = 0; i < 6; i++) ft[i] = lm_fsft[i] - ft0[i];
  Log().printf("[fs] wrote %s %u B us=%lu cpu=%lu er=%lu/%lu(%lu) pr=%lu/%lu(%lu)\n", path, (unsigned)len,
               (unsigned long)(esp_timer_get_time() - t0), (unsigned long)(self_cpu_us() - c0), (unsigned long)ft[0],
               (unsigned long)ft[1] / 1000, (unsigned long)ft[2] / 1000, (unsigned long)ft[3],
               (unsigned long)ft[4] / 1000, (unsigned long)ft[5] / 1000);
#else
  Log().printf("[fs] wrote %s %u B us=%lu cpu=%lu\n", path, (unsigned)len, (unsigned long)(esp_timer_get_time() - t0),
               (unsigned long)(self_cpu_us() - c0));
#endif
  g_fs_usage_stale = true;
  return true;
}

// [loop] slow: which step held loopTask (ctrldrop loopstall). loopTask services the netstack
// RX ring, TCP, wss and the mesh; while one step runs, none of that is serviced, and the
// status line's loop_gap_max= says only how long. A top-level step of loop() or a
// post-message poller that runs over kLoopSlowUs names itself here (nested steps print
// inner first). esp_timer_get_time is ~1 us, and nothing is printed under the budget.
static constexpr int64_t kLoopSlowUs = 50000;
static void loop_slow_note(const char *what, int64_t t0) {
  const int64_t us = esp_timer_get_time() - t0;
  if (us >= kLoopSlowUs) Log().printf("[loop] slow %s %lu ms\n", what, (unsigned long)(us / 1000));
}
#define LOOP_TIMED(name, ...)                      \
  do {                                             \
    const int64_t loop_t0_ = esp_timer_get_time(); \
    __VA_ARGS__;                                   \
    loop_slow_note(name, loop_t0_);                \
  } while (0)

// The write queue's op for the device name's NVS key (not a littlefs path: fs_wq_apply).
static const char *const kNvsNameOp = "nvs:name";
// ... and for the brightness the lamp comes back with (poll_kept_brightness).
static const char *const kNvsBrightOp = "nvs:bright";
static void fs_remove(const char *path);
static void fs_write_async(const char *path, const uint8_t *data, size_t len);
// A message waits for the fs writer (#2142, fs_dispatch_later): esp_timer low 32 bits | 1; 0 = none.
static volatile uint32_t g_fs_loop_wants_us = 0;  // esp_timer low 32 bits | 1; 0 = none
static volatile bool g_fs_writing = false;  // an op is being applied (the lock is the writer's)
static void fs_remove_async(const char *path);
static void fs_persist_effect(const uint8_t *frame, size_t len);
static bool fs_wq_put(const char *path, const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len,
                      bool remove_op, bool next = false, uint8_t flags = 0);
static bool fs_wq_put_op(fs_wq::Op *op, const char *path, bool next = false);
static bool fs_wq_drop_lent_save();
// The pair write's hooks into the queue (defined with it, below).
static bool fs_wq_effect_held();
enum FsRecordAttach { kRecordRode, kRecordStale, kRecordAlone };
static FsRecordAttach fs_wq_attach_record(const uint8_t *buf, uint32_t len);
static bool fs_map_save(int kind, FILE *f, const uint8_t *frame, size_t len);
static int32_t fs_map_answer(int kind, bool queued, bool ok, int32_t n);
static void fs_map_restore_run();
// The last commit failed (kIfCommitted ops after it are skipped), and whether for want of room.
// Whoever applies ops (one at a time: the queue has one op in flight).
static bool g_commit_failed = false;
static bool g_commit_full = false;
static bool fs_wq_wait_path(const char *path, uint32_t max_ms);
static void fs_wq_write_now(const char *path);
// A map / topology save (fs_map_save): the op's data is this record, then (single-frame) the
// frame itself. `f`: a windowed upload's temp file, still open (w+b), to close and rename.
struct UploadCommit {
  FILE *f;
  int8_t kind;   // 0 map, 1 topology
  uint32_t seq;  // its held reply's number (map_reply.h)
};

#if defined(LM_NETSTACK)
// The per-device TLS identity (device_cert.h): one blob, persisted through the same
// power-loss-safe writer as the map (temp + fsync + rename), so a reset mid-write leaves
// either the previous identity or the new one, never a torn file. A full erase
// (hitl-flash --erase-fs / esptool erase_flash) or a littlefs reformat regenerates it.
static const char *kTlsIdentityPath = "/lfs/tls_id.bin";

static size_t tls_store_read(uint8_t *buf, size_t cap) {
  FILE *f = fs_open(kTlsIdentityPath, "rb");
  if (f == nullptr) return 0;
  size_t n = fread(buf, 1, cap, f);
  fclose(f);
  return n;
}

static bool tls_store_write(const uint8_t *buf, size_t len) {
  return fs_write_file(kTlsIdentityPath, buf, len);
}

// The mesh envelope's frame-counter high-water mark (docs/design/mesh.md §7.5, mesh M3):
// reserved ahead in blocks of 2^16 and persisted BEFORE a counter in the block is used, so
// a reboot never reuses an AES-CCM nonce. Written once per block (rarely), through the same
// power-loss-safe writer. mesh_ffi.rs / mesh_glue.h call these; absent the file, 0.
static const char kMeshCounterPath[] = "/lfs/mesh_ctr.bin";  // an array: flash, not a .data pointer
// What reached the flash of it through the writer (or a write in place when the queue could
// not take it): the counter block (mark >> 16) of the last write that succeeded (after its
// rename), UINT32_MAX for none since boot, and how many such writes failed. The mesh polls
// these (#2142: the counter's write leaves the loop; a block is used only once it is here).
static std::atomic<uint32_t> g_mesh_ctr_block_written{UINT32_MAX};
static std::atomic<uint32_t> g_mesh_ctr_write_fails{0};
static void fs_note_written(const char *path, const uint8_t *data, size_t len, bool ok) {
  if (strcmp(path, kMeshCounterPath) != 0) return;
  if (ok && data != nullptr && len == sizeof(uint64_t)) {
    uint64_t mark;
    memcpy(&mark, data, sizeof mark);
    g_mesh_ctr_block_written.store((uint32_t)(mark >> 16));
  } else {
    g_mesh_ctr_write_fails.fetch_add(1);
  }
}
extern "C" void lm_mesh_counter_retry() __attribute__((weak));  // mesh_ffi.rs
extern "C" uint32_t lm_mesh_ctr_written_block() { return g_mesh_ctr_block_written.load(); }
extern "C" uint32_t lm_mesh_ctr_write_fails() { return g_mesh_ctr_write_fails.load(); }

extern "C" uint32_t lm_mesh_counter_load(uint64_t *mark) {
  *mark = 0;
  FILE *f = fs_open(kMeshCounterPath, "rb");
  if (f == nullptr) return 0;
  uint64_t v = 0;
  size_t n = fread(&v, 1, sizeof v, f);
  fclose(f);
  if (n != sizeof v) return 0;
  *mark = v;
  return 1;
}

extern "C" uint32_t lm_mesh_counter_store(uint64_t mark) {
  return fs_write_file(kMeshCounterPath, reinterpret_cast<const uint8_t *>(&mark), sizeof mark) ? 1 : 0;
}

// The mesh membership (docs/design/mesh.md §7.2, mesh M7): one small file, written only when
// membership changes (provision, join, rotation, groups), through the power-loss-safe writer
// (temp + fsync + rename), so a reset mid-write leaves the old state or the new, never a
// torn one. Present = this fixture is in a mesh: the transport turns the mesh on at boot.
// Erased on leave or eject. mesh_glue.h calls these.
static const char kMeshStatePath[] = "/lfs/mesh.bin";

extern "C" uint32_t lm_mesh_state_load(uint8_t *buf, uint32_t cap) {
  FILE *f = fs_open(kMeshStatePath, "rb");
  if (f == nullptr) return 0;
  size_t n = fread(buf, 1, cap, f);
  fclose(f);
  return (uint32_t)n;
}

extern "C" uint32_t lm_mesh_state_store(const uint8_t *buf, uint32_t len) {
  if (buf == nullptr || len == 0) {
    remove(kMeshStatePath);
    FILE *f = fs_open(kMeshStatePath, "rb");
    if (f == nullptr) return 1;
    fclose(f);
    return 0;
  }
  return fs_write_file(kMeshStatePath, buf, len) ? 1 : 0;
}

// The catch-up ordering rule (mesh_blob.rs LocalLook): where this fixture's deck-A effect came
// from (loaded here or from the mesh) and when, kept with fx.pb across a reboot, and fx.pb's
// write counter, so the mesh notices a new one.
static const char kMeshLookPath[] = "/lfs/mesh_look.bin";
static const char kMeshLookSide[] = "/lfs/mesh_look.new";  // a pair's record, before its rename

// 1: a queued fx.pb waits for its record (the mesh stores one even when it is unchanged).
extern "C" uint32_t lm_mesh_effect_held() { return fs_wq_effect_held() ? 1 : 0; }

extern "C" uint32_t lm_mesh_fx_gen(uint32_t *gen) {
  *gen = g_fx_gen;
  return 1;
}

extern "C" uint32_t lm_mesh_look_load(uint8_t *buf, uint32_t cap) {
  FILE *f = fs_open(kMeshLookPath, "rb");
  if (f == nullptr) return 0;
  size_t n = fread(buf, 1, cap, f);
  fclose(f);
  return (uint32_t)n;
}

extern "C" uint32_t lm_mesh_look_store(const uint8_t *buf, uint32_t len) {
  // Queued, the removal too (an older queued record must not land after it), and written
  // next after its fx.pb: ahead of anything queued before it (fs_wq::Queue::put_next).
  // No heap for the op: in place, as before.
  const bool gone = buf == nullptr || len == 0;
  // The record of a queued fx.pb rides on it: both go down as a pair (fs_wq_apply).
  if (!gone) {
    const FsRecordAttach r = fs_wq_attach_record(buf, len);
    if (r == kRecordRode) return 1;
    if (r == kRecordStale) {  // of a frame no longer pending: its own record comes
      Log().printf("[mesh] look record of an older frame dropped (the pending fx.pb gets its own)\n");
      return 1;
    }
  }
  if (fs_wq_put(kMeshLookPath, buf, gone ? 0 : len, nullptr, 0, gone, true)) return 1;
  if (gone) {
    fs_remove(kMeshLookPath);
    return 1;
  }
  return fs_write_file(kMeshLookPath, buf, len) ? 1 : 0;
}

// Effect sharing (mesh M6, mesh_blob.rs): the persisted deck-A frame is a blob a member may
// already hold (and what a gateway's catch-up sends), a shared effect is staged for the
// render task, and the loaded one is persisted here (loopTask) like a deck-A upload.
// Set when the last lm_mesh_effect_file found fx.pb but couldn't read it (no heap for the
// read of a queued write): its 0 then means "not now", never "no effect" (which would drop
// the LocalLook record, mesh_blob.rs observe_look).
static bool g_fx_file_unread = false;
extern "C" uint32_t lm_mesh_effect_unread() { return g_fx_file_unread ? 1 : 0; }
// `cap` bytes of the persisted effect frame from byte `off` (mesh_blob.rs hashes it in
// pieces, with no heap copy of the whole frame).
extern "C" uint32_t lm_mesh_effect_file_at(uint32_t off, uint8_t *buf, uint32_t cap) {
  if (!fs_ok || buf == nullptr) return 0;
  uint32_t qlen = 0;
  const int32_t q = fs_wq_copy(kEffectPath, buf, cap, &qlen, off);
  if (q >= 0) return (uint32_t)q;
  // A sequential read keeps the file open between pieces (one open per hash, not one per
  // 256 B); it is closed at its end, on a short read, or when a read starts elsewhere.
  static FILE *s_f = nullptr;
  static uint32_t s_next = 0, s_size = 0;
  if (s_f == nullptr || off != s_next) {
    if (s_f != nullptr) fclose(s_f);
    s_f = fs_open(kEffectPath, "rb");
    if (s_f == nullptr) return 0;
    long e = fseek(s_f, 0, SEEK_END) == 0 ? ftell(s_f) : -1;
    s_size = e > 0 ? (uint32_t)e : 0;
    if (fseek(s_f, (long)off, SEEK_SET) != 0) s_size = 0;
  }
  const uint32_t n = s_size > off ? (uint32_t)fread(buf, 1, cap, s_f) : 0;
  s_next = off + n;
  if (n < cap || s_next >= s_size) {
    fclose(s_f);
    s_f = nullptr;
  }
  return n;
}

extern "C" uint32_t lm_mesh_effect_file(uint8_t *buf, uint32_t cap) {
  g_fx_file_unread = false;
  if (!fs_ok) return 0;
  // A write of it still queued: its size and bytes straight from the queue, no copy on the
  // heap. (Through fs_open each call wanted the whole file again: on c6-86ff9c at 550 LEDs
  // the mesh asked for 1,991 B 23 times in 0.47 s at ~3 KB free, all refused.)
  uint32_t qlen = 0;
  const int32_t q = fs_wq_copy(kEffectPath, buf, buf != nullptr ? cap : 0, &qlen);
  if (q >= 0) return buf != nullptr ? (uint32_t)q : qlen;
  FILE *f = fs_open(kEffectPath, "rb");
  if (f == nullptr) {
    g_fx_file_unread = errno != ENOENT;
    return 0;
  }
  uint32_t n = 0;
  if (buf == nullptr) {
    if (fseek(f, 0, SEEK_END) == 0) {
      long e = ftell(f);
      n = e > 0 ? (uint32_t)e : 0;
    }
  } else {
    n = (uint32_t)fread(buf, 1, cap, f);
  }
  fclose(f);
  return n;
}

// LED groups: read the group module an effect frame links to ahead of the player mutex.
__attribute__((noinline)) static void gm_prefetch(const uint8_t *frame, size_t len);
static void gm_absent_clear(uint32_t hash);

static uint32_t g_stage_apply_at = 0;  // the staged share's apply_at (the telemetry's load)
extern "C" int32_t lm_mesh_stage(const uint8_t *frame, uint32_t len, uint32_t apply_at_ms, int64_t since_us,
                                 const uint8_t **replaced) {
  *replaced = nullptr;
  if (player_mutex == nullptr) return -1;
  gm_prefetch(frame, len);  // the render task loads it: no flash read there
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  // A share the gateway's admin session sent (a visitor's never stages): never scratch.
  lm_kiosk_internal();
  int32_t r = lm_fx_stage(frame, len, apply_at_ms, (int64_t)millis(), since_us, replaced);
  xSemaphoreGive(player_mutex);
  if (r == 1) g_stage_apply_at = apply_at_ms;
  return r;
}

static void keep_deckb_frame(const uint8_t *req, size_t len);  // deck B for a catch-up (below)

// mesh_blob.rs: did the user choose something for `deck` here after since_us (a share accepted
// then must not load over it; ffi.rs lm_fx_user_chose_since)?
extern "C" bool lm_mesh_user_chose_since(uint32_t deck, int64_t since_us) {
  return lm_fx_user_chose_since(deck, since_us);
}

// The staged frame the render task applied (try-lock: the mesh asks again next pass).
extern "C" uint32_t lm_mesh_staged_take(const uint8_t **frame) {
  *frame = nullptr;
  if (player_mutex == nullptr || xSemaphoreTake(player_mutex, 0) != pdTRUE) return 0;
  size_t len = 0;
  uint32_t deck = 0;
  uint32_t r = lm_fx_staged_take(frame, &len, &deck);
  xSemaphoreGive(player_mutex);
  if (r == 1) g_tm.set_load(lm_tm::kLoadMeshShare, lm_fx_render_gen(), esp_timer_get_time(), g_stage_apply_at);
  if (r == 1 && deck == 0 && fs_ok) {  // (never a kiosk visitor's: lm_mesh_stage)
    // As a deck-A upload (persist_if_upload): it resumes at boot; the old selection goes.
    // (Queued for the writer task, C13: us= is loopTask's share; the write logs its own [fs].)
    const int64_t t0 = esp_timer_get_time();
    fs_persist_effect(*frame, len);
    Log().printf("[mesh] shared effect persisted ok %u B us=%lu\n", (unsigned)len,
                 (unsigned long)(esp_timer_get_time() - t0));
  } else if (r == 1 && deck == 1) {
    // As a deck-B upload: kept in RAM for a later catch-up (D-465). Without this, a deck B
    // shared through the mesh was on every fixture but in no gateway's catch-up, so a
    // rebooted member came back with deck A alone.
    keep_deckb_frame(*frame, len);
    Log().printf("[mesh] shared deck-B effect kept %u B\n", (unsigned)len);
  }
  return r;
}

// mesh_glue.h: run `fn` on the mesh's tick stack (14 KB, idle between ticks), under its lock.
extern "C" uint32_t lm_mesh_on_tick_stack(uint32_t (*fn)(void)) __attribute__((weak));
// mesh_glue.h: a member's mesh block, set aside before the saved driver loads at boot.
extern "C" void lm_mesh_reserve_boot() __attribute__((weak));
// mesh_glue.h: that stack's fewest free bytes since MESH ON (UINT32_MAX with the mesh off).
extern "C" uint32_t lm_mesh_tick_stack_free() __attribute__((weak));

extern "C" void lm_mesh_staged_cancel() {
  if (player_mutex == nullptr) return;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  (void)lm_fx_stage_cancel();
  const uint8_t *f = nullptr;
  size_t len = 0;
  uint32_t deck = 0;
  (void)lm_fx_staged_take(&f, &len, &deck);
  xSemaphoreGive(player_mutex);
}

// Deck B's effect frame, kept while it is loaded (desk D-465): deck B is never persisted
// (uniform-keypoints design), so this is what a gateway's catch-up hands a member that joins
// or reboots later. Heap (<= the effect cap), replaced by the next deck-B load.
static uint8_t *g_deckb_frame = nullptr;
static size_t g_deckb_len = 0;

static void keep_deckb_frame(const uint8_t *req, size_t len) {
  uint8_t *c = static_cast<uint8_t *>(malloc(len));
  if (c == nullptr) return;  // keep the old one: a catch-up without deck B is the old behaviour
  memcpy(c, req, len);
  free(g_deckb_frame);
  g_deckb_frame = c;
  g_deckb_len = len;
}

// mesh_blob.rs: deck B's frame for a catch-up (nullptr: none). Valid until the next
// handled message (loopTask only).
extern "C" const uint8_t *lm_mesh_deckb_frame(uint32_t *len) {
  *len = (uint32_t)g_deckb_len;
  return g_deckb_frame;
}

// mesh_blob.rs: the cued scene's catch-up (scene_ffi.rs), 0 when none is cued.
extern "C" uint32_t lm_mesh_scene_cued(uint8_t *out, uint32_t cap) {
  if (player_mutex == nullptr) return 0;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  uint32_t n = lm_scene_catch_up(out, cap);
  xSemaphoreGive(player_mutex);
  return n;
}

extern "C" int32_t lm_mesh_scene_frames(uint8_t *out, uint32_t cap) {
  if (player_mutex == nullptr) return -1;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_fx_scene_frames(out, cap);
  xSemaphoreGive(player_mutex);
  return n;
}

// Mesh time (docs/design/mesh.md §6.3, mesh M4): mesh_ffi.rs maps the mesh's show epoch
// onto the player's time base through this, from loopTask, with a TRY-lock (the render
// task holds the mutex for a whole frame; the mesh retries next pass rather than wait).
// op 0 = get (1: set, *epoch_ms; 0: none), 1 = put *epoch_ms (shift the queued apply_at
// changes by shift_ms), 2 = clear, 3 = phase-align frames to the time base (*epoch_ms != 0).
// Returns -1 when the mutex is busy.
static bool g_tb_align = false;
extern "C" int32_t lm_mesh_tb(int32_t op, int64_t *epoch_ms, int64_t shift_ms) {
  if (player_mutex == nullptr || xSemaphoreTake(player_mutex, 0) != pdTRUE) return -1;
  int32_t r = 1;
  switch (op) {
    case 0:
      r = lm_time_base(epoch_ms) ? 1 : 0;
      break;
    case 1:
      lm_time_base_put(*epoch_ms, true, shift_ms);
      break;
    case 2:
      lm_time_base_put(0, false, 0);
      break;
    case 3:
      g_tb_align = *epoch_ms != 0;
      break;
    default:
      r = 0;
  }
  xSemaphoreGive(player_mutex);
  return r;
}

// Frames on the time-base grid (mesh M4): with the mesh's time base set, every member's
// frames start at epoch + k * period (in its own clock, i.e. at the same mesh instants), and
// a scheduled change applies on grid frame ceil(apply_at / period) wherever that frame's
// start jitters, so members change on the same frame. Under the player mutex.
// grid_sched_ms: the time to compare apply_at dues against at this frame start (millis()
// off the grid). pace_adjust_us: how much earlier the next frame should start to land on
// the grid (bounded to a quarter period per frame, so the cadence never jumps).
// The grid is the mesh's (mesh_grid.h: one period on every member), not this member's rung.
static int64_t grid_sched_ms(int64_t now_us, int64_t *k_out) {
  int64_t ep;
  *k_out = -1;
  if (!g_tb_align || !lm_time_base(&ep)) return now_us / 1000;
  const int64_t k = lm_grid::frame_k(now_us - ep * 1000);
  if (k < 0) return now_us / 1000;  // off the grid: plain time
  *k_out = k;
  return ep + (k * lm_grid::kGridUs) / 1000;
}
static int64_t pace_adjust_us(int64_t next_start_us, uint32_t period_us) {
  int64_t ep;
  if (!g_tb_align || !lm_time_base(&ep)) return 0;
  return lm_grid::pace_adjust(next_start_us - ep * 1000, period_us);
}

static const DeviceCertStore kTlsStore = {tls_store_read, tls_store_write};
#endif

// -- color correction ---------------------------------------------------------
// LEDs render washed out without gamma compensation. We build 3x256 per-channel
// LUTs from the active profile (default WS2812B; reconfigurable via
// set_color_correction), persist them to littlefs, and at boot index them straight
// from a memory-mapped view of the flash data partition on the render hot path (g_lut
// points into that mmap). A table built at runtime (a preview, a commit) is served from
// the static RAM copy until the next boot; so is one whose mapping can't be set up.
static const char *kLutPath = "/lfs/colorcorr.lut";
static const uint32_t kLutMagic = 0x544C4343;  // "CCLT" little-endian
static const uint32_t kLutVersion = 1;

// On-flash record: header fields bracket the 3x256 table so the reader can find
// the newest valid copy by scanning the mmap'd partition (littlefs may leave
// stale copies until it garbage-collects). At >512 B the record is stored in a
// littlefs data block (contiguous in flash), not inlined in its metadata log.
struct LutRecord {
  uint32_t magic;
  uint32_t version;
  uint32_t seq;  // increments per write; newest valid seq wins the scan
  uint8_t lut[3][256];
  uint32_t crc;  // esp_rom_crc32_le over magic..lut
};

static uint8_t g_lut_ram[3][256];                // fallback + write scratch
static const uint8_t (*g_lut)[256] = nullptr;    // active table (flash or RAM)
static const uint8_t *g_lut_map_base = nullptr;  // mmap'd data-partition base
static esp_partition_mmap_handle_t g_lut_map_handle = 0;
static const esp_partition_t *g_fs_part = nullptr;
static uint32_t g_lut_seq = 0;
static uint32_t g_cc_gen = 0;  // last color_correction_gen the poll acted on
static uint32_t g_brightness_gen = 0;  // last brightness_gen the poll acted on
static uint8_t g_brightness = 255;     // global output scale (255 = unattenuated)
// This frame's content scale: g_brightness times the lamp power level (a power
// transition fading; lamp-power.md). Set by render_once at each frame start.
static uint8_t g_frame_scale = 255;
#if defined(LM_PDM)
// Low-brightness temporal dithering (pdm.h). Effect frames keep each LED's
// colour-corrected content at 16 bits (g_hp, before brightness) and reach the 8-bit
// output through a sigma-delta per channel (g_pdm_err), with brightness x power level
// applied in Q16 (g_scale_q16): a fade toward black keeps its hue and levels below one
// code instead of stepping through the last few codes.
static uint16_t g_lut16[3][256];   // the gamma LUT at 16 bits (color_correction.h)
static uint32_t g_scale_q16 = 65536;  // this frame's brightness x power level, Q16
static uint16_t *g_hp = nullptr;      // 3 per LED: the 16-bit content of the last shade
static uint8_t *g_pdm_err = nullptr;  // 3 per LED: the carried remainders
static uint32_t g_hp_len = 0;         // LEDs g_hp holds a frame for (0 = none)
static uint32_t g_fx_cpu_us = 0;      // the last effect frame's update + shade (us)
static uint32_t g_pdm_longest = 0;    // the longest channel's LEDs at the last show

// The dither limit for this frame (pdm::min_dither_fraction): from the measured interval
// between dithered frames (smoothed, never shorter than the strip's wire period), so a
// channel whose sub-code pulses would come slower than pdm::kMinPulseHz is rounded
// instead of blinking (a long strip, or a heavy effect's low frame rate).
static uint32_t pdm_frame_min_frac() {
  static int64_t s_last_us = 0;
  static uint32_t s_period_us = 0;
  const int64_t now = esp_timer_get_time();
  const uint32_t wire = pdm::frame_period_us(g_pdm_longest);
  uint32_t iv = wire;
  if (s_last_us != 0 && now > s_last_us) {
    const int64_t d = now - s_last_us;
    iv = d > 100000 ? 100000u : (uint32_t)d;  // >= 100 ms: nothing dithers anyway
    if (iv < wire) iv = wire;
  }
  s_last_us = now;
  s_period_us = s_period_us == 0 ? iv : (s_period_us * 3u + iv) / 4u;
  return pdm::min_dither_fraction(s_period_us);
}
#endif

// Hardware output config (set_hardware_config: GPIO + wire color order per RMT
// channel). g_hw_gen tracks the last-applied lm_hw_config_gen. The GPIOs
// currently driving the two channels (seeded from NVS / led_config.h at boot).
static uint32_t g_hw_gen = 0;
static int g_hw_gpio0 = LED_DATA_PIN;
static int g_hw_gpio1 = LED_DATA_PIN_2;

// The board this player runs on (board_id.h): NVS "board", set by the console's
// "BOARD <name>" and read by board_begin() before the LEDs and the radio come up.
static lm_board::Board g_board = lm_board::Board::kDefault;
// For sensor_bus.cpp (weak there): a pin the board itself owns (the XIAO's RF switch).
extern "C" bool lm_board_gpio_reserved(int pin) { return lm_board::gpio_reserved(g_board, pin); }

#if defined(LM_BOARD_ID)
// Drive the board's own pins (the XIAO's RF switch power + antenna select). Level first,
// then output, so the pin never glitches the other way.
static void board_drive_pins() {
  lm_board::PinLevel pins[4];
  size_t n = lm_board::boot_pins(g_board, pins, 4);
  for (size_t i = 0; i < n; i++) {
    const gpio_num_t g = (gpio_num_t)pins[i].gpio;
    gpio_reset_pin(g);
    gpio_set_pull_mode(g, GPIO_FLOATING);
    gpio_set_level(g, (uint32_t)pins[i].level);
    gpio_set_direction(g, GPIO_MODE_OUTPUT);
  }
}

// Boot: which board (NVS "board"; absent = the default SuperMini wiring) and its pins, before
// the LED driver claims GPIOs and before BLE/Wi-Fi start. Reads NVS through its own read-only
// handle (setup() opens `prefs` later); a fresh chip has no namespace yet, which is quiet here.
static void board_begin() {
  nvs_handle_t h;
  esp_err_t e = nvs_open("ledmapper", NVS_READONLY, &h);
  if (e == ESP_ERR_NVS_NOT_INITIALIZED && nvs_flash_init() == ESP_OK) {
    e = nvs_open("ledmapper", NVS_READONLY, &h);
  }
  if (e == ESP_OK) {
    char b[16] = {0};
    size_t n = sizeof b;
    lm_board::Board parsed;
    if (nvs_get_str(h, "board", b, &n) == ESP_OK && lm_board::parse(b, strlen(b), &parsed)) {
      g_board = parsed;
    }
    nvs_close(h);
  }
  g_hw_gpio0 = lm_board::led_gpio(g_board, LED_DATA_PIN, LED_DATA_PIN);
  g_hw_gpio1 = lm_board::led_gpio(g_board, LED_DATA_PIN_2, LED_DATA_PIN_2);
  if (g_board == lm_board::Board::kDefault) return;
  board_drive_pins();
  Log().printf("[board] %s: RF switch on (GPIO%d low), ceramic antenna (GPIO%d low), LED ch1 "
               "default GPIO%d\n",
               lm_board::name(g_board), lm_board::kXiaoRfSwitchPowerGpio,
               lm_board::kXiaoAntennaSelectGpio, g_hw_gpio1);
}
#endif
// A GPIO change can't touch the RMT channels from the message task without
// racing the transmit task (the sole RMT owner). The poll stages the request
// here; the transmit task performs the reconfigure just before its next push.
// `g_hw_reconfig_req` is written LAST (after the pins) and read first, so the
// transmit task never sees a half-written request.
static volatile int g_hw_req_gpio0 = LED_DATA_PIN;
static volatile int g_hw_req_gpio1 = LED_DATA_PIN_2;
static volatile bool g_hw_reconfig_req = false;
// The reconfigure's outcome, for loop() to log (1 = ok, -1 = failed; written last by
// the transmit task). The transmit task never formats a log line itself: ROM
// vsnprintf alone needs ~1.5 KB, three times what its stack is sized for.
static volatile int g_hw_reconfig_done_gpio0 = 0, g_hw_reconfig_done_gpio1 = 0;
static volatile int8_t g_hw_reconfig_result = 0;

#if defined(LM_BOARD_ID)
// Console "BOARD <name>" applies a board change live, with no restart: the restart it used
// to take landed inside a fresh install's verify window, and with the port reset the rig's
// next console step makes, it used up the loader's one power-loss retry and rolled the
// install back into recovery (rig-4's XIAOs, 2026-12-24). Here, in order: release the pins
// only the old board drove, drive the new board's pins (the XIAO's RF switch takes effect
// at once), move the LED channels off any pin the new board owns (staged for the transmit
// task, which owns the LED peripheral; loop() re-drives the board pins once it has run),
// and install the new board's descriptor. The caller persists the setting for later boots.
static void board_apply_live(lm_board::Board want) {
  const lm_board::Board was = g_board;
  const int s0 = prefs.getInt("hw_gpio0", LED_DATA_PIN);
  const int s1 = prefs.getInt("hw_gpio1", LED_DATA_PIN_2);
  const int g0 = lm_board::led_gpio(want, s0, LED_DATA_PIN);
  const int g1 = lm_board::led_gpio(want, s1, LED_DATA_PIN_2);
  int rel[4];
  const size_t nrel = lm_board::release_pins(was, want, g0, g1, rel, 4);
  for (size_t i = 0; i < nrel; i++) gpio_reset_pin((gpio_num_t)rel[i]);
  g_board = want;
  board_drive_pins();
  String o0 = prefs.getString("hw_ord0", "GRB");
  String o1 = prefs.getString("hw_ord1", "GRB");
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_hw_seed(0, g0, reinterpret_cast<const uint8_t *>(o0.c_str()), o0.length());
  lm_hw_seed(1, g1, reinterpret_cast<const uint8_t *>(o1.c_str()), o1.length());
  if (want == lm_board::Board::kXiaoC6) {
    lm_set_board_caps((const uint8_t *)board_caps_xiao_binaryproto, board_caps_xiao_binaryproto_len);
  } else {
    lm_set_board_caps((const uint8_t *)board_caps_binaryproto, board_caps_binaryproto_len);
  }
  xSemaphoreGive(player_mutex);
  if (g0 != g_hw_gpio0 || g1 != g_hw_gpio1) {
    g_hw_req_gpio0 = g0;
    g_hw_req_gpio1 = g1;
    g_hw_reconfig_req = true;  // written last — see the globals' note
  }
}
#endif

static uint32_t lut_crc(const LutRecord *r) {
  return esp_rom_crc32_le(0, reinterpret_cast<const uint8_t *>(r),
                          offsetof(LutRecord, crc));
}

// Map the flash data partition once (read-only). Returns the mmap base, or
// nullptr if the partition/mapping is unavailable.
static const uint8_t *lut_mmap_base() {
  if (g_lut_map_base != nullptr) return g_lut_map_base;
  if (g_fs_part == nullptr) {
    g_fs_part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA,
                                         ESP_PARTITION_SUBTYPE_ANY, kFsPartition);
    if (g_fs_part == nullptr) return nullptr;
  }
  const void *base = nullptr;
  esp_partition_mmap_handle_t h = 0;
  if (esp_partition_mmap(g_fs_part, 0, g_fs_part->size, ESP_PARTITION_MMAP_DATA,
                         &base, &h) != ESP_OK) {
    return nullptr;
  }
  g_lut_map_base = static_cast<const uint8_t *>(base);
  g_lut_map_handle = h;
  return g_lut_map_base;
}

// Scan the mmap'd partition for the newest valid LUT record and point g_lut at
// its table IN FLASH. Returns true on success. The flash write path keeps the
// cache coherent, so re-scanning the same mapping after a rewrite is safe.
static bool lut_point_at_flash() {
  const uint8_t *base = lut_mmap_base();
  if (base == nullptr || g_fs_part == nullptr) return false;
  const uint8_t magic[4] = {
      (uint8_t)kLutMagic, (uint8_t)(kLutMagic >> 8), (uint8_t)(kLutMagic >> 16),
      (uint8_t)(kLutMagic >> 24)};
  bool found = false;
  size_t best_off = 0;
  uint32_t best_seq = 0;
  const size_t limit = g_fs_part->size - sizeof(LutRecord);
  for (size_t off = 0; off <= limit; off++) {
    if (memcmp(base + off, magic, sizeof magic) != 0) continue;
    LutRecord rec;  // aligned copy for the header reads + crc
    memcpy(&rec, base + off, sizeof rec);
    if (rec.version != kLutVersion || lut_crc(&rec) != rec.crc) continue;
    if (!found || rec.seq > best_seq) {
      found = true;
      best_seq = rec.seq;
      best_off = off;
    }
  }
  if (!found) return false;
  g_lut = reinterpret_cast<const uint8_t (*)[256]>(base + best_off +
                                                   offsetof(LutRecord, lut));
  g_lut_seq = best_seq;
  return true;
}

// Build the LUT for `profile`, serve it from RAM at once, and persist it to littlefs
// (unless the bytes already match what's mapped — deterministic profiles reproduce
// identical bytes on reboot, so this avoids needless flash wear) for the next boot's
// lut_point_at_flash.
//
// The write goes to the littlefs writer task (fs_write_async), and the render path keeps
// the RAM copy until the next boot. This runs on loopTask (a set_color_correction commit,
// poll_color_correction), and its old shape held loopTask for ~400 ms (ctrldrop loopstall,
// [loop] slow color_correction): a drain of the queued writes, a synchronous write, then
// lut_point_at_flash's byte-by-byte scan of the whole data partition through the cache to
// repoint g_lut at the new copy — nothing serviced the RX ring, TCP, wss or the mesh
// meanwhile. Repointing at flash bought nothing: g_lut_ram is static either way, and the
// old flash copy stops being read (g_lut moves to RAM) before its block can be freed.
static void lut_generate_and_store(const cc::GammaProfile &profile) {
  cc::build_lut(profile, g_lut_ram);
#if defined(LM_PDM)
  cc::build_lut16(profile, g_lut16);
#endif
  if (g_lut != nullptr && g_lut != g_lut_ram &&
      memcmp(g_lut, g_lut_ram, sizeof g_lut_ram) == 0) {
    return;  // flash already holds exactly this table
  }
  g_lut = g_lut_ram;
  if (!fs_ok) return;  // no filesystem: RAM only
  LutRecord rec;
  rec.magic = kLutMagic;
  rec.version = kLutVersion;
  rec.seq = ++g_lut_seq;  // newer than every copy the boot scan saw, and than those queued since
  memcpy(rec.lut, g_lut_ram, sizeof rec.lut);
  rec.crc = lut_crc(&rec);
  fs_write_async(kLutPath, reinterpret_cast<const uint8_t *>(&rec), sizeof rec);
}

// Live preview: build the LUT into RAM and point the render path at it WITHOUT
// touching flash, so a rapid stream of updates (dragging curves in the UI)
// doesn't hammer littlefs. The next commit (or a reboot) reconciles flash.
static void lut_apply_ram(const cc::GammaProfile &profile) {
  cc::build_lut(profile, g_lut_ram);
#if defined(LM_PDM)
  cc::build_lut16(profile, g_lut16);
#endif
  g_lut = g_lut_ram;
}

// Boot: use the LUT already in flash if present, else generate + persist the
// default WS2812B table. Runs after fs_begin_and_restore, but works even when
// the littlefs mount failed (it maps the raw partition / falls back to RAM), so
// g_lut is always valid before the render task starts.
static void color_correction_begin() {
  if (!lut_point_at_flash()) {
    lut_generate_and_store(cc::kWs2812b);
  }
#if defined(LM_PDM)
  else {
    // The flash keeps only the 8-bit table. Rebuild the 16-bit one from the profile
    // the core holds, else from the default when the flash table is the default's,
    // else widen the 8-bit codes (dithering still works, without the extra low end).
    float p[6];
    cc::Lut def8;
    cc::build_lut(cc::kWs2812b, def8);
    if (lm_color_correction_params(p) == 0) {
      cc::GammaProfile prof = {{p[0], p[1], p[2]}, {p[3], p[4], p[5]}};
      cc::build_lut16(prof, g_lut16);
    } else if (g_lut != nullptr && memcmp(g_lut, def8, sizeof def8) == 0) {
      cc::build_lut16(cc::kWs2812b, g_lut16);
    } else if (g_lut != nullptr) {
      cc::lut16_from_lut8(g_lut, g_lut16);
    } else {
      cc::build_lut16(cc::kWs2812b, g_lut16);
    }
  }
#endif
  Log().printf("[cc] LUT ready (seq=%u, %s)\n", g_lut_seq,
               g_lut == g_lut_ram ? "RAM" : "flash");
}

// Poll after each handled message (like poll_device_rename): a set_color_correction
// bumps the generation; regenerate + re-persist the LUT when it changes.
static void poll_color_correction() {
  uint32_t gen = lm_color_correction_gen();
  if (gen == g_cc_gen) return;
  g_cc_gen = gen;
  float p[6];
  if (lm_color_correction_params(p) != 0) return;
  cc::GammaProfile prof = {{p[0], p[1], p[2]}, {p[3], p[4], p[5]}};
  // commit=true persists to flash; commit=false is a live preview kept in RAM
  // (the UI streams previews while dragging, then commits once when it closes).
  bool commit = lm_color_correction_commit() != 0;
  if (commit) {
    lut_generate_and_store(prof);
  } else {
    lut_apply_ram(prof);
  }
  Log().printf("[cc] updated gamma=%.2f/%.2f/%.2f lum=%.0f/%.0f/%.0f commit=%d (gen=%u)\n",
               p[0], p[1], p[2], p[3], p[4], p[5], (int)commit, gen);
}

// Poll after each handled message (like poll_color_correction): a set_brightness
// bumps the generation; re-read the global output scale when it changes.
static void poll_brightness() {
  uint32_t gen = lm_brightness_gen();
  if (gen == g_brightness_gen) return;
  g_brightness_gen = gen;
  g_brightness = lm_brightness_u8();
  // A schedule ramp moves it every few frames: one push and one log line at its end.
  if (lm_sched_ramping()) return;
  lm_power_note_brightness();  // a power_state push carries it (smart homes)
  Log().printf("[bright] output scale = %u/255 (gen=%u)\n", g_brightness, gen);
}

// The brightness a user left the lamp at comes back after a restart (#2256): one byte in NVS
// (32 B of its log per write; not in littlefs, so a full storage doesn't matter).
// kept_brightness.rs says which value, and when: one write per slider drag.
static void brightness_restore() {  // setup(), before anything can render
  Preferences p;
  uint8_t v = 0;
  if (p.begin("ledmapper", true)) {
    v = p.isKey("bright") ? p.getUChar("bright", 0) : 0;
    p.end();
  }
  if (!lm_brightness_restore(v)) return;
  poll_brightness();
  Log().printf("[bright] restored: %u/255\n", v);
}

static void poll_kept_brightness() {  // every loop pass
  const uint8_t v = lm_brightness_due((int64_t)millis());
  if (v == 0) return;
  // The writer task does it, as a rename's; with no room in its queue: the next pass. Without
  // a file system there is no writer: in place.
  if (fs_ok) {
    if (!fs_wq_put(kNvsBrightOp, &v, 1, nullptr, 0, false)) return;
  } else {
    LOOP_TIMED("bright_nvs", prefs.putUChar("bright", v));
  }
  lm_brightness_stored(v);
  Log().printf("[bright] kept: %u/255\n", v);
}

// Poll after each handled message (like poll_color_correction): a
// set_hardware_config bumps the gen. Re-apply each channel's wire color order to
// the RMT driver (live — a torn read self-corrects next frame), stage any GPIO
// change for the transmit task, and persist to NVS when the update commits.
static void poll_hardware_config() {
  uint32_t gen = lm_hw_config_gen();
  if (gen == g_hw_gen) return;
  g_hw_gen = gen;
  bool commit = lm_hw_config_commit() != 0;
  // Color order: apply to both channels immediately.
  for (int ch = 0; ch < 2; ch++) {
    uint8_t perm[3];
    if (lm_hw_color_order_perm((uint32_t)ch, perm) == 0) {
      ws2812_set_color_order(ch, perm[0], perm[1], perm[2]);
    }
  }
  // GPIO: stage a reconfigure for the transmit task if either pin changed.
  int g0 = lm_hw_gpio(0), g1 = lm_hw_gpio(1);
  if (g0 < 0) g0 = g_hw_gpio0;
  if (g1 < 0) g1 = g_hw_gpio1;
  // (A safe start keeps the default pins and restarts below.)
  if ((g0 != g_hw_gpio0 || g1 != g_hw_gpio1) && !safe_start_active()) {
    g_hw_req_gpio0 = g0;
    g_hw_req_gpio1 = g1;
    g_hw_reconfig_req = true;  // written last — see the globals' note
  }
  if (commit) {
    prefs.putInt("hw_gpio0", g0);
    prefs.putInt("hw_gpio1", g1);
    // Per-channel LED counts (0 = not set); lm_led_count is -1 when unset.
    int32_t n0 = lm_led_count(0), n1 = lm_led_count(1);
    prefs.putInt("hw_len0", n0 > 0 ? n0 : 0);
    prefs.putInt("hw_len1", n1 > 0 ? n1 : 0);
#if defined(LM_NETOUT)
    for (int ch = 2; ch < 2 + NET_OUTPUT_CHANNELS; ch++) {
      char key[8];
      snprintf(key, sizeof key, "hw_len%d", ch);
      const int32_t n = lm_led_count((uint32_t)ch);
      prefs.putInt(key, n > 0 ? n : 0);
      char ord[8] = {0};
      if (lm_hw_color_order_name((uint32_t)ch, reinterpret_cast<uint8_t *>(ord), sizeof ord - 1) >= 0) {
        snprintf(key, sizeof key, "hw_ord%d", ch);
        prefs.putString(key, ord);
      }
    }
#endif
    char ord0[8] = {0}, ord1[8] = {0};
    if (lm_hw_color_order_name(0, reinterpret_cast<uint8_t *>(ord0), sizeof ord0 - 1) >= 0) {
      prefs.putString("hw_ord0", ord0);
    }
    if (lm_hw_color_order_name(1, reinterpret_cast<uint8_t *>(ord1), sizeof ord1 - 1) >= 0) {
      prefs.putString("hw_ord1", ord1);
    }
    Log().printf("[hw] committed gpio=%d/%d order=%s/%s leds=%d/%d (gen=%u)\n", g0, g1, ord0,
                 ord1, (int)lm_led_count(0), (int)lm_led_count(1), gen);
    if (lm_take_reboot_request()) {
      // Persisted above (each put commits); the reply (reboot_required) goes out
      // before the restart.
      g_reboot_at_ms = millis() + kResizeRebootDelayMs;
      if (g_reboot_at_ms == 0) g_reboot_at_ms = 1;
      Log().printf("[led] %d+%d LEDs outgrow this boot's %u-LED buffers: rebooting to resize\n",
                   (int)lm_led_count(0), (int)lm_led_count(1), (unsigned)g_led_cap);
    }
    safe_start_settings_changed();
  } else {
    Log().printf("[hw] preview gpio=%d/%d (gen=%u)\n", g0, g1, gen);
  }
}

#if defined(LM_SENSORS)
// Capture profile (sensor-core.md §7.5): persist it to NVS when set_capture_profile
// or a new map changed it (an atomic NVS entry write; erased when cleared).
static uint32_t g_cap_prof_gen = 0;
static void poll_capture_profile() {
  uint32_t gen = lm_capture_profile_gen();
  if (gen == g_cap_prof_gen) return;
  g_cap_prof_gen = gen;
  uint8_t buf[192];
  size_t n = lm_capture_profile_get(buf, sizeof buf);
  if (n > 0) {
    prefs.putBytes("cap_prof", buf, n);
  } else if (prefs.isKey("cap_prof")) {
    prefs.remove("cap_prof");
  }
  Log().printf("[sensor] capture profile %s (%u B)\n", n ? "saved" : "cleared", (unsigned)n);
}
#endif

// How this lamp publishes its topics on the mesh (set_topic{publish}: rate, scope, prefix):
// kept across restarts, so lamps that follow `rock/imu/...` still find it. One atomic NVS
// entry, written only when it differs from the stored one.
static uint32_t g_topic_pub_gen = 0;
static constexpr size_t kTopicPubMax = 14;  // uniform_pool.rs PUB_RECORD_MAX
static void poll_topic_pub() {
  // A failed write is tried again with the first message a minute later, until it is stored.
  static uint32_t failed_at = 0;
  static bool failed = false;
  const uint32_t gen = lm_topic_pub_gen();
  if (gen == g_topic_pub_gen && !(failed && millis() - failed_at >= 60000)) return;
  g_topic_pub_gen = gen;
  failed = false;
  uint8_t now[kTopicPubMax], old[kTopicPubMax];
  const size_t n = lm_topic_pub_record(now, sizeof now);
  const size_t was = prefs.isKey("topic_pub") ? prefs.getBytes("topic_pub", old, sizeof old) : 0;
  if (n == 0 || (n == was && memcmp(now, old, n) == 0)) return;
  failed = prefs.putBytes("topic_pub", now, n) != n;
  failed_at = millis();
  Log().printf("[mesh] topic settings %s\n", failed ? "NOT saved" : "saved");
}
// setup(), before the mesh starts.
static void topic_pub_begin() {
  uint8_t rec[kTopicPubMax];
  const size_t n = prefs.isKey("topic_pub") ? prefs.getBytes("topic_pub", rec, sizeof rec) : 0;
  if (n > 0 && !lm_topic_pub_restore(rec, n)) Log().printf("[mesh] stored topic settings unreadable\n");
  g_topic_pub_gen = lm_topic_pub_gen();
}

// Boot-time hardware config: seed the player + RMT driver from NVS (falling back
// to the led_config.h defaults). Must run after lm_player_init + prefs.begin and
// BEFORE render_task starts (so a GPIO reconfigure is a synchronous no-race).
static void hardware_config_begin() {
  int g0 = prefs.getInt("hw_gpio0", LED_DATA_PIN);
  int g1 = prefs.getInt("hw_gpio1", LED_DATA_PIN_2);
  // A stored pin the board owns (GPIO14 = the XIAO's antenna select) moves to the board's
  // default for that channel; the stored value is left for a move back to another board.
  {
    const int b0 = lm_board::led_gpio(g_board, g0, LED_DATA_PIN);
    const int b1 = lm_board::led_gpio(g_board, g1, LED_DATA_PIN_2);
    if (b0 != g0 || b1 != g1) {
      Log().printf("[board] %s owns GPIO%d/%d: LED gpio %d/%d -> %d/%d\n", lm_board::name(g_board),
                   lm_board::kXiaoRfSwitchPowerGpio, lm_board::kXiaoAntennaSelectGpio, g0, g1, b0, b1);
      g0 = b0;
      g1 = b1;
    }
  }
  // A stored pin that carries the radio link (firmware before 1.19.6 took it): never driven,
  // or this start would cut the lamp off. The stored value is left; the app shows the pin used.
  {
    const int s0 = lm_pins::usable(g0, LED_DATA_PIN), s1 = lm_pins::usable(g1, LED_DATA_PIN_2);
    if (s0 != g0 || s1 != g1) {
      Log().printf("[hw] stored gpio %d/%d carries the radio link: using %d/%d\n", g0, g1, s0, s1);
      g0 = s0;
      g1 = s1;
    }
  }
  String o0 = prefs.getString("hw_ord0", "GRB");
  String o1 = prefs.getString("hw_ord1", "GRB");
  int n0 = prefs.getInt("hw_len0", 0);
  int n1 = prefs.getInt("hw_len1", 0);
  // Seed the core so the first welcome echoes the real per-channel config.
  lm_hw_seed(0, g0, reinterpret_cast<const uint8_t *>(o0.c_str()), o0.length());
  lm_hw_seed(1, g1, reinterpret_cast<const uint8_t *>(o1.c_str()), o1.length());
  lm_led_count_seed(0, n0 > 0 ? (uint32_t)n0 : 0);
  lm_led_count_seed(1, n1 > 0 ? (uint32_t)n1 : 0);
#if defined(LM_NETOUT)
  // Network LED channels' counts (the core knows them from the board caps'
  // net_channels, installed before this).
  for (int ch = 2; ch < 2 + NET_OUTPUT_CHANNELS; ch++) {
    char key[8];
    snprintf(key, sizeof key, "hw_len%d", ch);
    const int n = prefs.getInt(key, 0);
    lm_led_count_seed((uint32_t)ch, n > 0 ? (uint32_t)n : 0);
    // Its wire order: RGB unless the color-order check set another (a WLED
    // board applies its strip's own order).
    snprintf(key, sizeof key, "hw_ord%d", ch);
    String ord = prefs.getString(key, "RGB");
    lm_hw_seed((uint32_t)ch, -1, reinterpret_cast<const uint8_t *>(ord.c_str()), ord.length());
  }
#endif
  // Apply the wire color orders to the driver.
  for (int ch = 0; ch < 2; ch++) {
    uint8_t perm[3];
    if (lm_hw_color_order_perm((uint32_t)ch, perm) == 0) {
      ws2812_set_color_order(ch, perm[0], perm[1], perm[2]);
    }
  }
  // The strip was init'd on the led_config.h defaults; if NVS pins differ,
  // reconfigure the RMT channels now (synchronous — transmit task still idle).
  if (safe_start_active()) {
    if (g0 != g_hw_gpio0 || g1 != g_hw_gpio1) safe_start_left_off("led_pins");
  } else if (g0 != g_hw_gpio0 || g1 != g_hw_gpio1) {
    if (ws2812_reconfigure(g0, g1)) {
      g_hw_gpio0 = g0;
      g_hw_gpio1 = g1;
    } else {
      Log().printf("[hw] boot RMT reconfigure to gpio=%d/%d FAILED\n", g0, g1);
    }
  }
  g_hw_req_gpio0 = g_hw_gpio0;
  g_hw_req_gpio1 = g_hw_gpio1;
  g_hw_gen = lm_hw_config_gen();
  Log().printf("[hw] boot gpio=%d/%d order=%s/%s leds=%d/%d\n", g_hw_gpio0, g_hw_gpio1,
               o0.c_str(), o1.c_str(), n0, n1);
}

// Map an 8-bit RGB triple through the active per-channel LUT (indexed directly
// from flash), then scale by the global output brightness. Used on the CONTENT
// render paths (effects); the camera calibration patterns (mapping
// gray-code, counting probe) stay uncorrected AND unscaled so their known signal
// values reach the camera unchanged.
static inline Rgb cc_apply(const uint8_t rgb[3]) {
  const uint8_t (*lut)[256] = g_lut;
  Rgb c = (lut == nullptr) ? Rgb(rgb[0], rgb[1], rgb[2])
                            : Rgb(lut[0][rgb[0]], lut[1][rgb[1]], lut[2][rgb[2]]);
  if (g_frame_scale < 255) c.nscale8(g_frame_scale);
  return c;
}

#ifdef LM_FXDG
#include "firmware/player_app/fxdg_fxb_res.h"
// TEST IMAGE (:esp32p4_player_c6_fxdg): the real-render digest check. At boot it maps a
// synthetic fixture (lm_fxdg_map) and runs phases of kFxdgFrames frames each through
// the normal render loop:
//   phases 0..3: each of the owner's four effects alone (deck A);
//   phase 4: effect 0 crossfading into effect 1 at 0.37, linear RGB, CPU blend;
//   phase 5: the same with the experimental PPA blend.
// Every frame logs `[fxdg] f=<seq> t=<bits> dt=<bits> n=<leds> h=<fnv>` over the
// colours before colour correction. In phase 5 the digest is of the CPU blend of the
// same two deck outputs, and the PPA's difference from it is counted (ppa=<channels
// off>/<max>). tools/fxdg_replay.rs replays the log on the host and checks every frame.
static constexpr uint32_t kFxdgLeds = 1024, kFxdgFrames = 90;
static const struct {
  const char *name;
  const char *fxb;
  const size_t *len;
} kFxdgFx[] = {
    {"fire_helix_moving_opt", fire_helix_moving_opt_fxb, &fire_helix_moving_opt_fxb_len},
    {"metaballs_sign_opt", metaballs_sign_opt_fxb, &metaballs_sign_opt_fxb_len},
    {"rainbow_overload_sign_2_opt", rainbow_overload_sign_2_opt_fxb, &rainbow_overload_sign_2_opt_fxb_len},
    {"rainforest_opt", rainforest_opt_fxb, &rainforest_opt_fxb_len},
};
static int g_fxdg_phase = -1;
static uint32_t g_fxdg_left = 0;
static uint32_t g_fxdg_h = 0, g_fxdg_ppa_off = 0, g_fxdg_ppa_max = 0;
static inline void fxdg_hash(const uint8_t *p, size_t k) {
  for (size_t i = 0; i < k; i++) g_fxdg_h = (g_fxdg_h ^ p[i]) * 16777619u;
}

// Before each frame, under the player lock: move to the next phase when this one is done.
static void fxdg_sequence() {
  if (g_fxdg_phase >= 6) return;
  if (g_fxdg_left == 0) {
    if (g_fxdg_phase >= 0) {
      char st[160];
      size_t k = lm_fx_lanes(-1, st, sizeof st - 1);
      st[k] = 0;
      Log().printf("[fxdg] end phase=%d %s\n", g_fxdg_phase, st);
    }
    g_fxdg_phase++;
    bool ok = true;
    if (g_fxdg_phase == 0) {
      uint8_t po[96];
      lm_power_console((const uint8_t *)"ON INSTANT", 10, millis(), po, sizeof po);
      Log().printf("[fxdg] map n=%u\n", (unsigned)lm_fxdg_map(kFxdgLeds));
    }
    if (g_fxdg_phase < 6) {
      int a = g_fxdg_phase < 4 ? g_fxdg_phase : 0;
      ok = lm_fxdg_deck_b(nullptr, 0, 0.0f, false) && lm_fx_load((const uint8_t *)kFxdgFx[a].fxb, *kFxdgFx[a].len);
      lm_fx_set_active(true);
      if (g_fxdg_phase >= 4) ok = ok && lm_fxdg_deck_b((const uint8_t *)kFxdgFx[1].fxb, *kFxdgFx[1].len, 0.37f, g_fxdg_phase == 5);
      Log().printf("[fxdg] phase=%d a=%s b=%s xf=%s ok=%d\n", g_fxdg_phase, kFxdgFx[a].name,
                   g_fxdg_phase >= 4 ? kFxdgFx[1].name : "-",
                   g_fxdg_phase == 5 ? "ppa" : g_fxdg_phase == 4 ? "cpu" : "-", (int)ok);
      g_fxdg_left = kFxdgFrames;
    } else {
      Log().printf("[fxdg] done\n");
      return;
    }
  }
  g_fxdg_left--;
  g_fxdg_h = 2166136261u;
  g_fxdg_ppa_off = g_fxdg_ppa_max = 0;
}
#endif

#if CONFIG_IDF_TARGET_ESP32P4
// EXPERIMENTAL PPA crossfade (SetCrossfade.ppa_blend, off unless a crossfade asks for
// it). When both decks render mid-fade, render_once shades deck A and deck B into
// their own frame buffers and the PPA blends the whole frame in one transaction
// (~26 cycles/LED vs the CPU's ~186). NOT bit-exact: the PPA's fixed-point blend
// differs from blend_rgb8 by up to 2 (of 255) on some channels, and no PPA setting
// changes that (docs/design/p4-pie-simd.md §5). LEDs only one deck produced keep
// that deck's colour, as the CPU path does.
struct P4Xfade {
  static constexpr uint8_t kNone = 0, kA = 1, kB = 2, kBoth = 3, kUnmapped = 4;
  uint8_t *a = nullptr, *b = nullptr, *out = nullptr, *flags = nullptr;
  uint32_t alpha = 0;
};
static ppa_client_handle_t s_xf_ppa = nullptr;
static uint8_t *s_xf_buf[3] = {};
static size_t s_xf_cap = 0;
static uint8_t *s_xf_flags = nullptr;  // kMaxLeds, with the frame buffers
static bool s_xf_unavailable = false;  // registration/allocation failed once: CPU only

// True (and `xf` set up) when this frame is a PPA crossfade. First use registers the
// PPA client and allocates the three frame buffers (PSRAM, else internal DMA RAM).
__attribute__((noinline)) static bool p4_ppa_xfade_begin(uint32_t n, P4Xfade *xf) {
  int32_t alpha = lm_fx_xfade_ppa_alpha();
  if (alpha < 0 || n == 0 || n > kMaxLeds || s_xf_unavailable) return false;
  if (s_xf_ppa == nullptr) {
    ppa_client_config_t cfg = {};
    cfg.oper_type = PPA_OPERATION_BLEND;
    cfg.max_pending_trans_num = 1;
    // The PPA's DMA wants the buffers aligned and sized to the L1 and L2 cache
    // line (128 B on the P4).
    s_xf_cap = (kMaxLeds * 3 + 127) & ~size_t(127);
    bool ok = ppa_register_client(&cfg, &s_xf_ppa) == ESP_OK;
    for (auto &p : s_xf_buf) {
      if (!ok) break;
      p = static_cast<uint8_t *>(heap_caps_aligned_calloc(128, 1, s_xf_cap, MALLOC_CAP_SPIRAM));
      if (p == nullptr)
        p = static_cast<uint8_t *>(heap_caps_aligned_calloc(128, 1, s_xf_cap, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
      ok = p != nullptr;
    }
    if (ok) s_xf_flags = static_cast<uint8_t *>(heap_caps_calloc(kMaxLeds, 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!s_xf_flags) ok = false;
    if (!ok) {
      s_xf_unavailable = true;
      Log().printf("[fx] PPA crossfade unavailable (no PPA client or buffers): CPU blend\n");
      return false;
    }
    Log().printf("[fx] PPA crossfade on (experimental, not bit-exact)\n");
  }
  xf->a = s_xf_buf[0];
  xf->b = s_xf_buf[1];
  xf->out = s_xf_buf[2];
  xf->flags = s_xf_flags;
  xf->alpha = static_cast<uint32_t>(alpha);
  return true;
}

// Blend the frame (deck B over deck A at xf->alpha) and write leds[0, n) as the
// per-LED path would. Returns the LEDs no deck produced (kept as they were).
__attribute__((noinline)) static uint32_t p4_ppa_xfade_finish(uint32_t n, P4Xfade *xf, Rgb *out_leds) {
  ppa_blend_oper_config_t cfg = {};
  cfg.in_bg.buffer = xf->a;
  cfg.in_bg.pic_w = n;
  cfg.in_bg.pic_h = 1;
  cfg.in_bg.block_w = n;
  cfg.in_bg.block_h = 1;
  cfg.in_bg.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.in_fg = cfg.in_bg;
  cfg.in_fg.buffer = xf->b;
  cfg.out.buffer = xf->out;
  cfg.out.buffer_size = s_xf_cap;
  cfg.out.pic_w = n;
  cfg.out.pic_h = 1;
  cfg.out.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.bg_alpha_update_mode = PPA_ALPHA_FIX_VALUE;
  cfg.bg_alpha_fix_val = 255;
  cfg.fg_alpha_update_mode = PPA_ALPHA_FIX_VALUE;
  cfg.fg_alpha_fix_val = xf->alpha;
  cfg.mode = PPA_TRANS_MODE_BLOCKING;
  bool hw = ppa_do_blend(s_xf_ppa, &cfg) == ESP_OK;
  uint32_t bad = 0;
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t *pa = xf->a + 3 * i, *pb = xf->b + 3 * i;
    switch (xf->flags[i]) {
      case P4Xfade::kBoth:
#ifdef LM_FXDG
        {
          uint8_t c[3];
          lm_fx_xfade_cpu(pa, pb, c);
          fxdg_hash(c, 3);
          for (int k = 0; k < 3 && hw; k++) {
            int d = abs((int)xf->out[3 * i + k] - (int)c[k]);
            if (d) g_fxdg_ppa_off++;
            if ((uint32_t)d > g_fxdg_ppa_max) g_fxdg_ppa_max = (uint32_t)d;
          }
        }
#endif
        if (hw) {
          out_leds[i] = cc_apply(xf->out + 3 * i);
        } else {
          uint8_t c[3];
          lm_fx_xfade_cpu(pa, pb, c);
          out_leds[i] = cc_apply(c);
        }
        break;
      case P4Xfade::kA:
#ifdef LM_FXDG
        fxdg_hash(pa, 3);
#endif
        out_leds[i] = cc_apply(pa);
        break;
      case P4Xfade::kB:
#ifdef LM_FXDG
        fxdg_hash(pb, 3);
#endif
        out_leds[i] = cc_apply(pb);
        break;
      case P4Xfade::kUnmapped:
        break;  // already black
      default:
#ifdef LM_FXDG
        fxdg_hash((const uint8_t *)"\xee", 1);
#endif
        bad++;  // cancelled on both decks: keep the LED's previous colour
    }
  }
  return bad;
}
#endif

// Stash the latest effect-control frame (set_effect / set_uniforms) to flush
// once live tuning settles.
// Take ownership of `frame` (heap, `len` bytes) as the pending save, replacing any older one.
static void set_pending_fx_sel(uint8_t *frame, size_t len) {
  free(pending_fx_sel);
  pending_fx_sel = frame;
  pending_fx_sel_len = len;
  fx_sel_dirty = true;
  fx_sel_dirty_at = millis();
}

static void queue_fx_sel_save(const uint8_t *data, size_t len) {
  if (len == 0 || len > kFxSelMax) return;  // too big to persist (bounded)
  uint8_t *frame = static_cast<uint8_t *>(malloc(len));
  if (frame == nullptr) {
    // Keep the older pending frame (if any); the next control frame retries.
    Log().printf("[fx] effect save: no heap for %u B; keeping the previous selection\n",
                 (unsigned)len);
    return;
  }
  memcpy(frame, data, len);
  set_pending_fx_sel(frame, len);
}

// Called from loop(); one flash write per settled edit, not per slider tick. `now`: a planned
// restart is next, so the last edit is kept whether it settled or not.
static void flush_fx_sel_save(bool now = false) {
  if (!fx_sel_dirty) return;
  if (!now && millis() - fx_sel_dirty_at < kFxSelSaveQuietMs) return;
  if (!now && millis() - fx_live_at < kFxSelSaveQuietMs) return;  // controls still moving
  uint8_t tag[fx_sel_tag::kLen];
  fx_sel_tag::encode(g_fx_crc, tag);  // the effect it belongs to
  if (!fs_wq_put(kEffectSelPath, tag, sizeof tag, pending_fx_sel, pending_fx_sel_len, false)) {
    fs_write_parts(kEffectSelPath, tag, sizeof tag, pending_fx_sel, pending_fx_sel_len);  // (in place)
  }
  fx_sel_dirty = false;
  free(pending_fx_sel);
  pending_fx_sel = nullptr;
  pending_fx_sel_len = 0;
}

// Delete every stored LED-groups module (/lfs/gm/*): they were built for groups that
// just changed. Nothing there before led-groups PR-3 (the directory may not exist).
static void group_modules_drop() {
  DIR *d = opendir(kModuleDir);
  if (d == nullptr) return;
  char path[48];
  for (struct dirent *e = readdir(d); e != nullptr; e = readdir(d)) {
    if (e->d_name[0] == '.') continue;
    snprintf(path, sizeof path, "%s/%s", kModuleDir, e->d_name);
    remove(path);
  }
  closedir(d);
}

// The stored group module for `hash`: /lfs/gm/<hash>.fxm.
static void gm_path(char *out, size_t cap, uint32_t hash) {
  snprintf(out, cap, "%s/%08lx.fxm", kModuleDir, (unsigned long)hash);
}

// Log the last link bake once (docs/design/led-groups.md "Bake cost"): the HITL reads it.
static void gm_log_bake(const char *why) {
  static uint32_t logged = 0;
  uint32_t b[7];
  lm_gm_bake_stats(b);
  if (b[6] == logged) return;
  logged = b[6];
  Log().printf("[gm] bake %s us=%lu max_us=%lu leds=%lu lanes=%lu live=%lu bytes=%lu n=%lu\n", why,
               (unsigned long)b[0], (unsigned long)b[1], (unsigned long)b[2], (unsigned long)b[3],
               (unsigned long)b[4], (unsigned long)b[5], (unsigned long)b[6]);
}

// A submit_module the player accepted (and bound): keep it as /lfs/gm/<hash>.fxm, and delete
// the least recently bound module beyond the 12 kept.
static void gm_persist(const uint8_t *req, size_t req_len) {
  uint32_t hash = 0, off = 0, len = 0, evict = 0;
  if (!lm_gm_persist(&hash, &off, &len, &evict)) return;
  char path[48];
  if (evict != 0) {
    gm_path(path, sizeof path, evict);
    remove(path);
  }
  if ((size_t)off + len > req_len) return;
  mkdir(kModuleDir, 0775);  // EEXIST after the first
  gm_path(path, sizeof path, hash);
  const bool ok = fs_write_file(path, req + off, len);
  gm_absent_clear(hash);
  Log().printf("[gm] module %08lx stored %s (%u B)%s\n", (unsigned long)hash, ok ? "ok" : "FAILED", (unsigned)len,
               evict ? ", evicted one" : "");
}

// Boot: tell the player which modules the store holds (its LRU table), deleting any beyond
// the 12 kept.
static void gm_seed() {
  DIR *d = opendir(kModuleDir);
  if (d == nullptr) return;
  char path[48];
  int n = 0;
  for (struct dirent *e = readdir(d); e != nullptr; e = readdir(d)) {
    // <hash, up to 8 hex digits>.fxm (gm_path's names). strtoul, not sscanf: this was the
    // only scanf on the P4, and scanf and strtod are ~17 KB of the P4's OTA slot.
    char *end = nullptr;
    const unsigned long h = strtoul(e->d_name, &end, 16);
    if (end == e->d_name || end - e->d_name > 8 || strcmp(end, ".fxm") != 0 || h == 0) continue;
    const uint32_t gone = lm_gm_seed((uint32_t)h);
    n++;
    if (gone != 0) {
      gm_path(path, sizeof path, gone);
      remove(path);
    }
  }
  closedir(d);
  if (n) Log().printf("[gm] %d group module(s) in the store\n", n);
}

// A new map: its LED groups (and their modules) no longer apply (D-704). The player
// dropped them already (handle_map_upload); this drops the files. Not for the stored map
// again (lm_map_kept_fixture, #1453).
static void groups_files_drop() {
  remove(kGroupsPath);
  group_modules_drop();
}

// A new map is live: what belongs to the old one goes, once the new one is stored. A save that
// fails keeps the old map, so its topology and groups stay too. The topology's removal is
// queued behind the commit (kIfCommitted); the groups go on loopTask when the commit's result
// is in (fs_map_reply_push, before the upload's answer: a groups upload that follows it is
// never removed by this drop).
static map_reply::Leftovers g_map_leftovers;
static bool g_topo_drop = false;  // the topology's removal found no room in the queue: with the groups
static void map_replaced_files(bool queued, bool saved) {
  if (lm_map_kept_fixture() || (!queued && !saved)) return;
  if (queued) {
    g_topo_drop = !fs_wq_put(kTopoPath, nullptr, 0, nullptr, 0, true, false, fs_wq::kIfCommitted);
    g_map_leftovers.replaced();
    return;
  }
  if (!fs_wq_put(kTopoPath, nullptr, 0, nullptr, 0, true)) fs_remove(kTopoPath);
  groups_files_drop();
}

// Persist state after a SUCCESSFUL upload/selection so it survives a reboot:
// the map+topology (fixture) and the effect + its selection (auto-resume the show).
// A new map invalidates any stored topology.
// persist_if_upload's answer for a map / topology (fs_map_answer): the reply's length as it
// was, 0 when it is held for the commit, or an error's length (in tx) when the save failed.
// -1: not a map / topology save (the reply goes as it was).
static int32_t g_persist_answer = -1;
// Whether this dispatch's reply can still be held (it hasn't been sent yet, and goes to a
// connection fs_map_reply_push can reach later).
static bool g_can_hold_reply = false;
static void persist_if_upload(const uint8_t *req, size_t req_len,
                              const uint8_t *reply, size_t reply_len) {
  const int32_t req_arm = lm_envelope_arm(req, req_len);
  const int32_t reply_arm = lm_envelope_arm(reply, reply_len);
#if defined(LM_SENSORS)
  // A new map: its capture profile and the IMU extrinsic's yaw no longer apply
  // (sensor-core.md §7). Live uploads only — the boot replay never gets here.
  if (reply_arm == kArmResultReady && req_arm == kArmSubmitMap) lm_map_replaced();
#endif
  if (!fs_ok) {
    // Groups the player can't persist can't be echoed either (they are read back
    // from the file): forget them.
    if (reply_arm == kArmResultReady && req_arm == kArmSubmitGroups) lm_groups_forget();
    return;
  }
  // A locked kiosk persists nothing a visitor does: their effects / uniforms are
  // RAM-only and the idle revert (or a reboot) brings the attract snapshot back.
  if (lm_kiosk_msg_locked()) return;
  if (reply_arm == kArmResultReady && req_arm == kArmSubmitEffect) {
    // A transition effect (submit_effect power_slot): keep its frame.
    const uint32_t slot = lm_power_take_store();
    if (slot != 0) {
      fs_write_file(slot == 1 ? kPowerOnFxPath : kPowerOffFxPath, req, req_len);
      Log().printf("[power] stored the %s transition effect (%u B)\n", slot == 1 ? "ON" : "OFF",
                   (unsigned)req_len);
      return;
    }
  }
  if (reply_arm == kArmResultReady && req_arm == kArmSubmitMap) {
    // To the writer task, in this order (ctrldrop loopstall: the synchronous write and the
    // usage walk after it held loopTask 60-90 ms per map upload). A read sees the queued map.
    // The reply waits for the commit (fs_map_answer): "saved" only once it is on the flash.
    const bool queued = g_can_hold_reply && fs_map_save(0, nullptr, req, req_len);
    const bool saved = queued || fs_write_file(kMapPath, req, req_len);
    if (!saved) g_commit_full = false;  // (fs_write_file doesn't say why)
    g_persist_answer = fs_map_answer(0, queued, saved, (int32_t)reply_len);
    map_replaced_files(queued, saved);  // (its topology and groups, D-704; the stored map again keeps them, #1453)
  } else if (reply_arm == kArmResultReady && req_arm == kArmSubmitGroups) {
    // New groups (or a clear): the stored frame IS what get_stored_map reads the
    // groups back from, so a failed write forgets them. Every group module was
    // built for the old groups.
    g_map_leftovers.due = false;  // (the old map's groups are replaced here)
    if (!lm_groups_stored()) {
      remove(kGroupsPath);
    } else if (!fs_write_file(kGroupsPath, req, req_len)) {
      Log().printf("littlefs: could not store the LED groups (%u B)\n", (unsigned)req_len);
      lm_groups_forget();
      remove(kGroupsPath);
    }
    group_modules_drop();
  } else if (reply_arm == kArmResultReady && req_arm == kArmSubmitModule) {
    gm_log_bake("module");
    gm_persist(req, req_len);
  } else if (reply_arm == kArmResultReady && req_arm == kArmSubmitTopology) {
    const bool queued = g_can_hold_reply && fs_map_save(1, nullptr, req, req_len);
    const bool saved = queued || fs_write_file(kTopoPath, req, req_len);
    if (!saved) g_commit_full = false;
    g_persist_answer = fs_map_answer(1, queued, saved, (int32_t)reply_len);
  } else if (reply_arm == kArmResultReady && req_arm == kArmSubmitEffect &&
             lm_fx_last_deck() == 0 && !lm_fxs_last_was_store()) {
    // A validated deck-A effect upload: persist the raw .fxb frame (the effect
    // bytecode) so it auto-resumes on boot. A new effect supersedes any prior
    // selection/uniforms (they belong to the old effect). Deck B is runtime-only
    // (docs/design/uniform-keypoints.md): a show re-cues it.
    gm_log_bake("load");
    fs_persist_effect(req, req_len);
  } else if (reply_arm == kArmResultReady && req_arm == kArmSubmitEffect && lm_fx_last_deck() == 1 &&
             !lm_fxs_last_was_store()) {
    keep_deckb_frame(req, req_len);  // deck B: RAM only, for a mesh catch-up (D-465)
  } else if (reply_arm == kArmDriverState && req_arm == kArmSubmitDriver) {
    // A loaded driver (the reply is its state; a refused one replies an error): keep its
    // frame so it runs again after a reboot.
    // Off the dispatch, through the write queue (#2142: 1.1 s in place at 560+560).
    fs_write_async(kDriverPath, req, req_len);
  } else if (reply_arm == kArmDriverState && req_arm == kArmRemoveDriver) {
    fs_remove(kDriverPath);  // (its upload may still be queued: it must not land after)
    safe_start_file_written(kDriverPath);
  } else if (reply_arm == kArmWelcome && req_arm == kArmSetFixturePose) {
    // A validated room pose (or a clear): persist the frame unless commit=false.
    if (lm_fixture_pose_commit()) fs_write_file(kPosePath, req, req_len);
  } else if (reply_arm == kArmPlaybackState &&
             (req_arm == kArmSetEffect || req_arm == kArmSetUniforms) &&
             lm_fx_last_deck() == 0 && !lm_fx_a_is_black()) {
    // Deck-A effect selection / live uniforms — coalesced (live tuning fires
    // rapidly). A set_uniforms with commit=false is a live preview: not saved.
    if (req_arm == kArmSetUniforms && !lm_set_uniforms_commit()) return;
    queue_fx_sel_save(req, req_len);
  } else if (reply_arm == kArmPlaybackState && req_arm == kArmBlendKeypoints &&
             lm_kp_commit()) {
    // A committed keypoint blend: persist its TARGET as a set_uniforms frame
    // (encoded by the fx layer), through the same coalesced save — so a blend
    // that is still morphing persists where it is going, not where it is.
    uint8_t *frame = static_cast<uint8_t *>(malloc(kFxSelMax));
    int32_t n = frame != nullptr ? lm_kp_commit_frame(frame, kFxSelMax) : 0;
    if (n > 0) {
      uint8_t *fit = static_cast<uint8_t *>(realloc(frame, (size_t)n));
      set_pending_fx_sel(fit != nullptr ? fit : frame, (size_t)n);
    } else {
      if (frame == nullptr) Log().printf("[fx] keypoint save: no heap for %u B\n", (unsigned)kFxSelMax);
      free(frame);
    }
  }
}

// Read up to `n` bytes of `f` (an fs_open stream) into `buf`: a whole block per VFS call.
// This toolchain's newlib fread is the size-optimized one, with no unbuffered shortcut: on the
// unbuffered FILEs fs_open makes (_IONBF, no per-file stdio buffer) it refills ONE BYTE at a
// time, each a VFS + littlefs call: ~65 us per byte on the C6 (a 512-B block 33 ms, a 4 KB read
// 260 ms, where the partition reads 512 B in 0.1 ms and 4 KB in 0.6 ms; measured on hitl-rig-1).
// A file reads straight from its fd instead. A queued write's in-memory copy (fs_wq_open: a
// fopencookie stream, no fd) still goes through fread, whose per-byte refill is a memcpy there.
// No buffer per open file (RAM). The stream's own position is not used after this: seek with
// fs_rewind, not fseek.
static size_t fs_read(FILE *f, void *buf, size_t n) {
  const int fd = fileno(f);
  if (fd < 0) return fread(buf, 1, n, f);
  size_t got = 0;
  while (got < n) {
    const ssize_t r = read(fd, static_cast<uint8_t *>(buf) + got, n - got);
    if (r <= 0) break;
    got += (size_t)r;
  }
  return got;
}

// Back to the first byte of a stream read with fs_read.
static void fs_rewind(FILE *f) {
  const int fd = fileno(f);
  if (fd < 0) {
    fseek(f, 0, SEEK_SET);
  } else {
    lseek(fd, 0, SEEK_SET);
  }
}

// Refill callback for lm_decode_upload_stream: pull the next block straight off
// the open LittleFS file (ctx is the FILE*). 0 = EOF.
static size_t upload_refill(void *ctx, uint8_t *buf, size_t cap) { return fs_read(static_cast<FILE *>(ctx), buf, cap); }

// Refill for a MAP upload's decode, called with player_mutex held: lets the render go while
// the block is read off flash. The read was the decode's whole cost while it went through
// fread (~14 ms per 512-B block on the C6, 0.86 ms per LED: 98 % of the 440 ms a 512-LED map
// held the lock, measured; fs_read: one VFS call per block), and the render takes player_mutex
// every frame, so holding it across the reads froze the effect for the whole decode. handle_map_upload keeps the current map's LED count, groups, topology and
// caches until the decode ends and writes each new position in place, so a frame between
// blocks plays the current map with the LEDs decoded so far already moved (memory stays fixed
// size: no staging copy, which would need ~12 B per LED). Messages are dispatched one at a
// time by the task running this decode, so no second upload starts meanwhile; the tasks that
// may take the lock between blocks (render, mesh staging, OSC) don't touch the map. Not for
// topology: its decode rebuilds the arena the render reads.
static size_t upload_refill_map(void *ctx, uint8_t *buf, size_t cap) {
  xSemaphoreGive(player_mutex);
  const size_t n = fs_read(static_cast<FILE *>(ctx), buf, cap);
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  return n;
}

// Rewind callback: back to the frame's first byte (a topology decodes in two
// passes over the file).
static void upload_rewind(void *ctx) { fs_rewind(static_cast<FILE *>(ctx)); }

// Replay a persisted frame through the session core on boot — the SAME decode a
// live upload takes. map/topology can be big, so they stream off flash block by
// block (no whole-frame buffer); everything else (effect, selection, uniforms)
// is control-sized and decodes in one pass through a staged copy (rx_stage_get).
// `crc`: the CRC-32 of the file (for fx.pb). `sel`: the file is a stored selection: replayed
// only when its tag matches fx.pb (fx_sel_tag.h).
//
// Its reply says whether the lamp took it. A stored map or effect it refuses (littlefs checks
// its own records, not a file's contents) is an incident: the lamp starts without it (#2041).
// So is a stored sensor driver it has no memory for (#2011).
static void fs_replay(const char *path, uint32_t *crc = nullptr, bool sel = false) {
  FILE *f = fs_open(path, "rb");
  if (f == nullptr) return;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (n <= 0) {
    fclose(f);
    return;
  }
  uint8_t hdr[8];
  size_t hn = fread(hdr, 1, sizeof hdr, f);
  fseek(f, 0, SEEK_SET);
  const int32_t arm = lm_envelope_arm(hdr, hn);
  int64_t now = (int64_t)millis();
  int32_t reply = -1;  // stays -1: read short, or too big to be anything but a damaged map
  bool replayed = true;
  bool staged = false;  // the frame was read into the fx aux region (lm_aux_stage)
  uint8_t why = lm_incident::kWhyOther;
  if (arm == kArmSubmitMap || arm == kArmSubmitTopology) {
    reply = lm_decode_upload_stream(arm, upload_refill, upload_rewind, f, (size_t)n, tx, sizeof tx);
  } else if ((size_t)n <= kRxCap) {
    uint8_t *buf = aux_stage_get((size_t)n, &staged);
    size_t got = buf ? fread(buf, 1, (size_t)n, f) : 0;
    size_t off = 0;
    const fx_sel_tag::Replay how =
        sel && got == (size_t)n ? fx_sel_tag::check(buf, got, g_fx_crc, &off) : fx_sel_tag::Replay::kLegacy;
    if (crc != nullptr && got == (size_t)n) *crc = esp_rom_crc32_le(0, buf, got);
    if (how != fx_sel_tag::Replay::kStale && got == (size_t)n) aux_stage_off_for_deck_b(&buf, got, &staged, off);
    if (how == fx_sel_tag::Replay::kStale) {
      // Made for another effect (a power cut between an effect save's two writes): its
      // values mean nothing to this one.
      Log().printf("littlefs: %s belongs to another effect: not restored\n", path);
      replayed = false;
    } else if (got == (size_t)n) {
      reply = lm_player_replay(buf + off, got - off, now, tx, sizeof tx);  // (a stored hold loads)
    } else if (buf == nullptr) {
      Log().printf("littlefs: no heap to restore %s (%ld B)\n", path, n);
      why = lm_incident::kWhyNoMemory;
    }
    aux_stage_put(buf, staged);
  }
  if (replayed) {
    const int32_t got = reply > 0 ? lm_envelope_arm(tx, (size_t)reply) : kArmErrorReply;
    const bool upload = path == kMapPath || path == kEffectPath;
    const bool took = upload ? got == kArmResultReady : got != kArmErrorReply;
    Log().printf("littlefs: %s %s (%ld B%s)\n", took ? "restored" : "REFUSED", path, n,
                 staged ? ", staged in the fx aux region" : "");
    // A driver without memory stays stored: the next start tries it again (#2011).
    if ((upload || path == kDriverPath) && !took && lm_incident_storage_lost) {
      if (why == lm_incident::kWhyOther) why = lm_incident::why_lost(tx, reply);
      lm_incident_storage_lost(path + strlen(kFsBase) + 1, lm_incident::kNotLoaded, why);
    }
  }
  fclose(f);
  rx_len = 0;
}

// Uniform keypoint store hooks (ffi.rs lm_kp_set_store), defined at the end of
// this file: kept out of the code before render_once so its flash layout (and
// the fx_bench hot loop's cache behaviour) doesn't move.
static int32_t kp_fs_read(const uint8_t *name, size_t len, uint8_t *buf, size_t cap);
static int32_t kp_fs_write(const uint8_t *name, size_t len, const uint8_t *buf, size_t n);
// Set while lm_player_handle holds the player mutex (PR-41): the store hooks' writes go to
// the write queue (C13: the writer task does them) and nothing walks the filesystem.
static bool g_fs_defer = false;
// ...and the files they READ under it are read before it is taken (fs_prefetch).
// Out of line (noinline): their frames stay off the dispatch path loopTask's stack bound sums.
__attribute__((noinline)) static void fs_prefetch(const uint8_t *msg, size_t len);
__attribute__((noinline)) static void fs_prefetch_drop();
// The effect store's 8 record headers alone (the schedule's stored-effect lookup).
__attribute__((noinline)) static void fs_prefetch_fxs();
// littlefs usage for the effect store's space check, measured outside the player mutex
// (esp_littlefs_info walks the filesystem: ~50 ms of flash reads, which under the mutex held
// the render task off). Refreshed after each message that wrote, below render (PR-41).
static size_t g_fs_total = 0, g_fs_used = 0;
__attribute__((noinline)) static void fs_usage_refresh();
static void kp_fs_remove(const uint8_t *name, size_t len);
static int32_t fxs_fs_write(const uint8_t *name, size_t len, const uint8_t *a, size_t a_len, const uint8_t *b,
                            size_t b_len);

// The kiosk's entropy (its guest pass, D-715): the hardware RNG.
static void kiosk_rng(uint8_t *out, size_t n) { esp_fill_random(out, n); }

// Kiosk config from littlefs: true when the device should boot into the attract
// snapshot (enabled, a snapshot recorded, and its effect frame present).
static bool kiosk_boot_attract() {
  uint8_t rec[LM_KIOSK_RECORD_LEN];
  size_t n = 0;
  FILE *f = fs_open(kKioskCfgPath, "rb");
  if (f != nullptr) {
    n = fread(rec, 1, sizeof rec, f);
    fclose(f);
  }
  // A v1 (kiosk v1 firmware, LM_KIOSK_RECORD_LEN_V1 bytes) or v2 record: decode decides.
  bool attract = lm_kiosk_seed(n > 0 ? rec : nullptr, n);
  if (!attract) return false;
  FILE *fx = fs_open(kKioskFxPath, "rb");
  if (fx == nullptr) return false;
  fclose(fx);
  return true;
}

// Mount the LittleFS store and restore a previously-mapped fixture: the map
// first (sets the stored id), then its topology (validated against that id).
// Runs in setup() before the render task starts, so no player_mutex is needed.
// A cut in a pair's write (fs_wq::apply_pair) can leave mesh_look.new, always the newest
// record: renamed over mesh_look.bin when it names the fx.pb on the flash, removed otherwise. Then fx.pb and its record belong together.
static void fs_pair_boot() {
  FILE *f = fs_open(kMeshLookSide, "rb");
  if (f == nullptr) return;
  uint8_t side[64], hash[32];
  const size_t sn = fread(side, 1, sizeof side, f);
  fclose(f);
  bool have_fx = false;
  if ((f = fs_open(kEffectPath, "rb")) != nullptr) {
    mbedtls_sha256_context c;
    mbedtls_sha256_init(&c);
    mbedtls_sha256_starts(&c, 0);
    uint8_t b[256];
    size_t n;
    while ((n = fread(b, 1, sizeof b, f)) > 0) mbedtls_sha256_update(&c, b, n);
    have_fx = ferror(f) == 0;
    fclose(f);
    mbedtls_sha256_finish(&c, hash);
    mbedtls_sha256_free(&c);
  }
  const bool fwd = have_fx && fs_wq::boot_pair(side, sn, hash);
  const bool ok = fwd ? rename(kMeshLookSide, kMeshLookPath) == 0 : remove(kMeshLookSide) == 0;
  Log().printf("[fs] pair cut short: record %s%s\n", fwd ? "finished (renamed in)" : "undone (old pair kept)",
               ok ? "" : ", FAILED");
}

static void stored_files_close();
static void fs_begin_and_restore() {
  // Retried, and formatted only when the area is blank (fs_mount.h, #2041).
  lm_fs::IdfOps ops = {kFsBase, kFsPartition};
  const lm_fs::State st = lm_fs::mount_keep_data(ops);
  if (st == lm_fs::State::kFailed) {
    Log().printf("[fs] storage does not mount and is not blank: left untouched, nothing can be saved\n");
    lm_set_storage_lost(true);
    if (lm_incident_storage_lost) lm_incident_storage_lost("storage", lm_incident::kNotLoaded, 0);
    return;
  }
  if (st == lm_fs::State::kFormatted) Log().printf("[fs] blank storage: formatted\n");
  fs_ok = true;
  fs_pair_boot();  // a pair cut short (#1991): finished or undone before anything reads them
  lm_kp_set_store(kp_fs_read, kp_fs_write, kp_fs_remove);
  lm_fxs_set_store(kp_fs_read, fxs_fs_write, kp_fs_remove);  // same files, same base
  // The map / topology uploads' temp files exist from here on (kMapUpTmp): a first window
  // then truncates one instead of creating it (a metadata commit) on loopTask. Boot only.
  const char *const up_tmps[] = {kMapUpTmp, kTopoUpTmp};
  for (const char *tmp : up_tmps) {
    struct stat st;
    if (stat(tmp, &st) == 0) continue;
    FILE *e = fs_open(tmp, "wb");
    if (e != nullptr) fclose(e);
  }
  if (safe_start_active()) {
    // The map isn't loaded in a safe start, but it is still the lamp's: get_stored_map serves
    // the stored files (the app must not see "no map" and offer to map it over).
    lm_stored_files_only(true);  // (reads map.pb's id + LED count once)
    stored_files_close();
    kiosk_boot_attract();  // a locked kiosk stays locked
    fs_replay(kPosePath);
    safe_start_left_off("effect");
    return;
  }
  fs_replay(kMapPath);
  fs_replay(kTopoPath);
  fs_replay(kGroupsPath);  // LED groups: after the map they were checked against
  gm_seed();  // ...and the group modules built for them, before an effect links to one
  remove(kLegacyPlaybackPath);
  // Resume a user effect after the map/topology it shades over: the .fxb first
  // (submit_effect, activate flag replayed as-sent), then its last selection +
  // live uniforms (set_effect / set_uniforms). The render task picks it up via
  // lm_fx_active once these replay through the same decode path.
  // A kiosk boots into its attract snapshot (never a visitor's effect).
  g_load_ctx = lm_tm::kLoadBoot;  // the telemetry's load source (#1424)
  struct BootCtx {
    ~BootCtx() { g_load_ctx = lm_tm::kLoadApp; }
  } boot_ctx;
  if (kiosk_boot_attract()) {
    fs_replay(kKioskFxPath);
    fs_replay(kKioskUnPath);
    lm_kiosk_apply_runtime();
    poll_brightness();
    Log().printf("[kiosk] enabled: booted into the attract show\n");
  } else {
    fs_replay(kEffectPath, &g_fx_crc);
    fs_replay(kEffectSelPath, nullptr, true);
  }
  fs_replay(kPosePath);
}

// Derive a DNS-label-safe hostname from the display name: keep [A-Za-z0-9],
// collapse any run of other bytes (spaces, punctuation) into a single '-', and
// trim leading/trailing '-'. A name of only-invalid chars (or empty) falls back
// to "ledmapper". e.g. "Led Widget A1B2C3" -> "Led-Widget-A1B2C3",
// "TestWidget" -> "TestWidget". Caps at outsz-1 (device names are <=32 anyway).
static void sanitize_hostname(const char *name, char *out, size_t outsz) {
  size_t o = 0;
  bool prev_hyphen = false;
  for (const char *p = name; *p && o + 1 < outsz; ++p) {
    unsigned char c = (unsigned char)*p;
    bool alnum = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                 (c >= '0' && c <= '9');
    if (alnum) {
      out[o++] = (char)c;
      prev_hyphen = false;
    } else if (o > 0 && !prev_hyphen) {  // collapse runs; never a leading '-'
      out[o++] = '-';
      prev_hyphen = true;
    }
  }
  while (o > 0 && out[o - 1] == '-') o--;  // trim a trailing '-'
  out[o] = 0;
  if (o == 0) {
    strncpy(out, "ledmapper", outsz - 1);
    out[outsz - 1] = 0;
  }
}

// Recompute g_ap_ssid ("<name>-AP", capped to the 32-byte SSID limit — SSIDs
// allow spaces so the display name is used verbatim) and g_hostname (the
// sanitized slug) from the current g_device_name.
static void names_from_identity() {
  // Reserve room for the "-AP" suffix + NUL within the 32-byte SSID limit.
  snprintf(g_ap_ssid, sizeof g_ap_ssid, "%.*s-AP",
           (int)(sizeof g_ap_ssid - 4), g_device_name);
  sanitize_hostname(g_device_name, g_hostname, sizeof g_hostname);
}

// Bring up (or, once up, rename) the mDNS responder so <hostname>.local
// resolves to the device. First call inits the responder, sets the hostname +
// instance name (the friendly display name) and advertises a lightweight
// _http._tcp service (the :80 landing page) for discovery; later calls just
// re-point the hostname/instance at the renamed value.
#if !defined(LM_NETSTACK)
static bool g_mdns_up = false;
static void mdns_begin_or_update() {
  if (!g_mdns_up) {
    esp_err_t err = mdns_init();
    if (err != ESP_OK) {
      Log().printf("[mdns] init failed: %d\n", (int)err);
      return;
    }
    g_mdns_up = true;
    mdns_hostname_set(g_hostname);
    mdns_instance_name_set(g_device_name);
    mdns_service_add(nullptr, "_http", "_tcp", 80, nullptr, 0);
    Log().printf("[mdns] up: %s.local (\"%s\")\n", g_hostname, g_device_name);
  } else {
    mdns_hostname_set(g_hostname);
    mdns_instance_name_set(g_device_name);
    Log().printf("[mdns] renamed: %s.local (\"%s\")\n", g_hostname, g_device_name);
  }
}
#else
// The netstack's own responder (firmware/mdns) answers with the live name already; a
// rename still has to withdraw the old name and announce the new one.
static void mdns_begin_or_update() { netstack_mdns_renamed(); }
#endif

// After handling a message, pick up a set_device_name rename: read the player's
// current name (under the lock), and if it changed, persist it to NVS and rename
// the BLE advertisement (both outside the lock — they're heavy and rare).
static void poll_device_rename() {
  char buf[33];
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_device_name(reinterpret_cast<uint8_t *>(buf), sizeof buf - 1);
  xSemaphoreGive(player_mutex);
  if (n <= 0) return;
  buf[n] = 0;
  if (strncmp(buf, g_device_name, sizeof g_device_name) == 0) return;
  strncpy(g_device_name, buf, sizeof g_device_name - 1);
  g_device_name[sizeof g_device_name - 1] = 0;
  // The NVS write goes to the littlefs writer task (ctrldrop loopstall): an NVS write is a
  // flash program, and an erase and page copy when its page is full, which loopTask (the
  // netstack, wss, the mesh) would wait out. Measured under 50 ms on hitl-rig-5, but the
  // erase case is not bounded by that. A reboot drains the queue first (fs_wq_on_restart),
  // so the new name survives one.
  if (!fs_wq_put(kNvsNameOp, reinterpret_cast<const uint8_t *>(g_device_name), strlen(g_device_name),
                 nullptr, 0, false)) {
    fs_wq_supersede(kNvsNameOp);  // (an older name still queued must not land after)
    LOOP_TIMED("rename_nvs", prefs.putString("name", g_device_name));
  }
  LOOP_TIMED("rename_ble", improv_ble_set_name(g_device_name));
  Log().printf("[player] renamed to \"%s\"\n", g_device_name);
  // Track the new name across the AP SSID, the STA/AP + mDNS hostnames, and the
  // BLE advertisement. The soft-AP is reconfigured live only while it's still up
  // (it's torn down once a LAN is joined).
  LOOP_TIMED("rename_names", names_from_identity());
#if !defined(LM_NETSTACK)
  // Vendor-WiFi builds only. The netstack (and LM_LINK, which implies it) never inits
  // esp_netif and its own DHCP sends no hostname, so this call was a no-op there that
  // still linked Arduino WiFi + esp_netif + lwIP (~72 KB of flash, D-729).
  WiFi.setHostname(g_hostname);
  if (softap_up) {
    WiFi.softAPsetHostname(g_hostname);
    WiFi.softAP(g_ap_ssid, kApPassword);
  }
#endif
  mdns_begin_or_update();
  // Deliberately do NOT re-issue the wss cert here. The rename changes only the
  // hostname (cert CN + the <hostname>.local DNS SAN); the STA IP — the SAN the
  // app actually connects by — is unchanged, so the served cert stays valid.
  // Forcing a re-issue used to tear the TLS server down and restart it, and that
  // restart routinely failed (httpd_ssl_start -> ESP_ERR_HTTPD_TASK 0xb008: no
  // contiguous 28 KB for the server task's stack on a fragmented heap), leaving
  // :443 dead until reboot. It also rotated the cert bytes, forcing the browser
  // to re-accept the self-signed cert. Skipping it keeps wss up AND trusted
  // across a rename; the hostname lands in the SAN on the next genuine IP change
  // or reboot (reissue_cert_for_lan), which is all the DNS SAN is used for.
}

// Apply every device-side effect of the message just handled by lm_player_handle:
// a rename, the color-correction LUT, the output brightness, and the hardware
// (GPIO / wire color order). Each poller is an idempotent gen-check, so it's
// cheap when nothing changed. BOTH transports (plain ws:81 and wss:443) must call
// this after handling a frame — previously only the ws path ran the cc/brightness/
// hw pollers, so set_color_correction / set_brightness / set_hardware_config were
// silently dropped over wss (the app's normal transport): the core state + gen
// updated, but g_lut / g_brightness / the RMT color order never followed.
// Kiosk config (kiosk_ffi.rs): after a set_kiosk_config / console "kiosk off", write
// the attract snapshot (when one was captured) and THEN the record, each atomically,
// so a power cut never leaves a record pointing at a missing / torn snapshot.
static uint32_t g_kiosk_gen = 0;
static void poll_kiosk_config() {
  uint32_t gen = lm_kiosk_gen();
  if (gen == g_kiosk_gen) return;
  g_kiosk_gen = gen;
  if (!fs_ok) return;
  if (lm_kiosk_take_capture()) {
    // A submit_effect frame of up to the player's .fxb cap + its id; heap-staged (rare).
    const size_t cap = LM_FX_MAX_BYTES + 256;
    uint8_t *buf = static_cast<uint8_t *>(malloc(cap));
    if (buf == nullptr) {
      Log().printf("[kiosk] no heap to capture the attract snapshot\n");
    } else {
      for (uint32_t which = 0; which < 2; which++) {
        xSemaphoreTake(player_mutex, portMAX_DELAY);
        int32_t n = lm_kiosk_encode_attract(which, buf, cap);
        xSemaphoreGive(player_mutex);
        const char *path = which == 0 ? kKioskFxPath : kKioskUnPath;
        if (n > 0) {
          fs_write_file(path, buf, (size_t)n);
        } else {
          remove(path);
        }
        Log().printf("[kiosk] attract %s: %d B\n", which == 0 ? "effect" : "uniforms", (int)n);
      }
      free(buf);
    }
  }
  uint8_t rec[LM_KIOSK_RECORD_LEN];
  size_t n = lm_kiosk_record(rec);
  fs_write_file(kKioskCfgPath, rec, n);
  Log().printf("[kiosk] config saved (%s)\n", lm_kiosk_enabled() ? "enabled" : "disabled");
}

// An accepted reset_storage (the user's choice, only for a storage that didn't mount): clear it
// and restart once the reply is out. A restart, so every module starts on the new storage.
static void poll_storage_reset() {
  if (!lm_take_storage_reset()) return;
  const esp_err_t err = esp_littlefs_format(kFsPartition);
  Log().printf("[fs] storage reset by the user: format %s; restarting\n", err == ESP_OK ? "ok" : "FAILED");
  g_reboot_at_ms = millis() + kResizeRebootDelayMs;
  if (g_reboot_at_ms == 0) g_reboot_at_ms = 1;
}

static void poll_after_message() {
  poll_storage_reset();
  // The usage walk reads all of littlefs's metadata back (tens of ms): the writer task does it
  // after its writes (C13), so loopTask does it only for its own (synchronous) writes.
  if (!g_fs_writer_on) LOOP_TIMED("fs_usage", fs_usage_refresh());
  LOOP_TIMED("kiosk_config", poll_kiosk_config());
  LOOP_TIMED("device_rename", poll_device_rename());
  LOOP_TIMED("color_correction", poll_color_correction());
  LOOP_TIMED("brightness", poll_brightness());
  LOOP_TIMED("hardware_config", poll_hardware_config());
  LOOP_TIMED("topic_pub", poll_topic_pub());
#if defined(LM_SENSORS)
  LOOP_TIMED("capture_profile", poll_capture_profile());
#endif
}

// Dispatch the plain (non-upload) message msg[0..len) through the session core, in
// place in whatever buffer the transport received it into: compute the reply into tx,
// persist it if it's a state-changing upload (map/topology/effect/selection), and run the
// post-message hw pollers. Shared by ws_compute_reply and the EFFECT-upload final step (a
// reassembled submit_effect frame is a normal message). Returns the reply length, 0, or -1.
// Diagnostics for the status line: the longest wait for player_mutex (the render task
// holds it across update+shade) and the longest lm_player_handle call, in us, since the
// last status line.
static uint32_t g_mtx_wait_max_us = 0;
static uint32_t g_handle_max_us = 0;

#if defined(LM_NETSTACK)
// A direct upload held for its start (D-680, "fx_hold"; lm_fx_hold in ffi.rs): a copy of
// the submit_effect frame, with the stack the render task loads it on in front of it (a
// load is deeper than the render task's stack; a lamp outside a mesh has no tick stack).
// Heap only while one is held: freed once loopTask has taken the outcome (and persisted a
// deck-A load) or after kHeldMaxMs without its set_effect.
// Its size: //firmware/player_app:stack_bound_test (root "held_load").
static const uint32_t kHeldLoadStack = 7168;  // bound 5 280 B, x1.25 + 256 = 6 920
static const int64_t kHeldMaxMs = 30000;
static SemaphoreHandle_t g_held_lock = nullptr;
static uint32_t g_held_n = 0;  // copies out (held, loading or loaded, not yet freed)
static uint32_t g_held_ret = 0;

static void held_free(const uint8_t *frame) {
  heap_caps_free(const_cast<uint8_t *>(frame) - kHeldLoadStack);
  g_held_n--;
}

static void __attribute__((noinline)) held_load_on_stack() { g_held_ret = lm_fx_staged_apply(); }

// The render task: the staged load that is due, on the held copy's stack or the mesh's.
static uint32_t staged_load_now() {
  const uint8_t *f = lm_fx_direct_pending();
  if (f != nullptr) {
    esp_execute_shared_stack_function(g_held_lock, const_cast<uint8_t *>(f) - kHeldLoadStack, kHeldLoadStack,
                                      held_load_on_stack);
    return g_held_ret;
  }
  return lm_mesh_on_tick_stack ? lm_mesh_on_tick_stack(lm_fx_staged_apply) : 0;
}

// Out of line: its frame (and the module read-ahead's) stays off dispatch_plain's, which is on
// loopTask's stack bound.
__attribute__((noinline)) static int dispatch_hold(const uint8_t *msg, size_t len) {
  if (g_held_lock == nullptr) g_held_lock = xSemaphoreCreateMutex();
  bool room = true;
#if CONFIG_IDF_TARGET_ESP32P4
  // Leaves what a running lamp takes from the shared heap (net_arena.h kSharedHeapFloor).
  room = heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL) >= kHeldLoadStack + len + kSharedHeapFloor;
#endif
  uint8_t *blk = g_held_lock && room ? static_cast<uint8_t *>(heap_caps_aligned_alloc(
                                           16, kHeldLoadStack + len, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT))
                                     : nullptr;
  const uint8_t *copy = nullptr;
  if (blk != nullptr) {
    memcpy(blk + kHeldLoadStack, msg, len);
    copy = blk + kHeldLoadStack;
    g_held_n++;
  }
  uint32_t kept = 0;
  const uint8_t *replaced = nullptr;
  if (copy) gm_prefetch(copy, len);  // the render task loads it: no flash read there
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_fx_hold(copy, copy ? len : 0, (int64_t)millis(), tx, sizeof tx, &kept, &replaced);
  xSemaphoreGive(player_mutex);
  if (copy && !kept) held_free(copy);
  if (replaced) held_free(replaced);
  Log().printf("[fx] hold %s %u B%s (free %u)\n", kept ? "ok" : "refused", (unsigned)len,
               replaced ? ", replaced the held one" : "", (unsigned)esp_get_free_heap_size());
  g_reply_droppable = false;
  return (int)n;
}

// loopTask: a held load the render task did (persisted like a deck-A upload, then freed),
// or one nobody started. Try-lock: asked again next pass.
static void poll_held_load() {
  if (g_held_n == 0 || player_mutex == nullptr || xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  const uint8_t *f = nullptr;
  size_t len = 0;
  uint32_t persist = 0;
  const uint32_t r = lm_fx_direct_take(&f, &len, &persist);
  const uint8_t *gone = r ? nullptr : lm_fx_direct_expire((int64_t)millis(), kHeldMaxMs);
  xSemaphoreGive(player_mutex);
  if (r != 0) {
    if (persist && fs_ok) {
      const int64_t t0 = esp_timer_get_time();
      fs_persist_effect(f, len);
      Log().printf("[fx] held effect persisted ok %u B us=%lu\n", (unsigned)len,
                   (unsigned long)(esp_timer_get_time() - t0));
    }
    Log().printf("[fx] held load %s\n", r == 1 ? "loaded" : "refused");
    if (r == 1) g_tm.set_load(lm_tm::kLoadApp, lm_fx_render_gen(), esp_timer_get_time());
    held_free(f);
  }
  if (gone != nullptr) {
    Log().printf("[fx] held load dropped (no set_effect in %lld ms)\n", (long long)kHeldMaxMs);
    held_free(gone);
  }
}
#endif

static int dispatch_plain_(const uint8_t *msg, size_t len);
static void stored_files_close();
// Every message the player core handles goes through here: a change to what renders is
// noted for the telemetry with whoever dispatched it (g_load_ctx).
// A whole-frame map decode (lm_player_handle, submit_map) hands the player lock to a waiting
// render between blocks of LEDs (ffi.rs MAP_YIELD_LEDS, #2071), as the windowed decode does
// around its block reads (upload_refill_map; the same in-place contract). Only while
// dispatch_plain_ holds the lock for a map.
static bool g_map_yield_ok = false;
static volatile bool g_render_waiting = false;  // the render task is blocked on player_mutex
static uint32_t g_map_yields = 0;               // frames let through mid decode (the [net] line)
extern "C" void lm_map_decode_yield(void) {
  if (!g_map_yield_ok || !g_render_waiting) return;
  xSemaphoreGive(player_mutex);
  // The render runs above loopTask, or AT its priority during a session (#371): then it is
  // only ready, and the yield lets it take the lock before this task takes it back.
  taskYIELD();
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  g_map_yields++;
}

static int dispatch_plain(const uint8_t *msg, size_t len) {
  const uint32_t g0 = lm_fx_render_gen();
  const int n = dispatch_plain_(msg, len);
  g_tm.note_load(g_load_ctx, g0, lm_fx_render_gen(), esp_timer_get_time(), g_load_apply_at);
  return n;
}
static int dispatch_plain_(const uint8_t *msg, size_t len) {
  int64_t now = (int64_t)millis();
#if defined(LM_NETSTACK)
  if (lm_fx_is_hold(msg, len)) return dispatch_hold(msg, len);
#endif
  // Video frames (ClientMessage field 28 = set_texture: tag bytes E2 01) take the
  // lock-free ingest path: decoded + queued for the render task's next frame
  // boundary without waiting for player_mutex. -2/-3: not one / can't queue it ->
  // the normal locked dispatch below.
  if (tex_mutex != nullptr && len >= 2 && msg[0] == 0xE2 && msg[1] == 0x01) {
    xSemaphoreTake(tex_mutex, portMAX_DELAY);
    int32_t n = lm_tex_ingest(msg, len, now, tx, sizeof tx);
    xSemaphoreGive(tex_mutex);
    if (n >= 0) return (int)n;
  }
  const uint32_t tp = (uint32_t)micros();
  fs_prefetch(msg, len);  // keypoint / effect-store files, read before the lock
  if (lm_envelope_arm(msg, len) == kArmGetStoredMap) {
    // Out of the stored files, without the lock (their reads would hold the render): every
    // LED of the map whatever this start's capacity. LM_STORED_RESIDENT: the files aren't
    // the live map but RAM holds all of it, so the locked dump below answers.
    const int32_t n = lm_stored_map_file(msg, len, tx, sizeof tx);
    stored_files_close();
    if (n != LM_STORED_RESIDENT) {
      fs_prefetch_drop();
      const uint32_t t4 = (uint32_t)micros();
      if (t4 - tp >= (uint32_t)kLoopSlowUs)
        Log().printf("[loop] slow dispatch arm=%d %lu ms: stored map window from flash\n", (int)kArmGetStoredMap,
                     (unsigned long)((t4 - tp) / 1000));
      g_reply_droppable = false;
      return (int)n;
    }
  }
  uint32_t t0 = (uint32_t)micros();
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  uint32_t t1 = (uint32_t)micros();
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
  if (g_tr_cur) g_tr_cur->locked_us = tr_now();
#endif
  g_fs_defer = true;
  g_map_yield_ok = lm_envelope_arm(msg, len) == kArmSubmitMap;
  int32_t n = lm_player_handle(msg, len, now, now, tx, sizeof tx);
  g_map_yield_ok = false;
  g_fs_defer = false;
  uint32_t t2 = (uint32_t)micros();
  xSemaphoreGive(player_mutex);
  fs_prefetch_drop();
  if (t1 - t0 > g_mtx_wait_max_us) g_mtx_wait_max_us = t1 - t0;
  if (t2 - t1 > g_handle_max_us) g_handle_max_us = t2 - t1;
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
  if (g_tr_cur) {
    g_tr_cur->handled_us = tr_now();
    if (lm_last_was_live_control()) g_tr_cur->flags |= 1;
  }
#endif
  if (n > 0) {
    g_persist_answer = -1;
    g_can_hold_reply = g_kiosk_src == LM_KIOSK_SRC_WSS || g_kiosk_src == LM_KIOSK_SRC_BLE;
    persist_if_upload(msg, len, tx, (size_t)n);
    g_can_hold_reply = false;
    if (g_persist_answer >= 0) n = g_persist_answer;
  }
  const uint32_t t3 = (uint32_t)micros();
  poll_after_message();
  {
    // [loop] slow: which message held loopTask, and in which part (ctrldrop loopstall).
    const uint32_t t4 = (uint32_t)micros();
    if (t4 - tp >= (uint32_t)kLoopSlowUs)
      Log().printf("[loop] slow dispatch arm=%d %lu ms: prefetch %lu lock %lu handle %lu persist %lu poll %lu\n",
                   (int)lm_envelope_arm(msg, len), (unsigned long)((t4 - tp) / 1000), (unsigned long)((t0 - tp) / 1000),
                   (unsigned long)((t1 - t0) / 1000), (unsigned long)((t2 - t1) / 1000),
                   (unsigned long)((t3 - t2) / 1000), (unsigned long)((t4 - t3) / 1000));
  }
  g_reply_droppable = false;
  if (lm_last_was_live_control()) {
    fx_live_at = millis();
    // A seq'd live update (the live-control channel): answer with the tiny ControlAck
    // instead of the legacy playback_state / welcome (persistence above already keyed
    // on the legacy reply). The ack — and a legacy set_uniforms' playback_state, which
    // no client awaits — may be dropped by the transport when its send window is full
    // rather than stall the receive path behind a blocking write.
    const bool legacy_uniforms = lm_envelope_arm(msg, len) == kArmSetUniforms;
    if (n > 0) {
      int32_t a = lm_take_control_ack(tx, sizeof tx);
      if (a > 0) {
        n = a;
        g_reply_droppable = true;
      } else {
        g_reply_droppable = legacy_uniforms;
      }
    }
  }
  return (int)n;
}

// Handle one sharded-upload window (proto UploadChunk), shared by the wss and
// ws:81 paths. `payload` points at the window's bytes (inside the caller's rx).
// Each window is appended to the temp file; the last one is decoded straight
// off flash and, on success, renamed into place (persistence is free — the file
// IS the frame). Fills `tx` with the reply to send and returns its length, or
// -1 to drop the socket (fs error / out-of-order window / decode failure).
static int32_t dispatch_upload(uint8_t *buf, size_t n);
#if defined(LM_NETSTACK)

// An EFFECT / GROUPS / MODULE upload, reassembled in RAM (no flash write while it arrives),
// in a buffer grown to what has arrived (upload_ram.h): a refusal for want of heap is
// answered at once (error{upload_busy}) on every transport, never a dropped window.

static int32_t process_effect_chunk_ram(const LmUploadChunk *ch, const uint8_t *payload) {
  if (ch->seq == 0) {
    Log().printf("[upload] kind %d id %u: first window %u B%s (ram)\n", (int)ch->kind, (unsigned)ch->upload_id,
                 (unsigned)ch->payload_len, ch->last ? " (the only one)" : "");
    upload_active = false;
  }
  using lm_upload_ram::Out;
  if (ch->seq != 0 && g_up.staged && g_up.active && !lm_upload_touch((uint32_t)millis())) {
    // Stuck for 3 s, it lost the aux region to a deck-B load or a read-back (ffi.rs
    // aux_rule): refused now, as every later window of it.
    Log().printf("[upload] kind %d id %u: idle over 3 s, its stage was taken: refused (upload_busy)\n", (int)ch->kind,
                 (unsigned)ch->upload_id);
    g_up.buf = nullptr;  // not ours any more: nothing to give back
    g_up.staged = false;
    lm_upload_ram::refuse(g_up, kUpHooks, ch->upload_id, Out::kNoMemory);
    upload_active = false;
    return lm_encode_upload_busy(tx, sizeof tx);
  }
  const Out o = lm_upload_ram::window(g_up, kUpHooks, ch->upload_id, ch->seq, ch->last, (int)ch->kind, payload,
                                      ch->payload_len, kRxCap);
  upload_active = g_up.active;
  switch (o) {
    case Out::kRefused:  // a later window of a refused upload: the same answer again
      return g_up.refused == Out::kTooLarge ? lm_encode_effect_too_large(tx, sizeof tx)
                                            : lm_encode_upload_busy(tx, sizeof tx);
    case Out::kDrop:
      Log().printf("[upload] window %u out of order (expected %u): dropped\n", (unsigned)ch->seq,
                   (unsigned)g_up.next_seq);
      return -1;
    case Out::kTooLarge:
      // Bigger than this player holds: answer effect_too_large now (the client waits on
      // this window's ack, and a silent drop left the app at "Uploading..." for good).
      Log().printf("[upload] kind %d over %u B: refused (effect_too_large)\n", (int)ch->kind, (unsigned)kRxCap);
      return lm_encode_effect_too_large(tx, sizeof tx);
    case Out::kNoMemory:
      Log().printf("[upload] kind %d: no stage and no heap block for the frame at window %u (largest %u): refused (upload_busy)\n",
                   (int)ch->kind, (unsigned)ch->seq,
                   (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
      return lm_encode_upload_busy(tx, sizeof tx);
    case Out::kAck:
      if (ch->seq == 0)
        Log().printf("[upload] kind %d id %u: held %s\n", (int)ch->kind, (unsigned)ch->upload_id,
                     g_up.staged ? "in the fx aux region (no heap)" : "in one heap block");
      upload_ram_ms = (int64_t)millis();
      return lm_encode_chunk_ack(ch->upload_id, ch->seq, tx, sizeof tx);
    case Out::kDone:
      break;
  }
  const size_t total = g_up.total;
  uint8_t *buf = g_up.buf;
  if (g_up.staged && lm_fx_frame_deck_b(buf, total)) {
    // Deck B lives in the aux region: its load can't read the frame from there. One heap
    // block of the frame's size instead (refused if there is none, before anything changed).
    // With none it loads from the region without the fade (deck_or_cut: a cut, not a refusal).
    uint8_t *h = static_cast<uint8_t *>(malloc(total));
    if (h != nullptr) {
      memcpy(h, buf, total);
      lm_upload_ram::release(g_up, kUpHooks);
      int32_t r = dispatch_upload(h, total);
      free(h);
      fx_cut_note_log();
      return r;
    }
  }
  if (ch->kind == 2 && ch->seq == 0)
    Log().printf("[upload] kind 2 id %u: one window, held %s\n", (unsigned)ch->upload_id,
                 g_up.staged ? "in the fx aux region (no heap)" : "in one heap block");
  int32_t r = dispatch_upload(buf, total);
  lm_upload_ram::release(g_up, kUpHooks);
  fx_cut_note_log();
  return r;
}

// Each loop pass: an EFFECT upload abandoned mid-way (the client went away) gives its
// buffer back after 15 s.
static void upload_ram_gc() {
  if (g_up.buf && (int64_t)millis() - upload_ram_ms > 15000) {
    Log().printf("[upload] effect upload idle: buffer freed\n");
    upload_active = false;
    upload_ram_free();
  }
}
#endif

// The map/topology upload's temp file, open from its first window to its last.
static FILE *g_upload_f = nullptr;
static uint32_t g_upload_f_ms = 0;
static void upload_file_close() {
  if (g_upload_f != nullptr) {
    fclose(g_upload_f);
    g_upload_f = nullptr;
  }
}
// Each loop pass: an upload abandoned mid-way (the client went away) closes its file after
// 15 s, like an effect upload's RAM (upload_ram_gc).
static void upload_file_gc() {
  if (g_upload_f != nullptr && millis() - g_upload_f_ms > 15000) {
    Log().printf("[upload] upload idle: temp file closed\n");
    upload_active = false;
    upload_file_close();
    remove(kUploadTmp);
  }
}

static int32_t process_upload_chunk_(const LmUploadChunk *ch, const uint8_t *payload);

// A map / topology upload's last window is in its temp file (open w+b, `f`): decode it off
// flash, through the same handle, then hand the file to the writer task, which closes it and
// renames it over map.pb / topo.pb (fs_map_save). No littlefs metadata commit runs on loopTask
// (the create, close, remove and rename each could compact a block: 208 / 231 ms measured).
// The reply waits for the rename (fs_map_answer): "saved" only once the map is on the flash,
// an error if it never gets there. A reset before the rename leaves the old map whole (and the
// new one in the temp file, unused).
static int32_t upload_fixture_last(FILE *f) {
  if (f == nullptr) return -1;
  fseek(f, 0, SEEK_SET);
  const int32_t arm = (upload_kind == 1) ? kArmSubmitTopology : kArmSubmitMap;
  int64_t now = (int64_t)millis();
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_decode_upload_stream(arm, upload_kind == 1 ? upload_refill : upload_refill_map, upload_rewind, f,
                                      upload_total, tx, sizeof tx);
  xSemaphoreGive(player_mutex);
  poll_device_rename();

  const bool ok = n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmResultReady;
  Log().printf("[upload] %s: %u B in %u windows, decoded in %d ms: reply %d B (arm %d)%s\n",
               upload_kind == 1 ? "topology" : "map", (unsigned)upload_total, (unsigned)upload_next_seq,
               (int)((int64_t)millis() - now), (int)n, n > 0 ? (int)lm_envelope_arm(tx, (size_t)n) : -1,
               ok ? ": commit queued" : ": NOT stored");
  if (!ok) {
    fclose(f);  // not stored (refused: rare, and no rename follows)
    return n;
  }
  const bool can_hold = g_kiosk_src == LM_KIOSK_SRC_WSS || g_kiosk_src == LM_KIOSK_SRC_BLE;
  const bool queued = can_hold && fs_map_save(upload_kind, f, nullptr, 0);
  bool saved = queued;
  if (!queued) {
    // No heap / queue full (or a connection a later answer can't reach): commit here, as
    // before (close, then the atomic rename), and answer with its result.
    const char *dest = (upload_kind == 1) ? kTopoPath : kMapPath;
    const char *tmp = (upload_kind == 1) ? kTopoUpTmp : kMapUpTmp;
    fs_wq_supersede(dest);
    errno = 0;
    const bool closed = fclose(f) == 0;
    saved = closed && rename(tmp, dest) == 0;
    if (!saved) Log().printf("littlefs: commit %s -> %s failed\n", tmp, dest);
    g_commit_failed = !saved;
    g_commit_full = !saved && errno == ENOSPC;
    fs_changed(dest);
  }
  n = fs_map_answer(upload_kind, queued, saved, n);
  if (upload_kind == 0) map_replaced_files(queued, saved);
#if defined(LM_SENSORS)
  if (upload_kind == 0) lm_map_replaced();
#endif
  return n;
}
// Below the render task (PR-41, desk D-464): a map/topology window is a littlefs
// open/append/close (the last a decode off flash), and an effect's last window loads and
// persists it; at render's priority (loopTask's while a client is on a settled link, #371)
// that work took turns with frames (the mesh gateway lost 2-7 frames of up to 31 ms per
// 3-window upload before effect windows moved to RAM).
// Upload timing (telemetry, one line per upload): wall time from the first window to the
// last one's reply, and how much of it the device spent handling the windows (flash
// appends, the final decode / load) - the rest is the transport.
static uint32_t g_upl_t0_ms = 0, g_upl_busy_us = 0, g_upl_windows = 0, g_upl_bytes = 0;
static int32_t process_upload_chunk(const LmUploadChunk *ch, const uint8_t *payload) {
  const uint32_t prio = lm_prio_below_render();
  const uint32_t t0 = (uint32_t)micros();
  if (ch->seq == 0) {
    g_upl_t0_ms = millis();
    g_upl_busy_us = g_upl_windows = g_upl_bytes = 0;
  }
  const int32_t n = process_upload_chunk_(ch, payload);
  const uint32_t dt = (uint32_t)micros() - t0;
  g_upl_busy_us += dt;
  g_upl_windows++;
  g_upl_bytes += ch->payload_len;
  if (ch->last || n < 0) {
#if defined(LM_NETSTACK)
    const bool refused = g_up.refused_id1 == ch->upload_id + 1;
#else
    const bool refused = false;
#endif
    Log().printf("[t=%lu] [upload] kind %d id %u %s: %lu windows %lu B in %lu ms (device %lu ms, last window %lu ms)\n",
                 (unsigned long)millis(), (int)ch->kind, (unsigned)ch->upload_id,
                 n < 0 ? "FAILED" : refused ? "refused" : "done",
                 (unsigned long)g_upl_windows, (unsigned long)g_upl_bytes,
                 (unsigned long)(millis() - g_upl_t0_ms), (unsigned long)(g_upl_busy_us / 1000),
                 (unsigned long)(dt / 1000));
  }
  lm_prio_restore(prio);
  return n;
}
static __attribute__((noinline)) int32_t process_upload_chunk_(const LmUploadChunk *ch,
                                                               const uint8_t *payload) {
#if defined(LM_NETSTACK)
  // EFFECT, GROUPS and MODULE frames are dispatched whole (<= kRxCap): RAM.
  if (ch->kind == 2 || ch->kind == 3 || ch->kind == 4) return process_effect_chunk_ram(ch, payload);
#endif
  // Uploads need the storage (stream-decode + persistence): say so, don't drop the phone.
  if (!fs_ok) return lm_storage_unavailable_reply(tx, sizeof tx);

  if (ch->seq == 0) {
    Log().printf("[upload] kind %d id %u: first window %u B%s\n", (int)ch->kind, (unsigned)ch->upload_id,
                 (unsigned)ch->payload_len, ch->last ? " (the only one)" : "");
    upload_active = false;
    upload_file_close();
    const bool fixture = ch->kind == 0 || ch->kind == 1;
    if (fixture) {
      // Its temp file is the previous same-kind upload's until that commit is done (rare: a
      // map right after a map). Bounded; the writer has it in hand.
      const uint32_t w0 = millis();
      if (!fs_wq_wait_path(ch->kind == 1 ? kTopoPath : kMapPath, 3000))
        Log().printf("[upload] previous %s commit still pending\n", ch->kind == 1 ? "topology" : "map");
      if (millis() - w0 >= 5) Log().printf("[upload] waited %lu ms for the previous commit\n", (unsigned long)(millis() - w0));
    }
    // w+b: the last window's decode reads the frame back through this same handle, so the file
    // is never closed (a commit) on loopTask: the writer closes and renames it (fs_map_save).
    errno = 0;
    FILE *f = fixture ? fs_open(ch->kind == 1 ? kTopoUpTmp : kMapUpTmp, "w+b") : fs_open(kUploadTmp, "wb");
    if (f == nullptr) return errno == ENOSPC ? lm_encode_map_not_saved(true, false, tx, sizeof tx) : -1;
    errno = 0;
    size_t w = fwrite(payload, 1, ch->payload_len, f);
    if (w != ch->payload_len) {
      const bool full = errno == ENOSPC;
      fclose(f);
      return full ? lm_encode_map_not_saved(true, false, tx, sizeof tx) : -1;
    }
    // Held open across the windows: an open + append + close per window cost a metadata
    // commit each (most of a map upload's device time). The file is only renamed into
    // place after the last window decodes, so a reset mid-upload still leaves the stored
    // map whole (power-loss safety: the rename is the commit).
    g_upload_f = f;
    g_upload_f_ms = millis();
    upload_active = true;
    upload_kind = (int)ch->kind;
    upload_total = ch->payload_len;
    upload_next_seq = 1;
  } else {
    if (!upload_active || ch->seq != upload_next_seq) {
      Log().printf("[upload] window %u out of order (expected %u, active %d): dropped\n", (unsigned)ch->seq,
                   (unsigned)upload_next_seq, (int)upload_active);
      upload_active = false;
      upload_file_close();
      return -1;  // out-of-order / stale window → drop; the client retries
    }
    FILE *f = g_upload_f;
    if (f == nullptr) {
      upload_active = false;
      return -1;
    }
    errno = 0;
    size_t w = fwrite(payload, 1, ch->payload_len, f);
    g_upload_f_ms = millis();
    if (w != ch->payload_len) {
      // littlefs full: say so (the stored map is untouched: only the temp file was written).
      const bool full = errno == ENOSPC;
      Log().printf("[upload] window %u not written (%s)\n", (unsigned)ch->seq, full ? "storage full" : "write error");
      upload_active = false;
      upload_file_close();
      return full ? lm_encode_map_not_saved(true, false, tx, sizeof tx) : -1;
    }
    upload_total += ch->payload_len;
    upload_next_seq = ch->seq + 1;
  }

  if (!ch->last) {
    return lm_encode_chunk_ack(ch->upload_id, ch->seq, tx, sizeof tx);
  }

  upload_active = false;
  if (upload_kind == 0 || upload_kind == 1) {
    FILE *f = g_upload_f;  // (w+b: read back through the same handle, below)
    g_upload_f = nullptr;
    return upload_fixture_last(f);
  }
  // Final window: close (commits the temp file) before it is read back.
  upload_file_close();

  // EFFECT (kind 2): the reassembled frame is an ordinary submit_effect message,
  // not a stream-decode-to-file target like map/topology. Load it back into one buffer
  // and dispatch it in-memory through the shared handler, which validates it and
  // (via persist_if_upload) writes the raw .fxb to kEffectPath. Sharding it this
  // way is purely a TRANSPORT concern — it lets a large effect fit the BLE
  // frame cap; the handler still needs the whole frame (<= kRxCap) in one buffer.
  // GROUPS (3) and MODULE (4) frames go the same way (docs/design/led-groups.md).
  if (upload_kind == 2 || upload_kind == 3 || upload_kind == 4) {
    if (upload_total > kRxCap) {
      remove(kUploadTmp);
      return -1;  // too large to dispatch in-memory
    }
    FILE *ef = fs_open(kUploadTmp, "rb");
    if (ef == nullptr) return -1;
    bool staged = false;
    uint8_t *buf = aux_stage_get(upload_total, &staged);
    size_t rn = buf ? fread(buf, 1, upload_total, ef) : 0;
    fclose(ef);
    remove(kUploadTmp);
    if (rn == upload_total) aux_stage_off_for_deck_b(&buf, rn, &staged);
    // dispatch_plain persists the frame (persist_if_upload) before returning,
    // so the stage is free to go after it.
    int32_t r = rn == upload_total ? dispatch_upload(buf, rn) : -1;
    if (buf == nullptr) Log().printf("[upload] no heap to stage the %u B effect\n", (unsigned)upload_total);
    aux_stage_put(buf, staged);
    return r;
  }

  return -1;  // (map / topology: upload_fixture_last)
}

// load_stored_effect (effect_store.rs): the record is up to the 4 KiB .fxb plus its
// header, more than the player core has a buffer for, so it is staged here (like a
// sharded effect upload) and handed to lm_fxs_load. Landing on deck A, activated, its
// submit_effect frame becomes the boot effect, as a deck-A submit_effect does.
// kNotStaged: not in the store (or no fs) — the player core answers not_found.
static const int kNotStaged = -100;
static int load_stored_effect(const uint8_t *in, size_t len) {
  // The request is tiny (an effect id of <= 64 bytes, a deck, a flag); copy it out first,
  // since on the vendor build the stage is the rx buffer the request may be sitting in.
  // 128 B: this frame is on the relayed-upload path loopTask's stack bound sums (mesh M6).
  uint8_t msg[128];
  if (!fs_ok || len > sizeof msg) return kNotStaged;
  memcpy(msg, in, len);
  fs_prefetch(msg, len);  // the record headers lm_fxs_find / lm_fxs_load look through
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t slot = lm_fxs_find(msg, len);
  xSemaphoreGive(player_mutex);
  if (slot < 0) {
    fs_prefetch_drop();
    return kNotStaged;
  }
  char path[48];
  snprintf(path, sizeof path, "%s/fxs.%d", kFsBase, (int)slot);
  FILE *f = fs_open(path, "rb");
  if (f == nullptr) return kNotStaged;
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  // Onto deck B (the aux region itself): a heap block; else the aux region first.
  bool staged = false;
  const bool to_b = lm_fx_frame_deck_b(msg, len) != 0;
  uint8_t *rec = size > 0 && (size_t)size <= kRxCap
                     ? (to_b ? aux_stage_get_b((size_t)size, &staged) : aux_stage_get((size_t)size, &staged))
                     : nullptr;
  size_t rn = rec ? fread(rec, 1, (size_t)size, f) : 0;
  fclose(f);
  if (rec == nullptr || rn != (size_t)size) {
    aux_stage_put(rec, staged);
    fs_prefetch_drop();
    return kNotStaged;
  }
  size_t off = 0, plen = 0;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_fxs_load(msg, len, rec, rn, tx, sizeof tx, &off, &plen);
  xSemaphoreGive(player_mutex);
  fs_prefetch_drop();
  if (plen > 0 && !lm_kiosk_msg_locked()) {
    fs_persist_effect(rec + off, plen);
  }
  aux_stage_put(rec, staged);
  fx_cut_note_log();
  poll_after_message();
  return (int)n;
}

// set_schedule / delete_schedule / get_schedule (sched_ffi.rs): the rules file is read here,
// the change computed under the mutex, and a changed set written back (temp + fsync + rename)
// with the mutex released, below render's priority. kNotStaged without a filesystem.
static uint8_t *sched_read_file(size_t *len) {
  *len = 0;
  uint8_t *buf = static_cast<uint8_t *>(malloc(LM_SCHED_FILE_CAP));
  if (buf == nullptr) return nullptr;
  const uint32_t prio = lm_prio_below_render();  // a littlefs read: below render (PR-41)
  FILE *f = fs_open(kSchedPath, "rb");
  if (f != nullptr) {
    *len = fread(buf, 1, LM_SCHED_FILE_CAP, f);
    fclose(f);
  }
  lm_prio_restore(prio);
  return buf;
}

static int schedule_message(const uint8_t *in, size_t len) {
  if (!fs_ok) return kNotStaged;
  // The request is copied out (on the vendor build it may sit in the rx stage); rules are
  // <= 4 per frame, so 768 B is plenty.
  if (len > 768) return kNotStaged;
  uint8_t *msg = static_cast<uint8_t *>(malloc(len ? len : 1));
  size_t flen = 0;
  uint8_t *file = sched_read_file(&flen);
  uint8_t *next = static_cast<uint8_t *>(malloc(LM_SCHED_FILE_CAP));
  if (msg == nullptr || file == nullptr || next == nullptr) {
    free(msg);
    free(file);
    free(next);
    return kNotStaged;
  }
  memcpy(msg, in, len);
  size_t nlen = SIZE_MAX;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_sched_handle(msg, len, file, flen, next, LM_SCHED_FILE_CAP, &nlen, tx, sizeof tx);
  xSemaphoreGive(player_mutex);
  if (nlen != SIZE_MAX) {
    const bool ok = nlen == 0 ? (remove(kSchedPath), true) : fs_write_file(kSchedPath, next, nlen);
    Log().printf("[sched] rules saved (%u bytes)%s\n", (unsigned)nlen, ok ? "" : ": WRITE FAILED");
  }
  free(msg);
  free(file);
  free(next);
  return (int)n;
}

// Scenes (scene_ffi.rs, docs/design/mesh-messaging.md §4): /lfs/scenes.pb, read here with
// the mutex released (below render), the change computed under it, a changed file written
// back (temp + fsync + rename). The effect store's headers are read ahead too: a cue looks
// its entry's effect up. kNotStaged without a filesystem.
static const char *kScenePath = "/lfs/scenes.pb";
static uint8_t *scene_read_file(size_t *len) {
  *len = 0;
  uint8_t *buf = static_cast<uint8_t *>(malloc(LM_SCENE_FILE_CAP));
  if (buf == nullptr) return nullptr;
  const uint32_t prio = lm_prio_below_render();
  FILE *f = fs_open(kScenePath, "rb");
  if (f != nullptr) {
    *len = fread(buf, 1, LM_SCENE_FILE_CAP, f);
    fclose(f);
  }
  lm_prio_restore(prio);
  return buf;
}

__attribute__((noinline)) static int scene_message(const uint8_t *in, size_t len) {
  if (!fs_ok || len > 512) return kNotStaged;
  // Copied out (on the vendor build the request may sit in the rx stage); on the heap: the
  // frames on this path count against loopTask's stack bound.
  uint8_t *msg = static_cast<uint8_t *>(malloc(len ? len : 1));
  size_t flen = 0;
  uint8_t *file = scene_read_file(&flen);
  uint8_t *next = static_cast<uint8_t *>(malloc(LM_SCENE_FILE_CAP));
  if (msg == nullptr || file == nullptr || next == nullptr) {
    free(msg);
    free(file);
    free(next);
    return kNotStaged;
  }
  memcpy(msg, in, len);
  fs_prefetch_fxs();
  size_t nlen = SIZE_MAX;
  char *line = static_cast<char *>(malloc(128));
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_scene_handle(msg, len, file, flen, next, LM_SCENE_FILE_CAP, &nlen, (int64_t)millis(), tx, sizeof tx);
  const bool cue = lm_envelope_arm(msg, len) == kArmCueScene;
  if (cue && line != nullptr) lm_scene_status_line(reinterpret_cast<uint8_t *>(line), 128);
  const uint32_t scene_no_room = lm_scene_take_no_room();
  xSemaphoreGive(player_mutex);
  fs_prefetch_drop();
  if (scene_no_room != 0) Log().printf("[scene] no room for the scene state (%u B): refused, busy\n", (unsigned)scene_no_room);
  if (cue && line != nullptr) Log().printf("%s\n", line);
  free(line);
  if (nlen != SIZE_MAX) {
    const bool ok = fs_write_file(kScenePath, next, nlen);
    if (!ok) Log().printf("[scene] scenes file WRITE FAILED (%u bytes)\n", (unsigned)nlen);
  }
  free(msg);
  free(file);
  free(next);
  return (int)n;
}

// Loop mode (loop_ffi.rs, docs/design/loop-mode.md): one file per loop, /lfs/loop.<slot>,
// set_loop pages assembled in /lfs/loop.tmp, the run record /lfs/loop_run.pb. Every read
// and write here runs with the mutex released, below render's priority.
static const char *kLoopRunPath = "/lfs/loop_run.pb";

static void loop_path(char *path, size_t cap, int slot) {
  if (slot == LM_LOOP_SLOT_TMP) snprintf(path, cap, "%s/loop.tmp", kFsBase);
  else snprintf(path, cap, "%s/loop.%d", kFsBase, slot);
}

// The loop file of slot (a heap buffer of its size, *len 0 when absent); null = no heap.
static uint8_t *loop_read_file(int slot, size_t *len) {
  *len = 0;
  if (slot < 0) return static_cast<uint8_t *>(malloc(1));
  char path[48];
  loop_path(path, sizeof path, slot);
  const uint32_t prio = lm_prio_below_render();
  FILE *f = fs_open(path, "rb");
  long size = f != nullptr && fseek(f, 0, SEEK_END) == 0 ? ftell(f) : 0;
  if (size < 0) size = 0;
  if (size > LM_LOOP_FILE_CAP) size = LM_LOOP_FILE_CAP;
  uint8_t *buf = static_cast<uint8_t *>(malloc(size > 0 ? size : 1));
  if (buf != nullptr && size > 0 && fseek(f, 0, SEEK_SET) == 0) *len = fread(buf, 1, size, f);
  if (f != nullptr) fclose(f);
  lm_prio_restore(prio);
  return buf;
}

// Said to the app as an error of its own: it has words for it, and nothing was changed.
static int loop_no_memory(size_t want) {
  Log().printf("[loop] no memory for a loop message (%u B, largest block %u B)\n", (unsigned)want,
               (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  const int32_t n = lm_loop_no_memory(tx, sizeof tx);
  xSemaphoreGive(player_mutex);
  return (int)n;
}

// set_loop / delete_loop / get_loops / loop_control: the loop's file read here, the change
// computed under the mutex, a changed loop written back (temp + fsync + rename).
__attribute__((noinline)) static int loop_message(const uint8_t *in, size_t len) {
  if (!fs_ok) return kNotStaged;
  if (len > 2048) return kNotStaged;
  uint8_t *msg = static_cast<uint8_t *>(malloc(len ? len : 1));
  if (msg == nullptr) return loop_no_memory(len);
  memcpy(msg, in, len);
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  const int32_t slot = lm_loop_file_for(msg, len);
  xSemaphoreGive(player_mutex);
  size_t flen = 0;
  uint8_t *file = loop_read_file(slot, &flen);
  // What the handler can write: the message's page after the file's earlier ones. Two 4 KB
  // buffers whatever the loop's size were more than a lamp near its LED limit, in a mesh and
  // with the app connected, has left: it answered "unsupported" to every loop.
  size_t ncap = flen + len;
  if (ncap > LM_LOOP_FILE_CAP) ncap = LM_LOOP_FILE_CAP;
  uint8_t *next = static_cast<uint8_t *>(malloc(ncap ? ncap : 1));
  if (file == nullptr || next == nullptr) {
    free(msg);
    free(file);
    free(next);
    return loop_no_memory(ncap);
  }
  fs_prefetch_fxs();  // the store's record headers (which entries are missing)
  size_t nlen = SIZE_MAX;
  int32_t wslot = -1;
  uint32_t rm = 0;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_loop_handle(msg, len, file, flen, next, ncap, &nlen, &wslot, &rm,
                             (int64_t)millis(), tx, sizeof tx);
  xSemaphoreGive(player_mutex);
  fs_prefetch_drop();
  char path[48];
  const uint32_t prio = lm_prio_below_render();
  if (nlen != SIZE_MAX && wslot >= 0) {
    loop_path(path, sizeof path, wslot);
    const bool ok = fs_write_file(path, next, nlen);
    Log().printf("[loop] saved %s (%u bytes)%s\n", path, (unsigned)nlen, ok ? "" : ": WRITE FAILED");
  }
  for (int i = 0; i <= LM_LOOP_SLOT_TMP; i++) {
    if (rm & (1u << i)) {
      loop_path(path, sizeof path, i);
      remove(path);
    }
  }
  lm_prio_restore(prio);
  free(msg);
  free(file);
  free(next);
  return (int)n;
}

// Compute the reply for the message msg[0..len), read in place. Returns the reply length
// (bytes written to the global tx, >0), 0 (no reply / fire-and-forget), or -1 (fs error /
// out-of-order upload window → the transport should drop the connection). Shared verbatim by
// the ws:81, wss:443 and netstack transports — upload-chunk streaming + lm_player_handle +
// persistence + device-side polling all live here, so a message behaves identically on each.
// The arms answered ahead of the player core (OTA, network outputs): true with the reply
// length in *out when handled.
// get_device_log (devlog.h, docs/design/device-log.md): this chip's retained log and session
// closes, answered ahead of the player core (which has no arm for it). The P4 answers what
// its front end forwards (source 1) from its own stores. noinline: its buffers stay off the
// loop task's deeper dispatch paths (stack_bound).
__attribute__((noinline)) static bool devlog_reply(const uint8_t *msg, size_t len, int *out) {
  lm_devlog::Request q;
  if (!lm_devlog::parse_request(msg, len, &q)) return false;
#if defined(LM_LINK)
  constexpr lm_devlog::Chip kChip = lm_devlog::Chip::kP4;
#else
  constexpr lm_devlog::Chip kChip = lm_devlog::Chip::kPlayer;
#endif
  const int n = lm_devlog::route(q, kChip) == lm_devlog::Route::kLocal
                    ? lm_devlog::serve_local(q, tx, sizeof tx)
                    : lm_devlog::encode_error(q, "unsupported_source", tx, sizeof tx);
  *out = n > 0 ? n : -1;
  return true;
}

// get_saved_looks / remove_saved_looks (look_cleanup.h): over the files, without the player
// mutex (it is only taken to ask which effects the lamp holds) and below render's priority.
// A removal stops after kLooksRemoveMs and says how many are left. noinline, its state on the
// heap: off the dispatch path loopTask's stack bound sums.
static constexpr uint32_t kLooksRemoveMs = 100;
struct LookFiles {
  template <typename F>
  bool list(F f) {
    DIR *d = opendir(kFsBase);
    if (d == nullptr) return false;
    while (dirent *e = readdir(d)) f(e->d_name);
    closedir(d);
    return true;
  }
  int read(const char *name, uint8_t *buf, size_t cap) {
    return kp_fs_read(reinterpret_cast<const uint8_t *>(name), strlen(name), buf, cap);
  }
  bool remove(const char *name) {
    char path[48];
    snprintf(path, sizeof path, "%s/%s", kFsBase, name);
    fs_wq_supersede(path);
    return ::remove(path) == 0;
  }
};
// The effect a stored submit_effect frame holds (the power transitions and any other the lamp keeps itself).
static uint32_t looks_frame_key(const char *path) {
  uint8_t b[80];
  FILE *f = fs_open(path, "rb");
  if (f == nullptr) return 0;
  const size_t n = fread(b, 1, sizeof b, f);
  fclose(f);
  return lm_looks::frame_key(b, n);
}
__attribute__((noinline)) static int looks_message(int arm, const uint8_t *in, size_t len) {
  const lm_looks::Request q = lm_looks::parse(arm, in, len);
  auto *f = static_cast<lm_looks::Found *>(calloc(1, sizeof(lm_looks::Found)));
  const char *err = q.bad ? "bad_keypoint" : !fs_ok || f == nullptr ? "no_store" : nullptr;
  if (err == nullptr) {
    const uint32_t t0 = millis(), prio = lm_prio_below_render();
    LookFiles files;
    bool ok = q.remove || lm_looks::scan(files, q.after, f);
    uint32_t keys[lm_looks::kKeysMax], used = 0;
    const int n = q.remove ? q.n : f->n;
    for (int i = 0; i < n; i++) keys[i] = q.remove ? q.keys[i] : f->set[i].key;
    const uint32_t own[] = {looks_frame_key(kPowerOnFxPath), looks_frame_key(kPowerOffFxPath), looks_frame_key(kKioskFxPath)};
    for (int i = 0; i < n; i++)
      for (uint32_t k : own) used |= (uint32_t)(k != 0 && k == keys[i]) << i;
    fs_prefetch_fxs();  // the stored effects' headers, before the lock
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    used |= lm_looks_in_use(keys, (size_t)n);
    xSemaphoreGive(player_mutex);
    fs_prefetch_drop();
    if (q.remove) {
      ok = lm_looks::remove_looks(files, keys, n, used, [&] { return millis() - t0 < kLooksRemoveMs; }, f);
      if (f->removed != 0) {
        g_fs_usage_stale = true;
#if defined(LM_NETSTACK)
        // Room again: a counter write that had failed is tried once, when the last look is gone (a try blocks the loop).
        if (f->remaining == 0 && lm_mesh_counter_retry) lm_mesh_counter_retry();
#endif
      }
    } else {
      for (int i = 0; i < n; i++) f->set[i].in_use = used >> i & 1;
      lm_looks::read_names(files, f);
    }
    lm_prio_restore(prio);
    if (!ok) err = "no_store";
    Log().printf("[fs] looks: %lu of %lu effects, removed %lu, %lu left, %lu ms\n", (unsigned long)f->total_looks,
                 (unsigned long)f->total_sets, (unsigned long)f->removed, (unsigned long)f->remaining,
                 (unsigned long)(millis() - t0));
  }
  const int n = err != nullptr ? lm_looks_error(err, tx, sizeof tx) : (int)lm_looks::encode(*f, tx, sizeof tx);
  free(f);
  return n;
}

static bool ws_reply_pre(const uint8_t *msg, size_t len, int *out) {
  if (devlog_reply(msg, len, out)) return true;
  // Firmware update arms (ota_app.cpp): answered here, never by the player core.
  int ota = ota_app_dispatch(msg, len, tx, sizeof tx);
  if (ota != 0) return *out = ota, true;
#if defined(LM_NETOUT)
  // Ethernet + network outputs (arms 95-98): answered here, never by the core.
  {
    const int n = netout_app_dispatch(msg, len, tx, sizeof tx, g_hw_gpio0, g_hw_gpio1);
    if (n > 0) return *out = n, true;
  }
#endif
  return false;
}

static int ws_reply_tail(const uint8_t *msg, size_t len) {
  const int32_t arm = lm_envelope_arm(msg, len);
  if (arm == kArmLoadStoredEffect) {
    int n = load_stored_effect(msg, len);
    if (n != kNotStaged) return n;
  }
  if (arm >= kArmSetSchedule && arm <= kArmGetSchedule) {
    int n = schedule_message(msg, len);
    if (n != kNotStaged) return n;
  }
  if (arm >= kArmSetLoop && arm <= kArmLoopControl) {
    int n = loop_message(msg, len);
    if (n != kNotStaged) return n;
  }
  if (arm >= kArmCueScene && arm <= kArmGetScenes) {
    int n = scene_message(msg, len);
    if (n != kNotStaged) return n;
  }
  if (arm == lm_looks::kArmGet || arm == lm_looks::kArmRemove) return looks_message(arm, msg, len);
  return dispatch_plain(msg, len);
}

// ... or kReplyTooLarge: the reply doesn't fit tx. That fails the request, never the
// connection (big_reply, lm_encode_reply_too_large).
static const int kReplyTooLarge = -2;

static int ws_compute_reply_body(const uint8_t *msg, size_t len) {
  int n = 0;
  if (ws_reply_pre(msg, len, &n)) return n;
  // Sharded upload window? Stream it to flash (process_upload_chunk writes the ack into tx
  // and handles the final-decode + persist).
  LmUploadChunk ch;
  if (lm_parse_upload_chunk(msg, len, &ch) == 1) {
    return (int)process_upload_chunk(&ch, msg + ch.payload_off);
  }
  return ws_reply_tail(msg, len);
}

#if defined(LM_NETSTACK)
// A frame relayed over the mesh (mesh M5/M6): as ws_compute_reply_body but never a sharded
// upload (members dispatch allow-listed arms only), so the member path stays off the
// upload/gateway frames (the stack bound) and cannot recurse into dispatch_mesh_upload.
static int ws_reply_relayed(const uint8_t *msg, size_t len) {
  int n = 0;
  if (ws_reply_pre(msg, len, &n)) return n;
  return ws_reply_tail(msg, len);
}
#endif

#if defined(LM_NETSTACK)
// A reassembled EFFECT upload: a submit_effect (dispatch_plain persists it), or a mesh_send
// (mesh M6: an effect shared with the whole mesh) for the mesh gateway.
static int dispatch_effect_frame(uint8_t *buf, size_t n) {
  if (lm_envelope_arm(buf, n) == kArmMeshSend) return dispatch_mesh_upload(buf, n);
  return dispatch_plain(buf, n);
}
#endif

static lm_kiosk::Gate kiosk_gate(const uint8_t *msg, size_t len);
// Handles a message that came in windows.
// (one_arm.rs)
static int32_t dispatch_upload(uint8_t *buf, size_t n) {
  if (const lm_kiosk::Gate g = kiosk_gate(buf, n); !g.handle) return g.reply;
#if defined(LM_NETSTACK)
  return dispatch_effect_frame(buf, n);
#else
  return dispatch_plain(buf, n);
#endif
}

// The kiosk lock gate (kiosk_ffi.rs), ahead of EVERY handler (OTA and sharded uploads
// included). Not `handle`: the reply is in tx, or there was no room for one.
extern "C" bool lm_mesh_way_out_open() __attribute__((weak));
static lm_kiosk::Gate kiosk_gate(const uint8_t *msg, size_t len) {
  // The P4's bare start (#2435) answers status and an update only, whoever asks.
  const int32_t b = safe_start_bare() ? lm_bare_start_gate(msg, len, tx, sizeof tx) : 0;
  const int32_t g = b != 0 ? b : lm_kiosk_gate(g_kiosk_src, msg, len, (uint32_t)millis(), tx, sizeof tx);
  // The way out of an old mesh works on a locked kiosk too (the mesh then lets one connection
  // use it once); the lock stays.
  const bool way_out = b == 0 && g != 0 && lm_mesh_way_out_open && lm_mesh_way_out_open() && lm_way_out_ask(msg, len);
  const lm_kiosk::Gate r = lm_kiosk::decide(g, way_out);
  if (!r.handle && r.reply == 0) Log().printf("[kiosk] message refused, no reply (%d)\n", (int)g);
  return r;
}

// ota_app.cpp: the message being answered came over Bluetooth (a loader write starts over
// Wi-Fi only on 4 MB boards).
extern "C" bool lm_reply_over_ble(void) { return g_kiosk_src == LM_KIOSK_SRC_BLE; }

extern "C" bool lm_mesh_on();
// ota_app.cpp: what the lamp is doing, for the timing of a proving visit to a written loader:
// dark (power target off); in use (an app connected over wss or Bluetooth, something timed due
// within two minutes, or a mesh member with its power on, i.e. playing the group's look);
// a mesh member (never two lamps of a mesh on a visit together).
extern "C" void lm_lamp_situation(bool *dark, bool *in_use, bool *mesh_member) {
  bool settled = false;
  const bool on = lm_power_target(&settled);
  *dark = !on && settled;
  *mesh_member = lm_mesh_on();
  bool used = improv_ble_central_connected();
#if defined(LM_NETSTACK)
  used = used || netstack_sessions_open() > 0;
#endif
  constexpr uint32_t kQuietMs = 120000;
  used = used || lm_sched_wake_ms((int64_t)millis(), kQuietMs) < kQuietMs;
  used = used || (*mesh_member && on);
  *in_use = used;
}

#if !defined(LM_NETSTACK)
static int ws_compute_reply(const uint8_t *msg, size_t len) {
  if (const lm_kiosk::Gate k = kiosk_gate(msg, len); !k.handle) return k.reply;
  const int g = ws_compute_reply_body(msg, len);
  return g == kReplyTooLarge ? lm_encode_reply_too_large(tx, sizeof tx) : g;
}

static void ws_dispatch_message() {
  int n = ws_compute_reply(rx, rx_len);
  if (n > 0) {
    ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
  } else if (n < 0) {
    ws_drop(1011);  // fs error / out-of-order window → drop; the client retries
  }
  rx_len = 0;
}

// Player-protocol BLE transport bridge (improv_ble.cpp's player_ble_poll calls this):
// treat `in` as one received frame, compute the reply via the shared handler (reading the
// frame in place — no copy into rx), and point `reply` at the shared tx. Mirrors
// lm_ws_dispatch for the vendor build's BLE path so a message behaves identically over
// BLE, ws:81, and wss:443.
int lm_player_ble_reply(const uint8_t *in, size_t len, const uint8_t **reply) {
  g_kiosk_src = LM_KIOSK_SRC_BLE;
  int n = ws_compute_reply(in, len);
  g_kiosk_src = LM_KIOSK_SRC_WSS;
  *reply = tx;
  return n;
}
#else
// The netstack transport's WS pump calls this: dispatch the received message IN PLACE in
// the transport's reassembly buffer (g_ws_rx / the BLE frame — never copied into rx),
// compute the reply into the shared tx, and hand back a pointer to it.
static bool live_post(const uint8_t *in, size_t len);  // the live-move mailbox (below)
static int dispatch_gated(const uint8_t *in, size_t len, const uint8_t **reply);
static int dispatch_relayed(const uint8_t *in, size_t len, const uint8_t **reply);
// The mesh gateway (netstack_transport.cpp, mesh M5).
extern "C" int32_t lm_mesh_app(uint32_t conn, const uint8_t *in, size_t len, uint8_t *out, size_t cap,
                               const uint8_t **inner, uint32_t *inner_len);
extern "C" void lm_mesh_app_done(uint32_t status);
extern "C" void lm_mesh_note_time_base(uint32_t conn);
extern "C" void lm_mesh_sessions(uint32_t ws, uint32_t ble);
// The kiosk's return to the show, relayed to the group a visitor played (D-720): the device ms
// it applies at here (netstack_transport.cpp; the P4's link_stubs.cpp: none).
extern "C" int64_t lm_mesh_visitor_return(uint32_t group, uint32_t lead_ms);
extern "C" bool lm_mesh_on();
// The group's return goes this far ahead on the show clock: every member fades on one frame.
static const uint32_t kKioskReturnLeadMs = 300;

// Whether `in` is a live move (live_move.rs): a seq'd uncommitted set_uniforms / seq'd
// set_crossfade, alone or as a fire-and-forget mesh_send's inner.
extern "C" bool lm_live_move(const uint8_t *data, size_t len);
static int ws_dispatch(const uint8_t *in, size_t len, const uint8_t **reply);

// The netstack wss pump and the BLE player transport ask first: true = keep the frame and
// offer it again next pass (#2142, fs_dispatch_later).
static bool fs_dispatch_later(const uint8_t *msg, size_t len);  // with the fs writer, below
extern "C" bool lm_ws_dispatch_later(const uint8_t *in, size_t len) { return fs_dispatch_later(in, len); }
// A reply in a buffer of its own, until the next message or loop pass (transports send a
// reply before either).
static uint8_t *g_big_reply = nullptr;
static void big_reply_free() {
  if (g_big_reply == nullptr) return;
  free(g_big_reply);
  g_big_reply = nullptr;
}

// The reply to `in` doesn't fit tx: an effect with many controls. Answered from a buffer of
// exactly its size over Wi-Fi; with no heap for it, or for anything else, error{too_large}.
// (So does a mesh_send whose own answer doesn't fit.) Not over BLE (the controller drops
// packets past its pool, so a long reply could arrive cut) nor on the P4 (its front end takes
// replies up to its own tx).
__attribute__((noinline, cold)) static int big_reply(const uint8_t *in, size_t len, const uint8_t **reply) {
#if !defined(LM_LINK)
  if (g_kiosk_src == LM_KIOSK_SRC_WSS && lm_envelope_arm(in, len) == kArmGetEffectUniforms) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    const size_t need = lm_effect_uniforms_need(in, len);
    uint8_t *b = need ? static_cast<uint8_t *>(malloc(kWsSendHeadroom + need)) : nullptr;
    int n = 0;
    if (b != nullptr) {
      const int64_t now = (int64_t)millis();
      n = lm_player_handle(in, len, now, now, b + kWsSendHeadroom, need);
    }
    xSemaphoreGive(player_mutex);
    if (n > 0) {
      g_big_reply = b;
      *reply = b + kWsSendHeadroom;
      return n;
    }
    free(b);
  }
#endif
  Log().printf("[reply] arm=%d: the answer doesn't fit (too_large)\n", (int)lm_envelope_arm(in, len));
  *reply = tx;
  return lm_encode_reply_too_large(tx, sizeof tx);
}

int lm_ws_dispatch(const uint8_t *in, size_t len, const uint8_t **reply) {
  big_reply_free();
  int n = ws_dispatch(in, len, reply);
  // Here, not where the reply is made: that is loopTask's deepest path (stack_bound).
  if (n == kReplyTooLarge) return big_reply(in, len, reply);
  // Every reply to a live move is best-effort (C8, ctrldrop): its ControlAck, an error, and
  // as a gateway its mesh_send result, including the MESH_SEND_BUSY refusal of a slider
  // batch. Nobody waits on one (the app frees its in-flight slot after 100 ms), and a
  // must-deliver reply on a send window a drag keeps full blocks loopTask in tls_write_all:
  // the mesh RX ring and outbox overflow (more BUSY), and after 3 s with no ACK the phone's
  // control socket closes. Replies to anything awaited (a commit, an effect load, a
  // mesh_send that wants its result) stay must-deliver.
  if (n > 0 && !g_reply_droppable && lm_live_move(in, len)) g_reply_droppable = true;
  return n;
}

// The transport's greeting hook (netstack_transport.h): a hello that came in over Wi-Fi.
int lm_ws_greeting(const uint8_t *in, size_t len, const uint8_t *reply, int n, const uint8_t ip[4]) {
  return reply == tx && hello_wants_address(in, len) ? welcome_add_address(tx, n, sizeof tx, ip) : n;
}

static int ws_dispatch(const uint8_t *in, size_t len, const uint8_t **reply) {
  g_reply_droppable = false;
#if defined(LM_CTRL_TRACE)
  {
    int t = tr_command(in, len);
    if (t >= 0) {
      *reply = tx;
      return t;
    }
    g_tr_idx++;
    g_tr_cur = tr_rx_new(1);
    if (g_tr_cur) {
      g_tr_cur->idx = g_tr_idx;
      g_tr_cur->len = (uint16_t)(len > 0xffff ? 0xffff : len);
      g_tr_cur->empty_us = g_ns_rx_stamps.data_empty_us;
      g_tr_cur->reap_us = g_ns_rx_stamps.data_reap_us;
      g_tr_cur->decoded_us = g_ns_rx_stamps.decoded_us;
      g_tr_cur->enter_us = tr_now();
    }
  }
#endif
  // The kiosk lock gate first: a refused message never reaches a handler.
  {
    const lm_kiosk::Gate g = kiosk_gate(in, len);
    if (!g.handle) {
      *reply = tx;
      return g.reply;
    }
  }
  // The mesh gateway (docs/design/mesh.md §8, mesh M5): mesh_send / get_mesh are the mesh's
  // (netstack_transport.cpp lm_mesh_app); a mesh_send's inner is dispatched here too, exactly
  // as if the app had sent it alone, and that is the app's reply.
  {
    const uint8_t *inner = nullptr;
    uint32_t inner_len = 0;
    int32_t r = lm_mesh_app(g_kiosk_src, in, len, tx, sizeof tx, &inner, &inner_len);
    if (r >= 0) {
      *reply = tx;
      // A mesh member's device-log reply (a refusal: the answer itself is pushed later,
      // best-effort) never blocks this task on a full send window: during a drag that
      // stalled the mesh's service and its outbox overflowed (MESH_SEND_BUSY, L3 HITL).
      // Dropped, the app's request times out and backs off, as on "busy".
      g_reply_droppable = r > 0 && lm_envelope_arm(tx, (size_t)r) == kArmDeviceLogReply;
      return r;
    }
    if (r == -3) {
      int n = dispatch_gated(inner, inner_len, reply);
      lm_mesh_app_done(n < 0 || (n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmErrorReply) ? 1 : 0);
      return n;
    }
  }
  int n = dispatch_gated(in, len, reply);
  // desk #79: the app's set_time_base starts a show epoch only through the gateway's session.
  if (lm_envelope_arm(in, len) == kArmSetTimeBase) lm_mesh_note_time_base(g_kiosk_src);
  return n;
}

// A mesh_send reassembled from UploadChunk windows (mesh M6: an effect for the whole mesh,
// sharded like any big effect upload): the kiosk gate, then the gateway, as lm_ws_dispatch.
static int dispatch_mesh_upload(const uint8_t *msg, size_t len) {
  const uint8_t *inner = nullptr;
  uint32_t inner_len = 0;
  int32_t r = lm_mesh_app(g_kiosk_src, msg, len, tx, sizeof tx, &inner, &inner_len);
  if (r >= 0) return r;
  if (r == -3) {
    const uint8_t *reply = nullptr;
    int n = dispatch_relayed(inner, inner_len, &reply);
    lm_mesh_app_done(n < 0 || (n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmErrorReply) ? 1 : 0);
    return n;
  }
  return dispatch_plain(msg, len);
}

// Everything after the kiosk gate (and the mesh arms): the live mailbox, or the shared handler.
// A live move (seq'd, uncommitted set_uniforms): stash it for the next frame and ack now —
// never wait behind a render frame for the player mutex (lm_live_post). True if it was one.
static bool live_gated(const uint8_t *in, size_t len, const uint8_t **reply, int *out) {
  if (live_post(in, len)) {
    fx_live_at = millis();
    int a = lm_take_control_ack(tx, sizeof tx);
#if defined(LM_CTRL_TRACE)
    if (g_tr_cur) {
      g_tr_cur->handled_us = tr_now();
      g_tr_cur->flags |= 1;
    }
#endif
    *out = 0;
    if (a > 0) {
      g_reply_droppable = true;
      *reply = tx;
      *out = a;
    }
    return true;
  }
  return false;
}

static int dispatch_gated(const uint8_t *in, size_t len, const uint8_t **reply) {
  int n = 0;
  if (live_gated(in, len, reply, &n)) return n;
  n = ws_compute_reply_body(in, len);
  *reply = tx;
  return n;
}

// dispatch_gated for a frame relayed over the mesh (or a reassembled mesh_send's inner):
// never a sharded upload (ws_reply_relayed).
static int dispatch_relayed(const uint8_t *in, size_t len, const uint8_t **reply) {
  int n = 0;
  if (live_gated(in, len, reply, &n)) return n;
  n = ws_reply_relayed(in, len);
  *reply = tx;
  return n;
}

bool lm_ws_reply_droppable() { return g_reply_droppable; }

// A control relayed over the mesh (mesh_glue.h, after the mesh tick, loopTask): dispatched
// exactly as if the app had sent it here (the live mailbox or the shared handler), minus the
// kiosk gate (the gateway's admin session sent it) and the transport reply (the mesh answers
// the gateway). mesh_ffi already checked the relay allow-list. 0 = ok, else *code.
// What the mesh glue dispatches next (mesh_glue.h): a relayed control, a share or a
// catch-up (telemetry_record.h LoadSource), and its apply_at (mesh ms).
static uint8_t g_mesh_ctx = lm_tm::kLoadMeshControl;
static uint32_t g_mesh_apply_at = 0;
extern "C" void lm_tm_mesh_ctx(uint32_t source, uint32_t apply_at_ms) {
  g_mesh_ctx = (uint8_t)source;
  g_mesh_apply_at = apply_at_ms;
}
static int32_t lm_mesh_member_dispatch_(const uint8_t *in, uint32_t len, uint32_t *code);
extern "C" int32_t lm_mesh_member_dispatch(const uint8_t *in, uint32_t len, uint32_t *code) {
  g_load_ctx = g_mesh_ctx;
  g_load_apply_at = g_mesh_apply_at;
  // A share's or a catch-up's frames are the mesh's, not the user's choice (#1939); a relayed
  // control (the app's, through the gateway) is.
  lm_fx_loads_not_user(g_mesh_ctx != lm_tm::kLoadMeshControl);
  const int32_t r = lm_mesh_member_dispatch_(in, len, code);
  lm_fx_loads_not_user(false);
  g_load_ctx = lm_tm::kLoadApp;
  g_load_apply_at = 0;
  g_mesh_ctx = lm_tm::kLoadMeshControl;
  g_mesh_apply_at = 0;
  return r;
}
static int32_t lm_mesh_member_dispatch_(const uint8_t *in, uint32_t len, uint32_t *code) {
  *code = 0;
  if (safe_start_bare()) {  // nothing over the mesh in a bare start (#2435)
    *code = 0xfffd;
    return 1;
  }
  const uint8_t *reply = nullptr;
  int n;
  if (lm_kiosk_take_mesh_visitor()) {
    // A kiosk visitor's play relayed by the gateway lamp (D-720): gated as one (this lamp's
    // kiosk takes it, the visitor scope, never persisted), held for the gateway's return.
    const int32_t g = lm_kiosk_gate(LM_KIOSK_SRC_MESH_VISITOR, in, len, (uint32_t)millis(), tx, sizeof tx);
    if (g != 0) {
      *code = lm_fxs_mesh_code(tx, (uint32_t)(g > 0 ? g : 0));
      if (*code == 0) *code = 0xfffd;
      return 1;
    }
    g_kiosk_src = LM_KIOSK_SRC_INTERNAL;
    n = dispatch_relayed(in, len, &reply);
  } else {
    // The gateway's admin session: ungated, persisted as its sender asked.
    lm_kiosk_internal();
    g_kiosk_src = LM_KIOSK_SRC_INTERNAL;
    n = dispatch_relayed(in, len, &reply);
  }
  g_kiosk_src = LM_KIOSK_SRC_WSS;
  g_reply_droppable = false;
  uint32_t lag_ms = 0;
  if (uint32_t fs = lm_fx_state_restored(&lag_ms)) {
    Log().printf("[mesh] shared state %s lag_ms=%lu\n",
                 fs == 1 ? "restored" : "refused (not the same build of the effect)", (unsigned long)lag_ms);
  }
  if (n < 0) {
    *code = 0xfffe;
    return 1;
  }
  if (n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmErrorReply) {
    // A refused group module says why (0xb020 stale / 0xb021 bad / 0xb022 too large): the
    // host tells "reconnect to refresh its groups" from a broken module. A store share's
    // refusal ("mesh_store") gives its own code, for the app's per-member result.
    const uint32_t gm = lm_envelope_arm(in, len) == kArmSubmitModule ? lm_gm_last_code() : 0;
    *code = gm != 0 ? gm : lm_fxs_mesh_code(tx, (uint32_t)n);
    return 1;
  }
  return 0;
}

// A finished mesh_send result to the connection that sent it (mesh_glue.h).
extern "C" void lm_mesh_push(uint32_t conn, uint8_t *frame, uint32_t len) {
  if (conn == LM_KIOSK_SRC_BLE) {
    if (improv_ble_central_connected()) player_ble_push(frame, len);
  } else if (netstack_ws_open()) {
    netstack_ws_send(frame, len);
  }
}

// What a mesh member reports in its status broadcasts (mesh_glue.h, once a second).
extern "C" void lm_mesh_status_fill(uint32_t *fps, uint32_t *brightness, uint32_t *firmware) {
  *fps = lm_fps_current_fps();
  *brightness = g_brightness;
  // FNV-1a of the version string: enough for the gateway to tell versions apart.
  uint32_t h = 2166136261u;
  for (const char *c = LM_VERSION; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
  *firmware = h;
}

// The biggest effect this player loads, for the mesh's member list (mesh_glue.h): the app
// refuses a share bigger than the smallest member it goes to.
extern "C" uint32_t lm_fx_max_bytes(void) { return (uint32_t)LM_FX_MAX_BYTES; }

// The member telemetry record (#1424, telemetry_record.h): this chip's render health, what
// loaded its effect, its lifecycle and (a member) its mesh time. Built on demand from counters
// the render task and loopTask already keep: no lock, nothing allocated, the render task
// never waits on it. On a P4 it rides the HEARTBEAT to the front end (lm_link_telemetry).
extern "C" uint32_t lm_mesh_telemetry(int64_t sample_local_us, void *out) __attribute__((weak));
static void tm_build(lm_tm::Record &r) {
  const int64_t now = esp_timer_get_time();
  uint32_t fps = 0, bright = 0;
  lm_mesh_status_fill(&fps, &bright, &r.firmware);
  r.uptime_s = (uint32_t)(now / 1000000);
  r.boot_count = lm_incident_boot_count ? lm_incident_boot_count() : 0;
  const esp_reset_reason_t rr = esp_reset_reason();
  r.reset_reason = (uint8_t)rr;
  if (rr == ESP_RST_POWERON) r.flags |= lm_tm::kFlagColdBoot;
  if (lm_incident_newest_life)
    lm_incident_newest_life(&r.incident_kind, &r.incident_boots_ago, &r.incident_code, &r.incident_pc);
  lm_tm::fill_render(r, g_tm.last(), g_tm.totals(), now);
  lm_tm::fill_load(r, g_tm.load(lm_fx_render_gen()), now);
  r.fx_gen = g_fx_gen;
  // The phase sample: one render start's local time and effect time (the render task writes
  // both each frame; re-read until they hold still).
  int64_t at = 0;
  uint32_t fx_ms = 0;
  for (int i = 0; i < 3; i++) {
    at = g_fx_sample_us;
    fx_ms = g_fx_sample_ms;
    if (at == g_fx_sample_us) break;
  }
  r.sample_fx_ms = at ? fx_ms : 0;
  lm_tm::TmMesh m{};
  if (lm_mesh_telemetry && lm_mesh_telemetry(at, &m)) {
    lm_tm::fill_mesh(r, m);
  } else {
    r.sample_mesh_ms = (uint32_t)(at / 1000);  // no mesh here: local ms (a P4: the front end maps it)
  }
}

int lm_devlog::telemetry_serve(const Request &q, uint8_t *out, size_t cap) {
#if !CONFIG_IDF_TARGET_ESP32P4
  if (q.source != 0) return encode_error(q, "unsupported_source", out, cap);  // a P4 is source 1
#endif
  lm_tm::Record r;
  tm_build(r);
  uint8_t b[lm_tm::kRecordSize];
  lm_tm::encode(r, b);
  return encode_telemetry(q, b, sizeof b, lm_tm::kRecordLayout, r.boot_count, out, cap);
}

// The member records (DEVICE_LOG_MEMBER, docs/design/mesh-messaging.md §5): the player's
// rows (ffi.rs lm_member_row: identity, version, programs, subscriptions), then the mesh's
// (mesh_topic.rs: publication settings, published and heard topics). Built per request from
// what the player and the mesh already hold; the page is copied out of a small stack buffer.
extern "C" uint32_t lm_member_row(uint32_t k, const uint8_t *name, uint32_t name_len, const uint8_t *version,
                                  uint32_t version_len, uint32_t leds, uint32_t firmware, uint32_t caps,
                                  uint8_t *out);
extern "C" uint32_t lm_mesh_member_row(uint32_t k, uint8_t *out) __attribute__((weak));
int lm_devlog::member_serve(const Request &q, uint32_t max, uint8_t *out, size_t cap) {
  constexpr uint32_t kRec = 40;      // member_record.rs SIZE
  constexpr uint32_t kLayout = 1;    // member_record.rs LAYOUT
  constexpr uint32_t kPageRows = 6;  // a wss page (a mesh page holds 3: devlog.rs DATA_MAX)
  constexpr uint32_t kMaxRows = 64;
  if (q.source != 0) return encode_error(q, "unsupported_source", out, cap);
  uint32_t fps = 0, bright = 0, fw = 0;
  lm_mesh_status_fill(&fps, &bright, &fw);
  const int32_t n0 = lm_led_count(0), n1 = lm_led_count(1);
  const uint32_t leds = (uint32_t)(n0 > 0 ? n0 : 0) + (uint32_t)(n1 > 0 ? n1 : 0);
  uint32_t caps = 0;
#if CONFIG_IDF_TARGET_ESP32P4
  caps |= 32;  // CAP_P4
#endif
  if (lm_mesh_member_row) {
    uint8_t probe[kRec];
    if (lm_mesh_member_row(0, probe)) caps |= 16;  // CAP_MESH: the mesh is on
  }
  const uint8_t *nm = reinterpret_cast<const uint8_t *>(g_device_name);
  const uint8_t *ver = reinterpret_cast<const uint8_t *>(LM_VERSION);
  auto row = [&](uint32_t i, uint32_t n_local, uint8_t *o) -> bool {
    if (i < n_local) return lm_member_row(i, nm, strlen(g_device_name), ver, strlen(LM_VERSION), leds, fw, caps, o) != 0;
    return lm_mesh_member_row && lm_mesh_member_row(i - n_local, o) != 0;
  };
  uint8_t page[kPageRows * kRec];
  uint32_t n_local = 0;
  while (n_local < kMaxRows && row(n_local, kMaxRows, page)) n_local++;
  uint32_t total = n_local;
  while (total < kMaxRows && row(total, n_local, page)) total++;
  uint32_t want = max / kRec;
  if (want > kPageRows) want = kPageRows;
  if (want == 0) want = 1;
  const uint32_t first = q.offset < total ? (uint32_t)q.offset : total;
  uint32_t n = 0;
  while (n < want && first + n < total && row(first + n, n_local, page + n * kRec)) n++;
  Reply r;
  r.part = kPartMember;
  r.source = q.source;
  r.node = q.node;
  r.end = total;
  r.offset = first;
  r.next = first + n;
  r.seg[0] = page;
  r.seg_len[0] = n * kRec;
  r.layout = kLayout;
  r.record_size = kRec;
  r.boot_count = lm_incident_boot_count ? lm_incident_boot_count() : 0;
  return encode_reply(r, out, cap);
}

#if CONFIG_IDF_TARGET_ESP32P4
// link_transport.cpp: the P4's record for the HEARTBEAT (once a second): its length.
extern "C" uint32_t lm_link_telemetry(uint8_t *out, uint32_t cap) {
  if (cap < lm_tm::kRecordSize) return 0;
  lm_tm::Record r;
  tm_build(r);
  lm_tm::encode(r, out);
  return lm_tm::kRecordSize;
}
#endif

// The room pose for the mesh topology (mesh_glue.h, once a second, loopTask). Copied out of
// the player core only when its pose generation moved (set_fixture_pose, the boot replay of
// /lfs/pose.pb), on this task, which is the one that handles messages: no player_mutex, so
// nothing new waits on the render lock.
extern "C" int32_t lm_mesh_pose_fill(float *t, float *q, uint8_t *room, uint32_t room_cap, uint32_t *room_len) {
  static uint32_t gen = 0;
  static bool have = false;
  static int32_t posed = 0;
  static float ct[3], cq[4];
  static uint8_t croom[17];
  static uint32_t clen = 0;
  const uint32_t g = lm_fixture_pose_gen();
  if (!have || g != gen) {
    posed = lm_fixture_pose_get(ct, cq, croom, sizeof croom, &clen);
    gen = g;
    have = true;
  }
  memcpy(t, ct, sizeof ct);
  memcpy(q, cq, sizeof cq);
  const uint32_t n = clen < room_cap ? clen : room_cap;
  memcpy(room, croom, n);
  *room_len = n;
  return posed;
}

// The mesh gateway's sessions belong to a connection (mesh M5): when the wss session or the
// BLE central goes away (or a new one replaces it), whatever session it held ends. The
// edge state lives in the mesh's block (no statics while the mesh is off).
static void poll_mesh_sessions() { lm_mesh_sessions(netstack_ws_open(), improv_ble_central_connected()); }

lm_takeover::Busy lm_ws_session_busy() {
  using lm_takeover::Busy;
  if (upload_active) return Busy::kHold;  // an abandoned one ends by itself after 15 s
  // Bounded: render holds the mutex for a frame; a takeover can wait for the next ask.
  if (xSemaphoreTake(player_mutex, pdMS_TO_TICKS(50)) != pdTRUE) return Busy::kHold;
  bool busy = lm_session_busy((int64_t)millis());
  xSemaphoreGive(player_mutex);
  return busy ? Busy::kBusy : Busy::kIdle;
}

void lm_ws_session_handover() {
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  const bool ended = lm_session_handover();
  xSemaphoreGive(player_mutex);
  if (ended) Log().printf("[mode] handed over: the old client's pattern or pause ended\n");
}

// Player-protocol BLE transport bridge (improv_ble_netstack.cpp's player_ble_poll
// calls this): identical contract to lm_ws_dispatch — one received frame in, the
// shared handler's reply out — so a message behaves the same over BLE and the
// heapless WS on the netstack build.
int lm_player_ble_reply(const uint8_t *in, size_t len, const uint8_t **reply) {
  g_kiosk_src = LM_KIOSK_SRC_BLE;
  int n = lm_ws_dispatch(in, len, reply);
  g_kiosk_src = LM_KIOSK_SRC_WSS;
  return n;
}

// GET /.well-known/splanc.json (netstack_transport.cpp serves it): the agent discovery
// manifest, rendered by the player (fixed-buffer, no heap) into the shared tx — the
// same buffer and context as lm_ws_dispatch, under the player mutex.
int lm_agent_manifest_body(const char *cert_sha256, const uint8_t **body) {
  static const char kUrl[] = LM_AGENT_BUNDLE_URL;
  static const char kSha[] = LM_AGENT_BUNDLE_SHA256;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_agent_manifest(tx, sizeof tx, reinterpret_cast<const uint8_t *>(cert_sha256),
                                strlen(cert_sha256), reinterpret_cast<const uint8_t *>(kUrl),
                                sizeof kUrl - 1, reinterpret_cast<const uint8_t *>(kSha),
                                sizeof kSha - 1);
  xSemaphoreGive(player_mutex);
  *body = tx;
  return (int)n;
}

// WiFi credentials for netstack_transport.cpp, persisted once a provisioned network has
// leased (wifi_creds.h). Same NVS keys as the vendor build's provisioning_poll, so either
// build boots onto the network the other was provisioned to. A normal update (images
// written at their offsets, no erase) keeps them; a full chip erase clears them.
bool lm_store_wifi_credentials(const char *ssid, const char *pass) {
  return lm_wifi::store_pair(prefs, ssid, pass);
}

// TLS identity readiness for the manifest / TlsInfo / mDNS TXT (netstack_transport.cpp
// publishes it whenever the identity is installed or still pending).
void lm_publish_tls_info(const char *state, const char *cert_sha256, bool persisted) {
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_set_tls_info(reinterpret_cast<const uint8_t *>(state), strlen(state),
                  reinterpret_cast<const uint8_t *>(cert_sha256), strlen(cert_sha256), persisted);
  xSemaphoreGive(player_mutex);
}

// mDNS for netstack_transport.cpp: the Rust responder reads the player's live identity
// (name / MAC / version), so it runs under the player mutex like a WS message.
int lm_mdns_reply(const uint8_t *query, size_t qlen, uint16_t src_port, const uint8_t *ip,
                  uint8_t *out, size_t cap, bool *unicast) {
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = query ? lm_mdns_respond(query, qlen, src_port, ip, out, cap, unicast)
                    : lm_mdns_announce(ip, out, cap);
  xSemaphoreGive(player_mutex);
  return (int)n;
}

int lm_mdns_goodbye_reply(const uint8_t *ip, uint8_t *out, size_t cap) {
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  int32_t n = lm_mdns_goodbye(ip, out, cap);
  xSemaphoreGive(player_mutex);
  return (int)n;
}
#endif

#if !defined(LM_NETSTACK)
// One frame-parsing step; returns false when no forward progress was made
// (need more bytes than are available right now).
static bool ws_pump_once() {
  if (!in_frame) {
    // Accumulate the (variable-length) header byte by byte.
    while (true) {
      int need = ws_parse_frame_header(hdr, hdr_len, &frame);
      if (need == 0) break;
      if (need < 0) {
        ws_drop(1002);  // protocol error
        return false;
      }
      if (ws.available() <= 0) return false;
      int c = ws.read();
      if (c < 0) return false;
      if (hdr_len >= sizeof hdr) {  // cannot happen per RFC sizes; be safe
        ws_drop(1002);
        return false;
      }
      hdr[hdr_len++] = (uint8_t)c;
    }
    // Header complete.
    hdr_len = 0;
    in_frame = true;
    frame_got = 0;
    bool is_data = frame.opcode == WS_OP_BINARY || frame.opcode == WS_OP_CONT;
    if ((is_data && rx_len + frame.payload_len > kRxCap) ||
        (!is_data && frame.payload_len > 125)) {
      ws_drop(1009);  // message too big
      return false;
    }
  }

  // Payload: control frames land at the tail of rx (they are <=125 B and
  // dispatched immediately); data frames append to the reassembly buffer.
  bool is_data = frame.opcode == WS_OP_BINARY || frame.opcode == WS_OP_CONT;
  uint8_t *dst = is_data ? rx + rx_len : rx + kRxCap - 128;
  size_t want = (size_t)(frame.payload_len - frame_got);
  if (want > 0) {
    int avail = ws.available();
    if (avail <= 0) return false;
    size_t take = want < (size_t)avail ? want : (size_t)avail;
    int got = ws.read(dst + frame_got, take);
    if (got <= 0) return false;
    if (frame.masked) ws_unmask(dst + frame_got, (size_t)got, frame.mask, frame_got);
    frame_got += (uint64_t)got;
    if (frame_got < frame.payload_len) return true;
  }

  // Frame complete.
  in_frame = false;
  switch (frame.opcode) {
    case WS_OP_BINARY:
    case WS_OP_CONT:
      rx_len += (size_t)frame.payload_len;
      if (frame.fin) ws_dispatch_message();
      break;
    case WS_OP_TEXT:
      ws_drop(1003);  // the protocol is binary-only
      return false;
    case WS_OP_PING:
      ws_send_frame(WS_OP_PONG, dst, (size_t)frame.payload_len);
      break;
    case WS_OP_PONG:
      break;
    case WS_OP_CLOSE:
      ws_drop(1000);
      return false;
    default:
      ws_drop(1002);
      return false;
  }
  return true;
}

static void ws_poll() {
  // Accept: one client at a time; a newer connection replaces the current
  // one (the phone reconnecting beats a wedged stale socket).
  WiFiClient incoming = ws_listener.accept();
  if (incoming) {
    if (ws_state != WsState::kIdle) ws_drop(1001);
    ws = incoming;
    ws_state = WsState::kHandshake;
    hs_len = 0;
  }
  if (ws_state == WsState::kIdle) return;
  if (!ws.connected()) {
    ws_drop(1001);
    return;
  }

  if (ws_state == WsState::kHandshake) {
    while (ws.available() > 0 && hs_len < sizeof hs - 1) {
      hs[hs_len++] = (uint8_t)ws.read();
      if (hs_len >= 4 && memcmp(hs + hs_len - 4, "\r\n\r\n", 4) == 0) {
        hs[hs_len] = '\0';
        char key[64], accept[29];
        if (!ws_find_key((const char *)hs, key, sizeof key)) {
          ws.print("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
          ws_drop(1002);
          return;
        }
        ws_accept_key(key, accept);
        ws.print("HTTP/1.1 101 Switching Protocols\r\n"
                 "Upgrade: websocket\r\n"
                 "Connection: Upgrade\r\n"
                 "Sec-WebSocket-Accept: ");
        ws.print(accept);
        ws.print("\r\n\r\n");
        ws_state = WsState::kOpen;
        rx_len = hdr_len = 0;
        in_frame = false;
        return;
      }
    }
    if (hs_len >= sizeof hs - 1) ws_drop(1009);
    return;
  }

  // kOpen: drain what's available (bounded per loop() pass).
  for (int step = 0; step < 64 && ws_state == WsState::kOpen; step++) {
    if (!ws_pump_once()) break;
  }
}
#endif  // !LM_NETSTACK

// -- LED rendering (own high-priority task; see player_mutex note above) ------

// Poll cadence for the two STATIC modes (counting probe, idle heartbeat):
// they don't chase a frame clock, so a slow tick keeps CPU/DMA use low.
static const uint32_t kStaticPollMs = 100;
// Poll cadence while the FX debugger holds the engine paused.
static const uint32_t kFxDbgHoldPollMs = 20;
// Lamp off (power_ffi.rs): how often the idle render task looks again.
static const uint32_t kPowerOffPollMs = 50;
// The strip was blanked for "off" (re-armed by the next rendered frame).
static bool g_power_dark = false;

#if defined(LM_NETSTACK)
static void osc_drain_frame();  // native OSC on the netstack build (below)
#endif

// Compute + push (at most) one frame. Player reads happen under player_mutex
// (the core is single-threaded); the long RMT strip transmit runs OUTSIDE the
// lock so the loop-task message handler isn't blocked by the strip write. Returns
// how long the render task should sleep before the next wake — for the mapping
// pattern that's the time to the NEXT frame boundary, so frames land on the
// pattern clock regardless of loop() load.
// -- Frame cadence telemetry (the "[fx] … ft=" fields; HITL wifi_cadence gate) --
// Per ~1 s window: the interval between consecutive effect-frame render starts and
// between consecutive strip transmit (wire-out) starts, in µs, plus the largest
// effect time step. Written by the render / transmit tasks (single core, plain
// stores; a torn read of a stat costs one window's accuracy, nothing else), read +
// cleared by the render task when it prints the [fx] line. Lets a test see a render
// or wire stall from the device side; the logic analyzer sees the wire itself.
// The render side lives in lm_tm::Telemetry (telemetry.h, #1424): one latched window the
// [ft]/[late] lines print and the mesh telemetry reports. The wire side stays here.
using CadenceWin = lm_tm::Cadence;
static CadenceWin g_cad_wire;
// A wall-clock span in us from two esp_timer reads, never negative. esp_timer (and
// millis()) on the c6 has been seen to step BACK by whole multiples of 2^24 systimer
// ticks (1.048576 s; 1..82 of them in CI logs, root cause in the clock itself), and a
// span read across such a step wrapped to ~4.29e9 us when narrowed to u32. The
// pacer then slept 25% of that — 18 minutes with the LEDs frozen (live_latency,
// c6-2ce684, 2026-11-08). A negative span reads as 0 ("unknown, no cost").
static inline uint32_t wall_span_us(int64_t from_us, int64_t to_us) {
  int64_t d = to_us - from_us;
  if (d <= 0) return 0;
  return d > 0xffffffffLL ? 0xffffffffu : (uint32_t)d;
}
static int64_t g_wire_last_us = 0;   // last effect-frame transmit start (xmit task)
static uint32_t g_fx_dt_max_ms = 0;  // largest effect time step this window
// Late effect frames (PR-40) are counted in g_tm: a render-start interval over 1.5 periods of
// the live rung — a dropped frame. The `[late]` line (HITL gates: mesh_join_admin) says how
// many, the worst, and how long before the line the worst one started.
static uint32_t g_xf_hold_us = 0;  // the crossfade hold's compute this [ft] window (D-692)
// The reserve (D-460, render_once's pacing): held while deadline work (lm_bg_work_begin) has
// been open kReserveAfterUs, and kReserveHoldUs after the last such sighting (a TLS
// handshake's two crypto steps are a client round trip apart; one reserve spans both). A
// handshake step that finishes sooner (a light effect leaves it most of the CPU) never
// lowers the rate.
static constexpr uint32_t kReserveAfterUs = 100000;
static constexpr int64_t kReserveHoldUs = 300000;
// The mesh's frame grid period (mesh_grid.h lm_grid::kGridUs, 12.5 ms = 80 fps): a reserve
// under an aligned time base only picks rungs on it (80, 40, 20, 10, 5 fps).
static constexpr uint32_t kMeshGridUs = (uint32_t)lm_grid::kGridUs;
static int64_t s_reserve_until_us = 0;
static bool s_rsv_was = false;
// Frames under a reserve, and reserves entered, this [ft] window (the `[rsv]` line).
static uint32_t g_rsv_frames = 0, g_rsv_entries = 0;
static uint32_t g_fx_delay_min = 0xffffffffu, g_fx_delay_max = 0;  // render sleeps this window
// Last effect frame's render-start time, 0 when the previous frame wasn't an effect
// frame (so the next one starts its time base fresh instead of seeing a "gap").
static uint32_t s_fx_last_ms = 0;
static int64_t s_fx_frame_start_us = 0;  // this effect frame's render start (pacing)

// Frame timeline for the modules' frame() hook (player_module.h LmFrameTiming): a staged
// effect frame's start travels with it to the transmit task (g_staged_start_us, written
// under the xmit_done gate like the frame), which stamps when it lit; the render task keeps
// the recent lead (lit - start) to tell the modules when the frame they are feeding will
// light. A tracker module predicts its pose to that instant.
static constexpr int64_t kLatchUs = 300;  // the strip's latch low (firmware/fps LATCH_US)
static int64_t g_staged_start_us = 0;
static portMUX_TYPE g_lit_mux = portMUX_INITIALIZER_UNLOCKED;
static int64_t g_lit_start_us = 0, g_lit_us = 0;

// Render task, effect frame, player mutex held, right before update(): each module's
// frame() hook. `leds` is this frame's transmit length (the estimate before any has lit).
static void modules_frame(uint32_t leds) {
  static int64_t lead_us = 0, seen_start_us = 0;
  bool any = false;
  for (int i = 0; i < g_n_modules; i++) any |= g_modules[i]->frame != nullptr;
  if (!any) return;
  LmFrameTiming t;
  taskENTER_CRITICAL(&g_lit_mux);
  t.lit_start_us = g_lit_start_us;
  t.lit_us = g_lit_us;
  taskEXIT_CRITICAL(&g_lit_mux);
  if (t.lit_start_us != 0 && t.lit_start_us != seen_start_us) {
    seen_start_us = t.lit_start_us;
    const int64_t lead = t.lit_us - t.lit_start_us;
    lead_us = lead_us == 0 ? lead : lead_us + (lead - lead_us) / 8;
  }
  t.start_us = s_fx_frame_start_us;
  // Until a frame has lit: the wire (28.8 us per LED) and the latch, plus ~1 ms of render.
  t.present_us = t.start_us + (lead_us != 0 ? lead_us : (int64_t)leds * 288 / 10 + kLatchUs + 1000);
  for (int i = 0; i < g_n_modules; i++) {
    if (g_modules[i]->frame) g_modules[i]->frame(&t);
  }
}

// Improv Identify blink (D-259, identify_blink.h): millis() | 1 when the connect
// picker's Blink asked (0 = none). Written on the app loop, read by render_once.
static volatile uint32_t g_identify_start_ms = 0;

void player_identify_start() {
  g_identify_start_ms = (uint32_t)millis() | 1u;
  Log().printf("[identify] blink requested\n");
}

// The power rhythm is open (poll_power_rhythm): the first light pulses softly over the effect.
// Written on the app loop, read by render_once.
static volatile bool g_rhythm_open = false;

// One Identify-blink frame (D-259, identify_blink.h): fills `leds` with this
// moment's blink colour over min(each port's buffer share, the 60 fps wire
// length) and says what render_once should transmit. Kept out of line so its
// locals stay off render_once's frame, which sits under the deep FX-VM path the
// render stack is sized for (stack_bound_test); for the same reason its input and
// result are render-task statics, not render_once locals.
struct IdentifyFrame {
  uint32_t len;      // LEDs per port to send (0 = nothing drawn)
  uint32_t np;       // ports (1 or 2)
  uint32_t wake_ms;  // ms to the next blink edge (0 = none)
  bool done;         // the closing black frame: the blink is over
};

// A mapping capture, a counting probe or a paused FX debugger owns the strip this
// frame (set by render_once): an Identify blink must not draw over it (it would
// corrupt the capture). Render task only.
static bool s_strip_owned = false;
static IdentifyFrame s_identify;  // identify_blink_frame's result (render task only)

static __attribute__((noinline)) void identify_blink_frame() {
  IdentifyFrame &f = s_identify;
  f = {0, 0, 0, false};
  if (s_strip_owned) {
    g_identify_start_ms = 0;  // never over a capture / probe / paused debugger
    Log().printf("[identify] skipped: the strip is in use\n");
    return;
  }
  uint32_t elapsed = (uint32_t)millis() - g_identify_start_ms;
  lm_identify::Phase ph = lm_identify::phase_at(elapsed);
  int ports = ws2812_channels();
  f.np = ports >= 2 ? 2 : (ports == 1 ? 1 : 0);
  f.len = lm_identify::per_port_len(g_led_cap, f.np);
  if (f.len > 0) {
    Rgb c = ph == lm_identify::Phase::kOn
                ? Rgb(lm_identify::kLevel, lm_identify::kLevel, lm_identify::kLevel)
                : Rgb::Black;
    fill_rgb(leds, f.len * f.np, c);  // channel 0's run, then channel 1's
  }
  if (ph == lm_identify::Phase::kClear) {
    g_identify_start_ms = 0;
    f.done = true;
    // ms= is the device-measured blink (request -> this clear frame): the HITL gate
    // grades it, not the gap between the two lines' host stamps (the serial capture
    // stamps lines per 200 ms read, so that gap is the blink +-200 ms).
    Log().printf("[identify] blink done (%u LEDs x %u ports) ms=%u\n", (unsigned)f.len,
                 (unsigned)f.np, (unsigned)elapsed);
  } else {
    f.wake_ms = lm_identify::ms_to_next_edge(elapsed);
  }
}

#if CONFIG_IDF_TARGET_ESP32P4
using FrameHold = lm_longframe::BatchHold;
#else
using FrameHold = lm_longframe::Hold;
#endif
// A pause in a long frame (long_frame.h): the tasks waiting for the player lock get it.
// False: something else is to be shown now, and the rest of this frame doesn't matter.
static bool frame_pause(FrameHold *hold, uint32_t fx_gen) {
  const uint32_t c = esp_cpu_get_cycle_count();
  const int64_t t_us = esp_timer_get_time();
  g_render_in_frame = false;
  g_render_ticks = g_render_ticks + 1;  // slow, not stuck
#if CONFIG_IDF_TARGET_ESP32P4
  esp_task_wdt_reset();
  const uint32_t pause_ms = hold->pause_ms();
#else
  const uint32_t pause_ms = lm_longframe::kPauseMs;
#endif
  xSemaphoreGive(player_mutex);
  vTaskDelay(pdMS_TO_TICKS(pause_ms));
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  g_render_in_frame = true;
  hold->resumed(c, esp_cpu_get_cycle_count(), wall_span_us(t_us, esp_timer_get_time()));
  int64_t epoch;
  uint32_t period, frames, leds_n;
  return lm_fx_active() && lm_fx_render_gen() == fx_gen && lm_power_target(nullptr) &&
         g_identify_start_ms == 0 && !lm_pattern_timing(&epoch, &period, &frames, &leds_n);
}

// The render task's flash-cache lock (docs/design/flash-auto-suspend.md, "Cache lock"):
// keep the effect frame's flash working set resident in the shared I/D cache across
// frames, so the code that runs between frames (netstack, Wi-Fi, BLE) cannot evict it and
// the frame's cost stops depending on link layout. C6 netstack player only (the build the
// HITL soak covered); -DLM_NO_FX_CACHE_LOCK turns it off. Defined below render_task.
#if defined(CONFIG_IDF_TARGET_ESP32C6) && defined(LM_NETSTACK) && !defined(LM_NO_FX_CACHE_LOCK)
#define LM_FX_CACHE_LOCK 1
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C6) && defined(LM_FX_CACHE_LOCK)
#include "cache_lock.h"
static void fx_cache_lock_begin();
static void fx_cache_lock_end(uint32_t frame_c);
#endif

#if !CONFIG_IDF_TARGET_ESP32P4
// The single-core per-LED shade loop: every mapped LED through lm_fx_shade into leds[]
// (LM_PDM: the 16-bit frame), an LED with no map entry black, the straight-line default
// position when nothing is mapped. Returns the shades the bounded-exec guard cancelled (those
// LEDs keep their previous colour). Its own function, not inlined into render_task, so that
// esp32c6_iram_to_flash.txt can pin it at the front of the flash-first block: inlined, these
// ~10 cache lines that run once per LED sat inside render_task at the end of the pinned block
// and moved whenever main.cpp's frame code or cache_lock.h ahead of it grew (#2633's +94 B in
// lm_cache_lock moved them 98 B and fx_bench_groups' grp_helper from ~556 k to ~644 k cycles
// locked). frame_path_pinned_test checks that render_task does not call lm_fx_shade itself.
static __attribute__((noinline)) uint32_t shade_leds(uint32_t n, bool unmapped, FrameHold *hold,
                                                     uint32_t fx_gen) {
  uint32_t bad = 0;
  uint32_t id;
  float xyz[3];
  uint8_t rgb[3];
  for (uint32_t i = 0; i < n; i++) {
    if (hold->due(esp_cpu_get_cycle_count()) && !frame_pause(hold, fx_gen)) break;
    // Shade over the stored fixture position (map order == LED order here), or the
    // straight-line default when nothing is mapped.
    bool placed = lm_map_led(i, &id, xyz);
    if (!placed && unmapped) {
      unmapped_line_pos(i, n, xyz);
      placed = true;
    }
    if (placed) {
      if (lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb)) {
#if defined(LM_PDM)
        uint16_t *h = &g_hp[i * 3];
        h[0] = g_lut16[0][rgb[0]];
        h[1] = g_lut16[1][rgb[1]];
        h[2] = g_lut16[2][rgb[2]];
#else
        leds[i] = cc_apply(rgb);
#endif
      } else {
        // A cancelled/timed-out shade (the bounded-exec guard cut a runaway
        // invocation short): keep the LED's previous colour rather than blanking it.
        bad++;
      }
    } else {
#if defined(LM_PDM)
      g_hp[i * 3] = g_hp[i * 3 + 1] = g_hp[i * 3 + 2] = 0;  // no map entry
#else
      leds[i] = Rgb::Black;  // no map entry
#endif
    }
  }
  return bad;
}
#endif

#if CONFIG_IDF_TARGET_ESP32P4
// A shaded LED's colour to the output: LM_PDM: the 16-bit frame (g_hp) through the 16-bit
// gamma LUT, dithered to leds[] once the frame is shaded; else leds[], colour-corrected.
__attribute__((always_inline)) static inline void p4_put_led(uint32_t i, const uint8_t *rgb) {
#if defined(LM_PDM)
  uint16_t *h = &g_hp[i * 3];
  h[0] = g_lut16[0][rgb[0]];
  h[1] = g_lut16[1][rgb[1]];
  h[2] = g_lut16[2][rgb[2]];
#else
  leds[i] = cc_apply(rgb);
#endif
}
// An LED the stored map has no entry for goes black.
__attribute__((always_inline)) static inline void p4_dark_led(uint32_t i) {
#if defined(LM_PDM)
  g_hp[i * 3] = g_hp[i * 3 + 1] = g_hp[i * 3 + 2] = 0;
#else
  leds[i] = Rgb::Black;
#endif
}

// -- dual-core frames (docs/design/p4-dual-core.md) ---------------------------------
// The render task (core 0) and this worker (core 1) split a frame's shade: each takes
// 16-LED chunks of [0, n) from s_smp and shades them as the single-core batch
// loop does, through lm_fx_smp_batch with its core number. The worker only ever runs
// between the render task's kick and its join, inside the render task's player_mutex
// section, so it never races the message handler or the rest of the frame.
static TaskHandle_t s_smp_worker = nullptr;
static SemaphoreHandle_t s_smp_done = nullptr;
static lm_longframe::SplitFrame s_smp;  // which LEDs are next, and whether to pause
static lm_longframe::CoreShare s_smp_share[2];
static bool s_smp_unmapped = false;  // no map stored: the straight-line default layout
#ifdef LM_FXDG
// The digest is over the frame in LED order, so a split frame's colours are kept until
// both cores are done: {shaded, r, g, b} per LED (shaded: 0 no map entry, 1 yes, 2 cancelled).
static uint8_t (*s_smp_dg)[4] = nullptr;  // kMaxLeds of them, PSRAM
#endif
static constexpr uint32_t kSmpChunk = 16;
// The render task's batch path bound (~4.0 KB, tools/stack_bound) plus margin.
static constexpr uint32_t kSmpTaskStack = 6144;

// One core's share of the frame: chunks until none are left or a pause is due (long_frame.h
// CoreShare, which also counts the LEDs the bounded-exec guard cancelled: they keep their
// previous colour). `hold`: the render task's.
static void smp_share(uint32_t core, FrameHold *hold) {
  lm_longframe::CoreShare &me = s_smp_share[core];
  uint32_t i0, max_m;
  while (me.claim(s_smp, hold, esp_cpu_get_cycle_count(), kSmpChunk, &i0, &max_m)) {
    float bxyz[16 * 3];
    uint8_t brgb[16 * 3];
    uint32_t id;
    // unmapped_gather_batch's `n` places the straight line over the whole frame, so
    // the chunk's end is the batch cap.
    uint32_t m = unmapped_gather_batch(
        i0, s_smp.n, max_m, s_smp_unmapped,
        [&id](uint32_t i, float *p) { return lm_map_led(i, &id, p); }, bxyz);
    if (m == 0) {
#ifdef LM_FXDG
      s_smp_dg[i0][0] = 0;
#endif
      p4_dark_led(i0);  // no map entry
      me.done(s_smp, hold == nullptr, 1, 0, false);
      continue;
    }
    const uint32_t ok = lm_fx_smp_batch(core, i0, m, bxyz, brgb);
    m -= (ok >> 16) & 31;  // ended early, at an LED the step limit stopped
    uint32_t bad = 0;
    for (uint32_t j = 0; j < m; j++) {
#ifdef LM_FXDG
      s_smp_dg[i0 + j][0] = (ok & (1u << j)) ? 1 : 2;
      memcpy(&s_smp_dg[i0 + j][1], &brgb[3 * j], 3);
#endif
      if (ok & (1u << j)) {
        p4_put_led(i0 + j, &brgb[3 * j]);
      } else {
        bad++;
      }
    }
    me.done(s_smp, hold == nullptr, m, bad, ok >> 31);
  }
}

static void smp_worker_task(void *) {
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    smp_share(1, nullptr);
    xSemaphoreGive(s_smp_done);
  }
}

// Shade LEDs [0, n) on both cores (lm_fx_smp_begin said yes). Returns the cancelled count.
static uint32_t smp_shade_frame(uint32_t n, bool unmapped, FrameHold *hold, uint32_t fx_gen) {
  s_smp.n = n;
  s_smp_unmapped = unmapped;
  s_smp.next.store(0, std::memory_order_relaxed);
  s_smp.chunk.store(kSmpChunk, std::memory_order_relaxed);
  for (auto &c : s_smp_share) c.begin();
  uint32_t bad;
  do {
    s_smp.pause.store(false, std::memory_order_relaxed);
    xTaskNotifyGive(s_smp_worker);  // a full barrier: the worker sees the frame's state
    smp_share(0, hold);
    xSemaphoreTake(s_smp_done, portMAX_DELAY);
    bad = s_smp_share[0].cut() + s_smp_share[1].cut();
    s_smp.chunk.store(hold->batch(kSmpChunk, s_smp_share[0].limit() || s_smp_share[1].limit()), std::memory_order_relaxed);
  } while ((s_smp.next.load(std::memory_order_relaxed) < n || s_smp_share[0].left() || s_smp_share[1].left()) &&
           frame_pause(hold, fx_gen));
#ifdef LM_FXDG
  for (uint32_t i = 0; i < n; i++) {
    if (s_smp_dg[i][0] == 1) fxdg_hash(&s_smp_dg[i][1], 3);
    else if (s_smp_dg[i][0] == 2) fxdg_hash((const uint8_t *)"\xee", 1);
  }
#endif
  return bad;
}

static void smp_start() {
  // Internal RAM is short (the link's DMA buffers, Ethernet and TLS need it), so what the
  // hot path doesn't touch goes to PSRAM. Without it, frames stay on one core.
  const size_t vm_bytes = lm_fx_smp_bytes();
  auto *vms = static_cast<uint8_t *>(heap_caps_aligned_alloc(16, vm_bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!lm_fx_smp_bind(vms, vm_bytes)) {
    Log().printf("[smp] no PSRAM for %u B: one core\n", (unsigned)vm_bytes);
    free(vms);
    return;
  }
#ifdef LM_FXDG
  s_smp_dg = static_cast<uint8_t(*)[4]>(heap_caps_malloc(kMaxLeds * 4, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
#endif
  static StackType_t stack[kSmpTaskStack / sizeof(StackType_t)];
  static StaticTask_t tcb;
  static StaticSemaphore_t done_buf;
  s_smp_done = xSemaphoreCreateBinaryStatic(&done_buf);
  // Core 1, the render task's priority (the render task itself is on core 0).
  s_smp_worker = xTaskCreateStaticPinnedToCore(smp_worker_task, "fxsmp", kSmpTaskStack, nullptr,
                                               kRenderTaskPrio, stack, &tcb, 1);
}
#endif

// Where a late frame's time went (#2071): the [late] line carries the worst one of the window,
// split into the previous frame's tail after its start stamp (tail: update, shade, the cache
// lock's ops, the hand-off to the transmit task), the cache lock's register ops in it (lock),
// the sleep the render task asked for (sleep), how late it woke past that (wake: preempted or
// rounded to a tick), the wait for player_mutex at this frame's start (wait: a message handler
// holds it) and the rest before the start stamp (pre). Render task only.
struct LateWhy {
  uint32_t iv_us = 0, tail_us = 0, lock_us = 0, sleep_ms = 0, wait_us = 0, pre_us = 0;
  int32_t wake_us = 0;
};
static LateWhy s_late_why;              // the worst of the current [ft] window
static int64_t s_next_start_us = 0;      // when the next frame should start (0: the sleep is not a frame's pace)
static uint32_t s_sleep_floor_ms = 0;    // ...and the least sleep before it
static int64_t s_ro_end_us = 0;         // when the previous render_once returned
static uint32_t s_ro_sleep_ms = 0;      // the sleep asked after it
static uint32_t s_ro_lock_us = 0;       // cache lock ops in the render_once running now
static uint32_t s_ro_lock_prev_us = 0;  // ...and in the previous one

static uint32_t render_once() {
  static uint32_t last_shown_frame = 0xffffffff;
  static bool was_active = false;
  static uint32_t last_beat = 0;

  uint8_t rgb[3];
  int64_t epoch_ms;
  uint32_t bit_period_us, cycle_frames, led_count;
  bool show = false;
  uint32_t next_delay_ms = kStaticPollMs;
  // Per-frame color-order override: only the counting probe sets it, to drive its
  // own wire order (see the counting branch). Content frames leave it off and use
  // the committed per-channel order.
  uint8_t frame_order[3];
  bool use_frame_order = false;
  // Per-channel transmit lengths set directly by a branch that addresses the
  // outputs itself (the counting probe); otherwise the LOGICAL `xmit_len` is
  // split at the channel-0 boundary just before the transmit.
  bool direct_split = false;
  uint32_t direct0 = 0, direct1 = 0;
  s_strip_owned = false;

  // Active strip length to clock out this frame, split across the two output
  // channels at the channel-0 boundary. Default total: set_led_count(0) +
  // set_led_count(1); fall back to the render cap when unconfigured (early boot /
  // idle). Each render branch narrows `xmit_len` (the LOGICAL total) to exactly
  // what it drives; the split is applied just before the transmit below.
  int32_t c0 = lm_led_count(0);
  int32_t c1 = lm_led_count(1);
  uint32_t ch0_len = c0 > 0 ? (uint32_t)c0 : 0;
  uint32_t ch1_len = c1 > 0 ? (uint32_t)c1 : 0;
  // Network LED channels come after the strips in the global LED order.
#if defined(LM_NETOUT)
  uint32_t net_counts[NET_OUTPUT_CHANNELS];
  netout_app_counts(net_counts);
  uint32_t net_total = 0;
  for (uint32_t n : net_counts) net_total += n;
#else
  const uint32_t net_total = 0;
#endif
  uint32_t total_cfg = ch0_len + ch1_len + net_total;
#if defined(LM_NETOUT)
  // A counting probe on a network channel, and the wire order it drives there.
  bool net_probe = false;
  uint8_t net_probe_perm[3] = {0, 1, 2};
#endif
  uint32_t xmit_len = total_cfg > 0 ? total_cfg : g_led_cap;
  if (xmit_len > g_led_cap) xmit_len = g_led_cap;

  // Time the effect update()/shade span with the free-running cycle counter;
  // the show() span is timed separately AFTER the strip write (it runs outside
  // the lock). Measured on EVERY effect frame — the framerate autoscaler
  // (FUG-82) needs each frame's cost to pick the target FPS — but the perf RING
  // is only filled while a perf mode is active (two CSR reads per span,
  // negligible: perf-monitoring.md). The built-in patterns aren't autoscaled.
  bool perf_on = lm_perf_mode() != 0;
  bool fx_frame_rendered = false;
  bool fx_dbg_step = false;  // this frame is an FX debugger step
  uint32_t perf_seq = 0, perf_update_c = 0, perf_shade_c = 0, perf_frame_c = 0;
  uint32_t paused_us = 0;  // a long frame's pauses (long_frame.h)
  uint32_t perf_led_count = 0;

  const int64_t ro_t0 = esp_timer_get_time();
  s_ro_lock_prev_us = s_ro_lock_us;
  s_ro_lock_us = 0;
  g_render_waiting = true;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  g_render_waiting = false;
  const uint32_t ro_wait_us = (uint32_t)(esp_timer_get_time() - ro_t0);
  g_render_in_frame = true;
#if defined(LM_SENSORS)
  // The driver task's latest exports into the uniform pool (seqlock; never blocks).
  lm_drv_publish();
#endif
  {
    // millis() was seen to step back ~230 s on a c6 mid-stream; keep the shared time
    // base and the queued video present times continuous across such a step.
    if (tex_mutex != nullptr) xSemaphoreTake(tex_mutex, portMAX_DELAY);
    int64_t clock_step = lm_clock_observe((int64_t)millis());
    if (tex_mutex != nullptr) xSemaphoreGive(tex_mutex);
    if (clock_step != 0)
      Log().printf("[clock] millis() stepped %lld ms; time base + video queue shifted\n",
                   (long long)clock_step);
  }
  // Control changes scheduled on the shared time base (apply_at_ms) land now, at the
  // frame boundary, before anything below reads the effect / crossfade / brightness —
  // so fixtures given the same apply time change on the same frame.
#if defined(LM_NETSTACK)
  {
    int64_t sched_k;
    int64_t sched_us = esp_timer_get_time();
    uint32_t sched_bits = lm_sched_apply(grid_sched_ms(sched_us, &sched_k));
    // A shared effect due on this frame (mesh M6): loaded here, on the mesh's tick stack.
    // A direct upload held for this frame (D-680) loads the same way, on its own stack.
    if (sched_bits & 8) sched_bits |= staged_load_now();
    if (sched_bits & 2) poll_brightness();
    // A shared effect (mesh M6) loaded on this frame: the mesh_effect HITL's observable
    // (every member logs the same grid frame k) and the load's cost on this frame.
    if (sched_bits & 4)
      Log().printf("[mesh] fx applied us=%lld k=%lld ms=%lld load_us=%lld\n", (long long)sched_us, (long long)sched_k,
                   (long long)millis(), (long long)(esp_timer_get_time() - sched_us));
#if defined(LM_MESH_DEVKEY)
    // The mesh_apply_at_skew HITL's observable: when this frame applied a scheduled change.
    if (sched_bits & 1)
      Log().printf("[mt] apply us=%lld k=%lld ms=%lld\n", (long long)sched_us, (long long)sched_k,
                   (long long)millis());
#endif
  }
#else
  if (lm_sched_apply((int64_t)millis()) & 2) poll_brightness();
#endif
  // Lamp power (power_ffi.rs): off = dark + the effect paused; a transition
  // scales the content (and may drive the deck-B mix + uniforms of its effect).
  uint16_t power_q8 = 256;
  const bool power_render = (lm_power_frame(millis(), &power_q8) & 1) != 0;
  if (power_render) g_power_dark = false;
  // The board's current limiter (splanc.mini: the input's power budget; 256 elsewhere).
  const uint16_t board_q8 = mini_board::limit_q8();
  if (board_q8 < 256) power_q8 = (uint16_t)(((uint32_t)power_q8 * board_q8) >> 8);
  g_frame_scale = power_q8 >= 256 ? g_brightness
                                  : (uint8_t)(((uint32_t)g_brightness * power_q8) >> 8);
#if defined(LM_PDM)
  g_scale_q16 = (uint32_t)(((uint64_t)(g_brightness == 255 ? 65536u : g_brightness * 257u) *
                            lm_power_level_q16()) >> 16);
  if (board_q8 < 256) g_scale_q16 = (uint32_t)(((uint64_t)g_scale_q16 * board_q8) >> 8);
  // Still and only dithered (pdm.h): dim enough, a 16-bit frame to hold, an effect too
  // heavy for the dither rate, and no shared time base (slowing a synced show would
  // break its sync with the other fixtures).
  bool pdm_hold = false;
  bool pdm_frame = false;  // this pass re-dithered the held frame (no update / shade)
  {
    int64_t tb_epoch;
    pdm_hold = g_hp_len > 0 && pdm::brightness(g_scale_q16) <= pdm::kLo &&
               !pdm::effect_fits(g_fx_cpu_us, g_pdm_longest) && !lm_time_base(&tb_epoch);
  }
#endif
  // An active mapping capture (the gray-code flashing) and the counting probe
  // are deliberate, transient device takeovers for the phone's camera, so they
  // MUST preempt whatever show is playing. A persisted effect resumed on boot
  // (fs_replay of kEffectPath) would otherwise keep rendering and mask the
  // mapping pattern, so "start mapping" never visibly flashed the strip
  // (FUG-62). Check them first; when neither is active they fall through to the
  // effect / idle branches below.
  // A group-capture pattern with stop_after_ms ends by itself (a phone that
  // died mid-capture must not leave the fixture flashing).
#ifdef LM_FXDG
  fxdg_sequence();
#endif
  lm_pattern_expire((int64_t)millis());
  if (lm_pattern_timing(&epoch_ms, &bit_period_us, &cycle_frames, &led_count)) {
    // Integer pattern clock — no f64. Elapsed ms since the epoch, then frames =
    // elapsed_us / period_us (64-bit product so it can't overflow).
    int64_t since_ms = (int64_t)millis() - epoch_ms;
    if (since_ms < 0) since_ms = 0;
    uint32_t seq = (uint32_t)(((uint64_t)since_ms * 1000ULL) / bit_period_us);
    // Redraw on every new ABSOLUTE frame (not just a new cycle frame): the
    // rolling stride's mask changes with seq, and a stall of exactly one cycle
    // would otherwise leave a stale mask up.
    (void)cycle_frames;
    if (seq != last_shown_frame) {
      uint32_t n = led_count < g_led_cap ? led_count : g_led_cap;
      xmit_len = n;  // drive exactly the mapping strip
      for (uint32_t i = 0; i < n; i++) {
        // The ABSOLUTE frame: the rolling stride masks by it (the core reduces
        // it modulo cycle_frames for the code itself).
        if (lm_pattern_color(i, seq, rgb)) {
          leds[i] = Rgb(rgb[0], rgb[1], rgb[2]);
        }
      }
      // Blank only the TRANSMITTED tail [n, xmit_len); LEDs past xmit_len are
      // never pushed (exact-count transmit), so blanking to kMaxLeds is dead
      // work — and at kMaxLeds=1024 it dominated the cheapest effect's frame.
      for (uint32_t i = n; i < xmit_len; i++) leds[i] = Rgb::Black;
      // Record the render instant (raw micros(), integer µs — no f64) BEFORE
      // the strip write; consecutive records reveal the true frame cadence,
      // drained by the phone via get_frame_timing. micros() wraps ~71 min; the
      // analysis uses only deltas, so the one wrap-straddling gap is ignored.
      lm_pattern_frame_shown(seq, micros());
      last_shown_frame = seq;
      show = true;
    }
    // Sleep until the NEXT frame boundary (seq+1), so we land on the clock.
    int64_t next_ms =
        epoch_ms + (int64_t)(((uint64_t)(seq + 1) * bit_period_us) / 1000ULL);
    int64_t d = next_ms - (int64_t)millis();
    next_delay_ms = d <= 1 ? 1 : (d > (int64_t)kStaticPollMs ? kStaticPollMs : (uint32_t)d);
    was_active = true;
    s_strip_owned = true;
  }
#if defined(LM_NETOUT)
  else if (lm_counting_channel() >= 2 && lm_counting_color(0, rgb)) {
    // Counting probe on a NETWORK channel (a WLED board): its blocks are relative
    // to that channel's first LED, which sits after the strips and the network
    // channels before it in the global frame. Everything else is black. The probe
    // drives its own wire order on that channel (net_probe_perm below), never
    // the committed one.
    const uint32_t nch = lm_counting_channel() - 2;
    uint32_t off = ch0_len + ch1_len;
    for (uint32_t i = 0; i < nch && i < NET_OUTPUT_CHANNELS; i++) off += net_counts[i];
    uint32_t end = ch0_len + ch1_len + net_total;
    if (end > g_led_cap) end = g_led_cap;
    fill_rgb(leds, end, Rgb::Black);
    uint32_t cn = lm_counting_len();
    for (uint32_t i = 0; i < cn && off + i < end; i++) {
      lm_counting_color(i, rgb);
      leds[off + i] = Rgb(rgb[0], rgb[1], rgb[2]);
    }
    xmit_len = end;
    net_probe = true;
    s_strip_owned = true;
    lm_counting_color_order(net_probe_perm);
    show = true;
    was_active = true;
    last_shown_frame = 0xffffffff;
  }
#endif
  else if (lm_counting_color(0, rgb)) {
    // Counting probe: static pattern, repaint at the slow static cadence. Its
    // blocks are relative to the START of the probed channel's strip, so the
    // probe is routed straight to that output (bypassing the logical split) and
    // the other channel is held black. Painting past the probed strip's end is
    // the length probe, so the probed run is NOT clamped to its configured count.
    //
    // Shrinking the per-color run ("pixels each" 10 -> 1) lights fewer LEDs, but
    // an exact-count transmit of just the new run would leave the WS2812s the
    // old, wider run drove latched at their stale color. Track the widest run
    // we've driven per channel and, on a shrink (or when the probe moves to the
    // other channel), transmit out to it once with the freed tail blanked — so
    // the strip actually clears from N back down to M.
    static uint32_t counting_hwm[2] = {0, 0};  // widest run lit per channel
    uint32_t cch = lm_counting_channel() == 1 ? 1 : 0;
    uint32_t other = 1 - cch;
    uint32_t other_len = other == 0 ? ch0_len : ch1_len;
    if (counting_hwm[other] > other_len) other_len = counting_hwm[other];
    counting_hwm[other] = 0;  // blanked this frame
    uint32_t cn = lm_counting_len();
    if (cn == 0) cn = 1;
    if (cn > g_led_cap) cn = g_led_cap;
    uint32_t extent = cn > counting_hwm[cch] ? cn : counting_hwm[cch];
    if (extent > g_led_cap) extent = g_led_cap;
    if (other_len > g_led_cap - extent) other_len = g_led_cap - extent;
    // Buffer layout follows the transmit: channel 0's pixels first, then 1's.
    uint32_t probe_off = cch == 0 ? 0 : other_len;
    uint32_t other_off = cch == 0 ? extent : 0;
    for (uint32_t i = 0; i < cn; i++) {
      lm_counting_color(i, rgb);
      leds[probe_off + i] = Rgb(rgb[0], rgb[1], rgb[2]);
    }
    for (uint32_t i = cn; i < extent; i++) leds[probe_off + i] = Rgb::Black;  // stale tail
    for (uint32_t i = 0; i < other_len; i++) leds[other_off + i] = Rgb::Black;
    counting_hwm[cch] = cn;  // next frame only needs to cover the current run
    direct_split = true;
    direct0 = cch == 0 ? extent : other_len;
    direct1 = cch == 0 ? other_len : extent;
    // Drive the probe through ITS OWN wire order (identity = raw, or a previewed
    // candidate), bypassing the committed per-channel color order so the test
    // never mutates the persisted config. (The other channel is black, so the
    // order doesn't matter there.)
    lm_counting_color_order(frame_order);
    use_frame_order = true;
    s_strip_owned = true;
    show = true;
    was_active = true;
    last_shown_frame = 0xffffffff;
  } else if (!power_render) {
    // Lamp OFF: blank once, then idle. Nothing renders or transmits, so the
    // effect's clock stops (it resumes where it was) and the CPU sleeps; Wi-Fi,
    // BLE and the session keep running. Mapping / the counting probe above
    // still take over the strip.
    if (!g_power_dark) {
      fill_rgb(leds, g_led_cap, Rgb::Black);
      show = true;
      g_power_dark = true;
      was_active = false;
#if defined(LM_PDM)
      g_hp_len = 0;  // dark: nothing to hold still on the way back up
#endif
    }
    next_delay_ms = kPowerOffPollMs;
#if defined(LM_PDM)
  } else if (lm_fx_active() && pdm_hold && !lm_fxdbg_hold(millis())) {
    // Dim and still (pdm.h): the effect's animation has slowed to a stop; no update() or
    // shade(), only the last 16-bit frame re-dithered at this frame's brightness (a fade
    // keeps tapering it toward black) and retransmitted at the strip's maximum rate.
    if (g_hp_len > g_led_cap) g_hp_len = g_led_cap;
    xmit_len = g_hp_len;
    pdm::quantize(g_hp, g_pdm_err, reinterpret_cast<uint8_t *>(leds), (size_t)g_hp_len * 3,
                  g_scale_q16, pdm_frame_min_frac());
    s_fx_last_ms = millis() == 0 ? 1 : millis();  // effect time is frozen, not restarted
    pdm_frame = true;
    show = true;
    was_active = true;
    last_shown_frame = 0xffffffff;
    next_delay_ms = (pdm::frame_period_us(g_pdm_longest) + 999) / 1000;
#endif
  } else if (lm_fx_active() && lm_fxdbg_hold(millis())) {
    // FX debugger pause (fx_debug_control): the frame clock is frozen and nothing
    // renders or transmits — the strip latches the last frame. Re-check soon for
    // a step / resume / lease expiry.
    next_delay_ms = kFxDbgHoldPollMs;
    s_strip_owned = true;
  } else if (lm_fx_active()) {
    // User effect (.fxb shader): run update() once, then shade() per LED over the
    // stored map position. Bounded execution guards each invocation (instruction budget + wall-time
    // deadline flag) — a correctness guard against a runaway program, never a speed limit: a
    // cancelled shade keeps that LED's previous colour (no black flash). The frame rate is
    // whatever the autoscaler picks, or as fast as the effect can go (never parked for speed).
    static uint32_t fx_frame = 0;
    static float fx_time_s = 0.0f;
    static int64_t fx_last_us = 0;
    uint32_t now = millis();
    int64_t now_us = esp_timer_get_time();
    // Effect time follows the wall clock frame to frame — whatever the interval
    // (a lagging effect, a late frame) — so it never jumps or slips. It used to
    // substitute 33 ms for any gap over 200 ms, which slowed a < 5 fps effect's
    // animation and made a stalled frame lose time. Only a fresh entry (the
    // previous frame wasn't an effect frame) starts with a nominal 33 ms step.
    // A step back of the device clock (see wall_span_us) is not elapsed time: take
    // the frame's step as the last good one instead of a wrapped ~49-day dt.
    static uint32_t s_fx_good_dt_ms = 33;
    uint32_t dt_ms = s_fx_last_ms == 0 ? 33 : now - s_fx_last_ms;
    if (s_fx_last_ms != 0 && (int32_t)(now - s_fx_last_ms) < 0) dt_ms = s_fx_good_dt_ms;
    else if (s_fx_last_ms != 0) s_fx_good_dt_ms = dt_ms;
    if (s_fx_last_ms != 0 && fx_last_us != 0) {
      // A clock step (mesh time's `[clock] millis() stepped`) makes one interval negative:
      // neither an interval nor a late frame (telemetry.h).
      const uint32_t period_us = lm_fps_budget_cycles() / (kCpuHz / 1000000u);
      const int64_t iv = now_us - fx_last_us;
      g_tm.frame(iv, period_us, fx_last_us);
      if (period_us != 0 && iv > (int64_t)(period_us + period_us / 2) && iv > (int64_t)s_late_why.iv_us &&
          s_ro_end_us > fx_last_us) {
        LateWhy w;
        w.iv_us = iv > 0xffffffffLL ? 0xffffffffu : (uint32_t)iv;
        w.tail_us = (uint32_t)(s_ro_end_us - fx_last_us);
        w.lock_us = s_ro_lock_prev_us;
        w.sleep_ms = s_ro_sleep_ms;
        w.wake_us = (int32_t)(ro_t0 - s_ro_end_us - (int64_t)s_ro_sleep_ms * 1000);
        w.wait_us = ro_wait_us;
        w.pre_us = (uint32_t)(now_us - ro_t0) - ro_wait_us;
        s_late_why = w;
      }
    }
    s_fx_last_ms = now == 0 ? 1 : now;
    fx_last_us = now_us;
    s_fx_frame_start_us = now_us;
#if defined(LM_PDM)
    {
      // Slow the animation as the brightness falls (pdm.h anim_rate), so it is still by
      // the time only dithering runs; the fractional ms carry so a slow rate isn't lost.
      // Full speed when the effect fits the dither period, or on a shared time base.
      static float s_dt_carry = 0.0f;
      int64_t tb_epoch;
      float rate = pdm::anim_rate(pdm::brightness(g_scale_q16));
      if (pdm::effect_fits(g_fx_cpu_us, g_pdm_longest) || lm_time_base(&tb_epoch)) rate = 1.0f;
      if (rate < 1.0f) {
        const float d = (float)dt_ms * rate + s_dt_carry;
        dt_ms = (uint32_t)d;
        s_dt_carry = d - (float)dt_ms;
      } else {
        s_dt_carry = 0.0f;
      }
    }
#endif
    if (dt_ms > g_fx_dt_max_ms) g_fx_dt_max_ms = dt_ms;
    float dt_s = (float)dt_ms / 1000.0f;
    fx_time_s += dt_s;
    // A shared time base (set_time_base, multi-fixture) pins effect time to a
    // common epoch in OUR clock: time = (now - epoch) / 1000, held at 0 before the
    // epoch, so fixtures the host synced animate in step. Runtime only. update()'s
    // dt is then the change in that time since the last frame (not our crystal's
    // frame period), so effects that integrate (phase += dt * speed) stay in step
    // too, through the bridge's drift-correcting epoch nudges (synced-show.md).
    lm_fx_clock((int64_t)now, dt_ms, &fx_time_s, &dt_s);
    // TODO(hw): arm an esp_timer/systimer one-shot here for a frame-relative
    // wall-time deadline that calls lm_fx_set_deadline(true); the VM already
    // polls that flag and unwinds to a timeout branch. lm_fx_update clears the
    // flag at the start of each frame. The instruction budget is the primary
    // guard and is fully effective without the timer.
    // A debugger step (paused engine) renders at the step's exact time / dt.
    fx_dbg_step = lm_fxdbg_step(&fx_time_s, &dt_s);
    // Shade the mapped LEDs; with no map stored, the LEDs Hardware Setup configured, laid
    // out as a straight line (unmapped_layout.h): a freshly wired strip runs effects
    // before it is mapped instead of staying dark.
    const uint32_t map_n = lm_map_len();
    uint32_t n = unmapped_shade_count(map_n, total_cfg, g_led_cap);
    const bool unmapped = map_n == 0;
    if (n > 0) xmit_len = n;  // drive exactly the shaded LEDs
    uint32_t this_seq = fx_frame++;
    // Video frames scheduled for a present time (SetTexture.present_at_ms) land
    // in the texture now, at a frame boundary, before update()/shade() read it.
    if (tex_mutex != nullptr) xSemaphoreTake(tex_mutex, portMAX_DELAY);
    lm_tex_present(now);
    if (tex_mutex != nullptr) xSemaphoreGive(tex_mutex);
    bool ft_due = false;
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
    tr_frame_start(this_seq);
#endif
#if defined(LM_NETSTACK)
    // Control input that arrived since the last frame (OSC: newest value per address; the
    // WS live channel's mailbox), applied at the frame boundary before update() reads the
    // uniforms. Outside the cycle span below: it is input handling, not the effect's
    // compute, and it runs mailbox code the effect never touches (cold in the flash cache).
    osc_drain_frame();
#endif
    // Modules feed the pool last, with values for when this frame will light (a tracker's
    // predicted pose): after the control input, right before update() reads it.
    modules_frame(n);
    // Cycle-counter span around update() (perf-monitoring.md: two CSR reads,
    // negligible against the per-frame float ops).
#if defined(CONFIG_IDF_TARGET_ESP32C6) && defined(LM_FX_CACHE_LOCK)
    fx_cache_lock_begin();
#endif
    // The record's phase sample: this frame's effect time at its render start.
    g_fx_sample_us = now_us;
    g_fx_sample_ms = (uint32_t)(fx_time_s * 1000.0f);
    uint32_t c_frame_start = esp_cpu_get_cycle_count();
    uint32_t c_update_start = c_frame_start;
    FrameHold hold(c_frame_start, kCpuHz);
    bool updated = lm_fx_update(fx_time_s, dt_s, this_seq, n);
    uint32_t c_update_end = esp_cpu_get_cycle_count();
    if (updated) {
      uint32_t id;
      float xyz[3];
      uint32_t shade_bad = 0;  // shades cancelled by the bounded-exec guard
      const uint32_t fx_gen = lm_fx_render_gen();
      // The whole per-LED shade loop is timed as one span (never per LED — that
      // would add a counter read to the hottest inner loop 256x/frame).
#if defined(LM_PDM)
      bool pdm_direct = false;  // leds[] already final this frame (the P4's PPA crossfade)
#endif
#if CONFIG_IDF_TARGET_ESP32P4
      // Both HP cores when the effect allows it (docs/design/p4-dual-core.md):
      // the worker on core 1 and this task take 16-LED chunks of [0, n) and shade
      // them exactly as the single-core loop below does. An EXPERIMENTAL PPA
      // crossfade frame (below) stays on this core.
      if (s_smp_worker != nullptr && lm_fx_xfade_ppa_alpha() < 0 && lm_fx_smp_begin() != 0) {
        shade_bad += smp_shade_frame(n, unmapped, &hold, fx_gen);
      } else {
      // The P4 shades 16 LEDs per call (the lane executor, bit-exact with
      // lm_fx_shade): batches of consecutive placed LEDs; with a map stored, an LED it
      // has no entry for ends the batch and goes black, exactly as the per-LED loop below.
      // LM_PDM: the shaded colour goes to the 16-bit frame (g_hp) through the 16-bit gamma
      // LUT, dithered to leds[] below, as in the per-LED loop.
      // EXPERIMENTAL (SetCrossfade.ppa_blend): a crossfade between two rendering
      // decks shades each deck into its own frame buffer and blends the frame on
      // the PPA (p4_ppa_xfade; NOT bit-exact, see docs/design/p4-pie-simd.md §5).
      P4Xfade xf;
      bool ppa_xf = p4_ppa_xfade_begin(n, &xf);
      uint32_t i0 = 0;
      bool limit = false;  // an LED ran into the step limit
      while (i0 < n) {
        // Not in a PPA crossfade: its buffers belong to the frame.
        const uint32_t c_now = esp_cpu_get_cycle_count();
        const uint32_t batch = ppa_xf ? 16 : hold.batch(16, limit);
        if (!ppa_xf && hold.due(c_now) && !frame_pause(&hold, fx_gen)) break;
        float bxyz[16 * 3];
        uint8_t brgb[16 * 3];
        // Mapped LEDs at their positions; with no map stored, the straight-line default
        // (unmapped_layout.h), as in the per-LED loop.
        uint32_t m = unmapped_gather_batch(
            i0, n, batch, unmapped, [&id](uint32_t i, float *p) { return lm_map_led(i, &id, p); }, bxyz);
        if (m == 0) {
          if (ppa_xf) xf.flags[i0] = P4Xfade::kUnmapped;
          // No map entry. The PPA crossfade writes leds[] itself, not the 16-bit frame.
          if (ppa_xf) leds[i0] = Rgb::Black;
          else p4_dark_led(i0);
          i0++;
          continue;
        }
        if (ppa_xf) {
          uint32_t ok = lm_fx_shade_batch_decks(i0, m, bxyz, xf.a + 3 * i0, xf.b + 3 * i0);
          for (uint32_t j = 0; j < m; j++) xf.flags[i0 + j] = ((ok >> j) & 1) | (((ok >> (16 + j)) & 1) << 1);
          i0 += m;
          continue;
        }
        uint32_t ok = lm_fx_shade_batch(i0, m, bxyz, brgb);
        limit |= ok >> 31;
        m -= (ok >> 16) & 31;  // ended early, at an LED the step limit stopped
        for (uint32_t j = 0; j < m; j++) {
#ifdef LM_FXDG
          if (ok & (1u << j)) fxdg_hash(&brgb[3 * j], 3);
          else fxdg_hash((const uint8_t *)"\xee", 1);
#endif
          if (ok & (1u << j)) {
            p4_put_led(i0 + j, &brgb[3 * j]);
          } else {
            shade_bad++;  // cancelled: keep the LED's previous colour
          }
        }
        i0 += m;
      }
      if (ppa_xf) shade_bad += p4_ppa_xfade_finish(n, &xf, leds);
#if defined(LM_PDM)
      // The PPA crossfade wrote leds[] (8-bit, colour-corrected) itself: this frame goes out
      // undithered, and there is no 16-bit frame to hold (below).
      pdm_direct = ppa_xf;
#endif
      }
#ifdef LM_FXDG
      if (g_fxdg_phase >= 0 && g_fxdg_phase < 6) {
        uint32_t tb, db;
        memcpy(&tb, &fx_time_s, 4);
        memcpy(&db, &dt_s, 4);
        Log().printf("[fxdg] f=%u t=%08x dt=%08x n=%u h=%08x cyc=%u ppa=%u/%u\n", (unsigned)this_seq,
                     (unsigned)tb, (unsigned)db, (unsigned)n, (unsigned)g_fxdg_h,
                     (unsigned)(esp_cpu_get_cycle_count() - c_update_end), (unsigned)g_fxdg_ppa_off,
                     (unsigned)g_fxdg_ppa_max);
      }
#endif
      (void)rgb;
      (void)xyz;
#else
      (void)id;
      (void)xyz;
      shade_bad += shade_leds(n, unmapped, &hold, fx_gen);
#endif  // CONFIG_IDF_TARGET_ESP32P4
#if defined(LM_PDM)
      // The 16-bit frame to the 8-bit output, dithered (pdm.h); kept for the still,
      // dim frames that only re-dither it.
      if (pdm_direct) {
        g_hp_len = 0;  // nothing to hold still: the next frame shades again
      } else {
        pdm::quantize(g_hp, g_pdm_err, reinterpret_cast<uint8_t *>(leds), (size_t)n * 3, g_scale_q16,
                      pdm_frame_min_frac());
        g_hp_len = n;
      }
#endif
      // Blank only the TRANSMITTED tail [n, xmit_len); LEDs past xmit_len are
      // never pushed (exact-count transmit), so blanking to kMaxLeds is dead
      // work — and at kMaxLeds=1024 it dominated the cheapest effect's frame.
      for (uint32_t i = n; i < xmit_len; i++) leds[i] = Rgb::Black;
#if CONFIG_IDF_TARGET_ESP32P4
      if (hold.by_led()) {  // a loop in the effect; never a usual one
        static uint32_t by_led = 0;
        Log().printf("[fx] LED by LED: frames=%lu\n", (unsigned long)++by_led);
      }
#endif
      // Rate-limited interpreter diagnostic (~1 Hz): update outcome + how many
      // LEDs the bounded-exec guard cancelled this frame. Cheap; helps see if an
      // effect is tripping the instruction budget / wall-time deadline.
      static uint32_t fx_log_ms = 0;
      // An effect the guard stops gets one event per load.
      static uint32_t cut_gen = 0;
      if (shade_bad != 0 && cut_gen != fx_gen + 1) {
        cut_gen = fx_gen + 1;
        if (lm_incident_capture) lm_incident_capture(lm_incident::kEffectCut, "effect", (int32_t)shade_bad, 0);
      }
      if (now - fx_log_ms >= 1000) {
        fx_log_ms = now;
        static const char *kOc[] = {"ok", "budget", "timeout", "fault"};
        uint32_t oc = lm_fx_last_update_outcome();
        Log().printf("[fx] t=%.2f frame=%u update=%s shade_cancelled=%u/%u\n",
                     fx_time_s, this_seq, kOc[oc <= 3 ? oc : 0], shade_bad, n);
        ft_due = true;  // the cadence line goes out after the timed span (below)
      }
    } else {
      // Effect active but no deck loaded (shouldn't happen): hold the last frame.
    }
    {
      uint32_t c_frame_end = esp_cpu_get_cycle_count() - hold.paused_c();
#if defined(CONFIG_IDF_TARGET_ESP32C6) && defined(LM_FX_CACHE_LOCK)
      fx_cache_lock_end(c_frame_end - c_frame_start);
#endif
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
      tr_frame_end(this_seq);
      g_tr_staged_seq = this_seq;
#endif
      // Wrap-safe deltas (the cycle counter is free-running 32-bit; unsigned
      // subtraction handles the ~27 s wrap at 160 MHz for one frame's span).
      perf_seq = this_seq;
      perf_update_c = c_update_end - c_update_start;
      perf_shade_c = c_frame_end - c_update_end;   // shade + buffer writeout
      perf_frame_c = c_frame_end - c_frame_start;  // update + shade (excl show)
      paused_us = hold.paused_us();
      if (ft_due) {
        // Cadence telemetry (the HITL wifi_cadence gate), OUTSIDE the timed span so
        // fx_bench's frame cycles are unchanged: render-start and wire-out-start
        // interval count:min/mean/max (µs) over the window, the largest effect time
        // step (ms), the live rate, and the render sleeps (ms) the window used.
        // Then (#1424) the autoscaler's measured rate next to its rung, the effect reloads
        // since boot (each puts the rung back to 30), loopTask stalls since boot (>= 100 ms /
        // >= 500 ms) and this window's longest loop gap (ms).
        {
          uint32_t rung = 0, ach = 0, lag = 0, rl = 0;
          lm_fps_telemetry(&rung, &ach, &lag, &rl);
          g_tm.latch(esp_timer_get_time(), rung, ach, lag != 0, rl);
        }
        const lm_tm::Window &tw = g_tm.last();
        const lm_tm::Totals tt = g_tm.totals();
        Log().printf("[ft] r%u:%u/%u/%u w%u:%u/%u/%u dt%u fps=%u sl=%u-%u ach=%u rl=%u st=%u/%u lp=%u\n",
                     (unsigned)tw.frames, (unsigned)tw.iv_min_us, (unsigned)tw.iv_mean_us,
                     (unsigned)tw.iv_max_us,
                     (unsigned)g_cad_wire.n, (unsigned)g_cad_wire.min_us,
                     (unsigned)g_cad_wire.mean(), (unsigned)g_cad_wire.max_us,
                     (unsigned)g_fx_dt_max_ms, (unsigned)lm_fps_current_fps(),
                     (unsigned)(g_fx_delay_min == 0xffffffffu ? 0 : g_fx_delay_min),
                     (unsigned)g_fx_delay_max, (unsigned)tw.achieved_fps, (unsigned)tt.reloads,
                     (unsigned)tt.stalls, (unsigned)tt.stalls_long, (unsigned)tw.loop_max_ms);
#if CONFIG_IDF_TARGET_ESP32P4
        // Every 10 s: how many frames used both cores (docs/design/p4-dual-core.md).
        static uint32_t smp_log_n = 0;
        if (++smp_log_n % 10 == 0) {
          char sl[160];
          size_t k = lm_fx_smp(-1, sl, sizeof sl - 1);
          sl[k] = 0;
          Log().printf("[smp] %s\n", sl);
        }
#endif
        if (g_xf_hold_us != 0) {
          // The crossfade hold this window: the two decks' compute it paced for.
          Log().printf("[xf] hold_us=%u held=%d\n", (unsigned)g_xf_hold_us, (int)lm_fps_held());
          g_xf_hold_us = 0;
        }
        if (tw.late != 0) {
          const LateWhy &lw = s_late_why;
          Log().printf("[late] n=%u max=%u ago_ms=%u why: tail_us=%u lock_us=%u sleep_ms=%u wake_us=%d wait_us=%u pre_us=%u\n",
                       (unsigned)tw.late, (unsigned)tw.late_max_us,
                       (unsigned)((esp_timer_get_time() - tw.late_at_us) / 1000), (unsigned)lw.tail_us,
                       (unsigned)lw.lock_us, (unsigned)lw.sleep_ms, (int)lw.wake_us, (unsigned)lw.wait_us,
                       (unsigned)lw.pre_us);
        }
        s_late_why = LateWhy{};
        if (g_rsv_frames != 0) {
          // The reserve's frames this window (D-460): the rung they ran at is fps= above.
          Log().printf("[rsv] frames=%u entered=%u\n", (unsigned)g_rsv_frames,
                       (unsigned)g_rsv_entries);
          g_rsv_frames = 0;
          g_rsv_entries = 0;
        }
        g_fx_delay_min = 0xffffffffu;
        g_fx_delay_max = 0;
        g_cad_wire.clear();
        g_fx_dt_max_ms = 0;
      }
      perf_led_count = n;
      fx_frame_rendered = true;
    }
    show = true;
    was_active = true;
    last_shown_frame = 0xffffffff;
    // next_delay_ms comes from the autoscaler below (period − measured work), once
    // the transmit span is known, so the frame INTERVAL tracks the target FPS.
  } else {
    // Idle: blank once after activity, then a dim heartbeat on LED 0.
#if defined(LM_PDM)
    g_hp_len = 0;
#endif
    if (was_active) {
      fill_rgb(leds, g_led_cap, Rgb::Black);
      show = true;
      was_active = false;
    } else {
      uint32_t t = millis();
      if (t - last_beat > kStaticPollMs) {
        last_beat = t;
        // Triangle-wave "breath" (was FastLED sin8; a smooth idle indicator on
        // LED 0). phase 0..255 -> 0..254 triangle -> dim 8..15.
        uint8_t phase = (uint8_t)(t / 8);
        uint8_t tri = phase < 128 ? (uint8_t)(phase * 2) : (uint8_t)((255 - phase) * 2);
        uint8_t breath = (uint8_t)(8 + 7 * tri / 255);
        leds[0] = Rgb(0, 0, breath);
        show = true;
      }
    }
  }
  // Improv Identify blink (D-259): replace this frame's OUTPUT with the blink on
  // every port for min(the port's buffer share, the 60 fps wire length). Whatever
  // branch ran above still ran (an effect's update()/shade() keep its animation
  // going), so the show resumes where it would have been. One black frame over the
  // same span ends it, so LEDs past the show's own length don't stay lit.
  if (g_rhythm_open && fx_frame_rendered && !s_strip_owned) {
    const uint8_t w = lm_rhythm::glow_at((uint32_t)millis());
    leds[0] = Rgb(w, w, w);
  }
#if defined(LM_MESH_DEVKEY)
  if (static bool s_first = true; s_first && show) {
    s_first = false;
    Log().printf("[boot] first light at %u ms\n", (unsigned)millis());
  }
#endif
  s_identify.wake_ms = 0;  // read again at the frame pacing below
  if (g_identify_start_ms != 0) {
    identify_blink_frame();
    const IdentifyFrame &idf = s_identify;
    if (idf.len > 0) {
      direct_split = true;
      direct0 = idf.len;
      direct1 = idf.np == 2 ? idf.len : 0;
      use_frame_order = false;  // grey/black read the same in any wire order
      show = true;
    }
    if (idf.done) {
      was_active = true;              // idle: blank again next frame
      last_shown_frame = 0xffffffff;  // a static pattern repaints
    }
  }
#if defined(LM_PDM)
  if (!fx_frame_rendered && !pdm_frame) s_fx_last_ms = 0;  // the next effect frame starts fresh
#else
  if (!fx_frame_rendered) s_fx_last_ms = 0;  // the next effect frame starts fresh
#endif
  g_render_in_frame = false;
  xSemaphoreGive(player_mutex);

  // Hand the frame to the async transmit task (see led_show_async): the render
  // task returns immediately and computes the next frame while this one clocks
  // out on the RMT/DMA engine. `show_c` is the transmit span the task measured
  // for the PREVIOUS frame — the two now overlap, so the effective frame period
  // is max(frame_c, show_c), not their sum.
  uint32_t show_c = 0;
  uint32_t wire_leds = 0;  // the longest channel: both clock out in parallel
  if (show) {
    // Split the active range across the channels at the channel-0 boundary. With
    // channel 1 unconfigured (ch1_len == 0) this is count0 = xmit_len, count1 = 0
    // — i.e. single-channel, byte-identical to before.
    // With network channels, the strips take only their own LEDs; the rest of
    // the frame is the network channels'.
    uint32_t strip_len = xmit_len;
    if (net_total > 0 && strip_len > ch0_len + ch1_len) strip_len = ch0_len + ch1_len;
    uint32_t split = ch1_len > 0 ? ch0_len : strip_len;
    uint32_t count0 = strip_len < split ? strip_len : split;
    uint32_t count1 = strip_len > split ? (strip_len - split) : 0;
    if (count1 > ch1_len) count1 = ch1_len;
    if (direct_split) {
      count0 = direct0;
      count1 = direct1;
    }
    // (The transmit buffer is sized at boot for twice the longest configured
    // channel, so an effect frame always goes out as one parallel frame: the
    // longer channel is the wire time — see led_store_begin.)
    wire_leds = count0 > count1 ? count0 : count1;
#if defined(LM_PDM)
    g_pdm_longest = wire_leds;
#endif
    led_show_async(fx_frame_rendered, count0, count1, use_frame_order ? frame_order : nullptr);
#if defined(LM_NETOUT)
    // The same frame to the network channels. The counting probe (direct_split)
    // drives a strip only: the network channels go black while it runs.
    // Each network channel's committed wire order, or the probe's own on the
    // probed channel.
    uint8_t net_perms[NET_OUTPUT_CHANNELS][3];
    for (int i = 0; i < NET_OUTPUT_CHANNELS; i++) {
      if (lm_hw_color_order_perm((uint32_t)(2 + i), net_perms[i]) != 0) {
        net_perms[i][0] = 0, net_perms[i][1] = 1, net_perms[i][2] = 2;
      }
    }
    if (net_probe) {
      const uint32_t nch = lm_counting_channel() - 2;
      if (nch < NET_OUTPUT_CHANNELS) memcpy(net_perms[nch], net_probe_perm, 3);
    }
#if defined(LM_PDM)
    // Network outputs take real frames, not every re-dither of a still one (that
    // would flood the receivers at the strip's maximum rate).
    if (!pdm_frame)
#endif
    net_output_submit(reinterpret_cast<const uint8_t *>(leds), ch0_len + ch1_len, net_counts,
                      net_perms, direct_split ? 0 : xmit_len);
#endif
    if (fx_frame_rendered) show_c = g_show_us * (kCpuHz / 1000000u);
  }

  // An effect frame: feed its cost to the framerate autoscaler (FUG-82) for the
  // next sleep, and — only while a perf mode is active — push the Tier-0 sample
  // into the perf ring (drained by the phone via get_perf_report).
  if (fx_dbg_step) {
    // A debugger step isn't a show frame: keep it out of the autoscaler / perf
    // ring and come straight back for the next step (or the hold).
    next_delay_ms = 1;
  } else if (fx_frame_rendered) {
    // Render and transmit OVERLAP (async show), so the frame-rate limiter is
    // whichever is longer, not their sum. perf_frame_c already spans BOTH decks'
    // update + shade and the crossfade blend (lm_fx_update / lm_fx_shade drive
    // every rendering deck), so a two-deck show is costed as one frame.
    uint32_t period_c = perf_frame_c > show_c ? perf_frame_c : show_c;
    // The pacing cost is WALL time since this frame started (update + shade + staging,
    // incl. any wait for the previous transmit and any preemption) or the transmit
    // span, whichever is longer: sleep = period − that lands the next frame start one
    // period after this one, whatever else the core did meanwhile. (CPU-cycle spans
    // miss the waits, so frame starts drifted with background load.)
    int64_t fx_elapsed_us = esp_timer_get_time() - s_fx_frame_start_us;
    uint32_t show_us = g_show_us;
    uint32_t elapsed_us = wall_span_us(s_fx_frame_start_us, s_fx_frame_start_us + fx_elapsed_us);
    // A long frame's pauses were sleep, not work: they come off the sleep below instead.
    const uint32_t work_us = elapsed_us > paused_us ? elapsed_us - paused_us : 0;
    uint32_t cost_us = work_us > show_us ? work_us : show_us;
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    // Sleep = target period − work (≥ the controller's minimum yield), so frame
    // starts land one period apart. An effect that can't hold the floor / pinned
    // rate is never parked: it runs as fast as it can, and after an overrunning
    // frame the sleep is the bounded-duty-cycle slice (≥ 4 ms, ≥ 20% of the wall
    // clock) so loopTask (netstack + control), the IMU sampler and TLS stay serviced.
    // With the strip: its wire floor (28.8 us per LED of the longest channel +
    // the latch) caps the ladder at what the wire can carry, and its length
    // lowers the autoscaler floor past 512 LEDs (a steady slower rung).
    //
    // The frame's render COMPUTE (update + shade + blend) buys the network its
    // guaranteed share: every frame sleeps >= 25% of it (render <= 80% of the
    // CPU), and a rung that can't hold compute + share steps down (lm_fps_on_frame).
    // The netstack loop runs one priority below render and only gets these sleeps:
    // with just the 1-3 ms a near-budget frame left of its period, a NEW client's
    // TLS handshake, DHCP and the Wi-Fi join starved (1.12.3 field: players stayed
    // unreachable under such an effect, at every boot too since it persists).
    //
    // The reserve (D-460): while below-render work with a deadline is waiting on those sleeps
    // (lm_bg_work_begin open >= kReserveAfterUs: a new client's TLS handshake, which its
    // client times out), render takes at most half of the CPU and the effect moves AT ONCE
    // to the rung that keeps that (lm_fps_set_reserve: a steady lower rate, on the mesh grid's
    // rungs while the time base is aligned), and back once the work is done. Time-slicing
    // with that work instead made late, uneven frames (M6 r7/r8: 20-24 frames of 16-25 ms at
    // every app connect under an 80 fps effect).
    uint32_t cpu_us = perf_frame_c / (kCpuHz / 1000000u);
    {
      const int64_t now_us = esp_timer_get_time();
      if (__atomic_load_n(&g_bg_depth, __ATOMIC_ACQUIRE) != 0 &&
          (uint32_t)now_us - g_bg_since_us >= kReserveAfterUs) {
        s_reserve_until_us = now_us + kReserveHoldUs;
      }
      const bool want = now_us < s_reserve_until_us;
#if defined(LM_NETSTACK)
      const uint32_t grid_us = g_tb_align ? kMeshGridUs : 0;
#else
      const uint32_t grid_us = 0;
#endif
      lm_fps_set_reserve(want, grid_us);
    }
    // The crossfade hold (D-692): file this frame's compute under the decks that shaded
    // it and, while both do (or a queued glide starts within two periods), hold the rung
    // that their measured compute fits, so no two-deck frame runs late.
    {
      const uint32_t fps_now = lm_fps_current_fps();
      const uint32_t hold_us = lm_fx_xf_frame(cpu_us, fps_now ? 2000u / fps_now : 0u);
      if (hold_us != 0) g_xf_hold_us = hold_us;
    }
    next_delay_ms = lm_fps_on_frame(cost_us, cpu_us, wire_leds, perf_led_count);
    // (After lm_fps_on_frame: the share is at the duty that frame took effect at.)
    uint32_t share_ms = lm_longframe::sleep_after(lm_fps_net_share_ms(cpu_us), paused_us);
    next_delay_ms = lm_longframe::sleep_after(next_delay_ms, paused_us);
    if (lm_fps_reserved()) {
      g_rsv_frames++;
      if (!s_rsv_was) g_rsv_entries++;
      s_rsv_was = true;
    } else {
      s_rsv_was = false;
    }
    {
      // The autoscaler picked the rung (and, for a frame that overran its period, the
      // bounded-duty-cycle sleep). Within the period, sleep to the next frame START:
      // period − the wall time this frame has already taken — but never less than the
      // network's share of this frame's compute. The transmit overlaps the next frame's
      // render (the next stage waits for it), so it shortens nothing here.
      uint32_t period_us = lm_fps_budget_cycles() / (kCpuHz / 1000000u);
      if (cost_us <= period_us && fx_elapsed_us >= 0 && (uint64_t)fx_elapsed_us < period_us) {
        uint32_t want_us = period_us - (uint32_t)fx_elapsed_us;
#if defined(LM_NETSTACK)
        // On the mesh's time base: steer the next start onto the grid (mesh M4).
        int64_t adj = pace_adjust_us(s_fx_frame_start_us + period_us, period_us);
        want_us = (int64_t)want_us > adj ? (uint32_t)((int64_t)want_us - adj) : 0;
#endif
        next_delay_ms = (want_us + 500) / 1000;
        if (next_delay_ms < share_ms) next_delay_ms = share_ms;
        // Taken again when the sleep begins (long_frame.h sleep_left).
        s_next_start_us = s_fx_frame_start_us + fx_elapsed_us + want_us;
        s_sleep_floor_ms = share_ms;
      }
    }
#if defined(LM_PDM)
    g_fx_cpu_us = cpu_us;
    // Dim, and the effect fits the dither period: keep animating, at the strip's
    // maximum rate, so the dithering is fast enough to read as a steady level.
    if (pdm::brightness(g_scale_q16) < pdm::kHi && pdm::effect_fits(cpu_us, wire_leds)) {
      const uint32_t pdm_ms = (pdm::frame_period_us(wire_leds) + 999) / 1000;
      if (next_delay_ms > pdm_ms) next_delay_ms = pdm_ms;
    }
#endif
    if (next_delay_ms < g_fx_delay_min) g_fx_delay_min = next_delay_ms;
    if (next_delay_ms > g_fx_delay_max) g_fx_delay_max = next_delay_ms;
    if (perf_on) {
      // Overrun = missed the LIVE target's budget (cpu_hz / current_fps).
      bool overran = period_c > lm_fps_budget_cycles();
      lm_perf_set_heap(esp_get_free_heap_size(), esp_get_minimum_free_heap_size(),
                       heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT));
      lm_perf_push(perf_seq, perf_update_c, perf_shade_c, perf_frame_c, show_c,
                   perf_led_count, overran);
    }
    // The mesh doesn't look at another channel right before a timed change (§18.5).
    constexpr uint32_t kCloseMs = 2500;
    g_lm_change_close.store(lm_sched_wake_ms((int64_t)millis(), kCloseMs) < kCloseMs, std::memory_order_relaxed);
    xSemaphoreGive(player_mutex);
  }
  // Wake for the blink's next on/off edge (an idle board otherwise sleeps 100 ms).
  if (s_identify.wake_ms != 0 && s_identify.wake_ms < next_delay_ms) next_delay_ms = s_identify.wake_ms;
  // ...and for a scheduled change (a shared effect load at its apply time): an idle lamp
  // otherwise took it on its next 100 ms poll, and the mesh's lamps started up to a poll
  // apart (HITL mesh_sync_fight: 56 ms). A rendering lamp's frames are already on the grid.
  if (!fx_frame_rendered) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    next_delay_ms = lm_sched_wake_ms((int64_t)millis(), next_delay_ms);
    xSemaphoreGive(player_mutex);
  }
  return next_delay_ms;
}

// -- Native OSC input (FUG-121) ----------------------------------------------
// A UDP listener that maps OSC messages onto the active effect's live uniforms,
// so a DAW / VJ tool (TouchDesigner, Ableton, TouchOSC, …) can drive uniforms in
// real time with no host bridge. All the parsing / name→slot resolution lives in
// the Rust core (//firmware/osc, via lm_osc_ingest); this task just owns the
// socket. Address convention: `/uniform` (scalar), `/uniform/x|y|z|w` (vector
// component), or `/slotN` when the effect advertises no manifest.
static constexpr uint16_t kOscPort = 9000;
static constexpr uint32_t kOscTaskStack = 4096;  // recv buffer is static, not here
static constexpr size_t kOscRxCap = 1472;        // one Ethernet-MTU UDP payload

#if !defined(LM_NETSTACK)
static void osc_task(void *) {
  int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (sock < 0) {
    Log().printf("[osc] socket() failed (errno=%d); OSC input disabled\n", errno);
    vTaskDelete(nullptr);
    return;
  }
  sockaddr_in addr = {};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);
  addr.sin_port = htons(kOscPort);
  if (bind(sock, reinterpret_cast<sockaddr *>(&addr), sizeof addr) < 0) {
    Log().printf("[osc] bind(:%u) failed (errno=%d); OSC input disabled\n", kOscPort, errno);
    close(sock);
    vTaskDelete(nullptr);
    return;
  }
  Log().printf("[osc] listening for OSC on udp/%u\n", kOscPort);

  // Static so the datagram buffer stays off this task's modest stack.
  static uint8_t rx[kOscRxCap];
  for (;;) {
    ssize_t n = recvfrom(sock, rx, sizeof rx, 0, nullptr, nullptr);
    if (n <= 0) {
      if (n < 0) vTaskDelay(pdMS_TO_TICKS(10));  // transient error → brief back-off
      continue;
    }
    // Apply under player_mutex: lm_osc_ingest mutates the uniforms the render
    // task reads. It's cheap (parse + a table scan, resolution was done once at
    // effect load), so the frame path is barely contended.
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    lm_osc_ingest(rx, static_cast<size_t>(n));
    xSemaphoreGive(player_mutex);
  }
}
#else
// Netstack build: no sockets or task — the heapless stack's UDP receive path hands every
// datagram for udp/9000 to lm_netstack_osc_rx (netstack_transport.cpp), on the network
// task. It is only STASHED (lm_osc_post: parse + latest value per address, no VM work);
// the render task applies what's waiting at the next frame boundary (osc_drain_frame), so
// a controller sending faster than the device renders never builds a queue
// (docs/design/live-control.md). The two meet in a short critical section.
// The mailbox itself (~730 B) is heap-allocated on the FIRST datagram, not static:
// static RAM comes straight out of the boot heap that sizes the LED buffers
// (led_store_begin -> board.max_leds), so OSC must not cost a byte until it is used.
static portMUX_TYPE g_osc_mux = portMUX_INITIALIZER_UNLOCKED;

void lm_netstack_osc_rx(const uint8_t *data, size_t len) {
  if (len == 0 || len > kOscRxCap) return;
  for (int i = 0; i < g_n_modules; i++) {
    if (g_modules[i]->osc && g_modules[i]->osc(data, len)) return;  // a module's own address
  }
  if (!lm_osc_mailbox_bound()) {  // only this (network) task binds it
    const size_t bytes = lm_osc_mailbox_bytes();
    void *mem = heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!mem) return;  // heap exhausted right now: drop this datagram, retry on the next
    taskENTER_CRITICAL(&g_osc_mux);
    const bool bound = lm_osc_mailbox_bind(static_cast<uint8_t *>(mem));
    taskEXIT_CRITICAL(&g_osc_mux);
    if (!bound) {
      free(mem);
      return;
    }
    Log().printf("[osc] first datagram on udp/%u (mailbox %u B)\n", kOscPort, (unsigned)bytes);
  }
#if defined(LM_CTRL_TRACE)
  // The budget probe's counter: "/probe\0\0" ",f\0\0" <float32 BE>, one message per datagram.
  TrRx *e = nullptr;
  if (len == 16 && memcmp(data, "/probe\0\0,f\0\0", 12) == 0 && (e = tr_rx_new(2)) != nullptr) {
    uint32_t b = (uint32_t)data[12] << 24 | (uint32_t)data[13] << 16 | (uint32_t)data[14] << 8 |
                 data[15];
    float v;
    memcpy(&v, &b, 4);
    e->idx = (uint32_t)v;
    e->len = (uint16_t)len;
    e->empty_us = g_ns_rx_stamps.l3_empty_us;
    e->reap_us = g_ns_rx_stamps.l3_reap_us;
    e->enter_us = tr_now();
  }
#endif
  taskENTER_CRITICAL(&g_osc_mux);
  lm_osc_post(data, len);
  taskEXIT_CRITICAL(&g_osc_mux);
#if defined(LM_CTRL_TRACE)
  if (e) e->handled_us = tr_now();
#endif
}

// Set (under g_osc_mux) when lm_live_post stashed a move; the frame boundary only calls
// into the mailbox then, so an idle knob costs every frame one flag test, not a call into
// cold mailbox code. (A stale true — the locked path or an effect load already emptied the
// mailbox — costs one empty drain.)
static bool g_live_waiting = false;

static void osc_drain_frame() {
  taskENTER_CRITICAL(&g_osc_mux);
  lm_osc_drain();
  if (g_live_waiting) {
    g_live_waiting = false;
    lm_live_drain();  // the WS live channel's moves (lm_live_post), same boundary
  }
  taskEXIT_CRITICAL(&g_osc_mux);
}

static bool live_post(const uint8_t *in, size_t len) {
  taskENTER_CRITICAL(&g_osc_mux);
  uint32_t seq = lm_live_post(in, len);
  if (seq != 0) g_live_waiting = true;
  taskEXIT_CRITICAL(&g_osc_mux);
  return seq != 0;
}
#endif

// The render task: forever, render one frame then sleep until the next is due.
// Dedicated LED transmit task (higher priority than render). Sleeps until the
// render task kicks it, pushes the staged frame via the WS2812 driver (blocks THIS
// task while the encoder streams the bits by interrupt, YIELDING the single core
// back to the render task for the whole ~7.7 ms transmit), then signals
// completion. Owns the RMT channel from one task.
static void xmit_task(void *) {
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    // A staged GPIO reconfigure (set_hardware_config) runs HERE — this task owns
    // the RMT channels, so recreating them can't race an in-flight push. Consume
    // the request before the frame it precedes.
    if (g_hw_reconfig_req) {
      int ng0 = g_hw_req_gpio0, ng1 = g_hw_req_gpio1;
      g_hw_reconfig_req = false;
      const bool ok = ws2812_reconfigure(ng0, ng1);
      if (ok) {
        g_hw_gpio0 = ng0;
        g_hw_gpio1 = ng1;
      }
      g_hw_reconfig_done_gpio0 = ng0;
      g_hw_reconfig_done_gpio1 = ng1;
      g_hw_reconfig_result = ok ? 1 : -1;  // logged by loop(), see the global's note
    }
    int64_t t0 = g_show_timed ? esp_timer_get_time() : 0;
    if (g_show_timed) {  // an effect frame: its wire-out start feeds the cadence stats
      int64_t w = esp_timer_get_time();
      if (g_wire_last_us != 0) g_cad_wire.add(w - g_wire_last_us);
      g_wire_last_us = w;
    } else {
      g_wire_last_us = 0;
    }
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
    const uint32_t tr_seq = g_tr_staged_seq;
    if (g_show_timed) tr_xmit(tr_seq, false);
#endif
    const int64_t staged_start_us = g_staged_start_us;
    ws2812_send();
    if (g_show_timed) g_show_us = wall_span_us(t0, esp_timer_get_time());
    if (g_show_timed && staged_start_us != 0) {
      // The frame's last bit is out; it shows once the line has been low for the latch.
      const int64_t lit = esp_timer_get_time() + kLatchUs;
      taskENTER_CRITICAL(&g_lit_mux);
      g_lit_start_us = staged_start_us;
      g_lit_us = lit;
      taskEXIT_CRITICAL(&g_lit_mux);
    }
#if defined(LM_NETSTACK) && defined(LM_CTRL_TRACE)
    if (g_show_timed) tr_xmit(tr_seq, true);
#endif
    xSemaphoreGive(xmit_done);
  }
}

// Hand the just-rendered `leds` frame to the transmit task without blocking the
// render task on the strip write. Waits only for the PREVIOUS push to finish
// (instant once rendering out-runs the transmit), stages the frame into the
// driver (its transmit buffer is the snapshot), and
// kicks the higher-priority transmit task — which preempts, starts the DMA, and
// yields straight back so the render task can compute the next frame in parallel.
static void led_show_async(bool timed, uint32_t count0, uint32_t count1,
                           const uint8_t *order_override) {
  uint32_t total = count0 + count1;
  if (total > g_led_cap) {  // clamp defensively; render never exceeds the cap
    if (count0 > g_led_cap) count0 = g_led_cap;
    count1 = count1 > g_led_cap - count0 ? g_led_cap - count0 : count1;
    total = count0 + count1;
  }
  if (xmit_task_handle == nullptr) {
    // Pre-task fallback (setup, before the transmit task exists): synchronous.
    ws2812_show(reinterpret_cast<const uint8_t *>(leds), count0, count1, order_override);
    return;
  }
  xSemaphoreTake(xmit_done, portMAX_DELAY);  // previous transmit fully drained
  // Snapshot only the active LEDs: staging encodes them (with the per-channel
  // lengths + probe order) into the driver's transmit buffer under the same
  // xmit_done gate, so the transmit task sends a consistent frame and render can
  // overwrite `leds` immediately.
  ws2812_stage(reinterpret_cast<const uint8_t *>(leds), count0, count1, order_override);
  g_show_timed = timed;
  g_staged_start_us = timed ? s_fx_frame_start_us : 0;
  xTaskNotifyGive(xmit_task_handle);
}


#if CONFIG_IDF_TARGET_ESP32P4
// The P4's task watchdog. The SDK's only watches CPU0's idle task, so a deadlock
// or a spin on core 1 left the lamp dark and off the network until someone
// power-cycled it (PixieLamp2, 2026-12-04). The render task (and the tracker,
// tracker_service.cpp) subscribe, so a frame loop stuck for kTaskWdtMs panics
// and reboots (PANIC_PRINT_REBOOT; boot logs reset_reason TASK_WDT). 15 s, not the
// SDK's 5: render waits on player_mutex behind a long dispatch (a map decode)
// and must not reboot for that.
static constexpr uint32_t kTaskWdtMs = 15000;
static void task_wdt_setup() {
  const esp_task_wdt_config_t c = {.timeout_ms = kTaskWdtMs, .idle_core_mask = 1u << 0, .trigger_panic = true};
  const esp_err_t e = esp_task_wdt_reconfigure(&c);
  Log().printf("[wdt] task watchdog %u ms (render, tracker): %s\n", (unsigned)kTaskWdtMs, esp_err_to_name(e));
}
#endif

#if defined(CONFIG_IDF_TARGET_ESP32C6) && defined(LM_FX_CACHE_LOCK)
// The lock's register sequence and policy live in cache_lock.h (host-tested). Only the
// whole-cache invalidate is a ROM call, the one ESP-IDF itself uses on the C6
// (cache_ll_invalidate_all -> Cache_Invalidate_ICache_All).
extern "C" void Cache_Invalidate_ICache_All(void);
extern "C" char _text_start[], _etext[], _flash_rodata_start[], _rodata_end[];
struct FxlMmio {
  static volatile uint32_t *at(uint32_t off) {
    return (volatile uint32_t *)(lm_cache_lock::kExtmemBase + off);
  }
  uint32_t read(uint32_t off) { return *at(off); }
  void write(uint32_t off, uint32_t v) { *at(off) = v; }
};
// Every flash line of the image, text and rodata: only the resident ones get (un)locked, so
// after an invalidate + one frame this is exactly that frame's working set.
static int fx_cache_lock_all(bool unlock) {
  FxlMmio r;
  return lm_cache_lock::lock_range(r, (uint32_t)_text_start, (uint32_t)_etext, unlock) |
         lm_cache_lock::lock_range(r, (uint32_t)_flash_rodata_start, (uint32_t)_rodata_end,
                                   unlock);
}
static lm_cache_lock::Prober s_fxl;
static void fx_cache_lock_do(lm_cache_lock::Prober::Action a) {
  using P = lm_cache_lock::Prober;
  if (a == P::kUnlock || a == P::kUnlockInvalidate) fx_cache_lock_all(true);
  if (a == P::kUnlockInvalidate) Cache_Invalidate_ICache_All();
  if (a == P::kLock) fx_cache_lock_all(false);
}
// The relock frame runs above every other task, so what it leaves resident (and the lock
// keeps) is the frame's own lines, not whatever a preempting task touched in between. While a
// wss client is connected the loop task runs AT render's priority and the two round-robin
// every tick; a relock frame that shared the CPU with a netstack pass locked the netstack's
// lines and lost some of the frame's, and the probe kept it (l <= u: 153-159 k cycles
// against 131 k). That lock dropped frames in long littlefs writes: flash_render_netstack
// failed in half of the CI attempts on main (trains 1225-363..365), on every board, never
// with the good lock (docs/design/flash-auto-suspend.md, "Layout-independent lock"). The
// boost lasts one frame per render generation (about 1.3 ms); interrupts still run.
static UBaseType_t s_fxl_prio = 0;
static bool s_fxl_boosted = false;
static void fx_cache_lock_begin() {
  // A cut's retry waits out littlefs writes, and a heavy effect retries only when its worst
  // lock still fits the current rung's frame period (cache_lock.h). Under the player_mutex,
  // like the render telemetry's budget above.
  s_fxl.set_context(g_fs_writer_on, lm_fps_budget_cycles());
  const lm_cache_lock::Prober::Action a = s_fxl.begin(lm_fx_render_gen());
  if (a == lm_cache_lock::Prober::kUnlockInvalidate && s_fxl.boost_relock() && !s_fxl_boosted) {
    s_fxl_prio = uxTaskPriorityGet(nullptr);
    vTaskPrioritySet(nullptr, configMAX_PRIORITIES - 1);
    s_fxl_boosted = true;
  }
  const int64_t t0 = esp_timer_get_time();
  fx_cache_lock_do(a);
  if (a != lm_cache_lock::Prober::kNone) s_ro_lock_us += (uint32_t)(esp_timer_get_time() - t0);
}
static void fx_cache_lock_end(uint32_t c) {
  lm_cache_lock::Prober::Verdict v;
  const lm_cache_lock::Prober::Action a = s_fxl.end(c, &v);
  const int64_t t0 = esp_timer_get_time();
  fx_cache_lock_do(a);
  if (a != lm_cache_lock::Prober::kNone) s_ro_lock_us += (uint32_t)(esp_timer_get_time() - t0);
  if (s_fxl_boosted) {
    s_fxl_boosted = false;
    vTaskPrioritySet(nullptr, s_fxl_prio);
  }
  if (v.decided) {
    // keep = enough relocks agreed; keep-last = the last try, faster than unlocked but unconfirmed.
    // A kept lock's later recheck: u= is what it ran at, l= the new lock (cache_lock.h).
    if (v.recheck) {
      Log().printf("[cachelock] gen=%u recheck-%s u=%u l=%u r=%u rechecks=%u repaired=%u\n", (unsigned)s_fxl.gen(),
                   v.repaired ? "repaired" : v.keep ? "ok" : "again", (unsigned)s_fxl.ref(), (unsigned)s_fxl.l(),
                   (unsigned)s_fxl.r(), (unsigned)s_fxl.rechecks(), (unsigned)s_fxl.repaired());
      return;
    }
    Log().printf(
        "[cachelock] gen=%u %s u=%u l=%u best=%u r=%u try=%u kept=%u rejected=%u redone=%u reprobed=%u cut=%u retries=%u unquiet=%u\n",
        (unsigned)s_fxl.gen(),
        v.keep ? (v.agreed ? "keep" : "keep-last") : v.retry ? "retry" : v.cut ? "cut" : "reject",
        (unsigned)s_fxl.u(), (unsigned)s_fxl.l(), (unsigned)s_fxl.best(), (unsigned)s_fxl.r(),
        (unsigned)s_fxl.tries(), (unsigned)s_fxl.kept(), (unsigned)s_fxl.rejected(), (unsigned)s_fxl.redone(),
        (unsigned)s_fxl.reprobed(), (unsigned)s_fxl.cut(),
        (unsigned)s_fxl.retries(), (unsigned)s_fxl.unquiet());
  }
}
#endif

// A planned restart (restart_quiesce.h): the render task parks between frames.
static volatile bool g_render_quiesce = false, g_render_parked = false;

static void render_task(void *) {
#if CONFIG_IDF_TARGET_ESP32P4
  esp_task_wdt_add(nullptr);
#endif
  for (;;) {
#if CONFIG_IDF_TARGET_ESP32P4
    esp_task_wdt_reset();
#endif
    if (g_render_quiesce) {
      g_render_parked = true;
      for (;;) {
#if CONFIG_IDF_TARGET_ESP32P4
        esp_task_wdt_reset();
#endif
        vTaskDelay(pdMS_TO_TICKS(100));
      }
    }
    s_next_start_us = 0;
    uint32_t delay_ms = render_once();
    if (s_next_start_us != 0) {
      delay_ms = lm_longframe::sleep_left(delay_ms, s_sleep_floor_ms, s_next_start_us - esp_timer_get_time());
    }
    s_ro_end_us = esp_timer_get_time();
    s_ro_sleep_ms = delay_ms;
    g_render_ticks = g_render_ticks + 1;
#if defined(LM_NETSTACK)
    // The heapless netstack runs on the LOWER-priority Arduino loopTask. Under a
    // FULL-perf benchmark render_once() returns 0 (run flat out to measure), and a
    // vTaskDelay(0) at this higher priority never cedes the CPU to loopTask — so the
    // netstack gets zero time to service RX/ACK/retransmit and the control connection
    // drops mid-sweep. Cede at least one tick each frame so the network keeps flowing.
    // (The vendor build serves the network from separate IDF tasks, so it needn't.)
    if (delay_ms == 0) {
      vTaskDelay(1);
      continue;
    }
#endif
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
  }
}

#if defined(LM_NETOUT)
#include "firmware/player_app/eth_p4.h"
#endif
// Stop the DMA users before a planned restart, in order, each with a bounded wait
// (restart_quiesce.h has why). Called on the loop task.
static int s_quiet_eth_rc = -1;  // esp_eth_stop's result (-1: no Ethernet / not asked)

static void quiesce_for_restart() {
  using lm_restart_quiesce::Step;
  static const Step kSteps[] = {
      {"render", [] { g_render_quiesce = true; }, [] { return (bool)g_render_parked; }, 300},
      // The last push's DMA: taking the transmit task's done gate means it is idle (and,
      // kept taken, it stays idle: the render task is parked).
      {"led", nullptr, [] { return xmit_done == nullptr || xSemaphoreTake(xmit_done, 0) == pdTRUE; }, 200},
#if defined(LM_NETOUT)
      {"ddp", net_output_quiesce_ask, net_output_parked, 100},
      {"eth", [] { s_quiet_eth_rc = eth_p4_stop_for_restart(); }, nullptr, 0},
#endif
  };
  constexpr int kN = sizeof kSteps / sizeof kSteps[0];
  const auto r = lm_restart_quiesce::run(
      kSteps, kN, [] { return (uint32_t)millis(); }, [](uint32_t ms) { vTaskDelay(pdMS_TO_TICKS(ms ? ms : 1)); });
  Log().printf("[restart] quiet in %u ms (render %u, led %u, ddp %u, eth %u rc=%d)%s\n",
               (unsigned)r.total_ms, (unsigned)r.step_ms[0], (unsigned)r.step_ms[1], (unsigned)r.step_ms[2],
               (unsigned)r.step_ms[3], s_quiet_eth_rc, r.timed_out ? " TIMED OUT" : "");
  if (r.timed_out) {
    for (int i = 0; i < kN; i++)
      if (r.timed_out & (1u << i)) Log().printf("[restart] %s did not stop in %u ms\n", kSteps[i].name, (unsigned)kSteps[i].budget_ms);
  }
  // Let these lines reach the console before the restart (they are the evidence the DMA
  // users stopped; the device log's keep ring has them across the restart too): the drain
  // task empties the ring, then sends its last chunk. At most 70 ms.
  for (int i = 0; i < 20 && !Log().ring_empty(); i++) delay(3);
  delay(10);
}

extern "C" void lm_planned_restart_prepare(void) {
  flush_fx_sel_save(true);  // queued: the shutdown handler drains the writer (fs_wq_on_restart)
  quiesce_for_restart();
  netstack_prepare_restart();
}

extern "C" void lm_planned_restart(void) {
  lm_planned_restart_prepare();
  delay(50);  // let the log drain and the goodbye go out
  esp_restart();
}

// -- perf: unsolicited PerfReport push ----------------------------------------
// While a perf mode is active with interval_ms > 0, the phone asked us to push
// a rolled-up report every interval_ms rather than poll. Built + drained on the
// loop task (never the render task — the render loop only fills the ring, no
// network work), coalesced by the interval like the effect-selection save timer.
// Shipped over the plain ws:81 socket (directly writable from loop()); the
// wss:443 path is httpd-owned and has no async push handle here, so a phone on
// wss falls back to polling get_perf_report. TODO(hw): validate the push cadence
// on-device and, if wss push is wanted, stash the httpd req/fd for async send.
static void emit_perf_report_if_due() {
  // Plain word reads (written by the loop task's own set_perf dispatch): no lock. This
  // runs every loop pass, and a blocking take here parked loopTask for the rest of every
  // render frame — the RX ring went unpolled for a whole frame (docs/design/live-control.md
  // "Measuring the budget": ~50 ms of every control message's latency under a heavy effect).
  uint32_t mode = lm_perf_mode();
  uint32_t interval = lm_perf_interval_ms();
  if (mode == 0 || interval == 0) return;  // OFF or poll-only
#if defined(LM_NETSTACK)
  if (!netstack_ws_open()) return;  // push over the active TLS/WS
#else
  if (ws_state != WsState::kOpen) return;  // only the plain ws:81 push path
#endif

  static uint32_t last_push = 0;
  uint32_t nowm = millis();
  if (nowm - last_push < interval) return;
  // Try-lock, never a wait: a render frame in progress just defers the push to a later
  // loop pass (the interval clock only restarts once it went out).
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  last_push = nowm;
  int32_t n = lm_perf_build_report(tx, sizeof tx);
  xSemaphoreGive(player_mutex);
#if defined(LM_NETSTACK)
  if (n > 0) netstack_ws_send(tx, (size_t)n);
#else
  if (n > 0) ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
#endif
}

// -- FX debugger lease (fxdbg.rs) ----------------------------------------------
// A paused engine auto-resumes when its client goes away: with no session open,
// the pause lapses a few seconds after the last debugger message (the hold lease
// covers every other case), so a fixture never stays frozen.
static void poll_fx_debugger() {
#if defined(LM_NETSTACK)
  bool open = netstack_ws_open();
#else
  bool open = ws_state == WsState::kOpen;
#endif
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_fxdbg_poll(millis(), open);
  xSemaphoreGive(player_mutex);
}

// -- Lamp power (power_ffi.rs, docs/design/lamp-power.md) -----------------------
// Every loop pass: watch the toggle trigger (a driver's export, e.g. the touch
// driver's touch_tap), load a transition effect the machine asked for (replay its
// stored frame onto deck B), apply HITL pull simulations, persist the config /
// the settled state, and push power_state to the sessions that asked for it.
static uint32_t g_power_cfg_gen = 0;
static int g_power_saved = -1;  // the pw_on value in NVS (-1 = unknown)

// Push the power_state built in tx (n bytes) to the subscribed sessions. Outside
// the player mutex: a full send window must never stall the render task.
static void power_push_all(int32_t n) {
  if (n <= 0) return;
#if defined(LM_NETSTACK)
  if (lm_power_subscribed(LM_KIOSK_SRC_WSS) && netstack_ws_open()) netstack_ws_send(tx, (size_t)n);
#else
  if (lm_power_subscribed(LM_KIOSK_SRC_WSS) && ws_state == WsState::kOpen) {
    ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
  }
#endif
  if (lm_power_subscribed(LM_KIOSK_SRC_BLE) && improv_ble_central_connected()) {
    player_ble_push(tx, (size_t)n);
  }
}

// -- Wall clock (clock_ffi.rs, docs/design/wall-clock.md) -------------------------------
// The carried time survives a soft reset (OTA, panic, watchdog, restart) in RTC no-init
// RAM (D-568); a power loss clears it (the CRC never matches random RAM).
// Kept across an OTA-loader stay (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt).
__attribute__((section(".rtc_noinit.lm_kept.3_clock"))) static uint8_t g_clock_carry[LM_CLOCK_CARRY_BYTES];

static void clock_log_status() {
  char line[240];
  if (lm_clock_status_line(reinterpret_cast<uint8_t *>(line), sizeof line) > 0) Log().printf("%s\n", line);
}

// Why this boot happened, as proto LastReset (welcome.last_reset): the app tells the owner
// "this lamp restarted N min ago because it crashed" when it reconnects.
static uint32_t last_reset_reason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return 1;
    case ESP_RST_SW: return 2;
    case ESP_RST_PANIC: return 3;
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return 4;
    case ESP_RST_BROWNOUT: return 5;
    case ESP_RST_EXT:
    case ESP_RST_USB:
    case ESP_RST_JTAG: return 6;
    case ESP_RST_DEEPSLEEP: return 7;
    default: return 0;
  }
}

static void clock_begin() {
  esp_reset_reason_t rr = esp_reset_reason();
  const bool soft = rr == ESP_RST_SW || rr == ESP_RST_PANIC || rr == ESP_RST_INT_WDT ||
                    rr == ESP_RST_TASK_WDT || rr == ESP_RST_WDT || rr == ESP_RST_DEEPSLEEP;
  uint8_t rec[LM_CLOCK_TZ_RECORD_MAX];
  size_t n = prefs.getBytesLength("clk_tz");
  n = n > 0 && n <= sizeof rec ? prefs.getBytes("clk_tz", rec, n) : 0;
  const bool restored = lm_clock_boot(g_clock_carry, soft, n ? rec : nullptr, n);
  // The owner's network-time settings (D-561; the defaults when none were saved).
  uint8_t nrec[LM_SNTP_CONFIG_RECORD_MAX];
  size_t nn = prefs.getBytesLength("clk_ntp");
  nn = nn > 0 && nn <= sizeof nrec ? prefs.getBytes("clk_ntp", nrec, nn) : 0;
  if (nn) lm_sntp_boot(nrec, nn);
  Log().printf("[clock] boot %s reset: time %s\n", soft ? "soft" : "cold",
               restored ? "carried over" : "not set");
  clock_log_status();
}

// The netstack reaches the SNTP client through WEAK references (the OTA loader and the P4's
// front end link none), and a weak reference never pulls an archive member in: these strong
// ones make the player link it.
extern "C" {
size_t lm_sntp_poll(int64_t, uint8_t *, size_t, uint8_t *, uint16_t *, uint16_t *);
bool lm_sntp_rx(int64_t, uint32_t, bool, const uint8_t *, uint16_t, uint16_t, const uint8_t *, size_t);
void lm_sntp_net(const uint8_t *, const uint8_t *, const uint8_t *, const uint8_t *, size_t,
                 const uint8_t *, size_t, int64_t);
void lm_sntp_net_down(void);
void lm_sntp_seed(uint32_t);
uint16_t lm_sntp_port(void);
bool lm_sntp_stamping(void);
void lm_sntp_note_frame(int64_t, uint32_t);
bool lm_sntp_take_round(void);
}
__attribute__((used)) static const void *const kSntpLink[] = {
    reinterpret_cast<const void *>(&lm_sntp_poll),     reinterpret_cast<const void *>(&lm_sntp_rx),
    reinterpret_cast<const void *>(&lm_sntp_net),      reinterpret_cast<const void *>(&lm_sntp_net_down),
    reinterpret_cast<const void *>(&lm_sntp_seed),     reinterpret_cast<const void *>(&lm_sntp_port),
    reinterpret_cast<const void *>(&lm_sntp_stamping), reinterpret_cast<const void *>(&lm_sntp_note_frame),
    reinterpret_cast<const void *>(&lm_sntp_take_round),
};

#if defined(LM_LINK) && __has_include(<esp_sntp.h>)
// -- Network time on the P4 (D-561): IDF lwIP's esp_sntp on the Ethernet netif -----------
// The netstack C6 runs its own client (sntp_ffi.rs); the P4's Ethernet has lwIP, so it uses
// esp_sntp with the same owner settings (override, else the DHCP-offered servers, else
// pool.ntp.org). esp_sntp sets the system time from lwIP's task; its callback only flags
// it, and the loop task offers gettimeofday() to the wall clock (Source::Sntp). A P4 + C6
// lamp without Ethernet takes its time from the app and the bridge.
#include <esp_sntp.h>
#include <sys/time.h>

#include "firmware/player_app/eth_p4.h"
#define LM_P4_SNTP 1
static volatile bool s_p4_sntp_synced = false;
static void p4_sntp_cb(struct timeval *) { s_p4_sntp_synced = true; }

static void poll_p4_sntp() {
  static uint32_t gen_seen = 0xffffffffu;
  static bool running = false;
  static char names[2][65];
  bool en = false, dhcp = false;
  char s0[65], s1[65];
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  const uint32_t gen = lm_sntp_config_get(&en, &dhcp, 0, s0, sizeof s0);
  lm_sntp_config_get(&en, &dhcp, 1, s1, sizeof s1);
  xSemaphoreGive(player_mutex);
  const bool want = en && eth_p4_ready();
  if (gen != gen_seen || want != running) {
    if (running) esp_sntp_stop();
    running = false;
    gen_seen = gen;
    if (want) {
      memcpy(names[0], s0, sizeof s0);
      memcpy(names[1], s1, sizeof s1);
      const bool override_set = names[0][0] || names[1][0];
      esp_sntp_setoperatingmode(ESP_SNTP_OPMODE_POLL);
      esp_sntp_servermode_dhcp(dhcp && !override_set);
      esp_sntp_setservername(0, names[0][0] ? names[0] : (names[1][0] ? names[1] : "pool.ntp.org"));
      if (names[0][0] && names[1][0]) esp_sntp_setservername(1, names[1]);
      sntp_set_time_sync_notification_cb(p4_sntp_cb);
      esp_sntp_init();
      running = true;
      Log().printf("[sntp] p4 esp_sntp started server=%s dhcp=%u\n", esp_sntp_getservername(0), dhcp);
    }
  }
  if (s_p4_sntp_synced) {
    s_p4_sntp_synced = false;
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    const int64_t mono = esp_timer_get_time();
    const int64_t unix_us = (int64_t)tv.tv_sec * 1000000 + tv.tv_usec;
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    // lwIP's SNTP gives no error bound: 50 ms covers an internet server's round trip.
    const uint8_t r = lm_clock_offer_sntp(unix_us, mono, 50000);
    xSemaphoreGive(player_mutex);
    Log().printf("[sntp] p4 esp_sntp synced unix=%lld offer=%u\n", (long long)(unix_us / 1000000), r);
  }
}
#endif
// Schedules (sched_ffi.rs): the rules from /lfs/sched.pb and the location from NVS.
static void schedule_begin() {
  uint8_t loc[LM_SCHED_LOC_RECORD];
  const bool have_loc = prefs.getBytesLength("clk_loc") == sizeof loc &&
                        prefs.getBytes("clk_loc", loc, sizeof loc) == sizeof loc;
  size_t flen = 0;
  uint8_t *file = fs_ok ? sched_read_file(&flen) : nullptr;
  const uint32_t n = lm_sched_boot(file, flen, have_loc ? loc : nullptr, have_loc ? sizeof loc : 0);
  free(file);
  Log().printf("[sched] boot: %u rules, location %s\n", (unsigned)n, have_loc ? "set" : "none");
  // Scenes (scene_ffi.rs): this member's own entries and the scene shown last.
  size_t slen = 0;
  uint8_t *scenes = fs_ok ? scene_read_file(&slen) : nullptr;
  if (scenes != nullptr && slen > 0) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    const bool room = lm_scene_boot(scenes, slen);
    const uint32_t need = lm_scene_take_no_room();
    xSemaphoreGive(player_mutex);
    if (!room) Log().printf("[scene] boot: no room for the scene state (%u B): scenes unavailable until a store or cue\n", (unsigned)need);
  }
  free(scenes);
}

// Every loop pass: fire due rules (their actions queue for a frame boundary), stage what
// needs flash (the rules file for a trigger's name, a stored effect's record) here on the
// loop task with the mutex released, and log. A busy render frame defers it (try-lock).
static void poll_schedule_();
static void poll_schedule() {
  if (safe_start_active()) return;  // the rules are loaded (an edit keeps them) and don't fire
  const uint32_t g0 = lm_fx_render_gen();
  g_load_ctx = lm_tm::kLoadSchedule;
  poll_schedule_();
  g_load_ctx = lm_tm::kLoadApp;
  g_tm.note_load(lm_tm::kLoadSchedule, g0, lm_fx_render_gen(), esp_timer_get_time());
}
static void poll_schedule_() {
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  const int64_t now = (int64_t)millis();
  uint32_t bits = lm_sched_tick(now);
  xSemaphoreGive(player_mutex);
  if (bits & LM_SCHED_TICK_NEED_FILE) {
    // Nothing under the mutex reads flash (PR-41): lm_sched_resolve / lm_sched_effect_slot
    // look the effect up in the store's record headers, read here first (fs_prefetch), and
    // every littlefs read of this path runs below render.
    const uint32_t prio = lm_prio_below_render();
    size_t flen = 0;
    uint8_t *file = fs_ok ? sched_read_file(&flen) : nullptr;
    fs_prefetch_fxs();
    for (int guard = 0; guard < 4; guard++) {
      uint8_t id[64];
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      int32_t k = lm_sched_resolve(file, flen, id, sizeof id);
      int32_t slot = k > 0 ? lm_sched_effect_slot(id, (size_t)k) : -1;
      xSemaphoreGive(player_mutex);
      if (k <= 0) break;
      // The stored effect's record, read with the mutex released (as load_stored_effect).
      uint8_t *rec = nullptr;
      size_t rn = 0;
      if (slot >= 0) {
        char path[48];
        snprintf(path, sizeof path, "%s/fxs.%d", kFsBase, (int)slot);
        FILE *f = fs_open(path, "rb");
        if (f != nullptr) {
          fseek(f, 0, SEEK_END);
          long size = ftell(f);
          fseek(f, 0, SEEK_SET);
          rec = size > 0 && (size_t)size <= kRxCap ? static_cast<uint8_t *>(malloc((size_t)size)) : nullptr;
          rn = rec ? fread(rec, 1, (size_t)size, f) : 0;
          fclose(f);
          if (rec != nullptr && rn != (size_t)size) {
            free(rec);
            rec = nullptr;
          }
        }
      }
      size_t off = 0, plen = 0;
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      lm_sched_load(rec, rn, &off, &plen);
      xSemaphoreGive(player_mutex);
      if (plen > 0) {
        fs_persist_effect(rec + off, plen);  // a deck-A load is the boot effect
      }
      free(rec);
    }
    fs_prefetch_drop();
    free(file);
    lm_prio_restore(prio);
    bits |= LM_SCHED_TICK_LOG;
  }
  if (bits & LM_SCHED_TICK_LOC_CHANGED) {
    uint8_t loc[LM_SCHED_LOC_RECORD];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    size_t n = lm_sched_loc_record(loc);
    xSemaphoreGive(player_mutex);
    if (n > 0) {
      prefs.putBytes("clk_loc", loc, n);
    } else {
      prefs.remove("clk_loc");
    }
  }
  if (bits & LM_SCHED_TICK_LOG) {
    for (int i = 0; i < 6; i++) {
      char line[160];
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      size_t n = lm_sched_status_line((int64_t)millis(), reinterpret_cast<uint8_t *>(line), sizeof line);
      xSemaphoreGive(player_mutex);
      if (n == 0) break;
      Log().printf("%s\n", line);
    }
  }
}

// Loops (loop_ffi.rs): index /lfs/loop.<n>, then the run record (a run resumes in sync).
static void loop_begin() {
  if (!fs_ok) return;
  int n = 0;
  for (int i = 0; i < LM_LOOP_MAX; i++) {
    size_t len = 0;
    uint8_t *file = loop_read_file(i, &len);
    if (file == nullptr) break;
    lm_loop_boot_slot((uint32_t)i, len ? file : nullptr, len);
    n += len > 0;
    free(file);
  }
  uint8_t rec[LM_LOOP_RECORD_LEN];
  size_t rn = 0;
  FILE *f = fs_open(kLoopRunPath, "rb");
  if (f != nullptr) {
    rn = fread(rec, 1, sizeof rec, f);
    fclose(f);
  }
  const bool run = lm_loop_boot_run(rec, rn);
  Log().printf("[loop] boot: %d loops%s\n", n, run ? ", resuming a run" : "");
}

static void loop_push_all(int32_t n) {
  if (n <= 0) return;
#if defined(LM_NETSTACK)
  if (lm_loop_subscribed(LM_KIOSK_SRC_WSS) && netstack_ws_open()) netstack_ws_send(tx, (size_t)n);
#else
  if (lm_loop_subscribed(LM_KIOSK_SRC_WSS) && ws_state == WsState::kOpen) ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
#endif
  if (lm_loop_subscribed(LM_KIOSK_SRC_BLE) && improv_ble_central_connected()) player_ble_push(tx, (size_t)n);
}

// Every loop pass: plan the loop (a boundary is staged 2 s ahead), and for a staged one
// read the loop file, the entry's stored effect and its keypoint here with the mutex
// released (below render), loading it onto the hidden deck; the crossfade starts on the
// boundary's frame. A busy render frame defers it (try-lock).
__attribute__((noinline)) static void poll_loop_();
__attribute__((noinline)) static void poll_loop() {
  if (safe_start_active()) return;
  const uint32_t g0 = lm_fx_render_gen();
  g_load_ctx = lm_tm::kLoadLoop;
  poll_loop_();
  g_load_ctx = lm_tm::kLoadApp;
  g_tm.note_load(lm_tm::kLoadLoop, g0, lm_fx_render_gen(), esp_timer_get_time());
}
__attribute__((noinline)) static void poll_loop_() {
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  const int64_t now = (int64_t)millis();
#if defined(LM_NETSTACK)
  uint32_t bits = lm_loop_tick(now, netstack_ws_open(), improv_ble_central_connected());
#else
  uint32_t bits = lm_loop_tick(now, ws_state == WsState::kOpen, improv_ble_central_connected());
#endif
  const int32_t fslot = (bits & LM_LOOP_TICK_NEED_FILE) ? lm_loop_file_slot() : -1;
  xSemaphoreGive(player_mutex);
  if (fs_ok && (bits & LM_LOOP_TICK_NEED_FILE)) {
    const uint32_t prio = lm_prio_below_render();
    size_t flen = 0;
    uint8_t *file = loop_read_file(fslot, &flen);
    fs_prefetch_fxs();
    static uint8_t id[64];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    lm_loop_start(file, flen, (int64_t)millis());
    const int32_t k = lm_loop_resolve(file, flen, id, sizeof id);
    const int32_t slot = k > 0 ? lm_sched_effect_slot(id, (size_t)k) : -1;
    xSemaphoreGive(player_mutex);
    if (k > 0) {
      uint8_t *rec = nullptr;
      size_t rn = 0;
      if (slot >= 0) {
        char path[48];
        snprintf(path, sizeof path, "%s/fxs.%d", kFsBase, (int)slot);
        FILE *f = fs_open(path, "rb");
        if (f != nullptr) {
          fseek(f, 0, SEEK_END);
          long size = ftell(f);
          fseek(f, 0, SEEK_SET);
          rec = size > 0 && (size_t)size <= kRxCap ? static_cast<uint8_t *>(malloc((size_t)size)) : nullptr;
          rn = rec ? fread(rec, 1, (size_t)size, f) : 0;
          fclose(f);
          if (rec != nullptr && rn != (size_t)size) {
            free(rec);
            rec = nullptr;
          }
        }
      }
      static uint8_t kp[96];
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      const int32_t kn = lm_loop_load(rec, rn, file, flen, kp, sizeof kp);
      xSemaphoreGive(player_mutex);
      free(rec);
      fs_prefetch_drop();
      if (kn >= 0) {
        if (kn > 0) fs_prefetch(kp, (size_t)kn);  // the keypoint's files (it takes the mutex)
        xSemaphoreTake(player_mutex, portMAX_DELAY);
        lm_loop_finish(file, flen, kn > 0 ? kp : nullptr, kn > 0 ? (size_t)kn : 0);
        xSemaphoreGive(player_mutex);
        fs_prefetch_drop();
      }
    } else {
      fs_prefetch_drop();
    }
    free(file);
    lm_prio_restore(prio);
    bits |= LM_LOOP_TICK_LOG;
  }
  if (bits & LM_LOOP_TICK_RECORD) {
    uint8_t rec[LM_LOOP_RECORD_LEN];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    const size_t n = lm_loop_run_record(rec);
    xSemaphoreGive(player_mutex);
    if (fs_ok) {
      const uint32_t prio = lm_prio_below_render();
      if (n > 0) fs_write_file(kLoopRunPath, rec, n);  // a start / stop only, never per entry
      else remove(kLoopRunPath);
      lm_prio_restore(prio);
    }
  }
  if (bits & LM_LOOP_TICK_PUSH) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    const int32_t n = lm_loop_build_push(now, tx, sizeof tx);
    xSemaphoreGive(player_mutex);
    loop_push_all(n);
  }
  if (bits & LM_LOOP_TICK_LOG) {
    for (int i = 0; i < 6; i++) {
      static char line[128];
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      size_t n = lm_loop_status_line(reinterpret_cast<uint8_t *>(line), sizeof line);
      xSemaphoreGive(player_mutex);
      if (n == 0) break;
      Log().printf("%s\n", line);
    }
  }
}

// Every loop pass (try-lock: the handlers touch the same state under the mutex; a busy
// render frame just defers this to a later pass).
static void poll_clock() {
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  uint32_t bits = lm_clock_tick(g_clock_carry);
  uint8_t rec[LM_CLOCK_TZ_RECORD_MAX];
  size_t n = (bits & LM_CLOCK_TICK_TZ_CHANGED) ? lm_clock_tz_record(rec) : 0;
  uint8_t nrec[LM_SNTP_CONFIG_RECORD_MAX];
  size_t nn = (bits & LM_CLOCK_TICK_NTP_CHANGED) ? lm_sntp_config_record(nrec) : 0;
  char line[240];
  size_t ln = (bits & LM_CLOCK_TICK_STATUS)
                  ? lm_clock_status_line(reinterpret_cast<uint8_t *>(line), sizeof line)
                  : 0;
  // Start values for a staged load (set_uniforms{effect_id}) applied or dropped on a frame.
  char vline[120];
  size_t vn = lm_fx_values_line(reinterpret_cast<uint8_t *>(vline), sizeof vline);
  xSemaphoreGive(player_mutex);
  if (vn > 0) Log().printf("%s\n", vline);
  if (n > 0) prefs.putBytes("clk_tz", rec, n);  // only on a zone change (NVS wear levels it)
  if (nn > 0) prefs.putBytes("clk_ntp", nrec, nn);  // only on an owner change
  if (ln > 0) Log().printf("%s\n", line);
}

// A mesh invite held for a physical confirm (mesh_glue.h; netstack images only).
extern "C" uint32_t lm_mesh_invite_held() __attribute__((weak));
extern "C" uint32_t lm_mesh_confirm_touch() __attribute__((weak));

static void poll_power() {
  uint32_t now = millis();
#if defined(LM_NETSTACK)
  lm_power_tick(netstack_ws_open(), improv_ble_central_connected());
#else
  lm_power_tick(ws_state == WsState::kOpen, improv_ble_central_connected());
#endif
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;  // a busy frame: next pass
  // While an invite waits for a touch, the touch confirms it instead of toggling the lamp.
  lm_power_claim_tap(lm_mesh_invite_held && lm_mesh_invite_held() != 0);
  lm_power_poll_trigger(now);
  if (lm_power_take_claimed_tap() && lm_mesh_confirm_touch) lm_mesh_confirm_touch();
  const uint32_t load = lm_power_take_load();
  if (load != 0) {
    lm_power_set_loading(true);
    if (!safe_start_active()) fs_replay(load == 1 ? kPowerOnFxPath : kPowerOffFxPath);
    lm_power_set_loading(false);
    lm_power_effect_loaded(millis());
  }
  const uint32_t clear = lm_power_take_clear();
  int32_t sim_pin = -1;
  uint32_t sim_pull = 0;
  const bool sim = lm_power_take_sim(&sim_pin, &sim_pull);
  bool settled = false;
  const bool target = lm_power_target(&settled);
  const uint32_t gen = lm_power_cfg_gen();
  uint8_t rec[LM_POWER_RECORD_CAP];
  int32_t rn = gen != g_power_cfg_gen ? lm_power_cfg_record(rec, sizeof rec) : -1;
  int32_t push_n = 0;
  if (lm_power_push_due()) {
    push_n = lm_power_build_push(lm_power_subscribed(LM_KIOSK_SRC_WSS) ? LM_KIOSK_SRC_WSS
                                                                         : LM_KIOSK_SRC_BLE,
                                 now, tx, sizeof tx);
    lm_power_push_done();
  }
  xSemaphoreGive(player_mutex);
  power_push_all(push_n);

  if (clear & 1) remove(kPowerOnFxPath);
  if (clear & 2) remove(kPowerOffFxPath);
#if defined(LM_SENSORS)
  if (sim) sensor_gpio_sim(sim_pin, (int)sim_pull);
#else
  (void)sim;
#endif
  if (gen != g_power_cfg_gen) {
    g_power_cfg_gen = gen;
    if (rn > 0 && fs_ok) fs_write_file(kPowerCfgPath, rec, (size_t)rn);
  }
  // The settled state, once per change (NVS wear-levels; a burst of taps that
  // ends where it started writes nothing).
  if (settled && (int)target != g_power_saved) {
    g_power_saved = target ? 1 : 0;
    prefs.putUChar("pw_on", target ? 1 : 0);
    Log().printf("[power] %s\n", target ? "on" : "off");
  }
}

// Boot: the config, the last state and which transition effects are stored.
// Before the render task starts.
static void power_begin() {
  uint8_t rec[LM_POWER_RECORD_CAP];
  size_t n = 0;
  if (fs_ok) {
    FILE *f = fs_open(kPowerCfgPath, "rb");
    if (f != nullptr) {
      n = fread(rec, 1, sizeof rec, f);
      fclose(f);
    }
  }
  auto exists = [](const char *p) {
    FILE *f = fs_ok ? fs_open(p, "rb") : nullptr;
    if (f == nullptr) return false;
    fclose(f);
    return true;
  };
  int last = prefs.isKey("pw_on") ? (int)prefs.getUChar("pw_on", 1) : -1;
  bool on = lm_power_seed(n ? rec : nullptr, n, last, exists(kPowerOnFxPath), exists(kPowerOffFxPath));
  g_power_saved = last;
  g_power_cfg_gen = lm_power_cfg_gen();
  Log().printf("[power] boot %s (saved %d)\n", on ? "on (fade in)" : "off", last);
}

// -- Kiosk mode: idle revert + kiosk_status pushes (kiosk_ffi.rs) ---------------
// After idle_timeout_s without visitor activity, replay the attract snapshot through
// the same decode a boot takes (effect, then its uniforms), then park deck B, fade
// back to deck A and restore the snapshot's brightness. Pushes go to every open
// connection (the wss / ws session and the BLE central), each with its own unlock.
#if defined(LM_LINK)
// link_transport.cpp: the front end's open sessions as kiosk connections, and a push to one.
extern "C" uint32_t link_kiosk_conns(void);
extern "C" bool link_push_src(uint8_t src, const uint8_t *data, size_t len);
#endif

static void kiosk_push_all(uint32_t now) {
#if defined(LM_LINK)
  // Every open front-end session, each with its own unlock (LM_KIOSK_SRC_*).
  const uint32_t open = link_kiosk_conns();
  for (uint8_t src = LM_KIOSK_SRC_WSS; src <= LM_KIOSK_SRC_LINK3; src++) {
    if (!(open & (1u << src))) continue;
    int32_t n = lm_kiosk_build_push(src, now, tx, sizeof tx);
    if (n > 0) link_push_src(src, tx, (size_t)n);
  }
  lm_kiosk_push_done();
  return;
#endif
#if defined(LM_NETSTACK)
  if (netstack_ws_open()) {
    int32_t n = lm_kiosk_build_push(LM_KIOSK_SRC_WSS, now, tx, sizeof tx);
    if (n > 0) netstack_ws_send(tx, (size_t)n);
  }
#else
  if (ws_state == WsState::kOpen) {
    int32_t n = lm_kiosk_build_push(LM_KIOSK_SRC_WSS, now, tx, sizeof tx);
    if (n > 0) ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
  }
#endif
  if (improv_ble_central_connected()) {
    int32_t n = lm_kiosk_build_push(LM_KIOSK_SRC_BLE, now, tx, sizeof tx);
    if (n > 0) player_ble_push(tx, (size_t)n);
  }
  lm_kiosk_push_done();
}

// The attract snapshot's two frames read into the heap (outside the player mutex), for the
// crossfade back to it. False when there is none (or no heap).
static bool kiosk_read_attract(uint8_t **fx, size_t *fx_n, uint8_t **un, size_t *un_n) {
  *fx = *un = nullptr;
  *fx_n = *un_n = 0;
  if (!fs_ok) return false;
  const char *paths[2] = {kKioskFxPath, kKioskUnPath};
  uint8_t **bufs[2] = {fx, un};
  size_t *lens[2] = {fx_n, un_n};
  for (int i = 0; i < 2; i++) {
    FILE *f = fs_open(paths[i], "rb");
    if (f == nullptr) continue;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n > 0 && (size_t)n <= kRxCap) {
      uint8_t *b = static_cast<uint8_t *>(malloc((size_t)n));
      if (b != nullptr && fread(b, 1, (size_t)n, f) == (size_t)n) {
        *bufs[i] = b;
        *lens[i] = (size_t)n;
      } else {
        free(b);
      }
    }
    fclose(f);
  }
  return *fx != nullptr;
}

// The kiosk's return to the show (docs/design/kiosk-mode.md "Back to the show"): a crossfade
// onto the running loop's entry or the attract snapshot, never a cut; the visitor's own
// effect is unloaded once the fade is over (lm_kiosk_wipe_poll). After a visitor played the
// mesh group from here, the group fades back on the same frame (D-720).
static void kiosk_return(uint32_t now) {
  bool relay = false;
  int64_t due = lm_kiosk_revert_due((int64_t)now, &relay);
  const int32_t group = lm_kiosk_return_group();
  if (relay && group >= 0) {
    const int64_t at = lm_mesh_visitor_return((uint32_t)group, kKioskReturnLeadMs);
    if (at > due) due = at;
  }
  const uint32_t target = lm_kiosk_revert_target();
  uint8_t *fx = nullptr, *un = nullptr;
  size_t fx_n = 0, un_n = 0;
  if (target == LM_KIOSK_REVERT_ATTRACT) {
    const uint32_t prio = lm_prio_below_render();  // littlefs reads: below render
    kiosk_read_attract(&fx, &fx_n, &un, &un_n);
    lm_prio_restore(prio);
  }
  const char *how = "nothing to return to";
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  if (target == LM_KIOSK_REVERT_LOOP && lm_kiosk_revert_loop(due)) {
    how = "loop (faded)";
  } else if (target != LM_KIOSK_REVERT_NONE) {
    if (fx != nullptr && lm_kiosk_revert_attract(fx, fx_n, un, un_n, due)) {
      how = "attract show (faded)";
    } else {
      // No fade possible (a power transition holds deck B, no heap): the cut, as before.
      xSemaphoreGive(player_mutex);
      fs_replay(kKioskFxPath);
      fs_replay(kKioskUnPath);
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      lm_kiosk_apply_runtime();
      how = "attract show (cut)";
    }
  }
  xSemaphoreGive(player_mutex);
  free(fx);
  free(un);
  poll_after_message();  // the restored brightness
  lm_kiosk_reverted(now);
  Log().printf("[kiosk] back to the show: %s at=%lld relay=%d\n", how, (long long)due, relay ? 1 : 0);
}

// The way out of an old mesh (docs/design/mesh.md "The way out"): the same rhythm opens it. The
// app does the rest (MeshAdmin.leave / provision); nothing changes by itself.
extern "C" bool lm_mesh_way_out(uint32_t ms) __attribute__((weak));
// It is worth counting for: this lamp is (or on a P4: may be) in a mesh.
extern "C" bool lm_mesh_way_out_wanted() __attribute__((weak));
static bool g_way_out_used = false;  // since this start: the first light says so no more
// The event list is lost with the power, and the way out is six power-ons: the last use is
// kept in the settings too, and listed again after each of the next 20 power-ons.
extern "C" uint32_t lm_clock_wall_get(int64_t *unix_us, int64_t *at_us, int64_t *err_us, uint8_t *source);
static void way_out_event(uint64_t rec) {
  const uint8_t how = (uint8_t)(rec >> 32);
  char tag[12];
  snprintf(tag, sizeof tag, "%s:%s", how >> 4 == 1 ? "left" : "added", (how & 15) == LM_KIOSK_SRC_BLE ? "ble" : "wifi");
  if (lm_incident_capture) lm_incident_capture(lm_incident::kMeshWayOut, tag, (int32_t)(uint32_t)rec, how >> 4);
}
extern "C" void lm_mesh_way_out_used(uint8_t how) {
  g_way_out_used = true;
  if (how >> 4 == 0) return;
  int64_t unix_us = 0, at_us = 0, err_us = 0;
  uint8_t src = 0;
  const bool ok = lm_clock_wall_get(&unix_us, &at_us, &err_us, &src) && unix_us > 0;
  const uint64_t rec = (uint64_t)how << 32 | (uint32_t)(ok ? unix_us / 1000000 : 0);
  Log().printf("[way out] used: %s, connection %u\n", how >> 4 == 1 ? "left the mesh" : "added to a mesh", how & 15);
  way_out_event(rec);
  prefs.putULong64("way_out_ev", rec);
}
// At a start after the power was gone: list the last use again.
static void way_out_relist() {
  const uint64_t rec = prefs.getULong64("way_out_ev", 0);
  if (rec == 0) return;
  way_out_event(rec);
  const uint64_t next = rec + (1ull << 40);  // bits 40+: how often it was listed again
  if (next >> 40 < 20) prefs.putULong64("way_out_ev", next);
  else prefs.remove("way_out_ev");
}

// The way back in when the owner secret is lost: the lamp switched off and on in a set rhythm
// (power_rhythm_core.h) turns kiosk mode off, if its owner left that allowed. Everything else
// on the lamp stays. Until the switch-off that confirms it, it also holds the mesh's way out open.
static const char kRhythmKey[] = "pwr_rhythm";
static lm_rhythm::Rhythm g_rhythm;
static bool g_rhythm_blink = false;  // owed to the first call from loop()
static bool g_rhythm_tell = false;   // the mesh doesn't know yet that the way out is open
static bool way_out_wanted() { return !g_way_out_used && lm_mesh_way_out_wanted && lm_mesh_way_out_wanted(); }
#if defined(LM_NETSTACK) && !defined(LM_LINK)
static lm_rhythm::Handover g_rhythm_handover;
static TaskHandle_t g_rhythm_task = nullptr;
static bool rhythm_task_gone(uint32_t limit_ms);
#endif
static void rhythm_save(lm_rhythm::Act a, uint32_t now, bool starting) {
  const unsigned n = g_rhythm.count();
  const bool saved = prefs.putUChar(kRhythmKey, (uint8_t)n) == 1;
  Log().printf("[rhythm] power-on %u of %u at %u ms%s\n", n, (unsigned)lm_rhythm::kArmed, (unsigned)now,
               saved ? "" : ": could not be saved");
  if (a != lm_rhythm::Act::kOpen) return;
  if (starting) {
    g_rhythm_blink = true;
  } else {
    player_identify_start();
  }
}
// `starting`: setup() still waits for something and nothing is drawn yet, so a blink is kept for
// the first call from loop().
static void poll_power_rhythm(bool starting = false) {
  static bool s_begun = false;
#if defined(LM_NETSTACK) && !defined(LM_LINK)
  if (!rhythm_task_gone(0)) return;  // still writing the count: the detector is the task's
#endif
  const uint32_t now = millis();
  if (g_rhythm_blink && !starting) {
    g_rhythm_blink = false;
    player_identify_start();
  }
  if (!s_begun) {
    s_begun = true;
    static_assert(ESP_RST_POWERON == lm_rhythm::kRstPowerOn && ESP_RST_BROWNOUT == lm_rhythm::kRstBrownout);
    int rr = (int)esp_reset_reason();
#if defined(LM_MESH_DEVKEY)
    // Dev images only (console SAFE START <reason> [<n> <ms>]): this start counts as that reset,
    // and ends without warning after <ms>, n - 1 times.
    if (const uint32_t v = prefs.getUInt("pwr_sims", 0)) {
      const uint8_t sim = v & 0xff, left = (v >> 8) & 0xff;
      if (left > 1) {
        prefs.putUInt("pwr_sims", v - 0x100);
        static esp_timer_handle_t s_cut;
        const esp_timer_create_args_t args = {.callback = [](void *) { esp_rom_software_reset_system(); }, .arg = nullptr, .dispatch_method = ESP_TIMER_TASK, .name = "pwr_cut", .skip_unhandled_events = false};
        const uint32_t cut = v >> 16;
        if (esp_timer_create(&args, &s_cut) == ESP_OK) esp_timer_start_once(s_cut, cut > now ? (cut - now) * 1000ull : 1);
      } else {
        prefs.remove("pwr_sims");
      }
      Log().printf("[rhythm] simulated reset %u (really %d)\n", (unsigned)sim, rr);
      rr = sim;
    }
#endif
    g_rhythm.begin(rr, prefs.getUChar(kRhythmKey, 0));
    if (lm_rhythm::power_was_gone(rr)) way_out_relist();
  }
  using lm_rhythm::Act;
  const bool mesh = way_out_wanted();
  const Act a = g_rhythm.poll(now, mesh || lm_kiosk_power_unlock_on());
  g_rhythm_open = g_rhythm.open();
  if (a == Act::kOpen) g_rhythm_tell = mesh;
  if (g_rhythm_tell && (!g_rhythm_open || (!starting && lm_mesh_way_out && lm_mesh_way_out(lm_rhythm::kOpenMs - now)))) g_rhythm_tell = false;
  if (a == Act::kNone) return;
  if (a == Act::kSave || a == Act::kOpen) {
    rhythm_save(a, now, starting);
    return;
  }
  // The count goes first: one that can't be removed would turn a later kiosk off by itself.
  if (!prefs.remove(kRhythmKey) && prefs.isKey(kRhythmKey)) {
    Log().printf("[rhythm] the count could not be removed\n");
    return;
  }
  g_rhythm.cleared();
  if (a != Act::kConfirm || !lm_kiosk_power_unlock()) return;
  poll_kiosk_config();  // now: nobody may ever connect, and the next power cut would lock it again
  Log().printf("[rhythm] kiosk mode turned off\n");
  if (lm_incident_capture) lm_incident_capture(lm_incident::kKioskOff, "kiosk_off", 0, 0);
  if (starting) {
    g_rhythm_blink = true;
  } else {
    player_identify_start();
  }
}

#if defined(LM_LINK)
// netstack_setup() waits here for the front end (about 4 s, up to 15 s): a power-on counts after
// a second all the same.
extern "C" void lm_link_waiting(void) {
  if (safe_start_bare()) return;  // a bare start reads no settings (#2435)
  poll_power_rhythm(/*starting=*/true);
}
#elif defined(LM_NETSTACK)
// Elsewhere setup() is busy in one piece for up to 2.4 s (the first network scan), and the count
// must not wait for that. If this start may count, a task of its own does it after a second: only
// on a lamp in a mesh or with a lock the rhythm may take off, and only after the power was gone.
// Anything else starts exactly as without it. The switch-off that confirms the rhythm is loop()'s.
static void rhythm_task(void *) {
  while (millis() < lm_rhythm::kSaveMs) vTaskDelay(1);
  if (g_rhythm_handover.take()) {
    // A write that never ends would leave the lamp dark, and may hold up setup() or loop() too: a
    // timer then restarts it. That start is no power-on, so it has no such task and nothing to
    // wait for: once per power-on. If there can be no timer, loop() counts.
    static esp_timer_handle_t s_stuck;
    const esp_timer_create_args_t args = {.callback = [](void *) {
                                            Log().printf("[rhythm] the count is stuck: restarting\n");
                                            esp_rom_software_reset_system();
                                          }, .arg = nullptr, .dispatch_method = ESP_TIMER_TASK, .name = "pwr_stuck", .skip_unhandled_events = false};
    if (esp_timer_create(&args, &s_stuck) == ESP_OK) {
      if (esp_timer_start_once(s_stuck, lm_rhythm::kStuckMs * 1000ull) == ESP_OK) {
        const uint32_t now = millis();
        const lm_rhythm::Act a = g_rhythm.poll(now, true);
        if (a == lm_rhythm::Act::kOpen) g_rhythm_tell = way_out_wanted();  // loop() tells it
        if (a != lm_rhythm::Act::kNone) rhythm_save(a, now, /*starting=*/true);
        esp_timer_stop(s_stuck);
      }
      esp_timer_delete(s_stuck);
    }
    g_rhythm_handover.done();
  }
  for (;;) vTaskDelay(portMAX_DELAY);  // rhythm_task_gone() ends it
}
// Early in setup(), once the settings are readable. If the task can't be created, loop() counts.
static void rhythm_task_start() {
  poll_power_rhythm(/*starting=*/true);
  if (!g_rhythm.due() || !(way_out_wanted() || lm_kiosk_power_unlock_on())) return;
  constexpr size_t kTcb = (sizeof(StaticTask_t) + 15) & ~(size_t)15;
  static_assert(kTcb + kRhythmTaskStack <= sizeof g_render_stack);
  g_rhythm_handover.ready();
  g_rhythm_task = xTaskCreateStatic(rhythm_task, "rhythm", kRhythmTaskStack, nullptr, 2,
                                    g_render_stack + kTcb / sizeof(StackType_t),
                                    reinterpret_cast<StaticTask_t *>(g_render_stack));
}
// True: there is no such task (any more), and nothing runs on the front of g_render_stack.
static bool rhythm_task_gone(uint32_t limit_ms) {
  if (!g_rhythm_task) return true;
  return lm_rhythm::take_back(g_rhythm_handover, limit_ms, [] { vTaskDelay(pdMS_TO_TICKS(1)); }, [] {
    static bool s_told = false;  // to end: once. If the scheduler still has it, look again later.
    if (!s_told) {
      s_told = true;
      const unsigned unused = (unsigned)uxTaskGetStackHighWaterMark(g_rhythm_task);
      vTaskDelete(g_rhythm_task);
      Log().printf("[rhythm] early task ended, %u of %u B stack used at most\n",
                   (unsigned)kRhythmTaskStack - unused, (unsigned)kRhythmTaskStack);
    }
    if (eTaskGetState(g_rhythm_task) != eDeleted) return false;  // in none of the scheduler's lists
    g_rhythm_task = nullptr;
    return true;
  });
}
#endif

static void poll_kiosk() {
  uint32_t now = millis();
#if defined(LM_LINK)
  uint32_t bits = lm_kiosk_tick_conns(now, link_kiosk_conns());
#else
#if defined(LM_NETSTACK)
  bool ws_open = netstack_ws_open();
#else
  bool ws_open = ws_state == WsState::kOpen;
#endif
  uint32_t bits = lm_kiosk_tick(now, ws_open, improv_ble_central_connected());
#endif
  if (bits & LM_KIOSK_TICK_REVERT) {
    kiosk_return(now);
    bits |= LM_KIOSK_TICK_PUSH;
  }
  if (bits & LM_KIOSK_TICK_WIPE) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    const uint32_t wiped = lm_kiosk_wipe_poll(now);
    xSemaphoreGive(player_mutex);
    if (wiped) Log().printf("[kiosk] visitor effect unloaded (decks 0x%lx)\n", (unsigned long)wiped);
  }
#if !defined(LM_LINK)
  if (bits & LM_KIOSK_TICK_DROP_BLE) {
    // D-719: one visitor at a time; an idle one gives way to the next phone.
    Log().printf("[kiosk] idle visitor: BLE released for the next phone\n");
    improv_ble_request_disconnect();
  }
#endif
  // The advertisement's kiosk marker (on / pass required / busy / mesh): on a change only.
  static uint8_t adv = 0xff;
  // The mesh bit means "a visitor here plays the group": only while this fixture is in one.
  const uint8_t a = lm_kiosk_adv_flags() & (lm_mesh_on() ? 0xff : (uint8_t)~LM_KIOSK_ADV_MESH);
  if (a != adv) {
    adv = a;
    improv_ble_set_kiosk(a);
  }
  if (bits & LM_KIOSK_TICK_PUSH) kiosk_push_all(now);
}

// -- fps autoscaler: unsolicited lag advisory (FUG-82) -------------------------
// An effect that can't hold even the floor (or an app-pinned rate) is NOT parked:
// it keeps rendering as fast as it can. When it starts (or stops) lagging, ship one
// fps_state{lagging, current_fps = achieved} over the open session so the app can
// show the real rate — an advisory, nothing is stopped. Same push path as the perf
// report (netstack: the TLS/WS session; vendor: the plain ws:81 socket).
static void emit_fps_lag_if_changed() {
  // Every loop pass: try-lock, never a wait (see emit_perf_report_if_due). The notify is
  // latched, so a busy render frame just defers it to a later pass.
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  bool lagging = false;
  bool changed = lm_fps_take_lag_notify(&lagging);
  uint32_t fps = changed ? lm_fps_current_fps() : 0;
  int32_t n = changed ? lm_fps_build_state(tx, sizeof tx) : 0;
  xSemaphoreGive(player_mutex);
  if (!changed) return;
  if (lagging)
    Log().printf("[fps] effect lagging: running at %u fps, below its target (still playing)\n",
                 (unsigned)fps);
  else
    Log().printf("[fps] effect back on its target rate (%u fps)\n", (unsigned)fps);
#if defined(LM_NETSTACK)
  if (n > 0 && netstack_ws_open()) netstack_ws_send(tx, (size_t)n);
#else
  if (n > 0 && ws_state == WsState::kOpen) ws_send_frame(WS_OP_BINARY, tx, (size_t)n);
#endif
}

// -- app ----------------------------------------------------------------------

#if !defined(LM_NETSTACK)
// -- wss: TLS WebSocket player endpoint (:443) -------------------------------
// The hosted https app (ledmapper.pages.dev) can't open a plain ws:// to the
// player — mixed content — so expose the SAME player protocol over wss via the
// IDF https server. GET / serves a tiny page so a top-level https visit lets the
// phone accept the self-signed cert once; then wss://<player>/ws works directly
// from the static app, with no intermediate server. Runs ALONGSIDE the plain
// ws:81 path (bench/local testing); the two share `rx`/`tx`, so exactly one
// client (ws OR wss) is meant to be active at a time.
static httpd_handle_t wss = nullptr;

// The per-device wss PRIVATE KEY (EC P-256, PEM incl. trailing NUL), generated
// on first boot and persisted in NVS (see load_or_gen_dev_key). Formerly a single
// key baked into every firmware image — a fatal leak once the .bin ships publicly
// (FUG-90); now each device holds its own. All certs (the boot cert and every
// reissue) are re-signed for THIS key, so it never leaves the device. An EC
// P-256 private key is ~230 B in PEM; sized generously.
static char g_dev_key[512];
static size_t g_dev_key_len = 0;
// The cert the wss server presents — always re-signed on-device for g_dev_key.
// The boot cert (issue_boot_cert) carries the soft-AP IP + <hostname>.local SAN;
// after a LAN join we re-issue one carrying the live STA IP too (see
// reissue_cert_for_lan) so browsers accept it by IP.
static const char *g_wss_cert = nullptr;
static size_t g_wss_cert_len = 0;
// PEM of the (re-)issued SAN cert. An EC P-256 leaf is ~600 B in PEM; sized
// generously (an earlier RSA-2048 leaf at ~1.4 KB overflowed a 1024 buffer with
// -0x002A MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL).
static char g_gen_cert[2048];
// STA IP currently baked into the served cert's SAN; 0 == the build-time cert
// (no SAN), which browsers reject with a fatal alert (-0x7780). We re-issue
// whenever this stops matching the live STA IP — see reissue_cert_for_lan and
// the throttled retry in loop(). Not a one-shot: the IP can change (DHCP
// re-lease / reconnect) and the first attempt can fail under early-boot heap
// pressure, and either case must self-heal rather than strand the no-SAN cert.
// (Defined near the top so poll_device_rename can zero it — a rename forces a
// re-issue so the new <hostname>.local lands in the SAN.)

static esp_err_t wss_ws_handler(httpd_req_t *req) {
  if (req->method == HTTP_GET) return ESP_OK;  // upgrade handshake; nothing to send

  httpd_ws_frame_t frame = {};
  frame.type = HTTPD_WS_TYPE_BINARY;
  // First call with max_len 0 fills frame.len without copying the payload.
  esp_err_t err = httpd_ws_recv_frame(req, &frame, 0);
  if (err != ESP_OK) return err;
  if (frame.type == HTTPD_WS_TYPE_CLOSE) return ESP_OK;
  if (frame.len == 0) return ESP_OK;
  if (frame.len > kRxCap) return ESP_FAIL;  // too big → drop the socket

  // Receive the whole frame into rx (a window is small; a single-frame message
  // is capped at kRxCap above). Read OUTSIDE player_mutex so a slow TLS read
  // doesn't stall the render task; only the core call is serialized.
  frame.payload = rx;
  err = httpd_ws_recv_frame(req, &frame, kRxCap);
  if (err != ESP_OK) {
    Log().printf("[wss] recv_frame failed: %d (len=%u)\n", (int)err,
                 (unsigned)frame.len);
    return err;
  }

  // Sharded upload window? Stream it to flash — ack each window, and on the last
  // decode straight off flash + persist by rename (shared with the ws:81 path).
  {
    const lm_kiosk::Gate g = kiosk_gate(rx, frame.len);  // kiosk lock gate (kiosk_ffi.rs)
    if (!g.handle && g.reply == 0) return ESP_OK;
    if (!g.handle) {
      httpd_ws_frame_t out = {};
      out.type = HTTPD_WS_TYPE_BINARY;
      out.payload = tx;
      out.len = (size_t)g.reply;
      httpd_ws_send_frame(req, &out);
      return ESP_OK;
    }
  }
  LmUploadChunk ch;
  if (lm_parse_upload_chunk(rx, frame.len, &ch) == 1) {
    int32_t n = process_upload_chunk(&ch, rx + ch.payload_off);
    if (n < 0) return ESP_FAIL;  // fs error / out-of-order window → drop socket
    if (n > 0) {
      httpd_ws_frame_t out = {};
      out.type = HTTPD_WS_TYPE_BINARY;
      out.payload = tx;
      out.len = (size_t)n;
      esp_err_t serr = httpd_ws_send_frame(req, &out);
      if (serr != ESP_OK) {
        Log().printf("[wss] send_frame failed: %d (reply=%d B, heap=%u max=%u)\n",
                     (int)serr, (int)n, (unsigned)esp_get_free_heap_size(), heap_largest());
      }
    }
    return ESP_OK;
  }

  // Ordinary single-frame message (control traffic, set_texture, or a small
  // unsharded submit_*). rx holds the whole frame.
  int64_t now = (int64_t)millis();
  fs_prefetch(rx, frame.len);
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  g_fs_defer = true;
  int32_t n = lm_player_handle(rx, frame.len, now, now, tx, sizeof tx);
  g_fs_defer = false;
  xSemaphoreGive(player_mutex);
  fs_prefetch_drop();
  poll_after_message();
  if (n > 0) {
    httpd_ws_frame_t out = {};
    out.type = HTTPD_WS_TYPE_BINARY;
    out.payload = tx;
    out.len = (size_t)n;
    esp_err_t serr = httpd_ws_send_frame(req, &out);
    if (serr != ESP_OK) {
      Log().printf("[wss] send_frame failed: %d (reply=%d B, heap=%u max=%u)\n",
                   (int)serr, (int)n, (unsigned)esp_get_free_heap_size(), heap_largest());
    }
    persist_if_upload(rx, frame.len, tx, (size_t)n);
  }
  return ESP_OK;
}

// GET / over TLS: the landing the phone visits once to accept the self-signed
// cert (certApprovalUrl in the webapp points here). After that, wss connects
// with no interstitial.
static esp_err_t wss_page_handler(httpd_req_t *req) {
  // If the app opened us as a popup (window.open), tell it the cert is trusted
  // now so it can close this window and connect immediately — no navigate-back.
  // targetOrigin "*" is fine: the payload is a non-secret signal and the app
  // validates the message's origin against this device.
  static const char kPage[] =
      "<!doctype html><meta charset=utf-8>"
      "<meta name=viewport content='width=device-width,initial-scale=1'>"
      "<title>LED Mapper player</title>"
      "<body style='font-family:system-ui;background:#111;color:#eee;padding:2rem'>"
      "<h2>Certificate accepted \xE2\x9C\x93</h2>"
      "<p>You can close this and return to the LED Mapper app — it connects to "
      "this device directly.</p>"
      "<script>try{if(window.opener)window.opener.postMessage("
      "'ledmapper-cert-ok','*');}catch(e){}</script>";
  httpd_resp_set_type(req, "text/html");
  // Close after serving so this one-shot GET's ~28 KB TLS session frees at once
  // instead of lingering keep-alive and crowding out the wss/mapping session.
  httpd_resp_set_hdr(req, "Connection", "close");
  return httpd_resp_send(req, kPage, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t wss_health_handler(httpd_req_t *req) {
  httpd_resp_set_type(req, "text/plain");
  httpd_resp_set_hdr(req, "Connection", "close");
  return httpd_resp_send(req, "ok", 2);
}

// Load this device's persisted wss private key from NVS, or generate one on the
// first ever boot and store it (FUG-90: no key is baked into the firmware image).
// EC P-256 keygen is a one-time few-hundred-ms cost; thereafter it's an NVS read.
// Returns true once g_dev_key/g_dev_key_len hold a usable PEM key. On a keygen
// failure it returns false WITHOUT persisting, so the next boot retries rather
// than caching a broken key; :443 stays down until then (browsers can't reach a
// keyless TLS server anyway).
static bool load_or_gen_dev_key() {
  String stored = prefs.getString("devkey", "");
  if (stored.length() > 0 && stored.length() < sizeof g_dev_key) {
    memcpy(g_dev_key, stored.c_str(), stored.length() + 1);  // include NUL
    g_dev_key_len = stored.length() + 1;  // esp-tls / mbedtls want the NUL counted
    return true;
  }
  int ret = ledmapper_gen_key(g_dev_key, sizeof g_dev_key);
  if (ret != 0) {
    Log().printf("[wss] device key generation failed: -0x%04X (heap=%u max=%u); will "
                 "retry next boot\n",
                 -ret, (unsigned)esp_get_free_heap_size(), heap_largest());
    g_dev_key_len = 0;
    return false;
  }
  g_dev_key_len = strlen(g_dev_key) + 1;  // include the terminating NUL
  prefs.putString("devkey", g_dev_key);
  Log().printf("[wss] generated per-device key (%u B PEM); persisted to NVS\n",
               (unsigned)(g_dev_key_len - 1));
  return true;
}

// Issue the initial wss cert (self-signed for g_dev_key) with the soft-AP IP +
// <hostname>.local in its SAN, so the AP-mode cert-approval page loads. The live
// STA IP is added later once joined (reissue_cert_for_lan). Returns true and
// points g_wss_cert at g_gen_cert on success; on failure leaves the cert unset so
// the caller skips wss_start() — reissue_cert_for_lan retries after the join.
static bool issue_boot_cert() {
  char fqdn[40];
  snprintf(fqdn, sizeof fqdn, "%s.local", g_hostname);
  uint32_t ap_ip = (uint32_t)IPAddress(192, 168, 4, 1);  // soft-AP address
  int ret = ledmapper_selfsign(g_dev_key, g_device_name, &ap_ip, 1, fqdn,
                               g_gen_cert, sizeof g_gen_cert);
  if (ret != 0) {
    Log().printf("[wss] boot cert issue failed: -0x%04X (heap=%u max=%u); will issue on "
                 "LAN join\n",
                 -ret, (unsigned)esp_get_free_heap_size(), heap_largest());
    return false;
  }
  g_wss_cert = g_gen_cert;
  g_wss_cert_len = strlen(g_gen_cert) + 1;  // esp-tls wants the NUL in the length
  return true;
}

static void wss_start() {
  if (!g_wss_cert || g_dev_key_len == 0) {
    Log().printf("[wss] no cert/key yet; TLS server not started (heap=%u max=%u)\n",
                 (unsigned)esp_get_free_heap_size(), heap_largest());
    return;
  }
  httpd_ssl_config_t cfg = HTTPD_SSL_CONFIG_DEFAULT();
  cfg.servercert = (const uint8_t *)g_wss_cert;
  cfg.servercert_len = g_wss_cert_len;
  cfg.prvtkey_pem = (const uint8_t *)g_dev_key;
  cfg.prvtkey_len = g_dev_key_len;
  cfg.prvtkey_pem = (const uint8_t *)g_dev_key;
  cfg.prvtkey_len = g_dev_key_len;
  // TLS is heap-heavy on the C6: each mbedtls session is ~28 KB (the 16 KB
  // record buffer + context), so cap concurrency hard — 2 sessions ≈ 56 KB
  // leaves headroom, while 3+ (a browser's parallel connections plus the app's
  // wss retries against a not-yet-trusted cert) exhaust the heap and every
  // session fails with -0x7F00. LRU-purge the oldest rather than reject a
  // reconnecting phone. The handler task runs lm_player_handle, whose micropb
  // by-value structs need a big stack (the loop task is 24 KB for exactly this),
  // so give the httpd task the same budget plus TLS-record margin or it
  // overflows on the first message. Two sessions is deliberate: the phone loads
  // the status/landing page over one while the app's wss holds the other.
  cfg.httpd.max_open_sockets = 2;
  cfg.httpd.stack_size = 28 * 1024;
  cfg.httpd.lru_purge_enable = true;
  // Reclaim dead/half-open sessions so this single-task server can't wedge under
  // connection churn. With only 2 slots, a client that vanishes mid-handshake or
  // drops a live wss without a FIN otherwise holds a slot forever (it sits idle
  // in the httpd select loop with no way to notice the peer is gone), and new
  // handshakes stall behind it — observed on hardware: no recovery until reboot.
  //   - TCP keepalive detects a silently-gone peer and frees the slot (~14 s).
  //   - recv/send timeouts bound a blocked frame read/write (default 5 s, set
  //     explicitly for clarity).
  //   - a shorter TLS-handshake cap (was 10 s) frees a stalled handshake sooner.
  //   - SO_LINGER keeps closed sockets from lingering in TIME_WAIT on the slot.
  cfg.httpd.recv_wait_timeout = 5;
  cfg.httpd.send_wait_timeout = 5;
  cfg.httpd.keep_alive_enable = true;
  cfg.httpd.keep_alive_idle = 5;
  cfg.httpd.keep_alive_interval = 3;
  cfg.httpd.keep_alive_count = 3;
  cfg.httpd.enable_so_linger = true;
  cfg.httpd.linger_timeout = 2;
  cfg.tls_handshake_timeout_ms = 5000;
  esp_err_t err = httpd_ssl_start(&wss, &cfg);
  if (err != ESP_OK) {
    Log().printf("[wss] httpd_ssl_start failed: %d (heap=%u max=%u)\n", (int)err,
                 (unsigned)esp_get_free_heap_size(), heap_largest());
    return;
  }
  httpd_uri_t u = {};
  u.method = HTTP_GET;
  u.uri = "/ws";
  u.handler = wss_ws_handler;
  u.is_websocket = true;
  httpd_register_uri_handler(wss, &u);
  u.is_websocket = false;
  u.uri = "/";
  u.handler = wss_page_handler;
  httpd_register_uri_handler(wss, &u);
  u.uri = "/healthz";
  u.handler = wss_health_handler;
  httpd_register_uri_handler(wss, &u);
  Log().printf("[wss] TLS player on :443 (heap=%u max=%u)\n",
               (unsigned)esp_get_free_heap_size(), heap_largest());
}

// Re-issue the wss cert with the live STA IP (+ the soft-AP IP + a stable mDNS
// name) in its SAN, then restart the TLS server so browsers accept it by IP — the
// boot cert (issue_boot_cert) carries only the soft-AP IP, so a browser reaching
// the device at its LAN address rejects it with a fatal alert (-0x7780) until the
// STA IP is added here. Same per-device private key (g_dev_key), deterministic
// serial/validity → identical bytes for a given IP, so the phone's stored trust
// exception survives reboots.
//
// Idempotent and re-runnable: it re-issues iff the live STA IP differs from the
// one already in the served cert (g_cert_ip), so an unchanged IP is a cheap
// no-op and a *changed* IP (DHCP re-lease / reconnect) re-issues. On failure it
// leaves g_cert_ip unchanged and returns WITHOUT swapping the cert, so the
// throttled retry in loop() tries again once heap recovers rather than silently
// stranding a cert the browser rejects.
static void reissue_cert_for_lan() {
  uint32_t sta_ip = (uint32_t)WiFi.localIP();
  if (sta_ip == 0) return;         // STA IP not settled yet; a got-IP event retries
  if (sta_ip == g_cert_ip) return; // served cert already carries this IP
  uint32_t ips[2];
  int n = 0;
  ips[n++] = sta_ip;                               // STA (LAN) address
  ips[n++] = (uint32_t)IPAddress(192, 168, 4, 1);  // soft-AP address
  // SAN mDNS name tracks the configured hostname so https://<name>.local matches.
  char fqdn[40];
  snprintf(fqdn, sizeof fqdn, "%s.local", g_hostname);
  int ret = ledmapper_selfsign(g_dev_key, g_device_name, ips, n, fqdn,
                               g_gen_cert, sizeof g_gen_cert);
  if (ret != 0) {
    Log().printf("[wss] cert re-issue failed: -0x%04X (heap=%u max=%u); keeping current "
                 "cert, will retry\n",
                 -ret, (unsigned)esp_get_free_heap_size(), heap_largest());
    return;
  }
  g_wss_cert = g_gen_cert;
  g_wss_cert_len = strlen(g_gen_cert) + 1;  // esp-tls wants the NUL in the length
  if (wss) {
    httpd_ssl_stop(wss);
    wss = nullptr;
    // The stopped server task's 28 KB stack (cfg.httpd.stack_size) is reclaimed
    // by the idle task ASYNCHRONOUSLY, not by httpd_ssl_stop() itself. An
    // immediate wss_start() therefore races that reclaim and its xTaskCreate can
    // fail with ESP_ERR_HTTPD_TASK (0xb008) for want of a CONTIGUOUS 28 KB block
    // even with 70+ KB free (the heap is fragmented by the TLS handshakes that
    // ran on the old cert). Yield so the idle task frees that stack first,
    // reopening the hole the new task reuses.
    delay(200);
  }
  Log().printf("[wss] re-issuing cert with SAN IP:%s (heap=%u max=%u); restarting TLS\n",
               WiFi.localIP().toString().c_str(), (unsigned)esp_get_free_heap_size(), heap_largest());
  wss_start();
  if (wss) {
    // Commit the served IP only on a CONFIRMED restart. If wss_start() still
    // failed, leave g_cert_ip stale so loop()'s reconcile retries every few
    // seconds (by then the freed stack + coalesced heap usually admit the 28 KB
    // task) instead of stranding :443 down until the next reboot.
    g_cert_ip = sta_ip;
  } else {
    Log().printf("[wss] TLS restart failed (heap=%u max=%u); will retry from loop()\n",
                 (unsigned)esp_get_free_heap_size(), heap_largest());
  }
}

// The :81 ws + :80 http listening sockets are bound to the STA netif. A
// WiFi.disconnect()/begin() rejoin (what provisioning does) or an AP_STA->STA
// mode switch tears that netif down and closes the listeners — and they do NOT
// reopen on their own. Symptom: after provisioning, :81 still SYN-ACKs from the
// backlog (looks "open") but never accept()s, so the bench ws check times out.
// Rebind both whenever the STA (re)acquires an IP. The event fires on the WiFi
// task, so just latch a flag; loop() does the actual (re)bind on its own thread.
static volatile bool sta_relisten_pending = false;

static void on_sta_got_ip(arduino_event_id_t, arduino_event_info_t) {
  sta_relisten_pending = true;
}
#endif  // !LM_NETSTACK

#ifdef LM_OSC_BENCH
#include "firmware/player_app/osc_bench_fxb_res.h"

// On-device micro-benchmark (FUG-121): real C6 cycle counts for one uniform
// update via each path, so the transport decision rests on hardware numbers, not
// host extrapolation. Built into a dedicated bench image (`:esp32c6_oscbench`,
// -DLM_OSC_BENCH); it runs once at boot, logs `[oscbench]` lines, then halts (no
// WiFi/BLE). Read it over HITL: `hitl flash --monitor …_oscbench_flashbundle.tar`.
static constexpr uint32_t kBenchCpuHz = 160000000;  // C6 core clock (perf uses the same)

static uint32_t cyc_to_ns(uint32_t cyc_per_op) {
  return (uint32_t)((uint64_t)cyc_per_op * 1000000000ull / kBenchCpuHz);
}

static void run_osc_bench() {
  // Canned inputs (see firmware/osc): OSC is big-endian, 4-byte aligned.
  static const uint8_t osc_name[] = {'/', 'k', 0, 0, ',', 'f', 0, 0, 0x3f, 0x00, 0x00, 0x00};
  static const uint8_t osc_slot[] = {'/', '0', 0, 0, ',', 'f', 0, 0, 0x3f, 0x00, 0x00, 0x00};
  // Byte-identical to the host encoder's set_uniforms(slot=0, 0.5) envelope.
  static const uint8_t proto_frame[] = {0xba, 0x01, 0x08, 0x0a, 0x06, 0x12, 0x04, 0x00, 0x00, 0x00, 0x3f};
  uint8_t out[128];

  lm_fx_load((const uint8_t *)osc_bench_fxb, osc_bench_fxb_len);
  lm_fx_set_active(true);
  lm_fx_update(0.0f, 0.033f, 0, NUM_LEDS);

  // Functional check: each transport should drive k (=red). k=0.5 -> ~127.
  uint8_t rgb[3] = {0, 0, 0};
  lm_osc_ingest(osc_name, sizeof osc_name);
  lm_fx_shade(0, 0.0f, 0.0f, 0.0f, rgb);
  Log().printf("[oscbench] functional: osc /k=0.5 -> red=%u (expect 127)\n", rgb[0]);
  lm_player_handle(proto_frame, sizeof proto_frame, 1, 1, out, sizeof out);
  lm_fx_shade(0, 0.0f, 0.0f, 0.0f, rgb);
  Log().printf("[oscbench] functional: proto set_uniforms(0,0.5) -> red=%u (expect 127)\n", rgb[0]);

  const uint32_t N = 4000;
  volatile uint32_t sink = 0;

  lm_osc_set_by_name(true);
  uint32_t t0 = esp_cpu_get_cycle_count();
  for (uint32_t i = 0; i < N; i++) sink += lm_osc_ingest(osc_name, sizeof osc_name);
  uint32_t name_cyc = (esp_cpu_get_cycle_count() - t0) / N;

  lm_osc_set_by_name(false);
  t0 = esp_cpu_get_cycle_count();
  for (uint32_t i = 0; i < N; i++) sink += lm_osc_ingest(osc_slot, sizeof osc_slot);
  uint32_t slot_cyc = (esp_cpu_get_cycle_count() - t0) / N;
  lm_osc_set_by_name(true);

  t0 = esp_cpu_get_cycle_count();
  for (uint32_t i = 0; i < N; i++)
    sink += lm_player_handle(proto_frame, sizeof proto_frame, i, i, out, sizeof out);
  uint32_t proto_cyc = (esp_cpu_get_cycle_count() - t0) / N;

  // One-time effect (re)load, which builds the OSC name->slot table.
  const uint32_t L = 200;
  t0 = esp_cpu_get_cycle_count();
  for (uint32_t i = 0; i < L; i++) sink += lm_fx_load((const uint8_t *)osc_bench_fxb, osc_bench_fxb_len);
  uint32_t load_cyc = (esp_cpu_get_cycle_count() - t0) / L;

  Log().printf("[oscbench] cpu_hz=%u iters=%u manifest=%u bytes\n", kBenchCpuHz, N,
               (unsigned)osc_bench_fxb_len);
  Log().printf("[oscbench] per uniform update (device):\n");
  Log().printf("[oscbench]   osc by-name : %6u cyc  %6u ns\n", name_cyc, cyc_to_ns(name_cyc));
  Log().printf("[oscbench]   osc by-slot : %6u cyc  %6u ns\n", slot_cyc, cyc_to_ns(slot_cyc));
  Log().printf("[oscbench]   proto sunif : %6u cyc  %6u ns  (+ ws/tls on the real path)\n",
               proto_cyc, cyc_to_ns(proto_cyc));
  Log().printf("[oscbench] effect load (once, builds table): %u cyc  %u us\n", load_cyc,
               cyc_to_ns(load_cyc) / 1000);
  Log().printf("[oscbench] DONE (sink=%u) — halting\n", (unsigned)sink);
  for (;;) vTaskDelay(pdMS_TO_TICKS(2000));
}
#endif  // LM_OSC_BENCH

#ifdef LM_FX_JIT_BENCH
// On-device JIT A/B (FUG-125). Loads a fixed-point-heavy effect and, on the SAME
// firmware, times shade() across the strip with the JIT disabled vs enabled, plus
// a functional check that the JIT renders bit-identically to the interpreter.
// Built into a dedicated -DLM_FX_JIT_BENCH image (`:esp32c6_fxjitbench`); runs
// once at boot, logs `[fxjitbench]` lines, then halts (no radios). Read over HITL.
extern "C" {
extern const unsigned char jit_bench_fxb[];
extern const unsigned int jit_bench_fxb_len;
}
static constexpr uint32_t kJitBenchCpuHz = 160000000;

static uint32_t time_shade_strip(uint32_t nled, uint32_t reps, volatile uint32_t *sink) {
  uint8_t rgb[3];
  lm_fx_update(0.3f, 0.016f, 0, nled);
  uint32_t t0 = esp_cpu_get_cycle_count();
  for (uint32_t r = 0; r < reps; r++)
    for (uint32_t i = 0; i < nled; i++) {
      float f = (float)i / (float)(nled - 1);
      lm_fx_shade(i, f, 1.0f - f, f * 0.5f, rgb);
      *sink += rgb[0];
    }
  return (esp_cpu_get_cycle_count() - t0) / (reps * nled);
}

extern "C" size_t lm_jit_region_size(void);

static void run_fx_jit_bench() {
  const uint32_t NLED = 128;
  const uint32_t REPS = 200;
  volatile uint32_t sink = 0;
  Log().printf("[fxjitbench] JIT exec region = %u bytes (bounded W^X carve-out)\n",
               (unsigned)lm_jit_region_size());

  // Functional check: JIT vs interpreter must render the SAME LED.
  lm_fx_set_jit_enabled(false);
  lm_fx_load(jit_bench_fxb, jit_bench_fxb_len);
  lm_fx_set_active(true);
  lm_fx_update(0.3f, 0.016f, 0, NLED);
  uint8_t interp[3] = {0, 0, 0};
  lm_fx_shade(7, 0.31f, -0.22f, 0.15f, interp);

  lm_fx_set_jit_enabled(true);
  lm_fx_load(jit_bench_fxb, jit_bench_fxb_len);
  lm_fx_set_active(true);
  lm_fx_update(0.3f, 0.016f, 0, NLED);
  uint32_t nblk = lm_fx_jit_count();
  uint32_t d_plans = 0, d_words = 0, d_alloc = 0;
  lm_fx_jit_diag(&d_plans, &d_words, &d_alloc);
  Log().printf("[fxjitbench] diag: planned=%u words=%u alloc_ok=%u installed=%u\n", d_plans,
               d_words, d_alloc, nblk);
  uint8_t jit[3] = {0, 0, 0};
  lm_fx_shade(7, 0.31f, -0.22f, 0.15f, jit);
  bool match = interp[0] == jit[0] && interp[1] == jit[1] && interp[2] == jit[2];
  Log().printf("[fxjitbench] segments=%u functional: interp=(%u,%u,%u) jit=(%u,%u,%u) %s\n",
               nblk, interp[0], interp[1], interp[2], jit[0], jit[1], jit[2],
               match ? "MATCH" : "MISMATCH!");

  // Timing A/B on one firmware.
  lm_fx_set_jit_enabled(false);
  lm_fx_load(jit_bench_fxb, jit_bench_fxb_len);
  lm_fx_set_active(true);
  uint32_t interp_cyc = time_shade_strip(NLED, REPS, &sink);

  lm_fx_set_jit_enabled(true);
  lm_fx_load(jit_bench_fxb, jit_bench_fxb_len);
  lm_fx_set_active(true);
  uint32_t jit_cyc = time_shade_strip(NLED, REPS, &sink);

  int saved = (int)interp_cyc - (int)jit_cyc;
  int pct = interp_cyc ? (100 * saved) / (int)interp_cyc : 0;
  Log().printf("[fxjitbench] cpu_hz=%u leds=%u reps=%u fxb=%u bytes\n", kJitBenchCpuHz, NLED,
               REPS, (unsigned)jit_bench_fxb_len);
  Log().printf("[fxjitbench] shade/LED interp=%u cyc  jit=%u cyc  saved=%d cyc (%d%%)\n",
               interp_cyc, jit_cyc, saved, pct);
  Log().printf("[fxjitbench] DONE (sink=%u) — halting\n", (unsigned)sink);
  for (;;) vTaskDelay(pdMS_TO_TICKS(2000));
}
#endif  // LM_FX_JIT_BENCH

void safe_start_request_restart(void) {
  g_reboot_at_ms = millis() + kResizeRebootDelayMs;
  if (g_reboot_at_ms == 0) g_reboot_at_ms = 1;
}

#if defined(LM_MESH_DEVKEY)
// Dev images only (HITL safe_start_gate): one fault, kept over restarts and tied to the stored
// LED count, as a real setting's would be. Console: SAFE FAULT <n> | SAFE CUT | SAFE START <reset reason> [<starts> <ms on>] |
// SAFE SSID <stored network> | SAFE.
enum SafeFault : uint8_t {
  kSafeFaultNone = 0,
  kSafeFaultCrashEarly = 1,  // before anything is up
  kSafeFaultCrashLate = 2,   // 5 s after setup, reachable by then
  kSafeFaultHang = 3,        // interrupts off until the watchdog
  kSafeFaultNoWayOut = 4,    // neither Bluetooth nor the network stack starts
  kSafeFaultAlways = 5,      // crash early, in a safe start too
  kSafeFaultAlwaysLate = 6,  // crash 30 s after setup in every start, safe ones too, while the LED
                             // count is the armed one: Bluetooth is up by then, and a new count
                             // sent over it is the rescue
};
static bool safe_fault_armed(uint8_t kind) {
  Preferences p;
  if (!p.begin("ledmapper", true)) return false;
  const uint8_t k = p.getUChar("sf_kind", 0);
  const bool same = p.getInt("sf_len", -1) == p.getInt("hw_len0", 0);
  p.end();
  if (k == kSafeFaultAlways) return kind == kSafeFaultCrashEarly;
  if (k == kSafeFaultAlwaysLate) return kind == kSafeFaultAlwaysLate && same;
  return k == kind && same && !safe_start_active();
}
static void safe_fault_at(uint8_t kind) {
  if (!safe_fault_armed(kind)) return;
  Serial.printf("[safe] fault %u\n", (unsigned)kind);  // direct: the log task stops with the fault
  Serial.flush();
  delay(100);
  if (kind == kSafeFaultHang) {
    portDISABLE_INTERRUPTS();
    for (;;) {
    }
  }
  abort();
}
static void safe_console(const char *a, size_t n) {
  if (n > 6 && strncasecmp(a, "FAULT ", 6) == 0) {
    prefs.putInt("sf_len", prefs.getInt("hw_len0", 0));
    prefs.putUChar("sf_kind", (uint8_t)(a[6] - '0'));
  } else if (n >= 3 && strncasecmp(a, "CUT", 3) == 0) {
    safe_start_forget_count();  // what a power cut does to it
  } else if (n > 6 && strncasecmp(a, "START ", 6) == 0) {
    // Restart, and have the power rhythm take that start for esp_reset_reason <n> (1 power-on,
    // 9 brownout): no rig can cut a lamp's power.
    unsigned why = 0, starts = 1, on_ms = 0;
    sscanf(a + 6, "%u %u %u", &why, &starts, &on_ms);
    prefs.putUInt("pwr_sims", (why & 0xff) | (starts & 0xff) << 8 | (on_ms & 0xffff) << 16);
    lm_planned_restart();
  } else if (n > 5 && strncasecmp(a, "WIFI ", 5) == 0) {
    // "WIFI <ssid> <pass>": stored as the app stores a network it joined, without joining it,
    // so a test can leave a lamp with a stored network that is out of reach (#1974).
    String ssid(a + 5, n - 5), pass;
    const int sp = ssid.indexOf(' ');
    if (sp > 0) {
      pass = ssid.substring(sp + 1);
      ssid = ssid.substring(0, sp);
    }
    prefs.putString("ssid", ssid);
    prefs.putString("pass", pass);
    Log().printf("[safe] stored network set (%u chars)\n", (unsigned)ssid.length());
  }
  if (strncasecmp(a, "SSID ", 5) == 0) prefs.putString("ssid", a + 5);
  Log().printf("[safe] active=%d fault=%u len=%d\n", (int)safe_start_active(),
                (unsigned)prefs.getUChar("sf_kind", 0), (int)prefs.getInt("hw_len0", 0));
}
#endif

// The per-LED store (positions, topology). On the P4 in PSRAM: 19 B per LED, read in order as
// the frame is shaded, so the caches hide it, and internal RAM goes to what needs it.
static uint8_t *led_store_alloc(size_t bytes) {
#if CONFIG_IDF_TARGET_ESP32P4
  if (void *p = heap_caps_aligned_alloc(4, bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)) return static_cast<uint8_t *>(p);
#endif
  return static_cast<uint8_t *>(heap_caps_aligned_alloc(4, bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
}

#if defined(LM_PDM)
// The dithering buffers, 9 B per LED: in PSRAM on the P4, like the store (read and written in
// order, once a frame). In internal RAM they took up to 18 KB of what the tracker needs.
static void *dither_alloc(size_t n, size_t size) {
#if CONFIG_IDF_TARGET_ESP32P4
  if (void *p = heap_caps_calloc(n, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)) return p;
#endif
  return heap_caps_calloc(n, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}
#endif

// Size + allocate the per-LED buffers ONCE, for the persisted channel counts
// (hw_len0/1; kDefaultLedCapacity when none), before anything else takes heap:
// the render buffer `leds`, the player's per-LED store (bound to the Rust core),
// and — sized here, allocated by ws2812_init — the PARLIO transmit buffer. Two channels
// go out in parallel, bit-interleaved (ws2812_parlio encode_two: 18 B per LED of the
// longer channel), so with both configured it holds twice the longest. One channel goes
// out on one lane (Layout::kSingle, 9 B per LED) whatever the buffer's size, so it holds
// just the LEDs: #335's 2x sizing left half of it unused on every single-channel lamp
// (9 B per LED). A second channel added later that the parallel layout can't fit asks
// for the restart a count past g_led_cap already does (lm_set_led_parallel). Also
// derives board.max_leds: the largest total whose buffers still leave
// kHeapFloor free after the running board's kRuntimeHeapReserve.
static uint32_t led_buffer_bytes(uint32_t leds_n, uint32_t dma_n) {
  const uint32_t kBlock = 16;  // TLSF block header + alignment, per allocation
#if CONFIG_IDF_TARGET_ESP32P4
  return leds_n * sizeof(Rgb) + (uint32_t)ws2812_buffer_bytes(dma_n) + 2 * kBlock;  // the store: led_store_alloc
#else
  return leds_n * sizeof(Rgb) + (uint32_t)ws2812_buffer_bytes(dma_n) +
         (uint32_t)lm_led_store_bytes(leds_n) + 3 * kBlock;
#endif
}

// ...and the dithering buffers with them (g_hp, g_pdm_err): what `leds_n` LEDs take in all.
static uint32_t led_need_bytes(uint32_t leds_n, uint32_t dma_n) {
#if defined(LM_PDM)
#if CONFIG_IDF_TARGET_ESP32P4
  return led_buffer_bytes(leds_n, dma_n);  // the dithering buffers: dither_alloc, PSRAM
#else
  return led_buffer_bytes(leds_n, dma_n) + leds_n * 9 + 2 * 16;
#endif
#else
  return led_buffer_bytes(leds_n, dma_n);
#endif
}

// The transmit buffer (LEDs) for `cap` LEDs with `c0` and `c1` of them on the two strips: both
// leave in one parallel frame, as long as the longer one.
static uint32_t led_dma_leds(uint32_t cap, uint32_t c0, uint32_t c1) {
  const uint32_t two = 2 * (c0 > c1 ? c0 : c1);
  const uint32_t dma = two > cap ? two : cap;
  return dma > kMaxLeds ? kMaxLeds : dma;
}

// This boot's LED buffers, for the mesh's "too many LEDs to listen" (mesh_glue.h).
extern "C" uint32_t lm_led_cap_now() { return g_led_cap; }
extern "C" uint32_t lm_led_buffer_bytes_now() { return g_led_cap ? led_buffer_bytes(g_led_cap, g_led_dma) : 0; }

static void led_store_begin() {
  Preferences boot;
  boot.begin("ledmapper", true);  // read-only peek at the persisted counts
  int n0 = boot.getInt("hw_len0", 0), n1 = boot.getInt("hw_len1", 0);
  // Network LED channels (P4 Ethernet): sized with the strips' LEDs, but not
  // bound by the WS2812 per-channel cap and not in the transmit buffer.
  uint32_t cnet = 0;
#if defined(LM_NETOUT)
  for (int ch = 2; ch < 2 + NET_OUTPUT_CHANNELS; ch++) {
    char key[8];
    snprintf(key, sizeof key, "hw_len%d", ch);
    const int n = boot.getInt(key, 0);
    if (n > 0) cnet += (uint32_t)n;
  }
#endif
  boot.end();
  if (safe_start_active()) {
    if (n0 > (int)kSafeStartLeds || n1 > 0 || cnet > 0) safe_start_left_off("leds");
    if (n0 <= 0 || n0 > (int)kSafeStartLeds) n0 = (int)kSafeStartLeds;
    n1 = 0;
    cnet = 0;
  }
  const uint32_t kPerCh = LM_MAX_LEDS_PER_CHANNEL;
  uint32_t c0 = n0 > 0 ? ((uint32_t)n0 < kPerCh ? (uint32_t)n0 : kPerCh) : 0;
  uint32_t c1 = n1 > 0 ? ((uint32_t)n1 < kPerCh ? (uint32_t)n1 : kPerCh) : 0;
#if CONFIG_IDF_TARGET_ESP32P4
  // The link to the C6 first: it is the only way to reach this lamp. Its DMA buffers and its
  // drivers' reserve are static; this takes the rest (PSRAM). Then Ethernet's reserve, when
  // Ethernet is configured: it is how the network LEDs get their data, so a configuration
  // that doesn't fit costs strip LEDs, never Ethernet (net_arena.h). The LED buffers get what
  // is left of the internal DMA heap (esp_get_free_heap_size counts the PSRAM too).
  if (!link_reserve_buffers()) Log().printf("[led] no room for the C6 link's buffers\n");
#if defined(LM_NETOUT)
  if (!safe_start_active() && netout_app_stored_ethernet() && !net_arena_take_eth(0))
    Log().printf("[led] no room for Ethernet's reserve (%u B)\n", (unsigned)kNetArenaEthBytes);
#endif
  const uint32_t heap = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
  const uint32_t reserve = kP4DmaReserve;
#else
  const uint32_t heap = (uint32_t)esp_get_free_heap_size();
  const uint32_t reserve = kRuntimeHeapReserve + kHeapFloor;
#endif
  const uint32_t spare = heap > reserve ? heap - reserve : 0;
  // board.max_leds: the largest total (both channels balanced) the heap can size.
  uint32_t lo = 0, hi = kMaxLeds;
  while (lo < hi) {
    uint32_t mid = (lo + hi + 1) / 2;
    if (led_need_bytes(mid, mid) <= spare) lo = mid; else hi = mid - 1;
  }
  g_led_max_heap = lo < kDefaultLedCapacity ? kDefaultLedCapacity : lo;
  uint32_t cap = c0 + c1 + cnet > 0 ? c0 + c1 + cnet : kDefaultLedCapacity;
  if (cap > g_led_max_heap) cap = g_led_max_heap;  // a persisted config the heap outgrew
  const uint32_t configured = c0 + c1 + cnet;
  for (;;) {
    // The strips' share of `cap`, channel 0 first.
    if (c0 > cap) c0 = cap;
    if (c1 > cap - c0) c1 = cap - c0;
    // Unbalanced channels need a longer transmit buffer than max_leds assumes.
    if (cap <= kDefaultLedCapacity || led_need_bytes(cap, led_dma_leds(cap, c0, c1)) <= spare) break;
    cap = cap > kDefaultLedCapacity + 16 ? cap - 16 : kDefaultLedCapacity;
  }
  if (configured > cap) {
    // The configuration stays stored (the app reports led_capacity next to the counts, and
    // the user lowers them there); this boot drives the first `cap` LEDs.
    Log().printf("[led] %u LEDs configured, room for %u: the rest stay dark\n", (unsigned)configured, (unsigned)cap);
    if (lm_incident_capture)
      lm_incident_capture(lm_incident::kAllocFail, "leds_short", (int32_t)(configured - cap), 0);
  }
  uint32_t longest = c0 > c1 ? c0 : c1;
  uint32_t dma = cap;  // one channel (or none): one lane
  if (c0 > 0 && c1 > 0 && 2 * longest > dma) dma = 2 * longest;  // two: parallel
  if (dma > kMaxLeds) dma = kMaxLeds;
#if CONFIG_IDF_TARGET_ESP32P4
  // p4_internal_ram_budget.json's calibration, after link_reserve_buffers.
  Log().printf("[ram] DMA heap %u B before the LED buffers\n",
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
#endif
  leds = static_cast<Rgb *>(heap_caps_malloc(cap * sizeof(Rgb), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
  size_t store_bytes = lm_led_store_bytes(cap);
  uint8_t *store = led_store_alloc(store_bytes);
  if (!leds || !store || !lm_led_store_bind(store, store_bytes, cap)) {
    // Can't happen at boot with the floor above; never run without a buffer.
    Log().printf("[led] LED buffers for %u LEDs FAILED; falling back to 64\n", (unsigned)cap);
    free(leds);
    free(store);
    cap = dma = 64;
    leds = static_cast<Rgb *>(heap_caps_malloc(cap * sizeof(Rgb), MALLOC_CAP_INTERNAL));
    store_bytes = lm_led_store_bytes(cap);
    store = led_store_alloc(store_bytes);
    lm_led_store_bind(store, store_bytes, cap);
  }
  g_led_cap = cap;
  g_led_dma = dma;
#if defined(LM_PDM)
  // The dithering buffers (pdm.h): 16-bit content + the remainders, 9 B per LED.
  g_hp = static_cast<uint16_t *>(dither_alloc((size_t)cap * 3, sizeof(uint16_t)));
  g_pdm_err = static_cast<uint8_t *>(dither_alloc((size_t)cap * 3, 1));
  if (!g_hp || !g_pdm_err) {
    Log().printf("[led] dithering buffers FAILED (%u LEDs)\n", (unsigned)cap);
    abort();  // the effect path writes g_hp unconditionally
  }
#endif
  Log().printf("[led] capacity %u LEDs (configured %u+%u, tx buffer %u) = %u B; heap %u before, "
               "max %u LEDs\n",
               (unsigned)cap, (unsigned)c0, (unsigned)c1, (unsigned)dma,
               (unsigned)led_buffer_bytes(cap, dma), (unsigned)heap, (unsigned)g_led_max_heap);
}

#if defined(LM_NETSTACK)
// -- Wi-Fi rejoin policy glue (wifi_ffi.rs <-> netstack_transport) ------------------
static NetstackWifiPolicy to_ns(const LmWifiPolicy &p) {
  return NetstackWifiPolicy{p.mode, p.scan_cap_s, p.interval_s, p.decay_after_h,
                            p.sparse_interval_s};
}
static uint32_t g_wifi_pol_gen = 0;
static uint32_t g_wifi_unseen_saved = 0;

static void wifi_policy_begin() {
  uint8_t rec[18];
  size_t n = prefs.getBytesLength("wifi_pol") == sizeof rec ? prefs.getBytes("wifi_pol", rec, sizeof rec) : 0;
  LmWifiPolicy p;
  lm_wifi_policy_seed(n ? rec : nullptr, n, &p);
  g_wifi_pol_gen = lm_wifi_policy_gen();
  NetstackWifiPolicy np = to_ns(p);
  netstack_set_wifi_policy(&np);
  g_wifi_unseen_saved = prefs.getUInt("wifi_unseen", 0);
  netstack_set_unseen_base(g_wifi_unseen_saved);
  static const char *kModes[] = {"auto", "fixed", "manual", "offline"};
  Log().printf("[wifi] policy %s (cap %us, every %us, decay %uh -> %us)%s\n",
               kModes[p.mode <= 3 ? p.mode : 0], (unsigned)p.scan_cap_s, (unsigned)p.interval_s,
               (unsigned)p.decay_after_h, (unsigned)p.sparse_interval_s,
               g_wifi_unseen_saved ? " network unseen across reboots" : "");
}

// Every loop: apply + persist a policy change (protocol, console, or a provision that
// left offline), forward a rejoin request, publish the live link state + whether an
// update awaits confirmation, and persist the unseen-network clock (hourly).
static void poll_wifi_policy() {
  NetstackWifiPolicy np;
  if (netstack_take_policy_change(&np)) {
    LmWifiPolicy p = {np.mode, np.scan_cap_s, np.interval_s, np.decay_after_h,
                      np.sparse_interval_s};
    lm_wifi_policy_adopt(&p);
  }
  uint32_t gen = lm_wifi_policy_gen();
  if (gen != g_wifi_pol_gen) {
    g_wifi_pol_gen = gen;
    LmWifiPolicy p;
    uint8_t rec[18];
    lm_wifi_policy_get(&p, rec);
    np = to_ns(p);
    netstack_set_wifi_policy(&np);
    prefs.putBytes("wifi_pol", rec, sizeof rec);
    static const char *kModes[] = {"auto", "fixed", "manual", "offline"};
    Log().printf("[wifi] policy -> %s (saved)\n", kModes[p.mode <= 3 ? p.mode : 0]);
  }
  if (lm_wifi_take_rejoin()) netstack_wifi_rejoin();
  NetstackWifiStatus st;
  netstack_wifi_status(&st);
  LmWifiStatus ls;
  ls.state = st.state;
  ls.radio_on = st.radio_on;
  ls.decayed = st.decayed;
  ls.next_scan_s = st.next_scan_s;
  ls.scans = st.scans;
  ls.unseen_s = st.unseen_s;
  memcpy(ls.ssid, st.ssid, sizeof ls.ssid);
  lm_wifi_report(&ls);
  lm_wifi_set_ota_pending(ota_app_pending());
  // The decay clock: hourly while the network is missing, and back to 0 once seen.
  uint32_t u = st.unseen_s;
  if ((u == 0 && g_wifi_unseen_saved != 0) || u >= g_wifi_unseen_saved + 3600u) {
    g_wifi_unseen_saved = u;
    prefs.putUInt("wifi_unseen", u);
  }
}

// The loop task's priority, re-decided every loop. One below render whenever the link is
// joining / scanning / leasing / deriving a PMK / idle: none of that may delay a frame
// (wifi_cadence: zero late frames across every rejoin path); render leaves it at least
// the network's share of every frame (lm_fps_net_share_ms: >= 25% of its compute). AT
// render's priority while a wss session is up on a settled link (netstack_data_plane_active):
// the two then round-robin, so the session gets about half of a busy CPU instead of only
// render's sleeps — what the network had before #371 and what a 30 fps texture stream
// needs. A NEW client (mid-accept / mid-TLS-handshake) stays below render (D-460): render's
// reserved slice (lm_bg_work_begin) is what lets its handshake finish inside its timeout
// under a heavy effect.
// (Measured on hitl-rig-2, video_latency_netstack 30 fps / 120 s: see
// docs/design/wifi-rejoin-policy.md "Loop priority".) The loop sleeps 1 tick per pass,
// so an idle session costs render almost nothing; a rejoin always drops the session
// first (link reset clears it), so the rejoin path itself is never at render's level.
// Below render too while the littlefs writer task has a write under way: the erase or
// program it started stays pending in the flash while the writer waits, every cache miss
// suspends it, and loopTask passes round-robining with a frame (evicting the frame's code)
// stretched ~1.5 ms frames to 15-18 ms: late frames in every littlefs compaction
// (flash_render_netstack; per frame: render 8.3 ms CPU, loopTask 4.1 ms, xmit 1.5 ms).
// Below render, a due frame takes the CPU at once; loopTask still serves the network in
// render's sleeps, so a write never holds it (C13).
static void loop_priority_follow_data_plane() {
  static UBaseType_t s_prio = kRenderTaskPrio - 1;
  UBaseType_t want =
      netstack_data_plane_active() && !g_fs_writer_on ? kRenderTaskPrio : kRenderTaskPrio - 1;
  if (want != s_prio) {
    s_prio = want;
    vTaskPrioritySet(nullptr, want);
  }
}

// The radio's TX attenuation in dB below full power, as decimal text in littlefs, read at
// boot and set by "WIFI TXATTEN <dB>": a HITL rig whose DUT sits too close to its AP sets it.
static const char kTxAttenPath[] = "/lfs/wifi_txatten";
static constexpr uint32_t kTxAttenMaxDb = 25;  // the power byte's floor (0x00)
static uint8_t g_tx_atten_db = 0;
#if !defined(LM_LINK)
extern "C" uint32_t ns_mac_set_tx_atten(uint32_t atten_db);  // netstack wifi_sta_ffi.rs
// Apply g_tx_atten_db to the radio; writes the resulting power byte. Always true here.
static bool tx_atten_set(uint32_t *pwr) {
  *pwr = ns_mac_set_tx_atten(g_tx_atten_db);
  return true;
}
#else
// An LM_LINK (SDIO) build has no radio of its own: Wi-Fi runs on the link's C6, so there
// is nothing here to attenuate and the console reports the command as unsupported.
static bool tx_atten_set(uint32_t *) { return false; }
#endif
static void tx_atten_begin() {
  if (!fs_ok) return;
  FILE *f = fs_open(kTxAttenPath, "rb");
  if (f == nullptr) return;
  char txt[8] = {0};
  size_t n = fread(txt, 1, sizeof txt - 1, f);
  fclose(f);
  if (n == 0) return;
  uint32_t db = strtoul(txt, nullptr, 10);
  g_tx_atten_db = (uint8_t)(db > kTxAttenMaxDb ? kTxAttenMaxDb : db);
  uint32_t pwr = 0;
  if (!tx_atten_set(&pwr)) return;
  Log().printf("[wifi] TXATTEN %u dB from %s (power byte 0x%02x)\n", (unsigned)g_tx_atten_db,
                kTxAttenPath, (unsigned)pwr);
}

// Console lines "WIFI MODE …" / "WIFI REJOIN" / "WIFI STATUS" (the transport handles its
// own link diagnostics first and passes the rest here).
#if defined(CONFIG_IDF_TARGET_ESP32C6)
#include <soc/extmem_reg.h>  // EXTMEM_L1_CACHE_CTRL_REG: the cache's bus-shut bits
// The systimer guard's tick hook (clock_watch.h): the IRAM shim around the flash check.
// spi_flash_cache_enabled() alone is not enough: a flash operation SUSPENDS the C6 cache
// (cache_hal_suspend), which shuts its buses but leaves that flag set, so with flash
// auto-suspend off (any flash but the C6FH4's XMC, e.g. the GD25Q64 of splanc.mini's
// ESP32-C6-WROOM-1) this ran tick() from flash inside every flash read/write. The fetch
// faulted, and so did the flash-resident panic handler, until the interrupt watchdog reset
// the chip with nothing logged. The bus-shut bits are the cache's actual state.
void IRAM_ATTR cw::tick_hook() {
#if defined(LM_FLASH_SUSPEND)
  lm_one_pause_tick();  // before anything here can read flash (#867)
#endif
  if (REG_READ(EXTMEM_L1_CACHE_CTRL_REG) & (EXTMEM_L1_CACHE_SHUT_IBUS | EXTMEM_L1_CACHE_SHUT_DBUS)) return;
  if (spi_flash_cache_enabled()) tick();
}
#endif

#if CONFIG_IDF_TARGET_ESP32P4
// link_transport.cpp's (the C6 link); a P4 build without it has no front end to reset.
__attribute__((weak)) void link_force_c6_reset(void) {}
#ifdef LM_TRACKER_BENCH
// The tracker bench (--//firmware/p4:tracker_bench only; a released image has none of it).
// tracker_module.cpp's; an image without the tracker has none.
__attribute__((weak)) bool tracker_module_synth(int) { return false; }
// FLASH LOAD: until then, poll_flash_load() keeps a save in the writer.
static int64_t g_flash_load_until_us = 0;
// A 16 KB file saved again every 50 ms (latest wins in the queue: the writer is never idle),
// then removed. Loop task, full pass (fs_wq_put's one caller).
static void poll_flash_load() {
  static int64_t last_us = 0;
  static uint32_t saves = 0;
  static uint8_t *buf = nullptr;
  static const char kPath[] = "/lfs/bench_load.bin";
  if (g_flash_load_until_us == 0) return;
  const int64_t now = esp_timer_get_time();
  if (now >= g_flash_load_until_us) {
    g_flash_load_until_us = 0;
    fs_wq_put(kPath, nullptr, 0, nullptr, 0, true);
    Log().printf("[fs] flash load done: %u saves queued\n", (unsigned)saves);
    saves = 0;
    return;
  }
  if (now - last_us < 50000) return;
  if (buf == nullptr) {
    buf = static_cast<uint8_t *>(heap_caps_malloc(16384, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (buf == nullptr) return;
  }
  last_us = now;
  memset(buf, (int)(saves & 0xff), 16384);
  if (fs_wq_put(kPath, buf, 16384, nullptr, 0, false)) saves++;
}
#endif  // LM_TRACKER_BENCH
#endif
#if CONFIG_IDF_TARGET_ESP32P4
// HITL fault ("RAM HOLD", below): blocks of the shared internal DMA heap, chained through
// their first word, given back by a timer whatever else happens meanwhile.
static void *g_ram_held = nullptr;

static void ram_hold_end(void *) {
  while (g_ram_held) {
    void *next = *static_cast<void **>(g_ram_held);
    heap_caps_free(g_ram_held);
    g_ram_held = next;
  }
  Log().printf("[ram] hold over: %u B free\n",
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
}

static void ram_hold(uint32_t left, uint32_t secs) {
  static esp_timer_handle_t timer = nullptr;
  const esp_timer_create_args_t a = {.callback = ram_hold_end, .arg = nullptr, .dispatch_method = ESP_TIMER_TASK,
                                     .name = "ram_hold", .skip_unhandled_events = true};
  if (g_ram_held || (!timer && esp_timer_create(&a, &timer) != ESP_OK)) return;
  constexpr uint32_t kCaps = MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL;
  for (size_t n = 16 * 1024; n >= 64;) {
    const size_t free_now = heap_caps_get_free_size(kCaps);
    void *b = free_now > left + n ? heap_caps_malloc(n, kCaps) : nullptr;
    if (!b) {
      n /= 2;
      continue;
    }
    *static_cast<void **>(b) = g_ram_held;
    g_ram_held = b;
  }
  if (secs == 0 || secs > 120) secs = 120;
  esp_timer_start_once(timer, (uint64_t)secs * 1000000);
  Log().printf("[ram] console: holding for %u s: %u B free, largest block %u B\n", (unsigned)secs,
               (unsigned)heap_caps_get_free_size(kCaps), (unsigned)heap_caps_get_largest_free_block(kCaps));
}
#endif

void netstack_console_hook(const char *line, size_t len) {
  if (mini_board::console(line, len)) return;  // "MINI ..." (splanc.mini builds)
  // "kiosk off" / "kiosk status" (kiosk_ffi.rs): the USB recovery path.
  if (len >= 5 && strncasecmp(line, "kiosk", 5) == 0) {
    char kr[192];
    int32_t k = lm_kiosk_console(reinterpret_cast<const uint8_t *>(line) + 5, len - 5,
                                 reinterpret_cast<uint8_t *>(kr), sizeof kr);
    if (k < 0) {
      Log().printf("[kiosk] console: kiosk off | kiosk status\n");
      return;
    }
    Log().printf("%s\n", kr);
    poll_kiosk_config();  // persist an "off" now
    return;
  }
#if CONFIG_IDF_TARGET_ESP32P4
  // HITL faults for the P4's reserves (net_arena.h): "ETH PHY OFF" / "ETH PHY ON" (a cable
  // pulled and put back), "LINK RESET" (the C6 reset a lost link takes).
#if defined(LM_NETOUT)
  if (len >= 7 && strncasecmp(line, "ETH PHY", 7) == 0) {
    const bool on = len >= 10 && strncasecmp(line + 8, "ON", 2) == 0;
    Log().printf("[eth] console: PHY %s %s\n", on ? "on" : "off", eth_p4_phy_power(on) ? "ok" : "failed");
    return;
  }
#endif
  if (len >= 10 && strncasecmp(line, "LINK RESET", 10) == 0) {
    link_force_c6_reset();
    Log().printf("[link] console: resetting the front end\n");
    return;
  }
  // "RAM HOLD <bytes left> [s]": uses the shared internal DMA heap up to that, for s seconds
  // (60 unless given, 120 at most): what no setting may do to the link.
  if (len >= 8 && strncasecmp(line, "RAM HOLD", 8) == 0) {
    unsigned left = 0, secs = 60;
    sscanf(line + 8, "%u %u", &left, &secs);
    ram_hold(left, secs);
    return;
  }
  // The tracker bench (hitl_p4_tracker_bench.py): "TRACKER SYNTH INTERNAL|INTERNAL32|PSRAM"
  // runs the tracker task on a synthetic tracker, its stack in internal RAM (as released),
  // internal RAM at the old 32 KB (the reference), or PSRAM; "FLASH LOAD <s>" keeps the
  // file writer saving to flash for <s> seconds, as a burst of saved settings does.
#ifdef LM_TRACKER_BENCH
  if (len >= 13 && strncasecmp(line, "TRACKER SYNTH", 13) == 0) {
    const bool internal = len >= 22 && strncasecmp(line + 14, "INTERNAL", 8) == 0;
    const int mode = !internal ? 1 : (len >= 24 && strncmp(line + 22, "32", 2) == 0) ? 3 : 2;
    Log().printf("[tracker] console: synthetic tracker, stack in %s: %s\n",
                 mode == 1 ? "PSRAM" : mode == 3 ? "internal RAM (32 KB)" : "internal RAM",
                 tracker_module_synth(mode) ? "starting" : "not started (no tracker module, or already running)");
    return;
  }
  if (len >= 10 && strncasecmp(line, "FLASH LOAD", 10) == 0) {
    const int secs = len > 11 ? atoi(line + 11) : 0;
    g_flash_load_until_us = esp_timer_get_time() + (int64_t)(secs > 0 && secs <= 600 ? secs : 30) * 1000000;
    Log().printf("[fs] console: saving to flash for %d s\n", secs > 0 && secs <= 600 ? secs : 30);
    return;
  }
#endif  // LM_TRACKER_BENCH
#endif
  // "CLOCK STATUS" / "CLOCK RESTART" (clock_ffi.rs): the HITL / USB path. RESTART is a
  // soft reset (esp_restart) with a fresh carry record: the clock must survive it.
  // "CLOCK SNTP [NOW]" (sntp_ffi.rs): the network-time client's state / run a round now.
  if (len >= 10 && strncasecmp(line, "CLOCK SNTP", 10) == 0) {
    char sl[320];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    if (len >= 14 && strncasecmp(line + 11, "NOW", 3) == 0) lm_sntp_poll_now(esp_timer_get_time());
    size_t k = lm_sntp_status_line(esp_timer_get_time(), reinterpret_cast<uint8_t *>(sl), sizeof sl);
    xSemaphoreGive(player_mutex);
    Log().printf("%s\n", k > 0 ? sl : "[sntp] console: CLOCK SNTP | CLOCK SNTP NOW");
    return;
  }
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  // "CLOCK DAMAGE <unit 0|1> <bit>": the HITL fault injector for the systimer guard
  // (clock_watch.h). Clears every bit from <bit> up in one counter, as the field fault
  // did (bit 26: `millis() stepped -88081 ms`); the next tick must undo it.
  if (len >= 12 && strncasecmp(line, "CLOCK DAMAGE", 12) == 0) {
    unsigned unit = 0, bit = 26;
    sscanf(line + 12, "%u %u", &unit, &bit);
    if (unit > 1 || bit < 1 || bit > 51) {
      Log().printf("[mono] console: CLOCK DAMAGE <0|1> <1..51>\n");
      return;
    }
    const uint64_t before = cw::read_unit((int)unit);
    cw::load_unit((int)unit, before & ((1ull << bit) - 1));
    Log().printf("[mono] damage unit=%u bit=%u %llx->%llx\n", unit, bit,
                  (unsigned long long)before, (unsigned long long)(before & ((1ull << bit) - 1)));
    return;
  }
#endif
  if (len >= 6 && strncasecmp(line, "CLOCK ", 6) == 0) {
    if (len >= 13 && strncasecmp(line + 6, "RESTART", 7) == 0) {
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      lm_clock_save(g_clock_carry);
      xSemaphoreGive(player_mutex);
      Serial.printf("[clock] restarting (soft reset)\n");  // direct: flushed before the restart
      Serial.flush();
      lm_planned_restart();
    }
    char cl[240];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    size_t k = lm_clock_status_line(reinterpret_cast<uint8_t *>(cl), sizeof cl);
    xSemaphoreGive(player_mutex);
    Log().printf("%s\n", k > 0 ? cl : "[clock] console: CLOCK STATUS | CLOCK RESTART");
    return;
  }
  // "POWER ON|OFF|TOGGLE|STATUS [INSTANT]" (power_ffi.rs): the HITL / USB path.
  if (len >= 6 && strncasecmp(line, "POWER ", 6) == 0) {
    char pr[64];
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    int32_t k = lm_power_console(reinterpret_cast<const uint8_t *>(line) + 6, len - 6, millis(),
                                 reinterpret_cast<uint8_t *>(pr), sizeof pr);
    xSemaphoreGive(player_mutex);
    Log().printf("%s\n", k < 0 ? "[power] console: POWER ON|OFF|TOGGLE|STATUS [INSTANT]" : pr);
    return;
  }
#if defined(LM_BOARD_ID)
  // "BOARD [xiao-c6|default]": which board this is (board_id.h), persisted in NVS and
  // applied at once without a restart (board_apply_live): a XIAO's RF switch, the LED pins
  // and the board descriptor. The HITL rig sends it after each flash (hitl-flash, like
  // WIFI TXATTEN) to the units its catalog marks as XIAOs.
  if (len >= 5 && strncasecmp(line, "BOARD", 5) == 0 &&
      (len == 5 || line[5] == ' ' || line[5] == '\r')) {
    lm_board::Board want = g_board;
    if (len > 6 && !lm_board::parse(line + 6, len - 6, &want)) {
      Log().printf("[board] console: BOARD [xiao-c6|default] (now %s)\n", lm_board::name(g_board));
      return;
    }
    if (want == g_board) {
      Log().printf("[board] %s (active)\n", lm_board::name(g_board));
      return;
    }
    if (want == lm_board::Board::kDefault) {
      prefs.remove("board");
    } else {
      prefs.putString("board", lm_board::name(want));
    }
    board_apply_live(want);
    Log().printf("[board] %s applied (saved for the next boot)\n", lm_board::name(want));
    return;
  }
#endif
#if defined(LM_MESH_DEVKEY)
  if (len >= 4 && strncasecmp(line, "SAFE", 4) == 0) {
    safe_console(line + (len > 5 ? 5 : 4), len > 5 ? len - 5 : 0);
    return;
  }
#endif
  // Console answers go through Log(): a direct Serial.printf is dropped whole when the USB
  // buffer is full (the netstack build's TX timeout is 0), and the asker waits in vain.
  // "WIFI TXATTEN [<dB> [temp]]": the TX power cap, persisted (kTxAttenPath), "0" = full
  // power. "temp" applies it until the next reset without touching the persisted value, so
  // a test that lifts a rig's cap can't leave the board at full power if it dies: any reset
  // (the release park, a flash, a crash) brings the rig's cap back.
  if (len >= 12 && strncasecmp(line, "WIFI TXATTEN", 12) == 0) {
#if defined(LM_LINK)
    Log().printf("[wifi] TXATTEN unsupported (the radio is the link's C6)\n");
    return;
#endif
    bool temp = false;
    if (len > 13) {
      char *end = nullptr;
      uint32_t db = strtoul(line + 13, &end, 10);
      if (db > kTxAttenMaxDb) db = kTxAttenMaxDb;
      while (end != nullptr && *end == ' ') end++;
      temp = end != nullptr && strncasecmp(end, "temp", 4) == 0;
      g_tx_atten_db = (uint8_t)db;
      if (!temp) {
        char txt[8];
        int k = snprintf(txt, sizeof txt, "%u\n", (unsigned)db);
        bool ok = fs_ok && (db == 0 ? (remove(kTxAttenPath), true)
                                    : fs_write_file(kTxAttenPath, reinterpret_cast<uint8_t *>(txt), (size_t)k));
        if (!ok) Log().printf("[wifi] TXATTEN: not persisted (littlefs)\n");
      }
    }
    uint32_t pwr = 0;
    tx_atten_set(&pwr);
    Log().printf("[wifi] TXATTEN %u dB%s (power byte 0x%02x)\n", (unsigned)g_tx_atten_db,
                  temp ? " until reset" : "", (unsigned)pwr);
    return;
  }
  if (len < 5) return;
  char reply[200];
  int32_t n = lm_wifi_console(reinterpret_cast<const uint8_t *>(line) + 5, len - 5,
                              reinterpret_cast<uint8_t *>(reply), sizeof reply);
  if (n < 0) {
    Log().printf("[wifi] console: WIFI MODE <auto|fixed|manual|offline> [cap=S] [every=S] "
                  "[decay=H] [sparse=S] [force] | WIFI REJOIN | WIFI STATUS | WIFI SCAN | "
                  "WIFI DHCP | WIFI GIVEUP | WIFI SCANMISS <n> | WIFI TXATTEN [<dB> [temp]]\n");
    return;
  }
  Log().printf("%s\n", reply);
}
#endif

#if defined(LM_FLASH_SUSPEND)
// The flash's JEDEC id and whether erase auto-suspend is on (setup), for welcome.features.
static uint32_t g_flash_jedec = 0;
static bool g_flash_suspend = false;
#endif

// -- the boot-progress mark (boot_mark.h) ---------------------------------------------------
// This boot's mark lives in RTC no-init RAM (the OTA loader keeps that block out of its heap).
// A constructor starts it before app_main, so a boot that dies before setup() says "startup".
// .rtc_noinit.lm_kept.*: inside the prefix the OTA loader keeps (ld/esp32c6_iram_to_flash.txt).
__attribute__((section(".rtc_noinit.lm_kept.0_boot_mark"))) static lm_bootmark::Mark g_boot_mark;
static lm_bootmark::Mark g_boot_prev;  // the previous boot's, as found
static uint32_t g_boot_rom_pc;         // the ROM's saved PC for the reset that started this boot
static uint32_t g_boot_setup_done_ms;  // millis() when setup() returned (0 = not yet / done)
extern "C" uint32_t g_saved_pc __attribute__((weak));  // rom.ld (C6/P4; not the C3): set at boot
// The incident ring (incident.h, when linked): weak, so images without one skip the record.
extern "C" void lm_incident_boot(void) __attribute__((weak));
extern "C" bool lm_incident_capture(uint8_t kind, const char *tag, int32_t arg, uint8_t code)
    __attribute__((weak));

__attribute__((constructor)) static void boot_mark_start() {
  g_boot_rom_pc = &g_saved_pc ? g_saved_pc : 0;
  lm_bootmark::begin(&g_boot_mark, &g_boot_prev, lm_bootmark::fw_id(LM_GIT_COMMIT_SHORT));
}

// Free heap as each boot step starts (and at kLoop, when setup() is done): the per-step heap
// cost of boot, printed once as `[heap] steps` (docs/design/ram-refactor.md).
#if CONFIG_IDF_TARGET_ESP32P4
static constexpr uint32_t kBootStepCaps = MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL;  // (PSRAM never runs short)
#else
static constexpr uint32_t kBootStepCaps = MALLOC_CAP_DEFAULT;  // = esp_get_free_heap_size
#endif
static uint32_t g_boot_step_heap[lm_bootmark::kLoop + 1];
#if defined(LM_MESH_DEVKEY)
static uint16_t g_boot_step_ms[lm_bootmark::kLoop + 1];  // dev images: when it was reached
#endif
static inline void boot_step(uint16_t s) {
  if (s <= lm_bootmark::kLoop) g_boot_step_heap[s] = heap_caps_get_free_size(kBootStepCaps);
#if defined(LM_MESH_DEVKEY)
  if (s <= lm_bootmark::kLoop) g_boot_step_ms[s] = (uint16_t)millis();
#endif
  lm_bootmark::step(&g_boot_mark, s);
}
// One line: the free heap at each step that was reached, "step:bytes".
static void boot_step_heap_log() {
  char line[256];
  int n = snprintf(line, sizeof line, "[heap] steps");
  for (uint16_t s = 0; s <= lm_bootmark::kLoop && n > 0 && n < (int)sizeof line; s++) {
    if (g_boot_step_heap[s] == 0) continue;
    n += snprintf(line + n, sizeof line - n, " %u:%u", (unsigned)s, (unsigned)g_boot_step_heap[s]);
  }
  Log().printf("%s\n", line);
#if defined(LM_MESH_DEVKEY)
  n = snprintf(line, sizeof line, "[boot] steps ms");
  for (uint16_t s = 0; s <= lm_bootmark::kLoop && n > 0 && n < (int)sizeof line; s++) {
    n += snprintf(line + n, sizeof line - n, " %u:%u", (unsigned)s, (unsigned)g_boot_step_ms[s]);
  }
  Log().printf("%s\n", line);
#endif
}

// esp_restart (an OTA handoff, a rename, a reboot request): a planned end, nothing to report.
// The panic path restarts without the shutdown handlers, so a crash keeps its step.
static void boot_mark_on_restart() { boot_step(lm_bootmark::kClean); }

// The panic handler's hook (incident.cpp's esp_panic_handler wrap calls it when linked): the
// faulting PC, kept for the next boot's report. Plain stores only.
extern "C" void lm_bootmark_on_panic(uint32_t pc, uint16_t exception) {
  lm_bootmark::panic_pc(&g_boot_mark, pc, exception);
}

// Once, early in setup(): say how the previous boot ended if it died before finishing (a log
// line + an incident record), and check the loader still keeps all of our RTC block.
static void boot_mark_report() {
  esp_register_shutdown_handler(boot_mark_on_restart);
#if defined(SOC_RTC_DRAM_LOW)
  extern char _rtc_noinit_end[];
  // The retained device log goes last on purpose (too big for the kept prefix; it is lost
  // across a loader stay): everything before it must fit (tests/test_rtc_keep.py).
  const uintptr_t log_at = (uintptr_t)&lm_devlog::g_keep_store;
  const uintptr_t end = log_at + sizeof lm_devlog::g_keep_store == (uintptr_t)_rtc_noinit_end
                            ? log_at
                            : (uintptr_t)_rtc_noinit_end;
  const uintptr_t used = end - (uintptr_t)SOC_RTC_DRAM_LOW;
  if (used > lm_bootmark::kKeepBytes)
    Log().printf("[boot] WARNING: .rtc_noinit records end at %u B but the loader keeps %u: lost across it\n",
                 (unsigned)used, (unsigned)lm_bootmark::kKeepBytes);
#endif
  if (!lm_bootmark::died(g_boot_prev)) return;
  lm_bootmark::Mark m = g_boot_prev;
  // Not seen by the loader (an app -> app reset, no rollback): what this boot can see itself.
  if (!(m.flags & lm_bootmark::kFlagLoaderSeen)) {
    m.rst = (uint8_t)esp_reset_reason();
    if (!(m.flags & lm_bootmark::kFlagPanicPc)) m.pc = g_boot_rom_pc;
  }
  char line[160];
  lm_bootmark::format(m, line, sizeof line);
  Log().printf("[boot] previous boot %s%s\n", line,
               (m.flags & lm_bootmark::kFlagLoaderSeen) ? " (rolled back; seen by the loader)" : "");
  if (lm_incident_boot) lm_incident_boot();  // idempotent: the ring must be up to take a record
  if (lm_incident_capture) {
    char tag[12];
    snprintf(tag, sizeof tag, "boot@%s", lm_bootmark::step_name(m.step));
    lm_incident_capture(lm_bootmark::kIncidentKind, tag, (int32_t)m.pc, m.rst);
  }
}

// loopTask, every pass: kStableMs after setup() returned, the boot counts as finished.
static void boot_mark_poll() {
  if (g_boot_setup_done_ms != 0 && millis() - g_boot_setup_done_ms >= lm_bootmark::kStableMs) {
    g_boot_setup_done_ms = 0;
    boot_step(lm_bootmark::kClean);
  }
}

#if defined(LM_SENSORS) && defined(LM_NETSTACK) && defined(CONFIG_IDF_TARGET_ESP32C6)
// The saved driver loads after the first join, not in setup(): with the mesh's block set aside
// first, a driver loaded at boot left the Wi-Fi 1.2-1.8 KB of DMA-capable heap at its start, and
// the boot scan's probe requests were refused (45 x 236 B at 580+580). The boot scan runs in
// setup() (wifi_scan_cache), so it is done by the first pass. The driver loads at the first
// lease, at once when no network is stored, and at the latest kDrvBootWaitMs after setup:
// a touch sensor may be the only way to operate a lamp that never gets a network (offline, a
// wrong password, the router gone), so it never waits for the join to give up.
static uint32_t g_drv_boot_at = 0;  // when setup() deferred it (| 1), 0: nothing pending
constexpr uint32_t kDrvBootWaitMs = 5000;
static void drv_boot_poll() {
  if (g_drv_boot_at == 0) return;
  const bool due = netstack_leased() || !netstack_creds_ready() || millis() - g_drv_boot_at >= kDrvBootWaitMs;
  if (!due || xSemaphoreTake(player_mutex, 0) != pdTRUE) return;  // (render busy: next pass)
  const uint32_t waited = millis() - g_drv_boot_at;
  g_drv_boot_at = 0;
  fs_replay(kDriverPath);
  xSemaphoreGive(player_mutex);
  Log().printf("[drv] saved driver tried %lu ms after boot's setup (%s)\n", (unsigned long)waited,
               netstack_leased() ? "joined" : netstack_creds_ready() ? "join not finished" : "no network stored");
}
#endif

#if !CONFIG_IDF_TARGET_ESP32P4 && LM_OTA_FAULT != 2
// Start the render task, once the rhythm's early task has let go of its stack. It never gets other
// memory: a mesh lamp with many LEDs has none to spare. The early task is only in the way while it
// writes the count; if that takes longer than `wait_ms`, setup() goes on and loop() tries again.
static bool g_render_launched = false;
static void render_task_launch(uint32_t wait_ms) {
  static StaticTask_t s_tcb;
#if defined(LM_NETSTACK) && !defined(LM_LINK)
  if (!rhythm_task_gone(wait_ms)) {
    if (wait_ms) Log().printf("[rhythm] the light waits for the count\n");
    return;
  }
#endif
  g_render_launched = true;
  xTaskCreateStatic(render_task, "render", kRenderTaskStack, nullptr, kRenderTaskPrio,
                    lm_rhythm::fixed(g_render_stack), &s_tcb);
}
#endif

#if defined(LM_LINK)
// The P4's bare start (#2435; safe_start_core.h): what a confirmed image does when it crashed
// in normal and in safe starts. It reads no settings: littlefs is never mounted (kiosk.cfg,
// the map, the effect, the hardware config stay untouched and apply again at the next normal
// start), and of NVS only the OTA and safe-start namespaces (ota_app_boot, safe_start_boot).
// No brightness, tracker, render task or player state from storage: one black frame on the
// default LED pin, then the C6 link (its own update check included) and the OTA arms.
static void bare_start_setup() {
  heap_caps_register_failed_alloc_callback(on_heap_alloc_failed);
  boot_step(lm_bootmark::kLedStore);
  led_store_begin();
  boot_step(lm_bootmark::kLedInit);
  if (ws2812_init(g_hw_gpio0, g_hw_gpio1, g_led_dma)) {
    fill_rgb(leds, g_led_cap, Rgb::Black);
    ws2812_show(reinterpret_cast<const uint8_t *>(leds), g_led_cap, 0);  // black, and stays so
  }
  boot_step(lm_bootmark::kPlayerInit);
  player_mutex = xSemaphoreCreateMutex();
  tex_mutex = xSemaphoreCreateMutex();
  lm_player_init(g_led_cap);  // empty: hello answers without any player state from storage
  safe_start_publish();       // Welcome.safe_start: waiting_for_update
  boot_step(lm_bootmark::kNetwork);
  netstack_setup();  // the C6 link, and the C6's own update when it runs an older front end
  boot_step(lm_bootmark::kTasks);
  g_render_parked = true;  // no render task: a planned restart has none to wait for
}

// loop() in a bare start: the link, the OTA arms (a reply's planned restart included) and the
// way back (a trial normal start once nothing has gone on for a while).
static void bare_start_loop() {
  netstack_loop();
  // After the pause, an update reaching new offsets holds the trial off for kBareUpdateHoldMs at
  // most, connected clients for kBareHoldMs, all of them together (safe_start_core.h).
  static uint32_t s_progress = 0;
  const uint32_t progress = ota_app_progress();
  const bool active = progress != s_progress;
  s_progress = progress;
  safe_start_poll(link_front_end_up(), false, false, link_kiosk_conns() != 0, active);
  ota_app_poll(false, true, true);
  vTaskDelay(pdMS_TO_TICKS(5));
}
#endif

void setup() {
  boot_step(lm_bootmark::kSetup);
  boot_step(lm_bootmark::kConsole);
  // The device log's keep ring first (devlog.h): what the last reset left, this boot's marker.
  lm_devlog::boot();
#if !defined(LM_LINK)
  // OTA (docs/design/ota.md), then safe start (docs/design/safe-start.md): nothing that can
  // crash goes before these two. A start from the loader is marked valid here (trial.h), and
  // from then on only safe start's count ends a crash loop: a crash between the two would
  // restart the lamp without end, with neither Bluetooth nor the loader to reach it by.
  boot_step(lm_bootmark::kOtaBoot);
  ota_app_boot();
  {
    // The loader only if it can be reached there: else a crash loop stays in the
    // app, reachable over Bluetooth between crashes (ota_app.h ota_app_loader_reachable).
    const bool loader = ota_app_has_loader() && ota_app_loader_reachable();
    if (safe_start_boot(true, loader) == lm_safestart::Start::kLoader) ota_app_to_loader();
  }
  boot_step(lm_bootmark::kConsole);
#endif
  Serial.begin(115200);
  // Logging is async (serial_log.h): Log() only appends to an in-RAM ring, and
  // the low-priority drain task started below does the actual Serial writes — so
  // a blocking write on a disconnected/backpressured console can NEVER stall the
  // LED render loop (the old freeze) or any other task. That in turn lets us keep
  // a generous TX timeout for RELIABLE delivery, since only the idle-time drain
  // task ever pays it: writes complete in microseconds when a host is draining,
  // and block at most this long (then the ring overwrites its oldest bytes) when
  // serial is disconnected.
  Serial.setTxTimeoutMs(100);
  log_drain_start();
  // The incident ring (incident.cpp): kept across a soft reset, cleared by a power-on. Before
  // boot_mark_report(), which records a boot that died into it (its own call is then a no-op).
  if (lm_incident_boot) lm_incident_boot();
  boot_mark_report();
#if !defined(LM_LINK)
  ota_app_restore_version();
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  // Keep esp_timer monotonic: a 1 kHz check that undoes a systimer step (clock_watch.h).
  esp_register_freertos_tick_hook(cw::tick_hook);
#endif
#if defined(LM_FLASH_SUSPEND)
  // Flash auto-suspend (PR-41, desk D-459): before anything writes the flash, so a littlefs
  // erase or program never stalls the render task (code keeps running from flash while the
  // controller suspends the erase). Only on the flash it was measured on (C6FH4's XMC).
  {
    uint32_t jedec = 0;
    boot_step(lm_bootmark::kFlashSuspend);
    const int fs = lm_flash_auto_suspend_enable(&jedec);
    g_flash_jedec = jedec;
    g_flash_suspend = fs == LM_FLASH_SUSPEND_ON;
    uint8_t trs_us = 0;
    const int sfdp = lm_flash_sfdp_verdict(&trs_us);  // the P4's SFDP check (#1925); 0xFF elsewhere
    Log().printf("[flash] auto-suspend %s jedec=%06lx sfdp=%d trs_us=%u\n",
                 fs == LM_FLASH_SUSPEND_ON                  ? "on"
                 : fs == LM_FLASH_SUSPEND_UNSUPPORTED_FLASH ? "off (flash not supported)"
                 : fs == LM_FLASH_SUSPEND_OLD_CHIP          ? "off (chip too old)"
                 : fs == LM_FLASH_SUSPEND_NO_SFDP           ? "off (SFDP shows no suspend)"
                 : fs == LM_FLASH_SUSPEND_SETUP_FAILED      ? "off (setup failed)"
                                                            : "off (no flash driver)",
                 (unsigned long)jedec, sfdp == 0xFF ? -1 : sfdp, (unsigned)trs_us);
  }
#endif
  // Self-report WHY we last reset, first thing each boot. A clean power-on/USB reset is
  // expected; a PANIC/INT_WDT/TASK_WDT/BROWNOUT means the firmware actually crashed. This
  // one line disambiguates "device rebooted" from "device merely went unreachable" without
  // needing a special non-resetting serial capture (an fx_bench "board unreachable" was long
  // assumed to be a reboot; it was a netstack wedge — the chip never reset).
  {
    esp_reset_reason_t rr = esp_reset_reason();
    const char *n = rr == ESP_RST_POWERON    ? "POWERON"
                    : rr == ESP_RST_SW        ? "SW"
                    : rr == ESP_RST_PANIC     ? "PANIC"
                    : rr == ESP_RST_INT_WDT   ? "INT_WDT"
                    : rr == ESP_RST_TASK_WDT  ? "TASK_WDT"
                    : rr == ESP_RST_WDT       ? "WDT"
                    : rr == ESP_RST_BROWNOUT  ? "BROWNOUT"
                    : rr == ESP_RST_DEEPSLEEP ? "DEEPSLEEP"
                    : rr == ESP_RST_USB       ? "USB"
                                              : "OTHER";
    Log().printf("[boot] reset_reason=%s (%d)\n", n, (int)rr);
  }
#if defined(LM_FLASH_SUSPEND) && CONFIG_IDF_TARGET_ESP32C6
  // The last panic's first exception (panic_nest.c, #2109). NESTED: its handler faulted (the
  // flash unreadable) and panic_nest reset the chip; the stock panic print never happened.
  if (lm_panic_note.magic == LM_PANIC_NOTE_NESTED || lm_panic_note.magic == LM_PANIC_NOTE_FIRST) {
    Log().printf("[panic] last panic: mcause=%lx mepc=%08lx mtval=%08lx%s nested_mepc=%08lx\n",
                 (unsigned long)lm_panic_note.mcause, (unsigned long)lm_panic_note.mepc,
                 (unsigned long)lm_panic_note.mtval,
                 lm_panic_note.magic == LM_PANIC_NOTE_NESTED ? " (its handler faulted: reset)" : "",
                 (unsigned long)lm_panic_note.nested_mepc);
  }
  lm_panic_note.magic = 0;
#endif
#if defined(LM_LINK)
  // OTA (docs/design/ota.md): the health deadline of a fresh install.
  boot_step(lm_bootmark::kOtaBoot);
  ota_app_boot();
  // Safe start (docs/design/safe-start.md): after failed starts in a row, one without the
  // saved settings that can cause them.
  // A P4's way out is its C6, once that has run our front end. No loader to hand over to.
  // bare_ok: a confirmed image only; a fresh one's health check decides (rollback wins).
  safe_start_boot(link_had_front_end(), /*has_loader=*/false, /*bare_ok=*/!ota_app_pending());
  if (safe_start_bare()) {
    bare_start_setup();
    return;
  }
#if defined(LM_P4_CRASH_UNLESS_BARE)
  // TEST IMAGE (#2435 board proof): every normal and safe start crashes here, 4 s in, as a
  // confirmed image that crashes early would. Never shipped. The loop ends by itself even
  // if the bare start never came: after 16 crashes in a row (an RTC count of its own,
  // started again at a power-on reset like the safe-start streak; a host's port open
  // pulses EN) it stops crashing and runs on. Logged where the [safe] lines go.
  {
    static RTC_NOINIT_ATTR uint32_t crash_magic, crash_n;
    if (crash_magic != 0xC4A5B00Fu || esp_reset_reason() == ESP_RST_POWERON) {
      crash_magic = 0xC4A5B00Fu;
      crash_n = 0;
    }
    if (crash_n < 16) {
      crash_n++;
      Log().printf("[safe] test image: crashing on purpose in 4 s (start=%s, crash %u of 16)\n",
                   safe_start_active() ? "safe" : "normal", (unsigned)crash_n);
      vTaskDelay(pdMS_TO_TICKS(4000));
      abort();
    }
    Log().printf("[safe] test image: 16 crashes, no bare start: running on\n");
  }
#endif
  if (safe_start_active() && g_n_modules > 0) {
    g_n_modules = 0;
    safe_start_left_off("tracker");
  }
#endif
#if defined(LM_MESH_DEVKEY)
  safe_fault_at(kSafeFaultCrashEarly);
#endif
#if LM_OTA_FAULT == 1
  // Fault-injection build (HITL OTA gate): crash at boot, every boot.
  Log().printf("[ota] LM_OTA_FAULT=1: crashing at boot (fault-injection build)\n");
  delay(200);
  abort();
#endif
  // Capture the exact size of any failing allocation — above all the mbedtls TLS
  // session on a fragmented heap (-0x7F00) — with a rough backtrace to its call
  // site. Registered before anything allocates so no early failure is missed.
  heap_caps_register_failed_alloc_callback(on_heap_alloc_failed);
  // WS2812 driver on LED_DATA_PIN (replaces FastLED's blocking clockless driver).
  // Frames are staged into its own buffer (the transmit snapshot), so the async
  // transmit task never reads `leds` while the render task fills it.
  boot_step(lm_bootmark::kLedStore);
  led_store_begin();
  // FX debugger (fxdbg.rs): the output stage its snapshots read back.
  lm_fxdbg_bind_output(reinterpret_cast<const uint8_t *>(leds), g_led_cap,
                       reinterpret_cast<const uint8_t *const *>(&g_lut), &g_brightness);
  boot_step(lm_bootmark::kLedInit);
#if defined(LM_BOARD_ID)
  board_begin();  // before the LED driver claims GPIO14 and before the radio starts
#endif
  if (!ws2812_init(g_hw_gpio0, g_hw_gpio1, g_led_dma)) {
    Log().printf("[led] ws2812 RMT init FAILED (backend=%s)\n", ws2812_backend());
  }
  // No global hardware dimming. Output brightness is owned by the software
  // control: cc_apply() nscale8's content by g_brightness (set over the protocol
  // via set_brightness). A hardware scale would also dim the RAW calibration
  // patterns (counting probe / mapping gray-code), which must reach the wire at
  // their exact known values for the camera + logic-analyzer to decode.
  // (No render task yet, so `leds` is free to use as boot scratch.)
  fill_rgb(leds, g_led_cap, Rgb::Black);
  ws2812_show(reinterpret_cast<const uint8_t *>(leds), g_led_cap, 0);  // blank the strip
  // Boot self-test: drive ONE pixel on each channel so a silent transmit
  // failure on channel 1 (GPIO14) shows up in the boot log, independent of the
  // logic-analyzer tap. leds[0] -> ch0, leds[1] -> ch1 (count0==1 splits).
  leds[0] = Rgb(1, 0, 0);
  leds[1] = Rgb(0, 0, 1);
  ws2812_show(reinterpret_cast<const uint8_t *>(leds), 1, 1);
  Log().printf("[led] ws2812 backend=%s channels=%d ch0_err=0x%x ch1_err=0x%x\n",
               ws2812_backend(), ws2812_channels(), ws2812_last_error(0), ws2812_last_error(1));
  fill_rgb(leds, g_led_cap, Rgb::Black);
  ws2812_show(reinterpret_cast<const uint8_t *>(leds), g_led_cap, 0);  // re-blank
  // Bring up the async transmit task + its completion gate (starts "available"
  // so the first led_show_async proceeds without waiting). Priority one above
  // the render task so a kick preempts, starts the DMA, and yields right back.
  boot_step(lm_bootmark::kPlayerInit);
  xmit_done = xSemaphoreCreateBinary();
  xSemaphoreGive(xmit_done);
  // Static stack + TCB (never the shared heap): sized from the static bound above.
  static StackType_t xmit_stack[kXmitTaskStack / sizeof(StackType_t)];
  static StaticTask_t xmit_tcb;
  xmit_task_handle = xTaskCreateStatic(xmit_task, "xmit", kXmitTaskStack, nullptr,
                                       kRenderTaskPrio + 1, xmit_stack, &xmit_tcb);

  // Guards every call into the single-threaded Rust core; must exist before
  // either the message handler or the render task can touch it.
  player_mutex = xSemaphoreCreateMutex();
  tex_mutex = xSemaphoreCreateMutex();
  lm_player_init(g_led_cap);
  safe_start_publish();
  lm_kiosk_set_rng(kiosk_rng);  // the kiosk's guest pass (D-715)
  lm_set_led_limits(g_led_cap, g_led_max_heap);
  // The longest channel the transmit buffer sends in parallel with the other (PARLIO:
  // ws2812_init's max_leds / 2; 0 = no such limit): two channels past it ask for a
  // restart to resize.
  lm_set_led_parallel(ws2812_parallel_leds());
  lm_set_never_gpios(lm_pins::kNever, sizeof lm_pins::kNever / sizeof *lm_pins::kNever);
  // Install this board's static capability descriptor (GPIO safety catalog + LED
  // modes), compiled from board_caps.textproto and embedded in the image, so the
  // app's Hardware Setup pin picker reflects THIS board. Ignored if it can't
  // decode — the app falls back to a built-in catalog.
#if defined(LM_BOARD_ID)
  if (g_board == lm_board::Board::kXiaoC6) {
    lm_set_board_caps((const uint8_t *)board_caps_xiao_binaryproto, board_caps_xiao_binaryproto_len);
  } else
#endif
    lm_set_board_caps((const uint8_t *)board_caps_binaryproto, board_caps_binaryproto_len);
#ifdef LM_OSC_BENCH
  // Bench image: measure on-device, log, and halt — never brings up the radios.
  run_osc_bench();
#endif
#ifdef LM_FX_JIT_BENCH
  // JIT A/B image (FUG-125): measure shade() with the JIT off vs on, log, halt.
  run_fx_jit_bench();
#endif
  // Restore a previously-mapped fixture from flash (LittleFS) before serving.
  boot_step(lm_bootmark::kFsRestore);
  brightness_restore();  // before the effect, and before a kiosk's own
  fs_begin_and_restore();
#if defined(LM_NETSTACK)
  lm_mode_boot();  // memory-mode tracking starts from what the replay restored
#endif
  // Bring up the color-correction LUT (from flash if present, else the default)
  // before the render task starts, so the first frame is already corrected.
  boot_step(lm_bootmark::kColorClock);
  color_correction_begin();

  prefs.begin("ledmapper");
#if defined(LM_NETSTACK) && !defined(LM_LINK)
  rhythm_task_start();
#endif
  clock_begin();  // the wall clock: the zone from NVS, the time across a soft reset
  schedule_begin();  // the rules from /lfs/sched.pb (they fire once the clock is valid)
  loop_begin();  // the loops + a run in progress (it resumes in sync on the first poll)

  // Device identity: factory MAC (the same address the BLE advertisement uses)
  // + a display/BLE name. The default name "Led Widget <6-hex>" comes from an
  // FNV-1a hash of the MAC; a user-set name persisted in NVS overrides it.
  // Resolved BEFORE WiFi comes up so the AP SSID + hostname derive from it.
  boot_step(lm_bootmark::kIdentity);
  uint8_t macb[6] = {0};
#if defined(LM_LINK)
  esp_read_mac(macb, ESP_MAC_EFUSE_FACTORY);  // the P4 has no BT MAC (its radio is the C6's)
#else
  esp_read_mac(macb, ESP_MAC_BT);
#endif
  char macstr[18];
  snprintf(macstr, sizeof macstr, "%02X:%02X:%02X:%02X:%02X:%02X", macb[0], macb[1], macb[2],
           macb[3], macb[4], macb[5]);
  uint32_t namehash = 2166136261u;
  for (int i = 0; i < 6; i++) namehash = (namehash ^ macb[i]) * 16777619u;
  char defname[33];
  snprintf(defname, sizeof defname, "Led Widget %06lX", (unsigned long)(namehash & 0xFFFFFF));
  String stored = prefs.getString("name", "");
  const char *name = stored.length() > 0 ? stored.c_str() : defname;
  strncpy(g_device_name, name, sizeof g_device_name - 1);
  g_device_name[sizeof g_device_name - 1] = 0;
  // AP SSID "<name>-AP" + the DNS-safe <hostname> for mDNS/DHCP, both derived
  // from the configured name (FUG-83).
  names_from_identity();

  // WiFi: AP+STA. The soft-AP is always up (bench access + the fallback
  // when no LAN is joined); stored credentials (BLE-provisioned via
  // Improv) additionally join the user's network so the HOSTED app can
  // reach the player (the AP-only onboarding was a dead end: a phone on
  // the AP routes everything there and the hosted app can never load).
  lm_wifi::finish_pair(prefs);
  String ssid = prefs.getString("ssid", "");
#if !defined(LM_NETSTACK)
  WiFi.mode(WIFI_AP_STA);
  // Set both hostnames before the netifs come up: STA before begin() (the DHCP
  // client name the router shows), AP before softAP().
  WiFi.setHostname(g_hostname);
  WiFi.softAPsetHostname(g_hostname);
  WiFi.softAP(g_ap_ssid, kApPassword);
  softap_up = true;
  // Rebind the :81/:80 listeners on every STA (re)join — see on_sta_got_ip.
  WiFi.onEvent(on_sta_got_ip, ARDUINO_EVENT_WIFI_STA_GOT_IP);
  if (ssid.length() > 0) {
    WiFi.begin(ssid.c_str(), prefs.getString("pass", "").c_str());
    sta_joining = true;
    sta_join_started = millis();
  }
  // mDNS responder: makes <hostname>.local resolve to the device (STA + AP).
  mdns_begin_or_update();
#endif  // !LM_NETSTACK

  lm_player_set_identity(reinterpret_cast<const uint8_t *>(macstr), strlen(macstr),
                         reinterpret_cast<const uint8_t *>(g_device_name), strlen(g_device_name));
  // Build info stamped in at build time (FUG-126): the full git commit + dirty
  // flag + release version, echoed in every welcome so the app can show + link
  // the device's build.
#if defined(LM_OTA_TEST_B)
  // The HITL OTA gate's "B" image: same code, a version string it can tell apart.
  static const char kFwVersion[] = LM_VERSION "+b";
#else
  static const char kFwVersion[] = LM_VERSION;
#endif
  lm_player_set_build_info(reinterpret_cast<const uint8_t *>(LM_GIT_COMMIT), strlen(LM_GIT_COMMIT),
                           LM_GIT_DIRTY, reinterpret_cast<const uint8_t *>(kFwVersion),
                           strlen(kFwVersion));
  lm_player_set_last_reset(last_reset_reason());
#if defined(LM_FLASH_SUSPEND)
  {
    // The app and agent read the flash and its auto-suspend from welcome.features (PR-41).
    char ff[32];
    int fn = snprintf(ff, sizeof ff, "flash_%06lx_suspend_%s", (unsigned long)g_flash_jedec,
                      g_flash_suspend ? "on" : "off");
    if (fn > 0 && fn < (int)sizeof ff) lm_player_set_extra_feature(reinterpret_cast<const uint8_t *>(ff), (size_t)fn);
  }
#endif
  Log().printf("[player] identity %s / \"%s\" ap \"%s\" host %s.local build %s%s\n", macstr,
               g_device_name, g_ap_ssid, g_hostname, LM_GIT_COMMIT_SHORT,
               LM_GIT_DIRTY ? "-dirty" : "");
  // Hardware output config (GPIO + wire color order): seed the player + RMT
  // driver from NVS (or led_config.h defaults) before the render task starts, so
  // the first welcome echoes the real hardware and the first frame uses the
  // configured color order. Runs synchronously — the transmit task is idle until
  // render_task starts, so a GPIO reconfigure here can't race a push.
  boot_step(lm_bootmark::kHardwareConfig);
  hardware_config_begin();
#if defined(LM_NETOUT)
  // Ethernet + network outputs: after the hardware config (its LED pins and the
  // network channels' counts), before the render task.
  netout_app_begin(g_led_cap, player_mutex);
#endif
  boot_step(lm_bootmark::kSensors);
  topic_pub_begin();
#if defined(LM_SENSORS)
  // Sensor core (docs/design/sensor-core.md): probe the I2C IMU pins (compile-time
  // defaults, NVS-overridable) and start the sensor task only if one answers.
  // Absent sensor = ~1 ms of probing, no residual heap. After the hardware config
  // so a pin shared with an LED output disables the sensor instead.
  {
    // The stored map's capture profile (§7.5), if any.
    uint8_t prof[192];
    size_t prof_len = prefs.isKey("cap_prof") ? prefs.getBytes("cap_prof", prof, sizeof prof) : 0;
    if (prof_len > 0) lm_capture_profile_seed(prof, prof_len);
    g_cap_prof_gen = lm_capture_profile_gen();
    uint8_t cal[96];
    size_t cal_len = 0;
    if (prefs.isKey("sens_cal")) cal_len = prefs.getBytes("sens_cal", cal, sizeof cal);
    // The hardware RTC's config and last write-back (rtc_ffi.rs), probed in sensor_begin.
    lm_rtc_configure(prefs.getUShort("rtc_cfg", 0), prefs.getLong64("rtc_wb", 0));
    // splanc.mini: PD contract, LED rail, eFuse ports, monitors, and the Qwiic port's power,
    // which must be up before sensor_begin probes the sensor bus there (no-op elsewhere).
    mini_board::begin();
    sensor_begin(prefs.getInt("sens_en", LM_SENSOR_ENABLED) != 0,
                 lm_pins::usable(prefs.getInt("sens_sda", LM_SENSOR_SDA), LM_SENSOR_SDA),
                 lm_pins::usable(prefs.getInt("sens_scl", LM_SENSOR_SCL), LM_SENSOR_SCL),
                 lm_pins::usable(prefs.getInt("sens_int", LM_SENSOR_INT), LM_SENSOR_INT), g_hw_gpio0, g_hw_gpio1,
                 cal_len ? cal : nullptr, cal_len);
    // The driver that was running (kDriverPath), now that the driver host is installed.
    // Under the player mutex like a live submit_driver (render may already run).
    // A member's mesh block first, so the saved driver can't take its one piece (mesh_glue.h).
    if (lm_mesh_reserve_boot) lm_mesh_reserve_boot();
    if (fs_ok && safe_start_active()) {
      safe_start_left_off("driver");
    } else if (fs_ok) {
#if defined(LM_NETSTACK) && defined(CONFIG_IDF_TARGET_ESP32C6)
      g_drv_boot_at = millis() | 1;  // loaded after the first join (drv_boot_poll)
#else
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      fs_replay(kDriverPath);
      xSemaphoreGive(player_mutex);
#endif
    }
  }
#endif

  // BLE Improv onboarding. On the netstack build this MUST run before netstack_setup()
  // (the BT controller has to init before we hijack the MAC so our radio config wins).
  boot_step(lm_bootmark::kBle);
#if defined(LM_MESH_DEVKEY)
  const bool radio = !safe_fault_armed(kSafeFaultNoWayOut);
  if (radio)
#endif
    improv_ble_begin(g_device_name,
                     ssid.length() > 0 ? IMPROV_STATE_PROVISIONING : IMPROV_STATE_AUTHORIZED);

#if !defined(LM_NETSTACK)
  http.on("/", []() {
    http.sendHeader("Cache-Control", "no-store");  // cert-rotation safety
    http.send(200, "text/html", landing_html);
  });
  http.on("/healthz", []() { http.send(200, "text/plain", "ok"); });
  http.begin();
  ws_listener.begin();
  // Bring up TLS on :443 with this device's OWN key: load-or-generate the
  // per-device key (NVS-persisted; FUG-90 — nothing secret ships in the .bin),
  // self-sign a boot cert for it, then start the server. If either step fails
  // under early-boot heap pressure, :443 stays down and reissue_cert_for_lan
  // brings it up after the LAN join (loop()'s reconcile retries).
  if (load_or_gen_dev_key() && issue_boot_cert()) {
    wss_start();  // TLS player on :443 for the hosted https app (direct, no relay)
  }
#else
  // This device's own TLS identity (EC P-256 key + self-signed cert), loaded from littlefs
  // or — first boot / after an erase — generated NOW, before the WiFi bring-up below, so
  // it's ready long before a lease (and :443) exists: nobody can be mid-connect yet, the
  // render task hasn't started, and the radio is already on (improv_ble_begin above), so
  // the HW RNG is a true RNG. Measured on the C6 (HW ECC): see device_cert's log line.
  // A failure here leaves :443 closed and netstack_loop retries on a backoff.
  boot_step(lm_bootmark::kTls);
  device_cert_begin(macstr, fs_ok ? &kTlsStore : nullptr);
  // The WiFi credentials a previous provision stored (lm_store_wifi_credentials, once that
  // network leased): rejoin on our own after a reboot or a firmware update. Before this the
  // netstack kept them in RAM only, so every update/power cut needed a re-provision.
  netstack_restore_credentials(ssid.c_str(), prefs.getString("pass", "").c_str());
  // The Wi-Fi rejoin policy (wifi_ffi.rs): applied before the transport starts, so an
  // offline-mode unit never starts its radio. Plus how long the network had already gone
  // unseen before this boot (the auto policy's decay clock survives power cycles).
  boot_step(lm_bootmark::kNetwork);
  wifi_policy_begin();
  tx_atten_begin();  // the TX power cap (a HITL rig's close-range DUT), before the radio starts
  // Heapless transport: our own MAC/WPA2/CCMP/DHCP/TCP + the per-device TLS server on :443.
#if defined(LM_MESH_DEVKEY)
  if (radio)
#endif
    netstack_setup();
#if defined(LM_NETOUT)
  netout_app_start_ethernet();  // after the link, whose driver it must not starve
#endif
#endif

  // Drive the LEDs from a dedicated high-priority task so the pattern cadence
  // no longer rides on loop()'s cooperative WiFi/HTTP/BLE servicing.
  boot_step(lm_bootmark::kTasks);
#if LM_OTA_FAULT == 2
  // Fault-injection build (HITL OTA gate): never render, so the health check fails.
  Log().printf("[ota] LM_OTA_FAULT=2: render task not started (fault-injection build)\n");
#else
  power_begin();
#if CONFIG_IDF_TARGET_ESP32P4
  task_wdt_setup();
#endif
#if CONFIG_IDF_TARGET_ESP32P4
  // Render on core 0 and the dual-core worker on core 1 (fx_smp.rs): unpinned, the
  // two could land on the same core and take turns instead.
  smp_start();
  static StaticTask_t render_tcb;
  xTaskCreateStaticPinnedToCore(render_task, "render", kRenderTaskStack, nullptr, kRenderTaskPrio,
                                g_render_stack, &render_tcb, 0);
#else
  render_task_launch(lm_rhythm::kHandoverMs);
#endif
#endif
#if !defined(LM_NETSTACK)
  // Native OSC input: a low-priority UDP listener that drives live uniforms
  // (FUG-121). Independent of the WS/TLS player path; binds now and receives
  // once the LAN is up. (Not on the netstack build: no UDP receive path yet.)
  xTaskCreate(osc_task, "osc", kOscTaskStack, nullptr, tskIDLE_PRIORITY + 1, nullptr);
#endif
#if defined(LM_NETSTACK)
  // The heapless netstack is serviced on THIS (Arduino loop) task; the vendor build
  // uses IDF net tasks. It runs ONE priority below render: whatever the netstack does
  // (PBKDF2, the join, EAPOL, TLS, sweeps) can never delay a frame, and render always
  // leaves it time — every frame sleeps to the next frame start, and a frame that
  // overran its period sleeps >= max(4 ms, 25% of its cost) (firmware/fps). It used to
  // run AT render's priority (when a FULL-perf sweep rendered back-to-back with a
  // 1-tick yield and a priority-1 loop was starved); time-sliced 1:1 with render, its
  // CPU work stretched frames whenever both were runnable (wifi_cadence on hitl-rig-2:
  // a heavy effect's frames 184 -> 196 ms during PBKDF2, a light one's 12 -> 15 ms
  // around 4-way retries). Sensors (5) stay below both.
  //
  // EXCEPT while a wss session is streaming (loop_priority_follow_data_plane, every
  // loop): then the loop shares render's priority again. Below render the loop only ran
  // in render's sleeps — under a light effect at 80 fps that is ~25 % of the CPU, and a
  // 30 fps texture stream outran it (video_latency_netstack on hitl-rig-2: loop gaps of
  // 135-145 ms, the receive window advertised zero 300+ times, the session closed).
  vTaskPrioritySet(nullptr, kRenderTaskPrio - 1);
#endif
  for (int i = 0; i < g_n_modules; i++) {
    Log().printf("[module] %s\n", g_modules[i]->name);
    if (g_modules[i]->begin) g_modules[i]->begin();
  }
  Log().printf("[heap] boot done: internal free %u, largest block %u; PSRAM free %u\n",
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
               (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
               (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
  // Boot is done: from here on every heap allocation is attributed to its call site
  // (heap_census.cpp; read over JTAG, never reported by the DUT).
  lm_heap_freeze();
  boot_step(lm_bootmark::kLoop);  // clean after kStableMs of loop() (boot_mark_poll)
  boot_step_heap_log();
  g_boot_setup_done_ms = millis() | 1;
}

#if !defined(LM_NETSTACK)
// Improv provisioning state machine (Arduino task; BLE callbacks only latch).
static void provisioning_poll() {
  // Improv Identify (the connect picker's Blink): a brief blink on every output.
  if (improv_ble_take_identify()) player_identify_start();
  char ssid[33], pass[65];
  if (improv_ble_take_credentials(ssid, sizeof ssid, pass, sizeof pass)) {
    Log().printf("[player] provisioning: joining \"%s\"\n", ssid);
    prefs.putString("ssid", ssid);
    prefs.putString("pass", pass);
    // Notify PROVISIONING BEFORE kicking off the join: WiFi.begin() churns the
    // radio (scan + association) and a BLE notify fired into that churn is prone
    // to being dropped on the single-core C6's WiFi/BLE coexistence. Report the
    // state change while the radio is still calm, then start associating.
    improv_ble_set_state(IMPROV_STATE_PROVISIONING);
    WiFi.disconnect();
    WiFi.begin(ssid, pass);
    sta_joining = true;
    sta_join_started = millis();
  }
  // Deferred post-join demote: reclaim the soft-AP heap and re-sign the wss cert
  // for the LAN IP. Held off (see the join branch) until the central has taken
  // the PROVISIONED result and disconnected — or the grace window lapses — so the
  // BLE-disrupting teardown never races the provisioning notifications.
  if (sta_demote_pending &&
      (!improv_ble_central_connected() || millis() - sta_provisioned_at > kProvisionGraceMs)) {
    sta_demote_pending = false;
    // Now that the LAN is reachable, drop the soft-AP and go STA-only: the AP
    // netif + its buffers are pure overhead once joined, and the C6 needs that
    // heap back for the ~17 KB mbedTLS handshake buffer (wss on :443 was OOMing
    // with AP+STA+BLE all resident).
    if (softap_up) {
      WiFi.softAPdisconnect(true);
      WiFi.mode(WIFI_STA);
      softap_up = false;
      Log().printf("[player] soft-AP down; STA-only, heap=%u max=%u\n",
                   (unsigned)esp_get_free_heap_size(), heap_largest());
    }
    // Re-sign the wss cert with this IP in the SAN so browsers will take the
    // trust exception (the build-time cert has none → fatal alert / ERR_TIMED_OUT).
    reissue_cert_for_lan();
  }
  if (!sta_joining) return;
  if (WiFi.status() == WL_CONNECTED) {
    sta_joining = false;
    String url = "http://" + WiFi.localIP().toString() + "/";
    Log().printf("[player] joined, %s\n", url.c_str());
    // Improv spec order: publish the RPC result (the redirect URL) FIRST, then
    // advance Current State to Provisioned — a client that keys on the state
    // change must find the result already readable.
    improv_ble_send_redirect(url.c_str());
    improv_ble_set_state(IMPROV_STATE_PROVISIONED);
    // We still owe the soft-AP teardown + cert re-sign, but those drop an active
    // BLE link — do them only once the central has taken the result and left (or
    // the grace window lapses). Report PROVISIONED now, disrupt BLE later.
    sta_demote_pending = true;
    sta_provisioned_at = millis();
  } else if (millis() - sta_join_started > kStaJoinTimeoutMs) {
    sta_joining = false;
    Log().println("[player] STA join failed; clearing stored credentials");
    // Bad credentials would wedge every future boot in a join loop — drop
    // them; the soft-AP stays up and the device stays re-provisionable.
    prefs.remove("ssid");
    prefs.remove("pass");
    WiFi.disconnect();
    improv_ble_set_error(IMPROV_ERROR_UNABLE_TO_CONNECT);
    improv_ble_set_state(IMPROV_STATE_AUTHORIZED);
  }
}
#endif  // !LM_NETSTACK

#if defined(LM_NETSTACK)
// Track the device through the memory-mode model (docs/design/memory-regions.md), LOG-ONLY:
// each loop hands lm_mode_observe what the transport can see; the player side adds its own
// facts. A transition the model refuses is logged ONCE per (state, event, reason) - the
// counters in LM_MODE keep the full tally for a JTAG read - and the firmware's behaviour is
// unchanged. Cheap when nothing changed (a few compares).
static void mode_observe() {
  // Every 10 ms, not every 1 ms loop, and a try-lock, never a wait: render_task holds the
  // player mutex for a whole frame, and loopTask (same priority) blocking on it every
  // tick cost ~3k cycles per tick inside long frames (fx_bench addM +43k/frame). The
  // inputs are levels, not edges, and change on 100 ms+ scales, so a skipped or busy
  // loop just observes on a later one.
  static uint32_t last_ms = 0;
  uint32_t now = millis();
  if (now - last_ms < 10) return;
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  last_ms = now;
  LmNetObserved net = {netstack_creds_ready(), netstack_leased(), improv_ble_central_connected(),
                       netstack_ws_open(), upload_active};
  LmModeRefusal r[4];
  uint32_t n = lm_mode_observe(&net, (int64_t)now, r, 4);
  xSemaphoreGive(player_mutex);
  static uint32_t logged[32];
  static uint8_t nlogged = 0;
  for (uint32_t i = 0; i < n && i < 4; i++) {
    uint32_t key = r[i].state << 16 | r[i].event << 8 | r[i].why;
    bool seen = false;
    for (uint8_t k = 0; k < nlogged; k++) seen |= logged[k] == key;
    if (seen || nlogged >= sizeof logged / sizeof logged[0]) continue;
    logged[nlogged++] = key;
    // state bits: 0-1 wifi (0 unprov, 1 scan, 2 joined), 2 ble central, 3 wss,
    // 4-6 activity (0 idle, 1 mapping, 2 effect, 3 +video, 4 upload), 7 map.
    Log().printf("[mode] model refused event=%u why=%u in state=0x%02x (log-only)\n",
                 (unsigned)r[i].event, (unsigned)r[i].why, (unsigned)r[i].state);
  }
}
#endif

#if defined(LM_LINK)
// The front end's identity (LK_OP_NAME, link_transport.cpp): the C6 owns the device name
// and the MAC the app knows it by (BLE, mDNS), so the P4's Welcome reports those. Loop task.
extern "C" void lm_link_identity(const char *mac, const char *name) {
  // The MAC too: the name alone matches after every reboot (it's kept here), and then the
  // Welcome would carry this chip's MAC instead of the one the app and the bridge trust.
  static char applied_mac[18];
  if (strncmp(name, g_device_name, sizeof g_device_name) == 0 && strncmp(mac, applied_mac, sizeof applied_mac) == 0)
    return;
  strncpy(applied_mac, mac, sizeof applied_mac - 1);
  const bool renamed = strncmp(name, g_device_name, sizeof g_device_name) != 0;
  strncpy(g_device_name, name, sizeof g_device_name - 1);
  g_device_name[sizeof g_device_name - 1] = 0;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_player_set_identity(reinterpret_cast<const uint8_t *>(mac), strlen(mac),
                         reinterpret_cast<const uint8_t *>(g_device_name), strlen(g_device_name));
  xSemaphoreGive(player_mutex);
  if (renamed) prefs.putString("name", g_device_name);
  Log().printf("[player] identity from the front end: %s \"%s\"\n", mac, g_device_name);
}

// The front end's features (its HELLO, link_transport.cpp; LK_FE_* in link_codec.h). A C6
// front end that runs the mesh layer makes this fixture a mesh member (docs/design/mesh.md
// §8.2): the Welcome then says "mesh", so the app shows its mesh section (the front end
// answers get_mesh / mesh_admin itself). The P4 has no other run-time feature (flash
// auto-suspend's is the C6 players'). Loop task; applied when it changes.
// The Welcome's run-time features from the C6 front end (link_transport.cpp, at its HELLO):
// "mesh" and "mesh_gw" from its LK_FE_* bits, "fe:<hex>" its image (the first 4 bytes of its
// ELF SHA-256), and "fe_stale" when that isn't the front end this P4 carries (it couldn't be
// updated: the app says so instead of failing quietly).
static uint32_t g_fe_bits = 0;
static uint8_t g_fe_sha4[4] = {};
static bool g_fe_known = false, g_fe_current = true;
// The lamp is about to update it (link_transport.cpp older_update_poll): "fe_update" in place
// of "fe_stale", which tells people it couldn't be updated.
static bool g_fe_update_due = false;
// With "fe_stale": this board has no way in for the P4 ("fe_usb"), so the next firmware
// update won't bring it either.
static bool g_fe_usb_only = false;

static void frontend_features_apply() {
  const bool mesh = g_fe_bits & 1;  // LK_FE_MESH
  // LK_FE_MESH_GW: the front end is the mesh gateway too (relay_main.cpp mesh_send), so the
  // app may route whole-mesh control through this fixture ("mesh_gw"; 1.19 front ends: no).
  const bool gw = mesh && (g_fe_bits & 2);
  // LK_FE_WAY_OUT: it takes the off/on rhythm this P4 counts (poll_power_rhythm).
  const char *way = mesh && (g_fe_bits & 16) ? ",mesh_way_out" : "";
  // The extra features, comma-separated (Player::set_extra_feature).
  char f[64];
  int n = snprintf(f, sizeof f, "%s%s", gw ? "mesh,mesh_gw" : mesh ? "mesh" : "", way);
  if (g_fe_known) {
    n += snprintf(f + n, sizeof f - n, "%sfe:%02x%02x%02x%02x%s", n ? "," : "", g_fe_sha4[0], g_fe_sha4[1],
                  g_fe_sha4[2], g_fe_sha4[3], g_fe_current      ? ""
                  : g_fe_update_due ? ",fe_update"
                  : g_fe_usb_only   ? ",fe_stale,fe_usb"
                                    : ",fe_stale");
  }
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_player_set_extra_feature(reinterpret_cast<const uint8_t *>(f), strlen(f));
  xSemaphoreGive(player_mutex);
}

extern "C" void lm_link_frontend_features(uint32_t bits) {
  static int32_t applied = -1;
  const bool mesh = bits & 1;
  const bool gw = mesh && (bits & 2);
  const int32_t now = (int32_t)mesh | ((int32_t)gw << 1) | (int32_t)(bits & 16);
  g_fe_bits = bits;
  if (now == applied) return;
  applied = now;
  frontend_features_apply();
  Log().printf("[player] front end features 0x%02x: mesh %s gateway %s\n", (unsigned)bits, mesh ? "on" : "off",
               gw ? "on" : "off");
}

extern "C" void lm_link_frontend_update_due(bool due) {
  if (g_fe_update_due == due) return;
  g_fe_update_due = due;
  frontend_features_apply();
}

extern "C" void lm_link_frontend_usb_only(bool usb_only) {
  if (g_fe_usb_only == usb_only) return;
  g_fe_usb_only = usb_only;
  frontend_features_apply();
}

extern "C" bool lm_link_schedule_quiet(uint32_t ms) {
  if (xSemaphoreTake(player_mutex, 0) != pdTRUE) return false;
  const bool quiet = lm_sched_quiet(ms);
  xSemaphoreGive(player_mutex);
  return quiet;
}

extern "C" void lm_link_frontend_image(const uint8_t *sha4, int current) {
  if (g_fe_known && memcmp(g_fe_sha4, sha4, 4) == 0 && g_fe_current == (current != 0)) return;
  memcpy(g_fe_sha4, sha4, 4);
  g_fe_known = true;
  g_fe_current = current != 0;
  frontend_features_apply();
  Log().printf("[player] front end image %02x%02x%02x%02x: %s\n", sha4[0], sha4[1], sha4[2], sha4[3],
               g_fe_current ? "the one this firmware carries" : "NOT the one this firmware carries (fe_stale)");
}

// One player message from front-end session `src` (link_transport.cpp maps the sessions onto
// kiosk connections): gated as that connection, so the owner's kiosk_unlock holds for the
// session that sent it only (as on a C6 player, whose wss and BLE are separate connections).
extern "C" int lm_link_dispatch(uint32_t src, const uint8_t *in, size_t len, const uint8_t **reply) {
  g_kiosk_src = (uint8_t)src;
  int n = lm_ws_dispatch(in, len, reply);
  g_kiosk_src = LM_KIOSK_SRC_WSS;
  return n;
}

// The mesh's time base, mapped onto this chip's clock by the front end (LK_OP_TIMEBASE,
// link_mesh.h): what lm_mesh_tb's put / clear / align do on a C6 player, in one go. Loop task.
extern "C" void lm_link_timebase(bool set, int64_t epoch_ms, int32_t shift_ms, bool align) {
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  lm_time_base_put(set ? epoch_ms : 0, set, set ? shift_ms : 0);
  g_tb_align = set && align;
  xSemaphoreGive(player_mutex);
}

// Writes of /lfs/fx.pb so far: the front end refetches it (LK_MQ_EFFECT_FILE) when it moves.
extern "C" uint32_t lm_link_fx_gen() { return g_fx_gen; }
#endif

bool lm_module_osc_send(const uint8_t *data, size_t len) {
#if defined(LM_NETSTACK)
  return netstack_osc_send(data, len);
#else
  (void)data;
  (void)len;
  return false;
#endif
}

// Loop task, between frames (player_module.h): each module's pool values, under the player mutex (a try-lock:
// mid-frame, the next pass does it).
static void modules_publish() {
  if (g_n_modules == 0 || xSemaphoreTake(player_mutex, 0) != pdTRUE) return;
  for (int i = 0; i < g_n_modules; i++) {
    if (g_modules[i]->publish) g_modules[i]->publish();
  }
  xSemaphoreGive(player_mutex);
}


// loop() keeps only the netstack call in its own frame: everything else is in the out-of-line
// loop_pre / loop_mid_frame / loop_post, whose locals (the status line's buffers, the inlined
// pollers') then sit on the stack only while they run. Inlined, they made loop() a 1,136 B
// frame under netstack_loop, loopTask's deepest path (stack_bound_test).
__attribute__((noinline)) static void loop_pre();
#if defined(LM_NETSTACK)
__attribute__((noinline)) static void loop_mid_frame();
#endif
__attribute__((noinline)) static void loop_post();
void loop() {
#if defined(LM_LINK)
  if (safe_start_bare()) {
    boot_mark_poll();
    bare_start_loop();
    return;
  }
#endif
  loop_pre();
#if defined(LM_NETSTACK)
  if (g_render_in_frame) {
    if (netstack_service_due()) LOOP_TIMED("netstack_mid", netstack_loop());
    loop_mid_frame();
    return;
  }
  LOOP_TIMED("netstack", netstack_loop());  // RX drain + DHCP + BLE-Improv join + TLS/WS pump (dispatched shared)
#endif
  loop_post();
}

static void loop_pre() {
  boot_mark_poll();
  heap_fail_print();
#if !CONFIG_IDF_TARGET_ESP32P4 && LM_OTA_FAULT != 2
  if (!g_render_launched) render_task_launch(0);
#endif
#if defined(LM_NETSTACK)
  big_reply_free();
#endif
  // loop() now only services the network stacks; the LEDs are driven by
  // render_task (started in setup), decoupled from this cooperative cycle.
  {  // the incident ring's loop clock (incident.h): the gap since the previous pass began
    static uint32_t s_pass_ms = 0;
    const uint32_t now = millis();
    if (s_pass_ms != 0 && lm_incident_loop_gap) lm_incident_loop_gap(now - s_pass_ms);
    if (s_pass_ms != 0) g_tm.loop_gap(now - s_pass_ms);  // the telemetry's stall counters
    s_pass_ms = now;
  }
  if (g_hw_reconfig_result != 0) {
    const int8_t r = g_hw_reconfig_result;
    g_hw_reconfig_result = 0;
    Log().printf(r > 0 ? "[hw] RMT reconfigured to gpio=%d/%d\n"
                       : "[hw] RMT reconfigure to gpio=%d/%d FAILED\n",
                 g_hw_reconfig_done_gpio0, g_hw_reconfig_done_gpio1);
#if defined(LM_BOARD_ID)
    // The LED driver parks the pins it leaves; a board's own pins (the XIAO's antenna
    // select was LED channel 1's GPIO14) go back to the levels the board needs.
    board_drive_pins();
#endif
  }
  if (g_reboot_at_ms && (int32_t)(millis() - g_reboot_at_ms) >= 0) {
    Log().printf("[boot] planned restart (LED buffers resized or storage reset)\n");
    lm_planned_restart();
  }
#if !defined(LM_NETSTACK)
  if (sta_relisten_pending) {
    // The STA (re)acquired an IP; the old listeners died with the netif. Rebind
    // so :81 (bench ws) + :80 (landing/http) accept again after a provisioning
    // rejoin or an AP_STA->STA demote. Safe to call when already listening.
    sta_relisten_pending = false;
    ws_listener.end();
    ws_listener.begin();
    http.stop();
    http.begin();
    Log().printf("[player] STA got IP; re-listening on :81 + :80\n");
  }
  http.handleClient();
  ws_poll();
  provisioning_poll();
  player_ble_poll();  // drain + reply to any player-protocol frame received over BLE
  // Keep the served TLS cert's SAN matching the live STA IP. provisioning_poll's
  // demote issues the first LAN cert, but that one attempt can fail under
  // early-boot heap pressure (ledmapper_selfsign needs a few KB free) and the IP
  // can change later (DHCP re-lease / reconnect) — either leaves a cert the
  // browser rejects with a fatal alert, breaking connect-by-IP. Reconcile here
  // so it self-heals once heap recovers or the IP settles. Throttled: on a
  // persistent failure reissue only retries every few seconds (it returns before
  // touching the server, so no churn), and once the IP matches it's a no-op.
  static uint32_t last_cert_reconcile = 0;
  if (WiFi.status() == WL_CONNECTED && (uint32_t)WiFi.localIP() != g_cert_ip &&
      millis() - last_cert_reconcile > 5000) {
    last_cert_reconcile = millis();
    reissue_cert_for_lan();
  }
#else
  // loopTask during a render frame. While a wss client is up the loop runs AT render's
  // priority and the two round-robin on every tick, and loop() never parks on the render
  // mutex (live control: a message must not wait in the RX ring for a whole frame). But a
  // full pass every tick inside the frame — policy, OTA, BLE, status, the netstack timers
  // — evicted the effect's code from the flash cache and stretched every frame (fx_bench
  // +11..+22 % frame cycles; rig-1 absfM 1.557 -> 1.90 M). Mid-frame, run the netstack only
  // when it has work (netstack_service_due: a frame in the RX ring — decode, dispatch, live
  // mailbox, ack — or data in the TCP send window, whose pump and RTO resend a lost ack);
  // everything else waits for the frame to end, as before the try-locks, when the loop sat
  // on the mutex for the rest of the frame.
#endif
}

#if defined(LM_NETSTACK)
static void loop_mid_frame() {
  {
    // Modules' poll() needs no mutex and keeps its own schedule (the tracker's poses
    // out, 30 Hz): a frame fills nearly all of a 60 fps period, so waiting for the gap
    // between frames starved it for seconds at a time.
    for (int i = 0; i < g_n_modules; i++) {
      if (g_modules[i]->poll) g_modules[i]->poll();
    }
    // Sleep until the frame ends (render gives the mutex: the full pass runs at once, as
    // when the loop blocked on it) or the next RX poll is due. Polling on every tick still
    // cost +4 % frame cycles on a 10 ms frame (each wake is a context switch plus
    // flash-cache refills for the effect); every kMidFramePollMs it is ~1 %, and a message
    // waits at most that long in the RX ring.
    if (xSemaphoreTake(player_mutex, pdMS_TO_TICKS(kMidFramePollMs)) == pdTRUE)
      xSemaphoreGive(player_mutex);
  }
}
#endif

static void loop_post() {
#if defined(LM_NETSTACK)
  LOOP_TIMED("modules_publish", modules_publish());
  for (int i = 0; i < g_n_modules; i++) {
    if (g_modules[i]->poll) g_modules[i]->poll();
  }
  LOOP_TIMED("wifi_policy", poll_wifi_policy());
#if CONFIG_IDF_TARGET_ESP32P4 && defined(LM_TRACKER_BENCH)
  poll_flash_load();
#endif
  loop_priority_follow_data_plane();
  LOOP_TIMED("mode_observe", mode_observe());
  // A held direct load done (persist it, free its copy) or never started (D-680). On the
  // full pass only: a persist writes flash, which must not land inside a render frame.
  // Until its outcome is taken the next held load can't come due (staged_due).
  LOOP_TIMED("held_load", poll_held_load());
#if defined(LM_SENSORS) && defined(CONFIG_IDF_TARGET_ESP32C6)
  drv_boot_poll();
#endif
#if defined(LM_SENSORS)
  // Driver VM (FUG-107): its poll() runs on the driver task (sensor_bus.cpp); this only
  // publishes what it staged, for a lamp that isn't rendering (render publishes at each
  // frame start). Try-lock: a busy render frame publishes it itself.
  if (xSemaphoreTake(player_mutex, 0) == pdTRUE) {
    sensor_loop();
    xSemaphoreGive(player_mutex);
  }
#endif
#endif
  {
    // OTA health (a fresh install proves itself before it's marked valid) + handoffs.
    static uint32_t seen_ticks = 0, seen_at = 0;
    uint32_t t = g_render_ticks, now_ms = millis();
    if (t != seen_ticks) {
      seen_ticks = t;
      seen_at = now_ms;
    }
    bool render_alive = seen_at != 0 && now_ms - seen_at < 2000;
#if defined(LM_LINK)
    safe_start_poll(link_front_end_up(), render_alive);
#else
    // A healthy lamp's Bluetooth is up whatever the router does.
#if defined(LM_NETSTACK)
    safe_start_poll(improv_ble_up() || netstack_leased(), render_alive, improv_ble_up());
#else
    safe_start_poll(improv_ble_up() || softap_up, render_alive, improv_ble_up());
#endif
#endif
#if defined(LM_MESH_DEVKEY)
    static const bool s_late = safe_fault_armed(kSafeFaultCrashLate), s_hang = safe_fault_armed(kSafeFaultHang);
    if ((s_late || s_hang) && now_ms > 8000) safe_fault_at(s_late ? kSafeFaultCrashLate : kSafeFaultHang);
    static const bool s_always_late = safe_fault_armed(kSafeFaultAlwaysLate);
    if (s_always_late && now_ms > 30000) safe_fault_at(kSafeFaultAlwaysLate);
#endif
#if defined(LM_NETSTACK)
    // Offline / manual (outside a join window): the board isn't supposed to reach a
    // network, so a fresh update's health is judged on rendering alone — it must never
    // roll back merely because the AP is gone (wifi-rejoin-policy.md "OTA").
    bool wants_net = netstack_wifi_wants_network();
#if defined(LM_LINK)  // the P4: its own rules (ota_p4.cpp), and no Improv in this program
    LOOP_TIMED("ota", ota_app_poll(render_alive, device_cert_ready() || !wants_net,
                                   netstack_leased() || !wants_net));
#else
    LOOP_TIMED("ota", ota_app_poll(render_alive, device_cert_ready() || !wants_net,
                                   netstack_leased() || !wants_net,
                                   improv_ble_up() || (netstack_leased() && device_cert_ready())));
#endif
#else
    ota_app_poll(render_alive, true, WiFi.status() == WL_CONNECTED, improv_ble_up() || softap_up);
#endif
  }
  if (fs_ok) {
    LOOP_TIMED("fx_sel_save", flush_fx_sel_save());
    LOOP_TIMED("fs_wq", fs_wq_loop_pass());
    fs_map_reply_push();
  }
  LOOP_TIMED("perf_report", emit_perf_report_if_due());
  emit_fps_lag_if_changed();
  LOOP_TIMED("fx_debugger", poll_fx_debugger());
  LOOP_TIMED("power_rhythm", poll_power_rhythm());
  LOOP_TIMED("kiosk", poll_kiosk());
#if defined(LM_NETSTACK)
  LOOP_TIMED("mesh_sessions", poll_mesh_sessions());
  LOOP_TIMED("upload_ram_gc", upload_ram_gc());
#endif
  LOOP_TIMED("upload_file_gc", upload_file_gc());
  LOOP_TIMED("power", poll_power());
#if defined(LM_SENSORS)
  // The hardware RTC: I2C without the mutex, before the clock tick that consumes its
  // reading and decides a write-back (the write happens on a later pass).
  sensor_rtc_poll();
  {
    uint16_t rtc_cfg = 0;
    int64_t rtc_wb = 0;
    const uint32_t p = lm_rtc_persist(&rtc_cfg, &rtc_wb);
    if (p & LM_RTC_PERSIST_CFG) prefs.putUShort("rtc_cfg", rtc_cfg);
    if (p & LM_RTC_PERSIST_WB) prefs.putLong64("rtc_wb", rtc_wb);  // <= every 10 min, normally daily
  }
#endif
  LOOP_TIMED("clock", poll_clock());
#if defined(LM_P4_SNTP)
  poll_p4_sntp();
#endif
  LOOP_TIMED("schedule", poll_schedule());
  LOOP_TIMED("loop_poll", poll_loop());
  poll_kept_brightness();

  static uint32_t last_report = 0;
  if (millis() - last_report > 5000 && xSemaphoreTake(player_mutex, 0) == pdTRUE) {
    last_report = millis();
    unsigned long map_leds = (unsigned long)lm_map_len();
    xSemaphoreGive(player_mutex);
#if !defined(LM_NETSTACK)
    String sta = WiFi.status() == WL_CONNECTED
                     ? "sta " + WiFi.localIP().toString()
                     : (sta_joining ? String("sta joining…") : String("sta off"));
    String ap = softap_up ? String("AP \"") + g_ap_ssid + "\" " +
                                (unsigned)WiFi.softAPgetStationNum() + " sta http://" +
                                WiFi.softAPIP().toString() + "/"
                          : String("AP off");
    Log().printf(
        "[player] %s  %s  ws :%u  "
        "ws=%s map=%lu leds heap=%u max=%u min=%u\n",
        ap.c_str(),
        sta.c_str(), kWsPort,
        ws_state == WsState::kOpen        ? "open"
        : ws_state == WsState::kHandshake ? "handshake"
                                          : "idle",
        map_leds, (unsigned)esp_get_free_heap_size(), heap_largest(),
        (unsigned)esp_get_minimum_free_heap_size());
#else
    // tls=<small-region peak>/<size> slots=<in use now>/<n> slots_peak=<most at once>
    // big=<largest request> fb=<fallbacks>: the TLS region's use and high-waters, to size it
    // (tls_region.h). rx16=<borrows>/<refused> rx16_low=<free heap>: incoming records too
    // big for a slot (up to 16 KB) that borrowed the heap / were refused, and the lowest
    // free heap right after such a borrow (tls_region_policy.h).
    // mode=: the memory-mode tracker (state code, accepted / refused / unmodeled events).
    // con_rx=<bytes>/<lines>: what the app has read off its USB-serial console since boot
    // (a wired PROV the host wrote that never moves it never reached the app).
    const TlsRegionStats &tls = tls_region_stats();
    uint32_t con_rx_bytes, con_rx_lines;
    netstack_console_rx(&con_rx_bytes, &con_rx_lines);
    Log().printf("[player-netstack] map=%lu leds heap=%u max=%u min=%u rekeys=%u "
                 "tls=%u/%u slots=%u/%u slots_peak=%u big=%u fb=%u rx16=%u/%u rx16_low=%u "
                 "mode=0x%02x/%u/%u/%u con_rx=%u/%u\n",
                 map_leds, (unsigned)esp_get_free_heap_size(), heap_largest(),
                 (unsigned)esp_get_minimum_free_heap_size(), (unsigned)netstack_rekey_count(),
                 (unsigned)tls.small_peak, (unsigned)tls.small_size, (unsigned)tls.slots_used,
                 (unsigned)tls.slots, (unsigned)tls.slots_peak, (unsigned)tls.largest_request, (unsigned)tls.fallbacks,
                 (unsigned)tls.big_borrows, (unsigned)tls.big_refused, (unsigned)tls.big_low,
                 (unsigned)LM_MODE.state, (unsigned)LM_MODE.accepted, (unsigned)LM_MODE.refused,
                 (unsigned)LM_MODE.unmodeled, (unsigned)con_rx_bytes, (unsigned)con_rx_lines);
    char net[352];  // the [net] fields run past 300 B with large counters (the txq_* and stall_us last)
    netstack_net_stats(net, sizeof net);
    Log().printf("[net] t=%lu %s mtx_wait_max=%uus handle_max=%uus map_yields=%lu\n", (unsigned long)millis(),
                 net, (unsigned)g_mtx_wait_max_us, (unsigned)g_handle_max_us, (unsigned long)g_map_yields);
    g_mtx_wait_max_us = 0;
    g_handle_max_us = 0;
#if defined(CONFIG_IDF_TARGET_ESP32C6)
    {
      // [mono]: the systimer guard (clock_watch.h): checks run, counter repairs per unit
      // (u0 = esp_timer/millis(), u1 = the FreeRTOS tick), the largest step undone (us).
      cw::State &c = cw::s;
      Log().printf("[mono] checks=%u fixed0=%u fixed1=%u fixed_both=%u worst_us=%lld\n",
                   (unsigned)c.g.checks, (unsigned)c.g.fixed0, (unsigned)c.g.fixed1,
                   (unsigned)c.g.fixed_both, (long long)(c.g.worst_step / 16));
      while (c.printed < c.nev) {
        const cw::Event &e = c.ev[c.printed++];
        Log().printf("[mono] REPAIR check=%u fix=%u step_us=%lld task=%s u0 %llx->%llx->%llx "
                     "u1 %llx->%llx->%llx mac=%u\n",
                     (unsigned)e.check, (unsigned)e.fix, (long long)(e.step / 16), e.task,
                     (unsigned long long)e.l0, (unsigned long long)e.a0,
                     (unsigned long long)e.f0, (unsigned long long)e.l1,
                     (unsigned long long)e.a1, (unsigned long long)e.f1, (unsigned)e.mac);
      }
    }
#endif
    // Each task's stack high-water: the fewest bytes ever left free (FreeRTOS fills
    // stacks with 0xa5). The static bound (stack_bound_test) can't see ROM printf
    // frames or other indirect calls, so this is the field check behind it.
    auto stk_free = [](const char *name) -> unsigned {
      TaskHandle_t h = xTaskGetHandle(name);
      return h ? (unsigned)uxTaskGetStackHighWaterMark(h) : 0u;
    };
    // The log ring's fill high-water and the bytes it dropped unsent (ram-refactor.md C4).
    Log().printf("[log] ring hwm=%u/%u drops=%u\n", (unsigned)Log().fill_hwm(),
                 (unsigned)Log().capacity(), (unsigned)Log().dropped());
    // Internal RAM too: the USB host, SDIO and the caches' DMA buffers need it, and
    // when it ran out the tracker's IMU endpoint silently failed to open.
    // The vendor tasks too: their stacks are sized from these numbers (task_stacks.h).
    // The mesh's tick stack while the mesh is on (meshtick: docs/design/mesh-ram-plan.md step 3
    // sizes it from these numbers).
    char meshtick[24] = "";
    const uint32_t mt = lm_mesh_tick_stack_free ? lm_mesh_tick_stack_free() : UINT32_MAX;
    if (mt != UINT32_MAX) snprintf(meshtick, sizeof meshtick, " meshtick=%u", (unsigned)mt);
    Log().printf("[stack] free loopTask=%u render=%u xmit=%u logdrain=%u esp_timer=%u wifi=%u "
                 "ble_ll=%u tmrsvc=%u internal=%u dma_max=%u%s\n",
                 stk_free("loopTask"), stk_free("render"), stk_free("xmit"), stk_free("logdrain"),
                 stk_free("esp_timer"), stk_free("wifi"), stk_free("ble_ll_task"),
                 stk_free("Tmr Svc"), (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL),
                 meshtick);
#if defined(LM_SENSORS) && defined(LM_NETSTACK) && defined(CONFIG_IDF_TARGET_ESP32C6)
    // The driver belongs in low-power RAM, where it takes nothing the radios can use; on main an
    // order of allocations put it in the main heap unnoticed and starved the BLE controller (#2225).
    if (g_drv_main_heap_bytes != 0)
      Log().printf("[drv] main heap: %u B held (%u allocations went there; low-power RAM had no room)\n",
                   (unsigned)g_drv_main_heap_bytes, (unsigned)g_drv_main_heap_events);
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C6)
    // Free heap by kind: DMA-capable (all of the C6's main SRAM: what the Wi-Fi's frames and the
    // BLE controller draw on) and low-power RAM (neither can use it), now and the lowest since boot.
    Log().printf("[ram] dma=%u dma_min=%u lp=%u lp_min=%u\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA),
                 (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_DMA),
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_RTCRAM),
                 (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_RTCRAM));
#endif
#if CONFIG_IDF_TARGET_ESP32P4
    Log().printf("[ram] DMA heap free=%u min=%u\n",
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL),
                 (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    {
      // The link's and Ethernet's reserves (net_arena.h): low is the high-water mark's mirror,
      // fallbacks the requests a reserve couldn't serve (0, or it is too small).
      NetArenaStats l, e;
      net_arena_stats(lm_arena::kLink, &l);
      net_arena_stats(lm_arena::kEth, &e);
      Log().printf("[ram] reserve link=%u/%u low=%u fb=%u eth=%u/%u low=%u fb=%u\n", (unsigned)l.free,
                   (unsigned)l.size, (unsigned)l.min_free, (unsigned)l.fallbacks, (unsigned)e.free, (unsigned)e.size,
                   (unsigned)e.min_free, (unsigned)e.fallbacks);
      // What a reserve refused: in all, the largest request and whose, the first few: sizes it.
      for (const NetArenaStats *a : {&l, &e}) {
        if (!a->fallbacks) continue;
        const uint16_t *f = a->fb_first;
        Log().printf("[ram] reserve %s refused %u B in all, largest %u B (%s), first %u %u %u %u %u %u %u %u\n",
                     a == &l ? "link" : "eth", (unsigned)a->fb_bytes, (unsigned)a->fb_largest, a->fb_task, f[0], f[1],
                     f[2], f[3], f[4], f[5], f[6], f[7]);
      }
    }
#endif
#if defined(LM_CONSOLE_TX_WATCH)
    // A console TX stall the drain task's watchdog cleared since the last status line
    // (console_watch.h, D-754): the USB-Serial-JTAG FIFO was stuck while the host polled.
    {
      uint32_t ms, kicks, total, conf, raw, ena;
      if (Log().console_report_due(&ms, &kicks, &total, &conf, &raw, &ena))
        Log().printf("[console] TX was stuck %lu ms; %lu kick(s) cleared it (ep1_conf=0x%lx int_raw=0x%lx "
                     "int_ena=0x%lx; cleared since boot %lu)\n",
                     (unsigned long)ms, (unsigned long)kicks, (unsigned long)conf, (unsigned long)raw,
                     (unsigned long)ena, (unsigned long)total);
    }
#endif
    // The OSC mailbox since boot (once OSC has arrived): whether a host's uniform
    // stream fits in one frame's mailbox. dropped > 0 means whole messages (a mat4
    // is 4 entries) were lost because the mailbox filled between two frames.
    {
      uint32_t o[7];
      taskENTER_CRITICAL(&g_osc_mux);
      const bool bound = lm_osc_stats(o);
      taskEXIT_CRITICAL(&g_osc_mux);
      if (bound) {
        Log().printf("[osc] rx=%u posted=%u coalesced=%u dropped=%u drains=%u fill_max=%u/%u\n",
                     (unsigned)o[0], (unsigned)o[1], (unsigned)o[2], (unsigned)o[3], (unsigned)o[4],
                     (unsigned)o[5], (unsigned)o[6]);
      }
    }
#endif
#if defined(LM_SENSORS)
    sensor_log_status();
    mini_board::log_status();
#endif
    for (int i = 0; i < g_n_modules; i++) {
      if (g_modules[i]->status) g_modules[i]->status();
    }
  }
  // The fs writer is busy (an op, or a message waiting for one, #2142): a longer pause per pass
  // hands the writer the CPU it shares with this task (same priority), so its op ends sooner
  // (v5: 4-9 s saves without it); still a pass every ~5 ms.
  delay(g_fs_writing || g_fs_loop_wants_us != 0 ? 5 : 1);
}

// Littlefs writes off loopTask (ctrldrop C13, fs_write_queue.h). A littlefs write takes
// 15-40 ms, 130-230 ms with a metadata compaction (mostly littlefs reading the flash back),
// and loopTask, which services the netstack, the wss session and the mesh, did nothing else
// for that long: on hitl-rig-2 / -5 every 5 s window with an fx.pb / fx_sel.pb write had a
// loop gap of 21-230 ms, half of them over 60 ms. Those writes now go to a queue
// (latest wins per path) that a low-priority writer task does; with flash auto-suspend
// (D-459) loopTask keeps running while the flash erases or programs. A read of a pending
// path is served from the queue (fs_open), a planned reboot drains it first (a shutdown
// handler), and a synchronous write or removal of a pending path supersedes it.
//
// The writer task exists only while there is something to write: its stack is heap for the
// span of a write burst, not a standing cost (the C6's boot heap sizes the LED buffers).
static fs_wq::Queue<8> g_fs_wq;
static SemaphoreHandle_t g_fs_wq_mtx = nullptr;  // created on the first queued write
static constexpr uint32_t kFsWriterStack = 3072;  // stack_bound.json "fsw" (HW: ~2.1 KB used)
static constexpr uint32_t kFsWriterStackP4 = 3328;  // stack_bound_p4.json "fsw"
// Below loopTask (render - 1 or render) and everything else that serves the network: the
// writer only runs while they wait. Above idle, which frees a deleted task's stack.
static constexpr UBaseType_t kFsWriterPrio = tskIDLE_PRIORITY + 2;
#if CONFIG_IDF_TARGET_ESP32P4
// The P4 keeps the task for good, its stack and control block static: saving is essential
// (D-962), and what the tracker or Ethernet leave of the shared heap must not decide it. The
// data waiting to be written is in PSRAM. One task, one save after another.
static StackType_t s_fs_writer_stack[kFsWriterStackP4 / sizeof(StackType_t)];
static StaticTask_t s_fs_writer_tcb;
static StaticSemaphore_t s_fs_wq_mtx;
static TaskHandle_t g_fs_writer_task = nullptr;
static void *fs_wq_alloc(size_t n) { return heap_caps_malloc_prefer(n, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_8BIT); }
#else
static void *fs_wq_alloc(size_t n) { return malloc(n); }
#endif
static uint32_t g_fs_writer_free_min = UINT32_MAX;  // its least free stack seen (bytes)
static uint32_t g_fs_async_n = 0;                    // ops queued / done in place (no room)
static uint32_t g_fs_async_inplace = 0;
static uint32_t g_fs_writer_refused = 0;  // writer tasks refused (no heap for the stack)
// Aging: below everything that serves the network, the writer starved for seconds under load
// (fx.pb 0.7-6.4 s from queued to written at 910 LEDs, 15-230 ms of it the write itself), and
// for that long a power cut lost a change the app was told was done. When the queue hasn't
// moved for kFsAgeMs, loopTask lifts the writer to its own priority (never render's) until
// its next op is done; the writer then drops back. Under the writer's lock (the task handle
// lives only while g_fs_writer_on).
static constexpr uint32_t kFsAgeMs = 300;
static TaskHandle_t g_fs_writer = nullptr;
static uint32_t g_fs_wq_moved_ms = 0;  // the queue last moved (an op done, or work arrived)
static bool g_fs_writer_lifted = false;
static uint32_t g_fs_writer_lifts = 0;  // times aging lifted it

static void fs_wq_lock() { xSemaphoreTake(g_fs_wq_mtx, portMAX_DELAY); }
static void fs_wq_unlock() { xSemaphoreGive(g_fs_wq_mtx); }
// An op's end (written, displaced, dropped): a lent op gives its FX aux half back first.
static void fs_wq_free(fs_wq::Op *op) {
  // A leader's record goes with it (a chain, walked without recursion: stack bound).
  while (op != nullptr) {
    fs_wq::Op *next = op->pair;
    if (op->lent) lm_aux_return(op->lent);
    free(op);
    op = next;
  }
}
// How long a queued fx.pb waits for the mesh's record of it (lm_mesh_look_store), so both go
// down as a pair (#1991); past it, the frame goes alone (the record follows as before).
static constexpr uint32_t kFsPairWaitMs = 3000;

// A read of a pending path: a FILE over a heap copy of its newest data.
struct FsMem {
  uint32_t len, pos;
  uint8_t d[1];
};
static ssize_t fsmem_read(void *c, char *buf, size_t n) {
  FsMem *m = static_cast<FsMem *>(c);
  const size_t left = m->len - m->pos;
  if (n > left) n = left;
  memcpy(buf, m->d + m->pos, n);
  m->pos += (uint32_t)n;
  return (ssize_t)n;
}
template <typename Off>
static int fsmem_seek(void *c, Off *off, int whence) {
  FsMem *m = static_cast<FsMem *>(c);
  const int64_t base = whence == SEEK_SET ? 0 : whence == SEEK_CUR ? (int64_t)m->pos : (int64_t)m->len;
  const int64_t to = base + (int64_t)*off;
  if (to < 0 || to > (int64_t)m->len) return -1;
  m->pos = (uint32_t)to;
  *off = (Off)to;
  return 0;
}
static int fsmem_close(void *c) {
  free(c);
  return 0;
}

// 1: `path` is pending: *out is a FILE over its data, or nullptr for a pending removal.
// 0: not pending (read the flash). -1: pending but no heap for the copy.
// A pending op's file bytes: a map save's frame follows its record (UploadCommit), and a
// windowed one has none in RAM (its temp file is open on the writer): false then.
static bool fs_wq_body(const fs_wq::Op *op, const uint8_t **d, size_t *n) {
  if ((op->flags & fs_wq::kCommit) == 0) {
    *d = op->data();
    *n = op->len;
    return true;
  }
  UploadCommit c;
  memcpy(&c, op->data(), sizeof c);
  *d = op->data() + sizeof c;
  *n = op->len - sizeof c;
  return c.f == nullptr;
}
// A windowed map / topology commit of `path` is pending: wait for it (bounded) so a read
// gets the new file off the flash rather than the old one.
static void fs_wq_wait_file_commit(const char *path) {
  fs_wq_lock();
  const fs_wq::Op *op = g_fs_wq.find(path);
  const uint8_t *d = nullptr;
  size_t n = 0;
  const bool wait = op != nullptr && !op->remove && !fs_wq_body(op, &d, &n) && g_fs_writer_on;
  fs_wq_unlock();
  if (!wait) return;  // (no writer task: the loop writes it next pass; the flash has the old file)
  // Only waits (never writes here: a read reaches this from render / held_load, whose stacks
  // can't hold a commit; stack_bound).
  const uint32_t t0 = millis();
  for (;;) {
    fs_wq_lock();
    const bool pending = g_fs_wq.find(path) != nullptr;
    fs_wq_unlock();
    if (!pending || millis() - t0 >= 1500) return;
    vTaskDelay(1);
  }
}

static int fs_wq_open(const char *path, FILE **out) {
  *out = nullptr;
  if (g_fs_wq_mtx == nullptr) return 0;
  fs_wq_wait_file_commit(path);
  for (int tries = 0; tries < 4; tries++) {
    fs_wq_lock();
    const fs_wq::Op *op = g_fs_wq.find(path);
    const uint8_t *body = nullptr;
    size_t len = 0;
    const bool ram = op != nullptr && (op->remove || fs_wq_body(op, &body, &len));
    const bool removed = op != nullptr && op->remove;
    fs_wq_unlock();
    if (!ram) return 0;  // (nothing pending, or a windowed commit still on the writer: the flash)
    if (removed) {
      errno = ENOENT;
      return 1;
    }
    // Short of memory, a read of a pending file fails without trying: a failed malloc logs
    // its backtrace (the heap-failure hook), and the mesh asks again every tick. At 570+570
    // with the phone net about to fire that was 96 failed 932 B copies of a queued fx.pb in
    // 4 s, 26,206 log lines dropped, and the writer task starved of CPU behind them (fx.pb
    // took 6.56 s to write).
    const size_t need = offsetof(FsMem, d) + (len ? len : 1);
    if (heap_caps_get_largest_free_block(MALLOC_CAP_8BIT) < need) return -1;
    FsMem *m = static_cast<FsMem *>(malloc(need));
    if (m == nullptr) return -1;
    fs_wq_lock();
    op = g_fs_wq.find(path);  // (the writer may have finished it meanwhile)
    size_t len2 = 0;
    const bool same = op != nullptr && !op->remove && fs_wq_body(op, &body, &len2) && len2 == len;
    if (same) memcpy(m->d, body, len);
    fs_wq_unlock();
    if (!same) {
      free(m);
      continue;
    }
    m->len = (uint32_t)len;
    m->pos = 0;
    cookie_io_functions_t io = {};
    io.read = fsmem_read;
    io.seek = fsmem_seek;
    io.close = fsmem_close;
    *out = fopencookie(m, "rb", io);
    if (*out == nullptr) {
      free(m);
      return -1;
    }
    setvbuf(*out, nullptr, _IONBF, 0);
    return 1;
  }
  return -1;
}

// `path` queued: copies up to `cap` of its bytes into `buf` (under the lock, no heap) and
// returns how many, *len its whole length (0 for a queued removal). -1: not queued.
static int32_t fs_wq_copy(const char *path, uint8_t *buf, uint32_t cap, uint32_t *len, uint32_t off) {
  *len = 0;
  if (g_fs_wq_mtx == nullptr) return -1;
  fs_wq_lock();
  const fs_wq::Op *op = g_fs_wq.find(path);
  int32_t got = -1;
  const uint8_t *body = nullptr;
  size_t body_len = 0;
  // (A map save's record is not file bytes, and a windowed one has none in RAM: the flash.)
  if (op != nullptr && (op->remove || fs_wq_body(op, &body, &body_len))) {
    *len = op->remove ? 0 : (uint32_t)body_len;
    const uint32_t left = off < *len ? *len - off : 0;
    got = (int32_t)(left < cap ? left : cap);
    if (got > 0 && buf != nullptr) memcpy(buf, body + off, (size_t)got);
  }
  fs_wq_unlock();
  return got;
}

// #2142: loopTask never waits for the writer's littlefs lock. While an op is being applied
// (g_fs_writing), a message that reads or writes the flash (the effect store / keypoint
// read-ahead, a stored-map read, the final window of a RAM upload, a map window) is not
// handled: the transport keeps it and offers it again next pass (kWsDispatchLater), the loop
// runs on. g_fs_loop_wants_us holds the writer off its NEXT op until that message ran (at
// most kFsHoldOffUs, so a client that went away never parks the writer).
static constexpr uint32_t kFsHoldOffUs = 500000;
static uint32_t g_fs_later_n = 0, g_fs_later_since_us = 0, g_fs_later_max_us = 0;

static void gm_pre_state(uint32_t *have, uint32_t *absent);  // the module read-ahead (below)

// An effect (a submit_effect frame): whether it reads nothing from the flash, and its module.
static void fs_gate_effect(fs_gate::Msg *m, const uint8_t *frame, size_t len) {
  m->effect = true;
  m->whole = true;
  m->plain = lm_submit_effect_plain(frame, len);
  m->import_hash = m->plain ? lm_gm_effect_import_hash(frame, len) : 0;
}

// A message whose handling touches littlefs (see above; fs_gate.h). A plain submit_effect does
// not: its save is queued, so the light changes while the previous effect is saved (#2405).
// *after: the map (1) / topology (2) commits it must come after, if one is still queued
// (fs_msg_after_commit).
static bool fs_msg_touches_flash(const uint8_t *msg, size_t len, uint8_t *after) {
  *after = 0;
  fs_gate::Msg m;
  LmUploadChunk ch;
  if (lm_parse_upload_chunk(msg, len, &ch) == 1) {
    m.upload = true;
    m.kind = (int)ch.kind;
    m.last = ch.last != 0;
    if (ch.seq == 0 && m.kind <= 1) *after = m.kind == 1 ? 2 : 1;  // a new upload's first window
    if (m.kind == 3 && m.last) *after = 1;  // groups: the map they are for is stored first
    if (m.kind == 2 && m.last) {  // the effect this window completes (the upload's own buffer)
      m.effect = true;
      const bool ours = !g_up.staged || lm_upload_touch((uint32_t)millis()) != 0;  // (it sends now)
      size_t n = 0;
      const uint8_t *f = ours && strcmp(pcTaskGetName(nullptr), "loopTask") == 0
                             ? lm_upload_ram::peek_last(g_up, ch.seq, m.kind, msg + ch.payload_off, ch.payload_len, &n)
                             : nullptr;
      if (f != nullptr && lm_envelope_arm(f, n) == kArmSubmitEffect) fs_gate_effect(&m, f, n);
    }
  } else {
    const int32_t arm = lm_envelope_arm(msg, len);
    if (arm == kArmGetStoredMap) *after = 3;
    if (arm == kArmSubmitGroups) *after = 1;
    if (arm == kArmSubmitEffect) {
      fs_gate_effect(&m, msg, len);
    } else {
      m.other_flash = arm == kArmGetStoredMap || arm == kArmSubmitGroups || (arm >= 40 && arm <= 44)  // a stored map, keypoints
                      || arm == lm_looks::kArmGet || arm == lm_looks::kArmRemove
                      || (arm >= 140 && arm <= 142) || (arm >= 92 && arm <= 94) || arm == 154;  // the store
    }
  }
  uint32_t have = 0, absent = 0;
  gm_pre_state(&have, &absent);
  return fs_gate::touches_flash(m, have, absent);
}

// A map / topology commit still queued (fs_map_save) that this message must come after
// (`after`, fs_msg_touches_flash): a stored-map read (in the gap between "live" and "stored" the
// stored files are the old map's) or a new upload's first window of that kind (its temp file
// is the queued commit's). It waits like a message for a busy writer, but never holds the
// writer off: the commit is what it waits for. Bounded (kFsCommitWaitUs): past it, it runs
// (a read gets the older files, as with no queue).
static constexpr uint32_t kFsCommitWaitUs = 1500000;
static bool fs_msg_after_commit(uint8_t after) {
  if (after == 0 || g_fs_wq_mtx == nullptr) return false;
  fs_wq_lock();
  const bool pending =
      ((after & 1) && g_fs_wq.find(kMapPath) != nullptr) || ((after & 2) && g_fs_wq.find(kTopoPath) != nullptr);
  fs_wq_unlock();
  return pending;
}

// The transports' gate (netstack wss, BLE): true = not now, offer it again next pass.
static bool fs_dispatch_later(const uint8_t *msg, size_t len) {
  uint8_t after = 0;
  if (!fs_ok || !fs_msg_touches_flash(msg, len, &after)) return false;
  const uint32_t now = (uint32_t)esp_timer_get_time();
  if (g_fs_writing) {
    if (g_fs_later_since_us == 0) g_fs_later_since_us = now | 1;
    g_fs_loop_wants_us = now | 1;
    return true;
  }
  if (fs_msg_after_commit(after) &&
      (g_fs_later_since_us == 0 || now - g_fs_later_since_us < kFsCommitWaitUs)) {
    if (g_fs_later_since_us == 0) g_fs_later_since_us = now | 1;
    g_fs_loop_wants_us = 0;  // (the writer goes on: its commit is what this waits for)
    return true;
  }
  g_fs_loop_wants_us = 0;  // its turn: handled now, the writer may go on after it
  if (g_fs_later_since_us != 0) {
    const uint32_t waited = now - g_fs_later_since_us;
    g_fs_later_n++;
    if (waited > g_fs_later_max_us) g_fs_later_max_us = waited;
    Log().printf("[fs] a message waited %lu ms for the writer (loop ran on; %lu so far, max %lu ms)\n",
                 (unsigned long)(waited / 1000), (unsigned long)g_fs_later_n,
                 (unsigned long)(g_fs_later_max_us / 1000));
    g_fs_later_since_us = 0;
  }
  return false;
}

// A map / topology upload's reply, held until its commit (map_reply.h), and the commit's
// result per kind: set by whichever task committed (under fs_wq_lock), sent by loopTask
// (fs_map_reply_push).
struct MapCommitDone {
  bool due;
  bool ok;
  bool full;
  uint32_t seq;
};
static map_reply::Slot g_map_reply[2];
static MapCommitDone g_map_done[2] = {};
static uint32_t g_map_seq[2] = {};  // the number fs_map_save gave each kind's last queued save
// A failed save the lamp plays from RAM: it goes back to the stored one (fs_map_restore_run)
// unless a newer upload came meanwhile (map_reply::restore_due). loopTask.
struct MapRestore {
  bool due;
  uint32_t seq;
};
static MapRestore g_map_restore[2] = {};
static uint16_t g_ble_link = 1;  // the BLE link's number (a new one each time a central leaves)
#if defined(LM_LINK)
// The P4 player: each front-end session (LM_KIOSK_SRC_*) by number, a new one each time it
// closes (link_kiosk_conns).
extern "C" uint32_t link_kiosk_conns(void);
extern "C" bool link_push_src(uint8_t src, const uint8_t *data, size_t len);
static uint16_t g_link_conn[8] = {1, 1, 1, 1, 1, 1, 1, 1};
#endif

static void fs_commit_apply(const fs_wq::Op &op) {
  UploadCommit c;
  memcpy(&c, op.data(), sizeof c);
  const int64_t t0 = esp_timer_get_time();
  const char *tmp = c.kind == 1 ? kTopoUpTmp : kMapUpTmp;
  bool ok;
  errno = 0;
  if (c.f != nullptr) {
    bool synced = (fflush(c.f) == 0) && (fsync(fileno(c.f)) == 0);
    const bool closed = fclose(c.f) == 0;
    // littlefs's rename replaces the target in its one metadata commit (lfs_rename_ deletes
    // the old entry in the same commit), so no remove first: there is never a moment
    // without map.pb, and a reset leaves the old file or the new one.
    ok = synced && closed && rename(tmp, op.path) == 0;
  } else {
    const uint8_t *frame = op.data() + sizeof c;
    ok = fs_write_parts_(op.path, frame, op.len - sizeof c, nullptr, 0, t0);
  }
  const bool full = !ok && errno == ENOSPC;
  g_commit_failed = !ok;
  g_commit_full = full;
  g_fs_usage_stale = true;
  if (c.f != nullptr) {
    if (ok) {
      Log().printf("[fs] wrote %s (commit) us=%lu\n", op.path, (unsigned long)(esp_timer_get_time() - t0));
      FILE *e = fs_open_flash(tmp, "wb");  // the next upload's first window opens it without a create
      if (e != nullptr) fclose(e);
    } else {
      remove(tmp);  // (flash full: give its blocks back)
    }
  }
  if (!ok) {
    Log().printf("[fs] %s NOT stored (%s): the previous one is kept\n", op.path, full ? "storage full" : "write failed");
  }
  fs_wq_lock();
  MapCommitDone &m = g_map_done[c.kind == 1 ? 1 : 0];
  m.ok = ok;
  m.full = full;
  m.seq = c.seq;
  m.due = true;
  fs_wq_unlock();
}

// A displaced or dropped save (a newer one of the same path supersedes it): its open temp file
// is closed here (no rename: the newer save is the one that lands).
static void fs_wq_discard(fs_wq::Op *op) {
  if (op != nullptr && (op->flags & fs_wq::kCommit) != 0) {
    UploadCommit c;
    memcpy(&c, op->data(), sizeof c);
    if (c.f != nullptr) fclose(c.f);
  }
  fs_wq_free(op);
}

// The writer's (and a drain's) side of the queue: one op onto the flash.
static void fs_wq_apply(const fs_wq::Op &op) {
  struct Writing {
    Writing() { g_fs_writing = true; }
    ~Writing() { g_fs_writing = false; }
  } writing;
  if (op.flags & fs_wq::kCommit) {
    fs_commit_apply(op);
    return;
  }
  if ((op.flags & fs_wq::kIfCommitted) && g_commit_failed) {
    Log().printf("[fs] %s kept: the commit before it failed\n", op.path);
    return;
  }
  if (strcmp(op.path, kNvsNameOp) == 0) {  // a rename's NVS write (poll_device_rename)
    char name[33];
    const size_t n = op.len < sizeof name - 1 ? op.len : sizeof name - 1;
    memcpy(name, op.data(), n);
    name[n] = 0;
    prefs.putString("name", name);
    return;
  }
  if (strcmp(op.path, kNvsBrightOp) == 0) {
    if (op.len == 1) prefs.putUChar("bright", op.data()[0]);
    return;
  }
  if (op.pair != nullptr) {  // fx.pb with its record (fs_wq::apply_pair): both, or the old pair
    const int64_t t0 = esp_timer_get_time();
    const bool ok = fs_wq::apply_pair(
        op, kMeshLookSide,
        [](const char *path, const fs_wq::Op &o) {
          return fs_write_parts_(path, o.data(), o.len, nullptr, 0, esp_timer_get_time());
        },
        [](const char *from, const char *to) { return rename(from, to) == 0; },
        [](const char *path) { return remove(path) == 0 || errno == ENOENT; });
    g_fs_usage_stale = true;
    fs_note_written(op.path, op.data(), op.len, ok);
    Log().printf("[fs] pair %s: fx.pb %u B + record %u B, %s in %lu ms\n", op.pair->remove ? "(no record)" : "",
                 (unsigned)op.len, (unsigned)op.pair->len, ok ? "written" : "NOT written (old pair kept)",
                 (unsigned long)((esp_timer_get_time() - t0) / 1000));
    return;
  }
  if (strcmp(op.path, kMeshLookPath) == 0) remove(kMeshLookSide);  // fs_wq::apply_record (boot_pair)
  if (op.remove) {
    remove(op.path);
    g_fs_usage_stale = true;
  } else {
    fs_note_written(op.path, op.data(), op.len,
                    fs_write_parts_(op.path, op.data(), op.len, nullptr, 0, esp_timer_get_time()));
  }
}

static void fs_writer_task(void *) {
  for (;;) {
    // A message the loop put off for the flash goes first (bounded: kFsHoldOffUs).
    for (uint32_t w = g_fs_loop_wants_us; w != 0 && (uint32_t)esp_timer_get_time() - w < kFsHoldOffUs;
         w = g_fs_loop_wants_us)
      vTaskDelay(1);
    const int r = fs_wq::step(g_fs_wq, fs_wq_lock, fs_wq_unlock, fs_wq_apply, fs_wq_free, millis(), kFsPairWaitMs);
    if (r == 2) {  // fx.pb waits for its record (a pair): look again shortly
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    if (r > 0) {
      fs_wq_lock();
      g_fs_wq_moved_ms = millis();
      const bool lifted = g_fs_writer_lifted;
      g_fs_writer_lifted = false;
      fs_wq_unlock();
      if (lifted) vTaskPrioritySet(nullptr, kFsWriterPrio);  // its op is done: back below
    }
    if (r < 0) {
      vTaskDelay(1);  // a drain on another task has an op in flight
    } else if (r == 0) {
      g_fs_writing = true;  // it walks littlefs: the loop's flash messages wait (#2142)
      fs_usage_refresh();  // (the effect store's space check reads it: off loopTask too)
      g_fs_writing = false;
      fs_wq_lock();
      const bool done = g_fs_wq.idle();
      if (done) {
        g_fs_writer_on = false;  // (a put after this starts a new writer)
        g_fs_writer = nullptr;
      }
#if CONFIG_IDF_TARGET_ESP32P4
      const bool lifted = done && g_fs_writer_lifted;  // (another task wrote what it was lifted for)
      if (done) g_fs_writer_lifted = false;
#endif
      fs_wq_unlock();
      if (done) {
#if CONFIG_IDF_TARGET_ESP32P4
        if (lifted) vTaskPrioritySet(nullptr, kFsWriterPrio);
        const uint32_t left = (uint32_t)uxTaskGetStackHighWaterMark(nullptr);
        if (left < g_fs_writer_free_min) {
          g_fs_writer_free_min = left;
          Log().printf("[fs] writer idle: %lu queued, %lu in place, stack free min %lu B, lifted %lu\n",
                       (unsigned long)g_fs_async_n, (unsigned long)g_fs_async_inplace, (unsigned long)left,
                       (unsigned long)g_fs_writer_lifts);
        }
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
#else
        break;
#endif
      }
    }
  }
  const uint32_t free_min = (uint32_t)uxTaskGetStackHighWaterMark(nullptr);
  if (free_min < g_fs_writer_free_min) g_fs_writer_free_min = free_min;
  Log().printf("[fs] writer idle: %lu queued, %lu in place, stack free min %lu B, lifted %lu\n",
               (unsigned long)g_fs_async_n, (unsigned long)g_fs_async_inplace, (unsigned long)g_fs_writer_free_min,
               (unsigned long)g_fs_writer_lifts);
  vTaskDelete(nullptr);
}

// A writer task (g_fs_writer_on already set by the caller): false when there is no heap for it.
static bool fs_writer_spawn() {
  TaskHandle_t h = nullptr;
  fs_wq_lock();  // (held across the create: the task's first step waits for it, so the
                 // handle is set before the task can finish and clear it)
#if CONFIG_IDF_TARGET_ESP32P4
  const bool first = g_fs_writer_task == nullptr;
  if (first)
    g_fs_writer_task = xTaskCreateStatic(fs_writer_task, "fsw", sizeof s_fs_writer_stack, nullptr, kFsWriterPrio,
                                         s_fs_writer_stack, &s_fs_writer_tcb);
  h = g_fs_writer_task;
  const bool ok = h != nullptr;
#else
  const bool ok = xTaskCreate(fs_writer_task, "fsw", kFsWriterStack, nullptr, kFsWriterPrio, &h) == pdPASS;
#endif
  g_fs_writer = ok ? h : nullptr;
  g_fs_writer_lifted = false;
  fs_wq_unlock();
#if CONFIG_IDF_TARGET_ESP32P4
  if (!first) xTaskNotifyGive(h);  // (it waits for this once its queue is empty)
#endif
  return ok;
}

// Everything queued onto the flash on the calling task (a planned reboot, no heap for a
// writer task or a read-through copy). An op the writer task has in flight is waited for.
static void fs_wq_drain_here() {
  if (g_fs_wq_mtx == nullptr) return;
  const uint32_t prio = lm_prio_below_render();
  if (!fs_wq::drain(g_fs_wq, fs_wq_lock, fs_wq_unlock, fs_wq_apply, fs_wq_free, [] { vTaskDelay(1); },
                    2000)) {
    Log().printf("[fs] pending writes not drained (writer stuck)\n");
  }
  lm_prio_restore(prio);
}

// esp_restart (an OTA hand-off, a rename, a reboot request): the queued writes first.
static void fs_wq_on_restart() { fs_wq_drain_here(); }

// A synchronous write or removal of `path`: drop its queued op and wait out one in flight,
// so the older queued data never lands after it.
static void fs_wq_supersede(const char *path) {
  if (g_fs_wq_mtx == nullptr) return;
  fs_wq::supersede(g_fs_wq, path, fs_wq_lock, fs_wq_unlock, fs_wq_discard, [] { vTaskDelay(1); }, 2000);
}

// Wait (on the calling task, at most `max_ms`) until no op of `path` is pending: a map's
// commit before its temp file is reused, or before get_stored_map reads the stored files. With
// no writer task the op is written here. true: none pending.
static bool fs_wq_wait_path(const char *path, uint32_t max_ms) {
  if (g_fs_wq_mtx == nullptr) return true;
  const uint32_t t0 = millis();
  for (;;) {
    fs_wq_lock();
    const bool pending = g_fs_wq.find(path) != nullptr;
    const bool task = g_fs_writer_on;
    fs_wq_unlock();
    if (!pending) return true;
    if (millis() - t0 >= max_ms) return false;
    if (!task) {
      fs_wq_write_now(path);
    } else {
      vTaskDelay(1);
    }
  }
}

// remove() for a path that may have a write queued.
static void fs_remove(const char *path) {
  fs_wq_supersede(path);
  remove(path);
  g_fs_usage_stale = true;
}

// Queue a write of `a ++ b` (or a removal) of `path` for the writer task. false: not queued
// (no heap, queue full): the caller does it in place, as before.
static bool fs_wq_ready() {
  if (!fs_ok) return false;
  if (g_fs_wq_mtx == nullptr) {
#if CONFIG_IDF_TARGET_ESP32P4
    g_fs_wq_mtx = xSemaphoreCreateMutexStatic(&s_fs_wq_mtx);
#else
    g_fs_wq_mtx = xSemaphoreCreateMutex();  // (loopTask: the only task that queues)
#endif
    if (g_fs_wq_mtx == nullptr) return false;
    esp_register_shutdown_handler(fs_wq_on_restart);
  }
  return true;
}

static bool fs_wq_effect_held() {
  if (g_fs_wq_mtx == nullptr) return false;
  fs_wq_lock();
  const bool h = g_fs_wq.held(kEffectPath);
  fs_wq_unlock();
  return h;
}

// The record of a queued fx.pb rides on it: both go down as a pair (fs_wq_apply). No heap for
// the op, or no fx.pb queued: alone, as before.
static FsRecordAttach fs_wq_attach_record(const uint8_t *buf, uint32_t len) {
  if (!fs_wq_ready()) return kRecordAlone;
  fs_wq::Op *op = fs_wq::make(fs_wq_alloc, kMeshLookPath, buf, len, nullptr, 0, false);
  if (op == nullptr) return kRecordAlone;
  fs_wq::Op *old = nullptr;
  fs_wq_lock();
  const auto r = g_fs_wq.attach(kEffectPath, op, &old, [](const fs_wq::Op &fx, const fs_wq::Op &rec) {
    uint8_t h[32];
    return fs_wq::record_ok(rec.data(), rec.len) && mbedtls_sha256(fx.data(), fx.len, h, 0) == 0 &&
           memcmp(h, rec.data() + 8, 32) == 0;
  });
  fs_wq_unlock();
  fs_wq_free(old);
  if (r == decltype(g_fs_wq)::kRode) {
    g_fs_async_n++;
    return kRecordRode;
  }
  fs_wq_free(op);
  return r == decltype(g_fs_wq)::kStale ? kRecordStale : kRecordAlone;
}

static constexpr size_t kFsLendMin = 1024;  // fs_wq_put: from here a save goes through an aux half
static bool fs_wq_put(const char *path, const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len,
                      bool remove_op, bool next, uint8_t flags) {
  if (!fs_wq_ready()) return false;
  // A save of 1 KB or more is copied into a free FX aux half and lent to the writer (as an
  // upload's own save is), not into a heap block of its size: the 2 KB copies (the effect
  // store, selections) were among the heap's peaks at its lowest (#1991 census). Only with
  // both halves free, so the next upload still finds one (the queue drops only fx.pb's lent
  // saves for it). The halves' bookkeeping is loopTask's; elsewhere, the heap as before.
  const size_t total = a_len + b_len;
  if (!remove_op && flags == 0 && total >= kFsLendMin && strcmp(pcTaskGetName(nullptr), "loopTask") == 0 && lm_aux_both_free()) {
    if (uint8_t *h = lm_aux_stage(total, (uint32_t)millis())) {
      if (a_len) memcpy(h, a, a_len);
      if (b_len) memcpy(h + a_len, b, b_len);
      const uint32_t tag = lm_aux_lend(h, total);
      fs_wq::Op *lop = tag != 0 ? fs_wq::make_lent(fs_wq_alloc, path, h, total, (uint8_t)tag) : nullptr;
      if (lop != nullptr && fs_wq_put_op(lop, path, next)) return true;
      if (lop != nullptr) {
        fs_wq_free(lop);  // returns the half
      } else if (tag != 0) {
        lm_aux_return(tag);
      } else {
        lm_aux_unstage();
      }
    }
  }
  fs_wq::Op *op = fs_wq::make(fs_wq_alloc, path, a, a_len, b, b_len, remove_op);
  if (op == nullptr) return false;
  op->flags = flags;
  if (!fs_wq_put_op(op, path, next)) {
    free(op);
    return false;
  }
  return true;
}

// Queue a built op (copied or lent) for `path`. false: the queue is full; the op is still
// the caller's (write it in place, then fs_wq_free it).
static bool fs_wq_put_op(fs_wq::Op *op, const char *path, bool next) {
  if (!fs_wq_ready()) return false;
  fs_wq::Op *gone = nullptr;
  fs_wq_lock();
  const bool ok = next ? g_fs_wq.put_next(op, &gone, kEffectPath, kEffectSelPath) : g_fs_wq.put(op, &gone);
  const bool spawn = ok && !g_fs_writer_on;
  if (spawn) g_fs_writer_on = true;
  if (ok && g_fs_wq.queued() == 1) g_fs_wq_moved_ms = millis();  // (work arrived: its wait starts)
  fs_wq_unlock();
  fs_wq_discard(gone);  // (a displaced map save closes its temp file)
  if (!ok) return false;
  g_fs_async_n++;
  fs_changed(path);
  if (spawn && !fs_writer_spawn()) {
    fs_wq_lock();
    g_fs_writer_on = false;
    fs_wq_unlock();
    g_fs_writer_refused++;  // no heap for the task: the loop writes it, one file per pass
  }
  return true;
}

// No writer task: the queued op of `path` onto the flash now, on loopTask (an effect save's
// answer waits for its fx.pb, as when the whole queue was written here).
static void fs_wq_write_now(const char *path) {
  fs_wq_lock();
  const bool task = g_fs_writer_on;
  fs_wq_unlock();
  if (task) return;
  const uint32_t prio = lm_prio_below_render();
  if (fs_wq::step_path(g_fs_wq, path, fs_wq_lock, fs_wq_unlock, fs_wq_apply, fs_wq_free, millis(), kFsPairWaitMs) == 1)
    g_fs_async_inplace++;
  lm_prio_restore(prio);
}

// Each loop pass: queued ops and no writer task: try the task again (the heap may be back),
// else write ONE op here, the oldest. The phone is answered between two of them.
static void fs_wq_loop_pass() {
  if (g_fs_wq_mtx == nullptr) return;
  fs_wq_lock();
  if (g_fs_writer != nullptr && !g_fs_writer_lifted && !g_fs_wq.idle() && millis() - g_fs_wq_moved_ms > kFsAgeMs) {
    // loopTask's (render - 1, or render during a wss session): never render's (fs_wq::lift_prio)
    const UBaseType_t p = fs_wq::lift_prio(uxTaskPriorityGet(nullptr), kRenderTaskPrio, kFsWriterPrio);
    if (p != 0) {
      vTaskPrioritySet(g_fs_writer, p);
      g_fs_writer_lifted = true;
      g_fs_writer_lifts++;
    }
  }
  const bool work = !g_fs_wq.idle() && !g_fs_writer_on;
  if (work) g_fs_writer_on = true;
  fs_wq_unlock();
  if (!work) return;
  if (fs_writer_spawn()) return;
  fs_wq_lock();
  g_fs_writer_on = false;
  fs_wq_unlock();
  g_fs_writer_refused++;
  const uint32_t prio = lm_prio_below_render();
  const int r = fs_wq::step(g_fs_wq, fs_wq_lock, fs_wq_unlock, fs_wq_apply, fs_wq_free, millis(), kFsPairWaitMs);
  lm_prio_restore(prio);
  if (r <= 0 || r == 2) return;
  g_fs_async_inplace++;
  fs_wq_lock();
  const int left = g_fs_wq.queued();
  fs_wq_unlock();
  if (left == 0) {
    Log().printf("[fs] loop wrote the queue: %lu queued, %lu in place, task refused %lu\n",
                 (unsigned long)g_fs_async_n, (unsigned long)g_fs_async_inplace,
                 (unsigned long)g_fs_writer_refused);
  }
}

// A new upload found no free FX aux half and no heap block for its frame: a save still
// QUEUED from a half (not yet being written) is dropped, its half freed. The newer effect's
// own save follows and replaces it; until then the flash keeps the older whole fx.pb. true:
// a half was freed.
static bool fs_wq_drop_lent_save() {
  if (g_fs_wq_mtx == nullptr) return false;
  const uint32_t lent = lm_aux_lent();
  bool freed = false;
  for (uint8_t tag = 1; tag <= 2; tag++) {
    if (!(lent & (1u << (tag - 1)))) continue;
    fs_wq_lock();
    fs_wq::Op *op = g_fs_wq.drop_lent(tag, kEffectPath);
    fs_wq_unlock();
    if (op != nullptr) {
      Log().printf("[fs] a queued effect save dropped for a newer upload (half %u)\n", (unsigned)tag);
      fs_wq_free(op);
      freed = true;
    }
  }
  return freed;
}

// A map (kind 0) or topology (1) the player answered (result_ready: live now), onto the flash
// on the writer task: a windowed upload's open temp file `f` (closed and renamed over map.pb /
// topo.pb), else the single `frame`. Its reply is held until then (fs_map_answer). false: not
// queued (no heap / queue full): the caller does it in place.
static bool fs_map_save(int kind, FILE *f, const uint8_t *frame, size_t len) {
  if (g_fs_wq_mtx == nullptr) return false;
  UploadCommit c = {};
  c.f = f;
  c.kind = (int8_t)kind;
  fs_wq_lock();
  c.seq = map_reply::take_seq(g_map_reply[kind == 1 ? 1 : 0]);
  fs_wq_unlock();
  g_map_seq[kind == 1 ? 1 : 0] = c.seq;
  return fs_wq_put(kind == 1 ? kTopoPath : kMapPath, (const uint8_t *)&c, sizeof c, frame, f ? 0 : len, false,
                   false, fs_wq::kCommit);
}

// The connection on transport `src` that the message being dispatched came from (held
// replies are bound to it): the wss session, or the BLE link's number.
static uint16_t fs_map_conn(uint8_t src) {
#if defined(LM_LINK)
  return src < 8 ? g_link_conn[src] : 0;
#else
  if (src == LM_KIOSK_SRC_BLE) return g_ble_link;
#if defined(LM_NETSTACK)
  return netstack_ws_session();
#else
  return 0;
#endif
#endif
}

// One answer of a map / topology upload to the connection `src`/`conn` that sent it, sent
// from tx (the transports send from its headroom). A connection that ended had its held reply
// dropped already (map_reply::gone): this never reaches the next client. loopTask.
static void fs_map_send(uint8_t src, uint16_t conn, const uint8_t *bytes, size_t n) {
  if (n == 0 || n > sizeof tx) return;
  if (bytes != tx) memmove(tx, bytes, n);
#if defined(LM_LINK)
  if (src < 8 && conn == g_link_conn[src]) link_push_src(src, tx, n);
  return;
#endif
  if (src == LM_KIOSK_SRC_BLE) {
    if (conn == g_ble_link && improv_ble_central_connected()) player_ble_push(tx, n);
    return;
  }
#if defined(LM_NETSTACK) && !defined(LM_LINK)
  netstack_ws_send_to(conn, tx, n);
#elif !defined(LM_NETSTACK)
  if (ws_state == WsState::kOpen) ws_send_frame(WS_OP_BINARY, tx, n);
#endif
}

// The answer to a map / topology upload whose reply (tx[0..n), result_ready) is ready: when its
// commit is `queued` on the writer, the reply is held (0: nothing to send now) and goes out once
// the commit is done (fs_map_reply_push); a save done here answers its result at once (`ok`:
// the reply as it was, else an error in tx). An older upload still held for this kind is
// told it was replaced.
static int32_t fs_map_answer(int kind, bool queued, bool ok, int32_t n) {
  const int k = kind == 1 ? 1 : 0;
  if (queued) {
    map_reply::Release prev;
    fs_wq_lock();
    const bool held = map_reply::hold(g_map_reply[k], g_map_seq[k], g_kiosk_src, fs_map_conn(g_kiosk_src), tx,
                                      (size_t)n, &prev);
    fs_wq_unlock();
    if (!held) return n;  // (too big to hold: answered now, as before)
    if (prev.out == map_reply::Out::kSuperseded) {  // (tx is free: this reply is held)
      const int32_t en = lm_encode_map_not_saved(false, true, tx, sizeof tx);
      if (en > 0) fs_map_send(prev.src, prev.conn, tx, (size_t)en);
    }
    return 0;
  }
  // Saved here, in place: it takes a number too (a newer save than any queued one).
  uint32_t seq = 0;
  if (g_fs_wq_mtx != nullptr) {
    fs_wq_lock();
    seq = map_reply::take_seq(g_map_reply[k]);
    fs_wq_unlock();
  }
  if (ok) return n;
  if (g_fs_wq_mtx != nullptr) g_map_restore[k] = {true, seq};  // the lamp plays it: go back
  const int32_t en = lm_encode_map_not_saved(g_commit_full, false, tx, sizeof tx);
  Log().printf("[upload] %s not saved: answered %s\n", kind == 1 ? "topology" : "map",
               g_commit_full ? "storage_full" : "map_not_saved");
  return en > 0 ? en : n;
}

// A map / topology commit finished (fs_commit_apply): its held reply goes out now, as it was
// when the save is on the flash, as an error when it isn't (the previous map is kept). loopTask.
static void fs_map_reply_push() {
  if (g_fs_wq_mtx == nullptr) return;
#if defined(LM_LINK)
  // A front-end session that closes while its reply waits: dropped, and the session's next
  // client is a new connection (seen here every loop pass).
  static uint32_t link_was = 0;
  const uint32_t link_now = link_kiosk_conns();
  for (uint8_t src = 0; src < 8; src++) {
    if (!(link_was & ~link_now & (1u << src))) continue;
    fs_wq_lock();
    for (map_reply::Slot &sl : g_map_reply) map_reply::gone(sl, src, g_link_conn[src]);
    fs_wq_unlock();
    g_link_conn[src] = (uint16_t)(g_link_conn[src] + 1 == 0 ? 1 : g_link_conn[src] + 1);
  }
  link_was = link_now;
#elif defined(LM_NETSTACK)
  // A wss client that leaves while its reply waits: dropped (the slot's next client must not
  // get it). The hook runs on loopTask (netstack_loop); chained after any other.
  static bool hooked = false;
  static void (*next_closed)(uint16_t) = nullptr;
  if (!hooked) {
    hooked = true;
    next_closed = netstack_session_closed;
    netstack_session_closed = [](uint16_t session) {
      fs_wq_lock();
      for (map_reply::Slot &sl : g_map_reply) map_reply::gone(sl, LM_KIOSK_SRC_WSS, session);
      fs_wq_unlock();
      if (next_closed != nullptr) next_closed(session);
    };
  }
#endif
#if !defined(LM_LINK)
  // The BLE central left (seen here every loop pass, as player_ble_poll sees it): its replies
  // go, and the next central is a new link. (A new central can't connect between two passes:
  // the link's events are handled on this task.)
  static bool ble_was = false;
  const bool ble_now = improv_ble_central_connected();
  if (ble_was && !ble_now) {
    fs_wq_lock();
    for (map_reply::Slot &sl : g_map_reply) map_reply::gone(sl, LM_KIOSK_SRC_BLE, g_ble_link);
    fs_wq_unlock();
    g_ble_link = (uint16_t)(g_ble_link + 1 == 0 ? 1 : g_ble_link + 1);
  }
  ble_was = ble_now;
#endif
  for (int k = 0; k < 2; k++) {
    fs_wq_lock();
    const MapCommitDone d = g_map_done[k];
    g_map_done[k].due = false;
    map_reply::Release r;
    if (d.due) r = map_reply::done(g_map_reply[k], d.seq, d.ok);
    fs_wq_unlock();
    if (!d.due) continue;
    if (!d.ok) g_map_restore[k] = {true, d.seq};  // the lamp plays it from RAM: go back
    if (k == 0) {  // the old map's files (map_replaced_files)
      if (d.ok && g_topo_drop) fs_remove(kTopoPath);
      if (d.ok) g_topo_drop = false;
      if (g_map_leftovers.done(d.ok, d.seq == g_map_seq[0])) groups_files_drop();
    }
    Log().printf("[fs] %s commit %s: reply %s\n", k == 1 ? "topology" : "map", d.ok ? "stored" : "FAILED",
                 r.out == map_reply::Out::kReply ? "sent" : r.out == map_reply::Out::kError ? "error" : "none held");
    if (r.out == map_reply::Out::kReply) {
      fs_map_send(r.src, r.conn, r.bytes, r.len);
    } else if (r.out == map_reply::Out::kError) {
      const int32_t en = lm_encode_map_not_saved(d.full, false, tx, sizeof tx);
      if (en > 0) fs_map_send(r.src, r.conn, tx, (size_t)en);
    }
  }
  fs_map_restore_run();
}

// Back to the stored map (kind 0) or topology (1) after a save of it failed: the lamp then
// plays what it has stored, as after a restart. The map streams off the flash as an upload
// does (the render plays between blocks: upload_refill_map; the effect runs on, one map
// switch); then its topology and groups, as at boot. No stored one: none, as after a restart.
// One that can't be read: the lamp keeps playing what it has in RAM (never dark). loopTask.
static void fs_map_restore(int k) {
  const char *path = k == 1 ? kTopoPath : kMapPath;
  const char *what = k == 1 ? "topology" : "map";
  const int64_t t0 = esp_timer_get_time();
  struct stat st;
  if (stat(path, &st) != 0 || st.st_size <= 0) {
    if (errno != ENOENT && st.st_size != 0) {
      Log().printf("[fs] %s restore: %s unreadable (errno %d): keeps playing the one in RAM\n", what, path, errno);
      return;
    }
    xSemaphoreTake(player_mutex, portMAX_DELAY);
    if (k == 1) {
      lm_topology_forget();
    } else {
      lm_map_forget();
    }
    xSemaphoreGive(player_mutex);
    Log().printf("[fs] %s restore: none stored: back to no %s\n", what, what);
    return;
  }
  // The map must read back whole before the lamp goes back to it (read without the player
  // lock: the render plays on).
  const bool whole = k == 1 || lm_stored_map_whole();
  stored_files_close();
  FILE *f = whole ? fs_open(path, "rb") : nullptr;
  if (f == nullptr) {
    Log().printf("[fs] %s restore: %s can't be read back: keeps playing the one in RAM\n", what, path);
    return;
  }
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  const int32_t n = lm_restore_stored(k == 1 ? kArmSubmitTopology : kArmSubmitMap,
                                      k == 1 ? upload_refill : upload_refill_map, upload_rewind, f,
                                      (size_t)st.st_size, tx, sizeof tx);
  xSemaphoreGive(player_mutex);
  fclose(f);
  const bool back = n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmResultReady;
  Log().printf("[fs] %s restore: %s (%ld B) in %d ms\n", what, back ? "back to the stored one" : "stored file refused",
               (long)st.st_size, (int)((esp_timer_get_time() - t0) / 1000));
  rx_len = 0;
  if (k == 0 && back && !lm_map_kept_fixture()) {
    // The map it went back to has its own topology, as at boot (a failed save keeps topo.pb:
    // its removal is kIfCommitted) and its groups (map_replaced_files).
    fs_replay(kTopoPath);
    fs_replay(kGroupsPath);
    gm_seed();
  }
}

// Runs the restores due (g_map_restore), unless a newer upload of that kind came meanwhile:
// the newer one wins. loopTask.
static void fs_map_restore_run() {
  for (int k = 0; k < 2; k++) {
    if (!g_map_restore[k].due) continue;
    g_map_restore[k].due = false;
    fs_wq_lock();
    const bool due = map_reply::restore_due(g_map_reply[k], g_map_restore[k].seq, false);
    fs_wq_unlock();
    if (due) fs_map_restore(k);
  }
}

// The control link's writes (an effect change's fx.pb, the coalesced fx_sel.pb, keypoints,
// the effect store), off loopTask. In place when the queue can't take them.
static void fs_write_async(const char *path, const uint8_t *data, size_t len) {
  if (!fs_wq_put(path, data, len, nullptr, 0, false)) {
    g_fs_async_inplace++;
    fs_note_written(path, data, len, fs_write_file(path, data, len));
  }
}
static void fs_remove_async(const char *path) {
  if (!fs_wq_put(path, nullptr, 0, nullptr, 0, true)) fs_remove(path);
}
// A new deck-A effect (an upload, a store load, a mesh share): its frame resumes at boot, and
// the old effect's selection / uniforms go, in that order.
static void fs_persist_effect(const uint8_t *frame, size_t len) {
  if (lm_fx_a_is_black()) return;  // Show mode's: the boot effect stays what it was
  g_fx_crc = esp_rom_crc32_le(0, frame, len);  // (a later selection is tagged with it)
  // The frame, then the old selection's removal. With no writer task both are on the flash
  // before the answer, in the same pass. A power cut between them can't put the old selection
  // on the new effect: a selection names the effect it was made for (fx_sel_tag.h).
  // mesh_look.bin follows next (lm_mesh_look_store).
  // A frame held in the FX aux region (an upload, a stored effect read back) is lent to the
  // writer, not copied: no 4 KB heap block at the moment the heap is lowest, and the save
  // leaves the dispatch (#2142). Same write: temp file, sync, rename.
  const uint32_t tag = lm_aux_lend(frame, len);
  if (tag != 0) {
    fs_wq::Op *op = fs_ok ? fs_wq::make_lent(fs_wq_alloc, kEffectPath, frame, len, (uint8_t)tag) : nullptr;
    if (op == nullptr || !fs_wq_put_op(op, kEffectPath)) {
      g_fs_async_inplace++;
      fs_write_file(kEffectPath, frame, len);
      if (op == nullptr) {
        lm_aux_return(tag);
      } else {
        fs_wq_free(op);
      }
    }
  } else {
    fs_write_async(kEffectPath, frame, len);
  }
  fs_remove_async(kEffectSelPath);
  // With the mesh on, fx.pb waits in the queue for the record the mesh makes of it (its next
  // pass reads the queued frame, lm_mesh_look_store): they go down as a pair (#1991).
  if (lm_mesh_on() && g_fs_wq_mtx != nullptr) {
    fs_wq_lock();
    g_fs_wq.hold(kEffectPath, millis());
    fs_wq_unlock();
  }
  fs_wq_write_now(kEffectPath);
  fs_wq_write_now(kEffectSelPath);
}

// Uniform keypoint store hooks (ffi.rs lm_kp_set_store): one small file per
// keypoint under the FS base, named by the fx layer ("kp_<effect>.<n>"), written
// power-loss-safe through fs_write_file.
static bool kp_path(char *path, size_t cap, const uint8_t *name, size_t len) {
  int n = snprintf(path, cap, "%s/%.*s", kFsBase, (int)len, (const char *)name);
  return n > 0 && (size_t)n < cap;
}

// The keypoint and effect-store hooks run inside lm_player_handle, with the player mutex held,
// and a littlefs write there (tens of ms, more with a compaction) held the render task off
// for that long: flash auto-suspend keeps code running during the erase, but not a task
// waiting on a lock. Their writes and removals go to the write queue (C13: the writer task
// does them, off loopTask too); a read of a queued path is served from it. No heap / a full
// queue: written in place, as before.
static bool fs_defer(const char *path, const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len, bool remove_op) {
  return fs_wq_put(path, a, a_len, b, b_len, remove_op);
}

static const size_t kFsUploadReserve = 128 * 1024;
static const size_t kFsMapMax = 128 * 1024;
// Space a saved effect or keypoint must leave free (fxs_fs_write): kFsUploadReserve plus,
// while the map is smaller than the largest one, the difference.
static size_t fs_map_reserve(size_t map) {
  return kFsUploadReserve + (map < kFsMapMax ? kFsMapMax - map : 0);
}
static size_t fs_map_size() {
  FILE *mf = fs_open(kMapPath, "rb");
  if (mf == nullptr) return 0;
  fseek(mf, 0, SEEK_END);
  long sz = ftell(mf);
  fclose(mf);
  return sz > 0 ? (size_t)sz : 0;
}

static void fs_usage_refresh() {
  if (!g_fs_usage_stale || !fs_ok) return;
  g_fs_usage_stale = false;
  const uint32_t prio = lm_prio_below_render();
  size_t total = 0, used = 0;
  if (esp_littlefs_info(kFsPartition, &total, &used) == ESP_OK) {
    g_fs_total = total;
    g_fs_used = used;
    // get_storage: what is used, the size, and what a saved effect must leave free.
    lm_set_fs_usage((uint32_t)used, (uint32_t)total, (uint32_t)fs_map_reserve(fs_map_size()));
  }
  lm_prio_restore(prio);
}

// Read-ahead for the keypoint and effect-store handlers (PR-41): they look through their
// files (a keypoint save opens all 16 slots of its effect; a store listing reads 16 record
// headers) from inside lm_player_handle, i.e. with the player mutex held, and the render
// task waited out those littlefs reads (30-70 ms on hitl-rig-1). The files a message can
// read are known before the lock (the effect's key needs the lock only for a moment, no
// flash): read them first, on the heap for this message only, and serve the hooks from
// here. A path not read ahead still goes to the flash (never the case for these arms).
struct FsPre {
  char name[20];
  uint8_t *data;  // nullptr: no such file
  uint16_t len;   // bytes held (a record header for fxs.<n>)
  uint16_t size;  // the file's size (capped)
};
static FsPre *g_pre = nullptr;
static int g_pre_n = 0;
// The map file's size, for the store's space check (C13: read ahead with the record headers,
// so no littlefs access under the mutex waits behind the writer task); -1: not read ahead.
static long g_pre_map_size = -1;
static void fs_prefetch_files(bool kp, uint32_t key);

// LED groups: a get_stored_map streams the groups out of the stored frame (kGroupsPath)
// from inside lm_player_handle; the frame (<= ~4 KiB) is read ahead here, like the
// keypoint / store files, so the render task never waits out that read.
static uint8_t *g_groups_pre = nullptr;
static size_t g_groups_pre_len = 0;

static void fs_prefetch_drop() {
  g_pre_map_size = -1;
  for (int i = 0; i < g_pre_n; i++) free(g_pre[i].data);
  free(g_pre);
  g_pre = nullptr;
  g_pre_n = 0;
  free(g_groups_pre);
  g_groups_pre = nullptr;
  g_groups_pre_len = 0;
}

static void fs_prefetch_groups() {
  FILE *f = fs_open(kGroupsPath, "rb");
  if (f == nullptr) return;
  const uint32_t prio = lm_prio_below_render();
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (size > 0 && size <= (long)kRxCap) {
    g_groups_pre = static_cast<uint8_t *>(malloc((size_t)size));
    if (g_groups_pre != nullptr) {
      g_groups_pre_len = fread(g_groups_pre, 1, (size_t)size, f);
      if (g_groups_pre_len != (size_t)size) {
        free(g_groups_pre);  // a short read: lm_groups_read goes to the flash
        g_groups_pre = nullptr;
        g_groups_pre_len = 0;
      }
    }
  }
  fclose(f);
  lm_prio_restore(prio);
}

// The player's read of the stored groups frame (ffi.rs lm_groups_read): the read-ahead
// copy when there is one, else the flash.
extern "C" int32_t lm_groups_read(uint32_t file_off, uint8_t *out, size_t cap) {
  if (g_groups_pre != nullptr) {
    if (file_off >= g_groups_pre_len) return 0;
    size_t n = g_groups_pre_len - file_off;
    if (n > cap) n = cap;
    memcpy(out, g_groups_pre + file_off, n);
    return (int32_t)n;
  }
  if (!fs_ok) return -1;
  FILE *f = fs_open(kGroupsPath, "rb");
  if (f == nullptr) return -1;
  size_t n = 0;
  if (fseek(f, (long)file_off, SEEK_SET) == 0) n = fread(out, 1, cap, f);
  fclose(f);
  return (int32_t)n;
}

// get_stored_map out of the stored files (ffi.rs lm_stored_map_file): map.pb / topo.pb,
// each opened at its first read and kept open until the request is answered
// (stored_files_close). Reads go to the file descriptor, never through stdio: fs_open's
// streams are unbuffered and newlib's fread then fetches one byte per call. A write still
// queued for the writer task opens as its queued bytes (fs_wq_open, no descriptor).
static FILE *g_stored_f[2] = {nullptr, nullptr};
static long g_stored_size[2] = {-1, -1};

static FILE *stored_file(uint32_t which) {
  if (which > 1 || !fs_ok) return nullptr;
  if (g_stored_f[which] == nullptr) {
    FILE *f = fs_open(which == 0 ? kMapPath : kTopoPath, "rb");
    if (f == nullptr) return nullptr;
    long n = -1;
    if (fseek(f, 0, SEEK_END) == 0) n = ftell(f);
    if (n < 0) {
      fclose(f);
      return nullptr;
    }
    g_stored_f[which] = f;
    g_stored_size[which] = n;
  }
  return g_stored_f[which];
}

static void stored_files_close() {
  for (int i = 0; i < 2; i++) {
    if (g_stored_f[i] != nullptr) fclose(g_stored_f[i]);
    g_stored_f[i] = nullptr;
    g_stored_size[i] = -1;
  }
}

extern "C" int32_t lm_stored_size(uint32_t which) {
  if (stored_file(which) == nullptr) return -1;
  return (int32_t)g_stored_size[which];
}

extern "C" int32_t lm_stored_read(uint32_t which, uint32_t off, uint8_t *out, size_t cap) {
  FILE *f = stored_file(which);
  if (f == nullptr) return -1;
  if ((long)off >= g_stored_size[which]) return 0;
  const int fd = fileno(f);
  if (fd < 0) {  // a queued write's bytes (fopencookie)
    if (fseek(f, (long)off, SEEK_SET) != 0) return -1;
    return (int32_t)fread(out, 1, cap, f);
  }
  if (lseek(fd, (off_t)off, SEEK_SET) < 0) return -1;
  size_t got = 0;
  while (got < cap) {
    const ssize_t r = read(fd, out + got, cap - got);
    if (r < 0) return -1;
    if (r == 0) break;
    got += (size_t)r;
  }
  return (int32_t)got;
}

// LED groups: the group module an effect about to load links to (/lfs/gm/<hash>.fxm), read
// here, ahead of the player mutex, so the load's lm_gm_fetch copies it from RAM instead of
// the render task waiting out a littlefs read. One module (<= the effect cap), kept until a
// load takes it or another replaces it; the pointer only changes under the player mutex.
static uint8_t *g_gm_pre = nullptr;
static size_t g_gm_pre_len = 0;
static uint32_t g_gm_pre_hash = 0;
// The read-ahead found no module for this hash: the load links with none, no flash open
// under the mutex either (cleared when a module for it is stored).
static uint32_t g_gm_pre_absent = 0;
static void gm_pre_state(uint32_t *have, uint32_t *absent) {
  *have = g_gm_pre_hash;
  *absent = g_gm_pre_absent;
}

static void gm_absent_clear(uint32_t hash) {
  if (hash == 0 || hash != g_gm_pre_absent || player_mutex == nullptr) return;
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  if (g_gm_pre_absent == hash) g_gm_pre_absent = 0;
  xSemaphoreGive(player_mutex);
}

// Read /lfs/gm/<hash>.fxm into `out` (`cap` bytes), or with `out` null into a new heap
// buffer (*heap, at most `cap`). Its length; 0 when there is none; < 0 on an error or when
// it is over `cap`.
static int32_t gm_read(uint32_t hash, uint8_t *out, size_t cap, uint8_t **heap) {
  char path[48];
  gm_path(path, sizeof path, hash);
  FILE *f = fs_open(path, "rb");
  if (f == nullptr) return 0;
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  int32_t r = -2;
  if (size > 0 && (size_t)size <= cap) {
    if (out == nullptr) out = *heap = static_cast<uint8_t *>(malloc((size_t)size));
    r = out != nullptr ? (int32_t)fread(out, 1, (size_t)size, f) : -1;
  }
  fclose(f);
  if (r == (int32_t)size) return r;
  if (heap != nullptr && *heap != nullptr) {
    free(*heap);
    *heap = nullptr;
  }
  return r < 0 ? r : -1;
}

__attribute__((noinline)) static void gm_prefetch(const uint8_t *frame, size_t len) {
  if (!fs_ok || player_mutex == nullptr) return;
  const uint32_t hash = lm_gm_effect_import_hash(frame, len);
  if (hash == 0 || hash == g_gm_pre_hash || hash == g_gm_pre_absent) return;
  uint8_t *buf = nullptr;
  const uint32_t prio = lm_prio_below_render();
  const int32_t n = gm_read(hash, nullptr, kRxCap, &buf);
  lm_prio_restore(prio);
  if (n <= 0) {
    // None stored: the load links with none, and doesn't look again. (An error or no heap:
    // the load reads the flash itself.)
    if (n == 0) {
      xSemaphoreTake(player_mutex, portMAX_DELAY);
      g_gm_pre_absent = hash;
      xSemaphoreGive(player_mutex);
    }
    return;
  }
  xSemaphoreTake(player_mutex, portMAX_DELAY);
  uint8_t *old = g_gm_pre;
  g_gm_pre = buf;
  g_gm_pre_len = (size_t)n;
  g_gm_pre_hash = hash;
  xSemaphoreGive(player_mutex);
  free(old);
}

// The player's read of a stored group module (ffi.rs gm.rs, under the player mutex): the
// read-ahead copy when it is the one, else the flash (a load nothing read ahead for: a stored
// effect, a kiosk or power transition, the boot replay).
extern "C" int32_t lm_gm_fetch(uint32_t hash, uint8_t *out, size_t cap) {
  if (g_gm_pre != nullptr && g_gm_pre_hash == hash) {
    if (g_gm_pre_len > cap) return -2;
    memcpy(out, g_gm_pre, g_gm_pre_len);
    const int32_t n = (int32_t)g_gm_pre_len;
    free(g_gm_pre);
    g_gm_pre = nullptr;
    g_gm_pre_len = 0;
    g_gm_pre_hash = 0;
    return n;
  }
  if (!fs_ok) return -1;
  if (hash == g_gm_pre_absent) return 0;  // the read-ahead found none
  return gm_read(hash, out, cap, nullptr);
}

static void fs_prefetch(const uint8_t *msg, size_t len) {
  if (!fs_ok) return;
  const int32_t arm = lm_envelope_arm(msg, len);
  if (arm == kArmGetStoredMap) {
    // (A map / topology commit still queued held it at the transports' gate first:
    // fs_msg_after_commit. A transport without the gate reads the queued frame, or waits here.)
    fs_wq_wait_path(kMapPath, 1500);
    fs_wq_wait_path(kTopoPath, 1500);
    fs_prefetch_groups();
    return;
  }
  if (arm == kArmSubmitEffect) gm_prefetch(msg, len);  // the module its load links to
  const bool kp = arm >= 40 && arm <= 44;  // save / delete / list / get / blend keypoints
  // The effect store; the kiosk arms' kiosk_effect_mask (get_kiosk_status, set_kiosk_config,
  // kiosk_unlock, kiosk_visitor_hello) reads its record headers too. A plain submit_effect
  // reads none (it may run while the writer writes: fs_gate.h, #2405).
  const bool fxs = (arm == kArmSubmitEffect && !lm_submit_effect_plain(msg, len)) || (arm >= 140 && arm <= 142) ||
                   (arm >= 92 && arm <= 94) || arm == 154;
  if (!kp && !fxs) return;
  uint32_t key = 0;
  if (kp) {
    xSemaphoreTake(player_mutex, portMAX_DELAY);  // the deck's effect: no flash
    key = lm_kp_key(msg, len);
    xSemaphoreGive(player_mutex);
    if (key == 0) return;
  }
  fs_prefetch_files(kp, key);
}
static void fs_prefetch_fxs() {
  if (fs_ok) fs_prefetch_files(false, 0);
}
// The calling task's CPU time so far (FreeRTOS run-time stats, us): a read-ahead's wall time
// against its own CPU time says whether it computed / waited on the flash, or waited for the
// render task (it runs below render). ctrldrop loopstall: a store read-ahead took ~50 ms
// with its 16 lookups; tried with one directory walk instead, it took 54 ms of which 46-49 ms
// were loopTask's own CPU (walk 30 ms, ~8 ms per file found): littlefs metadata work, not
// render preemption, so the walk was dropped.
__attribute__((noinline)) static uint32_t self_cpu_us() {
  TaskStatus_t st;
  vTaskGetInfo(nullptr, &st, pdFALSE, eRunning);
  return (uint32_t)st.ulRunTimeCounter;
}

static void fs_prefetch_files(bool kp, uint32_t key) {
  const uint32_t w0 = (uint32_t)esp_timer_get_time(), c0 = self_cpu_us();
  int found = 0;
  const int n = 16;  // keypoint::MAX_KEYPOINTS / effect_store::MAX_STORED
  const size_t cap = kp ? 2048 : lm_fxs_header_cap();
  g_pre = static_cast<FsPre *>(calloc(n, sizeof(FsPre)));
  if (g_pre == nullptr) return;
  g_pre_n = n;
  const uint32_t prio = lm_prio_below_render();  // littlefs lookups: below render too
  if (!kp) {
    g_pre_map_size = 0;
    if (FILE *mf = fs_open(kMapPath, "rb")) {
      fseek(mf, 0, SEEK_END);
      const long sz = ftell(mf);
      fclose(mf);
      g_pre_map_size = sz > 0 ? sz : 0;
    }
  }
  for (int i = 0; i < n; i++) {
    FsPre &e = g_pre[i];
    if (kp) snprintf(e.name, sizeof e.name, "kp_%08lx.%d", (unsigned long)key, i);
    else snprintf(e.name, sizeof e.name, "fxs.%d", i);
    char path[48];
    snprintf(path, sizeof path, "%s/%s", kFsBase, e.name);
    FILE *f = fs_open(path, "rb");
    if (f == nullptr) continue;
    found++;
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    fseek(f, 0, SEEK_SET);
    size_t want = size > 0 ? ((size_t)size < cap ? (size_t)size : cap) : 0;
    e.data = static_cast<uint8_t *>(malloc(want ? want : 1));
    if (e.data != nullptr) {
      e.len = (uint16_t)fread(e.data, 1, want, f);
      e.size = (uint16_t)(size > 0xffff ? 0xffff : size);
    } else {
      g_pre_n = i;  // out of heap: the rest from flash, as before
      fclose(f);
      break;
    }
    fclose(f);
  }
  lm_prio_restore(prio);
  const uint32_t w2 = (uint32_t)esp_timer_get_time();
  if (w2 - w0 >= 20000)
    Log().printf("[fs] read-ahead %s %lu ms (cpu %lu ms): %d found of 16\n", kp ? "kp" : "fxs",
                 (unsigned long)((w2 - w0) / 1000), (unsigned long)((self_cpu_us() - c0) / 1000), found);
}

// -1: not read ahead (use the flash), -2: read ahead and absent, else the bytes copied.
static int32_t fs_prefetched(const char *name, uint8_t *buf, size_t cap) {
  for (int i = 0; i < g_pre_n; i++) {
    const FsPre &e = g_pre[i];
    if (strcmp(e.name, name) != 0) continue;
    if (e.data == nullptr) return -2;
    if (cap > e.len && e.size > e.len) return -1;  // wants more than was read ahead
    size_t got = e.len < cap ? e.len : cap;
    memcpy(buf, e.data, got);
    return (int32_t)got;
  }
  return -1;
}

static int32_t kp_fs_read(const uint8_t *name, size_t len, uint8_t *buf, size_t cap) {
  char path[48];
  if (!kp_path(path, sizeof path, name, len)) return -1;
  {  // a queued write (or removal) of it: newer than the read-ahead
    FILE *q = nullptr;
    const int r = fs_wq_open(path, &q);
    if (r < 0) return -1;  // (no heap to copy it: never the older file)
    if (r > 0) {
      if (q == nullptr) return -1;
      size_t got = fread(buf, 1, cap, q);
      fclose(q);
      return got > 0 ? (int32_t)got : -1;
    }
  }
  if (g_pre_n) {
    char nm[20];
    if (len < sizeof nm) {
      memcpy(nm, name, len);
      nm[len] = 0;
      const int32_t p = fs_prefetched(nm, buf, cap);
      if (p == -2) return -1;
      if (p >= 0) return p > 0 ? p : -1;
    }
  }
  FILE *f = fs_open(path, "rb");
  if (f == nullptr) return -1;
  size_t got = fread(buf, 1, cap, f);
  fclose(f);
  return got > 0 ? (int32_t)got : -1;
}

// Whether n more bytes fit and leave `reserve` free (fs_room.h: one rule for stored effects
// and looks). From the usage measured after the last write (fs_usage_refresh) plus what is
// still queued: never a filesystem walk under the player mutex.
static bool fs_has_room(size_t n, size_t reserve) {
  if (g_fs_usage_stale && !g_fs_defer) fs_usage_refresh();
  size_t used = g_fs_used;
  if (g_fs_wq_mtx != nullptr) {  // (queued writes are not on the flash yet)
    fs_wq_lock();
    used += g_fs_wq.pending_bytes(lm_fsroom::kBlock);
    fs_wq_unlock();
  }
  return lm_fsroom::fits(g_fs_total, used, n, reserve);
}

// A new look must leave kLookReserve free, for the lamp's own files; saving over one is always
// tried. 0: saved (or queued), -2: no room, -1: the write failed.
static int32_t kp_fs_write(const uint8_t *name, size_t len, const uint8_t *buf, size_t n) {
  char path[48];
  if (!kp_path(path, sizeof path, name, len)) return -1;
  uint8_t b;
  const bool replaces = kp_fs_read(name, len, &b, 1) > 0;
  if (!fs_has_room(n, replaces ? 0 : lm_fsroom::kLookReserve)) {
    if (!replaces) {
      Log().printf("[fs] look refused: %u B of %u used, %u kept free\n", (unsigned)g_fs_used, (unsigned)g_fs_total,
                   (unsigned)lm_fsroom::kLookReserve);
      return -2;
    }
    return fs_write_file(path, buf, n) ? 0 : -2;  // here, not queued: the answer says whether it fit
  }
  if (fs_defer(path, buf, n, nullptr, 0, false)) return 0;
  return fs_write_file(path, buf, n) ? 0 : -1;
}

static void kp_fs_remove(const uint8_t *name, size_t len) {
  char path[48];
  if (kp_path(path, sizeof path, name, len) && !fs_defer(path, nullptr, 0, nullptr, 0, true)) fs_remove(path);
}

// Effect store hooks (ffi.rs lm_fxs_set_store): read / remove are the keypoint ones
// (a record is a small file under the same base, "fxs.<n>"); a write is the record
// header plus the .fxb, as one power-loss-safe file.
//
// The store must never take the room a map upload needs (docs/design/effect-store.md
// "Flash budget"): a 2048-LED map is ~122 KB, and replacing it stages the new one in
// upload.tmp next to the old. So a store is refused (-2, store_no_space) unless, after
// it, the filesystem keeps kFsUploadReserve free plus, while the map is smaller than the
// largest one, the difference.
static int32_t fxs_fs_write(const uint8_t *name, size_t len, const uint8_t *a, size_t a_len, const uint8_t *b,
                            size_t b_len) {
  char path[48];
  if (!kp_path(path, sizeof path, name, len)) return -1;
  size_t map = g_pre_map_size > 0 ? (size_t)g_pre_map_size : 0;
  if (g_pre_map_size < 0) map = fs_map_size();  // not read ahead (never for the store arms)
  const size_t reserve = fs_map_reserve(map);
  if (!fs_has_room(a_len + b_len, reserve)) {
    Log().printf("[fxs] store refused: %u B of %u used, need %u + %u reserved for a map upload\n", (unsigned)g_fs_used,
                 (unsigned)g_fs_total, (unsigned)lm_fsroom::need(a_len + b_len), (unsigned)reserve);
    return -2;
  }
  if (fs_defer(path, a, a_len, b, b_len, false)) return 0;
  return fs_write_parts(path, a, a_len, b, b_len) ? 0 : -1;
}
