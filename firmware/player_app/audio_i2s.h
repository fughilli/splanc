// The on-board microphone's capture (docs/design/audio.md): an I2S RX channel, a task that
// reads its DMA buffers and hands them to the audio core (audio_ffi.rs lm_audio_feed), and
// the loop task's drain. Boards with a mic: splanc.mini (T5848, LM_BOARD_SPLANC_MINI).
// Every other board links no-op stubs and spends no RAM. Its memory is taken only while an
// effect or an app uses the sound (audio_ffi.rs lm_audio_wanted), and only if a mesh, a phone
// and an app keep theirs.
#pragma once

#include <stddef.h>

namespace audio_i2s {
// The board has a microphone (setup). Nothing is allocated yet.
void begin();
// Start or end the capture as the sound is used or not, and the capture task's hops into the pool / get_audio / the beat tracker (loop task, player
// mutex held: sensor_bus.cpp's sensor_loop).
void drain();
// The sound is wanted and there is no room for the capture: a mesh that only listens for one to
// join gives its memory up (mesh_glue.h discovery_sound). / The capture holds its memory.
// extern "C" uint32_t lm_mic_room(): bit 0 / bit 1 (weak in netstack_transport.cpp).
// Console: "MIC" (status) and "MIC RAW" (the last raw I2S slots, for checking the bit
// alignment on the bench). True = handled.
bool console(const char *line, size_t len);
}  // namespace audio_i2s
