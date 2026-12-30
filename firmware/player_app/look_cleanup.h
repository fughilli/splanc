// Which effects have saved looks on this lamp, and removing the looks of some of them
// (get_saved_looks / remove_saved_looks, feature "look_cleanup"). A look is one small file,
// "kp_<fnv32 of the effect id, 8 hex>.<index>" (ffi.rs kp_file); the lamp knows an effect it
// doesn't hold only by that key. Pure over the filesystem handed in: main.cpp gives it littlefs,
// look_storage_test.cc littlefs on the host.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_looks {

constexpr int kArmGet = 178, kArmRemove = 179, kArmReply = 91;
constexpr int kPageSets = 8;    // sets in one reply: it fits 2,048 B with the longest names
constexpr int kNames = 3;       // look names per set
constexpr int kNameMax = 32;    // ledmapper_keypoint MAX_NAME
constexpr int kKeysMax = 16;    // keys in one remove_saved_looks
constexpr int kLooksMax = 16;   // ledmapper_keypoint MAX_KEYPOINTS
constexpr size_t kReplyMax = 4 + kPageSets * (2 + 5 + 2 + 2 + kNames * (2 + kNameMax)) + 5 + 4 * 6;

// "kp_1a2b3c4d.7" -> key and index; false for any other name (a leftover ".tmp" too).
inline bool parse_file(const char *name, uint32_t *key, int *index) {
  if (strncmp(name, "kp_", 3) != 0) return false;
  uint32_t k = 0;
  for (int i = 3; i < 11; i++) {
    const char c = name[i];
    const int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
    if (v < 0) return false;
    k = k << 4 | (uint32_t)v;
  }
  if (name[11] != '.') return false;
  int n = 0;
  const char *p = name + 12;
  if (*p == '\0') return false;
  for (; *p != '\0'; p++) {
    if (*p < '0' || *p > '9' || p - name > 13) return false;
    n = n * 10 + (*p - '0');
  }
  if (n >= kLooksMax) return false;
  *key = k;
  *index = n;
  return true;
}

// The file's name (at least 16 bytes).
inline void file_name(char *out, uint32_t key, int index) {
  memcpy(out, "kp_", 3);
  for (int i = 0; i < 8; i++) out[3 + i] = "0123456789abcdef"[key >> (28 - 4 * i) & 15];
  char *p = out + 11;
  *p++ = '.';
  if (index >= 10) *p++ = (char)('0' + index / 10);
  *p++ = (char)('0' + index % 10);
  *p = '\0';
}

inline uint32_t fnv1a(const uint8_t *p, size_t n) {
  uint32_t h = 0x811c9dc5u;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 0x01000193u;
  return h;
}

inline bool varint(const uint8_t *b, size_t len, size_t *o, uint32_t *v) {
  uint64_t r = 0;
  for (int s = 0; s < 35 && *o < len; s += 7) {
    const uint8_t c = b[(*o)++];
    r |= (uint64_t)(c & 0x7f) << s;
    if (!(c & 0x80)) return *v = (uint32_t)r, r <= 0xffffffffu;
  }
  return false;
}

// The key of the effect a stored submit_effect frame holds (its first bytes are enough: the id
// is the first field); 0 when it isn't one.
inline uint32_t frame_key(const uint8_t *b, size_t len) {
  size_t o = 2;
  uint32_t n;
  if (len < 4 || b[0] != 0xaa || b[1] != 0x01 || !varint(b, len, &o, &n)) return 0;
  if (o >= len || b[o++] != 0x0a || !varint(b, len, &o, &n) || n == 0 || n > len - o) return 0;
  return fnv1a(b + o, n);
}

struct Request {
  bool remove = false;
  uint32_t after = 0;  // get: sets with a larger key (0: from the start)
  uint32_t keys[kKeysMax];
  int n = 0;
  bool bad = false;  // malformed, or more than kKeysMax keys
};

inline uint32_t le32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

