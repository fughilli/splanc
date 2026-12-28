// Host unit tests for the netstack's persisted-WiFi-credential decisions (wifi_creds.h):
// what is restorable, what a repeated provision (wired PROV / BLE Improv) does to the
// link, when a provisioned network is written to NVS. (The in-place rescan that replaced the restart-to-rescan is
// wifi_scan_test.cc.)
#include "firmware/player_app/wifi_creds.h"

#include <cassert>
#include <cstring>
#include <map>
#include <string>

#include "rr_case.h"

using lm_wifi::Persist;
using lm_wifi::ImprovProvision;
using lm_wifi::Provision;

static void test_valid_accepts_real_credentials() {
  assert(lm_wifi::valid("home", "password1"));
  assert(lm_wifi::valid("x", "12345678"));                              // shortest passphrase
  assert(lm_wifi::valid("open-net", ""));                              // open network
  assert(lm_wifi::valid("32-octets-ssid-exactly-012345678", "pass word with spaces"));
  char hex[65];
  memset(hex, 'a', 64);
  hex[64] = 0;
  assert(lm_wifi::valid("psk", hex));  // a raw 64-hex-digit PSK
}

static void test_valid_rejects_what_nvs_may_hold() {
  // Nothing stored (getString default) is the common case: the board waits for Improv.
  assert(!lm_wifi::valid("", ""));
  assert(!lm_wifi::valid("", "password1"));
  assert(!lm_wifi::valid(nullptr, "password1"));
  assert(!lm_wifi::valid("home", nullptr));
  assert(!lm_wifi::valid("home", "short"));  // WPA2 needs 8..63 chars
  assert(!lm_wifi::valid("33-octets-ssid-is-one-too-long-xx", "password1"));
  char longpass[70];
  memset(longpass, 'p', 65);
  longpass[65] = 0;
  assert(!lm_wifi::valid("home", longpass));
}

static void test_provision_new_network_joins() {
  // Nothing committed yet (first provision) or a different network: restart the join.
  assert(lm_wifi::on_provision(false, false, "", "", "home", "password1") == Provision::kJoin);
  assert(lm_wifi::on_provision(true, true, "home", "password1", "other", "password1") ==
         Provision::kJoin);
  assert(lm_wifi::on_provision(true, true, "home", "password1", "home", "password2") ==
         Provision::kJoin);
}

static void test_provision_same_network_keeps_link() {
  // Wired PROV only: a board that rejoined from its stored creds and is then PROV'd again
  // with the same network by the harness must not be torn down.
  assert(lm_wifi::on_provision(true, true, "home", "password1", "home", "password1") ==
         Provision::kKeepJoined);
  assert(lm_wifi::on_provision(true, false, "home", "password1", "home", "password1") ==
         Provision::kKeepJoining);
}

static void test_improv_is_always_a_fresh_join() {
  // The user's rule: an Improv wifi-settings always starts a fresh scan + join — first
  // provision, a different network, and (the hotspot failure) the SAME network the board
  // is already joining or already on from its stored creds.
  lm_wifi::ImprovJoin j;
  assert(j.on_receive(false, "", "", "home", "password1", 1000) == ImprovProvision::kFreshJoin);
  lm_wifi::ImprovJoin stored;  // booted from stored creds, joining or joined: still fresh
  assert(stored.on_receive(true, "home", "password1", "home", "password1", 500000) ==
         ImprovProvision::kFreshJoin);
  assert(stored.on_receive(true, "home", "password1", "other", "password1", 500001) ==
         ImprovProvision::kFreshJoin);
  assert(stored.on_receive(true, "other", "password1", "other", "password2", 500002) ==
         ImprovProvision::kFreshJoin);
}

static void test_improv_resend_storm_rides_the_fresh_join() {
  // A central that missed the result re-sends the same creds several times: within the
  // coalesce window those ride the join just started (it must reach the lease); after
  // it, a re-send restarts the join again.
  lm_wifi::ImprovJoin j;
  const uint32_t t0 = 20000;
  assert(j.on_receive(true, "home", "password1", "home", "password1", t0) ==
         ImprovProvision::kFreshJoin);
  for (uint32_t dt = 0; dt < lm_wifi::kImprovCoalesceMs; dt += 700)
    assert(j.on_receive(true, "home", "password1", "home", "password1", t0 + dt) ==
           ImprovProvision::kRideFreshJoin);
  const uint32_t t1 = t0 + lm_wifi::kImprovCoalesceMs;
  assert(j.on_receive(true, "home", "password1", "home", "password1", t1) ==
         ImprovProvision::kFreshJoin);
  // The window restarts from that fresh join, not the first one.
  assert(j.on_receive(true, "home", "password1", "home", "password1", t1 + 1) ==
         ImprovProvision::kRideFreshJoin);
  // Different creds inside the window are a fresh join.
  assert(j.on_receive(true, "home", "password1", "home", "password2", t1 + 2) ==
         ImprovProvision::kFreshJoin);
  // Uncommitted creds (nothing to ride) are always fresh.
  assert(j.on_receive(false, "home", "password2", "home", "password2", t1 + 3) ==
         ImprovProvision::kFreshJoin);
}

