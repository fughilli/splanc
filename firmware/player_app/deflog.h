// Deferred logging (docs/design/device-log.md "Deferred records"): a log line is kept as
// its printf format string's place in the image (an offset into the read-only data) and
// its arguments as raw values, and formatted later: by the console's drain task, by the
// device when a client asks for text, or by the client itself from the image's string
// table (or strings the device looks up for it).
//
// Pure (no Arduino, no IDF), host-tested against the C library's snprintf (deflog_test.cc).
// The TypeScript decoder (web/src/net/logRecords.ts) follows the same layout.
//
// A record:
//   u8      len      the whole record's bytes, this one included (<= kMaxRecord)
//   u8      kind     kKindFmt | kKindText
//   uvarint t_ms     milliseconds since boot (the logging task's clock)
//   kKindFmt:  uvarint fmt   the format string's offset in the read-only data
//              args...       one value per argument, in order, by conversion:
//                * (width or precision)  zigzag varint
//                d i                     zigzag varint (the value, at its C type)
//                u x X o c p             uvarint
//                s                       uvarint h: h&1 = an offset into the read-only
//                                        data (h>>1; a NUL-terminated string there), else
//                                        h>>1 bytes follow inline
//                f F e E g G a A         8 bytes: the double, little-endian
//   kKindText: bytes        raw text (a print() / write(), or a line that couldn't be
//                            deferred: a format string outside the read-only data, an
//                            argument too long to keep, a conversion it doesn't carry)
//
// All varints are LEB128 (protobuf's). A record is whole or absent: the rings below drop
// the oldest whole records when full.
#ifndef FIRMWARE_PLAYER_APP_DEFLOG_H_
#define FIRMWARE_PLAYER_APP_DEFLOG_H_

#include <math.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_deflog {

constexpr uint8_t kKindFmt = 0;
constexpr uint8_t kKindText = 1;
// One record's most bytes. A caller encodes into a stack buffer of this size.
constexpr size_t kMaxRecord = 192;
// The header's most bytes: len, kind, t_ms (5).
constexpr size_t kMaxHeader = 7;

// The image's read-only data: format strings and %s arguments inside it are kept as offsets.
struct Range {
  uintptr_t lo = 0;
  uintptr_t hi = 0;
  bool has(const void *p) const {
    const uintptr_t a = reinterpret_cast<uintptr_t>(p);
    return a >= lo && a < hi;
  }
};

// -- varints -------------------------------------------------------------------------------

struct Out {
  uint8_t *p;
  size_t cap;
  size_t n = 0;
  bool ok = true;
  void byte(uint8_t b) {
    if (n < cap) p[n++] = b;
    else ok = false;
  }
  void uv(uint64_t v) {
    while (v >= 0x80) {
      byte((uint8_t)(v | 0x80));
      v >>= 7;
    }
    byte((uint8_t)v);
  }
  void sv(int64_t v) { uv(((uint64_t)v << 1) ^ (uint64_t)(v >> 63)); }
  void bytes(const void *src, size_t k) {
    if (cap - n < k || !ok) {
      ok = false;
      return;
    }
    memcpy(p + n, src, k);
    n += k;
  }
};

struct In {
  const uint8_t *p;
  size_t n;
  size_t i = 0;
  bool ok = true;
  uint64_t uv() {
    uint64_t v = 0;
    for (int s = 0; s < 64; s += 7) {
      if (i >= n) break;
      const uint8_t b = p[i++];
      v |= (uint64_t)(b & 0x7f) << s;
      if (!(b & 0x80)) return v;
    }
    ok = false;
    return 0;
  }
  int64_t sv() {
    const uint64_t u = uv();
    return (int64_t)(u >> 1) ^ -(int64_t)(u & 1);
  }
  double f64() {
    if (n - i < 8 || i > n) {
      ok = false;
      i = n;
      return 0;
    }
    uint64_t b = 0;
    for (int k = 0; k < 8; k++) b |= (uint64_t)p[i + k] << (8 * k);
    i += 8;
    double d;
    memcpy(&d, &b, 8);
    return d;
  }
};