// The request of `arm` in a ClientMessage frame.
inline Request parse(int arm, const uint8_t *b, size_t len) {
  Request r;
  r.remove = arm == kArmRemove;
  r.bad = true;
  size_t o = 0;
  uint32_t tag, n;
  while (o < len) {
    if (!varint(b, len, &o, &tag)) return r;
    if ((tag & 7) == 0) {  // a scalar beside the oneof
      if (!varint(b, len, &o, &n)) return r;
      continue;
    }
    if ((tag & 7) != 2 || !varint(b, len, &o, &n) || n > len - o) return r;
    if ((int)(tag >> 3) == arm) {
      const size_t end = o + n;
      while (o < end) {
        if (!varint(b, end, &o, &tag)) return r;
        uint32_t bytes = 4;
        if ((tag & 7) == 2) {  // packed
          if (!varint(b, end, &o, &bytes)) return r;
        } else if ((tag & 7) != 5) {
          return r;
        }
        if (tag >> 3 != 1 || bytes > end - o || bytes % 4 != 0) return r;
        for (uint32_t i = 0; i < bytes; i += 4, o += 4) {
          if (!r.remove) {
            r.after = le32(b + o);
          } else {
            if (r.n == kKeysMax) return r;
            r.keys[r.n++] = le32(b + o);
          }
        }
      }
      r.bad = false;
      return r;
    }
    o += n;
  }
  return r;
}

struct Set {
  uint32_t key;
  uint16_t looks;  // bit i: index i is there
  bool in_use;
  uint8_t name_len[kNames];
  char name[kNames][kNameMax];
};

struct Found {
  Set set[kPageSets];
  int n = 0;
  uint32_t next = 0, total_sets = 0, total_looks = 0, removed = 0, remaining = 0;
};

inline int count_bits(uint32_t v) {
  int n = 0;
  for (; v != 0; v &= v - 1) n++;
  return n;
}

// Fs: `bool list(F)` calls F(const char *name) for every file under the base; littlefs lists
// them sorted by name, so one effect's looks come together and the keys ascend.
template <typename Fs>
bool scan(Fs &fs, uint32_t after, Found *out) {
  bool any = false;
  uint32_t last = 0;
  return fs.list([&](const char *name) {
    uint32_t key;
    int i;
    if (!parse_file(name, &key, &i)) return;
    out->total_looks++;
    const bool fresh = !any || key != last;
    any = true;
    last = key;
    if (fresh) out->total_sets++;
    if (after != 0 && key <= after) return;
    if (fresh) {
      if (out->n == kPageSets) {
        if (out->next == 0) out->next = out->set[kPageSets - 1].key;
        return;
      }
      out->set[out->n] = Set{};
      out->set[out->n++].key = key;
    }
    if (out->next == 0) out->set[out->n - 1].looks |= (uint16_t)(1u << i);
  });
}

// The names of the first kNames looks of each set found. Fs: `int read(name, buf, cap)`.
template <typename Fs>
void read_names(Fs &fs, Found *f) {
  for (int s = 0; s < f->n; s++) {
    int k = 0;
    for (int i = 0; i < kLooksMax && k < kNames; i++) {
      if (!(f->set[s].looks & (1u << i))) continue;
      char name[16];
      uint8_t rec[5 + kNameMax];  // "SKP1", the name's length, the name
      file_name(name, f->set[s].key, i);
      const int got = fs.read(name, rec, sizeof rec);
      if (got < 5 || memcmp(rec, "SKP1", 4) != 0 || rec[4] > kNameMax || got < 5 + rec[4]) continue;
      f->set[s].name_len[k] = rec[4];
      memcpy(f->set[s].name[k++], rec + 5, rec[4]);
    }
  }
}

