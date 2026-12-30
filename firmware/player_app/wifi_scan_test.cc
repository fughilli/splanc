// Host unit tests for the netstack's in-place WiFi recovery (wifi_scan.h): when a
// background scan is wanted, its 5 s -> 60 s backoff (forever, never a reboot), the
// non-blocking channel sweep, and the beacon / probe-response codecs it relies on.
#include "firmware/player_app/wifi_scan.h"

#include <cassert>
#include <cstring>
#include <vector>

#include "rr_case.h"

using lm_wifi_scan::ChannelHop;
using lm_wifi_scan::ScanSchedule;

static void test_a_hint_skips_the_gap_and_keeps_the_backoff() {
  ScanSchedule s;
  s.hurry(100);  // no need for a scan: no scan
  assert(!s.due(true, 1000));
  s.hurry(1200);
  assert(s.due(true, 1200));
  s.on_scan_done(3000);
  s.on_scan_done(3000, 60000);
  s.hurry(4000);
  assert(s.due(true, 4000));
  assert(s.attempt() == 2);
  s.hurry(5000);  // already due
  assert(s.next_ms() == 4000);
}

static void test_backoff_is_capped_and_unbounded() {
  assert(lm_wifi_scan::scan_delay_ms(0) == 5000);
  assert(lm_wifi_scan::scan_delay_ms(1) == 10000);
  assert(lm_wifi_scan::scan_delay_ms(2) == 20000);
  assert(lm_wifi_scan::scan_delay_ms(3) == 40000);
  assert(lm_wifi_scan::scan_delay_ms(4) == lm_wifi_scan::kScanMaxMs);
  assert(lm_wifi_scan::scan_delay_ms(1000000) == lm_wifi_scan::kScanMaxMs);
}

static void test_scan_wanted_only_while_the_join_cannot_progress() {
  using lm_wifi_scan::kStaleJoinMs;
  using lm_wifi_scan::scan_wanted;
  // The PixieLamp case: stored creds, SSID not in the boot scan, authenticating.
  assert(scan_wanted(true, true, false, false, 0));
  // A latched AP that stopped answering (moved channel / gone) after kStaleJoinMs.
  assert(!scan_wanted(true, true, false, true, kStaleJoinMs - 1));
  assert(scan_wanted(true, true, false, true, kStaleJoinMs));
  // Never without creds, past AUTH (assoc / 4-way / DHCP in progress), or leased.
  assert(!scan_wanted(false, true, false, false, 0));
  assert(!scan_wanted(true, false, false, false, 0));
  assert(!scan_wanted(true, true, true, false, 0));
}

static void test_schedule_backs_off_and_never_gives_up() {
  ScanSchedule s;
  uint32_t t = 1000;
  assert(!s.due(true, t));  // the need just appeared: wait the first gap
  assert(!s.due(true, t + 4999));
  assert(s.due(true, t + 5000));
  // Each fruitless scan waits one step longer: 10, 20, 40, then 60 s forever.
  uint32_t now = t + 5000 + 1600;  // a sweep takes ~1.6 s
  const uint32_t gaps[] = {10000, 20000, 40000, 60000, 60000, 60000, 60000};
  for (uint32_t g : gaps) {
    s.on_scan_done(now);
    assert(!s.due(true, now + g - 1));
    assert(s.due(true, now + g));
    now += g + 1600;
  }
  // An hour of an absent AP: still scanning every minute (no attempt budget).
  for (int i = 0; i < 60; i++) {
    s.on_scan_done(now);
    assert(s.due(true, now + 60000));
    now += 61600;
  }
  assert(s.attempt() > 60);
  // The need goes away (a lease): the backoff resets for the next outage.
  assert(!s.due(false, now));
  assert(s.attempt() == 0);
  assert(!s.due(true, now));
  assert(s.due(true, now + 5000));
}

static void test_schedule_is_wrap_safe() {
  ScanSchedule s;
  uint32_t t = 0xFFFFF000u;
  assert(!s.due(true, t));
  assert(s.due(true, t + 5000));  // wraps past 0
}