// -- conversion specs ----------------------------------------------------------------------

enum Flag : uint8_t { kMinus = 1, kPlus = 2, kSpace = 4, kHash = 8, kZero = 16 };
enum Len : uint8_t { kLenNone, kLenHH, kLenH, kLenL, kLenLL, kLenZ, kLenJ, kLenT, kLenBigL };
constexpr int kNone = -1;  // no width / precision
constexpr int kStar = -2;  // '*': from the arguments

struct Spec {
  const char *lit = nullptr;  // literal text before the conversion
  size_t lit_n = 0;
  char conv = 0;  // 0: the end of the format (only lit)
  uint8_t flags = 0;
  int width = kNone;
  int prec = kNone;
  uint8_t len = kLenNone;
};

// The literal run at *f and the conversion after it; advances *f. False: a conversion this
// layout doesn't carry (%n, %ls, ...) or a malformed one.
inline bool next_spec(const char **f, Spec *s) {
  const char *p = *f;
  *s = Spec{};
  s->lit = p;
  while (*p && *p != '%') p++;
  s->lit_n = (size_t)(p - s->lit);
  if (!*p) {
    *f = p;
    return true;
  }
  p++;  // '%'
  for (;; p++) {
    if (*p == '-') s->flags |= kMinus;
    else if (*p == '+') s->flags |= kPlus;
    else if (*p == ' ') s->flags |= kSpace;
    else if (*p == '#') s->flags |= kHash;
    else if (*p == '0') s->flags |= kZero;
    else break;
  }
  if (*p == '*') {
    s->width = kStar;
    p++;
  } else if (*p >= '0' && *p <= '9') {
    s->width = 0;
    while (*p >= '0' && *p <= '9') s->width = s->width * 10 + (*p++ - '0');
  }
  if (*p == '.') {
    p++;
    if (*p == '*') {
      s->prec = kStar;
      p++;
    } else {
      s->prec = 0;
      while (*p >= '0' && *p <= '9') s->prec = s->prec * 10 + (*p++ - '0');
    }
  }
  switch (*p) {
    case 'h':
      if (p[1] == 'h') s->len = kLenHH, p += 2;
      else s->len = kLenH, p++;
      break;
    case 'l':
      if (p[1] == 'l') s->len = kLenLL, p += 2;
      else s->len = kLenL, p++;
      break;
    case 'z': s->len = kLenZ, p++; break;
    case 'j': s->len = kLenJ, p++; break;
    case 't': s->len = kLenT, p++; break;
    case 'L': s->len = kLenBigL, p++; break;
    default: break;
  }
  const char c = *p;
  switch (c) {
    case 'd': case 'i': case 'u': case 'x': case 'X': case 'o': case 'p': case '%':
    case 'f': case 'F': case 'e': case 'E': case 'g': case 'G': case 'a': case 'A':
      break;
    case 'c':
    case 's':
      if (s->len != kLenNone) return false;  // wide characters
      break;
    default:
      return false;  // %n, an unknown conversion, or the format's end inside a spec
  }
  s->conv = c;
  *f = p + 1;
  return true;
}

// The device's own renderer prints %f only: a line with %e, %g or %a is kept as text.
#if defined(__riscv)
constexpr bool kOnlyF = true;
#else
constexpr bool kOnlyF = false;
#endif

inline bool is_float(char c) {
  return c == 'f' || c == 'F' || c == 'e' || c == 'E' || c == 'g' || c == 'G' || c == 'a' || c == 'A';
}

// -- encoding ------------------------------------------------------------------------------

inline void header(Out &o, uint8_t kind, uint32_t t_ms) {
  o.byte(0);  // the length, patched last
  o.byte(kind);
  o.uv(t_ms);
}

