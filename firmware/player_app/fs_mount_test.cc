#include "firmware/player_app/fs_mount.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

#include <initializer_list>

namespace {

struct Fake {
  int fail_mounts = 0;  // the first n mounts fail
  bool is_blank = false, reads = true, format_ok = true;
  int reads_fail_from = 1 << 30;  // reads_ok() fails from this call on
  int mounts = 0, formats = 0, read_checks = 0;
  uint32_t waited = 0;
  bool mount() { return mounts++ >= fail_mounts || formats > 0; }
  bool blank() { return is_blank; }
  bool reads_ok() { return reads && read_checks++ < reads_fail_from; }
  bool format() {
    formats++;
    return format_ok;
  }
  void wait_ms(uint32_t ms) { waited += ms; }
};

constexpr int kNever = 1 << 30;

void policy() {
  {  // a healthy lamp: one mount, no wait
    Fake f;
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kReady);
    assert(f.mounts == 1 && f.waited == 0 && f.formats == 0);
  }
  for (int n = 1; n < lm_fs::kMountTries; n++) {  // a passing fault: retried, never formatted
    Fake f;
    f.fail_mounts = n;
    f.is_blank = true;  // even if the area would read blank
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kReady);
    assert(f.formats == 0);
  }
  {  // damaged: left untouched, and bounded
    Fake f;
    f.fail_mounts = kNever;
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kFailed);
    assert(f.formats == 0 && f.mounts == lm_fs::kMountTries && f.waited == 140);
  }
  {  // a first install
    Fake f;
    f.fail_mounts = kNever;
    f.is_blank = true;
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kFormatted);
    assert(f.formats == 1);
  }
  for (int from = 0; from < 2; from++) {  // reads as blank, but the flash isn't answering
    Fake f;
    f.fail_mounts = kNever;
    f.is_blank = true;
    f.reads_fail_from = from;  // before the scan, or during it
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kFailed);
    assert(f.formats == 0);
  }
  {  // the format itself fails
    Fake f;
    f.fail_mounts = kNever;
    f.is_blank = true;
    f.format_ok = false;
    assert(lm_fs::mount_keep_data(f) == lm_fs::State::kFailed);
  }
}

void blank_scan() {
  static uint8_t area[10000];
  uint8_t buf[256];
  long fail_at = -1;
  auto rd = [&](size_t off, uint8_t *out, size_t n) {
    if (fail_at >= 0 && off <= (size_t)fail_at && (size_t)fail_at < off + n) return false;
    memcpy(out, area + off, n);
    return true;
  };
  memset(area, 0xFF, sizeof area);
  assert(lm_fs::all_blank(rd, sizeof area, buf, sizeof buf));
  for (size_t at : {size_t{0}, size_t{255}, size_t{256}, size_t{4096}, sizeof area - 1}) {
    area[at] = 0xFE;  // one bit anywhere, the short last chunk included
    assert(!lm_fs::all_blank(rd, sizeof area, buf, sizeof buf));
    area[at] = 0xFF;
    fail_at = (long)at;  // an unreadable byte is not a blank one
    assert(!lm_fs::all_blank(rd, sizeof area, buf, sizeof buf));
    fail_at = -1;
  }
  assert(!lm_fs::all_blank(rd, 0, buf, sizeof buf));
}

}  // namespace

int main() {
  policy();
  blank_scan();
  printf("fs_mount_test: ok\n");
  return 0;
}
