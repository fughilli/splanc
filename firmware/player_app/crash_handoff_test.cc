// crash_handoff.h: every combination of count, layout, trial and stored Wi-Fi.
#include "firmware/player_app/crash_handoff.h"

#include <assert.h>
#include <stdio.h>

using namespace lm_crash_handoff;

static void all_combinations() {
  for (uint32_t count = 0; count <= 20; count++)
    for (int ota = 0; ota < 2; ota++)
      for (int pending = 0; pending < 2; pending++)
        for (int creds = 0; creds < 2; creds++) {
          Decision want;
          if (count < 3 || !ota || pending)
            want = kNone;
          else if (creds && count >= 9)
            want = kHandoff;
          else
            want = kStayInApp;
          assert(decide(count, ota, pending, creds) == want);
        }
  assert(decide(0xffffffffu, true, false, true) == kHandoff);  // a saturated counter
  assert(decide(0xffffffffu, true, false, false) == kStayInApp);
}

// A lamp with Wi-Fi: crashes 1-8 stay in the app, the 9th hands over.
static void wifi_stored_ninth_hands_over() {
  for (uint32_t n = 1; n <= 8; n++) assert(decide(n, true, false, true) != kHandoff);
  assert(decide(9, true, false, true) == kHandoff);
}

// Never had Wi-Fi: no number of crashes hands over.
static void no_wifi_never() {
  for (uint32_t n = 1; n <= 1000; n++) assert(decide(n, true, false, false) != kHandoff);
}

// Legacy layout and a fresh install on trial: nothing to decide, as before.
static void legacy_and_trial_unchanged() {
  for (uint32_t n = 0; n <= 20; n++)
    for (int c = 0; c < 2; c++) {
      assert(decide(n, false, false, c) == kNone);
      assert(decide(n, true, true, c) == kNone);
    }
}

int main() {
  all_combinations();
  wifi_stored_ninth_hands_over();
  no_wifi_never();
  legacy_and_trial_unchanged();
  printf("crash_handoff_test: ok\n");
  return 0;
}
