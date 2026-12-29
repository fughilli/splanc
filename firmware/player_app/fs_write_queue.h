// The pending littlefs writes (ctrldrop C13): the player queues a whole-file write or a
// removal here and a low-priority writer task does it later, so a flash write never holds
// loopTask (the netstack / wss / mesh task) for its 15-200 ms.
//
// Pure bookkeeping, host-tested (fs_write_queue_test.cc): no allocation, no locking. The
// caller builds an op on the heap (fs_wq::make), takes its lock around put / find / begin /
// end, and frees what they hand back outside the lock.
//
// - Latest wins per path: a queued op for the same path is displaced (it never reaches the
//   flash) and the new op goes to the TAIL, after everything queued before it, so ops reach
//   the flash in the order of their last update (a new fx.pb, then the old selection's
//   removal, stays in that order).
// - Read-through: find() is the newest pending state of a path (queued, else in flight);
//   a reader serves it instead of the flash, so a get after a set sees the set.
// - One op in flight at a time: begin() moves the head out of the queue (still visible to
//   find() until end()), whoever calls it, the writer task or a drain before a reboot.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

namespace fs_wq {

// One pending op, a single heap block: the header, the NUL-terminated path, the data. A
// lent op (make_lent) holds no data: `ext` points at a buffer the caller lent it (the FX aux
// region's half, tag `lent`), given back when the op is freed (the caller's free does that).
struct Op {
  uint32_t len;     // data bytes (0 for a removal)
  uint8_t remove;   // 1: remove the file
  uint8_t lent;     // 0: the data follows the path; else the lender's tag (ext)
  const uint8_t *ext;
  uint8_t path_len;
  char path[1];     // path_len + 1 bytes, then the data
  const uint8_t *data() const { return ext != nullptr ? ext : reinterpret_cast<const uint8_t *>(path) + path_len + 1; }
  // Only a copied op's own bytes are writable (make fills them); a lent op's are the lender's.
  uint8_t *data() { return ext != nullptr ? nullptr : reinterpret_cast<uint8_t *>(path) + path_len + 1; }
};

inline size_t op_size(size_t path_len, size_t len) { return offsetof(Op, path) + path_len + 1 + len; }

// A write of `a ++ b` (or a removal) to `path`, on the heap through `alloc`; nullptr when the
// path is too long or there is no heap.
template <typename Alloc>
Op *make(Alloc alloc, const char *path, const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len,
         bool remove) {
  const size_t pl = strlen(path);
  if (pl == 0 || pl > 255) return nullptr;
  const size_t len = remove ? 0 : a_len + b_len;
  Op *op = static_cast<Op *>(alloc(op_size(pl, len)));
  if (op == nullptr) return nullptr;
  op->len = (uint32_t)len;
  op->remove = remove ? 1 : 0;
  op->lent = 0;
  op->ext = nullptr;
  op->path_len = (uint8_t)pl;
  memcpy(op->path, path, pl + 1);
  if (!remove) {
    if (a_len) memcpy(op->data(), a, a_len);
    if (b_len) memcpy(op->data() + a_len, b, b_len);
  }
  return op;
}

// A write of `len` bytes at `data` that the caller lends the op (no copy: a header and the
// path on the heap), tagged `tag` (non-zero) so the free that ends the op gives it back. The
// caller keeps `data` unchanged until then; the write itself is the same (temp file, sync,
// rename).
template <typename Alloc>
Op *make_lent(Alloc alloc, const char *path, const uint8_t *data, size_t len, uint8_t tag) {
  const size_t pl = strlen(path);
  if (pl == 0 || pl > 255 || tag == 0 || data == nullptr) return nullptr;
  Op *op = static_cast<Op *>(alloc(op_size(pl, 0)));
  if (op == nullptr) return nullptr;
  op->len = (uint32_t)len;
  op->remove = 0;
  op->lent = tag;
  op->ext = data;
  op->path_len = (uint8_t)pl;
  memcpy(op->path, path, pl + 1);
  return op;
}

template <int N>
class Queue {
 public:
  // Queue `op`. A queued (not in-flight) op for the same path is displaced into *displaced
  // (free it; nullptr if none). false: the queue is full (op is not taken: write it in place).
  bool put(Op *op, Op **displaced) {
    *displaced = nullptr;
    for (int i = 0; i < n_; i++) {
      if (same(q_[i], op)) {
        *displaced = q_[i];
        for (int j = i; j + 1 < n_; j++) q_[j] = q_[j + 1];
        n_--;
        break;
      }
    }
    if (n_ >= N) return false;  // (never after a displacement)
    q_[n_++] = op;
    return true;
  }

  // put(), but queued right after the last queued op for `after_a` / `after_b` (either may be
  // nullptr), or at the HEAD when neither is queued: written next, ahead of everything queued
  // before it (a mesh_look.bin record follows its fx.pb with nothing in between). The other
  // ops keep their order.
  bool put_next(Op *op, Op **displaced, const char *after_a, const char *after_b) {
    if (!put(op, displaced)) return false;
    int at = 0;
    for (int i = 0; i < n_ - 1; i++) {
      if ((after_a != nullptr && strcmp(q_[i]->path, after_a) == 0) ||
          (after_b != nullptr && strcmp(q_[i]->path, after_b) == 0)) {
        at = i + 1;
      }
    }
    for (int j = n_ - 1; j > at; j--) q_[j] = q_[j - 1];
    q_[at] = op;
    return true;
  }

  // The newest pending op for `path` (queued, else in flight), or nullptr: read the flash.
  const Op *find(const char *path) const {
    for (int i = n_ - 1; i >= 0; i--) {
      if (strcmp(q_[i]->path, path) == 0) return q_[i];
    }
    if (flight_ != nullptr && strcmp(flight_->path, path) == 0) return flight_;
    return nullptr;
  }

