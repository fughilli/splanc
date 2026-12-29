// Host tests for the incident ring (incident_ring.h): capture, wrap, a cold power-on's
// garbage, a torn record, a torn header, the rate limit, the BUSY storm, the paged read.
#include "incident_ring.h"

#include "incident_devlog.h"

#include "firmware/player_app/boot_mark.h"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace {

int g_fail = 0;
#define CHECK(c)                                                       \
  do {                                                                 \
    if (!(c)) {                                                        \
      std::fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); \
      g_fail++;                                                        \
    }                                                                  \
  } while (0)

using namespace lm_incident;

Record make(uint8_t kind, const char *tag, int32_t arg) {
  Record r;
  memset(&r, 0, sizeof r);
  r.kind = kind;
  put_str(r.tag, sizeof r.tag, tag);
  r.arg = arg;
  r.uptime_ms = 1000u * (uint32_t)arg;
  return r;
}

void test_layout() {
  CHECK(sizeof(Store) == 976);
  CHECK(sizeof(Store) <= 1024);
  // Known CRC vectors ("123456789").
  CHECK(crc32("123456789", 9) == 0xcbf43926u);
  CHECK(crc16("123456789", 9) == 0x29b1);
  Record z;
  memset(&z, 0, sizeof z);
  CHECK(!record_valid(z));  // an all-zero slot is never a record
  CHECK(ms16(70000) == 0xffff && ms16(12) == 12);
  CHECK(pack_version("1.19.1", "a3f00d1") == (1u << 24 | 19u << 16 | 1u << 8 | 0xa3u));
  CHECK(pack_version("2.0.0-rc1", "") == (2u << 24));
}

void test_cold_boot_garbage() {
  // A power-on: LP SRAM holds noise. Nothing survives, the header is fresh, boot_count is 1.
  Store s;
  srand(7);
  uint8_t *b = reinterpret_cast<uint8_t *>(&s);
  for (size_t i = 0; i < sizeof s; i++) b[i] = (uint8_t)rand();
  Ring ring(&s);
  CHECK(ring.boot() == Boot::kCold);
  CHECK(ring.boot_count() == 1);
  CHECK(ring.stored() == 0);
  CHECK(ring.at(0) == nullptr);
  uint8_t out[400];
  uint32_t next = 99;
  CHECK(ring.read(0, out, sizeof out, &next) == 0 && next == 0);
}

void test_capture_and_warm_boot() {
  Store s;
  memset(&s, 0xa5, sizeof s);
  {
    Ring ring(&s);
    CHECK(ring.boot() == Boot::kCold);
    Record r = make(kSessionClose, "close:4", 4);
    r.code = 4;
    CHECK(ring.commit(r) == 0);
    Record w = make(kWifiLost, "deauth", 7);
    CHECK(ring.commit(w) == 1);
    CHECK(ring.stored() == 2);
    const Record *a = ring.at(0);
    CHECK(a && a->kind == kSessionClose && a->code == 4 && a->seq == 0 && a->boot_count == 1);
    CHECK(a && strncmp(a->tag, "close:4", sizeof a->tag) == 0);
  }
  // A soft reset: the records survive and this boot is counted.
  Ring again(&s);
  CHECK(again.boot() == Boot::kWarm);
  CHECK(again.boot_count() == 2);
  CHECK(again.stored() == 2);
  CHECK(again.at(1) && again.at(1)->kind == kWifiLost && again.at(1)->boot_count == 1);
  Record p = make(kPanic, "panic", 3);
  CHECK(again.commit(p) == 2);  // numbering carries on across boots
  CHECK(again.at(2) && again.at(2)->boot_count == 2);
}

void test_wrap() {
  Store s;
  Ring ring(&s);
  memset(&s, 0, sizeof s);
  ring.boot();
  for (int i = 0; i < 30; i++) {
    Record r = make(kLoopStall, "loop", i);
    ring.commit(r);
  }
  CHECK(ring.count() == 30);
  CHECK(ring.stored() == (uint32_t)kSlots);
  // Oldest kept = #18, newest = #29, in order.
  for (int i = 0; i < kSlots; i++) {
    const Record *r = ring.at((uint32_t)i);
    CHECK(r && r->arg == 18 + i && r->seq == 18 + i);
  }
  CHECK(ring.at(kSlots) == nullptr);
}

