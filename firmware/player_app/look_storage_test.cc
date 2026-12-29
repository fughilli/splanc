// Host test, on real littlefs over a RAM block device with the lamp's settings: saved looks
// leave room for the lamp's own files, a full storage refuses a write cleanly (littlefs's own
// asserts stay on: one would end this test), and looks can be listed and removed on a storage
// that is completely full, with the power cut at any point.
#include <cassert>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <map>
#include <string>
#include <vector>

extern "C" {
#include "lfs.h"
}

#include "fs_room.h"
#include "lfs_cache_guard.h"
#include "look_cleanup.h"

namespace {

constexpr lfs_size_t kBlock = 4096;
static_assert(offsetof(lfs_t, pcache) == offsetof(lm_lfs::Head, pcache));
static_assert(offsetof(lfs_cache_t, block) == offsetof(lm_lfs::Cache, block));
static_assert(offsetof(lfs_cache_t, buffer) == offsetof(lm_lfs::Cache, buffer));
static_assert(sizeof(lfs_cache_t) == sizeof(lm_lfs::Cache));

struct Dev {
  std::vector<uint8_t> img;
  long ops = 0, cut = -1;
  bool dead = false;
  bool step() {
    if (dead || (cut >= 0 && ops == cut)) return dead = true, false;
    return ops++, true;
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
  for (lfs_size_t i = 0; i < n; i++) p[i] &= static_cast<const uint8_t *>(buf)[i];
  return 0;
}
int bd_erase(const lfs_config *c, lfs_block_t b) {
  Dev *d = static_cast<Dev *>(c->context);
  if (!d->step()) return LFS_ERR_IO;
  memset(&d->img[(size_t)b * kBlock], 0xff, kBlock);
  return 0;
}
int bd_sync(const lfs_config *) { return 0; }

// What a file holds follows from its name, its size and a version: a mix-up shows.
std::string body(const std::string &name, size_t n, int ver) {
  std::string s(n, 0);
  uint32_t h = lm_looks::fnv1a(reinterpret_cast<const uint8_t *>(name.data()), name.size()) + (uint32_t)ver;
  for (auto &c : s) c = (char)((h = h * 1664525u + 1013904223u) >> 24);
  return s;
}

// A lamp's storage. Its calls go through the guard, as the device's do (lfs_cache_guard.cpp).
struct Lamp {
  Dev dev;
  lfs_config c = {};
  lfs_t fs = {};
  std::map<std::string, std::string> want;  // what every write that was accepted left
  int32_t g(int32_t r) { return lm_lfs::guard(&fs, r, c.cache_size); }

  explicit Lamp(lfs_size_t blocks) {
    c.context = &dev;
    c.read = bd_read, c.prog = bd_prog, c.erase = bd_erase, c.sync = bd_sync;
    c.read_size = c.prog_size = 128;
    c.block_size = kBlock, c.block_count = blocks;
    c.cache_size = 512, c.lookahead_size = 128, c.block_cycles = 512;
    dev.img.assign((size_t)blocks * kBlock, 0xff);
    assert(lfs_format(&fs, &c) == 0);
    assert(boot());
  }
  Lamp(const Lamp &) = delete;
  bool boot() {
    fs = {};
    return lfs_mount(&fs, &c) == 0;
  }
  size_t total() const { return (size_t)c.block_count * kBlock; }
  size_t used() { return (size_t)lfs_fs_size(&fs) * kBlock; }