  // A synchronous write / removal of `path` supersedes its queued op: returned (free it), or
  // nullptr. An op in flight is not touched (in_flight: wait for it).
  Op *drop(const char *path) {
    for (int i = 0; i < n_; i++) {
      if (strcmp(q_[i]->path, path) == 0) {
        Op *op = q_[i];
        for (int j = i; j + 1 < n_; j++) q_[j] = q_[j + 1];
        n_--;
        return op;
      }
    }
    return nullptr;
  }
  bool in_flight(const char *path) const { return flight_ != nullptr && strcmp(flight_->path, path) == 0; }

  // A queued (not in-flight) op of `path` lent under `tag`, taken out to be freed (its lender
  // gets the buffer back), or nullptr. A newer write of the same path must follow (its file is
  // then the newest one; the flash keeps the older whole file until then, never a torn one),
  // so only the caller's own path: other lent saves (a store entry, a keypoint) have none.
  Op *drop_lent(uint8_t tag, const char *path) {
    for (int i = 0; i < n_; i++) {
      if (q_[i]->lent == tag && strcmp(q_[i]->path, path) == 0) {
        Op *op = q_[i];
        for (int j = i; j + 1 < n_; j++) q_[j] = q_[j + 1];
        n_--;
        return op;
      }
    }
    return nullptr;
  }

  // The next op to do (moved out of the queue, still found by find()), or nullptr when the
  // queue is empty or an op is already in flight.
  Op *begin() {
    if (flight_ != nullptr || n_ == 0) return nullptr;
    flight_ = q_[0];
    for (int j = 0; j + 1 < n_; j++) q_[j] = q_[j + 1];
    n_--;
    return flight_;
  }

  // begin(), for the queued op of `path` (out of order; the others keep theirs): nullptr when
  // it isn't queued or an op is already in flight.
  Op *begin_path(const char *path) {
    if (flight_ != nullptr) return nullptr;
    for (int i = 0; i < n_; i++) {
      if (strcmp(q_[i]->path, path) == 0) {
        flight_ = q_[i];
        for (int j = i; j + 1 < n_; j++) q_[j] = q_[j + 1];
        n_--;
        return flight_;
      }
    }
    return nullptr;
  }

  // The in-flight op is on the flash: returned to be freed.
  Op *end() {
    Op *op = flight_;
    flight_ = nullptr;
    return op;
  }

  bool idle() const { return n_ == 0 && flight_ == nullptr; }
  bool busy() const { return flight_ != nullptr; }
  int queued() const { return n_; }

  // Data bytes not yet on the flash (the effect store's space check counts them).
  size_t pending_bytes(size_t block) const {
    size_t s = 0;
    for (int i = 0; i < n_; i++) s += ((q_[i]->len + block - 1) / block) * block;
    if (flight_ != nullptr) s += ((flight_->len + block - 1) / block) * block;
    return s;
  }

 private:
  static bool same(const Op *a, const Op *b) {
    return a->path_len == b->path_len && memcmp(a->path, b->path, a->path_len) == 0;
  }
  Op *q_[N] = {};
  Op *flight_ = nullptr;
  int n_ = 0;
};

// One writer step: take the next op under the lock, do it (`apply`) outside it, end it and
// free it. 1: an op was done; 0: nothing queued; -1: another caller has one in flight.
template <int N, typename Lock, typename Unlock, typename Apply, typename Free>
int step(Queue<N> &q, Lock lock, Unlock unlock, Apply apply, Free release) {
  lock();
  const bool busy = q.busy();
  Op *op = q.begin();
  unlock();
  if (op == nullptr) return busy ? -1 : 0;
  apply(*op);
  lock();
  q.end();
  unlock();
  release(op);
  return 1;
}

// step() for the queued op of `path` only (a save that must be on the flash before its
// answer). 1: done; 0: not queued; -1: another op is in flight.
template <int N, typename Lock, typename Unlock, typename Apply, typename Free>
int step_path(Queue<N> &q, const char *path, Lock lock, Unlock unlock, Apply apply, Free release) {
  lock();
  const bool busy = q.busy();
  Op *op = q.begin_path(path);
  unlock();
  if (op == nullptr) return busy ? -1 : 0;
  apply(*op);
  lock();
  q.end();
  unlock();
  release(op);
  return 1;
}

// Everything pending onto the flash, on the calling task (a planned reboot / an OTA
// hand-off: the writer task may never run again). An op the writer task has in flight is
// waited for (`wait`, at most `max_waits` times). true: the queue is empty.
template <int N, typename Lock, typename Unlock, typename Apply, typename Free, typename Wait>
bool drain(Queue<N> &q, Lock lock, Unlock unlock, Apply apply, Free release, Wait wait, int max_waits) {
  for (;;) {
    const int r = step(q, lock, unlock, apply, release);
    if (r == 0) return true;
    if (r < 0) {
      if (max_waits-- <= 0) return false;
      wait();
    }
  }
}

// Aging (main.cpp fs_wq_loop_pass): the priority a starved writer task is lifted to, given
// loopTask's current priority, the render task's and the writer's own. Never render's or
// above (loopTask runs AT render's priority during a wss session, #371: a writer there would
// take turns with frames), and 0 when that is no lift at all (the writer already runs there).
inline unsigned lift_prio(unsigned loop_prio, unsigned render_prio, unsigned writer_prio) {
  unsigned p = loop_prio;
  if (render_prio == 0) return 0;
  if (p >= render_prio) p = render_prio - 1;
  return p > writer_prio ? p : 0;
}

}  // namespace fs_wq
