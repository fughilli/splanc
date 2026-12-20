// Host tests for the device log's retained stores (devlog_keep.h): the keep ring (wrap,
// magic / CRC invalidation, the boot marker, sampling of noisy lines) and the session-close
// store (records, counters, paging, the 12-byte encoding).
#include "firmware/player_app/devlog_keep.h"

#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>

#include "rr_case.h"

using namespace lm_devlog;

namespace {

constexpr uint32_t kCap = 64;

struct Retained {
  KeepHeader h;
  uint8_t buf[kCap];
};

// What survives a reset is the RTC memory: keep it outside the KeepRing (whose own fields
// are per-boot RAM), as on the device.
struct Device {
  Retained *mem;
  KeepRing ring;
  explicit Device(Retained *m) : mem(m) { ring.attach(&m->h, m->buf, kCap); }
};

std::string all(const KeepRing &r) {
  uint64_t from = 0;
  const uint8_t *a, *b;
  size_t an, bn;
  r.read(0, 1 << 20, &from, &a, &an, &b, &bn);
  return std::string((const char *)a, an) + std::string((const char *)b, bn);
}

void tap(KeepRing &r, const char *s, uint32_t now = 0) { r.tap((const uint8_t *)s, strlen(s), now); }

void test_crc32_check_value() {
  // The standard CRC-32 check value.
  assert(crc32("123456789", 9) == 0xCBF43926u);
}

void test_power_on_garbage_is_cleared() {
  Retained m;
  memset(&m, 0xa5, sizeof m);
  Device d(&m);
  assert(!d.ring.boot());
  assert(d.ring.boot_count() == 1);
  assert(d.ring.end() == 0 && d.ring.start() == 0 && d.ring.boot_start() == 0);
  assert(all(d.ring).empty());
}

void test_reset_keeps_content_and_counts_boots() {
  Retained m;
  memset(&m, 0, sizeof m);
  {
    Device d(&m);
    d.ring.boot();
    tap(d.ring, "first boot line\n");
  }
  Device d2(&m);  // a software reset: same memory
  assert(d2.ring.boot());
  assert(d2.ring.boot_count() == 2);
  assert(d2.ring.boot_start() == 16);
  char mk[64];
  const size_t n = boot_marker(mk, sizeof mk, d2.ring.boot_count(), "watchdog");
  assert(std::string(mk, n) == "--- boot 2 (reset: watchdog) ---\n");
  d2.ring.append((const uint8_t *)mk, n);
  tap(d2.ring, "x\n");
  assert(all(d2.ring) == "first boot line\n--- boot 2 (reset: watchdog) ---\nx\n");
}

void test_corrupt_header_or_magic_invalidates() {
  Retained m;
  memset(&m, 0, sizeof m);
  Device d(&m);
  d.ring.boot();
  tap(d.ring, "kept\n");
  assert(d.ring.valid());
  m.h.head ^= 1;  // a torn header: the CRC no longer matches
  Device d2(&m);
  assert(!d2.ring.boot() && d2.ring.boot_count() == 1 && all(d2.ring).empty());
  tap(d2.ring, "again\n");
  m.h.magic = 0x12345678;  // another image's layout
  Device d3(&m);
  assert(!d3.ring.boot() && all(d3.ring).empty());
}

void test_wrap_keeps_the_newest_bytes() {
  Retained m;
  memset(&m, 0, sizeof m);
  Device d(&m);
  d.ring.boot();
  std::string want;
  for (int i = 0; i < 20; i++) {
    char line[16];
    snprintf(line, sizeof line, "line %02d\n", i);  // 8 bytes
    tap(d.ring, line);
    want += line;
  }
  assert(d.ring.end() == 160);
  assert(d.ring.start() == 160 - kCap);
  assert(all(d.ring) == want.substr(want.size() - kCap));
  // A read from before the start starts at the start; a page in the middle can wrap.
  uint64_t from = 0;
  const uint8_t *a, *b;
  size_t an, bn;
  size_t n = d.ring.read(150, 100, &from, &a, &an, &b, &bn);
  assert(from == 150 && n == 10 && std::string((const char *)a, an) + std::string((const char *)b, bn) ==
                                       want.substr(150));
  n = d.ring.read(120, 30, &from, &a, &an, &b, &bn);  // 120 % 64 = 56: wraps after 8
  assert(n == 30 && an == 8 && bn == 22);
  assert(std::string((const char *)a, an) + std::string((const char *)b, bn) == want.substr(120, 30));
  n = d.ring.read(500, 30, &from, &a, &an, &b, &bn);
  assert(n == 0 && from == 160);
  // One write larger than the ring keeps its tail.
  std::string big(100, 'z');
  big += "\n";
  tap(d.ring, big.c_str());
  assert(all(d.ring) == big.substr(big.size() - kCap));
  // The boot start is clamped to what is still kept.
  assert(d.ring.boot_start() == d.ring.start());
}

void test_noisy_lines_are_sampled_per_prefix() {
  static struct {
    KeepHeader h;
    uint8_t buf[4096];
  } m;
  memset(&m, 0, sizeof m);
  KeepRing r;
  r.attach(&m.h, m.buf, sizeof m.buf);
  r.boot();
  tap(r, "[net] t=1 a\n", 1000);       // first: kept
  tap(r, "[net] t=2 b\n", 5000);       // within 60 s: dropped
  tap(r, "[relay] heap=1\n", 6000);   // another prefix: kept
  tap(r, "[wss] closing: x\n", 7000);  // an event: always kept
  tap(r, "[net] t=3 c\n", 61001);      // 60 s after the first: kept
  tap(r, "[net] other\n", 61002);      // not the prefix "[net] t=": kept
  tap(r, "[relay] heap=2\n", 30000);   // dropped
  assert(all(r) == "[net] t=1 a\n[relay] heap=1\n[wss] closing: x\n[net] t=3 c\n[net] other\n");
}

void test_sampling_works_byte_by_byte_and_across_calls() {
  static struct {
    KeepHeader h;
    uint8_t buf[1024];
  } m;
  memset(&m, 0, sizeof m);
  KeepRing r;
  r.attach(&m.h, m.buf, sizeof m.buf);
  r.boot();
  // Byte at a time (Print::write(uint8_t)), and several lines in one call.
  const char *s = "[stack] free 1\n[stack] free 2\nhello\n[sta";
  for (const char *p = s; *p; p++) r.tap((const uint8_t *)p, 1, 100);
  tap(r, "rt] done\n[st", 200);
  tap(r, "ack] free 3\n", 300);
  assert(all(r) == "[stack] free 1\nhello\n[start] done\n");
  // A short line that is a prefix of a noisy one is kept whole.
  tap(r, "[mt]\n", 400);
  assert(all(r) == "[stack] free 1\nhello\n[start] done\n[mt]\n");
}

void test_boot_marker_numbers() {
  char b[64];
  assert(std::string(b, boot_marker(b, sizeof b, 1, "power-on")) == "--- boot 1 (reset: power-on) ---\n");
  assert(std::string(b, boot_marker(b, sizeof b, 4294967295u, "x")) == "--- boot 4294967295 (reset: x) ---\n");
  // Truncated to the buffer, always terminated.
  assert(boot_marker(b, 8, 12, "panic") == 7 && b[7] == 0);
}

// -- the close store ---------------------------------------------------------------------

CloseRec rec(uint8_t reason, uint32_t t) {
  CloseRec r{};
  r.reason = reason;
  r.session = 1;
  r.was_ws_up = 1;
  r.flags = kCloseFlagTls | (3 << 4);
  r.err = -0x7880;
  r.uptime_ms = t;
  return r;
}

void test_close_store_survives_reset_and_clears_garbage() {
  CloseStore s;
  memset(&s, 0x5a, sizeof s);
  assert(!closes_boot(&s));
  assert(s.count == 0 && s.counters[0] == 0 && s.boot_count == 1);
  closes_record(&s, rec(kCloseTakeover, 10), true);
  assert(closes_boot(&s));  // a reset keeps it
  assert(s.count == 1 && s.counters[kCloseTakeover] == 1 && s.boot_count == 2);
  s.counters[3] = 7;  // a stray write: the CRC catches it
  assert(!closes_boot(&s) && s.count == 0);
}

void test_close_ring_and_counters() {
  CloseStore s;
  memset(&s, 0, sizeof s);
  closes_boot(&s);
  for (uint32_t i = 0; i < 11; i++) closes_record(&s, rec((uint8_t)(i % 3 + 1), 100 + i), true);
  closes_record(&s, rec(kCloseServed, 999), false);  // counted, not kept
  assert(s.count == 11);
  assert(s.counters[1] == 4 && s.counters[2] == 4 && s.counters[3] == 3 && s.counters[kCloseServed] == 1);
  assert(closes_first(s) == 3);
  uint8_t out[kCloseRing * kCloseRecSize];
  uint64_t first = 0;
  // From 0: the oldest kept (3), as many as fit 30 bytes (2 records).
  uint32_t n = closes_page(s, 0, 30, out, &first);
  assert(first == 3 && n == 2);
  // Record 3: reason 3 % 3 + 1 = 1, uptime 103, err -0x7880, flags.
  const uint8_t want[12] = {1, 1, 1, 0x31, 0x80, 0x87, 0xff, 0xff, 103, 0, 0, 0};
  assert(memcmp(out, want, 12) == 0);
  n = closes_page(s, 9, 1024, out, &first);
  assert(first == 9 && n == 2 && out[8] == 109 && out[12 + 8] == 110);
  n = closes_page(s, 11, 1024, out, &first);
  assert(first == 11 && n == 0);
  n = closes_page(s, 50, 1024, out, &first);
  assert(first == 11 && n == 0);
  uint8_t ctr[kCloseReasons * 2];
  closes_counters(s, ctr);
  assert(ctr[2] == 4 && ctr[3] == 0 && ctr[2 * kCloseServed] == 1);
  // Saturating.
  s.counters[5] = 0xffff;
  closes_record(&s, rec(5, 1), false);
  assert(s.counters[5] == 0xffff);
}

void test_reason_names() {
  assert(strcmp(close_reason_name(kCloseTakeover), "takeover") == 0);
  assert(strcmp(close_reason_name(kCloseIpChanged), "ip changed") == 0);
  assert(strcmp(close_reason_name(31), "?") == 0);
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "devlog_keep",
                      {
                          {"crc32_check_value", test_crc32_check_value},
                          {"power_on_garbage_is_cleared", test_power_on_garbage_is_cleared},
                          {"reset_keeps_content_and_counts_boots", test_reset_keeps_content_and_counts_boots},
                          {"corrupt_header_or_magic_invalidates", test_corrupt_header_or_magic_invalidates},
                          {"wrap_keeps_the_newest_bytes", test_wrap_keeps_the_newest_bytes},
                          {"noisy_lines_are_sampled_per_prefix", test_noisy_lines_are_sampled_per_prefix},
                          {"sampling_works_byte_by_byte_and_across_calls",
                           test_sampling_works_byte_by_byte_and_across_calls},
                          {"boot_marker_numbers", test_boot_marker_numbers},
                          {"close_store_survives_reset_and_clears_garbage",
                           test_close_store_survives_reset_and_clears_garbage},
                          {"close_ring_and_counters", test_close_ring_and_counters},
                          {"reason_names", test_reason_names},
                      });
}
