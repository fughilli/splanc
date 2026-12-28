// An EFFECT / GROUPS / MODULE upload reassembled in RAM (main.cpp process_effect_chunk_ram).
//
// The buffer grows to what has arrived, window by window, instead of being taken at the cap
// (kRxCap, 4,608 B) on the first window: an upload needs its own size in one piece, not the
// cap's (a 1,967 B effect at 580+580 with the mesh on was refused for a 4,608 B buffer with a
// 4,020 B largest block; HITL c6-86ff9c 12-28). A window that can't be held is answered at
// once (kNoMemory -> error{no_memory}), never dropped: over Bluetooth a dropped window left
// the phone waiting 44.6 s for a reply that never came. Its later windows (a flow-controlled
// client has several in flight) are dropped without a reply, as after effect_too_large, since
// the client already has its answer.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace lm_upload_ram {

enum class Out {
  kAck,       // window held: answer chunk_ack
  kDone,      // the last window: buf/total hold the whole frame (take() it)
  kTooLarge,  // outgrew `max`: answer error{effect_too_large}
  kNoMemory,  // no heap to hold it: answer error{no_memory}
  kDrop,      // out of order / no upload open: drop the connection (a protocol error)
  kIgnore,    // a later window of a refused upload: no reply
};

struct Hooks {
  void *(*realloc_fn)(void *, size_t);
  void (*free_fn)(void *);
};

struct State {
  uint8_t *buf = nullptr;
  size_t cap = 0;
  size_t total = 0;
  uint32_t next_seq = 0;
  int kind = -1;
  bool active = false;
  uint32_t refused_id1 = 0;  // the refused upload's id + 1 (0: none)
};

inline void release(State &s, const Hooks &h) {
  if (s.buf != nullptr) h.free_fn(s.buf);
  s.buf = nullptr;
  s.cap = 0;
  s.total = 0;
  s.active = false;
}

// The finished frame, handed to the caller (who frees it with Hooks::free_fn).
inline uint8_t *take(State &s) {
  uint8_t *b = s.buf;
  s.buf = nullptr;
  s.cap = 0;
  s.active = false;
  return b;
}

inline Out window(State &s, const Hooks &h, uint32_t id, uint32_t seq, bool last, int kind, const uint8_t *p,
                  size_t n, size_t max) {
  if (seq != 0 && s.refused_id1 == id + 1) return Out::kIgnore;
  if (seq == 0) {
    release(s, h);
    s.refused_id1 = 0;
    s.next_seq = 0;
    s.kind = kind;
    s.active = true;
  } else if (!s.active || seq != s.next_seq || kind != s.kind) {
    release(s, h);
    return Out::kDrop;
  }
  if (s.total + n > max) {
    release(s, h);
    s.refused_id1 = id + 1;
    return Out::kTooLarge;
  }
  const size_t need = s.total + n;
  if (need > s.cap || s.buf == nullptr) {
    void *nb = h.realloc_fn(s.buf, need > 0 ? need : 1);
    if (nb == nullptr) {
      release(s, h);
      s.refused_id1 = id + 1;
      return Out::kNoMemory;
    }
    s.buf = static_cast<uint8_t *>(nb);
    s.cap = need > 0 ? need : 1;
  }
  if (n > 0) memcpy(s.buf + s.total, p, n);
  s.total = need;
  s.next_seq = seq + 1;
  if (!last) return Out::kAck;
  s.active = false;
  return Out::kDone;
}

}  // namespace lm_upload_ram
