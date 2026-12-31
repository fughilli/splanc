// What a transport does with the kiosk lock's answer (lm_kiosk_gate, kiosk_ffi.rs), the same for
// every transport and chip: handle the message, send the reply, or drop the message without
// a reply.
#pragma once

#include <cstdint>

namespace lm_kiosk {

struct Gate {
  bool handle;  // the message may be handled
  int reply;    // else: the refusal's length in the reply buffer, 0 = none, send nothing
};

// `answer`: 0 = yes, > 0 the reply's length, < 0 refused, no reply.
// `way_out`: the message is one the open way out of an old mesh lets through.
constexpr Gate decide(int32_t answer, bool way_out) {
  if (answer == 0 || way_out) return {true, 0};
  return {false, answer > 0 ? (int)answer : 0};
}

}  // namespace lm_kiosk
