// A map / topology upload's reply, held until its flash commit is done (main.cpp).
//
// The player answers a map upload with result_ready once the map is live, but the writer task
// commits it to the flash later (fs_map_save). An app that hears "saved" before the commit
// can't tell a save that fails afterwards (flash full, write error) or a power cut in between:
// so the reply waits here until the commit's result, and then goes out as it was (stored) or
// as an error (not stored: the previous map is kept). loopTask runs on meanwhile.
//
// One slot per kind (0 map, 1 topology). Header-only, no allocation: host-tested
// (map_reply_test.cc).
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace map_reply {

constexpr size_t kCap = 128;  // a result_ready{map_id} (an id is at most 48 B)

struct Slot {
  bool held = false;
  uint32_t seq = 0;  // the held upload's commit (its UploadCommit carries the same number)
  uint32_t next = 1;
  uint8_t src = 0;  // the connection that sent the upload (g_kiosk_src)
  uint16_t len = 0;
  uint8_t bytes[kCap];
};

enum class Out : uint8_t {
  kNone,       // nothing to send
  kReply,      // send the held reply (the save is on the flash)
  kError,      // send an error: the save failed, the previous one is kept
  kSuperseded  // a newer upload of the same kind took the slot: tell the older one it isn't kept
};

// What to send, and where.
struct Release {
  Out out = Out::kNone;
  uint8_t src = 0;
  uint16_t len = 0;  // kReply: bytes in `bytes`
  uint8_t bytes[kCap];
};

// The number the next held upload's commit carries (main.cpp puts it in its UploadCommit
// before queueing it, then holds the reply with it).
inline uint32_t next_seq(const Slot &s) { return s.next; }

// Hold `reply` (from `src`) until the commit numbered `seq` (next_seq). false: too big to
// hold (the caller answers at once, as before). A reply already held for this kind comes back
// in `prev` as kSuperseded: the newer upload replaces it.
inline bool hold(Slot &s, uint32_t seq, uint8_t src, const uint8_t *reply, size_t len, Release *prev) {
  if (prev != nullptr) prev->out = Out::kNone;
  s.next = seq + 1;
  if (len == 0 || len > kCap) return false;
  if (s.held && prev != nullptr) {
    prev->out = Out::kSuperseded;
    prev->src = s.src;
    prev->len = 0;
  }
  s.held = true;
  s.seq = seq;
  s.src = src;
  s.len = (uint16_t)len;
  memcpy(s.bytes, reply, len);
  return true;
}

// The commit numbered `seq` finished: `ok` the save is on the flash. Only the held upload's own
// commit releases it: an older one that was already being written when a newer upload came
// releases nothing (the newer reply waits for its own commit).
inline Release done(Slot &s, uint32_t seq, bool ok) {
  Release r;
  if (!s.held || s.seq != seq) return r;
  r.src = s.src;
  if (ok) {
    r.out = Out::kReply;
    r.len = s.len;
    memcpy(r.bytes, s.bytes, s.len);
  } else {
    r.out = Out::kError;
  }
  s.held = false;
  return r;
}

}  // namespace map_reply
