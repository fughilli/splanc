// The lamp's current address in the greeting of a direct Wi-Fi connection (#2168): a phone can
// lose a lamp's .local name, and the app then has only an address to go by.
//
// Only the Wi-Fi WebSocket transport (netstack_transport.cpp) adds it, and only when the
// client's hello asks (Hello.want_address). Whoever is there has already reached this address.
// Bluetooth, the mesh and the front-end link have replies of their own that never pass here,
// and a client talking through a bridge doesn't ask.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

// Whether `in` is a ClientMessage that is a hello, and nothing else, with want_address set.
inline bool hello_wants_address(const uint8_t *in, size_t len) {
  if (len < 2 || in[0] != 0x0A || in[1] != len - 2) return false;  // hello = 1; under 128 bytes
  bool want = false;
  for (size_t i = 2; i < len;) {
    const uint8_t tag = in[i++];
    if (tag == 0x18) {  // want_address = 3
      if (i >= len) return false;
      want = in[i++] == 1;
    } else if (tag == 0x0A || tag == 0x12) {  // client = 1, app_version = 2
      if (i >= len || in[i] >= 0x80) return false;
      i += 1 + size_t(in[i]);
      if (i > len) return false;
    } else {
      return false;
    }
  }
  return want;
}

constexpr size_t kWelcomeAddressBytes = 8;

// Append `ip` to an encoded ServerMessage that is a welcome, in place: a second occurrence of
// the welcome field, which protobuf merges into the first. Returns the new
// length (`n` when it isn't a welcome or doesn't fit in `cap`).
inline int welcome_add_address(uint8_t *reply, int n, size_t cap, const uint8_t ip[4]) {
  if (n <= 0 || size_t(n) + kWelcomeAddressBytes > cap || reply[0] != 0x0A) return n;
  // welcome = 1, 6 bytes: address = 20, fixed32 (little-endian), 192.168.50.1 = 0xC0A83201.
  const uint8_t f[kWelcomeAddressBytes] = {0x0A, 0x06, 0xA5, 0x01, ip[3], ip[2], ip[1], ip[0]};
  memcpy(reply + n, f, sizeof f);
  return n + int(sizeof f);
}
