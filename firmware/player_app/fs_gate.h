// Which messages the transports hold while the fs writer is on the flash (#2142, #2405).
//
// A held message stays at the head of its connection: the transport offers it again next pass
// and reads nothing behind it, so the answers keep the order of the requests (a slider behind a
// held store submit is not applied to the effect before it). Holding is only for messages whose
// handling reads or writes littlefs in place; their writes otherwise go to the write queue.
//
// A plain submit_effect (no store write, no power transition) reads nothing from the flash: its
// save, the old selection's removal and the pair with its mesh record are queued (fs_wq), and a
// newer effect replaces a queued, not yet started save. It is held only for a module it imports
// that is not read ahead yet. So the light changes at once while the previous effect is still
// being saved (#2405).
#pragma once

#include <cstdint>

namespace fs_gate {

struct Msg {
  bool upload = false;        // an upload window (lm_parse_upload_chunk)
  int kind = -1;              // its kind: 2 effect, 3 groups, 4 module (RAM until the last), else a file
  bool last = false;          // its last window
  bool effect = false;        // a submit_effect, or the last window of an effect upload
  bool whole = false;         // `effect`: the whole frame was seen (plain / import_hash are known)
  bool plain = false;         // `effect`: no store write, no power transition
  uint32_t import_hash = 0;   // `effect`: the module it imports (0: none)
  bool other_flash = false;   // any other message that reads or writes littlefs (keypoints, the store...)
};

// The module an effect imports is in RAM already (read ahead, or known absent): no flash read.
inline bool module_ready(uint32_t hash, uint32_t have, uint32_t absent) {
  return hash == 0 || hash == have || hash == absent;
}

// true: its handling touches littlefs (hold it while the writer writes).
inline bool touches_flash(const Msg &m, uint32_t gm_have, uint32_t gm_absent) {
  if (m.upload) {
    if (m.kind != 2 && m.kind != 3 && m.kind != 4) return true;  // a map / topology window: a flash file
    if (!m.last) return false;                                    // RAM until the last
    if (m.kind != 2) return true;                                 // groups / a module: saved in place
  }
  if (m.effect) return !(m.whole && m.plain && module_ready(m.import_hash, gm_have, gm_absent));
  return m.other_flash;
}

}  // namespace fs_gate
