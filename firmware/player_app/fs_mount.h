// Mounting the lamp's storage without ever erasing it by mistake (#2041).
//
// The littlefs port's format_if_mount_failed erases everything on ANY mount error: a single
// failed flash read or a short heap at boot cost the user their map, effects, TLS identity and
// mesh membership. Here a failed mount is retried, and only an area that is provably blank (a
// first install) is formatted. Anything else is left untouched and reported as kFailed: the
// lamp runs without storage until a later boot mounts it or the user resets it.
//
// Pure (host-tested, fs_mount_test.cc): the player, the P4's front end and the loader each
// bring the flash through `Ops`.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace lm_fs {

enum class State : uint8_t {
  kReady = 0,      // mounted, whatever it holds is there
  kFormatted = 1,  // the area was blank: a new, empty file system
  kFailed = 2,     // not mounted and not blank (or unreadable): left untouched
};

constexpr int kMountTries = 4;

// The pause before retry `n` (1-based): 20, 40, 80 ms, so a lamp whose storage is damaged
// boots 140 ms later, not seconds.
constexpr uint32_t retry_wait_ms(int n) { return 20u << (n - 1); }

// True when every byte of the area reads 0xFF. `read(off, buf, n)` returns false on an error;
// an area that can't be read is not blank.
template <typename Read>
bool all_blank(Read read, size_t size, uint8_t *buf, size_t cap) {
  if (size == 0 || cap == 0) return false;
  for (size_t off = 0; off < size;) {
    const size_t n = size - off < cap ? size - off : cap;
    if (!read(off, buf, n)) return false;
    for (size_t i = 0; i < n; i++) {
      if (buf[i] != 0xFF) return false;
    }
    off += n;
  }
  return true;
}

// Ops: bool mount(); bool blank(); bool reads_ok(); bool format(); void wait_ms(uint32_t).
// reads_ok() reads flash whose contents are known (the partition table): a flash chip that
// answers every read with 0xFF makes a full file system look blank, and must not pass for one.
template <typename Ops>
State mount_keep_data(Ops &ops) {
  for (int n = 0; n < kMountTries; n++) {
    if (n > 0) ops.wait_ms(retry_wait_ms(n));
    if (ops.mount()) return State::kReady;
  }
  if (!ops.reads_ok() || !ops.blank() || !ops.reads_ok()) return State::kFailed;
  return ops.format() && ops.mount() ? State::kFormatted : State::kFailed;
}

}  // namespace lm_fs
