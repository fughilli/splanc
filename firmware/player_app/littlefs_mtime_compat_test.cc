// Host test: the storage library built with CONFIG_LITTLEFS_USE_MTIME off (the from-source
// esp_littlefs, patches/embedded-littlefs-src.patch) and a firmware that has it on (1.19.5
// and earlier, the prebuilt library) read and rewrite each other's files, at every power-cut
// point, on a fresh and on a full flash.
//
// It drives real littlefs (the version esp_littlefs bundles) over a RAM block device the way
// esp_littlefs 1.22.1 does:
//   mtime on:  every open passes the time attribute ('t', a time_t) in lfs_file_config; an
//              open for writing is then synced at once (vfs_littlefs_open), and the attribute
//              is written with it and at the close.
//   mtime off: no attributes; the sync after an open for writing stays.
// A power cut makes the cut program / erase and every later one fail and change nothing; the
// next boot mounts what is left.
//
// Also pinned: why the setting matters (splanc #2442). Opening an existing empty file for
// writing without truncating it costs no flash operation only with mtime off; with it on, or
// with a truncating open, the sync after the open is a metadata commit.
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

extern "C" {
#include "lfs.h"
}

namespace {

constexpr lfs_size_t kBlock = 4096;
constexpr uint8_t kMtimeAttr = 't';  // esp_littlefs ESP_LITTLEFS_ATTR_MTIME

struct Dev {
  std::vector<uint8_t> img;
  long ops = 0;
  long cut = -1;  // -1: never
  bool dead = false;
  bool step() {
    if (dead) return false;
    if (cut >= 0 && ops == cut) {
      dead = true;
      return false;
    }
    ops++;
    return true;
  }
};

int bd_read(const lfs_config *c, lfs_block_t b, lfs_off_t off, void *buf, lfs_size_t n) {
  Dev *d = static_cast<Dev *>(c->context);
  if (d->dead) return LFS_ERR_IO;
  memcpy(buf, &d->img[(size_t)b * kBlock + off], n);
  return 0;
}
int bd_prog(const lfs_config *c, lfs_block_t b, lfs_off_t off, const void *buf, lfs_size_t n) {
  Dev *d = static_cast<Dev *>(c->context);
  if (!d->step()) return LFS_ERR_IO;
  uint8_t *p = &d->img[(size_t)b * kBlock + off];
  const uint8_t *s = static_cast<const uint8_t *>(buf);
  for (lfs_size_t i = 0; i < n; i++) p[i] &= s[i];  // NOR: program only clears bits
  return 0;
}
int bd_erase(const lfs_config *c, lfs_block_t b) {
  Dev *d = static_cast<Dev *>(c->context);
  if (!d->step()) return LFS_ERR_IO;
  memset(&d->img[(size_t)b * kBlock], 0xff, kBlock);
  return 0;
}
int bd_sync(const lfs_config *) { return 0; }

// The SDK's settings (sdkconfig CONFIG_LITTLEFS_*: read / prog 128, cache 512, lookahead 128,
// block_cycles 512).
lfs_config config(Dev *d, lfs_size_t blocks) {
  lfs_config c = {};
  c.context = d;
  c.read = bd_read;
  c.prog = bd_prog;
  c.erase = bd_erase;
  c.sync = bd_sync;
  c.read_size = 128;
  c.prog_size = 128;
  c.block_size = kBlock;
  c.block_count = blocks;
  c.cache_size = 512;
  c.lookahead_size = 128;
  c.block_cycles = 512;
  return c;
}

// One firmware's view of a file: with or without the time attribute.
struct Fw {
  bool mtime;
  int64_t now;  // the time it stamps (time_t on the device: 64 bits)
};

struct File {
  lfs_file_t f;
  lfs_file_config cfg;
  lfs_attr attr;
  int64_t t = 0;
};

// Syncs after an open for writing that failed (the full-storage case reaches them).
int g_open_sync_failed = 0;

// vfs_littlefs_open: lfs_file_opencfg, then a sync if it was opened for writing.
int fw_open(lfs_t *fs, const Fw &fw, File *h, const char *path, int flags) {
  memset(&h->cfg, 0, sizeof h->cfg);
  h->t = 0;
  if (fw.mtime) {
    h->attr = {kMtimeAttr, &h->t, sizeof h->t};
    h->cfg.attrs = &h->attr;
    h->cfg.attr_count = 1;
  }
  int r = lfs_file_opencfg(fs, &h->f, path, flags, &h->cfg);
  if (r < 0) return r;
  if ((flags & LFS_O_WRONLY) == LFS_O_WRONLY) {
    if (fw.mtime) h->t = fw.now;
    // A failed sync only sets errno there: the open still returns the fd, and the app then
    // writes and closes it as usual. So the file stays open here too.
    if (lfs_file_sync(fs, &h->f) < 0) g_open_sync_failed++;
  }
  return 0;
}

// vfs_littlefs_close: the time is stamped again for a written file, then the close.
int fw_close(lfs_t *fs, const Fw &fw, File *h, bool wrote) {
  if (fw.mtime && wrote) h->t = fw.now;
  return lfs_file_close(fs, &h->f);
}

std::string frame(char tag, size_t n) {
  std::string s(n, 0);
  for (size_t i = 0; i < n; i++) s[i] = (char)(tag + (i * 31) % 251);
  return s;
}

// The app's write: open "wb" (create + truncate), write, close. False at the first failure.
bool fw_put(lfs_t *fs, const Fw &fw, const char *path, const std::string &data) {
  File h;
  if (fw_open(fs, fw, &h, path, LFS_O_WRONLY | LFS_O_CREAT | LFS_O_TRUNC) < 0) return false;
  const bool w = lfs_file_write(fs, &h.f, data.data(), data.size()) == (lfs_ssize_t)data.size();
  return fw_close(fs, fw, &h, true) == 0 && w;
}

// The app's save (main.cpp fs_write_file): the bytes to a sibling temp file,
// then a rename over the destination, so a power cut leaves the old file or the new one. (A
// plain "wb" open of the destination is synced at once by esp_littlefs, truncated: a cut after
// that leaves it empty, with either setting.)
bool fw_save(lfs_t *fs, const Fw &fw, const char *path, const std::string &data) {
  const std::string tmp = std::string(path) + ".tmp";
  return fw_put(fs, fw, tmp.c_str(), data) && lfs_rename(fs, tmp.c_str(), path) == 0;
}

// A read through this firmware's view: the content ("<none>" if missing / unreadable) and the
// time it sees (0 when the file carries none).
std::string fw_get(lfs_t *fs, const Fw &fw, const char *path, int64_t *t = nullptr) {
  File h;
  if (fw_open(fs, fw, &h, path, LFS_O_RDONLY) < 0) return "<none>";
  std::string s((size_t)lfs_file_size(fs, &h.f), 0);
  const lfs_ssize_t n = lfs_file_read(fs, &h.f, s.data(), s.size());
  if (t != nullptr) *t = h.t;
  fw_close(fs, fw, &h, false);
  return n == (lfs_ssize_t)s.size() ? s : "<none>";
}

const Fw kOld = {true, 1700000000};  // 1.19.5: mtime on
const Fw kNew = {false, 0};          // this build: mtime off

struct Store {
  Dev d;
  lfs_config c;
  lfs_t fs;
  explicit Store(lfs_size_t blocks) {
    c = config(&d, blocks);
    d.img.assign((size_t)blocks * kBlock, 0xff);
  }
};

// The lamp's files, written by `by`: a map, its topology, an effect, a small settings file.
struct Files {
  std::string map = frame('m', 31637), topo = frame('t', 3000), fx = frame('e', 9000), cfg = frame('c', 19);
};

void seed(Store *s, const Fw &by, const Files &f) {
  assert(lfs_format(&s->fs, &s->c) == 0);
  assert(lfs_mount(&s->fs, &s->c) == 0);
  assert(fw_put(&s->fs, by, "map.pb", f.map));
  assert(fw_put(&s->fs, by, "topo.pb", f.topo));
  assert(fw_put(&s->fs, by, "fx.pb", f.fx));
  assert(fw_put(&s->fs, by, "fx_sel.pb", f.cfg));
  assert(lfs_unmount(&s->fs) == 0);
}

// Every file readable through both views, each with the content it should have.
void check_all(Store *s, const Files &f, const std::string &map_a, const std::string &map_b) {
  for (const Fw *fw : {&kOld, &kNew}) {
    const std::string m = fw_get(&s->fs, *fw, "map.pb");
    assert(m == map_a || m == map_b);
    assert(fw_get(&s->fs, *fw, "topo.pb") == f.topo);
    assert(fw_get(&s->fs, *fw, "fx.pb") == f.fx);
    assert(fw_get(&s->fs, *fw, "fx_sel.pb") == f.cfg);
  }
}

// Files written by `writer`, then `reader` mounts, reads them all and saves a new map.pb; the power goes before each program / erase of that in turn. After every cut the next
// boot (either firmware) finds map.pb old or new, never missing or torn, and the rest intact.
// Returns the number of cut points.
long rewrite_across(const Fw &writer, const Fw &reader, lfs_size_t blocks, int64_t want_time) {
  const Files f;
  const std::string new_map = frame('M', 28000);
  long points = 0;
  for (long cut = 0;; cut++) {
    Store s(blocks);
    seed(&s, writer, f);
    assert(lfs_mount(&s.fs, &s.c) == 0);
    int64_t t = -1;
    assert(fw_get(&s.fs, reader, "map.pb", &t) == f.map);
    if (reader.mtime) assert(t == want_time);  // what the old firmware sees on a file's time
    s.d.ops = 0;
    s.d.cut = cut;
    const bool done = fw_save(&s.fs, reader, "map.pb", new_map);
    lfs_unmount(&s.fs);  // (fails after a cut: nothing more reaches the flash)
    s.d.dead = false;
    s.d.cut = -1;
    assert(lfs_mount(&s.fs, &s.c) == 0);
    check_all(&s, f, f.map, new_map);
    if (done) {
      for (const Fw *fw : {&kOld, &kNew}) assert(fw_get(&s.fs, *fw, "map.pb") == new_map);
      // The time the old firmware reads back: its own stamp if it wrote, 0 if the new one did.
      int64_t back = -1;
      fw_get(&s.fs, kOld, "map.pb", &back);
      assert(back == (reader.mtime ? reader.now : 0));
      assert(lfs_unmount(&s.fs) == 0);
      return points;
    }
    assert(lfs_unmount(&s.fs) == 0);
    points++;
  }
}

// A full flash: files written by `writer` until a write fails for space, then `reader` saves
// a map of the same size. It succeeds or fails for space; either way every
// file reads whole through both views afterwards.
void full_flash(const Fw &writer, const Fw &reader) {
  const Files f;
  Store s(24);
  seed(&s, writer, f);
  assert(lfs_mount(&s.fs, &s.c) == 0);
  int n = 0;
  char path[32];
  std::vector<std::string> fill;
  for (;; n++) {
    snprintf(path, sizeof path, "look%02d.pb", n);
    const std::string data = frame((char)('A' + n % 20), 5000);
    if (!fw_put(&s.fs, writer, path, data)) {
      lfs_remove(&s.fs, path);  // (the failed one, as the app does)
      break;
    }
    fill.push_back(data);
  }
  assert(n > 0);
  const std::string same_size = frame('N', f.map.size());
  const bool ok = fw_save(&s.fs, reader, "map.pb", same_size);
  if (!ok) lfs_remove(&s.fs, "map.pb.tmp");  // (the app drops a failed save's temp file)
  check_all(&s, f, f.map, same_size);
  if (ok) assert(fw_get(&s.fs, kNew, "map.pb") == same_size);
  for (int i = 0; i < n; i++) {
    snprintf(path, sizeof path, "look%02d.pb", i);
    for (const Fw *fw : {&kOld, &kNew}) assert(fw_get(&s.fs, *fw, path) == fill[(size_t)i]);
  }
  assert(lfs_unmount(&s.fs) == 0);
  // And after a reboot.
  assert(lfs_mount(&s.fs, &s.c) == 0);
  check_all(&s, f, f.map, same_size);
  // Looks deleted one at a time, newest first, until the save goes through: it does on a flash
  // still nearly full (a failed attempt changes nothing), and everything else stays whole.
  const std::string after = frame('P', f.map.size());
  bool ok2 = false;
  int kept = n;
  while (!ok2 && kept > 0) {
    snprintf(path, sizeof path, "look%02d.pb", --kept);
    assert(lfs_remove(&s.fs, path) == 0);
    ok2 = fw_save(&s.fs, reader, "map.pb", after);
    if (!ok2) {
      lfs_remove(&s.fs, "map.pb.tmp");
      check_all(&s, f, ok ? same_size : f.map, ok ? same_size : f.map);
    }
  }
  check_all(&s, f, after, after);
  for (int i = 0; i < kept; i++) {
    snprintf(path, sizeof path, "look%02d.pb", i);
    for (const Fw *fw : {&kOld, &kNew}) assert(fw_get(&s.fs, *fw, path) == fill[(size_t)i]);
  }
  assert(lfs_unmount(&s.fs) == 0);
  assert(ok2);
  assert(kept > 0);  // stored while the flash was still holding looks
  printf("full flash: %d fill files, %s saved the map: %s; stored after deleting %d (failed syncs after an open, kept open: %d)\n",
         n, reader.mtime ? "mtime on" : "mtime off", ok ? "stored" : "no space (old map kept)", n - kept, g_open_sync_failed);
}

// Flash operations an open for writing costs, sync after the open included (no data written).
long open_cost(const Fw &fw, int flags) {
  Store s(16);
  assert(lfs_format(&s.fs, &s.c) == 0);
  assert(lfs_mount(&s.fs, &s.c) == 0);
  assert(fw_put(&s.fs, fw, "map.up", ""));  // the empty temp file the writer leaves
  const long before = s.d.ops;
  File h;
  assert(fw_open(&s.fs, fw, &h, "map.up", flags) == 0);
  const long cost = s.d.ops - before;
  fw_close(&s.fs, fw, &h, false);
  assert(lfs_unmount(&s.fs) == 0);
  return cost;
}

}  // namespace

