// Undo rv_addr.py's encode(): put the distances back into the jumps and address pairs of a
// RISC-V image, in place. Why it is stored that way, and the format: rv_addr.py.
//
// Works on the whole unpacked image, so no instruction pair is ever cut in two by a block
// boundary. No allocation, no table, a few words of stack. Header-only and dependency-free:
// the P4 player and the host tests use the same code.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace rv_addr {

inline uint32_t le32(const uint8_t* p) {
  return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}
inline void put_le32(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)v;
  p[1] = (uint8_t)(v >> 8);
  p[2] = (uint8_t)(v >> 16);
  p[3] = (uint8_t)(v >> 24);
}

// `keep`: `n_keep` little-endian u32 positions to leave alone, ascending. False when one of
// them is never reached: the list doesn't belong to these bytes, and `b` is no image then.
inline bool decode(uint8_t* b, size_t len, const uint8_t* keep, size_t n_keep) {
  size_t k = 0;
  for (size_t i = 0; i + 7 < len;) {
    const uint8_t op = b[i];
    if ((op & 3) != 3) {  // a 16-bit instruction
      i += 2;
      continue;
    }
    if ((op == 0x6F || op == 0xEF) && (b[i + 1] & 15) == 0) {  // JAL x0 / JAL ra
      uint32_t v = (uint32_t)(b[i + 1] >> 4) << 16 | (uint32_t)b[i + 2] << 8 | b[i + 3];
      v = (v - (uint32_t)(i >> 1)) & 0xFFFFF;
      put_le32(b + i, op | (v >> 19) << 31 | (v >> 11 & 0xFF) << 12 | (v >> 10 & 1) << 20 | (v & 0x3FF) << 21);
    } else if ((op & 0x7F) == 0x17) {  // AUIPC
      const uint32_t w = le32(b + i), second = w >> 12, rd = second >> 15 & 31, used = second & 0x7F;
      if ((w >> 7 & 31) == 0 && rd != 0 && (used == 0x67 || used == 0x13 || used == 0x03)) {
        if (k < n_keep && le32(keep + 4 * k) == i) {
          k++;
        } else {
          const uint32_t target = (uint32_t)b[i + 4] << 24 | (uint32_t)b[i + 5] << 16 | (uint32_t)b[i + 6] << 8 | b[i + 7];
          const uint32_t dist = target - (uint32_t)i;
          put_le32(b + i, 0x17 | rd << 7 | ((dist + 0x800) & 0xFFFFF000));
          put_le32(b + i + 4, second | (dist & 0xFFF) << 20);
          i += 8;
          continue;
        }
      }
    }
    i += 4;
  }
  return k == n_keep;
}

}  // namespace rv_addr