void test_torn_record() {
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  ring.boot();
  for (int i = 0; i < 5; i++) {
    Record r = make(kAllocFail, "alloc", i);
    ring.commit(r);
  }
  // A reset in the middle of record #2's copy: half new bytes, the old crc.
  s.r[2].heap_free ^= 0x1234;
  Ring after(&s);
  CHECK(after.boot() == Boot::kWarm);
  CHECK(after.at(2) == nullptr);  // that one record is lost ...
  CHECK(after.at(1) && after.at(1)->arg == 1);
  CHECK(after.at(3) && after.at(3)->arg == 3);  // ... and only that one
  uint8_t out[kRecordSize * kSlots];
  uint32_t next = 0;
  const size_t n = after.read(0, out, sizeof out, &next);
  CHECK(n == 4 * kRecordSize && next == 5);
  Record first;
  memcpy(&first, out + 2 * kRecordSize, sizeof first);
  CHECK(first.arg == 3);
}

void test_torn_header() {
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  ring.boot();
  for (int i = 0; i < 15; i++) {
    Record r = make(kRestart, "restart", i);
    ring.commit(r);
  }
  // A reset between a record's write and the header's update: the header is a step behind
  // and its crc no longer matches. The records rebuild it.
  s.h.count = 14;
  s.h.crc32 ^= 1;
  Ring after(&s);
  CHECK(after.boot() == Boot::kRebuilt);
  CHECK(after.count() == 15);
  CHECK(after.at(kSlots - 1) && after.at(kSlots - 1)->arg == 14);
  CHECK(after.at(0) && after.at(0)->arg == 3);
  // The next record follows on.
  Record r = make(kRestart, "restart", 15);
  CHECK(after.commit(r) == 15);
}

void test_rate_limit() {
  RateLimit rl;
  CHECK(rl.allow(kWifiLost, 0));          // the first one always passes (even at t=0)
  CHECK(!rl.allow(kWifiLost, 5000));      // a storm of the same kind is held off ...
  CHECK(rl.allow(kSessionClose, 5000));   // ... other kinds are not
  CHECK(!rl.allow(kWifiLost, 9999));
  CHECK(rl.allow(kWifiLost, 10000));      // after 10 s, the next one
  CHECK(!rl.allow(kKinds, 0));            // out of range
  // A storm can't flush the ring: 1000 Wi-Fi drops over 20 s leave at most 3 records.
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  ring.boot();
  RateLimit r2;
  Record keep = make(kPanic, "panic", 42);
  ring.commit(keep);
  for (uint32_t t = 0; t < 20000; t += 20) {
    if (r2.allow(kWifiLost, t)) {
      Record w = make(kWifiLost, "deauth", (int32_t)t);
      ring.commit(w);
    }
  }
  CHECK(ring.count() == 1 + 2);
  CHECK(ring.at(0) && ring.at(0)->kind == kPanic);
}

void test_storm() {
  Storm st(kBusyStorm, kBusyWindowMs);
  CHECK(st.feed(100, 0) == 0);     // arms
  CHECK(st.feed(104, 1000) == 0);
  CHECK(st.feed(108, 2000) == 0);  // 8 in the window: not more than 8
  CHECK(st.feed(109, 3000) == 9);  // 9: fires, and starts over
  CHECK(st.feed(112, 4000) == 0);
  CHECK(st.feed(130, 14000) == 0);  // the window ran out: re-armed, not fired
  CHECK(st.feed(131, 15000) == 0);
  CHECK(st.feed(5, 16000) == 0);    // a counter that went back (the mesh restarted): re-arm
}

