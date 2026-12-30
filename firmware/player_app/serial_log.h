// Async, non-blocking serial logging.
//
// The ESP32-C6 console (USB-Serial-JTAG / HWCDC) does NOT expand '\n' to "\r\n",
// so bare-LF lines render as a staircase; and a WRITE to it BLOCKS the calling
// task when the host isn't draining the TX FIFO. Doing that blocking write from
// the LED render task froze the strip whenever serial was disconnected (the
// render task stalled inside Log(), so no new frames were produced). Making the
// write non-blocking (dropping bytes) only traded the freeze for lost logs.
//
// This logger decouples the two: `Log()` appends bytes to an in-RAM ring buffer
// — fast, lock-guarded, NEVER blocks the caller (it overwrites the oldest bytes
// when full) — and a dedicated LOW-priority drain task (log_drain_start) does the
// blocking Serial writes. So NO thread on the LED path ever blocks on serial (the
// strip can't freeze), while logs are still delivered reliably and in order
// whenever a reader is draining the port. CR/LF expansion lives here too, so
// callers write plain '\n'. Single ring, shared by every task that logs.
#ifndef FIRMWARE_PLAYER_APP_SERIAL_LOG_H_
#define FIRMWARE_PLAYER_APP_SERIAL_LOG_H_

#include <Arduino.h>
#include <esp_log.h>
#include <soc/soc_caps.h>

#include <cstdarg>
#include <cstdio>

#include "devlog_keep.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

// The console TX watchdog (console_watch.h, D-754): where the console is the C6/C3's own
// USB-Serial-JTAG (Arduino HWCDC). The P4 (LM_LINK) logs to its UART0.
#if SOC_USB_SERIAL_JTAG_SUPPORTED && !defined(LM_LINK)
#define LM_CONSOLE_TX_WATCH 1
#include <hal/usb_serial_jtag_ll.h>

#include "console_watch.h"
#endif

#if defined(LM_LINK)
extern "C" size_t link_log_write(const uint8_t *data, size_t len);  // link_transport.cpp
#endif

// A Print that appends to a byte ring (with '\n' -> "\r\n"), drained to Serial by
// a separate task. Writes are guarded by a mutex (multiple tasks log) and never
// block: on overflow the oldest bytes are discarded so the ring holds the most
// recent output — best for a live console, and safe for the render loop.
class RingLog : public Print {
 public:
  RingLog() : mux_(xSemaphoreCreateMutex()) {}

  size_t write(uint8_t c) override {
    xSemaphoreTake(mux_, portMAX_DELAY);
    push(c);
    if (keep_) keep_->tap(&c, 1, (uint32_t)millis());
    xSemaphoreGive(mux_);
    return 1;
  }

  size_t write(const uint8_t *buf, size_t size) override {
    // Lock once per line (Print::printf writes the whole formatted string in one
    // call), not per byte — keeps the critical section short.
    xSemaphoreTake(mux_, portMAX_DELAY);
    for (size_t i = 0; i < size; i++) push(buf[i]);
    if (keep_) keep_->tap(buf, size, (uint32_t)millis());
    xSemaphoreGive(mux_);
    return size;
  }

  // The device log's keep ring (devlog.h, docs/design/device-log.md): every line written
  // here is also kept there (plain '\n', noisy status lines sampled), in RTC no-init RAM.
  void keep_attach(lm_devlog::KeepRing *k) {
    xSemaphoreTake(mux_, portMAX_DELAY);
    keep_ = k;
    xSemaphoreGive(mux_);
  }
  // The most bytes ever queued in the ring, and the bytes dropped unsent (since boot).
  uint32_t fill_hwm() const { return fill_hwm_; }
  uint32_t dropped() const { return dropped_; }
  // Everything written so far has left the ring (the drain task may still hold its last
  // chunk, at most 256 B, on its way to Serial).
  bool ring_empty() const { return head_ == tail_; }
  static constexpr uint32_t capacity() { return kCap; }

  // Run f() with the ring's lock held (a reader of the keep ring: get_device_log).
  template <class F>
  void locked(F f) {
    xSemaphoreTake(mux_, portMAX_DELAY);
    f();
    xSemaphoreGive(mux_);
  }

