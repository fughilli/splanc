// Host tests for the power-loss-safe save (fs_write_core.h): after every way out of a save,
// failed or not, the flash-op timing is off again (#2181: a failed save left the fs writer's
// later flash reads timed, a vTaskGetInfo each).
#include "firmware/player_app/fs_write_core.h"

#include <cassert>
#include <cerrno>
#include <cstring>
#include <string>
#include <vector>

#include "rr_case.h"

using lm_fswrite::Fail;

namespace {

int g_task_a, g_task_b;  // two tasks: the fs writer and another
void *const kWriter = &g_task_a;
void *const kOther = &g_task_b;
void *volatile g_owner = nullptr;  // lm_fsft_task

// A file system whose step `fail_at` fails; it records whether each flash-touching step was
// timed, as fs_flash_time.cpp would have decided it for the writer.
struct FakeIo {
  enum Step { kNone, kOpen, kWrite, kSync, kClose, kRename } fail_at = kNone;
  std::vector<bool> timed;  // one per step reached
  std::vector<std::string> removed;
  int file = 0;
  void step() { timed.push_back(lm_fswrite::timed(g_owner, kWriter)); }
  void *open(const char *) {
    step();
    return fail_at == kOpen ? nullptr : &file;
  }
  size_t write(void *, const uint8_t *, size_t n) {
    step();
    return fail_at == kWrite ? n / 2 : n;
  }
  bool flush_sync(void *) {
    step();
    return fail_at != kSync;
  }
  bool close(void *) {
    step();
    return fail_at != kClose;
  }
  bool rename(const char *, const char *) {
    step();
    return fail_at != kRename;
  }
  void remove(const char *p) { removed.push_back(p); }
};

const uint8_t kData[8] = {1, 2, 3, 4, 5, 6, 7, 8};

template <class Io>
lm_fswrite::Result save(Io &io, const char *path = "/lfs/mesh.bin") {
  g_owner = nullptr;
  return lm_fswrite::write_parts(io, &g_owner, kWriter, path, kData, 4, kData + 4, 4);
}

// After the save: a flash read by the writer (the next effect load, a stat) is not timed.
void assert_timing_off() {
  assert(g_owner == nullptr);
  assert(!lm_fswrite::timed(g_owner, kWriter));
  assert(!lm_fswrite::timed(g_owner, kOther));
}

void test_saved() {
  FakeIo io;
  const auto r = save(io);
  assert(r.fail == lm_fswrite::kOk && r.written == 8 && r.len == 8 && r.synced);
  assert(std::string(r.tmp) == "/lfs/mesh.bin.tmp");
  // Every step of the save was timed for the writer...
  assert(io.timed.size() == 6);
  for (bool t : io.timed) assert(t);
  assert(io.removed.empty());
  // ... and nothing after it.
  assert_timing_off();
}

void test_path_too_long_turns_timing_off() {
  FakeIo io;
  const std::string path = "/lfs/" + std::string(70, 'p');
  const auto r = save(io, path.c_str());
  assert(r.fail == lm_fswrite::kPathTooLong);
  assert(io.timed.empty());
  assert_timing_off();
}

void test_open_failed_turns_timing_off() {
  FakeIo io;
  io.fail_at = FakeIo::kOpen;
  const auto r = save(io);
  assert(r.fail == lm_fswrite::kOpen);
  assert(io.timed.size() == 1 && io.timed[0]);
  assert(io.removed.empty());
  assert_timing_off();
}

void test_write_failed_turns_timing_off() {
  // A short write, a failed fsync and a failed close are the same way out.
  for (auto at : {FakeIo::kWrite, FakeIo::kSync, FakeIo::kClose}) {
    FakeIo io;
    io.fail_at = at;
    const auto r = save(io);
    assert(r.fail == lm_fswrite::kWrite);
    assert(io.removed.size() == 1 && io.removed[0] == "/lfs/mesh.bin.tmp");
    for (bool t : io.timed) assert(t);
    assert_timing_off();
  }
}

void test_rename_failed_turns_timing_off() {
  FakeIo io;
  io.fail_at = FakeIo::kRename;
  const auto r = save(io);
  assert(r.fail == lm_fswrite::kRename);
  assert(io.timed.size() == 6 && io.timed.back());
  assert(io.removed.size() == 1);
  assert_timing_off();
}

// Sets errno at the step that fails; its close and remove set others, as a real one may.
struct Full : FakeIo {
  bool close_fails_too = false;
  void *open(const char *p) { return fail(FakeIo::open(p)); }
  size_t write(void *f, const uint8_t *p, size_t n) { return fail(FakeIo::write(f, p, n), kWrite); }
  bool flush_sync(void *f) { return fail(FakeIo::flush_sync(f), kSync); }
  bool close(void *f) {
    const bool ok = FakeIo::close(f);
    errno = fail_at == kClose ? ENOSPC : EIO;
    return ok && !close_fails_too;
  }
  bool rename(const char *a, const char *b) { return fail(FakeIo::rename(a, b), kRename); }
  void remove(const char *p) {
    FakeIo::remove(p);
    errno = ENOENT;
  }
  template <class T>
  T fail(T v, Step s = kOpen) {
    if (fail_at == s) errno = ENOSPC;
    return v;
  }
};

// The cause of a failed save is the first failed step's, whatever the clean-up sets after it.
void test_error_is_the_first_failure() {
  for (auto at : {FakeIo::kOpen, FakeIo::kWrite, FakeIo::kSync, FakeIo::kClose, FakeIo::kRename}) {
    Full io;
    io.fail_at = at;
    const auto r = save(io);
    assert(r.fail != lm_fswrite::kOk && r.err == ENOSPC);
  }
  Full both;  // the close fails as well, with another cause: the first one counts
  both.fail_at = FakeIo::kSync;
  both.close_fails_too = true;
  assert(save(both).err == ENOSPC);
  Full good;
  assert(save(good).err == 0);
}

// A failed save, then a good one: the second is timed in full, then off again (the owner is
// not left over from the first, and not cleared early by it).
void test_failed_then_saved() {
  FakeIo bad;
  bad.fail_at = FakeIo::kRename;
  save(bad);
  assert_timing_off();
  FakeIo good;
  assert(save(good).fail == lm_fswrite::kOk);
  for (bool t : good.timed) assert(t);
  assert_timing_off();
}

// Only the writer is timed while a save runs: another task's flash reads are not.
void test_only_the_writer_is_timed() {
  struct Peek : FakeIo {
    bool other_timed = true;
    void *open(const char *p) {
      other_timed = lm_fswrite::timed(g_owner, kOther);
      return FakeIo::open(p);
    }
  } io;
  g_owner = nullptr;
  lm_fswrite::write_parts(io, &g_owner, kWriter, "/lfs/a", kData, 8, nullptr, 0);
  assert(io.timed.size() == 5 && io.timed[0]);  // Peek's own open ran
  assert(!io.other_timed);
  assert_timing_off();
}

// No timing slot (the P4): the save works, nothing is timed.
void test_no_owner_slot() {
  FakeIo io;
  const auto r = lm_fswrite::write_parts(io, nullptr, kWriter, "/lfs/a", kData, 8, nullptr, 0);
  assert(r.fail == lm_fswrite::kOk && r.written == 8);
  for (bool t : io.timed) assert(!t);
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "fs_write_core",
                      {
                          {"saved", test_saved},
                          {"path_too_long_turns_timing_off", test_path_too_long_turns_timing_off},
                          {"open_failed_turns_timing_off", test_open_failed_turns_timing_off},
                          {"write_failed_turns_timing_off", test_write_failed_turns_timing_off},
                          {"rename_failed_turns_timing_off", test_rename_failed_turns_timing_off},
                          {"failed_then_saved", test_failed_then_saved},
                          {"only_the_writer_is_timed", test_only_the_writer_is_timed},
                          {"no_owner_slot", test_no_owner_slot},
                          {"error_is_the_first_failure", test_error_is_the_first_failure},
                      });
}