static void test_hop_sweeps_every_channel_without_blocking() {
  ChannelHop h;
  uint8_t ch = 0;
  assert(h.step(0, &ch) == ChannelHop::Step::kIdle);
  h.start();
  uint32_t now = 100;
  std::vector<uint8_t> tuned;
  for (int guard = 0; guard < 10000; guard++, now += 10) {
    ChannelHop::Step st = h.step(now, &ch);
    if (st == ChannelHop::Step::kTune) tuned.push_back(ch);
    if (st == ChannelHop::Step::kDone) break;
  }
  assert(!h.active() && !h.found());
  assert(tuned.size() == 13);
  for (size_t i = 0; i < tuned.size(); i++) assert(tuned[i] == i + 1);
  // ~13 x the dwell in total, in 10 ms steps: each step returned at once.
  assert(now - 100 >= 13 * lm_wifi_scan::kScanDwellMs);
  assert(now - 100 <= 13 * (lm_wifi_scan::kScanDwellMs + 10) + 10);
}

static void test_hop_stops_on_a_match_and_can_be_cancelled() {
  ChannelHop h;
  uint8_t ch = 0;
  h.start();
  assert(h.step(0, &ch) == ChannelHop::Step::kTune && ch == 1);
  assert(h.step(50, &ch) == ChannelHop::Step::kListen);
  assert(h.step(120, &ch) == ChannelHop::Step::kTune && ch == 2);
  const uint8_t b[6] = {1, 2, 3, 4, 5, 6};
  h.on_match(b, 6);
  const uint8_t other[6] = {9, 9, 9, 9, 9, 9};
  h.on_match(other, 11);  // the first match is kept
  assert(h.step(130, &ch) == ChannelHop::Step::kDone);
  assert(h.found() && h.found_chan() == 6 && memcmp(h.found_bssid(), b, 6) == 0);
  // New credentials mid-sweep cancel it.
  h.start();
  assert(h.step(0, &ch) == ChannelHop::Step::kTune);
  h.cancel();
  assert(!h.active() && h.step(10, &ch) == ChannelHop::Step::kIdle);
}

// A beacon for `ssid` from `bssid` with an optional DS Parameter Set channel.
static std::vector<uint8_t> beacon(uint8_t fc, const char *ssid, const uint8_t bssid[6], int ds) {
  std::vector<uint8_t> f(24 + 12, 0);
  f[0] = fc;
  memset(&f[4], 0xff, 6);
  memcpy(&f[10], bssid, 6);
  memcpy(&f[16], bssid, 6);
  size_t sl = strlen(ssid);
  f.push_back(0x00);
  f.push_back((uint8_t)sl);
  for (size_t i = 0; i < sl; i++) f.push_back((uint8_t)ssid[i]);
  const uint8_t rates[] = {0x01, 0x04, 0x82, 0x84, 0x8b, 0x96};
  f.insert(f.end(), rates, rates + sizeof rates);
  if (ds >= 0) {
    f.push_back(0x03);
    f.push_back(0x01);
    f.push_back((uint8_t)ds);
  }
  return f;
}

static void test_bss_for_ssid_parses_beacons_and_probe_responses() {
  const uint8_t ap[6] = {0x3c, 0x52, 0xa1, 0xfe, 0x39, 0xd2};
  uint8_t bssid[6] = {0}, chan = 0;
  auto b = beacon(0x80, "BigVibes", ap, 6);
  assert(lm_wifi_scan::bss_for_ssid(b.data(), b.size(), "BigVibes", 4, bssid, &chan));
  assert(memcmp(bssid, ap, 6) == 0 && chan == 6);  // the DS channel wins over rx_chan
  auto pr = beacon(0x50, "BigVibes", ap, -1);  // a probe response without DS: rx_chan
  assert(lm_wifi_scan::bss_for_ssid(pr.data(), pr.size(), "BigVibes", 11, bssid, &chan));
  assert(chan == 11);
  // Another SSID, a prefix, a longer name, a hidden (empty) SSID: no match.
  auto o = beacon(0x80, "CoolerKids", ap, 4);
  assert(!lm_wifi_scan::bss_for_ssid(o.data(), o.size(), "BigVibes", 4, bssid, &chan));
  auto pre = beacon(0x80, "BigVibes_5G", ap, 4);
  assert(!lm_wifi_scan::bss_for_ssid(pre.data(), pre.size(), "BigVibes", 4, bssid, &chan));
  auto hid = beacon(0x80, "", ap, 4);
  assert(!lm_wifi_scan::bss_for_ssid(hid.data(), hid.size(), "BigVibes", 4, bssid, &chan));
  // Not a beacon / probe response (an auth frame), or truncated: no match, no overread.
  auto au = beacon(0xb0, "BigVibes", ap, 6);
  assert(!lm_wifi_scan::bss_for_ssid(au.data(), au.size(), "BigVibes", 6, bssid, &chan));
  for (size_t cut = 0; cut < b.size(); cut++) {
    std::vector<uint8_t> t(b.begin(), b.begin() + cut);
    bool m = lm_wifi_scan::bss_for_ssid(t.data(), t.size(), "BigVibes", 6, bssid, &chan);
    assert(!m || cut >= 36 + 2 + 8);  // only once the whole SSID element is present
  }
  assert(!lm_wifi_scan::bss_for_ssid(nullptr, 100, "BigVibes", 6, bssid, &chan));
  assert(!lm_wifi_scan::bss_for_ssid(b.data(), b.size(), "", 6, bssid, &chan));
}

