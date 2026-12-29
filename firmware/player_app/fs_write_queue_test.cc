// Host test for fs_write_queue.h (ctrldrop C13): latest wins per path, read-through, the
// order ops reach the flash, and the drain a planned reboot / OTA does first.
#include "firmware/player_app/fs_write_queue.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

using fs_wq::Op;
using fs_wq::Queue;

namespace {

int g_live = 0;  // ops allocated and not yet freed (no leak, no double free)
void *count_alloc(size_t n) {
  g_live++;
  return malloc(n);
}
std::vector<int> g_returned;  // lent tags given back by release (the FX aux region's halves)
void release(Op *op) {
  if (op == nullptr) return;
  release(op->pair);  // a leader's record goes with it (main.cpp fs_wq_free)
  if (op->lent) g_returned.push_back(op->lent);
  g_live--;
  free(op);
}

Op *w(const char *path, const std::string &v) {
  return fs_wq::make(count_alloc, path, reinterpret_cast<const uint8_t *>(v.data()), v.size(), nullptr, 0, false);
}
Op *rm(const char *path) { return fs_wq::make(count_alloc, path, nullptr, 0, nullptr, 0, true); }

template <int N>
void put(Queue<N> &q, Op *op) {
  Op *gone = nullptr;
  assert(q.put(op, &gone));
  release(gone);
}

std::string val(const Op *op) { return std::string(reinterpret_cast<const char *>(op->data()), op->len); }
const uint8_t *cdata(const Op *op) { return op->data(); }

// A fake flash: the file contents, and the order writes / removals reached it.
struct Flash {
  std::map<std::string, std::string> files;
  std::vector<std::string> log;
  void apply(const Op &op) {
    if (op.remove) {
      files.erase(op.path);
      log.push_back(std::string("rm ") + op.path);
    } else {
      files[op.path] = val(&op);
      log.push_back(std::string("wr ") + op.path + "=" + val(&op));
    }
  }
};

auto nolock = [] {};

// Pairs (#1991): fx.pb and the record that names it (mesh_look.bin, mesh_blob.rs LocalLook).
// The fake hash of an effect is its bytes, padded: what the record names and boot_pair checks.
const char *kFx = "/lfs/fx.pb", *kSel = "/lfs/fx_sel.pb", *kLook = "/lfs/mesh_look.bin", *kSide = "/lfs/mesh_look.new";
std::string fake_hash(const std::string &fx) {
  std::string h = fx;
  h.resize(32, '#');
  return h;
}
std::string record(const std::string &fx, uint32_t at_s) {
  std::string r = "LK";
  r += '\x01';
  r += '\x01';
  for (int i = 0; i < 4; i++) r += (char)(at_s >> (8 * i));
  r += fake_hash(fx);
  r += std::string(12, '\0');  // the GroupLook behind it
  return r;
}
bool fits(const Op &fx, const Op &rec) {
  return fs_wq::record_ok(rec.data(), rec.len) && memcmp(rec.data() + 8, fake_hash(val(&fx)).data(), 32) == 0;
}

// A flash of whole-file steps (each write is temp + sync + rename: all or nothing), recording
// the files after every step (a power cut there), and failing the write numbered `fail_at`
// (1-based; 0: none) as a full store does.
struct PairFlash {
  std::map<std::string, std::string> files;
  std::vector<std::map<std::string, std::string>> cuts;
  int writes = 0, fail_at = 0;
  void cut() { cuts.push_back(files); }
  bool write(const char *path, const Op &op) {
    if (++writes == fail_at) return false;  // nothing changed (the temp file never renamed)
    files[path] = val(&op);
    cut();
    return true;
  }
  bool rename(const char *from, const char *to) {
    auto it = files.find(from);
    if (it == files.end()) return false;
    files[to] = it->second;
    files.erase(it);
    cut();
    return true;
  }
  bool remove(const char *path) {
    if (files.erase(path)) cut();
    return true;
  }
  void apply(const Op &op) {
    if (op.pair != nullptr) {
      fs_wq::apply_pair(
          op, kSide, [&](const char *p, const Op &o) { return write(p, o); },
          [&](const char *a, const char *b) { return rename(a, b); }, [&](const char *p) { return remove(p); });
    } else if (strcmp(op.path, kLook) == 0) {
      fs_wq::apply_record(op, kSide, [&](const char *p, const Op &o) { return write(p, o); },
                          [&](const char *p) { return remove(p); });
    } else if (op.remove) {
      remove(op.path);
    } else {
      write(op.path, op);
    }
  }
};

// What the lamp starts with after a cut at `files` (main.cpp fs_pair_boot, then the grade a37e's
// board check uses): "pair", "new effect, older record", "old effect, newer record", "no effect".
// `order`: the effects, oldest first.
std::string boot_grade(std::map<std::string, std::string> files, const std::vector<std::string> &order) {
  if (files.count(kSide)) {
    const std::string &side = files[kSide];
    const bool fwd = files.count(kFx) &&
                     fs_wq::boot_pair(reinterpret_cast<const uint8_t *>(side.data()), side.size(),
                                      reinterpret_cast<const uint8_t *>(fake_hash(files[kFx]).data()));
    if (fwd) files[kLook] = side;
    files.erase(kSide);
  }
  if (!files.count(kFx)) return "no effect";
  const std::string fx = files[kFx];
  const std::string rec = files.count(kLook) ? files[kLook] : "";
  if (rec.size() >= 40 && rec.compare(8, 32, fake_hash(fx)) == 0) return "pair";
  int fi = -1, ri = -1;
  for (int i = 0; i < (int)order.size(); i++) {
    if (order[i] == fx) fi = i;
    if (rec.size() >= 40 && rec.compare(8, 32, fake_hash(order[i])) == 0) ri = i;
  }
  return ri < fi ? "new effect, older record" : "old effect, newer record";
}

// One save of effect `fx` as main.cpp does it with the mesh on: the frame (held for its
// record), the old selection's removal; the record comes from the mesh's next pass.
template <int N>
void save_effect(Queue<N> &q, const std::string &fx, uint32_t now) {
  put(q, w(kFx, fx));
  put(q, rm(kSel));
  q.hold(kFx, now);
}
template <int N>
void record_arrives(Queue<N> &q, const std::string &fx, uint32_t at_s) {
  Op *rec = w(kLook, record(fx, at_s));
  Op *gone = nullptr;
  const auto r = q.attach(kFx, rec, &gone, fits);
  release(gone);
  if (r == Queue<N>::kStale) {
    release(rec);  // it names a frame that is no longer the pending one
  } else if (r == Queue<N>::kAlone) {
    put(q, rec);  // the short path (no queued frame of its own)
  }
}
void release_pair(Op *op) {
  if (op == nullptr) return;
  release_pair(op->pair);
  op->pair = nullptr;
  release(op);
}

}  // namespace

