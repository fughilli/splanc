// An EFFECT / GROUPS / MODULE upload reassembled in RAM (main.cpp process_effect_chunk_ram).
//
// The buffer is the upload's own size, not the cap's (kRxCap, 4,608 B): a 1,967 B effect at
// 580+580 with the mesh on was refused for a 4,608 B buffer with a 4,020 B largest block (HITL
// c6-86ff9c 12-28). The frame is one ClientMessage with a single (oneof) field, so its first
// bytes (the field's key and length) give its whole size: the first window takes exactly that,
// once. Growing window by window instead would need the old and the new buffer at once
// whenever the heap can't extend in place (peak = old + new). Only a first window too short
// to hold the key and length falls back to growing.
//
// First choice is no heap at all: a stage (Hooks::stage_fn, the FX aux region in main.cpp)
// that holds `max` bytes while neither deck B nor a video stream uses it. The heap buffer
// (one block, the frame's size) is the fallback, refused at window 0 when there is no such
// block: an upload is refused at its start or not at all (a 4,011 B effect at 560+560 with
// the mesh on found 9.5 KB free but a 2.5 KB largest block; HITL c6-86ff9c 12-28).
//
// A window that can't be held is answered at once (kNoMemory -> error{no_memory}), never
// dropped: over Bluetooth a dropped window left the phone waiting 44.6 s for a reply. So is
// every later window of the refused upload (kRefused: the same error again): a client that
// sends on after the error (the HITL Bluetooth tool did) must not wait for a reply either.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace lm_upload_ram {

enum class Out {
  kAck,       // window held: answer chunk_ack
  kDone,      // the last window: buf/total hold the whole frame (dispatch it, then release())
  kTooLarge,  // outgrew `max`: answer error{effect_too_large}
  kNoMemory,  // no heap to hold it: answer error{no_memory}
  kDrop,      // out of order / no upload open: drop the connection (a protocol error)
  kRefused,   // a later window of a refused upload: answer the same error (`refused`)
};

struct Hooks {
  void *(*realloc_fn)(void *, size_t);
  void (*free_fn)(void *);
  // A region of at least `n` bytes that needs no heap, or null (taken); unstage_fn gives it
  // back. Both may be null (no stage).
  uint8_t *(*stage_fn)(size_t n);
  void (*unstage_fn)();
};

struct State {
  uint8_t *buf = nullptr;
  size_t cap = 0;
  size_t total = 0;
  uint32_t next_seq = 0;
  int kind = -1;
  bool active = false;
  uint32_t refused_id1 = 0;  // the refused upload's id + 1 (0: none)
  Out refused = Out::kNoMemory;  // why it was refused (kTooLarge / kNoMemory)
  bool staged = false;           // buf is the stage, not the heap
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

// Gives the buffer back (the stage, or the heap block). After kDone the caller dispatches
// buf[0..total) and then calls this.
inline void release(State &s, const Hooks &h) {
  if (s.buf != nullptr) {
    if (s.staged) {
      if (h.unstage_fn) h.unstage_fn();
    } else {
      h.free_fn(s.buf);
    }
  }
  s.buf = nullptr;
  s.cap = 0;
  s.total = 0;
  s.active = false;
  s.staged = false;
}

inline Out refuse(State &s, const Hooks &h, uint32_t id, Out why) {
  release(s, h);
  s.refused_id1 = id + 1;
  s.refused = why;
  return why;
}

inline Out window(State &s, const Hooks &h, uint32_t id, uint32_t seq, bool last, int kind, const uint8_t *p,
                  size_t n, size_t max) {
  if (seq != 0 && s.refused_id1 == id + 1) return Out::kRefused;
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
  if (s.total + n > max) return refuse(s, h, id, Out::kTooLarge);
  size_t need = s.total + n;
  if (seq == 0) {
    const size_t whole = frame_len(p, n);
    if (whole > max) return refuse(s, h, id, Out::kTooLarge);
    if (whole > need) need = whole;  // the whole frame, taken once
    uint8_t *st = h.stage_fn ? h.stage_fn(max) : nullptr;
    if (st != nullptr) {
      s.buf = st;
      s.cap = max;  // every frame up to `max` fits: never grown
      s.staged = true;
    }
  }
  if (need > s.cap || s.buf == nullptr) {
    void *nb = h.realloc_fn(s.buf, need > 0 ? need : 1);
    if (nb == nullptr) return refuse(s, h, id, Out::kNoMemory);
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

// The whole frame the window `p`/`n` would complete as the last one, without taking it, or null
// (not the next window of the open upload, or no room). A single-window upload is `p` itself;
// otherwise the window is copied into the buffer's room after what it holds: window() writes the
// same bytes there when it takes it, and nothing reads past `total` before that (#2405: the
// transport gate looks at a whole effect before it decides to hold it).
inline const uint8_t *peek_last(State &s, uint32_t seq, int kind, const uint8_t *p, size_t n, size_t *len) {
  if (seq == 0) {
    *len = n;
    return p;
  }
  if (!s.active || seq != s.next_seq || kind != s.kind || s.buf == nullptr || s.total + n > s.cap) return nullptr;
  if (n > 0) memcpy(s.buf + s.total, p, n);
  *len = s.total + n;
  return s.buf;
}

}  // namespace lm_upload_ram
