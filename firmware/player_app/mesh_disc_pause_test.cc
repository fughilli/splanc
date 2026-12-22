// Host tests for when mesh discovery pauses for a BLE central (mesh_disc_pause.h, #1360).
#include "firmware/player_app/mesh_disc_pause.h"

#include <cassert>

#include "rr_case.h"

using lm_mesh_disc_pause::Act;
using lm_mesh_disc_pause::step;

// A central setting the lamp up while the mesh only listens: pause, once.
static void test_pauses_listening_mesh_once() {
  assert(step(true, true, true, false) == Act::kPause);
  assert(step(true, true, false, true) == Act::kNone);  // paused: the mesh is off now
  assert(step(true, true, true, true) == Act::kNone);   // never twice
}

// An optional block: the headroom and one piece for the largest message stay free after it.
static void test_spare_for_leaves_the_headroom() {
  using lm_mesh_disc_pause::kHeadroom;
  using lm_mesh_disc_pause::kSpareLargest;
  using lm_mesh_disc_pause::spare_for;
  assert(spare_for(kHeadroom + 2000, kSpareLargest + 2000, 2000));
  assert(!spare_for(kHeadroom + 1999, 60000, 2000));
  assert(!spare_for(90000, kSpareLargest + 1999, 2000));
  assert(!spare_for(0, 0, 2000));  // no wrap-around
  // With the app's session already open, only its share is no longer kept.
  assert(spare_for(kHeadroom - lm_mesh_disc_pause::kAfterOn + 2000, 60000, 2000, true));
  assert(!spare_for(kHeadroom - lm_mesh_disc_pause::kAfterOn + 1999, 60000, 2000, true));
}

// A member (on, not just listening) or a mesh that is off is never paused.
static void test_never_pauses_member_or_off() {
  assert(step(true, true, false, false) == Act::kNone);
  assert(step(false, false, false, false) == Act::kNone);
  assert(step(false, false, true, false) == Act::kNone);
}

// The central gone: resume once, and only what was paused.
static void test_resumes_after_central() {
  assert(step(false, false, false, true) == Act::kResume);
  assert(step(false, false, true, false) == Act::kNone);
}

// A central that only connects (no Improv write, no player frame, no TLS client) keeps the
// block, however long it stays; its first setup use pauses on that pass.
static void test_connect_alone_never_pauses() {
  for (int pass = 0; pass < 1000; pass++) assert(step(true, false, true, false) == Act::kNone);
  assert(step(true, true, true, false) == Act::kPause);
}

// A discovery waiting to retry (no room; the mesh off) pauses for a central's setup too, and
// resumes as it goes: the setup takes the heap, so retries while it stays only fail.
static void test_pauses_waiting_discovery() {
  assert(step(true, true, false, false, true) == Act::kPause);
  assert(step(true, true, false, true, false) == Act::kNone);  // paused: the wait is dropped
  assert(step(false, false, false, true, false) == Act::kResume);
  assert(step(false, false, false, false, true) == Act::kNone);  // no central: the retry runs
}

// A central that only connects (another lamp's mesh BLE link, #1200) never pauses a waiting
// discovery: its retries go on however long the link stays.
static void test_connect_alone_keeps_retrying() {
  for (int pass = 0; pass < 1000; pass++) assert(step(true, false, false, false, true) == Act::kNone);
}

// The field sequence (#1650): the phone's provisioning link is dropped as its wss session
// starts, discovery declines (the TLS buffers), the app's BLE link connects again with the wss
// session up (setup), then goes. One pause, one resume, at the central's going.
static void test_decline_then_central_sequence() {
  bool paused = false, waiting = true;  // declined at the first central's going
  const bool central[] = {false, true, true, false, false};
  const bool setup[] = {true, true, true, true, true};  // the wss client stays
  int pauses = 0, resumes = 0, resumed_at = -1;
  for (int i = 0; i < 5; i++) {
    switch (step(central[i], setup[i], false, paused, waiting)) {
      case Act::kPause: pauses++; paused = true; waiting = false; break;
      case Act::kResume: resumes++; paused = false; resumed_at = i; break;
      case Act::kNone: break;
    }
  }
  assert(pauses == 1 && resumes == 1 && resumed_at == 3 && !paused);
}


// The whole Improv provisioning sequence, as the loop drives it: connect, subscribe (no
// setup yet), the SendWifi write (setup), the join and TLS, the central leaving.
static void test_sequence() {
  bool paused = false, listening = true;
  struct Pass { bool central, setup; };
  const Pass passes[] = {{false, false}, {true, false}, {true, false}, {true, true},
                         {true, true},   {false, false}, {false, false}};
  int pauses = 0, resumes = 0, pause_pass = -1;
  for (int i = 0; i < (int)(sizeof passes / sizeof passes[0]); i++) {
    switch (step(passes[i].central, passes[i].setup, listening, paused)) {
      case Act::kPause: pauses++; pause_pass = i; paused = true; listening = false; break;
      case Act::kResume: resumes++; paused = false; listening = true; break;
      case Act::kNone: break;
    }
  }
  assert(pauses == 1 && pause_pass == 3 && resumes == 1 && !paused && listening);
}

// A phone that connects and never writes GATT but goes on over wss: the TLS client is setup,
// so the block goes back before the handshake's buffers (the caller passes any_client()).
static void test_tls_client_with_silent_central_pauses() {
  const bool improv_or_player = false, tls_client = true;
  assert(step(true, improv_or_player || tls_client, true, false) == Act::kPause);
}

