// The incident ("traceback") ring: a few fixed-size records that survive soft resets, so a
// lamp can say what it looked like when something went wrong (a dropped control session, a
// panic, a Wi-Fi drop, a stalled loop). docs/design/device-log.md, "Incident ring (L2)".
//
// Pure and host-testable: no allocation, no locks, no IDF. The firmware keeps one Store in
// RTC no-init RAM (incident.cpp), fills a Record from its snapshot sources and hands it to
// commit(); a record's own crc16 means a torn write (a reset in the middle of one) costs that
// record alone, and a cold power-on (random RAM) fails the header's magic + crc32.
//
// Layout v1 (little-endian, 80 B; the app decodes it, so append-only: never move a field):
//   0  u8   kind (Kind; 0 = empty)        1  char tag[11] (NUL-padded, not terminated)
//  12  u32  uptime_ms                    16  u32  wall_s (unix seconds; 0 = clock unsynced)
//  20  u32  fw (major<<24 | minor<<16 | patch<<8 | first byte of the git hash)
//  24  u32  heap_free                    28  u32  heap_largest (0 = not read: panic path)
//  32  u32  heap_min (minimum ever free) 36  i32  arg (per kind: an error, a size, a PC)
//  40  u16  boot_count                   42  u16  seq (records ever captured, low 16 bits)
//  44  u16  loop_stall_ms (longest loopTask gap since the previous record)
//  46  u16  stack_wm (the triggering task's stack high-water mark, bytes free)
//  48  u16  s0_inflight   50  u16  s0_ms_since_ack   (wss session 1: unacked bytes, ms)
//  52  u16  s1_inflight   54  u16  s1_ms_since_ack   (wss session 2, front end only)
//  56  u16  bssid_suffix (BSSID bytes 4..5, big-endian)
//  58  u16  ms_since_beacon              60  u16  ms_since_rx (last frame from our AP)
//  62  u16  ms_since_p4 (front end: the P4 last heard)
//  64  i8   rssi (dBm; 0 = unknown)      65  u8   channel
//  66  u8   s0_state    67  u8  s1_state (SessState bits)
//  68  u8   tls_slots (TLS record slots in use)
//  69  u8   mesh_role (MeshRole)         70  u8   mesh_members (neighbours heard)
//  71  u8   mesh_queue (backhaul frames waiting)
//  72  u8   p4_link (0 = n/a, 1 = up, 2 = down)
//  73  u8   code (per kind: a close reason, a deauth reason, a panic exception)
//  74  char task[3] (the triggering task's name, first 3 chars)
//  77  u8   flags (Flag bits)
//  78  u16  crc16 (CRC-16/CCITT-FALSE over bytes 0..77)
// Every ms field saturates at 0xFFFF ("65 s or more / never").
#ifndef FIRMWARE_PLAYER_APP_INCIDENT_RING_H_
#define FIRMWARE_PLAYER_APP_INCIDENT_RING_H_

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <atomic>

#include "firmware/player_app/boot_mark.h"  // kBootDied's step names