// Real frames from the HITL rig-4 AP (RTL8851BU, hostapd via NetworkManager), captured by
// the C6 during a background sweep: a probe response (324 B) and a beacon (280 B). Both
// end in zero bytes past the last element (a WPS vendor element). Every sweep missed this
// AP: the trailing 00 00 was read as a second, empty SSID element.
static void test_bss_for_ssid_ignores_trailing_zero_padding() {
  static const uint8_t probe_resp[] = {
      0x50, 0x00, 0x40, 0x01, 0xa0, 0xf2, 0x62, 0x87, 0x71, 0x88, 0x90, 0xde, 0x80, 0xdf, 0xc9, 0x37,
      0x90, 0xde, 0x80, 0xdf, 0xc9, 0x37, 0xf0, 0xae, 0x68, 0x97, 0x9d, 0xb8, 0x01, 0x00, 0x00, 0x00,
      0x64, 0x00, 0x11, 0x04, 0x00, 0x0a, 0x68, 0x69, 0x74, 0x6c, 0x2d, 0x72, 0x69, 0x67, 0x2d, 0x34,
      0x01, 0x08, 0x82, 0x84, 0x8b, 0x96, 0x0c, 0x12, 0x18, 0x24, 0x03, 0x01, 0x06, 0x2a, 0x01, 0x04,
      0x32, 0x04, 0x30, 0x48, 0x60, 0x6c, 0x30, 0x1c, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00,
      0x00, 0x0f, 0xac, 0x04, 0x03, 0x00, 0x00, 0x0f, 0xac, 0x02, 0x00, 0x0f, 0xac, 0x06, 0x00, 0x0f,
      0xac, 0x08, 0x8c, 0x00, 0x3b, 0x02, 0x51, 0x00, 0x2d, 0x1a, 0xec, 0x09, 0x03, 0xff, 0x00, 0x00,
      0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x96, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x3d, 0x16, 0x06, 0x00, 0x13, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x7f, 0x08, 0x04, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0xf4, 0x01, 0x20, 0xff, 0x16, 0x23, 0x01, 0x00, 0x0a, 0x12,
      0x60, 0x00, 0x02, 0x70, 0x1e, 0x58, 0x0c, 0xc0, 0x27, 0x0e, 0x91, 0xb9, 0x00, 0xfe, 0xff, 0xfe,
      0xff, 0xff, 0x07, 0x24, 0xf0, 0x3f, 0x00, 0x8d, 0xfc, 0xff, 0xdd, 0x18, 0x00, 0x50, 0xf2, 0x02,
      0x01, 0x01, 0x01, 0x00, 0x03, 0xa4, 0x00, 0x00, 0x27, 0xa4, 0x00, 0x00, 0x42, 0x43, 0x5e, 0x00,
      0x62, 0x32, 0x2f, 0x00, 0xdd, 0x5c, 0x00, 0x50, 0xf2, 0x04, 0x10, 0x4a, 0x00, 0x01, 0x10, 0x10,
      0x44, 0x00, 0x01, 0x02, 0x10, 0x3b, 0x00, 0x01, 0x03, 0x10, 0x47, 0x00, 0x10, 0x2d, 0xea, 0xe6,
      0x52, 0xf7, 0xd4, 0x50, 0x77, 0xb1, 0x9d, 0x97, 0x10, 0xf8, 0x2a, 0x05, 0x49, 0x10, 0x21, 0x00,
      0x01, 0x20, 0x10, 0x23, 0x00, 0x01, 0x20, 0x10, 0x24, 0x00, 0x01, 0x20, 0x10, 0x42, 0x00, 0x01,
      0x20, 0x10, 0x54, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x11, 0x00,
      0x01, 0x20, 0x10, 0x08, 0x00, 0x02, 0x31, 0x08, 0x10, 0x49, 0x00, 0x06, 0x00, 0x37, 0x2a, 0x00,
      0x01, 0x20, 0x00, 0x00,
  };
  static const uint8_t bcn[] = {
      0x80, 0x00, 0x40, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x90, 0xde, 0x80, 0xdf, 0xc9, 0x37,
      0x90, 0xde, 0x80, 0xdf, 0xc9, 0x37, 0x00, 0xaf, 0xf5, 0x01, 0xa0, 0xb8, 0x01, 0x00, 0x00, 0x00,
      0x64, 0x00, 0x11, 0x04, 0x00, 0x0a, 0x68, 0x69, 0x74, 0x6c, 0x2d, 0x72, 0x69, 0x67, 0x2d, 0x34,
      0x01, 0x08, 0x82, 0x84, 0x8b, 0x96, 0x0c, 0x12, 0x18, 0x24, 0x03, 0x01, 0x06, 0x05, 0x04, 0x00,
      0x02, 0x00, 0x00, 0x2a, 0x01, 0x04, 0x32, 0x04, 0x30, 0x48, 0x60, 0x6c, 0x30, 0x1c, 0x01, 0x00,
      0x00, 0x0f, 0xac, 0x04, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x03, 0x00, 0x00, 0x0f, 0xac, 0x02,
      0x00, 0x0f, 0xac, 0x06, 0x00, 0x0f, 0xac, 0x08, 0x8c, 0x00, 0x3b, 0x02, 0x51, 0x00, 0x2d, 0x1a,
      0xec, 0x09, 0x03, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x96, 0x00, 0x01,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3d, 0x16, 0x06, 0x00, 0x13, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x7f, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0xf4, 0x01, 0x20, 0xff,
      0x16, 0x23, 0x01, 0x00, 0x0a, 0x12, 0x60, 0x00, 0x02, 0x70, 0x1e, 0x58, 0x0c, 0xc0, 0x27, 0x0e,
      0x91, 0xb9, 0x00, 0xfe, 0xff, 0xfe, 0xff, 0xff, 0x07, 0x24, 0xf0, 0x3f, 0x00, 0x8d, 0xfc, 0xff,
      0xdd, 0x18, 0x00, 0x50, 0xf2, 0x02, 0x01, 0x01, 0x01, 0x00, 0x03, 0xa4, 0x00, 0x00, 0x27, 0xa4,
      0x00, 0x00, 0x42, 0x43, 0x5e, 0x00, 0x62, 0x32, 0x2f, 0x00, 0xdd, 0x29, 0x00, 0x50, 0xf2, 0x04,
      0x10, 0x4a, 0x00, 0x01, 0x10, 0x10, 0x44, 0x00, 0x01, 0x02, 0x10, 0x49, 0x00, 0x06, 0x00, 0x37,
      0x2a, 0x00, 0x01, 0x20, 0x10, 0x11, 0x00, 0x01, 0x20, 0x10, 0x54, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  };
  const uint8_t ap[6] = {0x90, 0xde, 0x80, 0xdf, 0xc9, 0x37};
  uint8_t bssid[6] = {0}, chan = 0;
  assert(sizeof probe_resp == 324 && sizeof bcn == 280);
  assert(lm_wifi_scan::bss_for_ssid(probe_resp, sizeof probe_resp, "hitl-rig-4", 5, bssid, &chan));
  assert(memcmp(bssid, ap, 6) == 0 && chan == 6);  // heard on ch5 (leakage); DS says 6
  memset(bssid, 0, 6);
  chan = 0;
  assert(lm_wifi_scan::bss_for_ssid(bcn, sizeof bcn, "hitl-rig-4", 6, bssid, &chan));
  assert(memcmp(bssid, ap, 6) == 0 && chan == 6);
  assert(!lm_wifi_scan::bss_for_ssid(bcn, sizeof bcn, "hitl-rig-5", 6, bssid, &chan));
  // The synthetic shape too: a beacon with zero bytes appended still matches; one whose
  // FIRST SSID element is another network's never does, whatever follows.
  const uint8_t ap2[6] = {0x3c, 0x52, 0xa1, 0xfe, 0x39, 0xd2};
  for (int pad = 1; pad <= 4; pad++) {
    auto b = beacon(0x80, "BigVibes", ap2, 6);
    b.insert(b.end(), (size_t)pad, 0x00);
    assert(lm_wifi_scan::bss_for_ssid(b.data(), b.size(), "BigVibes", 4, bssid, &chan));
    auto o = beacon(0x80, "CoolerKids", ap2, 6);
    const uint8_t again[] = {0x00, 0x08, 'B', 'i', 'g', 'V', 'i', 'b', 'e', 's'};
    o.insert(o.end(), again, again + sizeof again);
    assert(!lm_wifi_scan::bss_for_ssid(o.data(), o.size(), "BigVibes", 4, bssid, &chan));
  }
}