static void test_improv_after_wired_prov_is_fresh() {
  // A wired PROV replaced the creds since the last Improv join: the next Improv write is
  // fresh even with the same creds inside the window.
  lm_wifi::ImprovJoin j;
  assert(j.on_receive(true, "home", "password1", "home", "password1", 1000) ==
         ImprovProvision::kFreshJoin);
  j.forget();
  assert(j.on_receive(true, "home", "password1", "home", "password1", 1500) ==
         ImprovProvision::kFreshJoin);
}

static void test_improv_window_is_wrap_safe() {
  lm_wifi::ImprovJoin j;
  const uint32_t t = 0xFFFFFFFFu - 1000;
  assert(j.on_receive(true, "h", "password1", "h", "password1", t) == ImprovProvision::kFreshJoin);
  assert(j.on_receive(true, "h", "password1", "h", "password1", t + 5000) ==
         ImprovProvision::kRideFreshJoin);  // wraps past 0
  assert(j.on_receive(true, "h", "password1", "h", "password1", t + lm_wifi::kImprovCoalesceMs) ==
         ImprovProvision::kFreshJoin);
}

static void test_restored_creds_are_never_rewritten() {
  Persist p;
  p.on_restored();
  p.on_lease(1000);
  assert(!p.dirty());
  assert(!p.due(false, 1000) && !p.due(false, 100000));
}

static void test_provisioned_creds_persist_only_after_a_lease() {
  // The regression: a provisioned network must reach NVS, or the next reboot / firmware
  // update comes back unprovisioned. But only once it has leased: a typo'd passphrase
  // never leases, so it is never stored.
  Persist p;
  p.on_committed();
  assert(p.dirty());
  assert(!p.due(false, 5000));  // no lease yet
  p.on_lease(6000);
  assert(p.due(false, 6000));   // no central (wired PROV): write right away
  p.on_written(true, 6010);
  assert(!p.dirty() && !p.due(false, 7000));
}

static void test_persist_waits_for_central_or_grace() {
  Persist p;
  p.on_committed();
  p.on_lease(10000);
  assert(!p.due(true, 10000));  // BLE provisioner still taking the redirect
  assert(!p.due(true, 10000 + lm_wifi::kPersistGraceMs - 1));
  assert(p.due(true, 10000 + lm_wifi::kPersistGraceMs));  // grace ran out
  assert(p.due(false, 10500));                            // or the central left
}

static void test_stale_lease_does_not_prove_new_creds() {
  // Re-provisioned onto a different network while still holding the old lease: the old
  // lease must not count. Only a DHCP ACK after the commit does.
  Persist p;
  p.on_committed();
  p.on_lease(1000);
  p.on_committed();  // a second provision (different network)
  assert(!p.due(false, 2000));
  p.on_lease(3000);
  assert(p.due(false, 3000));
}

static void test_failed_write_retries_after_grace() {
  Persist p;
  p.on_committed();
  p.on_lease(1000);
  assert(p.due(false, 1000));
  p.on_written(false, 1000);
  assert(p.dirty());
  assert(!p.due(false, 1001));  // no tight loop of flash writes
  assert(p.due(false, 1000 + lm_wifi::kPersistGraceMs));
  p.on_written(true, 1000 + lm_wifi::kPersistGraceMs);
  assert(!p.dirty());
}

// NVS as far as it matters here: each write happens whole or not at all, and the power
// goes after `writes_left` of them.
struct PowerCut {};
struct Store {
  std::map<std::string, std::string> kv;
  int writes_left = 1 << 30;
  bool no_room_for_record = false;
  void write() {
    if (writes_left-- <= 0) throw PowerCut{};
  }
  size_t putString(const char *k, const char *v) {
    if (no_room_for_record && !strcmp(k, lm_wifi::kPairKey)) return 0;
    write();
    kv[k] = v;
    return strlen(v);
  }
  size_t getString(const char *k, char *out, size_t cap) {
    const std::string &v = kv[k];
    if (v.size() + 1 > cap) return 0;
    strcpy(out, v.c_str());
    return v.size() + 1;
  }
  bool isKey(const char *k) { return kv.count(k) != 0; }
  bool remove(const char *k) {
    write();
    return kv.erase(k) != 0;
  }
  bool holds(const char *ssid, const char *pass) { return kv["ssid"] == ssid && kv["pass"] == pass; }
};