namespace lm_incident {

constexpr uint32_t kMagic = 0x31434e49u;  // "INC1"
constexpr uint32_t kLayout = 1;
constexpr int kSlots = 12;
constexpr size_t kRecordSize = 80;
// At most one record per kind per this long, so a storm of one kind can't flush the ring.
constexpr uint32_t kRateMs = 10000;

// Why a record was taken (append-only; the app names them).
enum Kind : uint8_t {
  kNone = 0,
  kSessionClose = 1,  // a control session the client didn't close (code = close reason)
  kPanic = 2,         // a CPU exception / abort (code = panic exception, arg = PC)
  kWatchdog = 3,      // the task or interrupt watchdog (code = panic exception, arg = PC)
  kRestart = 4,       // esp_restart (a shutdown handler): an OTA, a rename, a reboot request
  kAllocFail = 5,     // an allocation on the control path failed (arg = bytes)
  kP4LinkLost = 6,    // front end: the P4 stopped answering on the link
  kGatewayBusy = 7,   // more than kBusyStorm BUSY refusals within kBusyWindowMs (arg = count)
  kWifiLost = 8,      // the AP dropped us while joined (code = 802.11 reason)
  kLoopStall = 9,     // one loopTask pass took longer than kLoopStallMs (arg = ms)
  kBootDied = 10,     // the previous boot died mid-boot (boot_mark.h: tag "boot@<step>",
                      // arg = PC, code = esp_reset_reason_t)
  // Stored data lost (lm_incident_storage_lost). tag "storage" / "storage-c6": the storage
  // didn't mount at boot and was left untouched (fs_mount.h). Else the tag is a file's name and
  // arg says what (Lost); code (LostWhy).
  kStorageLost = 11,
  kEffectCut = 12,    // LEDs the running effect gave no colour: over the step limit, or faulty (arg = LEDs)
  kKioskOff = 13,     // kiosk mode was turned off with the power rhythm (power_rhythm_core.h)
  kMeshWayOut = 14,   // taken out of its mesh, or added to one, through the way out (power_rhythm_core.h:
                      // tag "left" / "added" + ":wifi" / ":ble", arg = unix time, 0 unknown)
  kTest = 15,         // the console's INCIDENT TEST (bench / HITL)
  kKinds = 16,        // the rate limiter's table size (room to grow)
};

static_assert(kBootDied == lm_bootmark::kIncidentKind, "boot_mark.h's incident kind is the ring's kBootDied");

// Record.flags.
enum Lost : int32_t {  // kStorageLost's arg
  kNotLoaded = 0,       // not read, or refused, when the lamp started
  kNotSaved = 1,
};
enum LostWhy : uint8_t {  // kStorageLost's code
  kWhyOther = 0,
  kWhyFull = 1,      // the storage was full
  kWhyNoMemory = 2,  // the file is fine and stays; the lamp had no memory for it (driver.pb)
};

// Why the start's replay lost a stored file: `reply` is the lamp's error reply (n <= 0: it had
// no memory to read the file, or read it short).
inline LostWhy why_lost(const uint8_t *reply, int32_t n) {
  static constexpr char kCode[] = "no_memory";
  constexpr int32_t len = sizeof kCode - 1;
  for (int32_t i = 0; i + len <= n; i++) {
    if (memcmp(reply + i, kCode, len) == 0) return kWhyNoMemory;
  }
  return kWhyOther;
}

enum Flag : uint8_t {
  kFlagPanicPath = 1 << 0,  // captured from the panic handler (fewer sources read)
  kFlagMeshOn = 1 << 1,
  kFlagJoined = 1 << 2,     // associated + leased at capture
};

// s0_state / s1_state: the TCP state (low 3 bits: ns_tcp_state) and the session's flags.
enum SessState : uint8_t {
  kSessTls = 1 << 4,
  kSessWs = 1 << 5,
  kSessClosing = 1 << 6,
  kSessResponding = 1 << 7,
};

enum MeshRole : uint8_t { kMeshOff = 0, kMeshListening = 1, kMeshMember = 2, kMeshGateway = 3 };

constexpr uint32_t kLoopStallMs = 500;
constexpr uint32_t kBusyStorm = 8;        // BUSY refusals ...
constexpr uint32_t kBusyWindowMs = 10000;  // ... within this long

struct Record {
  uint8_t kind;
  char tag[11];
  uint32_t uptime_ms;
  uint32_t wall_s;
  uint32_t fw;
  uint32_t heap_free;
  uint32_t heap_largest;
  uint32_t heap_min;
  int32_t arg;
  uint16_t boot_count;
  uint16_t seq;
  uint16_t loop_stall_ms;
  uint16_t stack_wm;
  uint16_t s0_inflight;
  uint16_t s0_ms_since_ack;
  uint16_t s1_inflight;
  uint16_t s1_ms_since_ack;
  uint16_t bssid_suffix;
  uint16_t ms_since_beacon;
  uint16_t ms_since_rx;
  uint16_t ms_since_p4;
  int8_t rssi;
  uint8_t channel;
  uint8_t s0_state;
  uint8_t s1_state;
  uint8_t tls_slots;
  uint8_t mesh_role;
  uint8_t mesh_members;
  uint8_t mesh_queue;
  uint8_t p4_link;
  uint8_t code;
  char task[3];
  uint8_t flags;
  uint16_t crc16;
};
static_assert(sizeof(Record) == kRecordSize, "incident record v1 is 80 B");
static_assert(offsetof(Record, uptime_ms) == 12 && offsetof(Record, arg) == 36 &&
                  offsetof(Record, boot_count) == 40 && offsetof(Record, s0_inflight) == 48 &&
                  offsetof(Record, bssid_suffix) == 56 && offsetof(Record, rssi) == 64 &&
                  offsetof(Record, code) == 73 && offsetof(Record, task) == 74 &&
                  offsetof(Record, flags) == 77 && offsetof(Record, crc16) == 78,
              "incident record v1 layout (docs/design/device-log.md)");

// {magic, count, head, boot_count, crc32}: count = records ever captured (since the last cold
// power-on), head = the slot the next one takes, crc32 over the first 12 bytes.
struct Header {
  uint32_t magic;
  uint32_t count;
  uint16_t head;
  uint16_t boot_count;
  uint32_t crc32;
};
static_assert(sizeof(Header) == 16, "incident header is 16 B");

struct Store {
  Header h;
  Record r[kSlots];
};
static_assert(sizeof(Store) == 16 + kSlots * kRecordSize, "976 B of RTC no-init");

// ---- checksums (bitwise: no tables, so no RAM, and safe from any context) ----
inline uint32_t crc32(const void *data, size_t n) {
  const uint8_t *p = static_cast<const uint8_t *>(data);
  uint32_t c = 0xffffffffu;
  for (size_t i = 0; i < n; i++) {
    c ^= p[i];
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1u)));
  }
  return ~c;
}

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xffff): all-zero bytes never check out.
inline uint16_t crc16(const void *data, size_t n) {
  const uint8_t *p = static_cast<const uint8_t *>(data);
  uint16_t c = 0xffff;
  for (size_t i = 0; i < n; i++) {
    c ^= (uint16_t)(p[i] << 8);
    for (int k = 0; k < 8; k++) c = (uint16_t)((c & 0x8000) ? (c << 1) ^ 0x1021 : c << 1);
  }
  return c;
}