void test_read_paging() {
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  ring.boot();
  for (int i = 0; i < 7; i++) {
    Record r = make(kSessionClose, "close", i);
    ring.commit(r);
  }
  // A page that holds 3 records (and a bit): 0..2, then 3..5, then 6, then done.
  uint8_t out[3 * kRecordSize + 40];
  uint32_t next = 0, at = 0;
  int pages = 0, seen = 0;
  while (at < ring.stored()) {
    const size_t n = ring.read(at, out, sizeof out, &next);
    CHECK(n % kRecordSize == 0 && n > 0);
    for (size_t o = 0; o < n; o += kRecordSize) {
      Record r;
      memcpy(&r, out + o, sizeof r);
      CHECK(record_valid(r));
      CHECK(r.arg == seen);
      seen++;
    }
    CHECK(next > at);
    at = next;
    pages++;
  }
  CHECK(pages == 3 && seen == 7 && next == 7);
  // Past the end: nothing, next = stored.
  CHECK(ring.read(9, out, sizeof out, &next) == 0 && next == 7);
  // A buffer smaller than one record: nothing, next unchanged.
  CHECK(ring.read(2, out, kRecordSize - 1, &next) == 0 && next == 2);
}


// A decoded ServerMessage{device_log} (the fields this part uses).
struct Decoded {
  uint64_t f[15] = {};
  const uint8_t *data = nullptr;
  size_t data_len = 0;
  bool ok = false;
};

Decoded decode(const uint8_t *m, size_t n) {
  Decoded d;
  const uint8_t *b = nullptr;
  size_t bl = 0;
  if (lm_devlog::envelope_arm(m, n, &b, &bl) != lm_devlog::kArmDeviceLog) return d;
  size_t i = 0;
  while (i < bl) {
    uint64_t key = 0, v = 0;
    if (!lm_devlog::read_varint(b, bl, &i, &key)) return d;
    const uint32_t field = (uint32_t)(key >> 3), wt = (uint32_t)(key & 7);
    if (!lm_devlog::read_varint(b, bl, &i, &v)) return d;
    if (wt == 2) {
      if (field == 8) d.data = b + i, d.data_len = (size_t)v;
      i += (size_t)v;
    } else if (field < 15) {
      d.f[field] = v;
    }
  }
  d.ok = i == bl;
  return d;
}

void test_encode_incidents() {
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  ring.boot();
  ring.boot();  // boot 2
  for (int i = 0; i < 16; i++) {  // wrapped: kept = #4..#15, slots 4..11 then 0..3
    Record r = make(kSessionClose, "close:8", i);
    ring.commit(r);
  }
  lm_devlog::Request q;
  q.part = lm_devlog::kPartIncidents;
  q.offset = 0;     // below the oldest kept (#4): from it
  q.max_bytes = 0;  // = the cap
  uint8_t out[1200];
  int n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  CHECK(n > 0);
  Decoded d = decode(out, (size_t)n);
  CHECK(d.ok);
  CHECK(d.f[1] == lm_devlog::kPartIncidents);
  CHECK(d.f[9] == 1 && d.f[10] == 80);   // layout, record_size
  CHECK(d.f[11] == 2);                   // boot_count
  CHECK(d.f[4] == 4 && d.f[5] == 16);    // start = the oldest kept, end = ever captured
  CHECK(d.f[6] == 4 && d.f[7] == 16);    // offset, next: 12 x 80 = 960 <= 1024, all of it
  CHECK(d.data_len == 12 * kRecordSize);
  for (int i = 0; d.data && i < 12; i++) {  // both runs, oldest first
    Record r;
    memcpy(&r, d.data + i * kRecordSize, sizeof r);
    CHECK(record_valid(r) && r.arg == 4 + i && r.seq == 4 + i);
  }
  // A small page (max_bytes 200: two records), from #11.
  q.offset = 11;
  q.max_bytes = 200;
  n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[6] == 11 && d.f[7] == 13 && d.data_len == 2 * kRecordSize);
  // A torn record (#13) ends the page before it; the next page skips it.
  s.r[13 % kSlots].arg ^= 1;
  q.offset = 12;
  q.max_bytes = 0;
  n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[6] == 12 && d.f[7] == 13 && d.data_len == kRecordSize);
  q.offset = 13;
  n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[6] == 14 && d.f[7] == 16 && d.data_len == 2 * kRecordSize);
  // A new record while paging: the indices of what is kept don't move.
  Record more = make(kSessionClose, "close:8", 16);
  ring.commit(more);
  q.offset = 14;
  n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[4] == 5 && d.f[6] == 14 && d.f[7] == 17 && d.data_len == 3 * kRecordSize);
  // Past the end, and an empty ring: no data, next = end.
  q.offset = 40;
  n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[7] == 17 && d.data_len == 0);
  Store e;
  memset(&e, 0, sizeof e);
  Ring empty(&e);
  empty.boot();
  q.offset = 0;
  n = encode_incidents(empty, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  d = decode(out, (size_t)n);
  CHECK(d.ok && d.f[5] == 0 && d.f[7] == 0 && d.data_len == 0 && d.f[9] == 1);
  // A reply buffer too small: -1, never a partial frame.
  CHECK(encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, 100) == -1);
}

