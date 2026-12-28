// An EFFECT / GROUPS / MODULE upload reassembled in RAM (main.cpp process_effect_chunk_ram).
//
// The buffer is the upload's own size, not the cap's (kRxCap, 4,608 B): a 1,967 B effect at
// 580+580 with the mesh on was refused for a 4,608 B buffer with a 4,020 B largest block (HITL
// c6-86ff9c 12-28). The frame is one ClientMessage with a single (oneof) field, so its first
// bytes (the field's key and length) give its whole size: the first window takes exactly that,
// once. Growing window by window instead would need the old and the new buffer at once
// whenever the heap can't extend in place (peak = old + new). Only a first window too short
// to hold the key and length falls back to growing. A window that can't be held is answered at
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

// The whole frame's size from its first bytes (a ClientMessage's single length-delimited
// field: key varint, length varint, then the field), or 0 when `n` bytes don't hold them.
inline size_t frame_len(const uint8_t *p, size_t n) {
  size_t i = 0;
  uint64_t v = 0;
  for (int pass = 0; pass < 2; pass++) {
    v = 0;
    for (int shift = 0;; shift += 7) {
      if (i >= n || shift > 28) return 0;
      const uint8_t b = p[i++];
      v |= (uint64_t)(b & 0x7f) << shift;
      if (!(b & 0x80)) break;
    }
    if (pass == 0 && (v & 7) != 2) return 0;  // not a length-delimited field
  }
  return i + (size_t)v;
}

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
  size_t need = s.total + n;
  if (seq == 0) {
    const size_t whole = frame_len(p, n);
    if (whole > max) {
      release(s, h);
      s.refused_id1 = id + 1;
      return Out::kTooLarge;
    }
    if (whole > need) need = whole;  // the whole frame, taken once
  }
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
  s.total += n;
  s.next_seq = seq + 1;
  if (!last) return Out::kAck;
  s.active = false;
  return Out::kDone;
}

}  // namespace lm_upload_ram