static void test_probe_request_round_trips_through_the_parser_shape() {
  const uint8_t mac[6] = {0x8c, 0xfd, 0x49, 0x10, 0x3a, 0x84};
  uint8_t f[80];
  size_t n = lm_wifi_scan::build_probe_req(f, sizeof f, mac, "BigVibes", 0x1230);
  assert(n == 24 + 2 + 8 + 10);
  assert(f[0] == 0x40 && f[1] == 0x00);
  for (int i = 0; i < 6; i++) assert(f[4 + i] == 0xff && f[16 + i] == 0xff);
  assert(memcmp(f + 10, mac, 6) == 0);
  assert(f[22] == 0x30 && f[23] == 0x12);
  assert(f[24] == 0x00 && f[25] == 8 && memcmp(f + 26, "BigVibes", 8) == 0);
  assert(f[34] == 0x01 && f[35] == 0x08);
  // Too small a buffer, or an over-long SSID: refused, nothing written past cap.
  assert(lm_wifi_scan::build_probe_req(f, 40, mac, "BigVibes", 0) == 0);
  assert(lm_wifi_scan::build_probe_req(f, sizeof f, mac, "33-octets-ssid-is-one-too-long-xx", 0) ==
         0);
  // Wildcard (empty) SSID still builds.
  assert(lm_wifi_scan::build_probe_req(f, sizeof f, mac, "", 0) == 24 + 2 + 10);
}

