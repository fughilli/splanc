// The device log's retained stores (docs/design/device-log.md): the keep ring (the log
// records a device keeps across reboots) and the session-close store (the last close records and
// per-reason counters). Pure (no Arduino, no IDF), host-tested (devlog_keep_test.cc).
//
// Both live in RTC no-init RAM on the device: a software reset, a panic or a watchdog
// leaves them as they were, a power-on leaves garbage. A magic + CRC32 header tells the
// two apart; garbage is cleared. Neither allocates; both are written under their owner's
// lock (the keep ring under RingLog's mutex, the close store from the netstack loop only).
#ifndef FIRMWARE_PLAYER_APP_DEVLOG_KEEP_H_
#define FIRMWARE_PLAYER_APP_DEVLOG_KEEP_H_

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_devlog {

// CRC-32 (IEEE, reflected 0xEDB88320), bitwise: the headers it covers are a few bytes.
inline uint32_t crc32(const void *data, size_t n, uint32_t crc = 0) {
  const uint8_t *p = static_cast<const uint8_t *>(data);
  crc = ~crc;
  for (size_t i = 0; i < n; i++) {
    crc ^= p[i];
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

// -- the keep ring -----------------------------------------------------------------------

// Records (deflog.h), not text: "DGLR". A ring of the text layout ("DGLK") is cleared.
constexpr uint32_t kKeepMagic = 0x524c4744;
// A noisy periodic line (a status line) is kept at most this often per prefix.
constexpr uint32_t kSampleMs = 60000;

// The retained header: {magic, boot_count, head and start (absolute byte positions; start
// is the oldest whole record's), the build its records' string offsets are into (a
// different image's are cleared at boot: they name its strings, not ours), crc32 of those}.
struct KeepHeader {
  uint32_t magic;
  uint32_t boot_count;
  uint64_t head;
  uint64_t start;
  uint32_t build;
  uint32_t crc;
};
static_assert(sizeof(KeepHeader) == 32, "KeepHeader layout");

// Noisy periodic lines: sampled into the keep ring (they still go to the console in full),
// by their format string's start. The status lines every image prints every few seconds.
constexpr const char *kNoisyPrefixes[] = {
    "[mt] st ",            // mesh time (mesh_ffi.rs)
    "[mt] ap ",            // mesh time vs the AP's TSF
    "[net] t=",            // the netstack's counters (player, front end, P4)
    "[relay] heap",        // the front end's status
    "[link] p4=",          // the front end's link counters
    "[link] link ",        // (the P4's link line, should it print one)
    "[mesh] gw ",          // the mesh gateway's share / cue traces
    "[player-netstack] ",  // the player's status line
    "[stack] free ",       // task stack high-waters
    "[mono] checks=",      // the systimer guard
    "[rsv] frames=",       // render reserve
    "[xf] hold_us=",       // crossfade hold
    "[log] ring ",         // the log ring's own counters
};
constexpr size_t kNumNoisy = sizeof kNoisyPrefixes / sizeof kNoisyPrefixes[0];

// Operates on a header + buffer that live elsewhere (RTC no-init RAM on the device, plain
// arrays in the host tests). Not thread-safe: the caller holds its lock. Whole records
// only: the oldest go whole to make room, a read returns whole records.
class KeepRing {
 public:
  void attach(KeepHeader *h, uint8_t *buf, uint32_t cap) {
    h_ = h;
    buf_ = buf;
    cap_ = cap;
  }
  bool attached() const { return h_ != nullptr; }

  // At boot, before anything is logged: keep what a reset of this same image left (true)
  // and count this boot, or clear it (a power-on, another image). The caller then logs the
  // boot marker (boot_marker) and the current boot's records start there (boot_start()).
  bool boot(uint32_t build) {
    const bool ok = valid() && h_->build == build;
    if (ok) {
      h_->boot_count++;
    } else {
      memset(buf_, 0, cap_);
      h_->magic = kKeepMagic;
      h_->boot_count = 1;
      h_->head = 0;
      h_->start = 0;
      h_->build = build;
    }
    seal();
    boot_start_ = h_->head;
    for (uint32_t &t : last_kept_) t = 0;
    kept_once_ = 0;
    return ok;
  }

  bool valid() const {
    return h_->magic == kKeepMagic && h_->crc == header_crc(*h_) && h_->boot_count != 0 && h_->start <= h_->head &&
           h_->head - h_->start <= cap_;
  }

  // Append one record a[0..an) + b[0..bn) (no sampling).
  void append(const uint8_t *a, size_t an, const uint8_t *b = nullptr, size_t bn = 0) {
    const size_t n = an + bn;
    if (n == 0 || n > cap_) return;
    while (h_->head - h_->start + n > cap_) {
      const uint8_t len = at(h_->start);
      if (len == 0 || h_->start + len > h_->head) {  // not a record: start over
        h_->start = h_->head;
        break;
      }
      h_->start += len;
    }
    put(h_->head, a, an);
    put(h_->head + an, b, bn);
    h_->head += n;
    seal();
  }

  // The logger's tap: every record, a noisy status line (by its format string `fmt`; text
  // records have none) at most once per kSampleMs per prefix.
  void tap(const uint8_t *a, size_t an, const uint8_t *b, size_t bn, const char *fmt, uint32_t now_ms) {
    if (fmt != nullptr && !keep_line(fmt, now_ms)) return;
    append(a, an, b, bn);
  }

  uint64_t end() const { return h_->head; }
  uint64_t start() const { return h_->start; }
  uint64_t boot_start() const { return boot_start_ < start() ? start() : boot_start_; }
  uint32_t boot_count() const { return h_->boot_count; }
  uint32_t capacity() const { return cap_; }

  // The first record boundary at or after `pos` (start() below it).
  uint64_t align(uint64_t pos) const {
    uint64_t p = h_->start;
    while (p < pos && p < h_->head) {
      const uint8_t len = at(p);
      if (len == 0) return h_->head;
      p += len;
    }
    return p < h_->head ? p : h_->head;
  }

  // Whole records from `pos` (aligned up to a record), at most `max` bytes of them, as up to
  // two segments of the ring. Returns the byte count; *from = where it starts.
  size_t read(uint64_t pos, size_t max, uint64_t *from, const uint8_t **a, size_t *an, const uint8_t **b,
              size_t *bn) const {
    pos = align(pos);
    *from = pos;
    uint64_t p = pos;
    while (p < h_->head) {
      const uint8_t len = at(p);
      if (len == 0 || p + len > h_->head || p + len - pos > max) break;
      p += len;
    }
    const size_t n = (size_t)(p - pos);
    const uint32_t off = (uint32_t)(pos % cap_);
    const size_t first = n < cap_ - off ? n : cap_ - off;
    *a = buf_ + off;
    *an = first;
    *b = buf_;
    *bn = n - first;
    return n;
  }

  // One record at `pos` (a boundary) copied into out[0..cap): its length, 0 at the end.
  size_t record_at(uint64_t pos, uint8_t *out, size_t cap) const {
    if (pos < h_->start || pos >= h_->head) return 0;
    const uint8_t len = at(pos);
    if (len == 0 || len > cap || pos + len > h_->head) return 0;
    for (size_t i = 0; i < len; i++) out[i] = at(pos + i);
    return len;
  }

  static uint32_t header_crc(const KeepHeader &h) {
    uint8_t b[28];
    memcpy(b, &h.magic, 4);
    memcpy(b + 4, &h.boot_count, 4);
    memcpy(b + 8, &h.head, 8);
    memcpy(b + 16, &h.start, 8);
    memcpy(b + 24, &h.build, 4);
    return crc32(b, sizeof b);
  }

 private:
  void seal() { h_->crc = header_crc(*h_); }
  uint8_t at(uint64_t pos) const { return buf_[pos % cap_]; }
  void put(uint64_t pos, const uint8_t *p, size_t n) {
    for (size_t i = 0; i < n; i++) buf_[(pos + i) % cap_] = p[i];
  }

  // A line with this format string: keep it, unless it is a noisy one kept < kSampleMs ago.
  bool keep_line(const char *fmt, uint32_t now_ms) {
    for (size_t k = 0; k < kNumNoisy; k++) {
      const char *s = kNoisyPrefixes[k];
      if (strncmp(fmt, s, strlen(s)) != 0) continue;
      const uint32_t bit = 1u << k;
      if ((kept_once_ & bit) && now_ms - last_kept_[k] < kSampleMs) return false;
      kept_once_ |= bit;
      last_kept_[k] = now_ms;
      return true;
    }
    return true;
  }

  KeepHeader *h_ = nullptr;
  uint8_t *buf_ = nullptr;
  uint32_t cap_ = 0;
  uint64_t boot_start_ = 0;
  uint32_t last_kept_[kNumNoisy] = {};
  uint32_t kept_once_ = 0;
};

// The boot marker line: "--- boot N (reset: <reason>) ---\n". Returns its length.
inline size_t boot_marker(char *out, size_t cap, uint32_t boot_count, const char *reason) {
  static const char a[] = "--- boot ", b[] = " (reset: ", c[] = ") ---\n";
  char num[12];
  size_t nn = 0;
  do num[nn++] = (char)('0' + boot_count % 10), boot_count /= 10;
  while (boot_count);
  size_t n = 0;
  auto put = [&](const char *s, size_t l) {
    for (size_t i = 0; i < l && n + 1 < cap; i++) out[n++] = s[i];
  };
  put(a, sizeof a - 1);
  while (nn) put(&num[--nn], 1);
  put(b, sizeof b - 1);
  put(reason, strlen(reason));
  put(c, sizeof c - 1);
  if (cap) out[n] = 0;
  return n;
}

// -- session-close records ---------------------------------------------------------------

// Why a wss / TLS session closed. Append-only: never renumber (the app decodes them, and
// counters persist across firmware updates that keep the layout).
enum CloseReason : uint8_t {
  kCloseNone = 0,
  kClosePeerCloseNotify = 1,  // the peer's TLS close_notify (or EOF)
  kCloseTlsRead = 2,          // mbedtls_ssl_read error
  kCloseWsProtocol = 3,       // a malformed WS frame
  kCloseWriteStall = 4,       // a reply's write saw no ACK for 3 s
  kCloseWriteError = 5,       // a reply's write failed (mbedtls error)
  kClosePongWrite = 6,        // the pong to a ping could not be written
  kClosePeerWsClose = 7,      // the peer's WS close frame
  kClosePeerGone = 8,         // no ACK for our data (snd_una frozen 6 s, or TCP RTO give-up)
  kCloseHandshakeTimeout = 9, // silent before the WS upgrade (SynRcvd / TLS / no request)
  kCloseHandshakeFail = 10,   // TLS handshake error (an alert, a bad record)
  kCloseAllocFail = 11,       // mbedtls could not allocate (MBEDTLS_ERR_SSL_ALLOC_FAILED)
  kCloseIdle = 12,            // reserved: an idle-session timeout (none closes today)
  kCloseTakeover = 13,        // an idle session handed to a newcomer (WS 4001)
  kCloseTcpRst = 14,          // the peer's TCP RST
  kCloseTcpFin = 15,          // the peer's TCP FIN (no TLS / WS close first)
  kCloseTooBig = 16,          // an inbound WS frame larger than the reassembly buffer
  kCloseAppDrop = 17,         // the app (player / relay) asked to drop the session
  kCloseLinkLost = 18,        // the Wi-Fi link went away (deauth, a re-join, new network)
  kCloseServed = 19,          // a one-shot GET (cert page, manifest) served and closed
  kCloseReclaim = 20,         // a closing slot whose FIN never came (GET 8 s, WS goodbye 2.5 s)
  kCloseIpChanged = 21,       // the lease's IP changed under the session
  kCloseReasons = 32,         // counters[] length (codes 22..31 free)
};

inline const char *close_reason_name(uint8_t r) {
  static const char *const k[] = {
      "none",          "peer close_notify", "tls read",     "ws protocol", "reply write stall",
      "reply write",   "pong write",        "peer ws close", "peer gone",  "handshake timeout",
      "handshake fail", "alloc fail",       "idle",         "takeover",    "tcp rst",
      "tcp fin",       "record too big",    "app drop",     "link lost",   "served",
      "reclaim",       "ip changed",
  };
  return r < sizeof k / sizeof k[0] ? k[r] : "?";
}

// Close-record flags (CloseRec.flags, low nibble; the high nibble is boot_count & 15).
enum CloseFlag : uint8_t {
  kCloseFlagTls = 1,      // the TLS handshake had completed
  kCloseFlagServing = 2,  // a one-shot GET response was being served
  kCloseFlagClosing = 4,  // we had already sent close_notify (a close in progress)
  kCloseFlagDerived = 8,  // no site named it: read off the TCP state (FIN / RST / RTO)
};

// 12 bytes, little-endian on the wire (the C6 and P4 are little-endian; encode() is explicit).
struct CloseRec {
  uint8_t reason;
  uint8_t session;    // 1..n (the wss slot)
  uint8_t was_ws_up;  // 1 if the WebSocket was upgraded
  uint8_t flags;      // CloseFlag | (boot_count & 15) << 4
  int32_t err;        // mbedtls error / WS parser code / reply length, per reason
  uint32_t uptime_ms;
};
static_assert(sizeof(CloseRec) == 12, "CloseRec layout");
constexpr uint32_t kCloseRecSize = 12;
constexpr uint32_t kCloseLayout = 1;
constexpr uint32_t kCloseRing = 8;

inline void encode(const CloseRec &r, uint8_t *o) {
  o[0] = r.reason, o[1] = r.session, o[2] = r.was_ws_up, o[3] = r.flags;
  const uint32_t e = (uint32_t)r.err;
  for (int i = 0; i < 4; i++) o[4 + i] = (uint8_t)(e >> (8 * i)), o[8 + i] = (uint8_t)(r.uptime_ms >> (8 * i));
}

constexpr uint32_t kCloseMagic = 0x534f4c43;  // "CLOS"

struct CloseStore {
  uint32_t magic;
  uint32_t crc;    // crc32 of everything after it
  uint32_t count;       // records ever kept (rec[i % kCloseRing] is record i)
  uint32_t boot_count;  // boots since the store was cleared (a record's flags carry its low 4 bits)
  CloseRec rec[kCloseRing];
  uint16_t counters[kCloseReasons];  // per reason, saturating; cumulative until a power-on
};
static_assert(sizeof(CloseStore) == 176, "CloseStore layout");

inline uint32_t closes_crc(const CloseStore &s) {
  return crc32(reinterpret_cast<const uint8_t *>(&s) + 8, sizeof s - 8);
}
inline bool closes_valid(const CloseStore &s) { return s.magic == kCloseMagic && s.crc == closes_crc(s); }

// At boot: keep a valid store (true) and count this boot, or clear it.
inline bool closes_boot(CloseStore *s) {
  const bool ok = closes_valid(*s);
  if (ok) {
    s->boot_count++;
  } else {
    memset(s, 0, sizeof *s);
    s->magic = kCloseMagic;
    s->boot_count = 1;
  }
  s->crc = closes_crc(*s);
  return ok;
}

// Count a close, and keep its record in the ring when `keep` (the counters see every one).
inline void closes_record(CloseStore *s, const CloseRec &r, bool keep) {
  const uint8_t k = r.reason < kCloseReasons ? r.reason : 0;
  if (s->counters[k] != 0xffff) s->counters[k]++;
  if (keep) s->rec[s->count++ % kCloseRing] = r;
  s->crc = closes_crc(*s);
}

inline uint32_t closes_first(const CloseStore &s) { return s.count > kCloseRing ? s.count - kCloseRing : 0; }

// Whole records from index `from` (below the oldest kept: from it), at most max_bytes'
// worth, encoded into out (cap >= kCloseRing * 12). Returns the count; *first = its index.
inline uint32_t closes_page(const CloseStore &s, uint64_t from, uint32_t max_bytes, uint8_t *out, uint64_t *first) {
  uint64_t i = from < closes_first(s) ? closes_first(s) : from;
  if (i > s.count) i = s.count;
  *first = i;
  uint32_t n = 0;
  for (; i < s.count && (n + 1) * kCloseRecSize <= max_bytes; i++, n++)
    encode(s.rec[i % kCloseRing], out + n * kCloseRecSize);
  return n;
}

inline void closes_counters(const CloseStore &s, uint8_t *out /* kCloseReasons * 2 */) {
  for (uint32_t i = 0; i < kCloseReasons; i++) out[2 * i] = (uint8_t)s.counters[i], out[2 * i + 1] = (uint8_t)(s.counters[i] >> 8);
}

}  // namespace lm_devlog

#endif  // FIRMWARE_PLAYER_APP_DEVLOG_KEEP_H_