inline uint16_t record_crc(const Record &r) { return crc16(&r, offsetof(Record, crc16)); }
inline bool record_valid(const Record &r) { return r.kind != kNone && r.crc16 == record_crc(r); }
inline uint32_t header_crc(const Header &h) { return crc32(&h, offsetof(Header, crc32)); }

// A saturating ms field.
inline uint16_t ms16(uint32_t ms) { return ms > 0xffffu ? 0xffffu : (uint16_t)ms; }

// Copy at most `cap` chars of `s` into a NUL-padded field (not necessarily terminated).
inline void put_str(char *dst, size_t cap, const char *s) {
  size_t i = 0;
  if (s)
    for (; i < cap && s[i]; i++) dst[i] = s[i];
  for (; i < cap; i++) dst[i] = 0;
}

enum class Boot { kCold, kWarm, kRebuilt };

// The ring over one Store (the firmware's lives in RTC no-init RAM; a test's anywhere). The
// claim counter lives HERE, in ordinary RAM: atomic read-modify-write instructions on the C6's
// LP SRAM aren't something to bet the panic path on, and it is rebuilt from the header at boot.
class Ring {
 public:
  explicit Ring(Store *s) : s_(s) {}

  // At boot, once, before any capture: keep the records if the header checks out (a soft reset)
  // and count this boot; if only the header is torn (a reset mid-update), rebuild it from the
  // records; otherwise (power-on: random RAM) start empty.
  Boot boot() {
    Header &h = s_->h;
    Boot b;
    if (h.magic == kMagic && h.crc32 == header_crc(h) && h.head == h.count % kSlots) {
      b = Boot::kWarm;
    } else if (h.magic == kMagic) {
      rebuild();
      b = Boot::kRebuilt;
    } else {
      memset(s_, 0, sizeof *s_);
      h.magic = kMagic;
      b = Boot::kCold;
    }
    h.boot_count = (uint16_t)(h.boot_count + 1);
    seal_header();
    next_.store(h.count, std::memory_order_relaxed);
    return b;
  }

  uint16_t boot_count() const { return s_->h.boot_count; }
  // Records ever captured (since the cold power-on), and how many the ring holds now.
  uint32_t count() const { return s_->h.count; }
  uint32_t stored() const { return count() < (uint32_t)kSlots ? count() : (uint32_t)kSlots; }

