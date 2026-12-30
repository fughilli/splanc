// How c6_bundle.py's blob is read: its header and image table, and how each image is packed.
// Header-only and dependency-free, so the host tests use the same code as the lamp.
//
//   "C6B1", u32 count, u8[32] app_elf_sha256,
//   count x { u32 offset, u32 size | packing << 24, u32 zsize, u8[16] md5 }, the packed images
//
// A bundle with a packing this firmware doesn't know is no bundle at all to it (valid()):
// it is refused before anything asks the C6 for its flasher.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace c6b {

enum Packing : uint8_t {
  kZlib = 0,        // a zlib stream (all bundles up to firmware-v1.19.x)
  kZlibRvAddr = 1,  // rv_addr.py's encode(), then zlib; after the stream, its `keep` list
};

constexpr size_t kHeader = 40, kEntry = 28;
constexpr uint32_t kMaxImages = 16;

struct Entry {
  uint32_t offset, size, zsize;
  uint8_t packing;
  const uint8_t* md5;  // of the unpacked image
  const uint8_t* z;
};

inline uint32_t le32(const uint8_t* p) {
  return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

// The i-th image of a blob whose header and table are inside `len`; false past the last one.
inline bool entry(const uint8_t* data, size_t len, uint32_t i, Entry* out) {
  if (!data || len < kHeader || memcmp(data, "C6B1", 4) != 0) return false;
  const uint32_t count = le32(data + 4);
  if (count > kMaxImages || kHeader + count * kEntry > len || i >= count) return false;
  size_t at = kHeader + count * kEntry;
  for (uint32_t k = 0;; k++) {
    const uint8_t* e = data + kHeader + k * kEntry;
    const uint32_t zsize = le32(e + 8);
    if (zsize > len - at) return false;
    if (k == i) {
      *out = {le32(e), le32(e + 4) & 0xFFFFFF, zsize, (uint8_t)(le32(e + 4) >> 24), e + 12, data + at};
      return true;
    }
    at += zsize;
  }
}

// All of it is there, and every image is packed in a way this firmware can unpack.
inline bool valid(const uint8_t* data, size_t len) {
  if (!data || len < kHeader || memcmp(data, "C6B1", 4) != 0) return false;
  const uint32_t count = le32(data + 4);
  if (count == 0) return false;
  Entry e;
  for (uint32_t i = 0; i < count; i++)
    if (!entry(data, len, i, &e) || e.packing > kZlibRvAddr) return false;
  return true;
}

// A zlib stream around `size` bytes that aren't compressed, for the ROM path: its stub takes
// zlib only. stored_len() is the stream's length.
constexpr uint32_t kStoredMax = 0xFFFF;
constexpr size_t stored_len(size_t size) { return 2 + (size + kStoredMax - 1) / kStoredMax * 5 + size + 4; }

// Builds it in place: `buf` holds stored_len(size) bytes and the image is its last `size`.
inline void store(uint8_t* buf, size_t size) {
  const uint8_t* from = buf + stored_len(size) - size;
  uint32_t a = 1, b = 0;  // Adler-32 of the image
  uint8_t* w = buf;
  size_t left = size;
  uint8_t head[7] = {0x78, 0x01};
  size_t h = 2;
  while (left) {
    const uint32_t n = left < kStoredMax ? (uint32_t)left : kStoredMax;
    for (uint32_t k = 0; k < n; k++) {
      a += from[k];
      if (a >= 65521) a -= 65521;
      b += a;
      if (b >= 65521) b -= 65521;
    }
    head[h++] = left == n;
    head[h++] = (uint8_t)n;
    head[h++] = (uint8_t)(n >> 8);
    head[h++] = (uint8_t)~n;
    head[h++] = (uint8_t)(~n >> 8);
    memmove(w + h, from, n);  // the gap in front of `from` still holds this and all later heads
    memcpy(w, head, h);
    w += h + n;
    from += n;
    left -= n;
    h = 0;
  }
  const uint8_t adler[4] = {(uint8_t)(b >> 8), (uint8_t)b, (uint8_t)(a >> 8), (uint8_t)a};
  memcpy(w, adler, 4);
}

}  // namespace c6b
