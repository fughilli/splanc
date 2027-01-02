// Host test for p4_lock.h: a P4 lamp's lock state on its C6 front end.
#include "firmware/player_app/p4_lock.h"

#include <cassert>
#include <cstdio>
#include <initializer_list>

using namespace lm_p4lock;

namespace {

constexpr int32_t kOwners[] = {kArmSetWifiPolicy, kArmGetMesh, kArmMeshAdmin, kArmGetDeviceLog, kArmResetStorage};

// The flash byte, across restarts of this chip.
struct Chip {
  bool flash = false;
  int writes = 0;
  bool fail = false;
  P4Lock l;
  uint32_t t = 0;
  explicit Chip(bool kept = false) : flash(kept) { start(); }
  void start() {
    t = 100;
    l = P4Lock();
    l.begin(flash, t);
  }
  void run(uint32_t ms) {
    for (const uint32_t end = t + ms; t != end; t += 100) {
      if (!l.poll(t)) continue;
      if (!fail) flash = l.to_save();
      writes++;
      l.saved(!fail, t);
    }
  }
};

void each_message_is_refused_on_a_locked_lamp() {
  Chip c;
  for (int32_t a : kOwners) assert(!refuses(c.l, a, false));
  c.l.status(true, c.t);
  for (int32_t a : kOwners) {
    assert(refuses(c.l, a, false));
    assert(!refuses(c.l, a, true) && "the owner's session");
  }
  assert(c.l.network_locked() && "Wi-Fi details over Bluetooth");
  // Read only, or decided by the P4: hello, set_device_name, get_tls_info, the update's arms,
  // get_wifi_policy, mesh_send.
  for (int32_t a : {1, 27, 45, 70, 71, 72, 73, 74, 75, 91, 99}) assert(!refuses(c.l, a, false));
}

// A mesh_send, also while the P4 is silent.
void a_visitor_sends_nothing_to_the_mesh() {
  Chip c;
  assert(visitor_group(c.l, false) == -1 && "no kiosk");
  c.l.status(true, c.t);
  assert(visitor_group(c.l, false) == kVisitorRefused);
  assert(visitor_group(c.l, true) == -1 && "the owner's session");
  c.run(kSilentMs + 200);
  assert(!c.l.network_locked() && visitor_group(c.l, false) == kVisitorRefused);
  c.start();
  assert(visitor_group(c.l, false) == kVisitorRefused && "after a start, before the P4 answered");
  c.l.status(false, c.t);
  assert(visitor_group(c.l, false) == -1);
}

void a_rename_waits_for_the_p4() {
  assert(p4_accepted(40, false));
  assert(!p4_accepted(40, true) && "refused");
  assert(!p4_accepted(0, false) && !p4_accepted(-1, false) && "no answer");
}

void a_start_knows_the_lock_before_the_p4_answers() {
  Chip c;
  c.l.status(true, c.t);
  c.run(200);
  assert(c.flash && c.writes == 1);
  c.start();
  for (int32_t a : kOwners) assert(refuses(c.l, a, false));
  assert(c.l.network_locked());
}

void a_dead_p4_never_shuts_the_network_settings_for_good() {
  Chip c(true);
  c.run(kSilentMs - 200);
  assert(c.l.network_locked());
  c.run(400);
  assert(!c.l.network_locked() && !refuses(c.l, kArmSetWifiPolicy, false));
  assert(refuses(c.l, kArmMeshAdmin, false) && refuses(c.l, kArmResetStorage, false));
  assert(c.flash && c.writes == 0 && "the kept state is not touched");
  // Far beyond, also where the clock wraps: still open.
  c.t = c.l.locked() ? 50u : 0u;
  c.l.poll(c.t);
  assert(!c.l.network_locked());
  // It comes back, still locked.
  c.l.status(true, c.t);
  assert(c.l.network_locked());
}

void a_p4_that_stops_later_opens_them_too() {
  Chip c;
  c.l.status(true, c.t);
  c.run(kSilentMs + 200);
  assert(!c.l.network_locked());
}

// The P4 runs without its settings after many crashes, and says that it can't tell.
void a_p4_that_has_not_read_the_lock() {
  for (bool was : {false, true}) {
    Chip c(was);
    if (!was) c.l.status(false, c.t);
    c.l.status_unread(c.t);
    for (int32_t a : {kArmGetMesh, kArmMeshAdmin, kArmGetDeviceLog, kArmResetStorage}) assert(refuses(c.l, a, false));
    assert(visitor_group(c.l, false) == kVisitorRefused);
    assert(!c.l.network_locked() && !refuses(c.l, kArmSetWifiPolicy, false) && "a repair can reach it");
    for (int i = 0; i < 600; i++) {
      c.l.status_unread(c.t);
      c.run(1000);
    }
    assert(c.flash == was && c.writes == 0 && "what was kept stays");
    // This chip restarts meanwhile: it knows what it kept, then hears the same again.
    c.start();
    assert(c.l.locked() == was);
    c.l.status_unread(c.t);
    assert(c.l.locked() && !c.l.network_locked());
    // Repaired: the P4's word counts again.
    c.l.status(was, c.t);
    c.run(kSaveGapMs + 200);
    assert(c.l.locked() == was && c.l.network_locked() == was && c.flash == was && c.writes == 0);
  }
  // It was locked, not yet written: the write still comes, and says locked.
  Chip c;
  c.l.status(true, c.t);
  c.l.status_unread(c.t);
  c.run(200);
  assert(c.flash && c.writes == 1);
}

// A locked lamp whose P4 keeps crashing and then waits for an update without its settings.
void a_locked_lamp_that_only_waits_for_an_update_can_be_repaired() {
  Chip c(true);
  // Its starts before that still say "locked", each just before it crashes.
  for (int i = 0; i < 6; i++) {
    c.run(10 * 1000);
    c.l.status(true, c.t);
    assert(c.l.network_locked());
  }
  c.run(10 * 1000);
  // 1. The first status of the waiting start opens the network settings, not kSilentMs later.
  c.l.status_unread(c.t);
  assert(!c.l.network_locked() && !refuses(c.l, kArmSetWifiPolicy, false));
  // 2. Its statuses never shut them again, long past kSilentMs, and neither does a silent P4.
  for (uint32_t ms = 0; ms < 3 * kSilentMs; ms += 1000) {
    c.run(1000);
    c.l.status_unread(c.t);
    assert(!c.l.network_locked());
    // 3. The update passes this chip all along; the owner's settings don't.
    for (int32_t a : {1, 2, 70, 71, 72, 73, 74}) assert(!refuses(c.l, a, false));
    assert(refuses(c.l, kArmMeshAdmin, false) && refuses(c.l, kArmResetStorage, false));
  }
  c.run(2 * kSilentMs);
  assert(!c.l.network_locked());
  // It tries a normal start now and then: locked for as long as that lasts, then open at once.
  c.l.status(true, c.t);
  assert(c.l.network_locked());
  for (int32_t a : {1, 2, 70, 71, 72, 73, 74}) assert(!refuses(c.l, a, false));
  c.run(30 * 1000);
  c.l.status_unread(c.t);
  assert(!c.l.network_locked());
  assert(c.flash && c.writes == 0 && "the lock itself is kept throughout");
}

void a_slow_p4_stays_locked() {
  Chip c(true);
  c.run(90 * 1000);  // it writes this chip's image first
  assert(c.l.network_locked());
  c.l.status(true, c.t);
  c.run(kSilentMs - 1000);
  c.l.status(true, c.t);
  c.run(kSilentMs - 1000);
  assert(c.l.network_locked());
}

void a_power_cut_before_the_write() {
  // Just locked, not written: open as before until the P4's first status, then locked and kept.
  Chip c;
  c.l.status(true, c.t);
  c.start();
  assert(!c.l.locked());
  c.l.status(true, c.t);
  c.run(200);
  assert(c.l.locked() && c.flash);
  // Just unlocked, not written: locked until its first status, then open and kept.
  c.l.status(false, c.t);
  c.start();
  assert(c.l.locked());
  c.l.status(false, c.t);
  assert(!c.l.locked() && !c.l.network_locked());
  c.run(200);
  assert(!c.flash);
}

void locked_again_just_after_a_write() {
  Chip c;
  c.l.status(true, c.t);
  c.run(200);
  c.run(kSaveGapMs);
  c.l.status(false, c.t);
  c.run(200);
  assert(!c.flash);
  c.l.status(true, c.t);
  c.run(200);
  assert(c.flash && "locked never waits");
}

// By password or by the power rhythm: the P4 says "not locked" either way, once this chip is back.
void unlocked_while_this_chip_restarts() {
  Chip c(true);
  c.l.status(true, c.t);
  c.start();
  c.run(4000);
  assert(c.l.locked());
  c.l.status(false, c.t);
  c.run(200);
  assert(!c.l.locked() && !c.flash);
  c.start();
  assert(!c.l.locked() && !c.l.network_locked());
}

void writes_only_on_a_change_and_not_too_often() {
  Chip c;
  for (int i = 0; i < 600; i++) {
    c.l.status(false, c.t);
    c.run(1000);
  }
  assert(c.writes == 0);
  for (int i = 0; i < 60; i++) {
    c.l.status(i % 2 == 0, c.t);
    c.run(1000);
  }
  assert(c.writes <= 14);
  c.run(kSaveGapMs);
  assert(c.flash == c.l.locked());
  // A flash that can't be written: tried again now and then, the state still holds.
  Chip d;
  d.fail = true;
  d.l.status(true, d.t);
  d.run(60 * 1000);
  assert(d.l.locked() && d.writes == 6);
}

}  // namespace

int main() {
  each_message_is_refused_on_a_locked_lamp();
  a_visitor_sends_nothing_to_the_mesh();
  a_rename_waits_for_the_p4();
  a_start_knows_the_lock_before_the_p4_answers();
  a_dead_p4_never_shuts_the_network_settings_for_good();
  a_p4_that_stops_later_opens_them_too();
  a_locked_lamp_that_only_waits_for_an_update_can_be_repaired();
  a_p4_that_has_not_read_the_lock();
  a_slow_p4_stays_locked();
  a_power_cut_before_the_write();
  locked_again_just_after_a_write();
  unlocked_while_this_chip_restarts();
  writes_only_on_a_change_and_not_too_often();
  std::puts("p4_lock_test: ok");
}
