// A capture (incident_ring.h capture(): rate limit, fill, commit), a page read and the
// INCIDENTS reply encoding (incident_devlog.h) allocate
// nothing: malloc / calloc / realloc / operator new are counted by interposing them on the
// host's libc while the code under test runs.
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>

#include "incident_devlog.h"
#include "incident_ring.h"

extern "C" {
void *__libc_malloc(size_t);
void *__libc_calloc(size_t, size_t);
void *__libc_realloc(void *, size_t);
void __libc_free(void *);
}

static int g_allocs = 0;
static bool g_counting = false;

extern "C" void *malloc(size_t n) {
  if (g_counting) g_allocs++;
  return __libc_malloc(n);
}
extern "C" void *calloc(size_t a, size_t b) {
  if (g_counting) g_allocs++;
  return __libc_calloc(a, b);
}
extern "C" void *realloc(void *p, size_t n) {
  if (g_counting) g_allocs++;
  return __libc_realloc(p, n);
}
extern "C" void free(void *p) { __libc_free(p); }
void *operator new(size_t n) {
  if (g_counting) g_allocs++;
  void *p = __libc_malloc(n ? n : 1);
  if (!p) std::abort();
  return p;
}
void *operator new[](size_t n) { return operator new(n); }
void operator delete(void *p) noexcept { __libc_free(p); }
void operator delete[](void *p) noexcept { __libc_free(p); }
void operator delete(void *p, size_t) noexcept { __libc_free(p); }
void operator delete[](void *p, size_t) noexcept { __libc_free(p); }

using namespace lm_incident;

static Store g_store;  // static, like the firmware's (RTC no-init there)

int main() {
  // The interposer works: a deliberate allocation is counted.
  g_counting = true;
  void *probe = malloc(16);
  g_counting = false;
  free(probe);
  if (g_allocs != 1) {
    std::fprintf(stderr, "malloc interposer not active (%d)\n", g_allocs);
    return 1;
  }
  g_allocs = 0;

  Ring ring(&g_store);
  RateLimit rate;
  ring.boot();
  uint8_t page[4 * kRecordSize];
  uint32_t next = 0;
  int captured = 0, encoded = 0;
  static uint8_t reply[1200];

  g_counting = true;
  for (uint32_t t = 0; t < 200000; t += 997) {
    for (uint8_t k = kSessionClose; k <= kLoopStall; k++) {
      captured += capture(ring, rate, k, "noalloc", (int32_t)t, k, t, k == kPanic, [&](Record &r) {
        r.heap_free = 123456;
        r.rssi = -61;
        r.channel = 6;
        put_str(r.task, sizeof r.task, "loopTask");
      });
    }
    ring.read(0, page, sizeof page, &next);
    lm_devlog::Request q;
    q.part = lm_devlog::kPartIncidents;
    q.offset = t % 13;
    encoded += encode_incidents(ring, q, lm_devlog::kMaxBytesWss, reply, sizeof reply) > 0;
  }
  g_counting = false;

  std::printf("captures=%d allocations=%d stored=%u\n", captured, g_allocs, (unsigned)ring.stored());
  if (g_allocs != 0) {
    std::fprintf(stderr, "a capture allocated %d time(s)\n", g_allocs);
    return 1;
  }
  if (captured < 100 || encoded < 100 || ring.stored() != (uint32_t)kSlots) {
    std::fprintf(stderr, "captures did not happen as expected\n");
    return 1;
  }
  return 0;
}
