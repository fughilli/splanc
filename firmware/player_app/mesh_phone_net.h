// The safety net for a lamp whose mesh leaves too little memory for a phone (C6).
//
// A lamp near the mesh's LED limit has about 1 KB of DMA memory left while a phone is
// connected. When memory is refused then, answers don't get out: the lamp is visible, takes
// the connection and says nothing (1.19.5, 580+580 LEDs, no Wi-Fi: more than ten minutes). A
// lamp must always answer, so then its mesh goes off and gives its 55 KB back; the membership
// stays stored, the lights go on, and the mesh starts again once the phones have gone. This
// file decides when; mesh_glue.h does it. No memory needed: counters.
//
// It asks no more than that: Bluetooth's memory refused while a phone is connected, and the
// mesh goes off at once and the link ends; the phone connects again, with memory. What the
// phone asked or got the lamp can't always know (the controller may have had no memory to
// receive the request). Three refusals within half a minute count without a phone too: it
// may not even get as far as a connection.
#pragma once

#include <cerrno>
#include <cstdint>

namespace lm_mesh_phone_net {

constexpr int64_t kConnectMs = 1000;     // a refusal this long before the phone shows as connected is its own
constexpr int64_t kAloneMs = 30 * 1000;  // without a phone: three refusals within this
constexpr int64_t kLeaveMs = 400;           // from telling the mesh to going off (the note's airtime)
constexpr int64_t kFetchMs = 1000;          // an effect on its way to the mesh: its fetch ends then ...
constexpr int64_t kBusyMs = 1700;           // ... and the mesh goes off then, loaded or not
constexpr int64_t kHoldMs = 1500;           // files wait for the phone's link to end, at most this long
constexpr int64_t kCutMs = 500;             // the link hasn't ended: ask again after this
constexpr int64_t kWaitMs = 3 * 60 * 1000;  // no phone for this long: the mesh may come back
constexpr int64_t kWaitMaxMs = 30 * 60 * 1000;     // doubled when it fires again, up to this
constexpr int64_t kForgetMs = 24 * 3600 * 1000LL;  // a day without firing: back to kWaitMs
constexpr int64_t kOffMaxMs = 60 * 60 * 1000;  // off this long: back at the first moment without a phone
constexpr int64_t kRetryMs = 60 * 1000;        // no room to start: again after this

// What Bluetooth asks for: DMA memory of 100 to 2048 B (the controller; 116 to 324 B seen), and
// what a connection takes from the heap when it starts (firmware/blehost/ble_ffi.rs
// PLAYER_RX_CAP, PLAYER_TX_BUF_CAP; player_ble_poll's frame). Not the 2 KB of a Wi-Fi upload,
// an effect's 3 KB scratch, or the 24 B refused now and then on a healthy lamp on Wi-Fi.
constexpr bool is_phone_buffer(uint32_t size) { return size == 3844 || size == 2052 || size == 1536; }
constexpr bool is_bluetooth(uint32_t size, bool dma) {
  return (dma && size >= 100 && size <= 2048) || is_phone_buffer(size);
}
// Wi-Fi's encryption asks for DMA memory too (up to 1600 B), but not for internal memory by
// name, as Bluetooth always does. Its refusals count only while a phone is connected: Wi-Fi
// alone never switches the mesh off.
constexpr bool counts(uint32_t size, bool dma, bool internal, bool phone) {
  return is_bluetooth(size, dma) && (internal || phone);
}

struct In {
  int64_t now_ms;
  bool member;       // the mesh is on, as a member (not only listening)
  bool phone;        // a Bluetooth central is connected
  uint32_t refused;  // refusals that count, since boot
  bool busy = false;  // an effect the phone was told about is on its way, or not loaded yet
};

enum class Act { kNone, kTell, kOff, kCut, kOn };

struct Net {
  static constexpr int64_t kNever = -kForgetMs;
  bool phone = false;
  uint32_t seen = 0;
  int64_t at[3] = {kNever, kNever, kNever};  // the latest refusals, newest first
  // off
  bool telling = false, off = false;
  bool cut = false;  // the phone of the refusal is still connected: its link ends (even that needs memory)
  int64_t tell_at = 0, off_at = 0, cut_at = 0, quiet_since = 0, next_try = 0, fired_at = 0;
  int64_t first = kWaitMs;  // the first wait (a test shortens it)
  int64_t wait = kWaitMs;
  uint32_t fired = 0, back = 0;

  Act step(const In &in) {
    for (uint32_t n = in.refused - seen; n != 0; n--) {
      at[2] = at[1], at[1] = at[0], at[0] = in.now_ms;
      if (n > 3) n = 3;
    }
    seen = in.refused;
    if (phone && !in.phone) quiet_since = in.now_ms;
    phone = in.phone;
    if (!phone) cut = false;
    if (off) {
      if (cut && in.now_ms - cut_at >= kCutMs) {
        cut_at = in.now_ms;
        return Act::kCut;
      }
      if (in.member) {  // on again some other way (the app's join)
        off = false;
        clear();
        return Act::kNone;
      }
      if (in.phone || in.now_ms < next_try) return Act::kNone;
      if (in.now_ms - quiet_since < wait && in.now_ms - off_at < kOffMaxMs) return Act::kNone;
      next_try = in.now_ms + kRetryMs;
      return Act::kOn;  // then came_back() if it started
    }
    if (!in.member) {
      telling = false;
      clear();
      return Act::kNone;
    }
    if (telling) {
      if (in.now_ms - tell_at < (in.busy ? kBusyMs : kLeaveMs)) return Act::kNone;
      telling = false;
      off = true;
      cut = in.phone;
      cut_at = in.now_ms - kCutMs;  // at the next step, with the mesh's memory free
      off_at = next_try = quiet_since = in.now_ms;
      return Act::kOff;
    }
    if (in.now_ms - (in.phone ? at[0] : at[2]) > (in.phone ? kConnectMs : kAloneMs)) return Act::kNone;
    wait = fired != 0 && in.now_ms - fired_at < kForgetMs ? (wait * 2 < kWaitMaxMs ? wait * 2 : kWaitMaxMs) : first;
    fired++;
    fired_at = tell_at = in.now_ms;
    telling = true;
    return Act::kTell;
  }

  // The mesh starts: what was refused before is no reason now.
  void clear() { at[0] = at[1] = at[2] = kNever; }
  // Files wait in the queue: writing one can hold the loop for a second, and the phone waits.
  bool holds_files(int64_t now_ms) const { return telling || (cut && now_ms - off_at < kHoldMs); }
  // While it is off an app's join, create or leave is refused (netstack_transport.cpp
  // lm_mesh_app): starting the mesh for it, short of memory, could miss the stored
  // membership and the new one would replace it.
  bool refuses_app() const { return off; }
  // No stored membership could be read to come back to. Only when there is no file is the
  // lamp free for a new mesh; one that didn't open (no memory for it) is tried again.
  void nothing_read(int err) {
    if (err == ENOENT) no_membership();
  }
  void no_membership() {
    off = false;
    clear();
  }
  void came_back() {
    off = false;
    back++;
    clear();
  }
};

}  // namespace lm_mesh_phone_net
