// The on-board microphone's capture (docs/design/audio.md): an I2S RX channel, a task that
// reads its DMA buffers and hands them to the audio core (audio_ffi.rs lm_audio_feed), and
// the loop task's drain. Boards with a mic: splanc.mini (T5848, LM_BOARD_SPLANC_MINI).
// Every other board links no-op stubs and spends no RAM.
#pragma once

#include <stddef.h>

namespace audio_i2s {
// Allocate the audio core's block, start the I2S channel and the capture task (setup).
void begin();
// The capture task's hops into the pool / get_audio / the beat tracker (loop task, player
// mutex held: sensor_bus.cpp's sensor_loop).
void drain();
// Console: "MIC" (status) and "MIC RAW" (the last raw I2S slots, for checking the bit
// alignment on the bench). True = handled.
bool console(const char *line, size_t len);
}  // namespace audio_i2s
