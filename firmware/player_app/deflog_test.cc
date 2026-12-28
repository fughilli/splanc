// Deferred log records (deflog.h): what render(encode(fmt, args)) prints is what
// snprintf(fmt, args) prints, for the conversions the firmware's log lines use and more;
// and with a path argument, every record of the shared conformance vectors renders to its
// text. render() is //shared/deflog's (Rust), so this links its C ABI:
//
//   bazel build //shared/deflog:deflog_abi_static
//   c++ -std=c++17 -o /tmp/deflog_test firmware/player_app/deflog_test.cc \
//       bazel-bin/shared/deflog/libsplanc_deflog_abi_static.a
//   /tmp/deflog_test shared/deflog/testdata/vectors.txt
#include "deflog.h"

#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <fstream>
#include <map>
#include <sstream>
#include <string>

using namespace lm_deflog;

namespace {

// The "read-only data" of these tests: format strings and string arguments that live in it
// are kept as offsets; the lookup reads them back.
char g_ro[8192];
size_t g_ro_n = 0;
const char *ro(const char *s) {
  const size_t n = strlen(s) + 1;
  assert(g_ro_n + n <= sizeof g_ro);
  char *p = g_ro + g_ro_n;
  memcpy(p, s, n);
  g_ro_n += n;
  return p;
}
Range range() { return Range{reinterpret_cast<uintptr_t>(g_ro), reinterpret_cast<uintptr_t>(g_ro) + sizeof g_ro}; }
const char *lookup(void *, uint32_t off) { return off < sizeof g_ro ? g_ro + off : nullptr; }

int g_fail = 0;

std::string rendered(const uint8_t *rec, size_t n) {
  char out[512];
  const size_t k = render(rec, n, lookup, nullptr, out, sizeof out);
  return std::string(out, k < sizeof out ? k : sizeof out);
}

// Checks one line: the record renders as snprintf formats it. `fmt` must be from ro().
void check(int line, const char *fmt, ...) {
  va_list a, b;
  va_start(a, fmt);
  va_copy(b, a);
  char want[512];
  vsnprintf(want, sizeof want, fmt, a);
  va_end(a);
  uint8_t rec[kMaxRecord];
  const size_t n = encode(rec, sizeof rec, 1234, range(), fmt, b);
  va_end(b);
  if (n == 0) {
    fprintf(stderr, "line %d: not deferred: %s\n", line, fmt);
    g_fail++;
    return;
  }
  const std::string got = rendered(rec, n);
  if (got != want) {
    fprintf(stderr, "line %d: %s\n  want [%s]\n  got  [%s]\n", line, fmt, want, got.c_str());
    g_fail++;
  }
}
#define CHECK(...) check(__LINE__, __VA_ARGS__)

size_t enc(uint8_t *rec, size_t cap, const char *fmt, ...) {
  va_list a;
  va_start(a, fmt);
  const size_t n = encode(rec, cap, 7, range(), fmt, a);
  va_end(a);
  return n;
}

// testdata/vectors.txt: group / str <off> <hex> / rec <hex> <hex text>.
std::map<uint64_t, std::string> g_vec;
const char *vec_lookup(void *, uint32_t off) {
  auto it = g_vec.find(off);
  return it == g_vec.end() ? nullptr : it->second.c_str();
}
std::string unhex(const std::string &h) {
  std::string o;
  for (size_t i = 0; i + 1 < h.size(); i += 2) o += (char)strtol(h.substr(i, 2).c_str(), nullptr, 16);
  return o;
}
void vectors(const char *path) {
  std::ifstream f(path);
  assert(f);
  std::string line;
  int n = 0;
  while (std::getline(f, line)) {
    std::istringstream ss(line);
    std::string k, a, b;
    ss >> k >> a >> b;
    if (k == "group") {
      g_vec.clear();
    } else if (k == "str") {
      g_vec[strtoull(a.c_str(), nullptr, 10)] = unhex(b);
    } else if (k == "rec") {
      const std::string rec = unhex(a), want = unhex(b);
      char out[4096];
      const size_t m = render((const uint8_t *)rec.data(), rec.size(), vec_lookup, nullptr, out, sizeof out);
      const std::string got(out, m < sizeof out ? m : sizeof out);
      n++;
      if (got != want) {
        if (g_fail < 10) fprintf(stderr, "vector %s\n  want [%s]\n  got  [%s]\n", a.c_str(), want.c_str(), got.c_str());
        g_fail++;
      }
    }
  }
  printf("%d vectors\n", n);
  assert(n > 3000);
}

}  // namespace

