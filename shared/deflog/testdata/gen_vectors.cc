// Generates vectors.txt, the deferred-log conformance vectors every implementation tests
// against (Rust, Python, Go, wasm/TS, the device's C++): records and the strings they name
// -> the text the C library's printf prints for them.
//
//   c++ -std=c++17 -O1 -o /tmp/gen_vectors shared/deflog/testdata/gen_vectors.cc
//   /tmp/gen_vectors CAP.raw TABLE.logstrings [CAP.raw TABLE.logstrings]... \
//       > shared/deflog/testdata/vectors.txt
//
// Two kinds of groups:
//   * synthetic: the firmware's C++ encoder (deflog.h encode, over a va_list) makes the
//     record; vsnprintf over the same arguments gives the text. Hand-picked lines (the
//     ones deflog_test.cc checks, ties, extremes) and a few thousand pseudo-random specs.
//   * capture: every distinct record in a board's serial capture (frames 0x02 rec crc8),
//     its strings from that image's .logstrings; the text is snprintf of each conversion
//     with the record's values (libc, not any of our renderers).
//
// The C library is the reference: generated on macOS (its libc). Left out because the C
// libraries disagree or C leaves it undefined: %a with a precision below 13 hex digits
// (macOS truncates, glibc and the decoder round half-even), %a of subnormals (macOS
// normalizes, glibc and the decoder print 0x0.xxx), a negative NaN's sign, the 0 flag on
// %s / %c / %p, and %p of 0 (glibc "(nil)").
//
// vectors.txt, one item per line ('#' comments):
//   group <name>            a new string namespace
//   str <off> <hex>         the string at offset <off> of the image (no NUL)
//   rec <hex> <hex>         a record and its text
#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <map>
#include <set>
#include <string>
#include <vector>

#include "../../../firmware/player_app/deflog.h"

using namespace lm_deflog;

