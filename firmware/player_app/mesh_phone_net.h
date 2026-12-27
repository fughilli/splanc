// The safety net for a lamp whose mesh leaves too little memory for a phone (C6).
//
// A lamp near the mesh's LED limit has about 1 KB of DMA memory left while a phone is
// connected. When memory is refused then, answers don't get out: the lamp is visible, takes
// the connection and says nothing (1.19.5, 580+580 LEDs, no Wi-Fi: more than ten minutes). A
// lamp must always answer, so then its mesh goes off and gives its 55 KB back; the membership
// stays stored, the lights go on, and the mesh starts again once the phones have gone. This
// file decides when; mesh_glue.h does it. No memory needed: counters.
//
// It judges the outcome, not the cause: a connected phone has asked, something was refused
// since its last whole answer, and no whole answer came (or one is known to have lost a piece).
// Ten seconds of that, or a connection that ends like that, is a strike; two are enough. So is
// a refused connection that ends before anything arrives. Without a phone nothing counts.
#pragma once

#include <cstdint>

namespace lm_mesh_phone_net {

constexpr int64_t kSilentMs = 10 * 1000;    // unanswered this long: a strike, and again
constexpr uint32_t kStrikes = 2;            // fire
constexpr int64_t kRowMs = 10 * 60 * 1000;  // a strike counts this long
constexpr int64_t kLeaveMs = 400;           // from telling the mesh to going off (the note's airtime)
constexpr int64_t kWaitMs = 3 * 60 * 1000;  // no phone for this long: the mesh may come back
constexpr int64_t kWaitMaxMs = 30 * 60 * 1000;     // doubled when it fires again, up to this
constexpr int64_t kForgetMs = 24 * 3600 * 1000LL;  // a day without firing: back to kWaitMs
constexpr int64_t kOffMaxMs = 60 * 60 * 1000;  // off this long: back at the first moment without a phone
constexpr int64_t kRetryMs = 60 * 1000;        // no room to start: again after this

// What a connection takes from the heap when it starts (firmware/blehost/ble_ffi.rs
// PLAYER_RX_CAP, PLAYER_TX_BUF_CAP; player_ble_poll's frame). Without one of them the lamp is
// deaf or mute until the phone connects again.
constexpr bool is_phone_buffer(uint32_t size) { return size == 3844 || size == 2052 || size == 1536; }

// Refusals since boot (main.cpp lm_heap_refused).
struct Refused {
  uint32_t all;      // of any size
  uint32_t pieces;   // a piece of an answer, on its way to the Bluetooth controller
  uint32_t buffers;  // is_phone_buffer
};

// Counts the answers that arrived whole. The controller acknowledges the pieces it was given;
// a piece that found no memory was never given to it, so the acknowledgement alone says
// nothing. Nor does it when the answer's buffer is missing: then nothing was sent at all.
struct Answers {
  bool waiting = false, whole = true;
  bool broken = false;   // this phone's answer lost a piece, or it has no buffers: it waits in vain
  bool buffers = true;   // this phone's buffers were there
  uint32_t delivered = 0;
  Refused last = {};

  // Each loop pass: is an answer waiting to be acknowledged, and is a phone there.
  void step(bool wait, bool phone, const Refused &r) {
    if (!phone) buffers = true, broken = false;
    if (r.pieces != last.pieces) whole = false, broken = phone;
    if (r.buffers != last.buffers && phone) buffers = false, broken = true;
    last = r;
    if (waiting && !wait && phone && whole && buffers) delivered++, broken = false;
    if (!wait) whole = true;
    waiting = wait;
  }
};

struct In {
  int64_t now_ms;
  bool member;         // the mesh is on, as a member (not only listening)
  bool phone;          // a Bluetooth central is connected
  uint32_t refused;    // Refused::all
  uint32_t delivered;  // Answers::delivered
  bool broken;         // Answers::broken
  int64_t asked_ms;    // when a phone last sent anything (the lamp may not have been able to read it)
};

enum class Act { kNone, kTell, kOff, kOn };

struct Net {
  // this connection
  bool phone = false, heard = false, silent = false, struck = false, answered = false;
  uint32_t refused0 = 0, delivered0 = 0;  // at its start or its last whole answer
  int64_t answer_at = 0, silent_since = 0;
  uint32_t strikes = 0;
  int64_t strike_at = 0;
  // off
  bool telling = false, off = false;
  int64_t tell_at = 0, off_at = 0, quiet_since = 0, next_try = 0, fired_at = 0;
  int64_t first = kWaitMs;  // the first wait (a test shortens it)
  int64_t wait = kWaitMs;
  uint32_t fired = 0, back = 0;

  Act step(const In &in) {
    watch(in);
    if (off) {
      if (in.member) {  // on again some other way (the app's join)
        off = false;
        strikes = 0;
        return Act::kNone;
      }
      if (in.phone || in.now_ms < next_try) return Act::kNone;
      if (in.now_ms - quiet_since < wait && in.now_ms - off_at < kOffMaxMs) return Act::kNone;
      next_try = in.now_ms + kRetryMs;
      return Act::kOn;  // then came_back() if it started
    }
    if (!in.member) {
      telling = false;
      strikes = 0;
      return Act::kNone;
    }
    if (telling) {
      if (in.now_ms - tell_at < kLeaveMs) return Act::kNone;
      telling = false;
      off = true;
      off_at = next_try = quiet_since = in.now_ms;
      return Act::kOff;
    }
    if (strikes < kStrikes) return Act::kNone;
    wait = fired != 0 && in.now_ms - fired_at < kForgetMs ? (wait * 2 < kWaitMaxMs ? wait * 2 : kWaitMaxMs) : first;
    fired++;
    fired_at = tell_at = in.now_ms;
    telling = true;
    return Act::kTell;
  }

  void came_back() {
    off = false;
    back++;
    strikes = 0;
  }

 private:
  void strike(int64_t now) {
    strikes++;
    strike_at = now;
    struck = true;
  }
  void watch(const In &in) {
    if (strikes != 0 && in.now_ms - strike_at >= kRowMs) strikes = 0;
    if (!in.phone) {
      if (phone) {
        quiet_since = in.now_ms;
        if (silent ? !struck : !heard && in.refused != refused0) strike(in.now_ms);
        if (!silent && answered) strikes = 0;  // a phone that got what it asked for
      }
      phone = heard = silent = answered = false;
      refused0 = in.refused;
      delivered0 = in.delivered;
      answer_at = in.now_ms;
      return;
    }
    phone = true;
    if (in.asked_ms > answer_at) heard = true;
    if (in.delivered != delivered0) {
      delivered0 = in.delivered;
      refused0 = in.refused;
      answer_at = in.now_ms;
      answered = true;
    }
    const bool now_silent = in.refused != refused0 && (in.broken || in.asked_ms > answer_at);
    if (now_silent && !silent) {
      silent_since = in.now_ms;
      struck = false;
    }
    silent = now_silent;
    if (silent && in.now_ms - silent_since >= kSilentMs) {
      strike(in.now_ms);
      silent_since = in.now_ms;
    }
  }
};

}  // namespace lm_mesh_phone_net
