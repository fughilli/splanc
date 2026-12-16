// Board profile: which ESP32-C6 board this image runs on, for the pins a board
// wires to something itself (docs/design/xiao-esp32c6.md).
//
// One C6 image runs on every C6 board. Most (the SuperMini, DevKitC) leave every
// GPIO to us; the Seeed XIAO ESP32-C6 does not. It has an RF switch (FM8625H)
// between the radio and two antennas (Seeed schematic XIAO_ESP32_C6_v1.0, sheet 4):
//   GPIO3  gate of the P-FET (Q3) that powers the switch; 10k pull-up (R21), so
//          an undriven pin leaves the switch UNPOWERED. LOW = on.
//   GPIO14 the switch's VCTL; 5.1k pull-down (R24). LOW = RF1 = the ceramic chip
//          antenna, HIGH = RF2 = the U.FL connector.
// So on a XIAO the firmware drives GPIO3 LOW and GPIO14 to the chosen antenna
// before the radio starts, and both pins are reserved: never an LED pin, a
// driver pin or a sensor pin.
//
// Which board: NVS "board" (-1/absent = auto, 0 = generic, 1 = XIAO), set from the
// console ("BOARD XIAO|GENERIC|AUTO"). Auto reads the XIAO's two board pulls: GPIO3
// with the internal pull-down still reads HIGH (the 10k pull-up wins, ~2.7 V) and
// GPIO14 with the internal pull-up still reads LOW (the 5.1k pull-down wins,
// ~0.3 V). A bare pin follows the internal pull instead, so a generic board reads
// LOW / HIGH. Only both together say XIAO.
//
// Antenna: NVS "rf_ant" (1 = on-board, 2 = external; absent = on-board, the
// board's own default), set from the console ("BOARD ANTENNA ONBOARD|EXTERNAL"),
// the app (set_hardware_config.rf_antenna) or the HITL catalog (via the console).
//
// Pure logic (no IDF), unit-tested by board_profile_test.cc.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <strings.h>