namespace {

std::string hex(const void *p, size_t n) {
  static const char *d = "0123456789abcdef";
  std::string s;
  for (size_t i = 0; i < n; i++) {
    const uint8_t b = static_cast<const uint8_t *>(p)[i];
    s += d[b >> 4];
    s += d[b & 15];
  }
  return s;
}

// -- synthetic ---------------------------------------------------------------------------

std::vector<char> g_ro(1 << 20);
size_t g_ro_n = 1;  // offset 0 stays unused
std::map<std::string, size_t> g_at;
std::set<size_t> g_used;  // offsets the emitted records name
std::vector<std::string> g_recs;
int g_skipped = 0;

const char *ro(const std::string &s) {
  auto it = g_at.find(s);
  if (it != g_at.end()) return g_ro.data() + it->second;
  if (g_ro_n + s.size() + 1 > g_ro.size()) abort();
  memcpy(g_ro.data() + g_ro_n, s.c_str(), s.size() + 1);
  g_at[s] = g_ro_n;
  g_ro_n += s.size() + 1;
  return g_ro.data() + g_at[s];
}
Range range() {
  return Range{reinterpret_cast<uintptr_t>(g_ro.data()), reinterpret_cast<uintptr_t>(g_ro.data()) + g_ro.size()};
}

// The offsets a record names (its format and %s arguments by offset).
void note_offsets(const uint8_t *rec, size_t n) {
  Head h;
  if (!head(rec, n, &h) || h.kind != kKindFmt) return;
  In in{rec, n, h.body};
  const uint32_t fo = (uint32_t)in.uv();
  g_used.insert(fo);
  const char *f = g_ro.data() + fo;
  Spec s;
  while (*f && next_spec(&f, &s)) {
    if (s.conv == 0 || s.conv == '%') continue;
    if (s.width == kStar) in.sv();
    if (s.prec == kStar) in.sv();
    switch (s.conv) {
      case 'd': case 'i': in.sv(); break;
      case 'u': case 'x': case 'X': case 'o': case 'p': case 'c': in.uv(); break;
      case 's': {
        const uint64_t hd = in.uv();
        if (hd & 1) g_used.insert((size_t)(hd >> 1));
        else in.i += (size_t)(hd >> 1);
        break;
      }
      default: in.f64(); break;
    }
  }
}

void check(const char *fmt, ...) {
  va_list a, b;
  va_start(a, fmt);
  va_copy(b, a);
  char want[4096];
  const int wn = vsnprintf(want, sizeof want, fmt, a);
  va_end(a);
  uint8_t rec[kMaxRecord];
  const size_t n = encode(rec, sizeof rec, 1234, range(), fmt, b);
  va_end(b);
  if (n == 0 || wn < 0 || wn >= (int)sizeof want) {
    g_skipped++;
    return;
  }
  note_offsets(rec, n);
  g_recs.push_back("rec " + hex(rec, n) + " " + hex(want, (size_t)wn));
}
#define C(f, ...) check(ro(f), ##__VA_ARGS__)

uint64_t g_rng = 0x9E3779B97F4A7C15ull;
uint64_t rnd() {
  g_rng ^= g_rng << 13;
  g_rng ^= g_rng >> 7;
  g_rng ^= g_rng << 17;
  return g_rng;
}

double rnd_double() {
  switch (rnd() % 6) {
    case 0: {
      uint64_t b = rnd();
      double d;
      memcpy(&d, &b, 8);
      return d;
    }
    case 1: return (double)(rnd() % 2000001) / pow(10, (double)(rnd() % 9));
    case 2: return (double)(rnd() % 4096) / (double)(1ull << (rnd() % 24));  // ties
    case 3: return ((double)(rnd() % 1000) + 0.5) * pow(10, -(double)(rnd() % 6));
    case 4: return (double)(int64_t)(rnd() % 200000) - 100000;
    default: return ldexp((double)(rnd() % 1000000), (int)(rnd() % 200) - 100);
  }
}

bool printable_hex_ok(double d, int prec) {
  // %a: macOS truncates a precision below 13 digits and normalizes subnormals.
  if (prec >= 0 && prec < 13) return false;
  return d == 0 || !isfinite(d) || fabs(d) >= 2.2250738585072014e-308;
}

void synthetic() {
  // deflog_test.cc's lines.
  C("plain text, no args\n");
  C("%d %i %u %x %X %o", -42, 17, 4000000000u, 0xbeefu, 0xbeefu, 8u);
  C("%ld %lu %lx", -123456789L, 4000000000UL, 0xdeadbeefUL);
  C("%lld %llu %llx", -9000000000000LL, 18000000000000000000ULL, 0x1234567890abcdefULL);
  C("%hhd %hhu %hd %hu", -1, 300, -2, 70000);
  C("%zu %zd %jd %td", (size_t)12345, (ptrdiff_t)-5, (intmax_t)-77, (ptrdiff_t)99);
  C("[%5d][%-5d][%05d][%+d][% d][%.3d][%8.3d][%-8.3d|]", 42, 42, -42, 42, 42, 7, -7, 7);
  C("[%#x][%#X][%#o][%#x][%08x][%02x:%02x:%02x][%.0d]", 255u, 255u, 8u, 0u, 0xabcu, 1u, 0xa0u, 0xffu, 0);
  C("[%*d][%-*d][%.*d][%*.*d]", 6, 3, 6, 3, 4, 5, 8, 3, -1);
  C("[%c%c%c][%3c][%-3c]", 'a', 'b', 'c', 'x', 'y');
  C("100%% done %d%%", 5);
  C("[%s] [%s]", ro("from flash"), "from the stack");
  C("[%10s][%-10s][%.5s][%.*s][%12.3s]", "abc", "abc", "a stack buffer", 3, "a stack buffer", ro("precision"));
  C("%f %.1f %.2f %.3f %.0f", 3.14159265, 2.25, -0.004, 1234.5678, 2.5);
  C("%f %.2f %.3f", 0.0, -0.0, 1e-7);
  C("[%8.2f][%-8.2f][%08.2f][%+.1f][% .1f]", 3.14159, 3.14159, -3.14159, 2.0, 2.0);
  C("%e %.2e %E %.0e %e", 12345.678, 0.000123456, 6.02214076e23, 5.0, 0.0);
  C("%g %g %g %g %g %g", 100000.0, 1000000.0, 0.0001, 0.00001, 123.456, 0.5);
  C("%.3g %.10g %#g %#.3g %G", 3.14159, 1.0 / 3, 1.0, 2.0, 1e-10);
  C("%f %f %F %e", INFINITY, -INFINITY, INFINITY, NAN);
  C("%.2f %.1f %.3f", 99.999, 0.95, 1000000.0005);
  C("%.2f %.2f %.1f", 1e15, 123456789012.25, 1e19);
  C("%5.1f%% rssi=%d mac=%02x:%02x", 99.5, -61, 0x84u, 0xc7u);
  C("[net] t=%lu rx=%u tx=%u drop=%u heap=%u/%u rssi=%d ch=%u %s\n", 12345678UL, 100u, 200u, 0u, 24000u, 9716u, -58,
    6u, ro("ok"));
  // Exact ties: half-even (C), where a double-based renderer rounds up.
  C("%.2f %.2f %.2f %.1f %.0f %.0f %.0f", 0.125, 0.375, 2.675, 0.25, 0.5, 1.5, 2.5);
  C("%.1e %.0e %.2e %.3g %.1g", 2.5, 2.5, 1.125, 1.0625, 0.25);
  C("%.3f %.2f %.1f %.0f", 1.0005, 1.005, 0.45, 1e22 + 0.0);
  // Extremes: the exact expansion of the largest and smallest doubles.
  C("%f", 1.7976931348623157e308);
  C("%.20e %e %g", 1.7976931348623157e308, 4.9406564584124654e-324, 4.9406564584124654e-324);
  C("%.40f", 0.1);
  C("%.60e", 4.9406564584124654e-324);
  C("%.17g %.17g %.17g", 0.1, 1.0 / 3, 2.0 / 3);
  C("%a %A %a %a %.13a %#a", 1.0, -0.5, 3.14159, 0.0, 1.0 / 3, 2.0);
  C("%#.0f %#.0e %#g %#x %#o", 3.0, 3.0, 3.0, 0u, 0u);
  C("[%-+8.2f][%+08.2e][% -10g][%010.3G]", 1.5, -1.5, 0.001, 123456789.0);
  C("[%p] [%20p] [%-20p]", (void *)0x3fc80000, (void *)0x40800000, (void *)0x1234);
  C("[%.0s][%.0d][%.0x][%#.0o]", "gone", 0, 0u, 0u);
  C("[%s][%.*s][%*s]", "", -1, "neg precision: all", -6, "left");
  C("%c%c%c", 0xC3, 0xA9, '!');  // a UTF-8 character's bytes, one %c each

  // Pseudo-random specs.
  static const char *kFlags[] = {"", "-", "+", " ", "#", "0", "+0", "-#", " 0#", "-+ #0", "0-"};
  static const char kInt[] = "diuxXo";
  static const char kFlt[] = "fFeEgGa";
  for (int k = 0; k < 3000; k++) {
    const char *fl = kFlags[rnd() % (sizeof kFlags / sizeof *kFlags)];
    std::string w = rnd() % 3 == 0 ? std::to_string(rnd() % 25) : (rnd() % 7 == 0 ? "*" : "");
    int prec = -1;
    std::string p;
    switch (rnd() % 5) {
      case 0: break;
      case 1: prec = (int)(rnd() % 4); p = "." + std::to_string(prec); break;
      case 2: prec = (int)(rnd() % 20); p = "." + std::to_string(prec); break;
      case 3: prec = (int)(rnd() % 45); p = "." + std::to_string(prec); break;
      default: p = ".*"; prec = (int)(rnd() % 30) - 5; break;
    }
    const bool flt = rnd() % 2;
    char conv = flt ? kFlt[rnd() % 7] : kInt[rnd() % 6];
    const int width = (int)(rnd() % 30) - 8;
    std::string f = std::string("<%") + fl + w + p;
    if (flt) {
      const double d = rnd_double();
      if (conv == 'a' && !printable_hex_ok(d, p == ".*" ? (prec < 0 ? -1 : prec) : prec)) conv = 'e';
      if (isnan(d) && signbit(d)) continue;
      f += conv;
      f += ">";
      if (w == "*" && p == ".*") C(f.c_str(), width, prec, d);
      else if (w == "*") C(f.c_str(), width, d);
      else if (p == ".*") C(f.c_str(), prec, d);
      else C(f.c_str(), d);
    } else {
      const bool wide = rnd() % 2;
      f += wide ? "ll" : "";
      f += conv;
      f += ">";
      const uint64_t v = rnd() >> (rnd() % 64);
      const long long sv = (long long)v * (rnd() % 2 ? -1 : 1);
      const bool sgn = conv == 'd' || conv == 'i';
      if (wide) {
        if (w == "*" && p == ".*") sgn ? C(f.c_str(), width, prec, sv) : C(f.c_str(), width, prec, v);
        else if (w == "*") sgn ? C(f.c_str(), width, sv) : C(f.c_str(), width, v);
        else if (p == ".*") sgn ? C(f.c_str(), prec, sv) : C(f.c_str(), prec, v);
        else sgn ? C(f.c_str(), sv) : C(f.c_str(), v);
      } else {
        const int iv = (int)sv;
        const unsigned uv = (unsigned)v;
        if (w == "*" && p == ".*") sgn ? C(f.c_str(), width, prec, iv) : C(f.c_str(), width, prec, uv);
        else if (w == "*") sgn ? C(f.c_str(), width, iv) : C(f.c_str(), width, uv);
        else if (p == ".*") sgn ? C(f.c_str(), prec, iv) : C(f.c_str(), prec, uv);
        else sgn ? C(f.c_str(), iv) : C(f.c_str(), uv);
      }
    }
  }
  // Strings and characters, random widths / precisions / flags (no 0 flag: undefined).
  static const char *kStrs[] = {"", "a", "hello", "with space", "\xc3\xa9t\xc3\xa9", "0123456789abcdefghij"};
  static const char *kSFlags[] = {"", "-"};
  for (int k = 0; k < 300; k++) {
    const char *fl = kSFlags[rnd() % 2];
    std::string w = rnd() % 2 ? std::to_string(rnd() % 25) : "";
    std::string p = rnd() % 2 ? "." + std::to_string(rnd() % 12) : "";
    const char *s = kStrs[rnd() % 6];
    const std::string f = std::string("<%") + fl + w + p + (rnd() % 4 ? "s" : "c") + ">";
    if (f[f.size() - 2] == 'c') C(f.c_str(), (int)(unsigned char)(rnd() % 95 + 32));
    else if (rnd() % 2) C(f.c_str(), ro(s));
    else C(f.c_str(), s);
  }

  printf("group synthetic\n");
  for (size_t off : g_used) {
    const char *s = g_ro.data() + off;
    printf("str %zu %s\n", off, hex(s, strlen(s)).c_str());
  }
  for (const std::string &r : g_recs) printf("%s\n", r.c_str());
}

// -- captures ------------------------------------------------------------------------------

std::vector<uint8_t> slurp(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) {
    perror(path);
    exit(1);
  }
  std::vector<uint8_t> v;
  uint8_t b[65536];
  size_t n;
  while ((n = fread(b, 1, sizeof b, f)) > 0) v.insert(v.end(), b, b + n);
  fclose(f);
  return v;
}

