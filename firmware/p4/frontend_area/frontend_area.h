// Where the P4 keeps the C6 front end it carries (D-975, option A): outside its app slots,
// in flash the partition table doesn't name.
//
// The P4's table (//firmware/p4:partitions_p4_ota.csv) ends at 0x700000; a 16 MB chip has
// 9 MB after that. Each app slot owns an area there:
//   ota_0 (app0, 0x010000) -> 0x700000
//   ota_1 (app1, 0x400000) -> 0x900000
// 2 MB each. An update writes the new front end into the area of the slot it installs to,
// which is never the running slot, so a power cut at any point leaves the running app with
// its own front end, and a rollback finds the old one where it left it.
//
// The update package keeps the format every P4 release reads: the app image, padded with
// 0xFF to a 4 KB boundary, then the front-end bundle (c6_bundle.py's "C6B1" blob). A
// 1.19.x receiver writes all of it into its slot (it checks the bytes' SHA-256 and the
// image header, and ignores what follows the image); this firmware writes the image into
// the slot and the rest into the slot's area. So a release that still fits a 3 MB slot
// with its front end is the bridge from 1.19.x, and after it the app slot holds the app
// only.
//
// Header-only and dependency-free: the P4 player and the host tests use the same code.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace fe_area {

constexpr uint32_t kSlot0 = 0x010000;  // app0 / ota_0
constexpr uint32_t kSlot1 = 0x400000;  // app1 / ota_1
constexpr uint32_t kArea0 = 0x700000;
constexpr uint32_t kArea1 = 0x900000;
constexpr uint32_t kAreaSize = 0x200000;  // 2 MB
constexpr uint32_t kAlign = 0x1000;       // the bundle starts on a flash sector

// The area of the slot at `slot_address`, or 0 for an address that isn't a slot.
inline uint32_t area_for_slot(uint32_t slot_address) {
  return slot_address == kSlot0 ? kArea0 : slot_address == kSlot1 ? kArea1 : 0;
}

inline uint32_t align_up(uint32_t n) { return (n + kAlign - 1) & ~(kAlign - 1); }

// Whether this board can use the areas: its flash reaches past the last one and no
// partition overlaps them (`parts`: each partition's {address, size}). A board that can't
// keeps the front end after the image in the slot, as 1.19.x did.
inline bool areas_usable(uint32_t flash_size, const uint32_t (*parts)[2], size_t n) {
  constexpr uint32_t lo = kArea0 < kArea1 ? kArea0 : kArea1;
  constexpr uint32_t hi = (kArea0 > kArea1 ? kArea0 : kArea1) + kAreaSize;
  if (flash_size < hi) return false;
  for (size_t i = 0; i < n; ++i)
    if (parts[i][0] < hi && parts[i][0] + parts[i][1] > lo) return false;
  return true;
}

// The length of an ESP app image (esp_image_format.h), followed byte by byte as it streams
// in, so a receiver knows where the image ends before it has all of it:
//   a 24-byte header (magic 0xE9, segment count at [1], hash_appended at [23]);
//   per segment, an 8-byte header (load address, data length) and the data;
//   padding to 16 bytes with the checksum as the last byte;
//   32 bytes of SHA-256 when hash_appended is 1.
// (No signature block: the P4 doesn't use secure boot.)
class ImageEnd {
 public:
  // Feeds the next bytes of the stream. Returns false once the stream can't be an image.
  bool feed(const uint8_t* p, size_t n) {
    for (size_t i = 0; i < n && state_ != kBad; i++) step(p[i]);
    return state_ != kBad;
  }
  // The image's length once its last segment header has been read, else 0.
  uint32_t length() const { return state_ == kKnown ? length_ : 0; }
  bool bad() const { return state_ == kBad; }

 private:
  enum State { kHeader, kSegHeader, kSegData, kKnown, kBad };