inline size_t finish(Out &o) {
  if (!o.ok || o.n > kMaxRecord || o.n > 255) return 0;
  o.p[0] = (uint8_t)o.n;
  return o.n;
}

// One record for printf(fmt, ap) into out[0..cap): its length, or 0 when it can't be
// deferred (the caller formats the line itself and keeps it as text; `ap` is consumed
// either way, so the caller passes a va_copy).
inline size_t encode(uint8_t *out, size_t cap, uint32_t t_ms, const Range &ro, const char *fmt, va_list ap) {
  if (fmt == nullptr || !ro.has(fmt)) return 0;
  Out o{out, cap < kMaxRecord ? cap : kMaxRecord};
  header(o, kKindFmt, t_ms);
  o.uv((uint64_t)(reinterpret_cast<uintptr_t>(fmt) - ro.lo));
  const char *f = fmt;
  Spec s;
  while (*f) {
    if (!next_spec(&f, &s)) return 0;
    if (s.conv == 0 || s.conv == '%') continue;
    if (s.width == kStar) o.sv(va_arg(ap, int));
    int prec = s.prec;
    if (s.prec == kStar) {
      prec = va_arg(ap, int);
      o.sv(prec);
    }
    switch (s.conv) {
      case 'd':
      case 'i': {
        int64_t v;
        switch (s.len) {
          case kLenHH: v = (signed char)va_arg(ap, int); break;
          case kLenH: v = (short)va_arg(ap, int); break;
          case kLenL: v = va_arg(ap, long); break;
          case kLenLL: v = va_arg(ap, long long); break;
          case kLenZ: case kLenT: v = va_arg(ap, ptrdiff_t); break;
          case kLenJ: v = va_arg(ap, intmax_t); break;
          default: v = va_arg(ap, int); break;
        }
        o.sv(v);
        break;
      }
      case 'u': case 'x': case 'X': case 'o': {
        uint64_t v;
        switch (s.len) {
          case kLenHH: v = (unsigned char)va_arg(ap, unsigned); break;
          case kLenH: v = (unsigned short)va_arg(ap, unsigned); break;
          case kLenL: v = va_arg(ap, unsigned long); break;
          case kLenLL: v = va_arg(ap, unsigned long long); break;
          case kLenZ: v = va_arg(ap, size_t); break;
          case kLenT: v = (uint64_t)(size_t)va_arg(ap, ptrdiff_t); break;
          case kLenJ: v = va_arg(ap, uintmax_t); break;
          default: v = va_arg(ap, unsigned); break;
        }
        o.uv(v);
        break;
      }
      case 'c':
        o.uv((unsigned char)va_arg(ap, int));
        break;
      case 'p':
        o.uv((uint64_t)reinterpret_cast<uintptr_t>(va_arg(ap, void *)));
        break;
      case 's': {
        const char *str = va_arg(ap, const char *);
        if (str == nullptr) str = "(null)";
        if (prec == kNone && ro.has(str)) {
          o.uv(((uint64_t)(reinterpret_cast<uintptr_t>(str) - ro.lo) << 1) | 1);
          break;
        }
        // Inline: at most what's left of the record (a longer one isn't deferred). A
        // precision bounds the read (the string needn't be NUL-terminated past it).
        const size_t room = o.cap > o.n + 2 ? o.cap - o.n - 2 : 0;
        size_t lim = room + 1;
        if (prec >= 0 && (size_t)prec < lim) lim = (size_t)prec;
        size_t k = 0;
        while (k < lim && str[k]) k++;
        if (k > room) return 0;
        o.uv((uint64_t)k << 1);
        o.bytes(str, k);
        break;
      }
      default: {  // floating point
        if (kOnlyF && s.conv != 'f' && s.conv != 'F') return 0;
        double d = s.len == kLenBigL ? (double)va_arg(ap, long double) : va_arg(ap, double);
        uint64_t b;
        memcpy(&b, &d, 8);
        uint8_t le[8];
        for (int k = 0; k < 8; k++) le[k] = (uint8_t)(b >> (8 * k));
        o.bytes(le, 8);
        break;
      }
    }
    if (!o.ok) return 0;
  }
  return finish(o);
}

