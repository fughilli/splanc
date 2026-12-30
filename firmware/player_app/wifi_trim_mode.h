// Which Wi-Fi modes an image without the vendor's access point code may ask for
// (wifi_trim.cpp, #2021). With the access point left out, the driver's own functions for it
// are null pointers, so asking for that mode would crash; it is refused first instead.
#ifndef FIRMWARE_PLAYER_APP_WIFI_TRIM_MODE_H_
#define FIRMWARE_PLAYER_APP_WIFI_TRIM_MODE_H_

namespace lm_wifi_trim {

// wifi_mode_t: 0 off, 1 station. Everything else (2 AP, 3 AP+station, 4 NAN) needs code the
// image doesn't have; wifi_trim.cpp checks the two values against the SDK.
constexpr int kModeNull = 0;
constexpr int kModeSta = 1;

constexpr bool mode_ok(int mode) { return mode == kModeNull || mode == kModeSta; }

// The driver's set_mode behind that rule: `refuse(mode)` logs and gives the error.
template <class SetMode, class Refuse>
int set_mode(int mode, SetMode vendor, Refuse refuse) {
  return mode_ok(mode) ? vendor(mode) : refuse(mode);
}

}  // namespace lm_wifi_trim

#endif  // FIRMWARE_PLAYER_APP_WIFI_TRIM_MODE_H_