  // Drain-task body: copy a chunk out under the lock, then write it to Serial with
  // NO lock held (so a stalled/disconnected serial never blocks a logging task).
  // Sleeps briefly when the ring is empty.
  //
  // A SHORT write is kept and retried, never discarded. The netstack build sets the
  // console's TX timeout to 0 (netstack_setup), so Serial.write returns short whenever
  // the HWCDC TX ring is momentarily full (a boot burst the host hasn't read yet) or
  // another task holds the console's tx lock (a direct Serial.printf) — dropping the
  // remainder lost whole boot lines and spliced others mid-line (the stable_identity
  // gate's `MAC ... (factory)` line, #353 CI). Retrying only delays THIS low-priority
  // task; a reader that never comes just leaves the ring overwriting its oldest bytes.
  void drain_once() {
    if (pend_off_ >= pend_n_) {
      pend_n_ = pend_off_ = 0;
      xSemaphoreTake(mux_, portMAX_DELAY);
      while (pend_n_ < sizeof(pend_) && tail_ != head_) {
        pend_[pend_n_++] = buf_[tail_];
        tail_ = (tail_ + 1) & kMask;
      }
      xSemaphoreGive(mux_);
      if (pend_n_ == 0) {
        vTaskDelay(pdMS_TO_TICKS(5));
        return;
      }
    }
#if defined(LM_LINK)
    // The P4 player: link_transport.cpp owns the console (UART0; the link is on SDIO).
    pend_off_ += link_log_write(pend_ + pend_off_, pend_n_ - pend_off_);
#else
    const size_t before = pend_off_;
    pend_off_ += Serial.write(pend_ + pend_off_, pend_n_ - pend_off_);
#if defined(LM_CONSOLE_TX_WATCH)
    tx_watch(pend_off_ > before, pend_off_ < pend_n_);
#endif
#endif
    if (pend_off_ < pend_n_) vTaskDelay(pdMS_TO_TICKS(2));  // console busy/full: retry
  }

#if defined(LM_CONSOLE_TX_WATCH)
  // The console TX watchdog (console_watch.h): one look per drain write. `polled`: the
  // host sent an IN token for the console's endpoint since the last look (the hardware's
  // IN_TOKEN_REC_IN_EP1 flag, which HWCDC neither enables nor clears). A kick flushes
  // the IN FIFO (sends what an uncoordinated writer left in it, or a zero-length packet)
  // and re-arms IN_EMPTY, so the next host pickup brings HWCDC's ISR back. Drain task only.
  void tx_watch(bool progressed, bool pending) {
    const bool polled = (usb_serial_jtag_ll_get_intraw_mask() & USB_SERIAL_JTAG_INTR_TOKEN_REC_IN_EP1) != 0;
    if (polled) usb_serial_jtag_ll_clr_intsts_mask(USB_SERIAL_JTAG_INTR_TOKEN_REC_IN_EP1);
    switch (watch_.observe((uint32_t)millis(), pending, progressed, polled)) {
      case lm_console::Act::kKick:
        if (kick_raw_ == 0) {
          // What the stuck console looked like at its first kick (for the recovery line).
          kick_conf_ = USB_SERIAL_JTAG.ep1_conf.val;
          kick_raw_ = usb_serial_jtag_ll_get_intraw_mask() | 0x80000000u;
          kick_ena_ = USB_SERIAL_JTAG.int_ena.val;
        }
        portENTER_CRITICAL(&kick_mux_);  // HWCDC's ISR read-modify-writes INT_ENA too
        usb_serial_jtag_ll_txfifo_flush();
        usb_serial_jtag_ll_ena_intr_mask(USB_SERIAL_JTAG_INTR_SERIAL_IN_EMPTY);
        portEXIT_CRITICAL(&kick_mux_);
        break;
      case lm_console::Act::kRecovered:
        // Reported by the 5 s status line (console_report_due): a printf here would put
        // newlib's vfprintf on this task's 1.5 KB stack.
        rep_conf_ = kick_conf_;
        rep_raw_ = kick_raw_ & 0x7FFFFFFFu;
        rep_ena_ = kick_ena_;
        kick_raw_ = 0;
        break;
      case lm_console::Act::kNone:
        break;
    }
  }

 public:
  // The last cleared stall, for the status line: true once per new recovery.
  bool console_report_due(uint32_t *stuck_ms, uint32_t *kicks, uint32_t *total, uint32_t *conf, uint32_t *raw,
                          uint32_t *ena) {
    const uint32_t n = watch_.recoveries();
    if (n == reported_) return false;
    reported_ = n;
    *stuck_ms = watch_.last_stuck_ms();
    *kicks = watch_.last_kicks();
    *total = n;
    *conf = rep_conf_;
    *raw = rep_raw_;
    *ena = rep_ena_;
    return true;
  }

 private:
  lm_console::TxWatch watch_;
  uint32_t kick_conf_ = 0, kick_raw_ = 0, kick_ena_ = 0;
  uint32_t rep_conf_ = 0, rep_raw_ = 0, rep_ena_ = 0, reported_ = 0;
  portMUX_TYPE kick_mux_ = portMUX_INITIALIZER_UNLOCKED;
#endif

