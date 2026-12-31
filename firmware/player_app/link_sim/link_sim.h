// Host simulation of a P4 + C6 lamp's internal link (docs/design/p4-c6-split.md §4.1).
//
// The two chips' real link code, compiled unchanged for the host: frontend_link.cpp (the
// C6 front end, SDIO slave) and link_transport.cpp (the P4 player, SDIO host over ESSL).
// Underneath them, fake_idf.h's calls are implemented over one in-memory SDIO bus with the
// hardware's limits that matter to the protocol: the C6's send queue (frontend_link.cpp's
// kTxBufs packets, freed only when the P4 has read them) and its receive buffers
// (kRxBufs x kRxBuf, which bound what the P4 can have in flight).
//
// Scheduling is cooperative, on one virtual clock, so a run is deterministic: each
// simulated millisecond the C6's loop (frontend_link_poll) and the P4's (netstack_loop)
// each run once. A chip that waits runs the other: the C6 waiting on the bus
// (sdio_slave_recv_packet with a timeout, as frontend_forward does for its REPLY) runs the
// P4; the P4's vTaskDelay (its boot handshake) runs the C6. A chip already on the call
// stack is never re-entered.
//
// What the P4 player would do with a message is stood in for (sim.cc): every PLAYER
// message it dispatches is recorded, in order, and answered with a small reply naming its
// length, so a test can check that what arrived is exactly what was sent.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include <functional>
#include <string>
#include <vector>

#include "firmware/p4/link/link_codec.h"

