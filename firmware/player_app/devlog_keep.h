// The device log's retained stores (docs/design/device-log.md): the keep ring (the log text
// a device keeps across reboots) and the session-close store (the last close records and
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

constexpr uint32_t kKeepMagic = 0x4b4c4744;  // "DGLK"
// A noisy periodic line (a status line) is kept at most this often per prefix.
constexpr uint32_t kSampleMs = 60000;

// The retained header: {magic, boot_count, head (absolute byte position), crc32 of the three}.
struct KeepHeader {
  uint32_t magic;
  uint32_t boot_count;
  uint64_t head;
  uint32_t crc;
  uint32_t reserved;
};
static_assert(sizeof(KeepHeader) == 24, "KeepHeader layout");

// Noisy periodic lines: sampled into the keep ring (they still go to the console in full).
// The status lines every image prints every few seconds.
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
};
constexpr size_t kNumNoisy = sizeof kNoisyPrefixes / sizeof kNoisyPrefixes[0];
constexpr size_t kPrefixMax = 20;  // >= the longest prefix

// Operates on a header + buffer that live elsewhere (RTC no-init RAM on the device, plain
// arrays in the host tests). Not thread-safe: the caller holds its lock.
class KeepRing {
 public:
  void attach(KeepHeader *h, uint8_t *buf, uint32_t cap) {
    h_ = h;
    buf_ = buf;
    cap_ = cap;
  }
  bool attached() const { return h_ != nullptr; }

  // At boot, before anything is logged: keep what a reset left (true) and count this boot,
  // or clear it (a power-on, another image's layout). The caller then logs the boot marker
  // (boot_marker) and the current boot's lines start there (boot_start()).
  bool boot() {
    const bool ok = valid();
    if (ok) {
      h_->boot_count++;
    } else {
      memset(buf_, 0, cap_);
      h_->magic = kKeepMagic;
      h_->boot_count = 1;
      h_->head = 0;
      h_->reserved = 0;
    }
    seal();
    boot_start_ = h_->head;
    pfx_n_ = 0;
    mode_ = kUndecided;
    for (uint32_t &t : last_kept_) t = 0;
    kept_once_ = 0;
    return ok;
  }

  bool valid() const {
    return h_->magic == kKeepMagic && h_->crc == header_crc(*h_) && h_->boot_count != 0;
  }

  // Append raw bytes (no sampling).
  void append(const uint8_t *p, size_t n) {
    if (n == 0) return;
    if (n > cap_) {  // only the last cap_ bytes can be kept
      h_->head += n - cap_;
      p += n - cap_;
      n = cap_;
    }
    uint32_t at = (uint32_t)(h_->head % cap_);
    const size_t first = n < cap_ - at ? n : cap_ - at;
    memcpy(buf_ + at, p, first);
    if (n > first) memcpy(buf_, p + first, n - first);
    h_->head += n;
    seal();
  }

  // The logger's tap: whole lines, a noisy one at most once per kSampleMs per prefix.
  // Bytes may come one at a time or many lines at once; '\n' ends a line.
  void tap(const uint8_t *p, size_t n, uint32_t now_ms) {
    size_t run = 0;  // bytes of p[i - run, i) to append as one run
    for (size_t i = 0; i < n; i++) {
      const uint8_t c = p[i];
      if (mode_ == kUndecided) {
        pfx_[pfx_n_++] = c;
        const Decision d = c == '\n' ? kKeep : decide(now_ms);
        if (d == kUndecided) continue;
        mode_ = d;
        if (d == kKeep) append(pfx_, pfx_n_);
        pfx_n_ = 0;
        if (c == '\n') mode_ = kUndecided;
        continue;
      }
      if (mode_ == kKeep) run++;
      if (c == '\n') {
        if (run) append(p + i + 1 - run, run);
        run = 0;
        mode_ = kUndecided;
      }
    }
    if (run) append(p + n - run, run);
  }

  uint64_t end() const { return h_->head; }
  uint64_t start() const { return h_->head > cap_ ? h_->head - cap_ : 0; }
  uint64_t boot_start() const { return boot_start_ < start() ? start() : boot_start_; }
  uint32_t boot_count() const { return h_->boot_count; }
  uint32_t capacity() const { return cap_; }

  // The kept bytes from `pos` (below start(): from start()), at most `max`, as up to two
  // segments of the ring. Returns the byte count; *from = where it starts.
  size_t read(uint64_t pos, size_t max, uint64_t *from, const uint8_t **a, size_t *an, const uint8_t **b,
              size_t *bn) const {
    if (pos < start()) pos = start();
    if (pos > end()) pos = end();
    *from = pos;
    uint64_t avail = end() - pos;
    const size_t n = avail < max ? (size_t)avail : max;
    const uint32_t at = (uint32_t)(pos % cap_);
    const size_t first = n < cap_ - at ? n : cap_ - at;
    *a = buf_ + at;
    *an = first;
    *b = buf_;
    *bn = n - first;
    return n;
  }

  static uint32_t header_crc(const KeepHeader &h) {
    uint8_t b[16];
    memcpy(b, &h.magic, 4);
    memcpy(b + 4, &h.boot_count, 4);
    memcpy(b + 8, &h.head, 8);
    return crc32(b, sizeof b);
  }

 private:
  enum Decision : uint8_t { kUndecided, kKeep, kDrop };

  void seal() { h_->crc = header_crc(*h_); }

  // With pfx_[0..pfx_n_) seen at the start of a line: keep, drop, or wait for more bytes.
  Decision decide(uint32_t now_ms) {
    bool could = false;
    for (size_t k = 0; k < kNumNoisy; k++) {
      const char *s = kNoisyPrefixes[k];
      const size_t sl = strlen(s);
      const size_t m = pfx_n_ < sl ? pfx_n_ : sl;
      if (memcmp(pfx_, s, m) != 0) continue;
      if (pfx_n_ < sl) {
        could = true;
        continue;
      }
      // A noisy line: the first one, then at most one per kSampleMs.
      const uint32_t bit = 1u << k;
      if ((kept_once_ & bit) && now_ms - last_kept_[k] < kSampleMs) return kDrop;
      kept_once_ |= bit;
      last_kept_[k] = now_ms;
      return kKeep;
    }
    if (could && pfx_n_ < kPrefixMax) return kUndecided;
    return kKeep;
  }

  KeepHeader *h_ = nullptr;
  uint8_t *buf_ = nullptr;
  uint32_t cap_ = 0;
  uint64_t boot_start_ = 0;
  // The line filter (RAM, per boot).
  Decision mode_ = kUndecided;
  uint8_t pfx_[kPrefixMax];
  size_t pfx_n_ = 0;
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