  void step(uint8_t b) {
    pos_++;
    switch (state_) {
      case kHeader:
        if (pos_ == 1 && b != 0xE9) state_ = kBad;
        if (pos_ == 2) segments_ = b;
        if (pos_ == 24) {
          hash_ = b == 1;
          if (segments_ == 0 || segments_ > 16) {
            state_ = kBad;
            return;
          }
          state_ = kSegHeader;
          got_ = 0;
        }
        return;
      case kSegHeader:
        seg_[got_++] = b;
        if (got_ == 8) {
          memcpy(&left_, seg_ + 4, 4);  // little-endian: the P4 and every host we build on
          got_ = 0;
          if (left_ > 0x01000000) {
            state_ = kBad;
            return;
          }
          if (left_ == 0) end_segment();
          else state_ = kSegData;
        }
        return;
      case kSegData:
        if (--left_ == 0) end_segment();
        return;
      case kKnown:
      case kBad:
        return;
    }
  }

  void end_segment() {
    if (--segments_ > 0) {
      state_ = kSegHeader;
      return;
    }
    // Pad so the checksum byte ends a 16-byte block, then the appended hash.
    uint32_t len = pos_ + 1;
    len = (len + 15) & ~15u;
    length_ = len + (hash_ ? 32 : 0);
    state_ = kKnown;
  }

  State state_ = kHeader;
  uint32_t pos_ = 0, left_ = 0, length_ = 0;
  uint8_t segments_ = 0, got_ = 0;
  uint8_t seg_[8] = {};
  bool hash_ = false;
};

// Where the bundle starts in an update stream whose image is `image_len` bytes long.
inline uint32_t bundle_offset(uint32_t image_len) { return align_up(image_len); }

// Where the stream's byte at `offset` belongs, given the image's padded end (0 while it
// isn't known yet): in the slot (`*to_area` false) or in the area, at `*at` either way.
// Returns false for a byte past the area.
inline bool route(uint32_t offset, uint32_t bundle_at, bool* to_area, uint32_t* at) {
  if (bundle_at == 0 || offset < bundle_at) {
    *to_area = false;
    *at = offset;
    return true;
  }
  *to_area = true;
  *at = offset - bundle_at;
  return *at < kAreaSize;
}

// Reads `len` bytes in chunks of at most `cap` through `buf` and feeds each chunk to
// `update`, in order: read(offset, buf, n) -> bool, update(buf, n). Stops at the first
// failed read. The player hashes the carried bundle with it through a 4 KB PSRAM buffer,
// or a 256 B stack one when PSRAM can't be had; the bytes fed are the same either way.
template <class Read, class Update>
inline bool for_each_chunk(uint32_t len, uint8_t *buf, uint32_t cap, Read read, Update update) {
  if (!cap) return false;
  for (uint32_t o = 0; o < len; o += cap) {
    const uint32_t n = len - o < cap ? len - o : cap;
    if (!read(o, buf, n)) return false;
    update(buf, n);
  }
  return true;
}

// The first place in `p[0..n)` holding `len` bytes of `what`, or nullptr.
inline const uint8_t* find(const uint8_t* p, size_t n, const char* what, size_t len) {
  for (const uint8_t* end = p + n; (size_t)(end - p) >= len;) {
    p = static_cast<const uint8_t*>(memchr(p, what[0], (size_t)(end - p) - len + 1));
    if (!p) return nullptr;
    if (memcmp(p, what, len) == 0) return p;
    p++;
  }
  return nullptr;
}

// The length of the bundle (c6_bundle.py) starting at `p`, from its own table, or 0 when there
// is none, or not all of it within `room`.
inline size_t bundle_length(const uint8_t* p, size_t room) {
  if (room < 40 || memcmp(p, "C6B1", 4) != 0) return 0;
  uint32_t count;
  memcpy(&count, p + 4, 4);
  if (count == 0 || count > 16) return 0;
  uint64_t len = 40 + (uint64_t)count * 28;
  if (len > room) return 0;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t z;
    memcpy(&z, p + 40 + i * 28 + 8, 4);
    len += z;
  }
  return len <= room ? (size_t)len : 0;
}

}  // namespace fe_area
