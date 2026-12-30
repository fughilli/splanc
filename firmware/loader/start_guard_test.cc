#undef NDEBUG
#include "firmware/loader/loader_led_core.h"
#include "firmware/loader/loader_marker.h"
#include "firmware/loader/start_guard_core.h"

#include <cassert>
#include <cstdio>
#include <cstring>

using namespace lm_loader;

int main() {
  Kept k;
  memset(&k, 0xA5, sizeof k);  // a power cut: garbage
  for (uint32_t n = 1; n <= kTries; n++) {
    assert(count_start(k, false) == n);
    assert(decide(n, true) == Start::kAll && decide(n, false) == Start::kAll);
  }
  // Crashing or hanging every time, with an app: the app.
  assert(count_start(k, false) == kTries + 1 && decide(kTries + 1, true) == Start::kAppFirst);
  // The app could not be selected (or isn't intact): each way in alone, then both again.
  int wifi = 0, ble = 0, both = 0;
  for (uint32_t n = kTries + 1; n <= kTries * 10; n++) {
    const Start s = decide(n, false);
    assert(s != Start::kAppFirst);
    wifi += s == Start::kNoBle, ble += s == Start::kNoWifi, both += s == Start::kAll;
    // Never more than two rounds without either way in.
    assert(decide(n, false) != decide(n + 2 * kTries, false));
  }
  assert(wifi == 9 && ble == 9 && both == 9);
  // A start that worked ends the row, and so does a power cut at any moment (bits left over).
  start_worked(k);
  assert(count_start(k, false) == 1);
  count_start(k, false);
  for (int bit = 0; bit < (int)sizeof k * 8; bit++) {
    Kept c = k;
    reinterpret_cast<uint8_t *>(&c)[bit / 8] ^= (uint8_t)(1u << (bit % 8));
    assert(count_start(c, false) == 1);
  }
  // Quick power cycles, with RTC memory that outlives them: always the first start.
  set_starts(k, 0);
  for (int i = 0; i < 20; i++) assert(count_start(k, true) == 1);
  // ... and a crash after one still counts on.
  assert(count_start(k, false) == 2);
  // Never wraps around to a "first" start.
  set_starts(k, kMaxStarts);
  assert(count_start(k, false) == kMaxStarts && count_start(k, false) == kMaxStarts);
  // The LED: only without an app, only in a first start, only on a pin that is stored and allowed.
  const LedInputs led = {false, 1, true, 4, lm_board::Board::kDefault};
  assert(led_pin(led) == 4);
  LedInputs l = led;
  l.app_intact = true;
  assert(led_pin(l) == -1);
  for (uint32_t n = 0; n < 20; n++) {
    l = led, l.start = n;
    assert((led_pin(l) == 4) == (n == 1));
  }
  l = led, l.stored = false;
  assert(led_pin(l) == -1);
  for (int pin = -2; pin < 64; pin++) {
    l = led, l.pin = pin;
    const bool ok = pin >= 0 && pin < 24 && pin != 12 && pin != 13;
    assert(led_pin(l) == (ok ? pin : -1));
    l.board = lm_board::Board::kXiaoC6;
    assert(led_pin(l) == (ok && pin != 3 && pin != 14 ? pin : -1));
  }
  assert(led_level(false, 0) == kLedLevel && led_level(false, 1500) == 0 && led_level(true, 1500) == kLedLevel);
  // The marker: the version as ota_parse_version has it, and nothing read from a loader
  // without one (erased flash, zeros, the image's own bytes).
  static_assert(version_number("1.20.0") == 1020000 && version_number("v1.20.3-41-gabc1234") == 1020003 &&
                version_number("0.0.0-dev") == 1);
  uint8_t raw[sizeof(Marker)];
  Marker m;
  for (int v = 0; v < 256; v++) {
    memset(raw, v, sizeof raw);
    assert(!read_marker(raw, sizeof raw, &m));
  }
  const Marker w = {kMarkerMagic, kMarkerFormat, 3, 0, 1020000, kFeatureBle, 0};
  memcpy(raw, &w, sizeof raw);
  assert(!read_marker(raw, sizeof raw - 1, &m));
  assert(read_marker(raw, sizeof raw, &m) && m.board == 3 && m.version == 1020000 && m.features == kFeatureBle);
  std::puts("start_guard_test: ok");
}