  // main.cpp fs_write_parts_ (and the vfs under it): temp file, sync, close, rename.
  bool put(const std::string &path, const std::string &d) {
    const std::string tmp = path + ".tmp";
    lfs_file_t f;
    lfs_file_config fc = {};
    std::vector<uint8_t> buf(c.cache_size);
    fc.buffer = buf.data();
    if (g(lfs_file_opencfg(&fs, &f, tmp.c_str(), LFS_O_WRONLY | LFS_O_CREAT | LFS_O_TRUNC, &fc)) < 0) return false;
    bool ok = g(lfs_file_sync(&fs, &f)) == 0;
    ok = ok && g(lfs_file_write(&fs, &f, d.data(), d.size())) == (int32_t)d.size();
    ok = g(lfs_file_sync(&fs, &f)) == 0 && ok;
    ok = g(lfs_file_close(&fs, &f)) == 0 && ok;
    const uint32_t t = 1;
    if (ok) g(lfs_setattr(&fs, tmp.c_str(), 't', &t, 4));
    if (!ok || g(lfs_rename(&fs, tmp.c_str(), path.c_str())) != 0) {
      g(lfs_remove(&fs, tmp.c_str()));
      return false;
    }
    want[path] = d;
    return true;
  }
  std::string get(const std::string &path) {
    lfs_file_t f;
    if (lfs_file_open(&fs, &f, path.c_str(), LFS_O_RDONLY) < 0) return "<none>";
    std::string s((size_t)lfs_file_size(&fs, &f), 0);
    const bool ok = lfs_file_read(&fs, &f, s.data(), s.size()) == (lfs_ssize_t)s.size();
    lfs_file_close(&fs, &f);
    return ok ? s : "<unreadable>";
  }
  // Every file that isn't a look, and each 16th look (another part each time; `all`: each one).
  int turn = 0;
  void check(const char *when, bool all = false) {
    int at = turn++;
    for (auto &[p, d] : want) {
      if (!all && p[0] == 'k' && at++ % 16 != 0) continue;
      if (get(p) != d) {
        printf("%s: %s is damaged\n", when, p.c_str());
        assert(false);
      }
    }
  }