  // Take the next slot and write `r` there: seq, boot_count and crc are set here; every other
  // field is the caller's. No allocation, no lock: the slot is claimed with one atomic add, so
  // two tasks (or a task and the panic handler) never share one. Returns the record's seq.
  uint32_t commit(Record &r) {
    const uint32_t seq = next_.fetch_add(1, std::memory_order_relaxed);
    r.seq = (uint16_t)seq;
    r.boot_count = s_->h.boot_count;
    r.crc16 = record_crc(r);
    Record &slot = s_->r[seq % kSlots];
    // The crc goes last: a reset mid-copy leaves a record that fails its own check.
    slot.crc16 = 0;
    memcpy(&slot, &r, offsetof(Record, crc16));
    slot.crc16 = r.crc16;
    // The header follows the furthest commit (two in flight may finish out of order).
    Header &h = s_->h;
    if ((int32_t)(seq + 1 - h.count) > 0) {
      h.count = seq + 1;
      h.head = (uint16_t)(h.count % kSlots);
    }
    seal_header();
    return seq;
  }

  // The record `i` places from the oldest kept (0 = oldest), or null: out of range, or torn.
  const Record *at(uint32_t i) const {
    const uint32_t n = stored();
    if (i >= n) return nullptr;
    const uint32_t seq = count() - n + i;
    const Record &r = s_->r[seq % kSlots];
    if (!record_valid(r) || r.seq != (uint16_t)seq) return nullptr;
    return &r;
  }

  // One page for the device log's INCIDENTS part: whole records from index `start` (0 =
  // oldest kept) while they fit in `cap`, torn ones skipped. *next = the index to ask for
  // next (== stored() when done). Returns the bytes written (a multiple of kRecordSize).
  size_t read(uint32_t start, uint8_t *out, size_t cap, uint32_t *next) const {
    const uint32_t n = stored();
    size_t w = 0;
    uint32_t i = start;
    for (; i < n && w + kRecordSize <= cap; i++) {
      if (const Record *r = at(i)) {
        memcpy(out + w, r, kRecordSize);
        w += kRecordSize;
      }
    }
    if (next) *next = i < n ? i : n;
    return w;
  }

  // The same page without a copy: up to two runs of whole records straight out of the store
  // (two when the page crosses the end of the slot array). A torn record ends the page; the
  // next page, which starts at it, skips it. *first = the index of the first record served
  // (past any torn ones at `start`). Returns the index to ask for next.
  uint32_t segments(uint32_t start, size_t max_bytes, const uint8_t *seg[2], size_t len[2], uint32_t *first) const {
    const uint32_t n = stored();
    seg[0] = seg[1] = nullptr;
    len[0] = len[1] = 0;
    int k = 0;
    size_t used = 0;
    uint32_t i = start;
    *first = start;
    while (i < n && used + kRecordSize <= max_bytes) {
      const Record *r = at(i);
      if (!r) {
        if (used != 0) break;
        *first = ++i;
        continue;
      }
      const uint8_t *p = reinterpret_cast<const uint8_t *>(r);
      if (len[k] != 0 && seg[k] + len[k] != p) {
        if (k == 1) break;
        k = 1;
      }
      if (len[k] == 0) seg[k] = p;
      len[k] += kRecordSize;
      used += kRecordSize;
      i++;
    }
    return i < n ? i : n;
  }

 private:
  void seal_header() { s_->h.crc32 = header_crc(s_->h); }

  // The header's count from the newest valid record (seq is its low 16 bits; the high bits
  // come from the torn header's count, which a reset mid-update leaves at most one behind).
  void rebuild() {
    Header &h = s_->h;
    bool any = false;
    uint16_t best = 0;
    for (const Record &r : s_->r) {
      if (!record_valid(r)) continue;
      if (!any || (int16_t)(r.seq - best) > 0) best = r.seq;
      any = true;
    }
    if (!any) {
      h.count = 0;
    } else {
      uint32_t c = (h.count & 0xffff0000u) | best;
      if ((int32_t)(c - h.count) > 0x8000) c -= 0x10000u;  // the header's high half was ahead
      else if ((int32_t)(h.count - c) > 0x8000) c += 0x10000u;
      h.count = c + 1;
    }
    h.head = (uint16_t)(h.count % kSlots);
  }

  Store *s_;
  std::atomic<uint32_t> next_{0};
};

