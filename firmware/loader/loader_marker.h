// What this loader can do, readable by the app from flash (docs/design/ota.md "The loader's
// marker"): the app must know, for example, whether the loader has Bluetooth before it hands
// a lamp without stored Wi-Fi over to it, and the loader may be any version since 1.12.0.
//
// It sits right behind the app description (section .rodata_custom_desc), at a fixed offset
// in the image. A loader without it: nothing there says "SPLD", so it has none of this.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_loader {

constexpr uint32_t kMarkerOffset = 0x120;  // image header 24 + segment header 8 + app desc 256
constexpr uint32_t kMarkerMagic = 0x444C5053;  // "SPLD"
constexpr uint16_t kMarkerFormat = 1;

constexpr uint32_t kFeatureBle = 1u << 0;     // answers over Bluetooth, takes Wi-Fi details
constexpr uint32_t kFeatureProbe = 1u << 1;   // OTA_HANDOFF_PROBE, ldr_up, ldr_fail
constexpr uint32_t kFeatureReturns = 1u << 2;  // back to an intact app from every reason

struct Marker {
  uint32_t magic;
  uint16_t format;    // fields are only added behind; a reader takes any format >= 1
  uint8_t board;      // the manifest's board id (flags bits 24..31), 0 = the default board
  uint8_t reserved;
  uint32_t version;   // version_number of the loader's version, never 0
  uint32_t features;
  uint32_t chain;     // a bootloader chain format, 0 = none
};
static_assert(sizeof(Marker) == 20);

// "1.20.0", "1.20.0-12-gabcdef" -> 1020000, as ota_parse_version (major * 1000000 +
// minor * 1000 + patch), at compile time. A build without a version ("0.0.0-dev") is 1: 0 is
// what the notes ldr_up and ldr_fail read as when they are not there.
constexpr uint32_t version_number(const char *v) {
  uint32_t part[3] = {}, i = 0;
  if (*v == 'v') v++;
  for (; *v != 0 && i < 3; v++) {
    if (*v >= '0' && *v <= '9') {
      part[i] = part[i] * 10 + (uint32_t)(*v - '0');
    } else if (*v == '.') {
      i++;
    } else {
      break;
    }
  }
  const uint32_t n = part[0] * 1000000 + part[1] * 1000 + part[2];
  return n != 0 ? n : 1;
}

// `p`: at least sizeof(Marker) bytes read at kMarkerOffset of the loader's partition.
inline bool read_marker(const uint8_t *p, size_t n, Marker *out) {
  if (n < sizeof(Marker)) return false;
  memcpy(out, p, sizeof(Marker));
  return out->magic == kMarkerMagic && out->format >= 1;
}

}  // namespace lm_loader