// boot_mark.h's "previous boot died" record (main.cpp boot_mark_report -> lm_incident_capture):
// kind 10 round-trips through capture, the ring, the device-log page and the decoder.
static_assert(kBootDied == lm_bootmark::kIncidentKind, "boot mark kind == ring kBootDied");

void test_boot_died_round_trip() {
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  RateLimit rate;
  ring.boot();
  char tag[12];
  snprintf(tag, sizeof tag, "boot@%s", lm_bootmark::step_name(lm_bootmark::kTls));
  CHECK(capture(ring, rate, lm_bootmark::kIncidentKind, tag, (int32_t)0x42001234, 8 /*TASK_WDT*/, 50, false,
                [](Record &r) { r.heap_free = 1234; }));
  CHECK(ring.stored() == 1);
  // Through the device log's INCIDENTS page, as the app gets it.
  lm_devlog::Request q;
  q.part = lm_devlog::kPartIncidents;
  q.offset = 0;
  uint8_t out[512];
  const int n = encode_incidents(ring, q, lm_devlog::kMaxBytesWss, out, sizeof out);
  CHECK(n > 0);
  const Decoded d = decode(out, (size_t)n);
  CHECK(d.ok && d.data_len == kRecordSize);
  Record r;
  memset(&r, 0, sizeof r);
  if (d.data_len == kRecordSize) memcpy(&r, d.data, kRecordSize);
  CHECK(record_valid(r));
  CHECK(r.kind == kBootDied && r.arg == 0x42001234 && r.code == 8 && r.heap_free == 1234);
  CHECK(memcmp(r.tag, "boot@tls", 8) == 0);
  char line[64];
  describe(r, line, sizeof line);
  CHECK(strcmp(line, "Boot died at tls") == 0);
  CHECK(strcmp(kind_name(kBootDied), "Boot died") == 0);
  CHECK(kKioskOff == 13 && strcmp(kind_name(kKioskOff), "Kiosk mode off") == 0);  // the app's number
  CHECK(kMeshWayOut == 14 && strcmp(kind_name(kMeshWayOut), "Mesh changed after the switch rhythm") == 0);
  // The 11-char tag keeps 6 chars of a step name (main.cpp's snprintf): the full name comes
  // back from boot_mark.h. Every step's cut is unambiguous.
  for (uint16_t i = 1; i < lm_bootmark::kSteps; i++) {
    char cut[12], want[48];
    snprintf(cut, sizeof cut, "boot@%s", lm_bootmark::step_name(i));
    Record t = make(kBootDied, cut, 0);
    describe(t, line, sizeof line);
    snprintf(want, sizeof want, "Boot died at %s", lm_bootmark::step_name(i));
    CHECK(strcmp(line, want) == 0);
  }
  // Other kinds keep their tag.
  Record c = make(kSessionClose, "close:8", 0);
  describe(c, line, sizeof line);
  CHECK(strcmp(line, "Session closed (close:8)") == 0);
}

