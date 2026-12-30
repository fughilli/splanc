// An image without the vendor's access point code refuses that mode before the driver sees
// it, with an error and a log line (wifi_trim.cpp, #2021).
#include "wifi_trim_mode.h"

#include <cassert>
#include <cstdio>

int main() {
  constexpr int kVendorOk = 0, kRefused = 0x106;
  for (int mode = -1; mode <= 8; mode++) {
    int vendor_got = -99, refused_got = -99;
    const int r = lm_wifi_trim::set_mode(
        mode, [&](int m) { vendor_got = m; return kVendorOk; },
        [&](int m) { refused_got = m; return kRefused; });
    const bool station_or_off = mode == 0 || mode == 1;
    assert(r == (station_or_off ? kVendorOk : kRefused));
    assert(vendor_got == (station_or_off ? mode : -99));
    assert(refused_got == (station_or_off ? -99 : mode));
  }
  puts("ok");
  return 0;
}