int main(int argc, char **argv) {
  if (argc > 1) vectors(argv[1]);
  // Integers, at every C type the logs pass.
  CHECK(ro("plain text, no args\n"));
  CHECK(ro("%d %i %u %x %X %o"), -42, 17, 4000000000u, 0xbeefu, 0xbeefu, 8u);
  CHECK(ro("%ld %lu %lx"), -123456789L, 4000000000UL, 0xdeadbeefUL);
  CHECK(ro("%lld %llu %llx"), -9000000000000LL, 18000000000000000000ULL, 0x1234567890abcdefULL);
  CHECK(ro("%hhd %hhu %hd %hu"), -1, 300, -2, 70000);
  CHECK(ro("%zu %zd %jd %td"), (size_t)12345, (ptrdiff_t)-5, (intmax_t)-77, (ptrdiff_t)99);
  CHECK(ro("[%5d][%-5d][%05d][%+d][% d][%.3d][%8.3d][%-8.3d|]"), 42, 42, -42, 42, 42, 7, -7, 7);
  CHECK(ro("[%#x][%#X][%#o][%#x][%08x][%02x:%02x:%02x][%.0d]"), 255u, 255u, 8u, 0u, 0xabcu, 1u, 0xa0u, 0xffu, 0);
  CHECK(ro("[%*d][%-*d][%.*d][%*.*d]"), 6, 3, 6, 3, 4, 5, 8, 3, -1);
  CHECK(ro("[%c%c%c][%3c][%-3c]"), 'a', 'b', 'c', 'x', 'y');
  CHECK(ro("100%% done %d%%"), 5);
  // Strings: in the read-only data (an offset), inline, with precision, and null-safe text.
  CHECK(ro("[%s] [%s]"), ro("from flash"), "from the stack");
  char stack[] = "a stack buffer";
  CHECK(ro("[%10s][%-10s][%.5s][%.*s][%12.3s]"), "abc", "abc", stack, 3, stack, ro("precision"));
  const char unterminated[4] = {'w', 'x', 'y', 'z'};
  CHECK(ro("[%.4s]"), unterminated);
  // Floating point: the conversions the logs use (%.1f .. %.3f, %f) and the rest.
  CHECK(ro("%f %.1f %.2f %.3f %.0f"), 3.14159265, 2.25, -0.004, 1234.5678, 2.5);
  CHECK(ro("%f %.2f %.3f"), 0.0, -0.0, 1e-7);
  CHECK(ro("[%8.2f][%-8.2f][%08.2f][%+.1f][% .1f]"), 3.14159, 3.14159, -3.14159, 2.0, 2.0);
  CHECK(ro("%e %.2e %E %.0e %e"), 12345.678, 0.000123456, 6.02214076e23, 5.0, 0.0);
  CHECK(ro("%g %g %g %g %g %g"), 100000.0, 1000000.0, 0.0001, 0.00001, 123.456, 0.5);
  CHECK(ro("%.3g %.10g %#g %#.3g %G"), 3.14159, 1.0 / 3, 1.0, 2.0, 1e-10);
  CHECK(ro("%f %f %F %e"), 1.0 / 0.0, -1.0 / 0.0, 1.0 / 0.0, 0.0 / 0.0 * 0.0 + 1e300 * 1e300);
  CHECK(ro("%.2f %.1f %.3f"), 99.999, 0.95, 1000000.0005);
  CHECK(ro("%.2f %.2f %.1f"), 1e15, 123456789012.25, 1e19);
  CHECK(ro("%5.1f%% rssi=%d mac=%02x:%02x"), 99.5, -61, 0x84u, 0xc7u);
  // A firmware-shaped line.
  CHECK(ro("[net] t=%lu rx=%u tx=%u drop=%u heap=%u/%u rssi=%d ch=%u %s\n"), 12345678UL, 100u, 200u, 0u, 24000u,
        9716u, -58, 6u, ro("ok"));

  // Not deferred: a format outside the read-only data, %n, a wide string, too long.
  {
    uint8_t rec[kMaxRecord];
    char not_ro[] = "%d";
    assert(enc(rec, sizeof rec, not_ro, 1) == 0);
    assert(enc(rec, sizeof rec, ro("%ls"), L"w") == 0);
    std::string big(400, 'x');
    assert(enc(rec, sizeof rec, ro("%s"), big.c_str()) == 0);
    // ... but the same long string in the read-only data is just an offset.
    assert(enc(rec, sizeof rec, ro("%s"), ro(big.c_str())) > 0);
  }

  // Sizes: a status line is a fraction of its text.
  {
    uint8_t rec[kMaxRecord];
    const char *f = ro("[net] t=%lu rx=%u tx=%u drop=%u heap=%u/%u rssi=%d ch=%u\n");
    const size_t n = enc(rec, sizeof rec, f, 12345678UL, 100u, 200u, 0u, 24000u, 9716u, -58, 6u);
    char text[128];
    const int tn = snprintf(text, sizeof text, f, 12345678UL, 100u, 200u, 0u, 24000u, 9716u, -58, 6u);
    printf("status line: %zu B as a record, %d B as text\n", n, tn);
    assert(n * 3 < (size_t)tn);
  }

  // Header, fmt offset, text records, unknown strings.
  {
    uint8_t rec[kMaxRecord];
    const char *f = ro("x=%d\n");
    const size_t n = enc(rec, sizeof rec, f, 5);
    Head h;
    assert(head(rec, n, &h) && h.kind == kKindFmt && h.t_ms == 7);
    assert(fmt_of(rec, n) == (uint32_t)(f - g_ro));
    const char *txt = "raw text\n";
    size_t used = 0;
    const size_t tn = encode_text(rec, sizeof rec, 9, (const uint8_t *)txt, strlen(txt), &used);
    assert(used == strlen(txt) && rendered(rec, tn) == txt && fmt_of(rec, tn) == UINT32_MAX);
    // Text longer than a record: split.
    std::string big(300, 'y');
    encode_text(rec, sizeof rec, 9, (const uint8_t *)big.data(), big.size(), &used);
    assert(used < big.size() && used + kMaxHeader >= kMaxRecord - 4);
    // No strings: the offsets show.
    enc(rec, sizeof rec, f, 5);
    char out[64];
    const size_t k = render(rec, rec[0], nullptr, nullptr, out, sizeof out);
    assert(std::string(out, k).find("<?fmt @") == 0);
    // A truncated record is reported, not overrun.
    assert(!head(rec, rec[0] - 1, &h));
  }

  // The ring keeps whole records, dropping the oldest.
  {
    RecordRing<64> r;
    uint8_t a[20], out[64];
    for (int i = 0; i < 10; i++) {
      memset(a, i, sizeof a);
      a[0] = sizeof a;
      r.push(a, sizeof a);
    }
    assert(r.dropped() == 7 && r.used() == 60);
    for (int i = 7; i < 10; i++) {
      assert(r.pop(out, sizeof out) == 20 && out[1] == i);
    }
    assert(r.pop(out, sizeof out) == 0);
  }

  // zlib's CRC-32.
  assert(crc32("123456789", 9) == 0xCBF43926u);

  if (g_fail) {
    fprintf(stderr, "%d mismatches\n", g_fail);
    return 1;
  }
  printf("ok\n");
  return 0;
}