// Train 1225-415 replayed: a listening lamp, after a reboot, met another lamp's mesh BLE link
// (a central that writes neither Improv nor player frames). Before, the connect paused and
// freed the block, and the heap the central left (free 93,432 B, largest 53,236 B) could not
// hold the 54,112 B block again: discovery and MESH ON failed until a reboot. Now the connect
// doesn't pause, so the block is never freed and there is nothing to get back. The heap it
// would have met is reported as fragmentation (free >= block, no piece that big).
static void test_replay_1225_415_peer_link() {
  using namespace lm_mesh_disc_pause;
  const uint32_t block = 54112, free_after = 93432, largest_after = 53236;
  bool paused = false, listening = true;
  int pauses = 0;
  for (int pass = 0; pass < 200; pass++) {  // the link up for a while, then gone
    const bool central = pass >= 10 && pass < 150;
    switch (step(central, false, listening, paused)) {
      case Act::kPause: pauses++; paused = true; listening = false; break;
      case Act::kResume: paused = false; break;
      case Act::kNone: break;
    }
  }
  assert(pauses == 0 && listening && !paused);  // still listening: the block was kept
  assert(largest_after < block);                // what a freed block met (the old failure)
  assert(fragmented(free_after, largest_after, block));
  assert(!fragmented(free_after, block, block));      // one piece big enough: not that
  assert(!fragmented(block - 1, largest_after, block));  // too little in total: not that
  // The 1.19.5 candidate's declines (54,260 B largest against 54,640) are the same shape.
  assert(fragmented(94000, 54260, 54640));
}

// The headroom budget: a lamp that just met discovery's check (free = block + headroom)
// still has the floor left after the rest of setup and a central's connection, on the
// measured connect costs.
static void test_headroom_keeps_floor() {
  using namespace lm_mesh_disc_pause;
  const uint32_t block = 53040;  // ns_mesh_size + the 14 KB tick stack (bench)
  const uint32_t free_at_check = block + kHeadroom;
  for (uint32_t connect : {9520u, 9736u, 9920u}) {  // the three measured connects
    assert(free_at_check - block - kAfterOn - connect >= kHeapFloor);
  }
  // The old 16 KB headroom could not: the 20,200 B first provisioning (#1360).
  assert(block + 16 * 1024 - block - kAfterOn - 9736u < kHeapFloor);
}

// A declined discovery is retried on a bounded backoff that never gives up.
static void test_retry_backoff_bounded_never_gives_up() {
  using namespace lm_mesh_disc_pause;
  assert(retry_delay_ms(0) == 2000 && retry_delay_ms(1) == 4000 && retry_delay_ms(4) == 32000);
  for (uint32_t t = 5; t < 100000; t = t * 3 + 1) assert(retry_delay_ms(t) == kRetryMaxMs);
  uint64_t waited = 0;
  for (uint32_t t = 0; t < 10; t++) waited += retry_delay_ms(t);
  assert(waited == 362000);  // ten tries: 2+4+8+16+32 s, then a minute each
}

// MESH ON under the heap floor: a stored membership rejoins (warned), only a new join is
// refused. The numbers: a C6 at 1024 LEDs, a member before the update (rig-5, 12-25: 76,568 B
// free at boot, block 56,800 B with the tick stack).
static void test_stored_member_with_many_leds_rejoins() {
  using namespace lm_mesh_disc_pause;
  const uint32_t block = 56800, free_1024 = 76568;
  assert(free_1024 - block < kHeapFloor);  // it does run under the floor
  // After the update, at every restart (boot), and MESH ON by hand after MESH OFF: rejoin.
  assert(on_policy(free_1024, block, /*stored=*/true, /*forced=*/false, /*kept=*/false) == On::kWarn);
  // A new join by hand at 1024 LEDs: refused (MESH ON force: warned).
  assert(on_policy(free_1024, block, false, false, false) == On::kRefuse);
  assert(on_policy(free_1024, block, false, true, false) == On::kWarn);
  // Room for the floor (512 LEDs: 99,784 B idle), or a kept block: no warning either way.
  assert(on_policy(99784, block, false, false, false) == On::kOk);
  assert(on_policy(99784, block, true, false, false) == On::kOk);
  assert(on_policy(free_1024, block, false, false, /*kept=*/true) == On::kOk);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_disc_pause",
                      {
                          {"pauses_listening_mesh_once", test_pauses_listening_mesh_once},
                          {"never_pauses_member_or_off", test_never_pauses_member_or_off},
                          {"resumes_after_central", test_resumes_after_central},
                          {"connect_alone_never_pauses", test_connect_alone_never_pauses},
                          {"pauses_waiting_discovery", test_pauses_waiting_discovery},
                          {"connect_alone_keeps_retrying", test_connect_alone_keeps_retrying},
                          {"decline_then_central_sequence", test_decline_then_central_sequence},
                          {"sequence", test_sequence},
                          {"tls_client_with_silent_central_pauses", test_tls_client_with_silent_central_pauses},
                          {"replay_1225_415_peer_link", test_replay_1225_415_peer_link},
                          {"headroom_keeps_floor", test_headroom_keeps_floor},
                          {"spare_for_leaves_the_headroom", test_spare_for_leaves_the_headroom},
                          {"retry_backoff_bounded_never_gives_up", test_retry_backoff_bounded_never_gives_up},
                          {"stored_member_with_many_leds_rejoins", test_stored_member_with_many_leds_rejoins},
                      });
}