static void test_policy_delays() {
  using lm_wifi_scan::Policy;
  using lm_wifi_scan::policy_delay_ms;
  Policy p;  // auto, cap 60, decay off (opt-in)
  bool dec = true;
  // The default never decays: a year unseen still scans at the cap.
  assert(policy_delay_ms(p, 9, 365u * 24 * 3600, &dec) == 60000 && !dec);
  p.decay_h = 24;  // opted in: 24 h -> 900 s
  assert(policy_delay_ms(p, 0, 0, &dec) == 5000 && !dec);
  assert(policy_delay_ms(p, 3, 0) == 40000);
  assert(policy_delay_ms(p, 4, 0) == 60000 && policy_delay_ms(p, 400, 0) == 60000);
  p.cap_s = 300;  // a configurable cap
  assert(policy_delay_ms(p, 5, 0) == 160000 && policy_delay_ms(p, 6, 0) == 300000);
  p.cap_s = 60;
  // A day without ever seeing the network: sparse, and reported as decayed.
  assert(policy_delay_ms(p, 9, 24 * 3600 - 1, &dec) == 60000 && !dec);
  assert(policy_delay_ms(p, 9, 24 * 3600, &dec) == 900000 && dec);
  assert(policy_delay_ms(p, 0, 48 * 3600) == 900000);
  p.decay_h = 0;  // decay off
  assert(policy_delay_ms(p, 9, 1000000, &dec) == 60000 && !dec);
  // fixed: first after 5 s, then the period, no backoff and no decay.
  Policy f;
  f.mode = lm_wifi_scan::kModeFixed;
  f.interval_s = 30;
  assert(policy_delay_ms(f, 0, 0) == 5000);
  assert(policy_delay_ms(f, 1, 0) == 30000 && policy_delay_ms(f, 50, 1u << 30) == 30000);
  // manual (inside a join window): the auto backoff without decay; offline: never.
  Policy m;
  m.mode = lm_wifi_scan::kModeManual;
  assert(policy_delay_ms(m, 2, 1u << 30, &dec) == 20000 && !dec);
  Policy o;
  o.mode = lm_wifi_scan::kModeOffline;
  assert(policy_delay_ms(o, 0, 0) == 0xFFFFFFFFu);
}