// The panic wrap (incident.cpp __wrap_esp_panic_handler): the boot mark's hook runs, then the
// ring's record, once per boot, and neither with the flash cache off.
void test_panic_dispatch() {
  // The real boot-mark hook on a live mark, as main.cpp's lm_bootmark_on_panic runs it.
  lm_bootmark::Mark live, prev;
  memset(&live, 0, sizeof live);
  lm_bootmark::begin(&live, &prev, 0xabcd);
  lm_bootmark::step(&live, lm_bootmark::kNetwork);
  Store s;
  memset(&s, 0, sizeof s);
  Ring ring(&s);
  RateLimit rate;
  ring.boot();
  int order = 0, mark_at = 0, ring_at = 0;
  const uint32_t pc = 0x40801234u;
  const uint16_t exc = 3;
  auto mark = [&] {
    mark_at = ++order;
    lm_bootmark::panic_pc(&live, pc, exc);
  };
  auto rec = [&] {
    ring_at = ++order;
    capture(ring, rate, kPanic, "panic", (int32_t)pc, (uint8_t)exc, 9, true, [](Record &) {});
  };
  volatile bool once = false;
  // Cache off: nothing runs (both hooks live in flash), and a later panic still may.
  CHECK(!panic_dispatch(once, false, mark, rec));
  CHECK(order == 0 && !once);
  CHECK(panic_dispatch(once, true, mark, rec));
  CHECK(mark_at == 1 && ring_at == 2 && once);
  CHECK(!panic_dispatch(once, true, mark, rec));  // a fault inside: straight to the real handler
  CHECK(order == 2);
  // The mark now says where the boot died, for the next boot's report.
  CHECK(lm_bootmark::valid(live) && (live.flags & lm_bootmark::kFlagPanicPc) && live.pc == pc && live.exc == exc);
  CHECK(lm_bootmark::died(live) && live.step == lm_bootmark::kNetwork);
  CHECK(ring.stored() == 1 && ring.at(0) && ring.at(0)->kind == kPanic && ring.at(0)->arg == (int32_t)pc);
}

// What lm_incident_storage_lost does with the ring: a record per file and cause, once.
bool storage_lost(Ring &ring, RateLimit &rate, const char *file, int32_t what, uint32_t now_ms) {
  if (holds(ring, kStorageLost, file, what)) return false;
  return capture(ring, rate, kStorageLost, file, what, 0, now_ms, true, [](Record &) {});
}

void test_storage_lost() {
  static Store s;
  memset(&s, 0, sizeof s);
  {
    Ring ring(&s);
    ring.boot();
    RateLimit rate;
    // Every file of one start gets its record: the 10 s limit per kind doesn't apply.
    CHECK(storage_lost(ring, rate, "map.pb", kNotLoaded, 100));
    CHECK(storage_lost(ring, rate, "fx.pb", kNotLoaded, 101));
    CHECK(storage_lost(ring, rate, "tls_id.bin", kNotLoaded, 102));
    // The same file, another cause.
    CHECK(storage_lost(ring, rate, "fx.pb", kNotSaved, 103));
    CHECK(!storage_lost(ring, rate, "fx.pb", kNotSaved, 60000));
    CHECK(ring.stored() == 4);
  }
  // The files stay broken for 30 starts: still one record each.
  for (int boot = 0; boot < 30; boot++) {
    Ring ring(&s);
    ring.boot();
    RateLimit rate;
    CHECK(!storage_lost(ring, rate, "map.pb", kNotLoaded, 100));
    CHECK(!storage_lost(ring, rate, "fx.pb", kNotLoaded, 101));
    CHECK(!storage_lost(ring, rate, "tls_id.bin", kNotLoaded, 102));
    CHECK(ring.stored() == 4);
  }
  // Newer records pushed it out: it is said again.
  Ring ring(&s);
  ring.boot();
  RateLimit rate;
  for (uint32_t i = 0; i < kSlots; i++) {
    Record r = make(kSessionClose, "close", (int32_t)i);
    ring.commit(r);
  }
  CHECK(storage_lost(ring, rate, "map.pb", kNotLoaded, 100));
  // A power cycle empties the ring: it is said again too.
  memset(&s, 0xa5, sizeof s);
  Ring cold(&s);
  cold.boot();
  CHECK(storage_lost(cold, rate, "map.pb", kNotLoaded, 100));
  // Why a stored file was not taken: the lamp's error reply names the code.
  const char no_mem[] = "\x3a\x2f\x0a\x09no_memory\x12\x22not enough heap for the driver VM";
  const char bad[] = "\x3a\x20\x0a\x07" "bad_fxb\x12\x15" "driver fxb failed";
  CHECK(why_lost(reinterpret_cast<const uint8_t *>(no_mem), sizeof no_mem - 1) == kWhyNoMemory);
  CHECK(why_lost(reinterpret_cast<const uint8_t *>(bad), sizeof bad - 1) == kWhyOther);
  CHECK(why_lost(reinterpret_cast<const uint8_t *>(no_mem), 12) == kWhyOther);  // cut short
  CHECK(why_lost(nullptr, -1) == kWhyOther && why_lost(nullptr, 0) == kWhyOther);
  // A tag longer than the field matches itself.
  CHECK(storage_lost(cold, rate, "a-long-file-name.bin", kNotLoaded, 100));
  CHECK(!storage_lost(cold, rate, "a-long-file-name.bin", kNotLoaded, 100));
}