static void test_power_cut_never_mixes_two_networks() {
  const std::string ssid32(32, 's'), pass64(64, 'f');
  const char *nets[][2] = {{"Cafe", "coffee-please"}, {"Open", ""}, {ssid32.c_str(), pass64.c_str()}};
  for (auto &n : nets) {
    bool kept_old = false, took_new = false;
    // The power goes after `a` writes of the store, then after `b` writes of the next boot.
    for (int a = 0; a <= 4; a++) {
      for (int b = 0; b <= 4; b++) {
        Store s;
        s.kv = {{"ssid", "Home"}, {"pass", "home-password"}};
        s.writes_left = a;
        try {
          assert(lm_wifi::store_pair(s, n[0], n[1]));
          assert(s.holds(n[0], n[1]));
        } catch (PowerCut) {
        }
        s.writes_left = b;
        try {
          lm_wifi::finish_pair(s);
        } catch (PowerCut) {
        }
        s.writes_left = 1 << 30;
        lm_wifi::finish_pair(s);
        const bool is_old = s.holds("Home", "home-password");
        assert(is_old || s.holds(n[0], n[1]));
        assert(is_old == (a <= 1));  // before the new name is written, the old pair stands
        assert(!s.isKey(lm_wifi::kPairKey));
        (is_old ? kept_old : took_new) = true;
      }
    }
    assert(kept_old && took_new);
  }
}

static void test_pair_record_edge_cases() {
  Store s;
  lm_wifi::finish_pair(s);  // nothing stored, nothing to finish
  assert(s.kv.empty());
  assert(!lm_wifi::store_pair(s, "", "password"));
  assert(s.kv.empty());
  s.no_room_for_record = true;  // a full store: as before the record existed
  assert(lm_wifi::store_pair(s, "Home", "home-password"));
  assert(s.holds("Home", "home-password"));
  for (const char *bad : {"", "0", "01234567", "01234567password", "zzzzzzzzpassword"}) {  // not ours
    s.kv[lm_wifi::kPairKey] = bad;
    lm_wifi::finish_pair(s);
    assert(s.holds("Home", "home-password") && !s.isKey(lm_wifi::kPairKey));
  }
  // The new name doesn't fit: the old pair stays whole.
  struct Full : Store {
    size_t putString(const char *k, const char *v) { return strcmp(k, "ssid") ? Store::putString(k, v) : 0; }
  } f;
  f.kv = {{"ssid", "Home"}, {"pass", "home-password"}};
  assert(!lm_wifi::store_pair(f, "Cafe", "coffee-please"));
  assert(f.holds("Home", "home-password"));
}

// A record left by a power cut never undoes what other firmware (1.19.x doesn't know it) did
// to the pair since: another network, another password, or none.
static void test_a_left_record_never_undoes_a_later_change() {
  for (int cut = 1; cut <= 3; cut++) {
    Store left;
    left.kv = {{"ssid", "Home"}, {"pass", "home-password"}};
    left.writes_left = cut;
    try {
      lm_wifi::store_pair(left, "Cafe", "coffee-please");
      assert(false);
    } catch (PowerCut) {
    }
    assert(left.isKey(lm_wifi::kPairKey));
    left.writes_left = 1 << 30;
    const char *later[][2] = {{"Third", "third-password"}, {"Third", ""}, {"Home", "home-password"},
                              {"Home", "new-home-password"}, {"Cafe", "new-coffee"}, {"Third", "home-password"}};
    for (auto &n : later) {
      Store s = left;
      s.putString("ssid", n[0]);
      s.putString("pass", n[1]);
      lm_wifi::finish_pair(s);
      assert(s.holds(n[0], n[1]) && !s.isKey(lm_wifi::kPairKey));
    }
    Store s = left;  // forgotten
    s.remove("ssid");
    s.remove("pass");
    lm_wifi::finish_pair(s);
    assert(s.kv.empty());
    s = left;  // this firmware stores another one over the record
    assert(lm_wifi::store_pair(s, "Third", "third-password"));
    lm_wifi::finish_pair(s);
    assert(s.holds("Third", "third-password") && !s.isKey(lm_wifi::kPairKey));
  }
}