 private:
  static constexpr size_t kCap = 8192;  // power of two
  static constexpr size_t kMask = kCap - 1;

  // Append one byte (mutex held): bare LF -> CR LF, overwrite oldest when full.
  void push(uint8_t c) {
    if (c == '\n') push_raw('\r');
    push_raw(c);
  }
  void push_raw(uint8_t c) {
    size_t next = (head_ + 1) & kMask;
    if (next == tail_) {  // full: drop oldest byte
      tail_ = (tail_ + 1) & kMask;
      dropped_++;
    }
    buf_[head_] = c;
    head_ = next;
    const size_t fill = (head_ - tail_) & kMask;
    if (fill > fill_hwm_) fill_hwm_ = fill;
  }

  uint8_t buf_[kCap];
  // Sizing evidence for the ring (docs/design/ram-refactor.md C4): the most bytes ever
  // waiting to drain, and the bytes overwritten before the drain task sent them.
  uint32_t fill_hwm_ = 0;
  uint32_t dropped_ = 0;
  // The chunk the drain task took out of the ring but Serial hasn't accepted yet
  // (drain task only, so no lock).
  uint8_t pend_[256];
  size_t pend_n_ = 0;
  size_t pend_off_ = 0;
  volatile size_t head_ = 0;  // producer index
  volatile size_t tail_ = 0;  // consumer index
  lm_devlog::KeepRing *keep_ = nullptr;
  SemaphoreHandle_t mux_;
};

// Process-wide logger (constructed on first use).
inline RingLog &Log() {
  static RingLog instance;
  return instance;
}

inline void log_drain_task(void *) {
  for (;;) Log().drain_once();
}

// Start the low-priority drain task. Call once, early in setup() (after
// Serial.begin). Priority sits BELOW the render (10) and transmit (11) tasks and
// the Arduino loop (1) so draining never delays LED output; it runs in the idle
// gaps, which is ample for the byte rates we log.
// Static stack + TCB (never the shared heap). Static worst-case bound ~0.4 KB
// (stack_bound_test; the gate needs 0.8 KB) but the drain's Serial write is a virtual
// call the bound can't follow, and the measured high-water is ~0.6 KB: 1.5 KB.
inline bool &log_drain_running() {
  static bool running = false;
  return running;
}
// ESP-IDF's own log lines (ESP_LOGE/W from its components and the vendor libraries) into
// the ring as well (D-754). By default they go to ESP-IDF's console, which on these images
// also writes them straight into the USB-Serial-JTAG FIFO (the secondary console), behind
// HWCDC's back: they spliced into the middle of our lines, and a byte it leaves unflushed
// there silences HWCDC for good (console_watch.h). Lines logged from an ISR or with the
// scheduler suspended (the ring's mutex can't be taken there) are dropped; ESP-IDF logs
// those with ESP_EARLY_LOG / ESP_DRAM_LOG, which never come through here.
inline TaskHandle_t &log_drain_handle() {
  static TaskHandle_t h = nullptr;
  return h;
}
// Not on the drain task itself either: its stack (1.5 KB) has no room for vsnprintf, and
// what it logs is about its own write (on the P4, an SDIO error sending a LOG frame while
// the C6 restarts: that overflowed its stack, a P4 panic in the middle of a C6 update).
inline int idf_log_vprintf(const char *fmt, va_list ap) {
  if (xPortInIsrContext() || xTaskGetSchedulerState() != taskSCHEDULER_RUNNING) return 0;
  if (xTaskGetCurrentTaskHandle() == log_drain_handle()) return 0;
  char line[128];
  const int n = vsnprintf(line, sizeof line, fmt, ap);
  if (n > 0) Log().write(reinterpret_cast<const uint8_t *>(line), (size_t)n < sizeof line ? (size_t)n : sizeof line - 1);
  return n;
}

inline void log_drain_start() {
  static StackType_t stack[1536 / sizeof(StackType_t)];
  static StaticTask_t tcb;
  log_drain_handle() = xTaskCreateStatic(log_drain_task, "logdrain", sizeof stack, nullptr,
                                         tskIDLE_PRIORITY + 1, stack, &tcb);
  log_drain_running() = true;
  esp_log_set_vprintf(idf_log_vprintf);
}

// The console for code shared with a binary that may not run the drain task (the OTA
// loader links netstack_transport.cpp but never calls log_drain_start): the ordered,
// lossless Log() ring when the drain runs, else the raw Serial console.
inline Print &Console() {
  if (log_drain_running()) return Log();
  return Serial;
}

#endif  // FIRMWARE_PLAYER_APP_SERIAL_LOG_H_