// A text record's header for `body_n` bytes of text (body_n <= kMaxRecord - kMaxHeader)
// into hdr[kMaxHeader]: the header's length (the record is that plus body_n).
inline size_t text_header(uint8_t *hdr, uint32_t t_ms, size_t body_n) {
  Out o{hdr, kMaxHeader};
  header(o, kKindText, t_ms);
  hdr[0] = (uint8_t)(o.n + body_n);
  return o.n;
}

// A text record of p[0..n) (as much as fits one record): its length; *used = bytes taken.
inline size_t encode_text(uint8_t *out, size_t cap, uint32_t t_ms, const uint8_t *p, size_t n, size_t *used) {
  Out o{out, cap < kMaxRecord ? cap : kMaxRecord};
  header(o, kKindText, t_ms);
  const size_t k = n < o.cap - o.n ? n : o.cap - o.n;
  o.bytes(p, k);
  *used = k;
  return finish(o);
}

// The record's header: kind, t_ms, and where its body starts. False if malformed.
struct Head {
  uint8_t kind;
  uint32_t t_ms;
  size_t body;
};
inline bool head(const uint8_t *rec, size_t n, Head *h) {
  if (n < 3 || rec[0] != n) return false;
  In in{rec, n, 2};
  h->kind = rec[1];
  h->t_ms = (uint32_t)in.uv();
  h->body = in.i;
  return in.ok && (h->kind == kKindFmt || h->kind == kKindText);
}

// The format string's offset of a kKindFmt record (UINT32_MAX if malformed / text).
inline uint32_t fmt_of(const uint8_t *rec, size_t n) {
  Head h;
  if (!head(rec, n, &h) || h.kind != kKindFmt) return UINT32_MAX;
  In in{rec, n, h.body};
  const uint64_t f = in.uv();
  return in.ok && f < UINT32_MAX ? (uint32_t)f : UINT32_MAX;
}

// -- rendering -----------------------------------------------------------------------------

// A string by its offset in the read-only data: NUL-terminated, or nullptr if unknown.
typedef const char *(*Lookup)(void *ctx, uint32_t off);

struct Sink {
  char *out;
  size_t cap;
  size_t n = 0;
  void put(char c) {
    if (n < cap) out[n] = c;
    n++;
  }
  void put(const char *s, size_t k) {
    for (size_t i = 0; i < k; i++) put(s[i]);
  }
  void pad(char c, int k) {
    for (; k > 0; k--) put(c);
  }
};

// Emit `body` (k bytes) with its sign/prefix `pre`, padded to `width` per the flags
// (zero padding goes between the prefix and the digits).
inline void emit(Sink &o, const char *pre, size_t pre_n, const char *body, size_t k, int width, uint8_t flags,
                 bool zero_ok) {
  const int pad = width > (int)(pre_n + k) ? width - (int)(pre_n + k) : 0;
  if (flags & kMinus) {
    o.put(pre, pre_n);
    o.put(body, k);
    o.pad(' ', pad);
  } else if ((flags & kZero) && zero_ok) {
    o.put(pre, pre_n);
    o.pad('0', pad);
    o.put(body, k);
  } else {
    o.pad(' ', pad);
    o.put(pre, pre_n);
    o.put(body, k);
  }
}

