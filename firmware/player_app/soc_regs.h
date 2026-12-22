// Per-SoC hardware addresses the player's C++ side pokes directly: the C++ half
// of firmware/netstack/src/soc.rs (which has the evidence for each C3 value; see
// docs/design/c3-netstack-port.md). One namespace per SoC, `soc::active` picks.
// Keep the two files in step.
#pragma once

#include <stdint.h>

namespace soc {

struct C6 {
  // Wi-Fi MAC: own address slot 0 (hal_mac_set_addr) and BSSID slot 0 (hal_mac_set_bssid).
  static constexpr uintptr_t kMacAddrLo = 0x600A405C;
  static constexpr uintptr_t kMacAddrHi = 0x600A4060;  // | 0x10000 = valid
  static constexpr uintptr_t kMacAddrMaskLo = 0;        // none on the C6
  static constexpr uintptr_t kMacAddrMaskHi = 0;
  static constexpr uintptr_t kBssidLo = 0x600A4000;
  static constexpr uintptr_t kBssidHi = 0x600A4004;     // | 0x80000000 = valid
  static constexpr uintptr_t kBssidMaskLo = 0;
  static constexpr uintptr_t kBssidMaskHi = 0;
  // Crypto (hal_crypto_*): engine control, key-valid bits, key slot 0 (40 B/slot).
  static constexpr uintptr_t kCryptoCtrl0 = 0x600A4800;
  static constexpr uintptr_t kCryptoCtrl4 = 0x600A4810;
  static constexpr uintptr_t kCryptoKeyValid = 0x600A4814;
  static constexpr uintptr_t kCryptoKeySlot0 = 0x600A5800;
  // TX queue 0 debug reads: PLCP0 (stride 0x10) and the PMD/status block (stride 0x74).
  static constexpr uintptr_t kTxqPlcp0 = 0x600A4D6C;
  static constexpr uintptr_t kTxqPlcp0Stride = 0x10;
  static constexpr uintptr_t kTxqStatus = 0x600A54E0;
  static constexpr uintptr_t kTxqPmd = 0x600A54E8;
  // The MAC's free-running 1 MHz counter (hal_now).
  static constexpr uintptr_t kMacNow = 0x600AD000;
  // The modem register window the mesh `reg` console command may read.
  static constexpr uintptr_t kModemLo = 0x600A0000, kModemHi = 0x600B0000;
  // Interrupt matrix: the Wi-Fi MAC source's map register.
  static constexpr uintptr_t kWifiMacIntrMap = 0x60010000;
  static constexpr uintptr_t kSystimer = 0x6000A000;
};

struct C3 {
  static constexpr uintptr_t kMacAddrLo = 0x60033040;      // hal_mac_set_addr
  static constexpr uintptr_t kMacAddrHi = 0x60033044;
  static constexpr uintptr_t kMacAddrMaskLo = 0x60033060;  // = 0xFFFFFFFF
  static constexpr uintptr_t kMacAddrMaskHi = 0x60033064;  // = 0xFFFF
  static constexpr uintptr_t kBssidLo = 0x60033000;        // hal_mac_set_bssid
  static constexpr uintptr_t kBssidHi = 0x60033004;        // bytes 4-5 only
  static constexpr uintptr_t kBssidMaskLo = 0x60033020;    // = 0xFFFFFFFF
  static constexpr uintptr_t kBssidMaskHi = 0x60033024;    // = 0xFFFF | 0x10000 valid
  static constexpr uintptr_t kCryptoCtrl0 = 0x60033800;
  static constexpr uintptr_t kCryptoCtrl4 = 0x60033810;
  static constexpr uintptr_t kCryptoKeyValid = 0x60033814;
  static constexpr uintptr_t kCryptoKeySlot0 = 0x60034400;
  static constexpr uintptr_t kTxqPlcp0 = 0x60033D08;
  static constexpr uintptr_t kTxqPlcp0Stride = 0x8;
  static constexpr uintptr_t kTxqStatus = 0x60034320;      // the PMD word is the status
  static constexpr uintptr_t kTxqPmd = 0x60034320;
  static constexpr uintptr_t kMacNow = 0x60035000;
  static constexpr uintptr_t kModemLo = 0x60033000, kModemHi = 0x60036000;
  static constexpr uintptr_t kWifiMacIntrMap = 0x600C2000;  // INTERRUPT_CORE0_MAC_INTR_MAP
  static constexpr uintptr_t kSystimer = 0x60023000;
};

#if defined(LM_CHIP_ESP32C3)
using active = C3;
#else
using active = C6;
#endif

inline volatile uint32_t &reg(uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); }

// Program own-address slot 0 and BSSID slot 0 the way each SoC's hal_mac_set_addr /
// hal_mac_set_bssid does: on the C6 the valid bits sit in the high words; the C3 adds
// mask words and keeps the BSSID valid bit (bit16) in its mask-high word.
inline void set_own_and_bssid(const uint8_t own[6], const uint8_t bssid[6]) {
  using S = active;
  const uint32_t olo = own[0] | (own[1] << 8) | (own[2] << 16) | ((uint32_t)own[3] << 24);
  const uint32_t ohi = (uint32_t)(own[4] | (own[5] << 8));
  const uint32_t blo = bssid[0] | (bssid[1] << 8) | (bssid[2] << 16) | ((uint32_t)bssid[3] << 24);
  const uint32_t bhi = (uint32_t)(bssid[4] | (bssid[5] << 8));
  reg(S::kMacAddrLo) = olo;
  if (S::kMacAddrMaskLo) {
    reg(S::kMacAddrHi) = ohi;
    reg(S::kMacAddrMaskLo) = 0xFFFFFFFFu;
    reg(S::kMacAddrMaskHi) = 0xFFFFu;
    reg(S::kMacAddrMaskHi) = reg(S::kMacAddrMaskHi) | 0x10000u;
  } else {
    reg(S::kMacAddrHi) = ohi | 0x10000u;
  }
  if (S::kBssidMaskHi) {
    reg(S::kBssidMaskHi) = reg(S::kBssidMaskHi) & ~0x10000u;  // invalidate while rewriting
    reg(S::kBssidLo) = blo;
    reg(S::kBssidHi) = (reg(S::kBssidHi) & 0xFFFF0000u) | bhi;
    reg(S::kBssidMaskLo) = 0xFFFFFFFFu;
    reg(S::kBssidMaskHi) = 0xFFFFu;
    reg(S::kBssidMaskHi) = reg(S::kBssidMaskHi) | 0x10000u;
  } else {
    reg(S::kBssidLo) = blo;
    reg(S::kBssidHi) = (reg(S::kBssidHi) & 0xFFFF0000u) | bhi | 0x80000000u;
  }
}

}  // namespace soc
