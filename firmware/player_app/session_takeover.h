// Session takeover policy (#444): when may a NEW client take over the live wss session?
//
// A netstack player serves one wss session (the cert-trust page GET needs that same slot).
// It used to RST-refuse every other client for as long as that session stayed open, so an
// idle agent bridge or a forgotten tab locked the phone out of the fixture. Now a newcomer
// takes over a session that is IDLE:
//   - no client MESSAGE (a binary frame) for kIdleMs — pongs to the server's keepalive
//     pings and bare TCP ACKs don't count, and neither do keepalive-only messages
//     (counts_as_activity: a time_sync_ping), so a connected-but-unused client is idle; and
//   - the app has nothing in progress that must not be cut (lm_ws_session_busy): never an
//     upload or an update (Busy::kHold); a mapping or test pattern, an FX-debugger pause or
//     a video stream (Busy::kBusy) only while its client is there: see gone().
// The old client gets a WS close kCloseCode ("taken over") + close_notify, and the slot
// re-listens once those are ACKed (or after kCloseLingerMs); the newcomer's SYN, dropped
// rather than refused by the tcp layer (tcp.rs takeover_ok), retransmits onto the fresh
// listener ~1 s later. A busy session still RST-refuses.
//
// Why heartbeats don't count: the agent and the bridge check a quiet session with a
// time_sync_ping (agent/src/liveness.ts: after 20 s of silence, every 4 s during a call).
// When those counted, each ping restarted this clock, so an otherwise unused holder was
// refusable ~75 % of the time and the lamp refused the client that wanted to use it (the
// Dec 5 show postmortem, RC1). A ping says "I'm still here", not "I'm using this".
//
// Why 15 s: well above any gap inside a live interaction (sliders, uploads, mapping and
// streams all send continuously); and short enough that a phone waits a few retries at
// most. The agent also releases its own idle sessions (45 s, agent/src/hub.ts) and never
// reconnects after a takeover until its next tool call.
//
// Pure and per-session (one Policy per wss session), so the multi-session front end (#440)
// can keep one in each Session. Host-tested: session_takeover_test.cc.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_takeover {

constexpr uint32_t kIdleMs = 15000;
// What the app has in progress for the session (lm_ws_session_busy).
enum class Busy : uint8_t { kIdle = 0, kBusy = 1, kHold = 2 };
// A quiet client gets a WebSocket ping every kPingEveryMs. A live one's WebSocket layer
// answers by itself, even when the page sends nothing; a frozen phone app doesn't, though
// its kernel still ACKs. kGonePings unanswered (the last one had 3 s) = the client is gone.
constexpr uint32_t kPingEveryMs = 15000;
constexpr uint8_t kGonePings = 3;
constexpr uint32_t kGoneMs = kGonePings * kPingEveryMs + 3000;
// A client that answers pings but hasn't sent a message for this long left its page open:
// a mapping or test pattern no longer keeps newcomers out. Long, because losing a long
// capture is worse than waiting; the app sends a message every so often during one.
constexpr uint32_t kBusyMaxMs = 30 * 60 * 1000;
// lm_ws_session_busy takes the player mutex: ask at most this often.
constexpr uint32_t kAskBusyEveryMs = 500;
// How long the takeover close frames get to be ACKed before the slot re-listens anyway.
constexpr uint32_t kCloseLingerMs = 400;
// WS close code for "taken over by another client" (RFC 6455 private range); the web/agent
// client's WS_CLOSE_TAKEN_OVER.
constexpr uint16_t kCloseCode = 4001;
// A session that has said goodbye (the peer's WS Close, or ours) hangs up by itself this
// long after our close_notify if the peer's FIN hasn't come (goodbye_overdue). A client that
// hangs up does so within milliseconds; one frozen right after its Close never does, while
// its kernel keeps ACKing, so nothing else would ever free the slot.
// 2.5 s, not 3: a client dialling meanwhile repeats its SYN 1 s and 3 s after the first.
constexpr uint32_t kGoodbyeLingerMs = 2500;
constexpr char kCloseReason[] = "taken over by another client";

struct Policy {
  uint32_t last_msg_ms = 0;    // the session's last client message (or its upgrade)
  uint32_t busy_asked_ms = 0;  // when the app was last asked (0 = not yet this quiet spell)
  uint32_t last_heard_ms = 0;  // the last byte from the client (a pong counts)
  Busy app = Busy::kBusy;      // the app's last answer
  uint8_t unanswered = 0;      // pings sent since then
  uint32_t closing_since = 0;  // a takeover close went out at (0 = none pending)

