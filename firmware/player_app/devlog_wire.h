// The device log's wire codec (docs/design/device-log.md): get_device_log parsed out of a
// ClientMessage by hand, device_log encoded by hand. Pure (no Arduino, no IDF), host-tested
// (devlog_wire_test.cc), cross-checked against protobuf-es (web/tests/devlogWire.test.ts).
//
// Why by hand: the reply carries up to 1 KiB of bytes, and nothing in Rust needs them. A
// micropb arm would size every by-value ServerMessage for them (the firmware profile skips
// ServerMessage.device_log). The encoder writes straight into the transport's reply buffer,
// the data from up to two segments (a wrapped ring), with no staging copy.
#ifndef FIRMWARE_PLAYER_APP_DEVLOG_WIRE_H_
#define FIRMWARE_PLAYER_APP_DEVLOG_WIRE_H_

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_devlog {

// shared/protocol/proto/ledmapper.proto.
constexpr uint32_t kArmGetDeviceLog = 161;  // ClientMessage.get_device_log
constexpr uint32_t kArmDeviceLog = 77;      // ServerMessage.device_log
constexpr uint32_t kArmGetLogStrings = 176;  // ClientMessage.get_log_strings
constexpr uint32_t kArmLogStrings = 90;      // ServerMessage.log_strings

// kPartTelemetry (#1424): one fixed-size binary record (telemetry_record.h).
// kPartRecords: deferred log records (deflog.h), whole records from an offset.
enum Part : uint32_t {
  kPartText = 0, kPartCloses = 1, kPartIncidents = 2, kPartTelemetry = 3, kPartMember = 4, kPartRecords = 5
};

// The most offsets one get_log_strings asks for, and the longest string it returns.
constexpr size_t kMaxStrings = 32;
constexpr size_t kMaxStringLen = 512;

// The largest data a wss reply carries (the device caps GetDeviceLog.max_bytes to it).
constexpr uint32_t kMaxBytesWss = 1024;

struct Request {
  uint32_t part = 0;
  uint64_t offset = 0;
  uint32_t max_bytes = 0;
  uint32_t source = 0;
  uint32_t node = 0;
};

// -- varint walker -----------------------------------------------------------------------

// Read one varint at p[*i..n): false on truncation or more than 10 bytes.
inline bool read_varint(const uint8_t *p, size_t n, size_t *i, uint64_t *v) {
  uint64_t out = 0;
  for (int shift = 0; shift < 70; shift += 7) {
    if (*i >= n) return false;
    const uint8_t b = p[(*i)++];
    out |= (uint64_t)(b & 0x7f) << shift;
    if ((b & 0x80) == 0) {
      *v = out;
      return true;
    }
  }
  return false;
}

// Skip one field's value of wire type `wt`: false on truncation or a group / bad type.
inline bool skip_field(const uint8_t *p, size_t n, size_t *i, uint32_t wt) {
  uint64_t v = 0;
  switch (wt) {
    case 0:
      return read_varint(p, n, i, &v);
    case 1:
      if (n - *i < 8) return false;
      *i += 8;
      return true;
    case 2:
      if (!read_varint(p, n, i, &v) || v > n - *i) return false;
      *i += (size_t)v;
      return true;
    case 5:
      if (n - *i < 4) return false;
      *i += 4;
      return true;
    default:
      return false;
  }
}

// The ClientMessage's arm (its first length-delimited field) as [*body, *body + *len).
// 0 if `msg` is not a well-formed envelope.
inline uint32_t envelope_arm(const uint8_t *msg, size_t len, const uint8_t **body, size_t *body_len) {
  size_t i = 0;
  while (i < len) {
    uint64_t key = 0;
    if (!read_varint(msg, len, &i, &key)) return 0;
    const uint32_t field = (uint32_t)(key >> 3), wt = (uint32_t)(key & 7);
    if (wt == 2) {
      uint64_t l = 0;
      if (!read_varint(msg, len, &i, &l) || l > len - i) return 0;
      *body = msg + i;
      *body_len = (size_t)l;
      return field;
    }
    if (!skip_field(msg, len, &i, wt)) return 0;
  }
  return 0;
}

// Parse a ClientMessage carrying get_device_log. False if it is another arm or malformed.
inline bool parse_request(const uint8_t *msg, size_t len, Request *out) {
  const uint8_t *b = nullptr;
  size_t n = 0;
  if (envelope_arm(msg, len, &b, &n) != kArmGetDeviceLog) return false;
  Request r;
  size_t i = 0;
  while (i < n) {
    uint64_t key = 0, v = 0;
    if (!read_varint(b, n, &i, &key)) return false;
    const uint32_t field = (uint32_t)(key >> 3), wt = (uint32_t)(key & 7);
    if (wt != 0 || field < 1 || field > 5) {
      if (!skip_field(b, n, &i, wt)) return false;
      continue;
    }
    if (!read_varint(b, n, &i, &v)) return false;
    switch (field) {
      case 1: r.part = (uint32_t)v; break;
      case 2: r.offset = v; break;
      case 3: r.max_bytes = (uint32_t)v; break;
      case 4: r.source = (uint32_t)v; break;
      case 5: r.node = (uint32_t)v; break;
    }
  }
  *out = r;
  return true;
}

// Parse a ClientMessage carrying get_log_strings: up to kMaxStrings offsets (more are
// ignored). False if it is another arm or malformed.
inline bool parse_strings_request(const uint8_t *msg, size_t len, uint32_t *offs, size_t *n_offs) {
  const uint8_t *b = nullptr;
  size_t n = 0;
  if (envelope_arm(msg, len, &b, &n) != kArmGetLogStrings) return false;
  *n_offs = 0;
  size_t i = 0;
  auto add = [&](uint64_t v) {
    if (*n_offs < kMaxStrings) offs[(*n_offs)++] = (uint32_t)v;
  };
  while (i < n) {
    uint64_t key = 0, v = 0;
    if (!read_varint(b, n, &i, &key)) return false;
    const uint32_t field = (uint32_t)(key >> 3), wt = (uint32_t)(key & 7);
    if (field == 1 && wt == 0) {  // unpacked
      if (!read_varint(b, n, &i, &v)) return false;
      add(v);
    } else if (field == 1 && wt == 2) {  // packed (proto3's default)
      uint64_t l = 0;
      if (!read_varint(b, n, &i, &l) || l > n - i) return false;
      const size_t end = i + (size_t)l;
      while (i < end) {
        if (!read_varint(b, end, &i, &v)) return false;
        add(v);
      }
    } else if (!skip_field(b, n, &i, wt)) {
      return false;
    }
  }
  return true;
}

// Where a request is answered (GetDeviceLog.source): 0 = the chip the client talks to, 1 =
// the P4 behind a C6 front end. A front end forwards source 1 over the link; the P4 answers
// both from its own stores (source 1 is what reaches it); a plain player has no source 1.
enum class Route { kLocal, kForwardP4, kBadSource };
enum class Chip { kPlayer, kFrontEnd, kP4 };
inline Route route(const Request &q, Chip chip) {
  if (q.source == 0) return Route::kLocal;
  if (q.source == 1) {
    // The P4's telemetry: the front end's copy from its HEARTBEAT (no link round trip).
    if (chip == Chip::kFrontEnd) return q.part == kPartTelemetry ? Route::kLocal : Route::kForwardP4;
    if (chip == Chip::kP4) return Route::kLocal;
  }
  return Route::kBadSource;
}

// The request's max_bytes, capped (0 = the cap).
inline uint32_t clamp_max_bytes(uint32_t asked, uint32_t cap) { return asked == 0 || asked > cap ? cap : asked; }

// -- encoder -----------------------------------------------------------------------------

struct Reply {
  uint32_t part = 0, source = 0, node = 0;
  uint64_t start = 0, end = 0, offset = 0, next = 0;
  // data = seg[0] then seg[1] (a wrapped ring); either may be empty.
  const uint8_t *seg[2] = {nullptr, nullptr};
  size_t seg_len[2] = {0, 0};
  uint32_t layout = 0, record_size = 0, boot_count = 0;
  uint64_t boot_start = 0;
  const uint8_t *counters = nullptr;
  size_t counters_len = 0;
  const char *error = nullptr;  // nullptr / "" = served
  const uint8_t *build = nullptr;  // RECORDS: deflog BuildId, 12 bytes
  size_t build_len = 0;
};

inline size_t varint_len(uint64_t v) {
  size_t n = 1;
  while (v >= 0x80) v >>= 7, n++;
  return n;
}
inline size_t put_varint(uint8_t *o, uint64_t v) {
  size_t n = 0;
  while (v >= 0x80) o[n++] = (uint8_t)(v | 0x80), v >>= 7;
  o[n++] = (uint8_t)v;
  return n;
}

// proto3: a zero scalar and an empty bytes/string are not written (the canonical encoding
// protobuf-es produces). Field numbers ascend.
namespace detail {
struct Sink {
  uint8_t *o;  // nullptr: only count
  size_t n;
  void key(uint32_t field, uint32_t wt) { varint(((uint64_t)field << 3) | wt); }
  void varint(uint64_t v) {
    if (o) put_varint(o + n, v);
    n += varint_len(v);
  }
  void bytes(const uint8_t *p, size_t len) {
    if (o && len) memcpy(o + n, p, len);
    n += len;
  }
  void u(uint32_t field, uint64_t v) {
    if (v == 0) return;
    key(field, 0);
    varint(v);
  }
  void lenp(uint32_t field, const uint8_t *a, size_t al, const uint8_t *b = nullptr, size_t bl = 0) {
    if (al + bl == 0) return;
    key(field, 2);
    varint(al + bl);
    bytes(a, al);
    bytes(b, bl);
  }
};
inline void body(Sink &s, const Reply &r) {
  s.u(1, r.part);
  s.u(2, r.source);
  s.u(3, r.node);
  s.u(4, r.start);
  s.u(5, r.end);
  s.u(6, r.offset);
  s.u(7, r.next);
  s.lenp(8, r.seg[0], r.seg_len[0], r.seg[1], r.seg_len[1]);
  s.u(9, r.layout);
  s.u(10, r.record_size);
  s.u(11, r.boot_count);
  s.u(12, r.boot_start);
  s.lenp(13, r.counters, r.counters_len);
  const size_t el = r.error ? strlen(r.error) : 0;
  s.lenp(14, reinterpret_cast<const uint8_t *>(r.error), el);
  s.lenp(15, r.build, r.build_len);
}
}  // namespace detail

// The ServerMessage{device_log} frame's length.
inline size_t reply_size(const Reply &r) {
  detail::Sink b{nullptr, 0};
  detail::body(b, r);
  return varint_len(((uint64_t)kArmDeviceLog << 3) | 2) + varint_len(b.n) + b.n;
}

// Encode ServerMessage{device_log: r} into out[0..cap): its length, or -1 if it does not fit.
inline int encode_reply(const Reply &r, uint8_t *out, size_t cap) {
  detail::Sink b{nullptr, 0};
  detail::body(b, r);
  const size_t total = varint_len(((uint64_t)kArmDeviceLog << 3) | 2) + varint_len(b.n) + b.n;
  if (total > cap || total > 0x7fffffff) return -1;
  detail::Sink s{out, 0};
  s.key(kArmDeviceLog, 2);
  s.varint(b.n);
  detail::body(s, r);
  return (int)s.n;
}

// ServerMessage{log_strings}: `build` (12 bytes), then per offset its string (nullptr: not
// in the read-only data -> unknown), at most kMaxStringLen bytes of it. The length, or -1.
inline int encode_strings(const uint8_t *build, const uint32_t *offs, const char *const *strs, size_t n,
                          const char *error, uint8_t *out, size_t cap) {
  auto body = [&](detail::Sink &s) {
    s.lenp(1, build, build ? 12 : 0);
    for (size_t k = 0; k < n; k++) {
      const char *t = strs[k];
      size_t tl = 0;
      if (t)
        while (tl < kMaxStringLen && t[tl]) tl++;
      detail::Sink c{nullptr, 0};
      c.u(1, offs[k]);
      c.lenp(2, reinterpret_cast<const uint8_t *>(t), tl);
      c.u(3, t ? 0 : 1);
      s.key(2, 2);
      s.varint(c.n);
      s.u(1, offs[k]);
      s.lenp(2, reinterpret_cast<const uint8_t *>(t), tl);
      s.u(3, t ? 0 : 1);
    }
    const size_t el = error ? strlen(error) : 0;
    s.lenp(3, reinterpret_cast<const uint8_t *>(error), el);
  };
  detail::Sink b{nullptr, 0};
  body(b);
  const size_t total = varint_len(((uint64_t)kArmLogStrings << 3) | 2) + varint_len(b.n) + b.n;
  if (total > cap) return -1;
  detail::Sink s{out, 0};
  s.key(kArmLogStrings, 2);
  s.varint(b.n);
  body(s);
  return (int)s.n;
}

// An error-only reply (part / source / node echoed).
inline int encode_error(const Request &q, const char *error, uint8_t *out, size_t cap) {
  Reply r;
  r.part = q.part;
  r.source = q.source;
  r.node = q.node;
  r.error = error;
  return encode_reply(r, out, cap);
}

}  // namespace lm_devlog

#endif  // FIRMWARE_PLAYER_APP_DEVLOG_WIRE_H_