static void test_kick_scans_now_and_restarts_the_backoff() {
  ScanSchedule s;
  uint32_t t = 1000;
  assert(!s.due(true, t));
  s.on_scan_done(t + 5000);
  s.on_scan_done(t + 20000);
  assert(s.attempt() == 2);
  s.kick(t + 21000);
  assert(s.due(true, t + 21000) && s.attempt() == 0);
  // A custom gap from the policy.
  s.on_scan_done(t + 22000, 30000);
  assert(!s.due(true, t + 51999) && s.due(true, t + 52000));
  // A custom first gap.
  ScanSchedule f;
  assert(!f.due(true, 0, 30000) && !f.due(true, 29999, 30000) && f.due(true, 30000, 30000));
}

static void test_improv_reports_an_ssid_no_sweep_finds() {
  using R = lm_wifi_scan::ImprovScanReport;
  R r;
  const uint32_t t0 = 1000;
  r.on_fresh_join(t0);
  assert(!r.take_retry(t0));  // the fresh sweep is running
  uint32_t t = t0 + 1600;
  assert(r.on_sweep_done(false, t) == R::Action::kNone);
  // Retries wait the gap (a slow hotspot beacon), one at a time.
  assert(!r.take_retry(t + lm_wifi_scan::kImprovRescanGapMs - 1));
  assert(r.take_retry(t + lm_wifi_scan::kImprovRescanGapMs));
  assert(!r.take_retry(t + lm_wifi_scan::kImprovRescanGapMs + 10));  // already sweeping
  t += lm_wifi_scan::kImprovRescanGapMs + 1600;
  // Sweep after sweep misses, but nothing is reported before the time floor.
  uint32_t sweeps = 1;
  R::Action a = R::Action::kNone;
  while (true) {
    a = r.on_sweep_done(false, t);
    sweeps++;
    if (a != R::Action::kNone) break;
    assert(r.armed());
    assert(t - t0 < lm_wifi_scan::kImprovReportMs);  // only the floor holds it back
    t += lm_wifi_scan::kImprovRescanGapMs;
    assert(r.take_retry(t));
    t += 1600;
  }
  assert(a == R::Action::kReportNotFound);
  assert(sweeps >= lm_wifi_scan::kImprovSweeps);
  assert(t - t0 >= lm_wifi_scan::kImprovReportMs);
  // ... and well inside the app's 45 s join timeout (web/src/net/improv.ts).
  assert(t - t0 <= 40000);
  assert(r.reported() && !r.armed());
  // Reported once; later background sweeps report nothing more and retry nothing.
  assert(r.on_sweep_done(false, t + 60000) == R::Action::kNone);
  assert(!r.take_retry(t + 60000));
  // The AP shows up later and the board leases: the error is cleared, once.
  assert(r.take_clear_on_lease());
  assert(!r.take_clear_on_lease());
}