  // A WS session was just upgraded.
  void on_session_start(uint32_t now) {
    last_msg_ms = now;
    on_heard(now);
    busy_asked_ms = 0;
    app = Busy::kBusy;
    closing_since = 0;
  }
  // A client message (binary frame) arrived on the session. Callers pass only messages that
  // counts_as_activity (or a continuation frame, which belongs to a message that did).
  void on_client_message(uint32_t now) {
    last_msg_ms = now;
    busy_asked_ms = 0;
    app = Busy::kBusy;
  }
  // Bytes arrived from the client (anything: a message, a pong).
  void on_heard(uint32_t now) {
    last_heard_ms = now;
    unanswered = 0;
  }
  // A keepalive ping went out.
  void on_ping() {
    if (unanswered < 255) unanswered++;
  }
  // The client no longer counts as using the lamp, whatever it left running.
  bool gone(uint32_t now) const {
    return (unanswered >= kGonePings && now - last_heard_ms >= kGoneMs) || now - last_msg_ms >= kBusyMaxMs;
  }

  // Per loop scan: may a newcomer take the session over now? `live` = an upgraded session
  // is serving (not closing); `ask_busy()` = what the app has in progress (Busy). Only a
  // verdict: the session stays until a newcomer actually asks.
  template <class AskBusy>
  bool idle(bool live, uint32_t now, AskBusy ask_busy) {
    if (!live || closing_since != 0 || now - last_msg_ms < kIdleMs) {
      busy_asked_ms = 0;
      app = Busy::kBusy;
      return false;
    }
    if (busy_asked_ms == 0 || now - busy_asked_ms >= kAskBusyEveryMs) {
      busy_asked_ms = now == 0 ? 1 : now;
      app = ask_busy();
    }
    return app == Busy::kIdle || (app == Busy::kBusy && busy_asked_ms != 0 && gone(now));
  }

  bool closing() const { return closing_since != 0; }
  void begin_close(uint32_t now) { closing_since = now == 0 ? 1 : now; }
  // Re-listen now? `acked` = nothing unacked in the send window, `slot_open` = still
  // Established (a closed slot re-listens at once).
  bool should_relisten(uint32_t now, bool acked, bool slot_open) const {
    return closing_since != 0 && (!slot_open || acked || now - closing_since > kCloseLingerMs);
  }
  void relistened() { closing_since = 0; }
};

// Per loop scan: has a closing session waited kGoodbyeLingerMs for the peer's FIN? `closing`
// = Established, our close_notify sent, the session's state not cleared yet. `since` is the
// session's clock for it (0 = not closing). Counted from the close alone: what the peer
// still sends or ACKs doesn't extend it.
inline bool goodbye_overdue(uint32_t &since, bool closing, uint32_t now) {
  if (!closing) {
    since = 0;
    return false;
  }
  if (since == 0) {
    since = now == 0 ? 1 : now;
    return false;
  }
  return now - since >= kGoodbyeLingerMs;
}

// ClientMessage arms (shared/protocol/proto/ledmapper.proto) that only keep a link alive or
// measure it: they never restart the idle clock. time_sync_ping is the agent's and the
// bridge's heartbeat (and the app's clock sync, which is not "using" the lamp either).
constexpr uint32_t kArmTimeSyncPing = 2;

// Does this client message (one binary WS message, a ClientMessage) count as activity for
// the idle clock? Keepalive-only arms don't; everything else does, including a message
// whose first tag can't be read (never let a parsing corner make a busy session idle).
inline bool counts_as_activity(const uint8_t *msg, size_t len) {
  uint32_t key = 0;
  for (size_t i = 0; i < len && i < 5; i++) {
    key |= (uint32_t)(msg[i] & 0x7f) << (7 * i);
    if ((msg[i] & 0x80) == 0) return (key >> 3) != kArmTimeSyncPing;
  }
  return true;
}

// The WS close payload (code, big-endian, then the reason). Returns its length, 0 if `cap`
// is too small.
inline size_t close_payload(uint8_t *out, size_t cap) {
  const size_t n = 2 + sizeof kCloseReason - 1;
  if (cap < n) return 0;
  out[0] = (uint8_t)(kCloseCode >> 8);
  out[1] = (uint8_t)(kCloseCode & 0xff);
  memcpy(out + 2, kCloseReason, sizeof kCloseReason - 1);
  return n;
}

}  // namespace lm_takeover