inline void fmt_int(Sink &o, const Spec &s, int width, int prec, bool neg, uint64_t mag) {
  const unsigned base = s.conv == 'x' || s.conv == 'X' || s.conv == 'p' ? 16 : s.conv == 'o' ? 8 : 10;
  const char *dig = s.conv == 'X' ? "0123456789ABCDEF" : "0123456789abcdef";
  char buf[24];
  int k = 0;
  for (uint64_t v = mag; v; v /= base) buf[k++] = dig[v % base];
  char body[96];
  int bn = 0;
  const int want = prec >= 0 ? prec : 1;
  int zeros = want > k ? want - k : 0;
  if (s.conv == 'o' && (s.flags & kHash) && zeros == 0 && (k == 0 || buf[k - 1] != '0')) zeros = 1;
  for (; zeros > 0 && bn < (int)sizeof body; zeros--) body[bn++] = '0';
  while (k > 0 && bn < (int)sizeof body) body[bn++] = buf[--k];
  char pre[3];
  size_t pn = 0;
  if (s.conv == 'd' || s.conv == 'i') {
    if (neg) pre[pn++] = '-';
    else if (s.flags & kPlus) pre[pn++] = '+';
    else if (s.flags & kSpace) pre[pn++] = ' ';
  } else if (s.conv == 'p' || ((s.flags & kHash) && mag != 0 && (s.conv == 'x' || s.conv == 'X'))) {
    pre[pn++] = '0';
    pre[pn++] = s.conv == 'X' ? 'X' : 'x';
  }
  emit(o, pre, pn, body, (size_t)bn, width, s.flags, prec < 0);
}

// 10^k for 0 <= k <= 22 (exact in a double), beyond by repeated multiplication.
inline double pow10i(int k) {
  static const double t[] = {1e0,  1e1,  1e2,  1e3,  1e4,  1e5,  1e6,  1e7,  1e8,  1e9,  1e10, 1e11,
                             1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22};
  double r = 1;
  while (k > 22) r *= 1e22, k -= 22;
  return r * t[k];
}

// x (> 0, finite) scaled by 10^k and rounded to an integer the way printf rounds x's exact
// value: half-even on a true tie. The product (or quotient) is rounded once already; when
// that lands exactly on a half, the fma residual says which side of it x really is
// (0.95 is 0.94999..., and 0.95 * 10 rounds to 9.5: "%.1f" is "0.9").
inline double scaled(double x, int k) {
  const double p = pow10i(k < 0 ? -k : k);
  const double m = k >= 0 ? x * p : x / p;
  const double fl = floor(m);
  if (m - fl == 0.5) {
    // Above or below the half: x * p - m, or for a quotient m * p - x (the other sign).
    const double r = k >= 0 ? fma(x, p, -m) : -fma(m, p, -x);
    if (r < 0) return fl;
    if (r > 0) return fl + 1;
  }
  return nearbyint(m);
}

// `nd` (1..17) significant digits of x (> 0, finite) into d[], and the decimal exponent of
// the first one (x ~ d0.d1d2... * 10^exp).
inline void sig_digits(double x, int nd, char *d, int *exp) {
  int e = (int)floor(log10(x));
  double r = scaled(x, nd - 1 - e);
  const double top = pow10i(nd);
  if (r >= top) {
    e++;
    r = scaled(x, nd - 1 - e);
  } else if (r < top / 10) {
    e--;
    r = scaled(x, nd - 1 - e);
  }
  if (r >= top) r = top - 1;  // a carry on the second try (only at the double's limit)
  uint64_t v = (uint64_t)r;
  for (int i = nd - 1; i >= 0; i--) d[i] = (char)('0' + v % 10), v /= 10;
  *exp = e;
}