static void test_improv_slow_gap_reports_after_three_sweeps_past_the_floor() {
  // A central waiting on an SSID with nothing to auth to: three sweeps, 13 s apart, and
  // the third (ending just past the 30 s floor) reports — sooner than the 8-sweep cadence.
  using R = lm_wifi_scan::ImprovScanReport;
  const uint32_t gap = lm_wifi_scan::kImprovRescanSlowGapMs, sweep = 1560;
  R r;
  const uint32_t t0 = 5000;
  r.on_fresh_join(t0);
  uint32_t t = t0 + sweep;
  assert(r.on_sweep_done(false, t) == R::Action::kNone);
  assert(!r.take_retry(t + gap - 1, gap));
  assert(r.take_retry(t + gap, gap));
  t += gap + sweep;
  assert(r.on_sweep_done(false, t) == R::Action::kNone);
  assert(r.take_retry(t + gap, gap));
  t += gap + sweep;
  assert(r.on_sweep_done(false, t) == R::Action::kReportNotFound);
  assert(r.misses() == lm_wifi_scan::kImprovSweeps);
  assert(t - t0 >= lm_wifi_scan::kImprovReportMs && t - t0 <= 31000);
}

static void test_improv_three_quick_misses_are_not_enough() {
  // The iOS-bench regression: three sweeps missed the AP inside ~8 s (coex with the
  // phone's BLE link) and the app got UNABLE_TO_CONNECT for a network that was there.
  using R = lm_wifi_scan::ImprovScanReport;
  R r;
  r.on_fresh_join(21604);
  assert(r.on_sweep_done(false, 23164) == R::Action::kNone);
  assert(r.take_retry(26164));
  assert(r.on_sweep_done(false, 27724) == R::Action::kNone);
  assert(r.on_sweep_done(false, 29728) == R::Action::kNone);  // a background sweep
  assert(r.armed() && !r.reported() && r.misses() == 3);
  // The AP answers the auth sent toward the latched BSSID between sweeps: it is there.
  r.on_ap_answered();
  assert(!r.armed() && !r.take_retry(40000));
  assert(r.on_sweep_done(false, 60000) == R::Action::kNone && !r.reported());
}

static void test_improv_found_or_cancelled_never_reports() {
  using R = lm_wifi_scan::ImprovScanReport;
  R r;
  r.on_fresh_join(0);
  assert(r.on_sweep_done(true, 1000) == R::Action::kNone);  // first sweep found it
  assert(!r.armed() && !r.take_retry(100000) && !r.take_clear_on_lease());
  r.on_fresh_join(0);
  assert(r.on_sweep_done(false, 1000) == R::Action::kNone);
  assert(r.take_retry(1000 + lm_wifi_scan::kImprovRescanGapMs));
  assert(r.on_sweep_done(true, 6000) == R::Action::kNone);  // a retry found the hotspot
  assert(!r.reported());
  r.on_fresh_join(0);
  r.cancel();  // a wired PROV replaced the creds
  assert(r.on_sweep_done(false, 1000) == R::Action::kNone && !r.take_retry(99999));
  // A new fresh join re-arms (and forgets an earlier report).
  r.on_fresh_join(0);
  assert(!r.reported() && r.armed());
}

static void test_improv_background_sweeps_count_as_misses() {
  // The background schedule's own sweeps (not just the retries) count, so once the
  // time floor has passed the report comes after kImprovSweeps sweeps however they
  // were started.
  using R = lm_wifi_scan::ImprovScanReport;
  R r;
  r.on_fresh_join(1000);
  R::Action a = R::Action::kNone;
  uint32_t t = 1000 + lm_wifi_scan::kImprovReportMs;
  for (uint32_t i = 0; i < lm_wifi_scan::kImprovSweeps; i++) a = r.on_sweep_done(false, t + i);
  assert(a == R::Action::kReportNotFound);
}

static void test_improv_report_floor_is_wrap_safe() {
  using R = lm_wifi_scan::ImprovScanReport;
  R r;
  const uint32_t t0 = 0xFFFFF000u;  // millis() about to wrap
  r.on_fresh_join(t0);
  for (uint32_t i = 1; i <= lm_wifi_scan::kImprovSweeps; i++)
    assert(r.on_sweep_done(false, t0 + i * 2000) == R::Action::kNone);
  assert(r.on_sweep_done(false, t0 + lm_wifi_scan::kImprovReportMs) ==
         R::Action::kReportNotFound);
}

