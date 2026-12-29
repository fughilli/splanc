// The power-loss-safe save (temp file, fsync, rename) as one header-only sequence, with the
// file calls passed in (fs_write_core_test.cc drives every way out of it on the host).
//
// It also owns the flash-op timing of fs_flash_time.cpp for the length of the save: the
// timing follows the task named in `*owner`, and every flash erase or program of that task
// costs a clock read and a vTaskGetInfo each side. The owner is set at the start and cleared
// on EVERY way out (#2181: a failed save, at any of its four early returns, left it set, so the
// fs writer's later flash operations stayed timed).
#ifndef FIRMWARE_PLAYER_APP_FS_WRITE_CORE_H_
#define FIRMWARE_PLAYER_APP_FS_WRITE_CORE_H_

#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

namespace lm_fswrite {

// Whether a flash operation on task `me` is timed (fs_flash_time.cpp's one rule).
inline bool timed(void *owner, void *me) { return owner != nullptr && owner == me; }

// Sets the timing owner for its scope and clears it on every way out.
class TimingOwner {
 public:
  TimingOwner(void *volatile *slot, void *me) : slot_(slot) {
    if (slot_ != nullptr) *slot_ = me;
  }
  ~TimingOwner() { end(); }
  void end() {
    if (slot_ != nullptr) *slot_ = nullptr;
    slot_ = nullptr;
  }
  TimingOwner(const TimingOwner &) = delete;
  TimingOwner &operator=(const TimingOwner &) = delete;

 private:
  void *volatile *slot_;
};

enum Fail : uint8_t { kOk = 0, kPathTooLong, kOpen, kWrite, kRename };

struct Result {
  Fail fail = kOk;
  size_t written = 0;  // bytes written to the temp file
  size_t len = 0;      // bytes asked for (data + more)
  bool synced = false;
  int err = 0;         // errno of the first step that failed (0: it set none)
  char tmp[64] = {};  // the temp file's name (for the caller's log lines)
};

// `Io`: void *open(const char *path)  (nullptr: failed)
//       size_t write(void *f, const uint8_t *p, size_t n)
//       bool flush_sync(void *f)       (fflush + fsync)
//       bool close(void *f)
//       bool rename(const char *from, const char *to)
//       void remove(const char *path)
// `owner` / `me`: the timing owner slot (nullptr: no timing) and this task.
template <class Io>
Result write_parts(Io &io, void *volatile *owner, void *me, const char *path, const uint8_t *data, size_t len,
                   const uint8_t *more, size_t more_len) {
  TimingOwner own(owner, me);
  Result r;
  r.len = len + more_len;
  const int pn = snprintf(r.tmp, sizeof r.tmp, "%s.tmp", path);
  if (pn < 0 || (size_t)pn >= sizeof r.tmp) {
    r.fail = kPathTooLong;
    return r;
  }
  // Taken right after the step: the later close and remove would replace it.
  const auto failed = [&r] {
    if (r.err == 0) r.err = errno;
  };
  errno = 0;
  void *f = io.open(r.tmp);
  if (f == nullptr) {
    failed();
    r.fail = kOpen;
    return r;
  }
  errno = 0;
  r.written = io.write(f, data, len);
  if (r.written == len && more_len > 0) r.written += io.write(f, more, more_len);
  if (r.written != r.len) failed();
  // Force the data + its metadata out to flash before it is swapped in. Without this the
  // rename can commit ahead of the file's own contents, so a reset in the window would leave
  // the new name pointing at a short/empty file.
  r.synced = io.flush_sync(f);
  if (!r.synced) failed();
  const bool closed = io.close(f);
  if (!closed) failed();
  if (!closed || r.written != r.len || !r.synced) {
    io.remove(r.tmp);
    r.fail = kWrite;
    return r;
  }
  errno = 0;
  if (!io.rename(r.tmp, path)) {
    failed();
    io.remove(r.tmp);
    r.fail = kRename;
    return r;
  }
  return r;
}

}  // namespace lm_fswrite

#endif  // FIRMWARE_PLAYER_APP_FS_WRITE_CORE_H_
