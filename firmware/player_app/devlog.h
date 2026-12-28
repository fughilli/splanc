// The device log on the device (docs/design/device-log.md): the retained keep ring in RTC
// no-init RAM, tapped from the Log() ring (serial_log.h), and the get_device_log server
// over it and the netstack's session-close store (netstack_transport.cpp), and the member
// telemetry record (telemetry_record.h).
//
// Include from ONE translation unit per image (main.cpp, relay_main.cpp): it defines the
// image's retained keep-ring storage.
#ifndef FIRMWARE_PLAYER_APP_DEVLOG_H_
#define FIRMWARE_PLAYER_APP_DEVLOG_H_

#include <esp_attr.h>
#include <esp_system.h>

#include "devlog_keep.h"
#include "devlog_wire.h"
#include "incident.h"  // DEVICE_LOG_INCIDENTS (L2)
#include "serial_log.h"

// The keep ring's size. The C6 images: 3 KB of LP SRAM (which is HP heap otherwise,
// docs/design/lp-core.md). The P4 (LM_LINK): 8 KB of its 32 KB LP SRAM.
#ifndef LM_DEVLOG_KEEP_BYTES
#if defined(LM_LINK)
#define LM_DEVLOG_KEEP_BYTES 8192
#else
#define LM_DEVLOG_KEEP_BYTES 3072
#endif
#endif

namespace lm_devlog {

// DEVICE_LOG_TELEMETRY (#1424): this chip's member telemetry record (main.cpp, relay_main.cpp;
// weak: absent from an image without it). Source 1 on a front end answers the P4's half from
// its HEARTBEAT copy.
int telemetry_serve(const Request &q, uint8_t *out, size_t cap) __attribute__((weak));

// DEVICE_LOG_MEMBER (docs/design/mesh-messaging.md §5): this member's records (member_record.rs),
// a page of at most `max` bytes from record q.offset (main.cpp; weak: absent from an image
// without it).
int member_serve(const Request &q, uint32_t max, uint8_t *out, size_t cap) __attribute__((weak));

// The reply carrying one telemetry record (layout `layout`, `n` bytes): record 0 of 1.
inline int encode_telemetry(const Request &q, const uint8_t *rec, size_t n, uint32_t layout, uint32_t boot_count,
                            uint8_t *out, size_t cap) {
  Reply r;
  r.part = kPartTelemetry;
  r.source = q.source;
  r.node = q.node;
  r.end = 1;
  r.next = 1;
  r.seg[0] = rec;
  r.seg_len[0] = n;
  r.layout = layout;
  r.record_size = (uint32_t)n;
  r.boot_count = boot_count;
  return encode_reply(r, out, cap);
}

struct KeepStore {
  KeepHeader h;
  uint8_t buf[LM_DEVLOG_KEEP_BYTES];
};
// Survives a software reset, a panic and a watchdog; garbage after a power-on (the CRC).
RTC_NOINIT_ATTR static KeepStore g_keep_store;

#if !defined(LM_LINK)
// The netstack's session-close store (netstack_transport.cpp records into it through
// lm_devlog_closes). The P4 has no wss sessions of its own (its front end's are the C6's):
// no store, and CLOSES answers "unsupported".
// Kept across an OTA-loader stay (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt); the
// keep ring above is too big for the loader-kept prefix and is not.
__attribute__((section(".rtc_noinit.lm_kept.4_closes"))) static CloseStore g_close_store;
#endif

inline KeepRing &keep() {
  static KeepRing ring;
  return ring;
}

inline const char *reset_name(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "power-on";
    case ESP_RST_EXT: return "external";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "panic";
    case ESP_RST_INT_WDT: return "interrupt watchdog";
    case ESP_RST_TASK_WDT: return "task watchdog";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_DEEPSLEEP: return "deep sleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    case ESP_RST_USB: return "usb";
    case ESP_RST_JTAG: return "jtag";
    case ESP_RST_EFUSE: return "efuse";
    default: return "unknown";
  }
}