struct Table {
  std::vector<uint8_t> data;
  const char *at(uint64_t off) const {
    if (off >= data.size()) return nullptr;
    return reinterpret_cast<const char *>(data.data() + off);
  }
};

// The record's text by libc: each conversion through snprintf with its value. False if
// the record doesn't render (a string the table lacks, truncated arguments).
bool libc_render(const uint8_t *rec, size_t n, const Table &t, std::string *out, std::set<uint64_t> *offs) {
  Head h;
  if (!head(rec, n, &h) || h.kind != kKindFmt) return false;
  In in{rec, n, h.body};
  const uint64_t fo = in.uv();
  const char *f = t.at(fo);
  if (!in.ok || !f) return false;
  offs->insert(fo);
  Spec s;
  char buf[4096];
  while (*f) {
    if (!next_spec(&f, &s)) return false;
    out->append(s.lit, s.lit_n);
    if (s.conv == 0) break;
    if (s.conv == '%') {
      *out += '%';
      continue;
    }
    std::string spec = "%";
    if (s.flags & kMinus) spec += '-';
    if (s.flags & kPlus) spec += '+';
    if (s.flags & kSpace) spec += ' ';
    if (s.flags & kHash) spec += '#';
    if (s.flags & kZero) spec += '0';
    if (s.width == kStar) spec += std::to_string((int)in.sv());
    else if (s.width != kNone) spec += std::to_string(s.width);
    if (s.prec == kStar) spec += "." + std::to_string((int)in.sv());
    else if (s.prec != kNone) spec += "." + std::to_string(s.prec);
    int k = -1;
    switch (s.conv) {
      case 'd': case 'i': {
        const long long v = in.sv();
        k = snprintf(buf, sizeof buf, (spec + "ll" + s.conv).c_str(), v);
        break;
      }
      case 'u': case 'x': case 'X': case 'o': {
        const unsigned long long v = in.uv();
        k = snprintf(buf, sizeof buf, (spec + "ll" + s.conv).c_str(), v);
        break;
      }
      case 'p': {
        const uint64_t v = in.uv();
        if (v == 0) return false;
        k = snprintf(buf, sizeof buf, (spec + "p").c_str(), (void *)(uintptr_t)v);
        break;
      }
      case 'c': k = snprintf(buf, sizeof buf, (spec + "c").c_str(), (int)(uint8_t)in.uv()); break;
      case 's': {
        const uint64_t hd = in.uv();
        std::string str;
        if (hd & 1) {
          const char *p = t.at(hd >> 1);
          if (!p) return false;
          offs->insert(hd >> 1);
          str = p;
        } else {
          const size_t len = (size_t)(hd >> 1);
          if (len > n - in.i) return false;
          str.assign(reinterpret_cast<const char *>(rec + in.i), len);
          in.i += len;
          if (str.find('\0') != std::string::npos) return false;
        }
        k = snprintf(buf, sizeof buf, (spec + "s").c_str(), str.c_str());
        break;
      }
      default: {
        const double d = in.f64();
        if (s.conv == 'a' || s.conv == 'A') return false;
        if (isnan(d) && signbit(d)) return false;
        k = snprintf(buf, sizeof buf, (spec + s.conv).c_str(), d);
        break;
      }
    }
    if (!in.ok || k < 0 || k >= (int)sizeof buf) return false;
    out->append(buf, (size_t)k);
  }
  return in.ok && in.i == n;
}