// A lamp given another network keeps the old one stored until the new one has given it an
// address, wherever the power goes; a network that never does is never stored.
static void test_old_network_stays_until_the_new_one_leases() {
  for (int cut = 0; cut < 6; cut++) {
    for (bool leases : {true, false}) {
      Store s;
      s.kv = {{"ssid", "Home"}, {"pass", "home-password"}};
      Persist p;
      p.on_restored();
      p.on_lease(500);  // on the old network
      const auto tick = [&](bool phone, uint32_t now) {
        if (p.due(phone, now)) p.on_written(lm_wifi::store_pair(s, "Cafe", "coffee-please"), now);
      };
      const char *at = "Home";
      for (int step = 0; step < cut; step++) {
        switch (step) {
          case 0: p.on_committed(); break;               // the app sent the new network
          case 1: tick(true, 2000); tick(false, 40000); break;  // joining, for however long
          case 2:
            if (leases) p.on_lease(41000);
            else p.on_restored();                        // reported, back to the old network
            break;
          case 3: tick(true, 41001); break;              // the phone is still connected
          case 4:
            if (!leases) p.on_lease(43000);              // the old network's address
            tick(false, 43001);
            if (leases) at = "Cafe";
            break;
        }
      }
      lm_wifi::finish_pair(s);  // the next boot
      assert(s.kv["ssid"] == at);
      assert(s.kv["pass"] == (at[0] == 'H' ? "home-password" : "coffee-please"));
    }
  }
}

static void test_persist_is_wrap_safe() {
  Persist p;
  p.on_committed();
  uint32_t t = 0xFFFFF000u;
  p.on_lease(t);
  assert(!p.due(true, t + 100));
  assert(p.due(true, t + lm_wifi::kPersistGraceMs));  // wraps past 0
}

static void test_redirect_resends_only_after_ack() {
  using lm_wifi::redirect_send_due;
  const uint32_t t0 = 1000;
  assert(redirect_send_due(t0, 0, t0, false));  // the lease's first copy: at once
  assert(redirect_send_due(t0, 0, t0, true));   // ... even behind an earlier unacked notify
  assert(!redirect_send_due(t0, t0, t0 + 399, false));  // the re-send period
  assert(redirect_send_due(t0, t0, t0 + 400, false));   // acked: re-send
  // The previous copy still unacked (a central that left without a disconnect the board
  // heard): no copy queued behind it, however long it waits.
  assert(!redirect_send_due(t0, t0, t0 + 400, true));
  assert(!redirect_send_due(t0, t0, t0 + 11999, true));
  assert(redirect_send_due(t0, t0, t0 + 5000, false));  // the ack came: resume
  assert(!redirect_send_due(t0, t0 + 11000, t0 + 12000, false));  // the window is over
}

static void test_redirect_window_is_wrap_safe() {
  using lm_wifi::redirect_send_due;
  const uint32_t t0 = 0xFFFFFF00u;  // millis() wraps inside the window
  assert(redirect_send_due(t0, t0, t0 + 400, false));
  assert(!redirect_send_due(t0, t0, t0 + 400, true));
  assert(!redirect_send_due(t0, t0 + 11000, t0 + 12000, false));
}

int main(int argc, char **argv) {
  return rr::RunCases(
      argc, argv, "wifi_creds",
      {
          {"valid_accepts_real_credentials", test_valid_accepts_real_credentials},
          {"valid_rejects_what_nvs_may_hold", test_valid_rejects_what_nvs_may_hold},
          {"provision_new_network_joins", test_provision_new_network_joins},
          {"provision_same_network_keeps_link", test_provision_same_network_keeps_link},
          {"improv_is_always_a_fresh_join", test_improv_is_always_a_fresh_join},
          {"improv_resend_storm_rides_the_fresh_join",
           test_improv_resend_storm_rides_the_fresh_join},
          {"improv_after_wired_prov_is_fresh", test_improv_after_wired_prov_is_fresh},
          {"improv_window_is_wrap_safe", test_improv_window_is_wrap_safe},
          {"restored_creds_are_never_rewritten", test_restored_creds_are_never_rewritten},
          {"provisioned_creds_persist_only_after_a_lease",
           test_provisioned_creds_persist_only_after_a_lease},
          {"persist_waits_for_central_or_grace", test_persist_waits_for_central_or_grace},
          {"stale_lease_does_not_prove_new_creds", test_stale_lease_does_not_prove_new_creds},
          {"failed_write_retries_after_grace", test_failed_write_retries_after_grace},
          {"power_cut_never_mixes_two_networks", test_power_cut_never_mixes_two_networks},
          {"pair_record_edge_cases", test_pair_record_edge_cases},
          {"a_left_record_never_undoes_a_later_change",
           test_a_left_record_never_undoes_a_later_change},
          {"old_network_stays_until_the_new_one_leases",
           test_old_network_stays_until_the_new_one_leases},
          {"persist_is_wrap_safe", test_persist_is_wrap_safe},
          {"redirect_resends_only_after_ack", test_redirect_resends_only_after_ack},
          {"redirect_window_is_wrap_safe", test_redirect_window_is_wrap_safe},
      });
}
