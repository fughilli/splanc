// Host tests for when mesh discovery pauses for a BLE central (mesh_disc_pause.h, #1360).
#include "firmware/player_app/mesh_disc_pause.h"

#include <cassert>

#include "rr_case.h"

using lm_mesh_disc_pause::Act;
using lm_mesh_disc_pause::step;

// A central connecting while the mesh only listens: pause, once.
static void test_pauses_listening_mesh_once() {
  assert(step(true, true, false) == Act::kPause);
  assert(step(true, false, true) == Act::kNone);  // paused: the mesh is off now
  assert(step(true, true, true) == Act::kNone);   // never twice
}

// A member (on, not just listening) or a mesh that is off is never paused.
static void test_never_pauses_member_or_off() {
  assert(step(true, false, false) == Act::kNone);
  assert(step(false, false, false) == Act::kNone);
  assert(step(false, true, false) == Act::kNone);
}

// The central gone: resume once, and only what was paused.
static void test_resumes_after_central() {
  assert(step(false, false, true) == Act::kResume);
  assert(step(false, true, false) == Act::kNone);
}

// A discovery waiting to retry (no room; the mesh off) pauses for a central too, and resumes
// as it goes: the phone's link holds ~10 KB, so retries while it stays only fail.
static void test_pauses_waiting_discovery() {
  assert(step(true, false, false, true) == Act::kPause);
  assert(step(true, false, true, false) == Act::kNone);  // paused: the wait is dropped
  assert(step(false, false, true, false) == Act::kResume);
  assert(step(false, false, false, true) == Act::kNone);  // no central: the retry runs
}

// The field sequence (#1650): the phone's provisioning link is dropped as its wss session
// starts, discovery declines (the TLS buffers), the app's BLE link connects again, then
// goes. One pause, one resume, at the central's going.
static void test_decline_then_central_sequence() {
  bool paused = false, waiting = true;  // declined at the first central's going
  const bool central[] = {false, true, true, false, false};
  int pauses = 0, resumes = 0, resumed_at = -1;
  for (int i = 0; i < 5; i++) {
    switch (step(central[i], false, paused, waiting)) {
      case Act::kPause: pauses++; paused = true; waiting = false; break;
      case Act::kResume: resumes++; paused = false; resumed_at = i; break;
      case Act::kNone: break;
    }
  }
  assert(pauses == 1 && resumes == 1 && resumed_at == 3 && !paused);
}

// The whole provisioning sequence, as the loop drives it.
static void test_sequence() {
  bool paused = false, listening = true;
  const bool central[] = {false, true, true, true, false, false};
  int pauses = 0, resumes = 0;
  for (bool c : central) {
    switch (step(c, listening, paused)) {
      case Act::kPause: pauses++; paused = true; listening = false; break;
      case Act::kResume: resumes++; paused = false; listening = true; break;
      case Act::kNone: break;
    }
  }
  assert(pauses == 1 && resumes == 1 && !paused && listening);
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

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_disc_pause",
                      {
                          {"pauses_listening_mesh_once", test_pauses_listening_mesh_once},
                          {"never_pauses_member_or_off", test_never_pauses_member_or_off},
                          {"resumes_after_central", test_resumes_after_central},
                          {"pauses_waiting_discovery", test_pauses_waiting_discovery},
                          {"decline_then_central_sequence", test_decline_then_central_sequence},
                          {"sequence", test_sequence},
                          {"headroom_keeps_floor", test_headroom_keeps_floor},
                          {"retry_backoff_bounded_never_gives_up", test_retry_backoff_bounded_never_gives_up},
                      });
}