// #1991: the running effect's resume copy (fx.pb) not saved because the storage is full. The
// record needs nothing from the storage (the fake one refuses every write, and recording never
// calls it), is still there after the restart that then shows the previous effect, and a save
// that keeps failing adds no second one.
void test_save_failed_full_storage() {
  struct FullStorage {
    int calls = 0;
    int write(const char *) {
      calls++;
      return ENOSPC;
    }
  } fs;
  static Store s;
  memset(&s, 0xa5, sizeof s);  // a cold power-on's garbage
  Ring ring(&s);
  CHECK(ring.boot() == Boot::kCold);
  RateLimit rate;
  // What main.cpp's fs_write_failed does through lm_incident_storage_lost.
  auto save_failed = [&](Ring &rg, int err, uint32_t now) {
    if (holds(rg, kStorageLost, "fx.pb", kNotSaved)) return false;
    return capture(rg, rate, kStorageLost, "fx.pb", kNotSaved, (uint8_t)(err == ENOSPC ? 1 : 0), now, true,
                   [](Record &) {});
  };
  const int err = fs.write("/lfs/fx.pb");
  const int calls = fs.calls;
  CHECK(save_failed(ring, err, 5000));
  CHECK(fs.calls == calls);
  // The next save fails too, at once and later: still one record.
  CHECK(!save_failed(ring, fs.write("/lfs/fx.pb"), 5001));
  CHECK(!save_failed(ring, fs.write("/lfs/fx.pb"), 90000));
  CHECK(ring.stored() == 1);
  // The restart (a soft reset): kept, with what the app shows.
  Ring after(&s);
  CHECK(after.boot() == Boot::kWarm);
  const Record *r = after.at(0);
  CHECK(r != nullptr && r->kind == kStorageLost && r->arg == kNotSaved && r->code == 1);
  CHECK(r != nullptr && strncmp(r->tag, "fx.pb", sizeof r->tag) == 0);
  // A file refused at start is another cause: its own record.
  CHECK(!holds(after, kStorageLost, "fx.pb", kNotLoaded));
}

}  // namespace

int main() {
  test_layout();
  test_cold_boot_garbage();
  test_capture_and_warm_boot();
  test_wrap();
  test_torn_record();
  test_torn_header();
  test_rate_limit();
  test_storm();
  test_read_paging();
  test_encode_incidents();
  test_boot_died_round_trip();
  test_panic_dispatch();
  test_storage_lost();
  test_save_failed_full_storage();
  if (g_fail) {
    std::fprintf(stderr, "%d check(s) failed\n", g_fail);
    return 1;
  }
  std::printf("incident_ring_test: all passed\n");
  return 0;
}