namespace board_profile {

enum Board : int {
  kAuto = -1,
  kGeneric = 0,
  kXiaoC6 = 1,
};

// The RfAntenna proto values (ledmapper.proto).
enum Antenna : uint8_t {
  kAntNone = 0,
  kAntOnboard = 1,
  kAntExternal = 2,
};

// XIAO ESP32-C6 RF switch pins (Seeed schematic sheet 4; Arduino variant
// XIAO_ESP32C6 WIFI_ENABLE / WIFI_ANT_CONFIG).
constexpr int kXiaoRfPowerGpio = 3;
constexpr int kXiaoAntennaGpio = 14;
// The XIAO's LED channel 1 default: GPIO14 (the generic default) is its antenna
// select, so channel 1 moves to GPIO21 (header pin D3).
constexpr int kXiaoLedCh1Gpio = 21;
// The touch driver's default pin on a XIAO (header pin D2): the generic default,
// GPIO3, powers its RF switch.
constexpr int kXiaoTouchGpio = 2;

// The NVS value -> a board choice (anything unknown is auto).
inline Board from_nvs(int v) {
  return v == kGeneric ? kGeneric : v == kXiaoC6 ? kXiaoC6 : kAuto;
}

// The auto-detect verdict from the two probes, each sampled `n` times: GPIO3 read
// with the internal pull-down, GPIO14 read with the internal pull-up. Every sample
// must show the XIAO's board pulls (3 HIGH, 14 LOW); one bare-pin reading says not.
inline bool detect_xiao(const int *gpio3_pulldown, const int *gpio14_pullup, size_t n) {
  if (n == 0) return false;
  for (size_t i = 0; i < n; i++) {
    if (gpio3_pulldown[i] != 1 || gpio14_pullup[i] != 0) return false;
  }
  return true;
}

// The board in effect: a set choice wins, auto uses the probe.
inline Board resolve(Board choice, bool probe_says_xiao) {
  if (choice != kAuto) return choice;
  return probe_says_xiao ? kXiaoC6 : kGeneric;
}

inline const char *name(Board b) {
  return b == kXiaoC6 ? "xiao-c6" : b == kGeneric ? "generic" : "auto";
}

// The antenna in effect on `b` from NVS "rf_ant" (absent = -1).
inline Antenna antenna(Board b, int nvs) {
  if (b != kXiaoC6) return kAntNone;
  return nvs == kAntExternal ? kAntExternal : kAntOnboard;
}

inline const char *antenna_name(Antenna a) {
  return a == kAntOnboard ? "onboard" : a == kAntExternal ? "external" : "none";
}

// The GPIO14 level for an antenna (XIAO: LOW = ceramic, HIGH = U.FL).
inline int antenna_level(Antenna a) { return a == kAntExternal ? 1 : 0; }

// The GPIOs `b` reserves for itself into `out` (cap >= 2); returns the count.
inline size_t reserved_gpios(Board b, int32_t *out, size_t cap) {
  if (b != kXiaoC6 || cap < 2) return 0;
  out[0] = kXiaoRfPowerGpio;
  out[1] = kXiaoAntennaGpio;
  return 2;
}

inline bool reserves(Board b, int gpio) {
  return b == kXiaoC6 && (gpio == kXiaoRfPowerGpio || gpio == kXiaoAntennaGpio);
}

// An LED channel's GPIO on `b`: `gpio` (the persisted or default pin) unless the
// board reserves it, then the board's default for the channel (`generic_default`
// when the board has none of its own).
inline int led_gpio(Board b, int channel, int gpio, int generic_default) {
  if (!reserves(b, gpio)) return gpio;
  if (b == kXiaoC6 && channel == 1) return kXiaoLedCh1Gpio;
  return reserves(b, generic_default) ? -1 : generic_default;
}

// One parsed console line after "BOARD".
enum Cmd : int {
  kCmdStatus = 0,
  kCmdSetBoard = 1,    // arg = Board
  kCmdSetAntenna = 2,  // arg = Antenna
  kCmdRfPower = 3,     // arg = 1 on / 0 off (bench A/B only; not persisted)
  kCmdBad = -1,
};

struct Parsed {
  Cmd cmd;
  int arg;
};

inline bool word_is(const char *p, size_t n, const char *w) {
  const size_t k = strlen(w);
  return n == k && strncasecmp(p, w, k) == 0;
}

// Parse the text after "BOARD": "" / "STATUS", "XIAO", "GENERIC", "AUTO",
// "ANTENNA ONBOARD|EXTERNAL", "RFSW ON|OFF".
inline Parsed parse(const char *s, size_t len) {
  const char *w[3] = {nullptr, nullptr, nullptr};
  size_t wl[3] = {0, 0, 0};
  size_t nw = 0, i = 0;
  while (i < len && nw < 3) {
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
    if (i >= len) break;
    w[nw] = s + i;
    while (i < len && s[i] != ' ' && s[i] != '\t' && s[i] != '\r' && s[i] != '\n') i++;
    wl[nw] = (size_t)(s + i - w[nw]);
    nw++;
  }
  while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
  if (i < len) return {kCmdBad, 0};
  if (nw == 0 || (nw == 1 && word_is(w[0], wl[0], "STATUS"))) return {kCmdStatus, 0};
  if (nw == 1) {
    if (word_is(w[0], wl[0], "XIAO")) return {kCmdSetBoard, kXiaoC6};
    if (word_is(w[0], wl[0], "GENERIC")) return {kCmdSetBoard, kGeneric};
    if (word_is(w[0], wl[0], "AUTO")) return {kCmdSetBoard, kAuto};
    return {kCmdBad, 0};
  }
  if (nw == 2 && word_is(w[0], wl[0], "ANTENNA")) {
    if (word_is(w[1], wl[1], "ONBOARD")) return {kCmdSetAntenna, kAntOnboard};
    if (word_is(w[1], wl[1], "EXTERNAL")) return {kCmdSetAntenna, kAntExternal};
  }
  if (nw == 2 && word_is(w[0], wl[0], "RFSW")) {
    if (word_is(w[1], wl[1], "ON")) return {kCmdRfPower, 1};
    if (word_is(w[1], wl[1], "OFF")) return {kCmdRfPower, 0};
  }
  return {kCmdBad, 0};
}

}  // namespace board_profile
