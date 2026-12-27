// The safety net for a lamp whose mesh leaves too little memory for a phone (C6).
//
// A lamp near the mesh's LED limit has about 1 KB of DMA memory left while a phone is
// connected. When the Bluetooth controller is refused its small blocks, answers don't get out:
// the lamp is visible, takes the connection and says nothing (1.19.5, 580+580 LEDs, no Wi-Fi:
// more than ten minutes). A lamp must always answer, so then its mesh goes off and gives its
// 55 KB back; the membership stays stored, the lights go on, and the mesh starts again once
// the phones have gone. This file decides when; mesh_glue.h does it. No memory needed: counters.
//
// Measured at 580+580 and at 1024 LEDs with the mesh on: connections with three or more
// refusals and no answer after them were all silent; answered ones had none to two on v4.
#pragma once

#include <cstdint>

namespace lm_mesh_phone_net {

// What counts as a refusal (main.cpp): DMA memory of these sizes, which is what the Bluetooth
// controller asks for (116 to 324 B seen). Not an effect's 3 KB scratch or the 2 KB of a Wi-Fi
// upload, which have fallbacks, nor the 24 B refused now and then on a healthy lamp on Wi-Fi.
constexpr uint32_t kSmallest = 100;
constexpr uint32_t kSmall = 2048;
constexpr uint32_t kRefusals = 3;           // this many since the last delivered answer...
constexpr int64_t kSettleMs = 3000;         // ...and none delivered this long after the latest: fire
constexpr int64_t kNoEndMs = 10000;         // ...or, when they don't stop, this long after the first: fire
constexpr int64_t kStuckMs = 10000;         // one refusal, and an answer waits this long to be taken: fire
constexpr uint32_t kBadConns = 3;           // connections in a row that ended without their answer: fire
constexpr int64_t kStaleMs = 30 * 1000;     // refusals this long after the previous one start a new count
constexpr int64_t kRowMs = 120 * 1000;      // no phone for this long ends the row of connections
constexpr int64_t kLeaveMs = 400;           // from telling the mesh to going off (the note's airtime)
constexpr int64_t kWaitMs = 3 * 60 * 1000;  // no phone for this long: the mesh may come back
constexpr int64_t kWaitMaxMs = 30 * 60 * 1000;     // doubled when it fires again, up to this
constexpr int64_t kForgetMs = 24 * 3600 * 1000LL;  // a day without firing: back to kWaitMs
constexpr int64_t kOffMaxMs = 60 * 60 * 1000;  // off this long: back at the first moment without a phone
constexpr int64_t kRetryMs = 60 * 1000;        // no room to start: again after this

struct In {
  int64_t now_ms;
  bool member;         // the mesh is on, as a member (not only listening)
  bool phone;          // a Bluetooth central is connected
  uint32_t refused;    // refusals (kSmallest to kSmall) since boot
  uint32_t delivered;  // answers the phone has acknowledged whole since boot (Answers)
  bool stuck;          // an answer has waited kStuckMs to be acknowledged
  bool holed;          // the latest answer lost a piece (Answers)
};

// Counts the answers that arrived whole. The controller acknowledges the pieces it was given;
// a piece that found no memory was never given to it, so the acknowledgement alone says
// nothing (580+580 short of memory: every connection silent, every one "acknowledged").
struct Answers {
  bool waiting = false, whole = true;
  bool holed = false;  // the latest answer on this connection lost a piece
  uint32_t lost0 = 0, delivered = 0;

  // Each loop pass: is an answer waiting to be acknowledged, a phone there, pieces lost since boot.
  uint32_t step(bool wait, bool phone, uint32_t lost) {
    if (!phone) holed = false;
    if (lost != lost0) whole = false, holed = phone;
    lost0 = lost;
    if (waiting && !wait && phone && whole) delivered++, holed = false;
    if (!wait) whole = true;
    waiting = wait;
    return delivered;
  }
};

enum class Act { kNone, kTell, kOff, kOn };

struct Net {
  bool started = false;
  // since the last delivered answer, none more than kStaleMs after the one before
  uint32_t refused0 = 0, delivered0 = 0, seen = 0;
  int64_t first_refusal = 0, last_refusal = 0;
  // this connection
  bool phone = false, holed = false;
  uint32_t conn_refused0 = 0, conn_delivered0 = 0;
  uint32_t bad_conns = 0;
  // off
  bool telling = false, off = false;
  int64_t tell_at = 0, off_at = 0, quiet_since = 0, next_try = 0, fired_at = 0;
  int64_t first = kWaitMs;  // the first wait (a test shortens it)
  int64_t wait = kWaitMs;
  uint32_t fired = 0, back = 0;

  Act step(const In &in) {
    if (!started) {  // what was refused before the first step is no reason
      started = true;
      delivered0 = in.delivered;
      reset(in);
    }
    if (in.delivered != delivered0) {
      delivered0 = in.delivered;
      refused0 = seen = in.refused;
    }
    if (in.now_ms - last_refusal >= kStaleMs) refused0 = seen;
    if (in.refused != seen) {
      if (seen == refused0) first_refusal = in.now_ms;
      seen = in.refused;
      last_refusal = in.now_ms;
    }
    if (in.phone && !phone) {
      conn_refused0 = in.refused;
      conn_delivered0 = in.delivered;
    } else if (!in.phone && phone) {
      quiet_since = in.now_ms;
      if (holed || (in.refused != conn_refused0 && in.delivered == conn_delivered0)) {
        bad_conns++;
      } else if (in.delivered != conn_delivered0) {
        bad_conns = 0;
      }
    } else if (!in.phone && in.now_ms - quiet_since >= kRowMs) {
      bad_conns = 0;
    }
    phone = in.phone;
    holed = in.holed;

    if (off) {
      if (in.member) {  // on again some other way (the app's join)
        off = false;
        reset(in);
        return Act::kNone;
      }
      if (in.phone || in.now_ms < next_try) return Act::kNone;
      if (in.now_ms - quiet_since < wait && in.now_ms - off_at < kOffMaxMs) return Act::kNone;
      next_try = in.now_ms + kRetryMs;
      return Act::kOn;  // then came_back() if it started
    }
    if (!in.member) {
      telling = false;
      reset(in);
      return Act::kNone;
    }
    if (telling) {
      if (in.now_ms - tell_at < kLeaveMs) return Act::kNone;
      telling = false;
      off = true;
      off_at = next_try = quiet_since = in.now_ms;
      return Act::kOff;
    }
    const uint32_t n = in.refused - refused0;
    const bool silent =
        n >= kRefusals && (in.now_ms - last_refusal >= kSettleMs || in.now_ms - first_refusal >= kNoEndMs);
    if (!silent && !(n >= 1 && in.stuck) && bad_conns < kBadConns) return Act::kNone;
    wait = fired != 0 && in.now_ms - fired_at < kForgetMs ? (wait * 2 < kWaitMaxMs ? wait * 2 : kWaitMaxMs) : first;
    fired++;
    fired_at = tell_at = in.now_ms;
    telling = true;
    return Act::kTell;
  }

  void came_back(const In &in) {
    off = false;
    back++;
    reset(in);
  }

 private:
  void reset(const In &in) {
    refused0 = seen = conn_refused0 = in.refused;
    conn_delivered0 = in.delivered;
    bad_conns = 0;
  }
};

}  // namespace lm_mesh_phone_net