static void test_boot_scan_miss_sweeps_at_once() {
  using lm_wifi_scan::first_scan_gap_ms;
  using lm_wifi_scan::kScanFirstMs;
  // A missed boot scan sweeps at once; any other need keeps the policy's first gap.
  assert(first_scan_gap_ms(kScanFirstMs, true) == 0);
  assert(first_scan_gap_ms(kScanFirstMs, false) == kScanFirstMs);
  assert(first_scan_gap_ms(600000, false) == 600000);
  // offline (never) stays never, missed or not.
  assert(first_scan_gap_ms(0xFFFFFFFFu, true) == 0xFFFFFFFFu);
  // Through the schedule: the need appears at the miss (t=4265 on c6-003f08) and the
  // sweep is due right then, not at t=9265; after it, the backoff is the usual one.
  ScanSchedule s;
  assert(s.due(true, 4265, first_scan_gap_ms(kScanFirstMs, true)));
  s.on_scan_done(5800);
  assert(!s.due(true, 5801, first_scan_gap_ms(kScanFirstMs, false)));
  assert(s.due(true, 5800 + lm_wifi_scan::scan_delay_ms(1), kScanFirstMs));
}

static void test_mesh_search_waits_for_the_router() {
  using lm_wifi_scan::kMeshSearchAfterS;
  using lm_wifi_scan::mesh_search_wanted;
  // No network to join: at once. Not while an Improv client waits for its join.
  assert(mesh_search_wanted(false, true, false, false, 0));
  assert(!mesh_search_wanted(false, true, false, true, 0));
  // The router is missing: only after kMeshSearchAfterS, and only while no sweep sees it.
  assert(!mesh_search_wanted(true, true, false, false, kMeshSearchAfterS - 1));
  assert(mesh_search_wanted(true, true, false, false, kMeshSearchAfterS));
  assert(!mesh_search_wanted(true, true, true, false, 86400));
  assert(!mesh_search_wanted(true, true, false, true, 86400));
  // Joining or joined: never.
  assert(!mesh_search_wanted(true, false, false, false, 86400));
}

int main(int argc, char **argv) {
  return rr::RunCases(
      argc, argv, "wifi_scan",
      {
          {"boot_scan_miss_sweeps_at_once", test_boot_scan_miss_sweeps_at_once},
          {"improv_reports_an_ssid_no_sweep_finds", test_improv_reports_an_ssid_no_sweep_finds},
          {"improv_slow_gap_reports_after_three_sweeps_past_the_floor",
           test_improv_slow_gap_reports_after_three_sweeps_past_the_floor},
          {"improv_three_quick_misses_are_not_enough",
           test_improv_three_quick_misses_are_not_enough},
          {"improv_report_floor_is_wrap_safe", test_improv_report_floor_is_wrap_safe},
          {"improv_found_or_cancelled_never_reports",
           test_improv_found_or_cancelled_never_reports},
          {"improv_background_sweeps_count_as_misses",
           test_improv_background_sweeps_count_as_misses},
          {"a_hint_skips_the_gap_and_keeps_the_backoff",
           test_a_hint_skips_the_gap_and_keeps_the_backoff},
          {"backoff_is_capped_and_unbounded", test_backoff_is_capped_and_unbounded},
          {"scan_wanted_only_while_the_join_cannot_progress",
           test_scan_wanted_only_while_the_join_cannot_progress},
          {"schedule_backs_off_and_never_gives_up", test_schedule_backs_off_and_never_gives_up},
          {"schedule_is_wrap_safe", test_schedule_is_wrap_safe},
          {"hop_sweeps_every_channel_without_blocking",
           test_hop_sweeps_every_channel_without_blocking},
          {"hop_stops_on_a_match_and_can_be_cancelled",
           test_hop_stops_on_a_match_and_can_be_cancelled},
          {"bss_for_ssid_parses_beacons_and_probe_responses",
           test_bss_for_ssid_parses_beacons_and_probe_responses},
          {"bss_for_ssid_ignores_trailing_zero_padding",
           test_bss_for_ssid_ignores_trailing_zero_padding},
          {"probe_request_round_trips_through_the_parser_shape",
           test_probe_request_round_trips_through_the_parser_shape},
          {"mesh_search_waits_for_the_router", test_mesh_search_waits_for_the_router},
          {"policy_delays", test_policy_delays},
          {"kick_scans_now_and_restarts_the_backoff", test_kick_scans_now_and_restarts_the_backoff},
      });
}
