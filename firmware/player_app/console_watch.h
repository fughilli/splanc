// The console's TX watchdog (desk D-754): notices when the USB-Serial-JTAG console stops
// sending although the host is asking for data, so the transport can kick it.
//
// The C6 console is Arduino's HWCDC: Serial.write puts bytes in a ring and an ISR moves
// them into the 64-byte IN FIFO, but only when the IN_EMPTY interrupt fires, i.e. when the
// host has just taken the FIFO's last packet. Nothing else ever flushes the FIFO while the
// link counts as connected. So if the FIFO is ever left holding bytes nobody flushed, or
// the IN_EMPTY event is consumed with no packet behind it, the host only ever gets NAKs,
// IN_EMPTY never comes again, and the console is silent until a reset, while the firmware
// runs on and still reads its input. A second, uncoordinated writer of that FIFO exists in
// every image: ESP-IDF's secondary console (CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG),
// which writes ESP_LOG and stdout byte by byte straight into the FIFO, flushing only on
// '\n' and dropping bytes it can't place in time (HITL logs show its "E (...) esp-aes"
// lines spliced into the middle of ours). serial_log.h routes ESP_LOG into Log() instead,
// and runs this watch on every drain pass as the backstop.
//
// Pure logic (host-tested in console_watch_test.cc): the caller says, per pass, whether it
// has bytes waiting (`pending`), whether the console took any since the last pass
// (`progressed`), and whether the host sent an IN token for the console's endpoint since
// the last pass (`host_polled`: the hardware's IN_TOKEN_REC_IN_EP1 flag). A stall is
// pending bytes with no progress; it is the device's fault only while the host keeps
// polling (a host with the port closed, or one that stopped reading, sends no IN tokens,
// and a kick could not help). After kStallMs of that, the caller kicks the FIFO (flush +
// re-arm IN_EMPTY), at most once per kStallMs; the first progress after a kick is reported
// once as recovered, with how long the console was stuck and how many kicks it took.
#ifndef FIRMWARE_PLAYER_APP_CONSOLE_WATCH_H_
#define FIRMWARE_PLAYER_APP_CONSOLE_WATCH_H_

#include <cstdint>

namespace lm_console {

// A healthy console drains a full 256-byte HWCDC ring in ~4 ms (one 64-byte packet per
// 1 ms USB frame); a host that is slow to read still makes progress within a few frames.
// A whole second of IN tokens with nothing accepted is a stuck FIFO.
constexpr uint32_t kStallMs = 1000;

enum class Act : uint8_t { kNone, kKick, kRecovered };

class TxWatch {
 public:
  Act observe(uint32_t now_ms, bool pending, bool progressed, bool host_polled) {
    if (progressed || !pending) {
      const bool recovered = stalled_ && kicks_now_ > 0 && progressed;
      if (recovered) {
        last_stuck_ms_ = now_ms - since_ms_;
        last_kicks_ = kicks_now_;
        recoveries_++;
      }
      stalled_ = false;
      kicks_now_ = 0;
      polled_ = false;
      return recovered ? Act::kRecovered : Act::kNone;
    }
    if (!stalled_) {
      // The first pass without progress opens the window; polls before it don't count.
      stalled_ = true;
      since_ms_ = window_ms_ = now_ms;
      polled_ = false;
      return Act::kNone;
    }
    polled_ = polled_ || host_polled;
    if (now_ms - window_ms_ < kStallMs || !polled_) return Act::kNone;
    window_ms_ = now_ms;
    polled_ = false;
    kicks_now_++;
    kicks_++;
    return Act::kKick;
  }

  bool stalled() const { return stalled_; }
  uint32_t kicks() const { return kicks_; }            // every kick since boot
  uint32_t recoveries() const { return recoveries_; }  // stalls a kick cleared
  uint32_t last_stuck_ms() const { return last_stuck_ms_; }
  uint32_t last_kicks() const { return last_kicks_; }

 private:
  bool stalled_ = false;
  bool polled_ = false;
  uint32_t since_ms_ = 0;   // the stall's first pass
  uint32_t window_ms_ = 0;  // the current kick window's start
  uint32_t kicks_now_ = 0;  // kicks in the current stall
  uint32_t kicks_ = 0;
  uint32_t recoveries_ = 0;
  uint32_t last_stuck_ms_ = 0;
  uint32_t last_kicks_ = 0;
};

}  // namespace lm_console

#endif  // FIRMWARE_PLAYER_APP_CONSOLE_WATCH_H_