int main() {
  {  // aging's lift: below render in every case (render = 10, writer = idle + 2 = 2)
    assert(fs_wq::lift_prio(10, 10, 2) == 9);  // loopTask AT render's priority (a wss session)
    assert(fs_wq::lift_prio(11, 10, 2) == 9);  // (above it: still below render)
    assert(fs_wq::lift_prio(9, 10, 2) == 9);   // loopTask below render (a phone link settled)
    assert(fs_wq::lift_prio(5, 10, 2) == 5);   // its own priority otherwise
    assert(fs_wq::lift_prio(2, 10, 2) == 0);   // nothing to lift to
    assert(fs_wq::lift_prio(1, 10, 2) == 0);
    for (unsigned lp = 0; lp < 25; lp++) assert(fs_wq::lift_prio(lp, 10, 2) < 10);
  }

  {  // make: a write of a ++ b, a removal, a path too long.
    const uint8_t a[] = {'h', 'e'}, b[] = {'y'};
    Op *op = fs_wq::make(count_alloc, "/lfs/x", a, 2, b, 1, false);
    assert(op && op->len == 3 && !op->remove && val(op) == "hey" && std::string(op->path) == "/lfs/x");
    release(op);
    std::string longp(300, 'p');
    assert(fs_wq::make(count_alloc, longp.c_str(), a, 2, nullptr, 0, false) == nullptr);
    assert(fs_wq::make([](size_t) -> void * { return nullptr; }, "/lfs/x", a, 2, nullptr, 0, false) == nullptr);
  }
  {  // Latest wins: three saves of one path while the writer is busy elsewhere = one write.
    Queue<4> q;
    put(q, w("/lfs/fx_sel.pb", "s1"));
    put(q, w("/lfs/fx_sel.pb", "s2"));
    put(q, w("/lfs/fx_sel.pb", "s3"));
    assert(q.queued() == 1);
    Flash f;
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release) == 1) {
    }
    assert(f.log.size() == 1 && f.log[0] == "wr /lfs/fx_sel.pb=s3");
    assert(q.idle());
  }
  {  // Ordering: ops reach the flash in the order of their LAST update.
    Queue<6> q;
    put(q, w("/lfs/fx_sel.pb", "old"));  // a selection save...
    put(q, w("/lfs/fx.pb", "B"));         // ...then an effect change writes fx.pb
    put(q, rm("/lfs/fx_sel.pb"));         // and drops the old selection: after fx.pb
    put(q, w("/lfs/kp_a.0", "k"));
    Flash f;
    f.files["/lfs/fx_sel.pb"] = "older";
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release) == 1) {
    }
    assert(f.log.size() == 3);
    assert(f.log[0] == "wr /lfs/fx.pb=B");
    assert(f.log[1] == "rm /lfs/fx_sel.pb");
    assert(f.log[2] == "wr /lfs/kp_a.0=k");
    assert(f.files.count("/lfs/fx_sel.pb") == 0);
  }
  {  // Read-through: a get after a set sees the set, queued or in flight; a removal reads absent.
    Queue<4> q;
    assert(q.find("/lfs/fx.pb") == nullptr);  // nothing pending: read the flash
    put(q, w("/lfs/fx.pb", "A"));
    assert(val(q.find("/lfs/fx.pb")) == "A");
    Op *flight = q.begin();  // the writer takes it...
    assert(flight && val(q.find("/lfs/fx.pb")) == "A");  // ...still served while it writes
    put(q, w("/lfs/fx.pb", "B"));                         // a newer set while A is in flight
    assert(val(q.find("/lfs/fx.pb")) == "B");             // the newest wins the read
    assert(q.queued() == 1);                               // the in-flight A is not displaced
    put(q, rm("/lfs/fx.pb"));
    const Op *r = q.find("/lfs/fx.pb");
    assert(r && r->remove);
    assert(q.begin() == nullptr);  // one in flight at a time
    release(q.end());
    assert(q.find("/lfs/fx.pb")->remove);
    release(q.begin());
    q.end();
    assert(q.find("/lfs/fx.pb") == nullptr && q.idle());
  }
  {  // Full: put refuses without taking the op (the caller writes it in place).
    Queue<2> q;
    put(q, w("/lfs/a", "1"));
    put(q, w("/lfs/b", "2"));
    Op *c = w("/lfs/c", "3");
    Op *gone = nullptr;
    assert(!q.put(c, &gone) && gone == nullptr);
    release(c);
    put(q, w("/lfs/a", "4"));  // a displacement always fits
    assert(q.queued() == 2 && val(q.find("/lfs/a")) == "4");
    while (fs_wq::step(q, nolock, nolock, [](const Op &) {}, release) == 1) {
    }
  }
  {  // A synchronous write supersedes: drop the queued op (latest wins); one in flight stays.
    Queue<4> q;
    put(q, w("/lfs/fx.pb", "old"));
    put(q, w("/lfs/kp_a.0", "k"));
    Op *gone = q.drop("/lfs/fx.pb");
    assert(gone && val(gone) == "old");
    release(gone);
    assert(q.drop("/lfs/fx.pb") == nullptr && q.find("/lfs/fx.pb") == nullptr);
    Op *k = q.begin();
    assert(q.in_flight("/lfs/kp_a.0") && !q.in_flight("/lfs/fx.pb"));
    assert(q.drop("/lfs/kp_a.0") == nullptr);  // in flight: not dropped
    release(q.end());
    assert(k != nullptr && !q.in_flight("/lfs/kp_a.0") && q.idle());
  }
  {  // pending_bytes: whole blocks, queued + in flight.
    Queue<4> q;
    put(q, w("/lfs/a", std::string(10, 'x')));
    put(q, w("/lfs/b", std::string(4097, 'x')));
    put(q, rm("/lfs/c"));
    assert(q.pending_bytes(4096) == 4096 + 8192);
    Op *a = q.begin();
    assert(q.pending_bytes(4096) == 4096 + 8192);
    release(q.end());
    assert(a != nullptr && q.pending_bytes(4096) == 8192);
    while (fs_wq::step(q, nolock, nolock, [](const Op &) {}, release) == 1) {
    }
  }
  {  // Flush before a reboot / OTA: drain writes everything on the calling task, in order,
     // after waiting out the op the writer task has in flight.
    Queue<6> q;
    Flash f;
    put(q, w("/lfs/fx.pb", "A"));
    put(q, w("/lfs/fx_sel.pb", "s"));
    put(q, w("/lfs/mesh.bin", "m"));
    Op *flight = q.begin();  // the writer task is mid-write of fx.pb
    int waits = 0;
    bool ok = fs_wq::drain(
        q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release,
        [&] {
          if (++waits == 3) {  // the writer finishes its op while the drain waits
            f.apply(*flight);
            q.end();
            release(flight);
          }
        },
        100);
    assert(ok && q.idle());
    assert(waits == 3);
    assert(f.log.size() == 3 && f.log[0] == "wr /lfs/fx.pb=A" && f.log[1] == "wr /lfs/fx_sel.pb=s" &&
           f.log[2] == "wr /lfs/mesh.bin=m");
    // A writer that never finishes: the drain gives up after max_waits (never hangs a reboot).
    put(q, w("/lfs/x", "1"));
    Op *stuck = q.begin();
    put(q, w("/lfs/y", "2"));
    int n = 0;
    assert(!fs_wq::drain(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release, [&] { n++; }, 5));
    assert(n == 5 && f.files.count("/lfs/y") == 0);
    q.end();
    release(stuck);
    assert(fs_wq::drain(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release, [] {}, 0));
    assert(f.files["/lfs/y"] == "2");
  }
  {  // put_next: at the head when neither path is queued, else right after the last of them;
     // the others keep their order, and the same path is displaced (latest wins).
    Queue<8> q;
    put(q, w("/lfs/kp_1", "k"));
    put(q, w("/lfs/fxs", "s"));
    Op *gone = nullptr;
    assert(q.put_next(w("/lfs/look", "L1"), &gone, "/lfs/fx.pb", "/lfs/fx_sel.pb") && gone == nullptr);
    put(q, rm("/lfs/fx_sel.pb"));
    put(q, w("/lfs/fx.pb", "A"));
    put(q, w("/lfs/map", "m"));
    assert(q.put_next(w("/lfs/look", "L2"), &gone, "/lfs/fx.pb", "/lfs/fx_sel.pb"));
    assert(gone != nullptr && val(gone) == "L1");
    release(gone);
    Flash f;
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release) == 1) {
    }
    assert(f.log.size() == 6 && f.log[0] == "wr /lfs/kp_1=k" && f.log[1] == "wr /lfs/fxs=s" &&
           f.log[2] == "rm /lfs/fx_sel.pb" && f.log[3] == "wr /lfs/fx.pb=A" && f.log[4] == "wr /lfs/look=L2" &&
           f.log[5] == "wr /lfs/map=m");
    // A full queue takes nothing (the caller writes it in place) and loses nothing queued.
    Queue<2> full;
    put(full, w("/lfs/a", "1"));
    put(full, w("/lfs/b", "2"));
    Op *x = w("/lfs/c", "3");
    assert(!full.put_next(x, &gone, "/lfs/a", nullptr) && gone == nullptr && full.queued() == 2);
    release(x);
    assert(full.find("/lfs/a") && full.find("/lfs/b"));
    while (fs_wq::step(full, nolock, nolock, [](const Op &) {}, release) == 1) {
    }
  }
  {  // step_path: one op out of order, the rest keep theirs; not queued / busy.
    Queue<4> q;
    put(q, w("/lfs/kp_1", "k"));
    put(q, rm("/lfs/fx_sel.pb"));
    put(q, w("/lfs/fx.pb", "A"));
    Flash f;
    auto ap = [&](const Op &o) { f.apply(o); };
    assert(fs_wq::step_path(q, "/lfs/fx.pb", nolock, nolock, ap, release) == 1);
    assert(fs_wq::step_path(q, "/lfs/fx.pb", nolock, nolock, ap, release) == 0);
    Op *fl = q.begin();
    assert(fs_wq::step_path(q, "/lfs/fx_sel.pb", nolock, nolock, ap, release) == -1);
    q.end();
    release(fl);
    assert(fs_wq::step(q, nolock, nolock, ap, release) == 1 && q.idle());
    assert(f.log.size() == 2 && f.log[0] == "wr /lfs/fx.pb=A" && f.log[1] == "rm /lfs/fx_sel.pb");
  }
  {  // The C6 effect save with no writer task (main.cpp fs_persist_effect, lm_mesh_look_store,
     // fs_wq_loop_pass): a power cut after every flash op. The lamp comes back with the old
     // effect and its own selection, the new effect with the old selection for exactly one
     // step (the removal, written right after it), or the new effect with no selection: never
     // the old effect without its selection. mesh_look.bin is the very next file after the
     // save's two ops, ahead of what was queued before.
    const char *FX = "/lfs/fx.pb", *SEL = "/lfs/fx_sel.pb", *LOOK = "/lfs/mesh_look.bin";
    Queue<8> q;
    Flash f;
    f.files[FX] = "O";
    f.files[SEL] = "sO";
    f.files[LOOK] = "LO";
    std::vector<std::map<std::string, std::string>> cuts{f.files};
    auto ap = [&](const Op &o) {
      f.apply(o);
      cuts.push_back(f.files);
    };
    put(q, w("/lfs/kp_1", "k"));  // older work queued before the save (a keypoint)
    put(q, w(FX, "A"));           // fs_persist_effect: the frame,
    put(q, rm(SEL));              // then the old selection's removal,
    assert(fs_wq::step_path(q, FX, nolock, nolock, ap, release) == 1);   // both on the flash
    assert(fs_wq::step_path(q, SEL, nolock, nolock, ap, release) == 1);  // before the answer
    Op *gone = nullptr;
    assert(q.put_next(w(LOOK, "LA"), &gone, FX, SEL) && gone == nullptr);  // the mesh's record
    while (fs_wq::step(q, nolock, nolock, ap, release) == 1) {  // one per loop pass
    }
    assert(f.log.size() == 4 && f.log[0] == "wr /lfs/fx.pb=A" && f.log[1] == "rm /lfs/fx_sel.pb" &&
           f.log[2] == "wr /lfs/mesh_look.bin=LA" && f.log[3] == "wr /lfs/kp_1=k");
    int mixed = 0;
    for (const auto &c : cuts) {
      const std::string fx = c.at(FX), sel = c.count(SEL) ? c.at(SEL) : "", look = c.at(LOOK);
      const bool old_own = fx == "O" && sel == "sO" && look == "LO";
      const bool new_old_sel = fx == "A" && sel == "sO" && look == "LO";  // one removal long
      // (the new effect before its record: the boot rule's known gap, one file long)
      const bool new_effect = fx == "A" && sel.empty() && (look == "LA" || look == "LO");
      assert(old_own || new_old_sel || new_effect);
      assert(!(fx == "O" && sel.empty()));
      mixed += new_old_sel;
    }
    assert(cuts.size() == 5 && mixed == 1);
  }
  {  // Latest wins with no writer task: a second save before the passes wrote the first one's
     // record: only the newest record lands, after the newest frame; nothing of the old record.
    const char *FX = "/lfs/fx.pb", *SEL = "/lfs/fx_sel.pb", *LOOK = "/lfs/mesh_look.bin";
    Queue<8> q;
    Flash f;
    auto ap = [&](const Op &o) { f.apply(o); };
    Op *gone = nullptr;
    for (const char *e : {"A", "B"}) {
      put(q, w(FX, e));
      put(q, rm(SEL));
      fs_wq::step_path(q, FX, nolock, nolock, ap, release);
      fs_wq::step_path(q, SEL, nolock, nolock, ap, release);
      assert(q.put_next(w(LOOK, std::string("L") + e), &gone, FX, SEL));
      release(gone);
    }
    while (fs_wq::step(q, nolock, nolock, ap, release) == 1) {
    }
    assert(f.files[FX] == "B" && f.files[LOOK] == "LB" && f.files.count(SEL) == 0);
    assert(f.log.back() == "wr /lfs/mesh_look.bin=LB");
    for (const auto &l : f.log) assert(l != "wr /lfs/mesh_look.bin=LA");
  }
  {  // Lent ops (the FX aux region's halves): no copy, the lender's bytes reach the flash, the
     // tag comes back exactly once whether the op is written, displaced or dropped.
    std::string half1 = "effect-A", half2 = "effect-B";
    auto lent = [&](const std::string &b, uint8_t tag) {
      return fs_wq::make_lent(count_alloc, "/lfs/fx.pb", reinterpret_cast<const uint8_t *>(b.data()), b.size(), tag);
    };
    Op *a1 = lent(half1, 1);
    assert(a1 && a1->lent == 1 && cdata(a1) == reinterpret_cast<const uint8_t *>(half1.data()) && a1->data() == nullptr && val(a1) == "effect-A");
    assert(fs_wq::make_lent(count_alloc, "/lfs/fx.pb", nullptr, 4, 1) == nullptr);
    assert(fs_wq::make_lent(count_alloc, "/lfs/fx.pb", cdata(a1), 4, 0) == nullptr);
    Queue<4> q;
    put(q, a1);
    // A newer effect's save displaces the queued one: tag 1 back, the flash only sees B.
    g_returned.clear();
    put(q, lent(half2, 2));
    assert(g_returned.size() == 1 && g_returned[0] == 1);
    // Read-through serves the lender's bytes.
    assert(val(q.find("/lfs/fx.pb")) == "effect-B");
    // In flight it can't be dropped (the writer reads the half); queued it can.
    Op *fl = q.begin();
    assert(q.drop_lent(2, "/lfs/fx.pb") == nullptr);
    put(q, lent(half1, 1));
    // Only the caller's path: a lent save of another file (no newer write follows) stays.
    assert(q.drop_lent(1, "/lfs/fxs_0.pb") == nullptr);
    Op *d = q.drop_lent(1, "/lfs/fx.pb");
    assert(d && d->lent == 1);
    release(d);
    Flash f;
    f.apply(*fl);
    q.end();
    release(fl);
    assert(f.files["/lfs/fx.pb"] == "effect-B");
    assert(g_returned.size() == 3 && g_returned[1] == 1 && g_returned[2] == 2);
    assert(q.idle());
  }
  {  // Power cut during a lent op's write: the writer's path is the same as for a copied op
     // (main.cpp fs_write_parts_: a temp file, fsync, rename), so a cut before the rename
     // leaves the previous whole file, after it the new one, never a mix. Modelled here on
     // a flash that commits a file only at the rename.
    std::map<std::string, std::string> disk = {{"/lfs/fx.pb", "old"}};
    std::string half = "new-effect";
    Op *op = fs_wq::make_lent(count_alloc, "/lfs/fx.pb", reinterpret_cast<const uint8_t *>(half.data()), half.size(), 2);
    for (int cut = 0; cut <= 3; cut++) {  // 0: before the temp, 1: temp written, 2: synced, 3: renamed
      std::map<std::string, std::string> d = disk;
      if (cut >= 1) d["/lfs/fx.pb.tmp"] = val(op);
      if (cut >= 3) {
        d["/lfs/fx.pb"] = d["/lfs/fx.pb.tmp"];
        d.erase("/lfs/fx.pb.tmp");
      }
      assert(d["/lfs/fx.pb"] == (cut >= 3 ? "new-effect" : "old"));
    }
    release(op);
  }

  // Pairs (#1991): a power cut after every flash step of two effect saves in a row, the second
  // arriving at every point of the first one's save (queued, in flight, written), its record
  // before or after the next frame, and a full store failing each write in turn: the lamp
  // always starts with a pair, the old effect with its record or a new one with its own.
  {
    const std::vector<std::string> order{"fxO", "fxA", "fxB"};
    int runs = 0, cuts = 0;
    for (int when = 0; when < 3; when++) {        // B arrives: A queued / in flight / written
      for (int late = 0; late < 2; late++) {      // A's record before / after B's frame is queued
        for (int fail = 0; fail <= 8; fail++) {   // the write that fails (0: none)
          PairFlash f;
          f.files[kFx] = "fxO";
          f.files[kSel] = "selO";
          f.files[kLook] = record("fxO", 100);
          f.fail_at = fail;
          f.cut();
          Queue<8> q;
          auto ap = [&](const Op &o) { f.apply(o); };
          uint32_t now = 1000;
          save_effect(q, "fxA", now);
          assert(q.held(kFx) && fs_wq::step(q, nolock, nolock, ap, release_pair, now + 10, 3000) == 2);
          auto b_arrives = [&] {
            save_effect(q, "fxB", now);
            if (late) record_arrives(q, "fxA", 200);  // (describes A: rides nowhere, B is queued)
            record_arrives(q, "fxB", 300);
          };
          if (!late) record_arrives(q, "fxA", 200);
          if (when == 0) b_arrives();
          if (when == 1) {  // in flight: the writer took A, B comes before it is on the flash
            Op *a = q.begin(now, 3000);
            if (a != nullptr) {
              b_arrives();
              ap(*a);
              q.end();
              release_pair(a);
            } else {
              b_arrives();  // (A still waits for its record: B displaces it)
            }
          }
          if (when == 2) {
            while (fs_wq::step(q, nolock, nolock, ap, release_pair, now, 3000) == 1) {
            }
            b_arrives();
          }
          for (int i = 0; i < 40 && !q.idle(); i++, now += 100) fs_wq::step(q, nolock, nolock, ap, release_pair, now, 3000);
          assert(q.idle());
          for (const auto &c : f.cuts) {
            const std::string g = boot_grade(c, order);
            if (g != "pair") {
              fprintf(stderr, "pair test: when=%d late=%d fail=%d: %s (fx %s)\n", when, late, fail, g.c_str(),
                     c.count(kFx) ? c.at(kFx).c_str() : "-");
            }
            assert(g == "pair");
            cuts++;
          }
          if (fail == 0) assert(f.files[kFx] == "fxB" && boot_grade(f.files, order) == "pair");
          runs++;
        }
      }
    }
    printf("pair test: %d runs, %d cuts, all pairs\n", runs, cuts);
  }
  {  // Full store at the record's side file: the old pair stays whole, the frame isn't written.
    PairFlash f;
    f.files[kFx] = "fxO";
    f.files[kLook] = record("fxO", 100);
    f.fail_at = 1;
    Queue<8> q;
    save_effect(q, "fxA", 0);
    record_arrives(q, "fxA", 200);
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, 0, 3000) == 1) {
    }
    assert(f.files[kFx] == "fxO" && f.files[kLook] == record("fxO", 100) && !f.files.count(kSide));
  }
  {  // A record change with no new effect (the group's look) while a pair is in flight: the
     // short path, after the pair; newest wins on the flash.
    PairFlash f;
    f.files[kFx] = "fxO";
    f.files[kLook] = record("fxO", 100);
    Queue<8> q;
    save_effect(q, "fxA", 0);
    record_arrives(q, "fxA", 200);
    Op *a = q.begin(0, 3000);
    assert(a != nullptr && a->pair != nullptr);
    record_arrives(q, "fxA", 250);  // (A in flight: nothing to ride on)
    assert(val(q.find(kLook)) == record("fxA", 250));
    f.apply(*a);
    q.end();
    release_pair(a);
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, 0, 3000) == 1) {
    }
    assert(f.files[kFx] == "fxA" && f.files[kLook] == record("fxA", 250));
  }
  {  // The same effect shared again (same frame, a newer record): a side file names the newest
     // record, never an older one. A pair cut after its side file: the boot finishes it; a
     // record written on its own afterwards would have removed it first.
    PairFlash f;
    f.files[kFx] = "fxA";
    f.files[kLook] = record("fxA", 100);
    f.fail_at = 2;  // the frame's write (the side file is the first): the side file goes
    Queue<8> q;
    save_effect(q, "fxA", 0);
    record_arrives(q, "fxA", 50);  // (no synced time on a new mesh: the newer record's time is lower)
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release, 0, 3000) == 1) {
    }
    assert(f.files[kLook] == record("fxA", 100) && !f.files.count(kSide));  // the frame failed: old pair
    f.fail_at = 0;
    save_effect(q, "fxA", 0);
    record_arrives(q, "fxA", 50);
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release, 0, 3000) == 1) {
    }
    assert(f.files[kLook] == record("fxA", 50) && !f.files.count(kSide));  // the newer record, lower time
    for (const auto &c : f.cuts) {  // and at every cut: the record that was newest on the flash
      std::map<std::string, std::string> after = c;
      const std::string want = c.count(kSide) ? c.at(kSide) : c.at(kLook);
      assert(boot_grade(after, {"fxA"}) == "pair");
      if (after.count(kSide) && fs_wq::boot_pair(reinterpret_cast<const uint8_t *>(c.at(kSide).data()), c.at(kSide).size(),
                                                  reinterpret_cast<const uint8_t *>(fake_hash(c.at(kFx)).data())))
        after[kLook] = after[kSide];
      assert(after[kLook] == want);
    }
    // A record on its own removes a side file left behind (say a failed rename).
    f.files[kSide] = record("fxA", 10);
    Op *r = w(kLook, record("fxA", 60));
    f.apply(*r);
    release(r);
    assert(!f.files.count(kSide) && f.files[kLook] == record("fxA", 60));
  }
  {  // No record within the wait (the mesh couldn't read the frame): the frame goes alone, and
     // the record follows on the short path. Only here can a cut leave a new effect with its
     // older record (the mesh repairs it at boot): the fallback, not the rule.
    PairFlash f;
    f.files[kFx] = "fxO";
    f.files[kLook] = record("fxO", 100);
    Queue<8> q;
    save_effect(q, "fxA", 0);
    assert(fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, 2999, 3000) == 2);
    assert(fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, 3000, 3000) == 1);
    assert(f.files[kFx] == "fxA");
    while (fs_wq::step(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, 3000, 3000) == 1) {
    }
    // A drain (a planned restart) never waits for a record.
    save_effect(q, "fxB", 4000);
    assert(fs_wq::drain(q, nolock, nolock, [&](const Op &o) { f.apply(o); }, release_pair, [] {}, 0));
    assert(f.files[kFx] == "fxB");
  }
  {  // a map save (kCommit) and the old topology's removal after it (kIfCommitted)
    Queue<8> q;
    const char *MAP = "/lfs/map.pb", *TOPO = "/lfs/topo.pb";
    Op *plain = w(MAP, "m0");
    assert(plain->flags == 0);  // make(): a plain write
    Op *save = w(MAP, "rec");
    save->flags = fs_wq::kCommit;
    Op *gone = nullptr;
    assert(q.put(plain, &gone) && gone == nullptr);
    assert(q.put(save, &gone) && gone == plain);  // displaced: handed back to the caller,
    release(gone);                                // who closes a commit's open file (fs_wq_discard)
    Op *drop_topo = rm(TOPO);
    drop_topo->flags = fs_wq::kIfCommitted;
    drop_topo->after = fs_wq::commit_id(0, 1);
    assert(q.put(drop_topo, &gone) && gone == nullptr);
    // A read sees the save (main.cpp serves its frame, or waits for a windowed one).
    assert(q.find(MAP) == save && (q.find(MAP)->flags & fs_wq::kCommit));
    // Order: the map's commit first, then the removal (applied only if the commit took).
    std::vector<std::string> order;
    fs_wq::CommitLog log;
    auto ap = [&](const Op &op) {
      if (op.flags & fs_wq::kCommit) {
        log.done(fs_wq::commit_id(0, 1), false);  // (this one fails: the flash is full)
        order.push_back(std::string("commit ") + op.path);
      } else if (!log.runs(op)) {
        order.push_back(std::string("kept ") + op.path);
      } else {
        order.push_back(std::string("rm ") + op.path);
      }
    };
    auto nolock = [] {};
    while (fs_wq::step(q, nolock, nolock, ap, release) == 1) {
    }
    assert(order.size() == 2 && order[0] == "commit /lfs/map.pb" && order[1] == "kept /lfs/topo.pb");
    assert(q.idle());
  }
  {  // A failed map commit (flash full) amid #2181's ops: the effect pair and a lent save queued
     // around it still reach the flash, a newer map save displaces a queued commit (handed back:
     // main.cpp closes its temp file), and only the old topology's removal after the failed
     // commit is skipped (a map the flash didn't take keeps its topology).
    Queue<8> q;
    const char *MAP = "/lfs/map.pb", *TOPO = "/lfs/topo.pb";
    std::string half = "lent-sel";
    g_returned.clear();
    save_effect(q, "fxN", 1000);  // fx.pb waits for its record...
    Op *c1 = w(MAP, "rec1");
    c1->flags = fs_wq::kCommit;
    put(q, c1);
    Op *c2 = w(MAP, "rec2");  // a newer upload of the map: displaces c1, never dropped unseen
    c2->flags = fs_wq::kCommit;
    Op *gone = nullptr;
    assert(q.put(c2, &gone) && gone == c1 && (gone->flags & fs_wq::kCommit));
    release(gone);
    Op *drop_topo = rm(TOPO);
    drop_topo->flags = fs_wq::kIfCommitted;
    put(q, drop_topo);
    Op *lop = fs_wq::make_lent(count_alloc, kSel, reinterpret_cast<const uint8_t *>(half.data()), half.size(), 2);
    assert(lop && lop->flags == 0);  // make_lent: a plain write
    put(q, lop);
    record_arrives(q, "fxN", 1);  // ...its record rides with it (#1991)
    Flash f;
    f.files[MAP] = "old-map";
    f.files[TOPO] = "old-topo";
    bool failed = false;
    std::vector<std::string> order;
    auto ap = [&](const Op &op) {
      if (op.flags & fs_wq::kCommit) {
        failed = true;  // ENOSPC: map.pb stays the old one
        order.push_back(std::string("commit failed ") + val(&op));
      } else if ((op.flags & fs_wq::kIfCommitted) && failed) {
        order.push_back(std::string("kept ") + op.path);
      } else {
        f.apply(op);
        if (op.pair != nullptr) f.apply(*op.pair);
        order.push_back(std::string(op.remove ? "rm " : "wr ") + op.path);
      }
    };
    while (fs_wq::step(q, nolock, nolock, ap, release_pair, 1000, 3000) == 1) {
    }
    assert(q.idle());
    assert(f.files[MAP] == "old-map" && f.files[TOPO] == "old-topo");  // the old map, whole
    assert(f.files[kFx] == "fxN" && f.files[kSel] == "lent-sel");      // the rest landed
    int commits = 0, kept = 0;
    for (const auto &o : order) {
      if (o.rfind("commit failed ", 0) == 0) {
        commits++;
        assert(o == "commit failed rec2");  // only the newest save is applied
      }
      if (o == "kept /lfs/topo.pb") kept++;
    }
    assert(commits == 1 && kept == 1);
    assert(g_returned.size() == 1 && g_returned[0] == 2);  // the lent half came back once
  }
  {  // a new map's topology, LED groups and group modules go only once THAT map is committed
     // (#2177): kIfCommitted on its save's number (commit_id). A failed save keeps them for the
     // map the lamp goes back to, whatever other save took meanwhile; a groups upload meanwhile
     // (a synchronous write: drop()) takes the queued drop out, so it never removes newer groups.
    static constexpr const char *MAP = "/lfs/map.pb", *TOPO = "/lfs/topo.pb", *GROUPS = "/lfs/groups.pb",
                                *GM = "/lfs/gm";
    using fs_wq::commit_id;
    struct Run {
      Queue<8> q;
      fs_wq::CommitLog log;
      std::map<const Op *, std::pair<uint32_t, bool>> commits;  // a queued save: its number, result
      std::vector<std::string> order;
      void save(const char *path, uint32_t id, bool ok) {
        Op *gone = nullptr;
        Op *op = w(path, "rec");
        op->flags = fs_wq::kCommit;
        commits[op] = {id, ok};
        assert(q.put(op, &gone));
        if (gone != nullptr) commits.erase(gone);
        release(gone);
      }
      void drops(uint32_t after) {  // main.cpp map_files_drop()
        for (const char *p : {TOPO, GROUPS, GM}) {
          Op *gone = nullptr;
          Op *op = rm(p);
          op->flags = fs_wq::kIfCommitted;
          op->after = after;
          assert(q.put(op, &gone));
          release(gone);
        }
      }
      void drain() {
        auto ap = [&](const Op &op) {
          if (op.flags & fs_wq::kCommit) {
            const auto c = commits.at(&op);
            log.done(c.first, c.second);
            order.push_back(std::string(c.second ? "commit " : "failed ") + op.path);
          } else {
            order.push_back(std::string(log.runs(op) ? "rm " : "kept ") + op.path);
          }
        };
        auto nolock = [] {};
        while (fs_wq::step(q, nolock, nolock, ap, release) == 1) {
        }
        assert(q.idle());
      }
      int count(const char *prefix) const {
        int n = 0;
        for (const auto &o : order) n += o.rfind(prefix, 0) == 0;
        return n;
      }
    };
    Op probe = {};
    probe.flags = fs_wq::kIfCommitted;
    probe.after = commit_id(0, 0);
    assert(!fs_wq::CommitLog{}.runs(probe));  // (nothing stored yet: nothing goes)
    for (int ok = 0; ok < 2; ok++) {  // queued map save, then its drops
      for (int regroup = 0; regroup < 2; regroup++) {
        Run r;
        r.save(MAP, commit_id(0, 1), ok != 0);
        r.drops(commit_id(0, 1));
        if (regroup) {  // the app sends the new map's groups (and a module) before the writer ran
          release(r.q.drop(GROUPS));
          release(r.q.drop(GM));
        }
        r.drain();
        assert(r.order.size() == (regroup ? 2u : 4u));  // newer groups / modules: never removed
        assert(r.order[0] == std::string(ok ? "commit " : "failed ") + MAP);
        assert(r.count("rm ") == (ok ? (regroup ? 1 : 3) : 0));
        assert(r.count("kept ") == (ok ? 0 : (regroup ? 1 : 3)));
      }
    }
    {  // a topology save queued earlier takes; this map, saved in place (queue full), doesn't:
       // the groups stay (the topology's success is not the map's)
      Run r;
      r.save(TOPO, commit_id(1, 3), true);
      r.log.done(commit_id(0, 7), false);  // (fs_map_answer, in place, on loopTask)
      Op *gone = nullptr;
      for (const char *p : {GROUPS, GM}) {  // (the topology's own removal would displace its save)
        Op *op = rm(p);
        op->flags = fs_wq::kIfCommitted;
        op->after = commit_id(0, 7);
        assert(r.q.put(op, &gone) && gone == nullptr);
      }
      r.drain();
      assert(r.order.size() == 3 && r.order[0] == "commit /lfs/topo.pb");
      assert(r.order[1] == "kept /lfs/groups.pb" && r.order[2] == "kept /lfs/gm");
    }
    {  // an earlier map save, still queued, takes AFTER a newer map's in-place save failed:
       // the newer map's drops stay (an older save's success never deletes the newer's groups)
      Run r;
      r.save(MAP, commit_id(0, 4), true);
      r.drops(commit_id(0, 4));
      r.log.done(commit_id(0, 5), false);  // the newer map, in place (queue full), failed
      r.drops(commit_id(0, 5));            // (its drops displace the older map's)
      r.drain();
      assert(r.order.size() == 4 && r.order[0] == "commit /lfs/map.pb");
      assert(r.count("kept ") == 3 && r.count("rm ") == 0);
      assert(r.log.seq[0] == 5 && !r.log.ok[0]);  // (the late older result didn't overwrite it)
    }
    {  // and the other way: the newer in-place save takes, the older queued one fails late
      Run r;
      r.save(MAP, commit_id(0, 4), false);
      r.log.done(commit_id(0, 5), true);
      r.drops(commit_id(0, 5));
      r.drain();
      assert(r.order[0] == "failed /lfs/map.pb" && r.count("rm ") == 3);
    }
    {  // a superseded save (a newer one of the same path displaced it) never ran: its drops,
       // if still queued, can't match and keep the files; the newer save's own drops decide
      Run r;
      r.save(MAP, commit_id(0, 8), true);
      r.drops(commit_id(0, 8));
      r.save(MAP, commit_id(0, 9), true);  // the same fixture again (#1453): no drops of its own
      r.drain();
      assert(r.count("kept ") == 3 && r.order.back() == "commit /lfs/map.pb");
    }
  }
  assert(g_live == 0);
  printf("fs_write_queue_test: PASS\n");
  return 0;
}
