// Host test: a map upload's flash commit leaves the old map or the new one after a power cut
// at ANY point, never none, and a full flash keeps the old map.
//
// It runs the littlefs op sequence main.cpp uses (upload_fixture_last / fs_commit_apply), on
// real littlefs over a RAM block device, and cuts the power before every program and erase in
// turn: the cut op and everything after it never reach the "flash". Then it mounts what is
// left, as the next boot would, and reads map.pb.
//
//   loopTask: open map.up (w+b: an existing file, truncated), append each window, seek to 0
//             and read the frame back through the same handle (the decode)
//   writer:   sync + close map.up, rename map.up -> map.pb (littlefs replaces the target in
//             the same metadata commit), create an empty map.up for the next upload
//
// The sequence before this change (close, remove map.pb, then rename) is run too: it has a cut
// point with NO map.pb, which is why the remove is gone.
#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

extern "C" {
#include "lfs.h"
}

namespace {

constexpr lfs_size_t kBlock = 4096;
constexpr lfs_size_t kWindow = 4096;  // the app's upload window (client.ts)

// The RAM "flash". Programs and erases are counted; at `cut` the power goes: that op and
// every later one fail and change nothing.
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

// esp_littlefs's defaults (read / prog 128, cache 512, lookahead 128, block_cycles 512).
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
  d->img.assign((size_t)blocks * kBlock, 0xff);
  return c;
}

std::string frame(char tag, size_t n) {
  std::string s(n, 0);
  for (size_t i = 0; i < n; i++) s[i] = (char)(tag + (i * 31) % 251);
  return s;
}

bool put(lfs_t *fs, const char *path, const std::string &data) {
  lfs_file_t f;
  if (lfs_file_open(fs, &f, path, LFS_O_WRONLY | LFS_O_CREAT | LFS_O_TRUNC) < 0) return false;
  const bool w = lfs_file_write(fs, &f, data.data(), data.size()) == (lfs_ssize_t)data.size();
  return lfs_file_close(fs, &f) == 0 && w;
}

// map.pb as the next boot reads it: "<none>" when it is missing or unreadable.
std::string get(lfs_t *fs, const char *path) {
  lfs_file_t f;
  if (lfs_file_open(fs, &f, path, LFS_O_RDONLY) < 0) return "<none>";
  std::string s((size_t)lfs_file_size(fs, &f), 0);
  const lfs_ssize_t n = lfs_file_read(fs, &f, s.data(), s.size());
  lfs_file_close(fs, &f);
  return n == (lfs_ssize_t)s.size() ? s : "<none>";
}

// The old map, its topology and the empty temp file (as boot leaves them: fs_begin_and_restore).
void seed(lfs_t *fs, const lfs_config *c, const std::string &old_map) {
  assert(lfs_format(fs, c) == 0);
  assert(lfs_mount(fs, c) == 0);
  assert(put(fs, "map.pb", old_map));
  assert(put(fs, "topo.pb", frame('t', 3000)));
  assert(put(fs, "map.up", ""));
  assert(lfs_unmount(fs) == 0);
}

// The commit as main.cpp does it now. Returns false at the first failed op (the power went or
// the flash is full); `stage` says how far it got.
bool commit_new(lfs_t *fs, const std::string &m, int *stage) {
  lfs_file_t f;
  *stage = 0;
  if (lfs_file_open(fs, &f, "map.up", LFS_O_RDWR | LFS_O_CREAT | LFS_O_TRUNC) < 0) return false;
  *stage = 1;
  for (size_t o = 0; o < m.size(); o += kWindow) {
    const size_t n = std::min<size_t>(kWindow, m.size() - o);
    if (lfs_file_write(fs, &f, m.data() + o, n) != (lfs_ssize_t)n) {
      lfs_file_close(fs, &f);
      return false;
    }
  }
  *stage = 2;
  // The decode: the frame read back through the same handle (fseek 0 + fread).
  if (lfs_file_seek(fs, &f, 0, LFS_SEEK_SET) < 0) return false;
  std::string back(m.size(), 0);
  if (lfs_file_read(fs, &f, back.data(), back.size()) != (lfs_ssize_t)back.size()) return false;
  assert(back == m);
  *stage = 3;
  // The writer task.
  if (lfs_file_sync(fs, &f) < 0) return false;
  if (lfs_file_close(fs, &f) < 0) return false;
  *stage = 4;
  if (lfs_rename(fs, "map.up", "map.pb") < 0) return false;
  *stage = 5;
  if (!put(fs, "map.up", "")) return false;
  *stage = 6;
  return true;
}

// The commit before this change: upload.tmp written and closed on loopTask, read back, then
// remove(map.pb) and rename.
bool commit_old(lfs_t *fs, const std::string &m) {
  if (!put(fs, "upload.tmp", m)) return false;
  if (get(fs, "upload.tmp") != m) return false;
  if (lfs_remove(fs, "map.pb") < 0) return false;
  return lfs_rename(fs, "upload.tmp", "map.pb") == 0;
}

}  // namespace