  // What look_cleanup.h asks for.
  template <typename F>
  bool list(F f) {
    lfs_dir_t d;
    if (lfs_dir_open(&fs, &d, "/") < 0) return false;
    lfs_info i;
    int r;
    while ((r = lfs_dir_read(&fs, &d, &i)) > 0)
      if (i.type == LFS_TYPE_REG) f(i.name);
    lfs_dir_close(&fs, &d);
    return r == 0;
  }
  int read(const char *name, uint8_t *b, size_t cap) {
    const std::string s = get(name);
    if (s == "<none>") return -1;
    const size_t n = s.size() < cap ? s.size() : cap;
    memcpy(b, s.data(), n);
    return (int)n;
  }
  bool remove(const char *name) {
    if (g(lfs_remove(&fs, name)) != 0) return false;
    want.erase(name);
    return true;
  }
};

struct File {
  const char *name;
  size_t size;
};
const File kOwn[] = {{"mesh_ctr.bin", 8}, {"mesh.bin", 256}, {"tls_id.bin", 700},
                     {"settings.cfg", 120}, {"power.cfg", 100}, {"fx.pb", 2500}};

void base(Lamp &l, size_t leds) {
  for (auto &f : kOwn) assert(l.put(f.name, body(f.name, f.size, 0)));
  assert(l.put("map.pb", body("map.pb", leds * 61, 0)));
  assert(l.put("topo.pb", body("topo.pb", leds * 16, 0)));
  assert(l.put("colorcorr.lut", body("colorcorr.lut", 780, 0)));
  assert(l.put("mesh_look.bin", body("mesh_look.bin", 40, 0)));
}

std::string look(uint32_t key, int i, size_t size) {
  char n[16];
  lm_looks::file_name(n, key, i);
  std::string s = body(n, size, 0);
  const std::string name = "look " + std::to_string(i);
  s.replace(0, 5 + name.size(), std::string("SKP1") + (char)name.size() + name);
  return s;
}

// Save looks of ever new effects until none fits, `per` each. With the reserve: refused as
// kp_fs_write does. Returns the keys used.
std::vector<uint32_t> fill(Lamp &l, const std::vector<size_t> &sizes, size_t reserve, int per = 1) {
  std::vector<uint32_t> keys;
  uint32_t key = 0x9e3779b1;
  size_t used = l.used();  // an upper bound between measurements (each one walks the storage)
  const auto fits = [&](size_t s) {
    if (reserve == 0) return true;
    if (!lm_fsroom::fits(l.total(), used, s, reserve)) used = l.used();
    if (!lm_fsroom::fits(l.total(), used, s, reserve)) return false;
    return used += lm_fsroom::need(s), true;
  };
  for (size_t s : sizes)
    for (int miss = 0; miss < 20;) {
      key = key * 1664525u + 1013904223u;
      bool any = false;
      for (int i = 0; i < per; i++) {
        char n[16];
        lm_looks::file_name(n, key, i);
        if (fits(s) && l.put(n, look(key, i, s))) {
          any = true;
        } else {
          miss++;
        }
      }
      if (any) keys.push_back(key);
    }
  return keys;
}

const std::vector<std::vector<size_t>> kPatterns = {{1130}, {1130, 480, 200, 60}, {200, 60}};

// The 18 storages: C6 (96 blocks) and P4 (224), three map sizes, three mixes of look sizes.
template <typename F>
void each(F f) {
  for (auto &sizes : kPatterns)
    for (lfs_size_t blocks : {96u, 224u})
      for (size_t leds : {300u, 1024u, 2048u}) {
        Lamp l(blocks);
        base(l, leds);
        f(l, sizes);
      }
}

// Filled up to the rule, the lamp saves each of its own files again and again.
void with_the_reserve() {
  each([](Lamp &l, const std::vector<size_t> &sizes) {
    const auto keys = fill(l, sizes, lm_fsroom::kLookReserve);
    assert(!keys.empty());
    assert(l.total() - l.used() >= lm_fsroom::kLookReserve);
    for (int ver = 1; ver <= 20; ver++) {
      for (auto &f : kOwn) assert(l.put(f.name, body(f.name, f.size, ver)));
      assert(l.boot());
    }
    // An existing look can be saved over and removed below the reserve too.
    char n[16];
    lm_looks::file_name(n, keys[0], 0);
    assert(l.put(n, look(keys[0], 0, 900)));
    assert(l.remove(n));
    l.check("with the reserve");
  });
}

// Lamps that are full already (saved before the rule): a write that finds no room is refused,
// nothing stored is lost, the lamp runs on; removing looks works and makes room again.
void on_a_full_storage() {
  int refused = 0;
  each([&](Lamp &l, const std::vector<size_t> &sizes) {
    const auto keys = fill(l, sizes, 0);
    for (int round = 0; round < 3; round++) {
      for (auto &f : kOwn) refused += !l.put(f.name, body(f.name, f.size, 100 + round));
      l.check("full");
      if (round == 1) assert(l.boot());
    }
    l.check("full, after a restart", true);
    for (size_t at = 0; at < keys.size();) {
      const int n = (int)(keys.size() - at < 16 ? keys.size() - at : 16);
      lm_looks::Found r;
      assert(lm_looks::remove_looks(l, &keys[at], n, 0, [] { return true; }, &r));
      assert(r.remaining == 0 && r.removed > 0);
      at += (size_t)n;
    }
    lm_looks::Found none;
    assert(lm_looks::scan(l, 0, &none) && none.total_looks == 0 && none.n == 0);
    for (auto &f : kOwn) assert(l.put(f.name, body(f.name, f.size, 200)));
    l.check("cleaned up");
  });
  assert(refused > 0);  // (or these storages weren't full)
}

// The power cut before every program and erase of a removal on a full storage: it mounts,
// every look is whole or gone, only named ones went, and asking again finishes it.
void removal_power_cuts() {
  for (auto &sizes : kPatterns) {
    Lamp l(96);
    base(l, 1024);
    const auto keys = fill(l, sizes, 0, 3);
    const auto image = l.dev.img;
    const auto before = l.want;
    long cuts = 0;
    for (long cut = 0;; cut++) {
      l.dev.img = image, l.dev.cut = -1, l.want = before;
      assert(l.boot());
      l.dev.ops = 0, l.dev.cut = cut;
      lm_looks::Found r;
      lm_looks::remove_looks(l, keys.data(), 4, 0, [] { return true; }, &r);
      const bool died = l.dev.dead;
      l.dev.dead = false, l.dev.cut = -1;
      assert(l.boot());
      int at = (int)cut;
      for (auto &[p, d] : before) {
        bool named = false;
        uint32_t key;
        int i;
        if (lm_looks::parse_file(p.c_str(), &key, &i))
          for (int k = 0; k < 4; k++) named |= keys[(size_t)k] == key;
        if (!named && at++ % 16 != 0) continue;  // (another part of the rest at each cut)
        const std::string now = l.get(p);
        assert(now == d || (named && now == "<none>"));
      }
      lm_looks::Found again;
      assert(lm_looks::remove_looks(l, keys.data(), 4, 0, [] { return true; }, &again));
      assert(again.remaining == 0);
      if (!died) break;
      cuts++;
    }
    assert(cuts > 0);
    printf("removal: %ld power cuts\n", cuts);
  }
}

void portions_and_skips() {
  Lamp l(96);
  base(l, 300);
  const uint32_t keys[3] = {0x00000010, 0x20000000, 0xfffffff0};
  for (uint32_t k : keys)
    for (int i = 0; i < 16; i++) {
      char n[16];
      lm_looks::file_name(n, k, i);
      assert(l.put(n, look(k, i, 60)));
    }
  // Never "more": one per call all the same, and `remaining` counts down.
  const uint32_t two[2] = {keys[0], 0x12345678};  // (an unknown key is no error)
  for (uint32_t left = 15;; left--) {
    lm_looks::Found r;
    assert(lm_looks::remove_looks(l, two, 2, 0, [] { return false; }, &r));
    assert(r.removed == 1 && r.remaining == left && r.total_looks == 32 + left && r.total_sets == (left ? 3u : 2u));
    if (left == 0) break;
  }
  // A key in use stays and isn't counted; a key named twice counts once.
  const uint32_t rest[3] = {keys[1], keys[2], keys[2]};
  lm_looks::Found r;
  assert(lm_looks::remove_looks(l, rest, 3, 1, [] { return true; }, &r));
  assert(r.removed == 16 && r.remaining == 0 && r.total_looks == 16 && r.total_sets == 1);
  lm_looks::Found none;
  assert(lm_looks::remove_looks(l, rest, 0, 0, [] { return true; }, &none));
  assert(none.removed == 0 && none.remaining == 0 && none.total_looks == 16);
}

void pages() {
  Lamp l(224);
  std::map<uint32_t, int> made;
  uint32_t k = 7;
  for (int s = 0; s < 21; s++) {
    k = k * 1664525u + 1013904223u;
    for (int i = 0; i < 1 + s % 16; i++) {
      char n[16];
      lm_looks::file_name(n, k, i);
      assert(l.put(n, look(k, i, 80)));
      made[k]++;
    }
  }
  assert(l.put("kp_00000001.3.tmp", "left over"));
  std::map<uint32_t, int> got;
  int looks = 0, n_pages = 0;
  for (auto &[key, n] : made) looks += n;
  for (uint32_t after = 0;; n_pages++) {
    lm_looks::Found f;
    assert(lm_looks::scan(l, after, &f));
    lm_looks::read_names(l, &f);
    assert(f.total_sets == made.size() && f.total_looks == (uint32_t)looks);
    for (int s = 0; s < f.n; s++) {
      assert(f.set[s].key > after || after == 0);
      got[f.set[s].key] = lm_looks::count_bits(f.set[s].looks);
      const int shown = got[f.set[s].key] < 3 ? got[f.set[s].key] : 3;
      for (int i = 0; i < 3; i++)
        assert(std::string(f.set[s].name[i], f.set[s].name_len[i]) == (i < shown ? "look " + std::to_string(i) : ""));
    }
    if (f.next == 0) break;
    assert(f.n == lm_looks::kPageSets);
    after = f.next;
  }
  assert(got == made && n_pages == 2);
}

void messages() {
  using namespace lm_looks;
  uint32_t key;
  int i;
  assert(parse_file("kp_1a2b3c4d.15", &key, &i) && key == 0x1a2b3c4d && i == 15);
  for (const char *n : {"kp_1a2b3c4d.16", "kp_1a2b3c4d.", "kp_1a2b3c4d.7.tmp", "kp_1a2b3c4.7", "fx.pb", "kp_", "kp_1A2b3c4d.7", "kp_1a2b3c4d.007"})
    assert(!parse_file(n, &key, &i));
  assert(fnv1a(reinterpret_cast<const uint8_t *>("a"), 1) == 0xe40c292cu);
  const uint8_t frame[] = {0xaa, 0x01, 0x84, 0x01, 0x0a, 0x01, 'a', 0x12};
  assert(frame_key(frame, sizeof frame) == 0xe40c292cu);
  assert(frame_key(frame, 6) == 0 && frame_key(frame + 1, 6) == 0);
  // ClientMessage.remove_saved_looks (179), packed and not; get_saved_looks (178).
  const uint8_t packed[] = {0x9a, 0x0b, 10, 0x0a, 8, 1, 0, 0, 0, 2, 0, 0, 0x80};
  Request r = parse(kArmRemove, packed, sizeof packed);
  assert(!r.bad && r.remove && r.n == 2 && r.keys[0] == 1 && r.keys[1] == 0x80000002u);
  const uint8_t single[] = {0x9a, 0x0b, 5, 0x0d, 9, 0, 0, 0};
  r = parse(kArmRemove, single, sizeof single);
  assert(!r.bad && r.n == 1 && r.keys[0] == 9);
  const uint8_t get[] = {0x92, 0x0b, 5, 0x0d, 9, 0, 0, 0}, first[] = {0x92, 0x0b, 0};
  r = parse(kArmGet, get, sizeof get);
  assert(!r.bad && !r.remove && r.after == 9);
  assert(!parse(kArmGet, first, sizeof first).bad);
  std::vector<uint8_t> many = {0x9a, 0x0b, 70, 0x0a, 68};
  many.resize(5 + 68, 1);
  assert(parse(kArmRemove, many.data(), many.size()).bad);  // 17 keys
  for (size_t n = 0; n < sizeof packed; n++) assert(parse(kArmRemove, packed, n).bad);
  // The longest reply fits kReplyMax and the lamp's 2,048 B buffer.
  Found f;
  f.n = kPageSets;
  for (Set &s : f.set) {
    s = Set{0xffffffffu, 0xffff, true, {32, 32, 32}, {}};
    for (auto &n : s.name) memset(n, 'x', sizeof n);
  }
  f.next = f.total_sets = f.total_looks = f.removed = f.remaining = 0xffffffffu;
  static_assert(kReplyMax <= 2048);
  uint8_t out[kReplyMax];
  const size_t n = encode(f, out, sizeof out);
  assert(n > 0 && n <= kReplyMax && out[0] == 0xda && out[1] == 0x05);
  assert(encode(f, out, n - 1) == 0);
  assert(encode(Found{}, out, sizeof out) == 3 && out[2] == 0);
}

void the_rule() {
  using namespace lm_fsroom;
  assert(need(1) == 2 * kBlock && need(kBlock) == 2 * kBlock && need(kBlock + 1) == 3 * kBlock);
  assert(fits(100 * kBlock, 90 * kBlock, 200, kLookReserve));
  assert(!fits(100 * kBlock, 90 * kBlock + 1, 200, kLookReserve));
  assert(!fits(100 * kBlock, 101 * kBlock, 1, 0));
  assert(fits(0, 0, 200, kLookReserve));
}

}  // namespace

int main() {
  const struct {
    const char *name;
    void (*run)();
  } kTests[] = {{"the rule", the_rule},
                {"messages", messages},
                {"pages", pages},
                {"portions and skips", portions_and_skips},
                {"with the reserve", with_the_reserve},
                {"on a full storage", on_a_full_storage},
                {"removal power cuts", removal_power_cuts}};
  for (auto &k : kTests) {
    const clock_t t0 = clock();
    k.run();
    printf("%s: ok, %.1f s\n", k.name, (double)(clock() - t0) / CLOCKS_PER_SEC);
    fflush(stdout);
  }
}