int main() {
  // Upgrade: 1.19.5's files (with times) read and rewritten by this build.
  const long up = rewrite_across(kOld, kNew, 64, kOld.now);
  // Downgrade: this build's files (no times) read and rewritten by 1.19.5; it reads time 0.
  const long down = rewrite_across(kNew, kOld, 64, 0);
  // Same firmware both ways (the baseline the two above must not be worse than).
  const long same_old = rewrite_across(kOld, kOld, 64, kOld.now);
  const long same_new = rewrite_across(kNew, kNew, 64, 0);
  assert(up > 10 && down > 10 && same_old > 10 && same_new > 10);
  printf("power cuts: upgrade %ld, downgrade %ld, 1.19.5 only %ld, new only %ld: all whole\n", up, down,
         same_old, same_new);

  full_flash(kOld, kNew);
  full_flash(kNew, kOld);

  // #2442: an existing empty file opened for writing without truncating it.
  const long rw_off = open_cost(kNew, LFS_O_RDWR);
  const long rw_on = open_cost(kOld, LFS_O_RDWR);
  const long trunc_off = open_cost(kNew, LFS_O_RDWR | LFS_O_CREAT | LFS_O_TRUNC);
  printf("open for writing: r+ mtime off %ld ops, r+ mtime on %ld ops, w+ mtime off %ld ops\n", rw_off, rw_on,
         trunc_off);
  assert(rw_off == 0);
  assert(rw_on > 0);
  assert(trunc_off > 0);
  printf("OK\n");
  return 0;
}
