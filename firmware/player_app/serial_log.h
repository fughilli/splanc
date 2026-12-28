// Async, non-blocking serial logging.
//
// The ESP32-C6 console (USB-Serial-JTAG / HWCDC) does NOT expand '\n' to "\r\n",
// so bare-LF lines render as a staircase; and a WRITE to it BLOCKS the calling
// task when the host isn't draining the TX FIFO. Doing that blocking write from
// the LED render task froze the strip whenever serial was disconnected (the
// render task stalled inside Log(), so no new frames were produced). Making the
// write non-blocking (dropping bytes) only traded the freeze for lost logs.
//
// This logger decouples the two: `Log()` appends to an in-RAM ring buffer — fast,
// lock-guarded, NEVER blocks the caller (it overwrites the oldest entries when full) —
// and a dedicated LOW-priority drain task (log_drain_start) does the blocking Serial
// writes. So NO thread on the LED path ever blocks on serial (the strip can't freeze),
// while logs are still delivered reliably and in order whenever a reader is draining
// the port. Single ring, shared by every task that logs.
//
// Deferred (deflog.h, docs/design/device-log.md "Deferred records"): Log().printf keeps
// the line as a record — the format string's offset in the image and the raw arguments,
// no formatting — so a log line costs the caller an encode of a few bytes, not a printf.
// The console carries the records as frames (0x02, record, crc8) that a host decoder
// (tools/logstrings.py) turns back into text with the image's string table, or strings
// the board looks up (`LOGSTR`). `LOG TEXT` switches the console to text the drain task
// renders (a bare terminal, and the P4's default), `LOG BIN` back. print()/write() text, and a line that can't
// be deferred (its format string in RAM, an argument too long), are text records.
#ifndef FIRMWARE_PLAYER_APP_SERIAL_LOG_H_
#define FIRMWARE_PLAYER_APP_SERIAL_LOG_H_

#include <Arduino.h>
#include <esp_log.h>
#include <soc/soc_caps.h>

#include <cstdarg>
#include <cstdio>

#include "deflog.h"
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

// The image's read-only data (the linker's symbols; weak: an image without them defers
// nothing and keeps every line as text).
extern "C" {
extern char _rodata_start[] __attribute__((weak));
extern char _rodata_end[] __attribute__((weak));
}
inline lm_deflog::Range log_rodata() {
  return lm_deflog::Range{reinterpret_cast<uintptr_t>(_rodata_start), reinterpret_cast<uintptr_t>(_rodata_end)};
}
// Which image the records' offsets are into: computed once (~10 ms over ~250 KB of
// flash), first by lm_devlog::boot().
inline const lm_deflog::BuildId &log_build_id() {
  static const lm_deflog::BuildId id = [] {
    const lm_deflog::Range r = log_rodata();
    lm_deflog::BuildId b;
    b.base = (uint32_t)r.lo;
    b.size = (uint32_t)(r.hi - r.lo);
    // Past the app descriptor at its start: the image tool patches the ELF's SHA-256 into
    // it after the link, so a table made from the ELF would never match.
    const size_t skip = b.size > lm_deflog::kAppDescBytes ? lm_deflog::kAppDescBytes : b.size;
    b.crc = lm_deflog::crc32(reinterpret_cast<const void *>(r.lo + skip), b.size - skip);
    return b;
  }();
  return id;
}
// A string of the read-only data by offset (the drain task's and the device-log text's
// lookup: the offsets are the image's own).
inline const char *log_rodata_at(void *, uint32_t off) {
  const lm_deflog::Range r = log_rodata();
  return off < r.hi - r.lo ? reinterpret_cast<const char *>(r.lo + off) : nullptr;
}

// A Print over a ring of log records, drained to Serial by a separate task. Writes are
// guarded by a mutex (multiple tasks log) and never block: on overflow the oldest records
// are discarded so the ring holds the most recent output — best for a live console, and
// safe for the render loop.
class RingLog : public Print {
 public:
  RingLog() : mux_(xSemaphoreCreateMutex()) {}

  size_t write(uint8_t c) override { return write(&c, 1); }

