// Which LED setups may turn the mesh on (C6): the ones 1.19.5 had room for.
//
// Since a lamp with one LED output keeps half the transmit buffer (#1716, 9 B per LED), the
// mesh's block also fits at 1024 LEDs on one output. It then leaves too little for a phone:
// the largest DMA block fell to 380 B in a Bluetooth session, and some requests got no answer
// at the first try, which 1.19.5 (mesh off there) answered. So the memory saved goes to the
// connection, not to the mesh.
//
// The rule looks at the LED setup only, not at the momentary heap: the answer is the same at
// boot, for a join and for discovery, so a lamp can't be invited into a mesh that its next
// restart won't turn on. Behind it the memory checks stay as they are.
#pragma once

#include <cstdint>

namespace lm_mesh_led_limit {

// What 1.19.5 took for the LED buffers: 3 B content + 19.125 B store per LED, and 9 B per LED
// of a transmit buffer for twice the longer output.
constexpr uint32_t bytes_1195(uint32_t leds, uint32_t tx_leds) { return leds * 177 / 8 + tx_leds * 9; }

// Measured on 1.19.5: 580+580 (36,105 B) turns the mesh on, 590+590 (36,727 B) doesn't. At one
// output that is 915 LEDs; 1.19.5's own limit there is 895 to 905 (between 590 and 1024
// measured), so no lamp that had its mesh loses it.
constexpr uint32_t kOff1195 = 1180 * 177 / 8 + 1180 * 9;

// `leds`: LEDs this boot's buffers hold; `tx_leds`: the 1.19.5 transmit buffer for the setup
// (main.cpp led_dma_leds).
constexpr bool fits(uint32_t leds, uint32_t tx_leds) { return bytes_1195(leds, tx_leds) < kOff1195; }

}  // namespace lm_mesh_led_limit
