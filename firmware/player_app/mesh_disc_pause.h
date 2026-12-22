// When mesh discovery pauses for a BLE central (#1360, mesh_glue.h discovery_central).
//
// Discovery (an open-mesh listener, mesh.md §7.3a) holds the 53 KB mesh block. With it on, a
// fresh lamp's first Improv provisioning dipped under the player's 24 KB heap floor, so while
// a BLE central is setting the lamp up a mesh that is only listening is turned off, and when
// the central has gone discovery is tried again. A member (in a mesh, not just listening)
// never pauses.
//
// What pauses is the central's first use, not its connecting: an Improv RPC write or a
// player-service frame (improv_ble_phone_used), or a TLS client arriving while it is connected
// (a phone that connects and goes on over wss). Those are where the heap goes; the connection
// itself is budgeted (kBleConnect). A central that only connects keeps the block: freeing it
// for nothing could lose it for good, because the heap the central leaves behind need not hold
// it in one piece again (train 1225-415: free 93,432 B, the largest block 53,236 B against
// 54,112 B; another lamp's mesh BLE link, #1200, which never writes Improv or player frames).
#pragma once

#include <cstdint>

namespace lm_mesh_disc_pause {

// What discovery leaves free besides its block, so a fresh lamp's first provisioning stays
// at or above the player's heap floor (#1360; HITL gate: loaded_tls PROVISION_HEAP).
// Measured on C6 DUTs, 2026-12-22:
//  - kHeapFloor: the player's floor (main.cpp kHeapFloor).
//  - kBleConnect: a central connecting costs ~9.7 KB at once (controller link state, ACL
//    buffers at DLE 251): 29,936 -> 20,200, 32,792 -> 23,264 and 47,356 -> 37,436 free.
//    It lands before any loop pass can react, so the pause below can't cover it.
//  - kAfterOn: what a listening mesh and an app session add after the block: the mesh's own
//    allocations after ON (~1.7 KB) and the app's wss/TLS session (~4.4 KB). Not boot-only:
//    34,644 B free after the block at boot, 30,188 idle (4,456 B); at 600 LEDs, 35,264 after
//    the block, 30,864 with the app connected.
// Every attempt needs all of it (boot, retries, resumes). A 34 KB trial for attempts after
// boot (no kAfterOn) breached the floor on hardware (2026-12-25, 600 LEDs): a phone connecting
// while the lamp listened with the app open left 20,976 B free. Don't drop it.
// Everything after the connection (the join, the first TLS handshakes) runs with the
// block freed (the pause).
constexpr uint32_t kHeapFloor = 24 * 1024;
constexpr uint32_t kBleConnect = 10 * 1024;
constexpr uint32_t kAfterOn = 6 * 1024;
constexpr uint32_t kHeadroom = kHeapFloor + kBleConnect + kAfterOn;
static_assert(kHeadroom == 40 * 1024, "discovery headroom (mesh_glue.h kDiscoverHeadroom)");

// An optional allocation of `n` bytes (the beat's follower, beat_ffi.rs) on a lamp that may
// still have to take a phone, an app and the mesh's own growth: only if the headroom above
// stays free after it, and one piece that takes the app's largest message (4 KB, plus the
// 1 KB steps the allocator hands out in). `free_now`: internal RAM; `largest`: its biggest
// free block without the low-power RAM; `app_open`: an app's session asks for it, so what a
// listening mesh and that session add (kAfterOn) is already taken.
constexpr uint32_t kSpareLargest = 4096 + 1024;
constexpr bool spare_for(uint32_t free_now, uint32_t largest, uint32_t n, bool app_open = false) {
  const uint32_t keep = app_open ? kHeadroom - kAfterOn : kHeadroom;
  return free_now >= keep && free_now - keep >= n && largest >= kSpareLargest && largest - kSpareLargest >= n;
}

// A discovery that found no room (the block's one piece, or the headroom) is tried again
// on later loop passes, never given up on: the heap comes back (a TLS session's buffers
// move, an upload ends). Measured (#1650, a phone on wss after a BLE provisioning): every
// resume at the central's going declined on headroom (~94 KB free against 96-98 KB), and a
// MESH ON seconds later found an 84 KB hole every time. Before, one decline stopped
// discovery until the next boot (released 1.19.4 too): the lamp didn't listen, so it never
// showed up to be invited. The wait before retry `tries` (0 = the first retry): 2 s,
// doubling, at most a minute.
constexpr uint32_t kRetryFirstMs = 2000;
constexpr uint32_t kRetryMaxMs = 60000;
constexpr uint32_t retry_delay_ms(uint32_t tries) {
  return tries >= 5 ? kRetryMaxMs : (kRetryFirstMs << tries < kRetryMaxMs ? kRetryFirstMs << tries : kRetryMaxMs);
}

// MESH ON with a fresh block (`kept`: a block held from the last MESH OFF is already ours).
// Under the heap floor a stored membership is never refused: a lamp that was in a mesh
// before an update or a restart (or after MESH OFF) rejoins it, warned and shown in the app
// (MeshState.listen state 7). Refusing would take a lamp with many LEDs out of the mesh it
// was in on 1.19.4. Only a new join (MESH ON by hand on a lamp in no mesh, the app's
// provision) is refused there, and `MESH ON force` overrides that too. A block that isn't
// there at all is the allocator's answer, not this policy's.
enum class On { kOk, kWarn, kRefuse };
constexpr On on_policy(uint32_t free_before, uint32_t block, bool stored, bool forced, bool kept) {
  if (kept || free_before >= block + kHeapFloor) return On::kOk;
  return stored || forced ? On::kWarn : On::kRefuse;
}

enum class Act { kNone, kPause, kResume };

// One loop pass. `central`: a BLE central is connected. `setup`: it is setting the lamp up
// (an Improv write or a player frame on this connection), or a TLS client is there.
// `listening`: the mesh is on and only listening for an open mesh (discovery). `paused`:
// discovery was paused for a central and not resumed yet. `waiting`: a discovery that found no
// room is waiting to retry (the mesh is off). A central setting the lamp up pauses that too:
// its setup takes the heap the retry would need, so retries while it stays only fail; paused,
// the lamp tries again the moment it goes, not up to a minute later (#1650 HITL: the 60 s retry
// found the room 55 s after the phone left). A central that only connects (another lamp's mesh
// BLE link, which can stay for hours) pauses neither: the retries go on.
constexpr Act step(bool central, bool setup, bool listening, bool paused, bool waiting = false) {
  if (central) return setup && (listening || waiting) && !paused ? Act::kPause : Act::kNone;
  return paused ? Act::kResume : Act::kNone;
}

// A declined discovery's cause, for its log line: the heap holds the block's bytes in total
// but not in one piece (what a freed block coming back fragmented looks like).
constexpr bool fragmented(uint32_t free_now, uint32_t largest, uint32_t block) {
  return largest < block && free_now >= block;
}

}  // namespace lm_mesh_disc_pause