inline void fmt_float(Sink &o, const Spec &s, int width, int prec, double x) {
  char conv = s.conv;
  const bool upper = conv == 'F' || conv == 'E' || conv == 'G' || conv == 'A';
  if (conv == 'a' || conv == 'A') conv = upper ? 'E' : 'e';  // hex floats: shown as %e
  const bool neg = signbit(x);
  if (neg) x = -x;
  char pre[1];
  size_t pn = 0;
  if (neg) pre[pn++] = '-';
  else if (s.flags & kPlus) pre[pn++] = '+';
  else if (s.flags & kSpace) pre[pn++] = ' ';
  if (isnan(x) || isinf(x)) {
    const char *t = isnan(x) ? (upper ? "NAN" : "nan") : (upper ? "INF" : "inf");
    emit(o, pre, pn, t, 3, width, s.flags, false);
    return;
  }
  if (prec < 0) prec = 6;
  if (prec > 40) prec = 40;
  char body[96];
  int bn = 0;
  auto add = [&](char c) {
    if (bn < (int)sizeof body) body[bn++] = c;
  };
  const char lc = (char)(conv | 0x20);
  bool f_style = lc == 'f';
  int f_prec = prec;
  int e_prec = prec;
  bool strip = false;
  if (lc == 'g') {
    const int P = prec == 0 ? 1 : prec;
    int X = 0;
    if (x != 0) {
      char d[17];
      sig_digits(x, P < 17 ? P : 17, d, &X);
    }
    if (P > X && X >= -4) {
      f_style = true;
      f_prec = P - 1 - X;
    } else {
      e_prec = P - 1;
    }
    strip = !(s.flags & kHash);
  }
  if (f_style && x >= 1.8e19) f_style = false, e_prec = f_prec;  // past a u64: shown as %e
  if (f_style) {
    // The integer part and the fraction separately (both exact in a double), so the
    // fraction's digits keep their precision however big the integer is.
    double ip = floor(x);
    double fr;
    if (f_prec == 0) {  // no fraction digits: a tie rounds the integer part to even
      const double h = x - ip;
      fr = h > 0.5 || (h == 0.5 && fmod(ip, 2) == 1) ? 1 : 0;
    } else {
      fr = scaled(x - ip, f_prec);
    }
    const double one = pow10i(f_prec);
    if (fr >= one) fr -= one, ip += 1;
    char t[24];
    int tn = 0;
    for (uint64_t v = (uint64_t)ip; v || tn == 0; v /= 10) t[tn++] = (char)('0' + v % 10);
    while (tn > 0) add(t[--tn]);
    // Fraction digits: f_prec of them (up to 22 exactly, zeros after).
    char d[48];
    int nd = 0;
    const int exact = f_prec < 22 ? f_prec : 22;
    double fv = exact < f_prec ? floor(fr / pow10i(f_prec - exact)) : fr;
    for (int i = exact - 1; i >= 0; i--) {
      const double q = floor(fv / 10);
      d[i] = (char)('0' + (int)(fv - q * 10));
      fv = q;
    }
    nd = exact;
    while (nd < f_prec && nd < (int)sizeof d) d[nd++] = '0';
    int frac_end = nd;
    if (strip)
      while (frac_end > 0 && d[frac_end - 1] == '0') frac_end--;
    if (frac_end > 0 || (s.flags & kHash)) add('.');
    for (int i = 0; i < frac_end; i++) add(d[i]);
  } else {
    const int nd = e_prec + 1;
    char d[48];
    int e = 0;
    if (x == 0) {
      for (int i = 0; i < nd && i < (int)sizeof d; i++) d[i] = '0';
    } else {
      sig_digits(x, nd < 17 ? nd : 17, d, &e);
      for (int i = 17; i < nd && i < (int)sizeof d; i++) d[i] = '0';
    }
    int last = nd;
    if (strip)
      while (last > 1 && d[last - 1] == '0') last--;
    add(d[0]);
    if (last > 1 || (s.flags & kHash)) add('.');
    for (int i = 1; i < last; i++) add(d[i]);
    add(upper ? 'E' : 'e');
    add(e < 0 ? '-' : '+');
    const int ae = e < 0 ? -e : e;
    if (ae >= 100) add((char)('0' + ae / 100));
    add((char)('0' + (ae / 10) % 10));
    add((char)('0' + ae % 10));
  }
  emit(o, pre, pn, body, (size_t)bn, width, s.flags, true);
}

