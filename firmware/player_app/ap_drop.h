// A deauthentication or disassociation from our AP, before the station acts on it (#1793).
//
// The C6's MAC hands up every frame, also one whose FCS failed: a frame damaged on the air
// reaches the transport unflagged (the RX vector's rx_state / rxend_state stay 0 on a bad
// FCS; #1793's positive control). Encrypted data and the mesh envelope reject such a frame by
// their MIC; a deauth or disassoc carries none (no PMF), so a damaged frame of ours whose
// first byte lands on 0xc0 / 0xa0 (our AP's beacon 0x80 is one bit from 0xa0, a QoS Null
// 0xc8 one bit from 0xc0) used to drop the link: re-join, lease and every wss session gone
// (CI 51180468887: "WiFi DISASSOC (reason=0)", the AP still holding the association).
//
// So the station checks the frame's own FCS first: the reap keeps the 4 bytes after the MPDU
// and the RX vector says where it ends (sig_len, FCS included). A real deauth passes it,
// unicast or broadcast, and acts as fast as before; a damaged one is dropped. Only when the
// FCS is not in the buffer (a truncated reap) does it fall back to a defined reason code.
#pragma once

#include <cstdint>

namespace lm_join {

enum class ApDrop : uint8_t {
  kAct,        // genuine (FCS good, or no FCS to check and a defined reason): drop the link
  kDamaged,    // its FCS does not match: a frame damaged on the air, not from the AP
  kBadReason,  // no FCS to check and a reserved reason code: not acted on
};

// IEEE 802.3 CRC-32 over `n` bytes (the FCS's: reflected, init and final xor 0xffffffff):
// esp_rom_crc32_le(0, p, n) on the device.
using Crc32 = uint32_t (*)(const uint8_t *p, uint32_t n);

// The smallest deauth / disassoc MPDU: 24-byte header, 2-byte reason, 4-byte FCS.
constexpr uint32_t kApDropMinMpdu = 30;

// Reason codes 1..66 are defined (IEEE 802.11-2020 Table 9-49); 0 is reserved.
inline bool ap_drop_reason_defined(uint16_t r) { return r >= 1 && r <= 66; }

// `f`/`n`: the frame as reaped (FC first; `n` may run past the MPDU to the 4-byte boundary).
// `sig_len`: the RX vector's MPDU length with the FCS (0: unknown).
inline ApDrop ap_drop_check(const uint8_t *f, uint32_t n, uint32_t sig_len, Crc32 crc) {
  // Shorter than any deauth: the PHY length or the frame type was damaged.
  if (sig_len != 0 && sig_len < kApDropMinMpdu) return ApDrop::kDamaged;
  if (sig_len != 0 && sig_len <= n) {
    const uint8_t *fcs = f + sig_len - 4;
    const uint32_t want = uint32_t(fcs[0]) | uint32_t(fcs[1]) << 8 | uint32_t(fcs[2]) << 16 |
                          uint32_t(fcs[3]) << 24;
    return crc(f, sig_len - 4) == want ? ApDrop::kAct : ApDrop::kDamaged;
  }
  const uint16_t reason = n >= 26 ? uint16_t(f[24] | f[25] << 8) : 0;
  return ap_drop_reason_defined(reason) ? ApDrop::kAct : ApDrop::kBadReason;
}

}  // namespace lm_join