int main() {
  const std::string old_map = frame('o', 9000);
  const std::string new_map = frame('n', 21000);  // ~1,024 LEDs: 6 windows

  // 1. A power cut before every program / erase of the new commit.
  {
    Dev d;
    lfs_config c = config(&d, 96);  // the C6's 384 KB littlefs partition
    lfs_t fs;
    // How many ops does a whole commit take?
    seed(&fs, &c, old_map);
    assert(lfs_mount(&fs, &c) == 0);
    const long before = d.ops;
    int stage = 0;
    assert(commit_new(&fs, new_map, &stage) && stage == 6);
    assert(lfs_unmount(&fs) == 0);
    const long total = d.ops - before;
    assert(total > 10);
    int olds = 0, news = 0;
    for (long k = 0; k <= total; k++) {
      Dev e;
      lfs_config ce = config(&e, 96);
      seed(&fs, &ce, old_map);
      assert(lfs_mount(&fs, &ce) == 0);
      e.cut = e.ops + k;
      commit_new(&fs, new_map, &stage);
      // (no unmount: the power is gone)
      e.dead = false;
      e.cut = -1;
      assert(lfs_mount(&fs, &ce) == 0);  // the next boot
      const std::string got = get(&fs, "map.pb");
      if (got == old_map) {
        olds++;
      } else if (got == new_map) {
        news++;
      } else {
        fprintf(stderr, "cut %ld (stage %d): map.pb is %s\n", k, stage, got == "<none>" ? "MISSING" : "torn");
        return 1;
      }
      assert(get(&fs, "topo.pb") == frame('t', 3000));  // the commit never touches it
      // The next upload can always start (the temp file is there, or can be made).
      int s2 = 0;
      assert(commit_new(&fs, frame('x', 5000), &s2) && s2 == 6);
      assert(get(&fs, "map.pb") == frame('x', 5000));
      assert(lfs_unmount(&fs) == 0);
    }
    assert(olds > 0 && news > 0);
    printf("new commit: %ld cut points, old map after %d, new map after %d, never none\n", total + 1, olds, news);
  }

  // 2. The sequence before this change: some cut leaves no map at all (remove, then rename).
  {
    Dev d;
    lfs_config c = config(&d, 96);
    lfs_t fs;
    seed(&fs, &c, old_map);
    assert(lfs_mount(&fs, &c) == 0);
    const long before = d.ops;
    assert(commit_old(&fs, new_map));
    assert(lfs_unmount(&fs) == 0);
    const long total = d.ops - before;
    int none = 0;
    for (long k = 0; k <= total; k++) {
      Dev e;
      lfs_config ce = config(&e, 96);
      seed(&fs, &ce, old_map);
      assert(lfs_mount(&fs, &ce) == 0);
      e.cut = e.ops + k;
      commit_old(&fs, new_map);
      e.dead = false;
      e.cut = -1;
      assert(lfs_mount(&fs, &ce) == 0);
      if (get(&fs, "map.pb") == "<none>") none++;
      assert(lfs_unmount(&fs) == 0);
    }
    assert(none > 0);
    printf("old commit (remove + rename): %ld cut points, %d of them leave NO map.pb\n", total + 1, none);
  }

  // 3. A full flash: the commit fails, the old map is kept, and the space comes back.
  {
    Dev d;
    lfs_config c = config(&d, 16);
    lfs_t fs;
    seed(&fs, &c, old_map);
    assert(lfs_mount(&fs, &c) == 0);
    // Fill it until the new map no longer fits.
    lfs_file_t f;
    assert(lfs_file_open(&fs, &f, "fill", LFS_O_WRONLY | LFS_O_CREAT) == 0);
    const std::string chunk(kBlock, 'f');
    while (lfs_file_write(&fs, &f, chunk.data(), chunk.size()) == (lfs_ssize_t)chunk.size()) {
      if (lfs_fs_size(&fs) >= (lfs_ssize_t)c.block_count - 4) break;  // leave too little for 21 KB
    }
    assert(lfs_file_close(&fs, &f) == 0);
    int stage = 0;
    const bool ok = commit_new(&fs, new_map, &stage);
    assert(!ok && stage < 4);  // a window (or the close) found no room: never renamed
    const int failed_at = stage;
    assert(get(&fs, "map.pb") == old_map);
    // fs_commit_apply removes the temp file after a failure; the space is back for later.
    lfs_remove(&fs, "map.up");
    assert(lfs_unmount(&fs) == 0);
    assert(lfs_mount(&fs, &c) == 0);
    assert(get(&fs, "map.pb") == old_map);
    assert(lfs_remove(&fs, "fill") == 0);
    assert(commit_new(&fs, new_map, &stage) && stage == 6);
    assert(get(&fs, "map.pb") == new_map);
    assert(lfs_unmount(&fs) == 0);
    printf("flash full: commit failed at stage %d (%s), old map kept, new map stored once there was room\n",
           failed_at, failed_at < 2 ? "a window" : "the close");
  }
  return 0;
}