// Render a record as text into out[0..cap): the text's length (it may exceed cap: then it
// is cut there). Strings it can't look up show as <?fmt @off> / <?str @off>.
inline size_t render(const uint8_t *rec, size_t n, Lookup lk, void *ctx, char *out, size_t cap) {
  Sink o{out, cap};
  Head h;
  if (!head(rec, n, &h)) {
    o.put("<?record>\n", 10);
    return o.n;
  }
  if (h.kind == kKindText) {
    o.put(reinterpret_cast<const char *>(rec + h.body), n - h.body);
    return o.n;
  }
  In in{rec, n, h.body};
  const uint32_t fo = (uint32_t)in.uv();
  const char *f = lk ? lk(ctx, fo) : nullptr;
  if (!in.ok || f == nullptr) {
    Spec x;
    x.conv = 'x';
    o.put("<?fmt @", 7);
    fmt_int(o, x, 0, -1, false, fo);
    o.put(">\n", 2);
    return o.n;
  }
  Spec s;
  while (*f) {
    if (!next_spec(&f, &s)) {
      o.put(s.lit, s.lit_n);
      o.put("<?conv>", 7);
      break;
    }
    o.put(s.lit, s.lit_n);
    if (s.conv == 0) break;
    if (s.conv == '%') {
      o.put('%');
      continue;
    }
    int width = s.width;
    Spec sp = s;
    if (width == kStar) {
      width = (int)in.sv();
      if (width < 0) sp.flags |= kMinus, width = -width;
    }
    int prec = s.prec;
    if (prec == kStar) {
      prec = (int)in.sv();
      if (prec < 0) prec = kNone;
    }
    if (!in.ok) break;
    switch (s.conv) {
      case 'd': case 'i': {
        const int64_t v = in.sv();
        fmt_int(o, sp, width, prec, v < 0, v < 0 ? 0 - (uint64_t)v : (uint64_t)v);
        break;
      }
      case 'u': case 'x': case 'X': case 'o': case 'p':
        fmt_int(o, sp, width, prec, false, in.uv());
        break;
      case 'c': {
        const char c = (char)in.uv();
        emit(o, nullptr, 0, &c, 1, width, sp.flags, false);
        break;
      }
      case 's': {
        const uint64_t hd = in.uv();
        const char *str;
        size_t k;
        if (hd & 1) {
          str = lk ? lk(ctx, (uint32_t)(hd >> 1)) : nullptr;
          if (str == nullptr) {
            o.put("<?str @", 7);
            Spec x;
            x.conv = 'x';
            fmt_int(o, x, 0, -1, false, hd >> 1);
            o.put('>');
            break;
          }
          k = strlen(str);
        } else {
          k = (size_t)(hd >> 1);
          if (k > n - in.i) {
            in.ok = false;
            break;
          }
          str = reinterpret_cast<const char *>(rec + in.i);
          in.i += k;
        }
        if (prec >= 0 && (size_t)prec < k) k = (size_t)prec;
        emit(o, nullptr, 0, str, k, width, sp.flags, false);
        break;
      }
      default:
        fmt_float(o, sp, width, prec, in.f64());
        break;
    }
    if (!in.ok) break;
  }
  if (!in.ok) o.put("<?args>\n", 8);
  return o.n;
}

// -- the record ring -----------------------------------------------------------------------

// A byte ring of whole records (Cap a power of two). Full: the oldest whole records go.
// Not thread-safe: the caller holds its lock.
template <size_t Cap>
class RecordRing {
  static_assert((Cap & (Cap - 1)) == 0, "Cap: a power of two");