// First thing in setup(), before the first log line: keep what a reset left, count this
// boot, write its marker, and start the tap.
inline void boot() {
  KeepRing &k = keep();
  k.attach(&g_keep_store.h, g_keep_store.buf, sizeof g_keep_store.buf);
  // The records name strings by offset: only this image's are kept.
  const lm_deflog::BuildId &id = log_build_id();
  const bool kept = k.boot(id.crc);
  const uint64_t was = k.end() - k.start();
  char mk[64];
  const size_t n = boot_marker(mk, sizeof mk, k.boot_count(), reset_name(esp_reset_reason()));
  uint8_t hdr[lm_deflog::kMaxHeader];
  const size_t hn = lm_deflog::text_header(hdr, (uint32_t)millis(), n);
  k.append(hdr, hn, reinterpret_cast<const uint8_t *>(mk), n);
  Log().keep_attach(&k);
  // The image the console's records are for, as text (a decoder reads it before it has
  // any strings): tools/logstrings.py matches it to a string table.
  Log().textf("[log] build=%08lx:%lu:%08lx (%s)\n", (unsigned long)id.base, (unsigned long)id.size,
              (unsigned long)id.crc, Log().text() ? "text; LOG BIN for records" : "records; LOG TEXT for text");
#if !defined(LM_LINK)
  closes_boot(&g_close_store);
#endif
  Log().printf("[devlog] keep ring %u B: %s (%u B from before), boot %u\n", (unsigned)k.capacity(),
               kept ? "kept" : "cleared", (unsigned)was, (unsigned)k.boot_count());
}

// DEVICE_LOG_TEXT from the records: rendered whole records from q.offset, up to `max` bytes
// of text. noinline: its text buffer stays off the dispatch path's other frames.
__attribute__((noinline)) inline int serve_text(const Request &q, Reply r, size_t max, uint8_t *out, size_t cap) {
  char text[kMaxBytesWss];
  if (max > sizeof text) max = sizeof text;
  size_t tn = 0;
  int n = -1;
  Log().locked([&] {
    const KeepRing &k = keep();
    uint64_t p = k.align(q.offset);
    r.offset = p;
    uint8_t rec[lm_deflog::kMaxRecord];
    for (;;) {
      const size_t rn = k.record_at(p, rec, sizeof rec);
      if (rn == 0) break;
      // Rendered straight into the page; a line that doesn't fit waits for the next page
      // (one longer than a whole page is cut).
      const size_t ln = lm_deflog::render(rec, rn, log_rodata_at, nullptr, text + tn, max - tn);
      if (tn + ln > max) {
        if (tn != 0) break;
        tn = max;
      } else {
        tn += ln;
      }
      p += rn;
    }
    r.start = k.start();
    r.end = k.end();
    r.next = p;
    r.boot_start = k.boot_start();
    r.seg[0] = reinterpret_cast<const uint8_t *>(text);
    r.seg_len[0] = tn;
    n = encode_reply(r, out, cap);
  });
  return n;
}

// get_log_strings: the strings at these offsets of this image's read-only data (owner
// checks are the caller's). The reply length, or <= 0.
inline int serve_strings(const uint8_t *msg, size_t len, uint8_t *out, size_t cap) {
  uint32_t offs[kMaxStrings];
  size_t n = 0;
  if (!parse_strings_request(msg, len, offs, &n)) return -1;
  const char *strs[kMaxStrings];
  for (size_t i = 0; i < n; i++) strs[i] = log_rodata_at(nullptr, offs[i]);
  uint8_t build[12];
  log_build_id().put(build);
  // Fewer strings until the reply fits.
  for (; n > 0; n--) {
    const int k = encode_strings(build, offs, strs, n, nullptr, out, cap);
    if (k > 0) return k;
  }
  return encode_strings(build, offs, strs, 0, nullptr, out, cap);
}