namespace linksim {

// One player message as the P4's dispatch received it.
struct Delivered {
  uint32_t src;  // the kiosk connection link_transport mapped its session to
  std::vector<uint8_t> bytes;
};

// Start both chips: the C6's SDIO slave, then the P4's link bring-up (which waits for the
// C6's HELLO). True when the P4 reports the link up.
bool boot();

// The P4's internal DMA heap is used up: allocations from it fail.
void set_p4_out_of_dma(bool out);
// boot(), with the P4 out of internal DMA memory from its first allocation on.
bool boot_p4_out_of_dma();

// The next `n` tries to get a big PSRAM block (1 MB up) fail.
void fail_big_psram(int n);
// From the end of the P4's start on (maps, effects and textures loaded), no big block is left.
void set_psram_full_once_started(bool full);

// The C6 runs a front-end image other than the one the P4 carries, and the P4's reflash
// of it fails (a board whose C6 can't be put into its downloader, an older front end).
// Set it before boot().
void set_c6_runs_other_image(bool other);

// The C6's board: how the P4 can get at it to update an older front end (no LK_FE_DFU).
// Default: no way in.
struct C6Board {
  bool flasher_layout = false;  // our layout (the flasher in factory), as c6migrate leaves it
  bool strap_hook = false;      // the front end takes the SDIO D2 strap into the flasher
  bool io9_wire = false;        // the bodge: the C6's ROM downloader through IO9
  bool huge_app = false;        // 1.18/1.19's layout (Arduino huge_app, no flasher)
};
void set_c6_board(const C6Board &b);
// The next write through the ROM is cut by a power loss: the C6 is left with no front end.
void cut_power_in_next_rom_write();
// The next `n` entries into the ROM through the wire fail (the C6 starts its app instead).
void miss_next_rom_entries(int n);
// Whether the C6 runs the front end the P4 carries now.
bool c6_runs_carried_image();
// This P4 image is still on trial, or an update is being uploaded (ota_p4.cpp).
void set_ota_busy(bool busy);
// A schedule rule is about to fire; whether the Welcome announces the front end's update.
void set_rule_due(bool due);
bool update_announced();
// ...or that only USB updates its radio chip ("fe_usb").
bool usb_only_reported();
// Where the power goes in an update through the flasher (c6dfu_client.cpp, relay_main.cpp).
enum class Cut { kNone, kBeforeBlank, kAfterBlank, kErase, kWrite, kBeforeCheck, kBeforeChoice, kAfterChoice };
void cut_power_at(Cut at);
void cut_power();  // now
// One life of the lamp, from power-on to a power cut (cut_power_at, cut_power), in a process of
// its own: afterwards this one is the lamp switched off, both chips' RAM fresh, with the flash
// and NVS that life left. False: the power was never cut, or a check in it failed.
bool until_power_cut(const std::function<void()> &life);
// This P4 image is on trial (ota_p4.cpp), over a release that can or can't talk to a C6 in its
// flasher (1.19.4 on). Then what a power cut brings back: that release, which carries the other
// front end. (It is played by today's code; the real 1.19.4 and 1.19.5 were run by hand.)
void set_trial(bool on_trial, bool target_knows_flasher = true);
void set_p4_rolled_back();
// The carried front end starts and never says HELLO; the one before it is in the other slot.
void set_new_front_end_wont_run(bool wont);
void set_previous_in_other_slot(bool have);
bool c6_in_flasher();
// What the P4 did to the C6.
struct C6Updates {
  int straps = 0;            // SDIO D2 strap resets
  int flasher_installs = 0;  // installs through the flasher
  int app_writes = 0;        // ...that erased and wrote the front end's slot
  int rom_tries = 0;         // ROM-path attempts (c6_flash_huge_app)
  int rom_writes = 0;        // front ends written into huge_app's app0 through the ROM
};
const C6Updates &c6_updates();
// The P4's NVS ("c6dfu"): read a key (false: unset), or set one before boot().
bool nvs_has(const char *key, uint32_t *v = nullptr);
void nvs_put(const char *key, uint32_t v);

// Run both loops for `ms` simulated milliseconds.
void run_ms(int ms);

// The P4 stops reading the link for `ms` from now (a busy loop task: a flash erase, a
// starved core). Its bus side keeps what the C6 queued; the C6's send slots stay taken.
void p4_stall_ms(int ms);
// The same, but the P4's other tasks keep sending (LOG frames every 50 ms), so the front end
// still counts it as up (frontend_p4_up) and forwards to it: a slow dispatch.
void p4_busy_ms(int ms);

// The stand-in player takes `ms` of the P4's loop for every message it dispatches (its loop
// blocks: nothing else of the P4 runs meanwhile). 0, the default: instant.
void p4_dispatch_ms(int ms);
// The stand-in player refuses messages of exactly `len` bytes the way the real one refuses an
// upload window it can't take: lm_link_dispatch < 0, and link_transport answers the session
// with LK_OP_RESET in place of a REPLY. 0, the default: refuses none.
void p4_refuse_len(size_t len);
// The C6's loop blocks for `ms` from now: it neither reads nor sends, but its SDIO slave
// still answers the bus (no SDIO errors on the P4's side).
void c6_stall_ms(int ms);
// The C6 restarts: off the bus for `ms` (the P4's SDIO calls fail), then its slave is up
// again with its counters from 0 (the bus model: sim.cc). The front end's own state is
// kept; what was queued on the bus is gone.
void c6_restart_ms(int ms);
// How often the P4 reset its C6 (c6_reset_normal), and P4 -> C6 packets lost to a link
// whose two ends' counters disagree.
int c6_resets();
// SDMMC aligned DMA buffers allocated by card init and not freed (one while the link is open).
int card_buffers();
uint32_t lost_to_c6();

// The current virtual time, in microseconds.
int64_t now_us();

// What the P4 dispatched so far, oldest first; and the OSC datagrams it received.
const std::vector<Delivered> &delivered();
const std::vector<std::vector<uint8_t>> &osc_received();

// The reply the stand-in player sends for a message of `len` bytes.
std::vector<uint8_t> reply_for(size_t len);

// Queue raw frames onto the C6 -> P4 side of the bus, as if the C6 had sent them, without
// taking one of its send slots: for the P4's reassembly in situations the current C6
// firmware no longer produces (an older front end, a frame lost on the bus).
void inject_to_p4(const lk_header &h, const uint8_t *payload);

// What the C6 sent to its wss sessions (netstack_ws_send_to): pushes, and late replies.
struct WsSend {
  uint16_t session;
  std::vector<uint8_t> bytes;
};
const std::vector<WsSend> &ws_sends();
void clear_ws_sends();

// The telemetry record the stand-in player puts in the P4's HEARTBEAT (lm_link_telemetry).
std::vector<uint8_t> p4_telemetry();

// The stand-in player is in kiosk mode (LK_ST_KIOSK in its HEARTBEAT).
void p4_kiosk(bool on);
// It is in the bare start (safe_start.h): it hasn't read its settings, kiosk mode included.
void p4_bare_start(bool on);
// How often the P4 called lm_link_waiting() (main.cpp's work that can't wait for the C6).
uint32_t p4_waiting_calls();

// The incident records either chip's link code took (lm_incident_capture), oldest first.
struct Incident {
  uint8_t kind;  // lm_incident::Kind
  std::string tag;
  int32_t arg;
};
const std::vector<Incident> &incidents();

// C6 send slots in use right now (queued, not yet read by the P4).
int c6_slots_busy();

// The P4's link stats line (netstack_net_stats) and the C6's (frontend_link_stats).
std::string p4_stats();
std::string c6_stats();

}  // namespace linksim