  // Text: one record per kMaxRecord's worth.
  size_t write(const uint8_t *buf, size_t size) override {
    const uint32_t now = (uint32_t)millis();
    const size_t room = lm_deflog::kMaxRecord - lm_deflog::kMaxHeader;
    xSemaphoreTake(mux_, portMAX_DELAY);
    for (size_t at = 0; at < size;) {
      const size_t k = size - at < room ? size - at : room;
      uint8_t hdr[lm_deflog::kMaxHeader];
      const size_t hn = lm_deflog::text_header(hdr, now, k);
      put_locked(hdr, hn, buf + at, k, nullptr, now);
      at += k;
    }
    xSemaphoreGive(mux_);
    return size;
  }

  // printf, deferred: the format string and its arguments go into the ring as a record.
  // A line that can't be (deflog.h encode) is formatted here and kept as text.
  size_t printf(const char *fmt, ...) __attribute__((format(printf, 2, 3))) {
    va_list ap;
    va_start(ap, fmt);
    const size_t n = vprintf(fmt, ap);
    va_end(ap);
    return n;
  }
  size_t vprintf(const char *fmt, va_list ap) {
    va_list cp;
    va_copy(cp, ap);
    size_t n = put_record(fmt, cp);
    va_end(cp);
    if (n == 0) n = put_formatted(fmt, ap);
    return n;
  }
  // printf for a task with a small stack: only ever a record. Formatting takes ~2 KB of the
  // caller's stack; a line that can't be a record keeps its format string, without its values.
  size_t recordf(const char *fmt, ...) __attribute__((format(printf, 2, 3))) {
    va_list ap;
    va_start(ap, fmt);
    const size_t n = put_record(fmt, ap);
    va_end(ap);
    return n ? n : write(reinterpret_cast<const uint8_t *>(fmt), strlen(fmt));
  }
  // Always text (formatted now): what a decoder must read before it has the strings (the
  // build line, LOGSTR answers).
  size_t textf(const char *fmt, ...) __attribute__((format(printf, 2, 3))) {
    va_list ap;
    va_start(ap, fmt);
    const size_t n = put_formatted(fmt, ap);
    va_end(ap);
    return n;
  }

  // The console as text the drain task renders (true) or as record frames (false).
  void set_text(bool on) { text_ = on; }
  bool text() const { return text_; }

  // The device log's keep ring (devlog.h, docs/design/device-log.md): every line written
  // here is also kept there (plain '\n', noisy status lines sampled), in RTC no-init RAM.
  void keep_attach(lm_devlog::KeepRing *k) {
    xSemaphoreTake(mux_, portMAX_DELAY);
    keep_ = k;
    xSemaphoreGive(mux_);
  }
  // The most bytes ever queued in the ring, and the records dropped unsent (since boot).
  uint32_t fill_hwm() const { return ring_.hwm(); }
  uint32_t dropped() const { return ring_.dropped(); }
  // Everything written so far has left the ring (the drain task may still hold its last
  // chunk on its way to Serial).
  bool ring_empty() const { return ring_.used() == 0; }
  static constexpr uint32_t capacity() { return kCap; }

  // Run f() with the ring's lock held (a reader of the keep ring: get_device_log).
  template <class F>
  void locked(F f) {
    xSemaphoreTake(mux_, portMAX_DELAY);
    f();
    xSemaphoreGive(mux_);
  }