// Answer `q` from this chip's stores into out[0..cap): the reply length, or -1 (no room).
// The caller has decided the source is this chip's.
inline int serve_local(const Request &q, uint8_t *out, size_t cap) {
  if (q.node != 0) return encode_error(q, "unsupported", out, cap);  // the mesh: L3
  // Room for the reply's header fields (at most ~80 B) and the counters.
  const size_t room = cap > 160 ? cap - 160 : 0;
  size_t max = clamp_max_bytes(q.max_bytes, kMaxBytesWss);
  if (max > room) max = room;
  Reply r;
  r.part = q.part;
  r.source = q.source;
  r.node = q.node;
  r.boot_count = keep().attached() ? keep().boot_count() : 0;
  if (q.part == kPartRecords) {
    if (!keep().attached()) return encode_error(q, "unsupported", out, cap);
    uint8_t build[12];
    log_build_id().put(build);
    r.build = build;
    r.build_len = sizeof build;
    int n = -1;
    Log().locked([&] {
      const KeepRing &k = keep();
      uint64_t from = 0;
      const size_t got = k.read(q.offset, max, &from, &r.seg[0], &r.seg_len[0], &r.seg[1], &r.seg_len[1]);
      r.start = k.start();
      r.end = k.end();
      r.offset = from;
      r.next = from + got;
      r.boot_start = k.boot_start();
      n = encode_reply(r, out, cap);
    });
    return n;
  }
  if (q.part == kPartText) {
    // Clients that don't decode records (older apps, a mesh gateway's reader): the device
    // renders them. Offsets are record positions, as for RECORDS (a client only pages by
    // `next`).
    if (!keep().attached()) return encode_error(q, "unsupported", out, cap);
    return serve_text(q, r, max, out, cap);
  }
  if (q.part == kPartCloses) {
#if defined(LM_LINK)
    return encode_error(q, "unsupported", out, cap);
#else
    const CloseStore *s = &g_close_store;
    uint8_t recs[kCloseRing * kCloseRecSize];
    uint8_t ctr[kCloseReasons * 2];
    uint64_t first = 0;
    const uint32_t n = closes_page(*s, q.offset, (uint32_t)max, recs, &first);
    closes_counters(*s, ctr);
    r.start = closes_first(*s);
    r.end = s->count;
    r.offset = first;
    r.next = first + n;
    r.seg[0] = recs;
    r.seg_len[0] = n * kCloseRecSize;
    r.layout = kCloseLayout;
    r.record_size = kCloseRecSize;
    r.counters = ctr;
    r.counters_len = sizeof ctr;
    return encode_reply(r, out, cap);
#endif
  }
  // DEVICE_LOG_INCIDENTS: the incident ring (incident.h; weak: absent from an image without it).
  if (q.part == kPartIncidents && lm_incident_serve) return lm_incident_serve(q, (uint32_t)max, out, cap);
  if (q.part == kPartTelemetry && telemetry_serve) return telemetry_serve(q, out, cap);
  if (q.part == kPartMember && member_serve) return member_serve(q, (uint32_t)max, out, cap);
  return encode_error(q, "unsupported", out, cap);
}

}  // namespace lm_devlog

#if !defined(LM_LINK)
// A mesh member's answer to a device-log read the gateway relayed (mesh_glue.h serve_devlog,
// docs/design/device-log.md "Mesh"): `msg` is a ClientMessage{get_device_log} for THIS chip,
// answered into out[0..cap) from its own stores. Source 1 (a front end's P4) is not relayed
// over the mesh: "unsupported_source". The ServerMessage length, or <= 0.
extern "C" int32_t lm_devlog_serve(const uint8_t *msg, uint32_t len, uint8_t *out, uint32_t cap) {
  lm_devlog::Request q;
  if (!lm_devlog::parse_request(msg, len, &q)) return -1;
  q.node = 0;  // this chip: the gateway addressed it
  // A P4 front end answers its P4's telemetry from the HEARTBEAT copy (no link round trip).
  if (q.source != 0 && q.part != lm_devlog::kPartTelemetry)
    return lm_devlog::encode_error(q, "unsupported_source", out, cap);
  return lm_devlog::serve_local(q, out, cap);
}
#endif

#if !defined(LM_LINK)
// The close store for netstack_transport.cpp (its weak reference; the OTA loader has none).
extern "C" lm_devlog::CloseStore *lm_devlog_closes() { return &lm_devlog::g_close_store; }
#endif

#endif  // FIRMWARE_PLAYER_APP_DEVLOG_H_
