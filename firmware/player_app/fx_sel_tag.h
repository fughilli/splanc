// The stored effect selection (fx_sel.pb: the last set_effect / set_uniforms for deck A)
// belongs to the stored effect (fx.pb) it was made for. An effect save writes fx.pb, then
// removes fx_sel.pb; a power cut between the two left the new effect with the old effect's
// selection, and a selection that names a stored effect could even show a different effect
// than the one saved. So fx_sel.pb now starts with a tag: the CRC-32 of the fx.pb frame it
// was made for (0: no fx.pb). At boot a selection whose tag doesn't match fx.pb is stale and
// is not replayed, whatever order the two files reached the flash in.
//
// File: 'F' 'S' 'T' '1' ‖ crc32 (LE) ‖ the frame. A file without the magic is a selection an
// older firmware wrote (no tag): replayed as before. Host-tested (fx_sel_tag_test.cc).
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace fx_sel_tag {

constexpr size_t kLen = 8;
constexpr uint8_t kMagic[4] = {'F', 'S', 'T', '1'};

// The tag for a selection made while fx.pb's frame has CRC `fx_crc`.
inline void encode(uint32_t fx_crc, uint8_t out[kLen]) {
  memcpy(out, kMagic, 4);
  for (int i = 0; i < 4; i++) out[4 + i] = (uint8_t)(fx_crc >> (8 * i));
}

enum class Replay {
  kLegacy,  // no tag (an older firmware's file): replay the whole file
  kMatch,   // tagged for this fx.pb: replay the frame after the tag
  kStale,   // tagged for another fx.pb (or nothing after the tag): don't replay
};

// What to do with a stored selection `file` (n bytes) at boot, fx.pb's CRC being `fx_crc`.
// *frame_off: where the frame starts (kLegacy: 0, kMatch: kLen).
inline Replay check(const uint8_t *file, size_t n, uint32_t fx_crc, size_t *frame_off) {
  *frame_off = 0;
  if (n < kLen || memcmp(file, kMagic, 4) != 0) return Replay::kLegacy;
  uint32_t tag = 0;
  for (int i = 0; i < 4; i++) tag |= (uint32_t)file[4 + i] << (8 * i);
  if (tag != fx_crc || n == kLen) return Replay::kStale;
  *frame_off = kLen;
  return Replay::kMatch;
}

}  // namespace fx_sel_tag