 public:
  // One record as a[0..an) then b[0..bn) (a header and its body; a[0] = an + bn).
  void push(const uint8_t *a, size_t an, const uint8_t *b = nullptr, size_t bn = 0) {
    const size_t n = an + bn;
    if (n == 0 || n > Cap - 1 || a[0] != n) return;
    while (Cap - used() <= n) drop_oldest();
    for (size_t i = 0; i < an; i++) buf_[(head_ + i) & (Cap - 1)] = a[i];
    for (size_t i = 0; i < bn; i++) buf_[(head_ + an + i) & (Cap - 1)] = b[i];
    head_ = (head_ + n) & (Cap - 1);
    if (used() > hwm_) hwm_ = (uint32_t)used();
  }
  // The oldest record into out[0..cap) and off the ring: its length, or 0 (empty).
  size_t pop(uint8_t *out, size_t cap) {
    if (used() == 0) return 0;
    const size_t n = buf_[tail_];
    for (size_t i = 0; i < n && i < cap; i++) out[i] = buf_[(tail_ + i) & (Cap - 1)];
    tail_ = (tail_ + n) & (Cap - 1);
    return n <= cap ? n : 0;
  }
  size_t used() const { return (head_ - tail_) & (Cap - 1); }
  uint32_t hwm() const { return hwm_; }
  uint32_t dropped() const { return dropped_; }
  static constexpr size_t capacity() { return Cap; }

 private:
  void drop_oldest() {
    tail_ = (tail_ + buf_[tail_]) & (Cap - 1);
    dropped_++;
  }
  uint8_t buf_[Cap];
  size_t head_ = 0;
  size_t tail_ = 0;
  uint32_t hwm_ = 0;
  uint32_t dropped_ = 0;
};

// -- the image's identity ------------------------------------------------------------------

// CRC-32 (IEEE, zlib's), 4 bits at a time (a 64-byte table): the build id hashes ~250 KB
// at boot.
inline uint32_t crc32(const void *data, size_t n, uint32_t crc = 0) {
  static constexpr uint32_t kT[16] = {
      0x00000000, 0x1db71064, 0x3b6e20c8, 0x26d930ac, 0x76dc4190, 0x6b6b51f4, 0x4db26158, 0x5005713c,
      0xedb88320, 0xf00f9344, 0xd6d6a3e8, 0xcb61b38c, 0x9b64c2b0, 0x86d3d2d4, 0xa00ae278, 0xbdbdf21c};
  const uint8_t *p = static_cast<const uint8_t *>(data);
  crc = ~crc;
  for (size_t i = 0; i < n; i++) {
    crc ^= p[i];
    crc = kT[crc & 15] ^ (crc >> 4);
    crc = kT[crc & 15] ^ (crc >> 4);
  }
  return ~crc;
}

// CRC-8 (poly 0x07) of a serial frame's record: a decoder resyncs on a frame that another
// writer's bytes split.
inline uint8_t crc8(const uint8_t *p, size_t n, uint8_t c = 0) {
  for (size_t i = 0; i < n; i++) {
    c ^= p[i];
    for (int k = 0; k < 8; k++) c = (uint8_t)((c & 0x80) ? (c << 1) ^ 0x07 : c << 1);
  }
  return c;
}
// A record on the serial console: kFrameStart, the record, its crc8. Everything else on the
// port is text (direct Serial writes, the ROM, a panic dump).
constexpr uint8_t kFrameStart = 0x02;

// The app descriptor (esp_app_desc_t) heading the read-only data: left out of the CRC (the
// image tool patches the ELF's SHA-256 into it after the link; no log string lives there).
constexpr size_t kAppDescBytes = 256;

// Which strings a record's offsets name: the read-only data's address and size and the
// CRC-32 of its bytes after the app descriptor (kAppDescBytes). 12 bytes on the wire (little-endian, in that order). A client's
// string table is for this image when the three match (tools/logstrings.py writes them).
struct BuildId {
  uint32_t base = 0;
  uint32_t size = 0;
  uint32_t crc = 0;
  void put(uint8_t *o) const {
    const uint32_t v[3] = {base, size, crc};
    for (int i = 0; i < 3; i++)
      for (int k = 0; k < 4; k++) o[4 * i + k] = (uint8_t)(v[i] >> (8 * k));
  }
  bool operator==(const BuildId &b) const { return base == b.base && size == b.size && crc == b.crc; }
};

}  // namespace lm_deflog

#endif  // FIRMWARE_PLAYER_APP_DEFLOG_H_