void capture(const char *cap_path, const char *table_path) {
  const std::vector<uint8_t> cap = slurp(cap_path);
  const std::vector<uint8_t> tf = slurp(table_path);
  if (tf.size() < 20 || memcmp(tf.data(), "LMLS1\0\0\0", 8) != 0) {
    fprintf(stderr, "%s: not a .logstrings\n", table_path);
    exit(1);
  }
  Table t;
  t.data.assign(tf.begin() + 20, tf.end());
  std::set<std::string> seen;
  std::set<uint64_t> offs;
  std::vector<std::string> recs;
  int bad = 0;
  for (size_t i = 0; i + 2 < cap.size(); i++) {
    if (cap[i] != kFrameStart) continue;
    const size_t n = cap[i + 1];
    if (n < 3 || i + n + 2 > cap.size()) continue;
    const uint8_t *rec = cap.data() + i + 1;
    if (crc8(rec, n) != cap[i + 1 + n]) continue;
    const std::string key = hex(rec, n);
    i += n + 1;
    if (rec[1] != kKindFmt || !seen.insert(key).second) continue;
    std::string text;
    std::set<uint64_t> o;
    if (!libc_render(rec, n, t, &text, &o)) {
      bad++;
      continue;
    }
    offs.insert(o.begin(), o.end());
    recs.push_back("rec " + key + " " + hex(text.data(), text.size()));
  }
  const char *base = strrchr(cap_path, '/');
  printf("group capture:%s\n", base ? base + 1 : cap_path);
  for (uint64_t off : offs) {
    const char *s = t.at(off);
    printf("str %llu %s\n", (unsigned long long)off, hex(s, strnlen(s, t.data.size() - off)).c_str());
  }
  for (const std::string &r : recs) printf("%s\n", r.c_str());
  fprintf(stderr, "%s: %zu records, %d left out\n", cap_path, recs.size(), bad);
}

}  // namespace

int main(int argc, char **argv) {
  printf("# Deferred-log conformance vectors. GENERATED by shared/deflog/testdata/gen_vectors.cc\n");
  printf("# (see its header: how to run it, what's left out). The reference is the C library's\n");
  printf("# printf (macOS libc). Lines: group <name> | str <off> <hex> | rec <hex record> <hex text>\n");
  synthetic();
  for (int i = 1; i + 1 < argc; i += 2) capture(argv[i], argv[i + 1]);
  fprintf(stderr, "synthetic: %zu records, %d not deferred\n", g_recs.size(), g_skipped);
  return 0;
}
