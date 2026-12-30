// Network LED outputs (docs/design/p4-ethernet-ddp.md): LED channels 2..7 whose
// pixels go to controllers on the Ethernet network (WLED boards) over DDP.
//
// The render task hands each frame's network pixels over with
// net_output_submit(); a sender task of its own does the UDP sends. The hand-off
// is a triple buffer, so render never waits on the network: if the sender is
// still busy when the next frame is ready, the older unsent frame is replaced.
// With nothing new to send, the sender repeats the last frame every second so
// WLED stays in realtime mode (it falls back to its own effects after ~2.5 s).
#ifndef FIRMWARE_PLAYER_APP_NET_OUTPUT_H_
#define FIRMWARE_PLAYER_APP_NET_OUTPUT_H_

#include <stdint.h>

#include "firmware/netout/netout_ffi.h"

#define NET_OUTPUT_CHANNELS 6  // LED channels 2..7 (netout_channels())

// Allocate the frame buffers (for up to `max_leds` network LEDs, in PSRAM when
// there is some) and start the sender task. Call once from setup().
bool net_output_begin(uint32_t max_leds);

// Install the targets (loop task, after a netout change). `targets[i]` is LED
// channel 2 + i; ip == 0 means off.
void net_output_set_targets(const NetoutTarget targets[NET_OUTPUT_CHANNELS]);

// True when any target is set (render skips the copy otherwise).
bool net_output_active(void);

// Render task: hand over one frame. `rgb` is the whole frame (R,G,B per LED) in
// the global LED order; the network channels start at LED `net_base` (the GPIO
// strips' total) and take `counts[i]` LEDs each, in channel order. LEDs at or
// past `rendered` weren't drawn this frame and go out black.
// `perms[i]` is channel i's wire order as a source permutation (wire byte j =
// rgb[perms[i][j]]; {0, 1, 2} = RGB), applied in the copy.
void net_output_submit(const uint8_t *rgb, uint32_t net_base,
                       const uint32_t counts[NET_OUTPUT_CHANNELS],
                       const uint8_t perms[NET_OUTPUT_CHANNELS][3], uint32_t rendered);

// Frames sent (one per frame with at least one target reached) and send errors.
void net_output_counters(uint32_t *frames, uint32_t *errors);

// A planned restart (restart_quiesce.h): ask the sender to park after its current frame, then
// poll net_output_parked() (true at once when there is no sender).
void net_output_quiesce_ask(void);
bool net_output_parked(void);

// Ethernet's bring-up runs on the sender's task (eth_p4_hosted_bring_up): it has nothing to
// send while Ethernet changes, and its stack is already paid for. False without the task.
bool net_output_host_eth(void);

// DDP datagrams / bytes received on UDP 4048 since boot: counted and dropped, never rendered
// (so one player can prove another's DDP output arrives).
void net_output_ddp_rx_counters(uint32_t *frames, uint64_t *bytes);

#endif  // FIRMWARE_PLAYER_APP_NET_OUTPUT_H_