  // Drain-task body: take a record out under the lock, then (no lock held, so a stalled
  // or disconnected serial never blocks a logging task) frame it, or render it as text
  // with '\n' -> "\r\n" (the C6's console doesn't expand it), and write it to Serial.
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
    if (pend_off_ >= pend_n_ && text_i_ < text_n_) {
      pend_n_ = pend_off_ = 0;
      pend_text();  // the rest of a long line
    } else if (pend_off_ >= pend_n_) {
      pend_n_ = pend_off_ = 0;
      xSemaphoreTake(mux_, portMAX_DELAY);
      const size_t n = ring_.pop(rec_, sizeof rec_);
      const uint32_t dropped = ring_.dropped();
      xSemaphoreGive(mux_);
      if (n == 0) {
        vTaskDelay(pdMS_TO_TICKS(5));
        return;
      }
      // Records the ring overwrote before they went out (the console unread, or a burst):
      // say so where they were, ahead of the first record after the gap.
      if (dropped != seen_dropped_) {
        lost_marker(dropped - seen_dropped_);
        seen_dropped_ = dropped;
      }
      if (text_) {
        text_n_ = lm_deflog::render(rec_, n, log_rodata_at, nullptr, line_, sizeof line_);
        text_i_ = 0;
        if (text_n_ > sizeof line_) {
          // Longer than line_ (rare): rendered again into the heap, whole; cut if there's none.
          long_ = static_cast<char *>(malloc(text_n_));
          if (long_) text_n_ = lm_deflog::render(rec_, n, log_rodata_at, nullptr, long_, text_n_);
          else text_n_ = sizeof line_;
        }
        pend_text();
      } else {
        pend_[pend_n_] = lm_deflog::kFrameStart;
        memcpy(pend_ + pend_n_ + 1, rec_, n);
        pend_[pend_n_ + 1 + n] = lm_deflog::crc8(rec_, n);
        pend_n_ += n + 2;
      }
      if (pend_n_ == 0) return;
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
        // newlib's vfprintf on this task's 2 KB stack.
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
  // Records are ~3x denser than the text they stand for: 4 KB holds what 12 KB of text did.
  // lab/mini-field: 16 KB (4 KB on a player), so the field data log loses nothing.
  static constexpr size_t kCap = 16384;  // power of two

  // One record into the ring and the keep ring (mutex held). `fmt`: its format string
  // (the keep ring samples noisy status lines by it), nullptr for text.
  void put_locked(const uint8_t *a, size_t an, const uint8_t *b, size_t bn, const char *fmt, uint32_t now) {
    ring_.push(a, an, b, bn);
    if (keep_) keep_->tap(a, an, b, bn, fmt, now);
  }

  // noinline (both): the record buffer and printf's frames are never on the stack at once.
  __attribute__((noinline)) size_t put_record(const char *fmt, va_list ap) {
    uint8_t rec[lm_deflog::kMaxRecord];
    const uint32_t now = (uint32_t)millis();
    const size_t n = lm_deflog::encode(rec, sizeof rec, now, log_rodata(), fmt, ap);
    if (n == 0) return 0;
    xSemaphoreTake(mux_, portMAX_DELAY);
    put_locked(rec, n, nullptr, 0, fmt, now);
    xSemaphoreGive(mux_);
    return n;
  }
  // Print::printf's way: a small stack buffer, the heap for a longer line.
  __attribute__((noinline)) size_t put_formatted(const char *fmt, va_list ap) {
    char loc[64];
    va_list cp;
    va_copy(cp, ap);
    const int len = vsnprintf(loc, sizeof loc, fmt, cp);
    va_end(cp);
    if (len < 0) return 0;
    char *buf = loc;
    if ((size_t)len >= sizeof loc) {
      buf = static_cast<char *>(malloc((size_t)len + 1));
      if (buf == nullptr) return 0;
      vsnprintf(buf, (size_t)len + 1, fmt, ap);
    }
    write(reinterpret_cast<const uint8_t *>(buf), (size_t)len);
    if (buf != loc) free(buf);
    return (size_t)len;
  }

  // Sizing evidence (docs/design/ram-refactor.md C4): ring_.hwm() / dropped().
  lm_deflog::RecordRing<kCap> ring_;
  // The drain task's (no lock): the record it took, its text, and what Serial hasn't
  // accepted yet (a frame, or the text with CRs).
  // "[log] <n> records lost here\n" into pend_ (text, or a framed text record): no printf
  // (this runs on the drain task's 2 KB stack).
  void lost_marker(uint32_t n) {
    char body[48];
    size_t k = 0;
    for (const char *p = "[log] "; *p; p++) body[k++] = *p;
    char dig[10];
    size_t d = 0;
    do {
      dig[d++] = (char)('0' + n % 10);
      n /= 10;
    } while (n && d < sizeof dig);
    while (d) body[k++] = dig[--d];
    for (const char *p = " records lost here (log ring full)\n"; *p; p++) body[k++] = *p;
    if (text_) {
      for (size_t i = 0; i < k; i++) {
        if (body[i] == '\n') pend_[pend_n_++] = '\r';
        pend_[pend_n_++] = (uint8_t)body[i];
      }
      return;
    }
    uint8_t hdr[lm_deflog::kMaxHeader];
    const size_t h = lm_deflog::text_header(hdr, (uint32_t)millis(), k);
    uint8_t *r = pend_ + pend_n_ + 1;
    memcpy(r, hdr, h);
    memcpy(r + h, body, k);
    pend_[pend_n_] = lm_deflog::kFrameStart;
    pend_[pend_n_ + 1 + h + k] = lm_deflog::crc8(r, h + k);
    pend_n_ += h + k + 2;
  }

  // More of the rendered line into pend_, as much as fits, with '\n' as "\r\n".
  void pend_text() {
    const char *t = long_ ? long_ : line_;
    while (text_i_ < text_n_ && pend_n_ + 2 <= sizeof pend_) {
      if (t[text_i_] == '\n') pend_[pend_n_++] = '\r';
      pend_[pend_n_++] = (uint8_t)t[text_i_++];
    }
    if (text_i_ == text_n_ && long_) {
      free(long_);
      long_ = nullptr;
    }
  }

  uint32_t seen_dropped_ = 0;
  uint8_t rec_[lm_deflog::kMaxRecord];
  char line_[384];
  uint8_t pend_[448];
  size_t pend_n_ = 0;
  size_t pend_off_ = 0;
  char *long_ = nullptr;             // a line line_ can't hold, until it is written out
  size_t text_n_ = 0, text_i_ = 0;  // the rendered line's length, and what pend_ has had of it
#if 1  // lab/mini-field: text from boot, so any terminal reads it (was: defined(LM_LINK))
  // The P4's log goes to its UART and over the link to a front end of another image: text.
  volatile bool text_ = true;
#else
  volatile bool text_ = false;
#endif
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
// Static stack + TCB (never the shared heap). Static worst-case bound ~1.06 KB, the
// device renderer (LOG TEXT: lm_deflog::render, float formatting) at its deepest; the gate
// needs 1.64 KB. The drain's Serial write is a virtual call the bound can't follow (the
// measured high-water in record mode is ~0.4 KB): 2 KB. (The record ring is 4 KB, half the
// 8 KB text ring it replaced.)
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
// Not on the drain task itself either: its stack (2 KB) has no room for vsnprintf, and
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
  static StackType_t stack[2176 / sizeof(StackType_t)];  // (stack_bound_test.py: the renderer's bound)
  static StaticTask_t tcb;
  log_drain_handle() = xTaskCreateStatic(log_drain_task, "logdrain", sizeof stack, nullptr,
                                         tskIDLE_PRIORITY + 1, stack, &tcb);
  log_drain_running() = true;
  esp_log_set_vprintf(idf_log_vprintf);
}

// The console for code shared with a binary that may not run the drain task (the OTA
// loader links netstack_transport.cpp but never calls log_drain_start): the ordered,
// lossless Log() ring (deferred printf) when the drain runs, else the raw Serial console.
class ConsoleOut : public Print {
 public:
  size_t write(uint8_t c) override { return log_drain_running() ? Log().write(c) : Serial.write(c); }
  size_t write(const uint8_t *b, size_t n) override {
    return log_drain_running() ? Log().write(b, n) : Serial.write(b, n);
  }
  size_t printf(const char *fmt, ...) __attribute__((format(printf, 2, 3))) {
    va_list ap;
    va_start(ap, fmt);
    size_t n;
    if (log_drain_running()) {
      n = Log().vprintf(fmt, ap);
    } else {
      char loc[128];
      const int len = vsnprintf(loc, sizeof loc, fmt, ap);
      n = len > 0 ? Serial.write(reinterpret_cast<const uint8_t *>(loc), (size_t)len < sizeof loc ? (size_t)len : sizeof loc - 1) : 0;
    }
    va_end(ap);
    return n;
  }
};
inline ConsoleOut &Console() {
  static ConsoleOut c;
  return c;
}

#ifdef LM_LOG_BENCH  // the mesh development and splanc.mini images
// LOG BENCH: the cost of a log line to the task that logs it, deferred (encode a record)
// vs formatted there (newlib's vsnprintf: what every Log().printf did before), and of the
// device's own text rendering (LOG TEXT, get_device_log TEXT); and that the renderer prints
// what vsnprintf prints, for lines shaped like the firmware's. One line:
//   [logbench] lines=N iters=I encode=<ns/line> vsnprintf=<ns/line> render=<ns/line>
//     bytes=<record>/<text> mismatches=M
// (pi/hitl/harness: the text-formatting smoke test reads it).
namespace log_bench_lines {
inline size_t one(int which, uint8_t *rec, size_t cap, char *text, size_t tcap, bool fmt_text) {
  struct Shim {
    static size_t enc(uint8_t *r, size_t c, const char *f, ...) {
      va_list ap;
      va_start(ap, f);
      const size_t n = lm_deflog::encode(r, c, 1234, log_rodata(), f, ap);
      va_end(ap);
      return n;
    }
    static size_t txt(char *t, size_t c, const char *f, ...) {
      va_list ap;
      va_start(ap, f);
      const int n = vsnprintf(t, c, f, ap);
      va_end(ap);
      return n < 0 ? 0 : (size_t)n;
    }
  };
#define LM_BENCH_LINE(...) return fmt_text ? Shim::txt(text, tcap, __VA_ARGS__) : Shim::enc(rec, cap, __VA_ARGS__)
  switch (which) {
    case 0:
      LM_BENCH_LINE("[net] t=%lu segs=%u ooo=%u dup=%u rto=%u ring_hwm=%u loop_gap_max=%luus rate=%luk/%u%% shed=%u\n",
                    123456ul, 12u, 0u, 1u, 0u, 3u, 39023ul, 6000ul, 95u, 134u);
    case 1:
      LM_BENCH_LINE("[mini] rail %s %s%s %lumV %ldmA | p0 %s %ldmA | %.1fC | budget %umA\n", "5V", "ready", "",
                    5103ul, 1l, "on", 0l, 28.8, 507u);
    case 2:
      LM_BENCH_LINE("[mic] %s %s: level %.1f dBFS (floor %.1f) peak %.1f | flux %.3f | bpm %.1f conf %.2f\n", "on",
                    "ok", -45.21, -50.0, -34.5, 0.0123, 120.4, 0.87);
    case 3:
      LM_BENCH_LINE("[wss] %s: %02x:%02x:%02x:%02x:%02x:%02x err=%d len=%u state=%c\n", "closing", 0x84u, 0xc7u, 0xbbu,
                    0x2bu, 0xf0u, 0x60u, -0x7880, 1460u, 'W');
    default:
      LM_BENCH_LINE("[fx] t=%lu.%02lu frame=%lu update=%s shade_cancelled=%u/%u\n", 11ul, 13ul, 643ul, "ok", 0u, 200u);
  }
#undef LM_BENCH_LINE
}
constexpr int kLines = 5;
}  // namespace log_bench_lines

// Each figure is the best of kBatches batches of `iters / kBatches` calls: a batch the render
// or mic task preempted (both outrank the loop) doesn't count.
inline void log_bench(int iters) {
  constexpr int kBatches = 10;
  const int per = iters / kBatches > 0 ? iters / kBatches : 1;
  uint8_t rec[lm_deflog::kMaxRecord];
  char text[384], want[384];
  uint32_t t_enc = 0, t_fmt = 0, t_ren = 0, mism = 0, rec_b = 0, txt_b = 0;
  for (int w = 0; w < log_bench_lines::kLines; w++) {
    uint32_t b_enc = UINT32_MAX, b_fmt = UINT32_MAX, b_ren = UINT32_MAX;
    size_t rn = 0, tn = 0, kn = 0;
    for (int b = 0; b < kBatches; b++) {
      uint32_t t0 = micros();
      for (int i = 0; i < per; i++) rn = log_bench_lines::one(w, rec, sizeof rec, nullptr, 0, false);
      uint32_t d = micros() - t0;
      if (d < b_enc) b_enc = d;
      t0 = micros();
      for (int i = 0; i < per; i++) tn = log_bench_lines::one(w, nullptr, 0, want, sizeof want, true);
      d = micros() - t0;
      if (d < b_fmt) b_fmt = d;
      t0 = micros();
      for (int i = 0; i < per; i++) kn = lm_deflog::render(rec, rn, log_rodata_at, nullptr, text, sizeof text);
      d = micros() - t0;
      if (d < b_ren) b_ren = d;
      vTaskDelay(1);  // let the loop's neighbours run between batches
    }
    t_enc += b_enc;
    t_fmt += b_fmt;
    t_ren += b_ren;
    rec_b += rn;
    txt_b += tn;
    if (rn == 0 || kn != tn || memcmp(text, want, tn) != 0) {
      mism++;
      Log().textf("[logbench] line %d differs:\n  vsnprintf %.*s  render    %.*s", w, (int)tn, want, (int)kn, text);
    }
  }
  const uint32_t n = (uint32_t)(per * log_bench_lines::kLines);
  Log().textf("[logbench] lines=%d iters=%d encode=%luns vsnprintf=%luns render=%luns bytes=%lu/%lu mismatches=%lu\n",
              log_bench_lines::kLines, per * kBatches, (unsigned long)(t_enc * 1000ull / n),
              (unsigned long)(t_fmt * 1000ull / n), (unsigned long)(t_ren * 1000ull / n), (unsigned long)rec_b,
              (unsigned long)txt_b, (unsigned long)mism);
}
#endif  // LM_LOG_BENCH

// The log's console commands (a line from the console reader): true if it was one.
//   LOG TEXT | LOG BIN   the console as rendered text / record frames
//   LOG ID               the build line again
//   LOG BENCH [iters]    (LM_LOG_BENCH images) log_bench: deferred vs formatted cost, renderer == vsnprintf
//   LOGSTR <offset>...   strings of the read-only data, for a decoder without the image:
//                        "[logstr] <offset> <hex of the string's bytes>" (or "?" outside)
// The answers are text records (a decoder can read them before it has any strings).
inline bool log_console(const char *line, size_t len) {
  if (len >= 6 && strncasecmp(line, "LOGSTR", 6) == 0) {
    const char *p = line + 6;
    for (int k = 0; k < 16; k++) {
      while (*p == ' ') p++;
      if (*p < '0' || *p > '9') break;
      char *end = nullptr;
      const unsigned long off = strtoul(p, &end, 0);
      p = end;
      const char *s = log_rodata_at(nullptr, (uint32_t)off);
      if (s == nullptr) {
        Log().textf("[logstr] %lu ?\n", off);
        continue;
      }
      // Hex, in chunks (a long string stays within the text records' size).
      char hex[2 * 64 + 1];
      size_t n = 0;
      static const char kHex[] = "0123456789abcdef";
      Log().textf("[logstr] %lu ", off);
      for (size_t i = 0; i < 512 && s[i]; i++) {
        hex[n++] = kHex[(uint8_t)s[i] >> 4];
        hex[n++] = kHex[(uint8_t)s[i] & 15];
        if (n == sizeof hex - 1) {
          Log().write(reinterpret_cast<const uint8_t *>(hex), n);
          n = 0;
        }
      }
      hex[n++] = '\n';
      Log().write(reinterpret_cast<const uint8_t *>(hex), n);
    }
    return true;
  }
  if (len < 3 || strncasecmp(line, "LOG", 3) != 0 || (len > 3 && line[3] != ' ')) return false;
  const char *arg = line + 3;
  while (*arg == ' ') arg++;
#ifdef LM_LOG_BENCH
  if (strncasecmp(arg, "BENCH", 5) == 0) {
    const int iters = atoi(arg + 5);
    log_bench(iters > 0 && iters <= 10000 ? iters : 200);
    return true;
  }
#endif
  if (strncasecmp(arg, "TEXT", 4) == 0) Log().set_text(true);
  else if (strncasecmp(arg, "BIN", 3) == 0) Log().set_text(false);
  const lm_deflog::BuildId &id = log_build_id();
  Log().textf("[log] build=%08lx:%lu:%08lx (%s) ring hwm=%u/%u drops=%u\n", (unsigned long)id.base,
              (unsigned long)id.size, (unsigned long)id.crc, Log().text() ? "text" : "records",
              (unsigned)Log().fill_hwm(), (unsigned)Log().capacity(), (unsigned)Log().dropped());
  return true;
}

#endif  // FIRMWARE_PLAYER_APP_SERIAL_LOG_H_