// At most one record per kind per kRateMs (the first of each kind always passes). Lock-free:
// a lost race lets at most one extra record through.
class RateLimit {
 public:
  bool allow(uint8_t kind, uint32_t now_ms) {
    if (kind >= kKinds) return false;
    const uint32_t bit = 1u << kind;
    const uint32_t seen = seen_.load(std::memory_order_relaxed);
    const uint32_t last = last_[kind].load(std::memory_order_relaxed);
    if ((seen & bit) && now_ms - last < kRateMs) return false;
    last_[kind].store(now_ms, std::memory_order_relaxed);
    seen_.fetch_or(bit, std::memory_order_relaxed);
    return true;
  }

 private:
  std::atomic<uint32_t> seen_{0};
  std::atomic<uint32_t> last_[kKinds] = {};
};

// "More than `threshold` events within `window_ms`" over a cumulative counter, sampled now and
// then (a tumbling window: fires once, then starts over).
class Storm {
 public:
  Storm(uint32_t threshold, uint32_t window_ms) : threshold_(threshold), window_ms_(window_ms) {}
  // `total`: the counter now. Returns the events in the window when it fires, else 0.
  uint32_t feed(uint32_t total, uint32_t now_ms) {
    if (!armed_ || now_ms - start_ms_ >= window_ms_ || total < base_) {
      armed_ = true;
      base_ = total;
      start_ms_ = now_ms;
      return 0;
    }
    const uint32_t d = total - base_;
    if (d <= threshold_) return 0;
    base_ = total;
    start_ms_ = now_ms;
    return d;
  }

 private:
  uint32_t threshold_, window_ms_;
  uint32_t base_ = 0, start_ms_ = 0;
  bool armed_ = false;
};

// One capture, as incident.cpp runs it: the rate limit (skipped for `force`: a panic happens
// once), a zeroed record on the caller's stack, the trigger's fields, `fill(Record &)` for the
// snapshot sources, then commit. Nothing here allocates or blocks. Returns false when the
// rate limit held it off.
template <typename Fill>
bool capture(Ring &ring, RateLimit &rate, uint8_t kind, const char *tag, int32_t arg, uint8_t code,
             uint32_t now_ms, bool force, Fill &&fill) {
  if (!force && !rate.allow(kind, now_ms)) return false;
  Record r;
  memset(&r, 0, sizeof r);
  r.kind = kind;
  put_str(r.tag, sizeof r.tag, tag);
  r.arg = arg;
  r.code = code;
  r.uptime_ms = now_ms;
  fill(r);
  r.kind = kind;  // whatever the sources did
  ring.commit(r);
  return true;
}

// The ring still holds a record with this kind, tag and arg. For a cause that comes back at
// every start (a damaged file): one record says it, twelve would push everything else out.
// Reads the ring only; a race with a commit costs one duplicate.
inline bool holds(const Ring &ring, uint8_t kind, const char *tag, int32_t arg) {
  for (uint32_t i = 0; i < ring.stored(); i++) {
    const Record *r = ring.at(i);
    if (r && r->kind == kind && r->arg == arg && strncmp(r->tag, tag, sizeof r->tag) == 0) return true;
  }
  return false;
}

// The panic wrap's order (incident.cpp __wrap_esp_panic_handler; host-tested): once per boot,
// and only with the flash cache on (both hooks run from flash): first the boot mark's hook
// (boot_mark.h: the faulting PC for the next boot's report; it needs no ring), then the
// ring's record. Forced inline: the wrapper is in IRAM and the cache may be off.
template <typename MarkHook, typename RingHook>
__attribute__((always_inline)) inline bool panic_dispatch(volatile bool &once, bool cache_on, MarkHook &&mark,
                                                          RingHook &&ring) {
  if (once || !cache_on) return false;
  once = true;  // a fault in here goes straight to the real handler
  mark();
  ring();
  return true;
}

// A record's one-line, human-readable summary ("Boot died at tls"); the app's Events line
// names the same kinds.
inline const char *kind_name(uint8_t kind) {
  switch (kind) {
    case kSessionClose: return "Session closed";
    case kPanic: return "Panic";
    case kWatchdog: return "Watchdog";
    case kRestart: return "Restart";
    case kAllocFail: return "Allocation failed";
    case kP4LinkLost: return "P4 link lost";
    case kGatewayBusy: return "Gateway busy storm";
    case kWifiLost: return "Wi-Fi lost";
    case kLoopStall: return "Loop stall";
    case kBootDied: return "Boot died";
    case kEffectCut: return "Effect cut";
    case kKioskOff: return "Kiosk mode off";
    case kMeshWayOut: return "Mesh changed after the switch rhythm";
    case kTest: return "Test";
    default: return "Incident";
  }
}

