// The kiosk lock's answer, as the transports act on it: kiosk_gate.h.
#include "firmware/player_app/kiosk_gate.h"

#include <cstdio>
#include <cstdlib>
#include <initializer_list>

#define CHECK(c) \
  do { \
    if (!(c)) { \
      std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); \
      std::exit(1); \
    } \
  } while (0)

int main() {
  using lm_kiosk::decide;
  CHECK(decide(0, false).handle && decide(0, true).handle);
  CHECK(!decide(57, false).handle && decide(57, false).reply == 57);
  for (int32_t no_room : {-1, -2, -100}) {
    CHECK(!decide(no_room, false).handle);
    CHECK(decide(no_room, false).reply == 0);
  }
  // The way out of an old mesh doesn't depend on whether the refusal it replaces fitted.
  CHECK(decide(57, true).handle && decide(-2, true).handle);
  std::printf("ok\n");
}
