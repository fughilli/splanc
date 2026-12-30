// p4_health.h: what a fresh P4 image feeds the OTA health verdict, and the rollback codes.
#include "firmware/player_app/p4_health.h"

#include <string.h>

#include "rr_case.h"

namespace {

bool same(const char *a, const char *b) { return strcmp(a, b) == 0; }

}  // namespace

// firmware-v1.19.0's field failure: the C6 kept the previous front end. The link is up to
// it and it speaks the link protocol, so the image counts as healthy (it used to be
// tls_ready = "runs this image's front end", false here, and every update rolled back).
RR_CASE(a_stale_but_compatible_front_end_is_healthy) {
  const p4h::LinkView stale = {true, true, true, false};
  const p4h::Inputs in = p4h::inputs(true, stale);
  RR_CHECK(in.render_alive);
  RR_CHECK(in.tls_ready);
  RR_CHECK(in.network_required);
  RR_CHECK(in.leased);
}

RR_CASE(the_carried_front_end_is_healthy) {
  const p4h::Inputs in = p4h::inputs(true, {true, true, true, true});
  RR_CHECK(in.render_alive && in.tls_ready && in.network_required && in.leased);
}

// No front end that speaks this protocol (none answered, or another link version): not
// healthy, so a P4 left with no usable C6 still goes back to the previous pair.
RR_CASE(no_compatible_front_end_is_not_healthy) {
  RR_CHECK(!p4h::inputs(true, {false, false, false, false}).tls_ready);
  RR_CHECK(!p4h::inputs(true, {false, false, false, false}).leased);
  RR_CHECK(!p4h::inputs(true, {true, true, false, false}).tls_ready);  // another LK_VERSION
}

// Up but silent (no frame within the link timeout): the network check fails.
RR_CASE(a_silent_front_end_is_not_leased) {
  const p4h::Inputs in = p4h::inputs(true, {true, false, true, true});
  RR_CHECK(in.tls_ready);
  RR_CHECK(!in.leased);
  RR_CHECK(in.network_required);
}

RR_CASE(render_is_passed_through) {
  RR_CHECK(!p4h::inputs(false, {true, true, true, true}).render_alive);
}

// boot.rs first_unmet's names -> the codes stored in NVS and sent in loader_reason.
RR_CASE(rollback_codes_for_the_unmet_check) {
  RR_CHECK(same(p4h::rollback_code("render"), "render"));
  RR_CHECK(same(p4h::rollback_code("tls"), "c6_link"));
  RR_CHECK(same(p4h::rollback_code("network"), "c6_quiet"));
  RR_CHECK(same(p4h::rollback_code(nullptr), "unhealthy"));
  RR_CHECK(same(p4h::rollback_code("something new"), "unhealthy"));
  // Every code fits NVS's value and ota_p4.cpp's 16-byte buffer, and has a text.
  for (const char *c : {"render", "c6_link", "c6_quiet", "unhealthy", "panic", "task_wdt", "int_wdt", "watchdog",
                        "brownout", "reset"}) {
    RR_CHECK(strlen(c) < 16);
    RR_CHECK(strlen(p4h::rollback_text(c)) > 0);
  }
}

// On the boot after a rollback: what the failed image stored wins (it rolled itself back:
// a software reset); otherwise the reset that ended its boot.
RR_CASE(why_rolled_back_prefers_the_stored_reason) {
  RR_CHECK(same(p4h::why_rolled_back("c6_link", p4h::Reset::kSw), "c6_link"));
  RR_CHECK(same(p4h::why_rolled_back("render", p4h::Reset::kPanic), "render"));
}

RR_CASE(why_rolled_back_from_the_reset) {
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kPanic), "panic"));
  RR_CHECK(same(p4h::why_rolled_back(nullptr, p4h::Reset::kTaskWdt), "task_wdt"));
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kIntWdt), "int_wdt"));
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kWdt), "watchdog"));  // the RTC deadline
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kBrownout), "brownout"));
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kPowerOn), "reset"));  // unplugged while pending
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kSw), "reset"));
  RR_CHECK(same(p4h::why_rolled_back("", p4h::Reset::kOther), "reset"));
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "p4_health"); }