inline int describe(const Record &r, char *buf, size_t cap) {
  char tag[12];
  memcpy(tag, r.tag, 11);
  tag[11] = 0;
  if (r.kind == kBootDied) {
    // The tag keeps 6 chars of the step name ("boot@networ"): the full name from boot_mark.h.
    const char *step = strncmp(tag, "boot@", 5) == 0 ? tag + 5 : tag;
    const size_t n = strlen(step);
    for (uint16_t i = 0; n != 0 && i < lm_bootmark::kSteps; i++) {
      if (strncmp(lm_bootmark::step_name(i), step, n) == 0) {
        step = lm_bootmark::step_name(i);
        break;
      }
    }
    return snprintf(buf, cap, "Boot died at %s", step[0] ? step : "?");
  }
  return snprintf(buf, cap, "%s (%s)", kind_name(r.kind), tag);
}

// One record as a console line (INCIDENT LIST; the HITL reads these back).
inline int format_record(const Record &r, char *buf, size_t cap) {
  char tag[12], task[4];
  memcpy(tag, r.tag, 11);
  tag[11] = 0;
  memcpy(task, r.task, 3);
  task[3] = 0;
  return snprintf(buf, cap,
                  "[incident] seq=%u boot=%u kind=%u tag=%s code=%u arg=%ld up=%lu wall=%lu fw=%08lx "
                  "heap=%lu/%lu/%lu task=%s wm=%u stall=%u tls=%u s0=%02x/%u/%u s1=%02x/%u/%u "
                  "wifi=%d/%u/%04x/%u/%u mesh=%u/%u/%u p4=%u/%u flags=%02x",
                  (unsigned)r.seq, (unsigned)r.boot_count, (unsigned)r.kind, tag, (unsigned)r.code, (long)r.arg,
                  (unsigned long)r.uptime_ms, (unsigned long)r.wall_s, (unsigned long)r.fw, (unsigned long)r.heap_free,
                  (unsigned long)r.heap_largest, (unsigned long)r.heap_min, task, (unsigned)r.stack_wm,
                  (unsigned)r.loop_stall_ms, (unsigned)r.tls_slots, (unsigned)r.s0_state, (unsigned)r.s0_inflight,
                  (unsigned)r.s0_ms_since_ack, (unsigned)r.s1_state, (unsigned)r.s1_inflight,
                  (unsigned)r.s1_ms_since_ack, (int)r.rssi, (unsigned)r.channel, (unsigned)r.bssid_suffix,
                  (unsigned)r.ms_since_beacon, (unsigned)r.ms_since_rx, (unsigned)r.mesh_role,
                  (unsigned)r.mesh_members, (unsigned)r.mesh_queue, (unsigned)r.p4_link, (unsigned)r.ms_since_p4,
                  (unsigned)r.flags);
}

// Pack "1.19.1" (and the build's git hash) into Record.fw.
inline uint32_t pack_version(const char *v, const char *git) {
  uint32_t parts[3] = {0, 0, 0};
  int k = 0;
  for (const char *p = v; p && *p && k < 3; p++) {
    if (*p >= '0' && *p <= '9') parts[k] = parts[k] * 10 + (uint32_t)(*p - '0');
    else if (*p == '.') k++;
    else break;
  }
  uint32_t h = 0;
  for (int i = 0; git && i < 2 && git[i]; i++) {
    const char c = git[i];
    const uint32_t d = c >= '0' && c <= '9' ? (uint32_t)(c - '0') : c >= 'a' && c <= 'f' ? (uint32_t)(c - 'a' + 10) : 0;
    h = (h << 4) | d;
  }
  return (parts[0] & 0xff) << 24 | (parts[1] & 0xff) << 16 | (parts[2] & 0xff) << 8 | (h & 0xff);
}

}  // namespace lm_incident

#endif  // FIRMWARE_PLAYER_APP_INCIDENT_RING_H_