// Remove the looks of `keys` (those in `skip`, a bit per key, stay and are not counted), at
// least one per call and until `more()` says no; the client asks again while `remaining` > 0.
// Each removal is one littlefs commit, so a power cut leaves whole looks, and it takes no
// new block, so it works on a full storage. Fs: `bool remove(name)`.
template <typename Fs, typename More>
bool remove_looks(Fs &fs, const uint32_t *keys, int n, uint32_t skip, More more, Found *out) {
  uint16_t looks[kKeysMax] = {};
  bool any = false;
  uint32_t last = 0;
  const bool ok = fs.list([&](const char *name) {
    uint32_t key;
    int i;
    if (!parse_file(name, &key, &i)) return;
    out->total_looks++;
    if (!any || key != last) out->total_sets++;
    any = true;
    last = key;
    for (int k = 0; k < n; k++) {
      if (keys[k] != key) continue;
      if (!(skip & (1u << k))) looks[k] |= (uint16_t)(1u << i);
      break;  // (a key named twice counts once)
    }
  });
  if (!ok) return false;
  bool go = true;
  for (int k = 0; k < n; k++) {
    const uint16_t had = looks[k];
    for (int i = 0; i < kLooksMax && go; i++) {
      if (!(looks[k] & (1u << i))) continue;
      char name[16];
      file_name(name, keys[k], i);
      if (!fs.remove(name)) continue;  // counted as remaining; the next one may still go
      looks[k] &= (uint16_t)~(1u << i);
      out->removed++;
      out->total_looks--;
      go = more();
    }
    if (had != 0 && looks[k] == 0) out->total_sets--;
    out->remaining += (uint32_t)count_bits(looks[k]);
  }
  return true;
}

// ServerMessage{saved_looks}. Returns its length (at most kReplyMax), 0 when it doesn't fit.
struct Out {
  uint8_t *b;
  size_t cap, n = 0;
  bool ok = true;
  void u8(uint8_t v) {
    if (n < cap) b[n++] = v;
    else ok = false;
  }
  void vi(uint32_t v) {
    for (; v >= 0x80; v >>= 7) u8((uint8_t)(v | 0x80));
    u8((uint8_t)v);
  }
  void num(int field, uint32_t v) {
    if (v != 0) vi((uint32_t)field << 3), vi(v);
  }
  void f32(int field, uint32_t v) {
    if (v == 0) return;
    vi((uint32_t)field << 3 | 5);
    for (int i = 0; i < 4; i++) u8((uint8_t)(v >> (8 * i)));
  }
};
inline size_t vi_len(uint32_t v) {
  size_t n = 1;
  for (; v >= 0x80; v >>= 7) n++;
  return n;
}

inline size_t encode_body(const Found &f, uint8_t *out, size_t cap) {
  Out w{out, cap};
  for (int s = 0; s < f.n; s++) {
    const Set &e = f.set[s];
    size_t len = (e.key ? 5 : 0) + 2 + (e.in_use ? 2 : 0);
    for (int k = 0; k < kNames; k++) len += e.name_len[k] ? 2 + e.name_len[k] : 0;
    w.vi(1 << 3 | 2), w.vi((uint32_t)len);
    w.f32(1, e.key);
    w.num(2, (uint32_t)count_bits(e.looks));
    for (int k = 0; k < kNames; k++) {
      if (e.name_len[k] == 0) continue;
      w.vi(3 << 3 | 2), w.vi(e.name_len[k]);
      for (int i = 0; i < e.name_len[k]; i++) w.u8((uint8_t)e.name[k][i]);
    }
    w.num(4, e.in_use);
  }
  w.f32(2, f.next);
  w.num(3, f.total_sets);
  w.num(4, f.total_looks);
  w.num(5, f.removed);
  w.num(6, f.remaining);
  return w.ok ? w.n : 0;
}

inline size_t encode(const Found &f, uint8_t *out, size_t cap) {
  constexpr size_t kHead = 4;  // the arm's 2-byte tag and up to 2 bytes of length
  if (cap <= kHead) return 0;
  const size_t n = encode_body(f, out + kHead, cap - kHead);
  if (n >= 1 << 14 || (n == 0 && (f.n != 0 || f.total_looks != 0))) return 0;
  Out h{out, kHead};
  h.vi((uint32_t)kArmReply << 3 | 2);
  h.vi((uint32_t)n);
  memmove(out + h.n, out + kHead, n);
  return h.n + n;
}

}  // namespace lm_looks
