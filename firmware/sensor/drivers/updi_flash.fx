// UPDI flasher: writes the driver blob (a raw flash image) into a tinyAVR 0/1/2-series
// chip through its UPDI pin, then verifies it and lets the chip run. A driver-VM program
// (docs/design/sensor-core.md §8.3): the agent uploads the image with driver_blob, submits this
// driver, and reads its exports with driver_state until updi_phase is 8 (done) or 9 (error).
//
// Wiring: the target's UPDI pad to the GPIO below, its GND and 3V3 to the board's. One
// GPIO is enough: the host drives it open-drain and the UPDI pin's pull-up idles it high.
// (With two GPIOs: TX through ~1k to the pad, RX straight to the pad; set RX_PIN.)
//
// The protocol is pymcuprog's SerialUPDI (serialupdi/link.py, nvmp0.py), one step per
// poll: double BREAK, link init, the NVMProg key and a reset into programming mode, the
// signature check, a chip erase (which also clears a lock), then one 64-byte page written
// per poll (pointer + REPEAT + ST *ptr++ with ACKs), every page read back and compared,
// and finally a reset that starts the new firmware with UPDI disabled.
//
// Never written: EEPROM, the user row, and every fuse but one: with cfg_bootend() > 0 it
// sets FUSE.BOOTEND (0x1288: the boot section's size in 256 B blocks, for a bootloader in
// the image) after the chip erase and checks it. The address is fixed here, so SYSCFG0
// (0x1285, which keeps PA0 as UPDI) can never be written.

// -- settings (the agent's template fills these) --------------------------------------------
int cfg_tx_pin() { return 22; }       // the GPIO wired to the UPDI pad
int cfg_rx_pin() { return 22; }       // = tx pin: single-wire
int cfg_baud() { return 96; }         // x 1200 baud: 96 = 115200 (UPDI's default clock takes it)
int cfg_signature() { return 2004001; } // 0x1E9421 = ATtiny1616; 0 accepts any chip
int cfg_flash_base() { return 32768; } // 0x8000: tinyAVR flash in the UPDI data space
int cfg_page() { return 64; }          // flash page bytes (ATtiny1616)
int cfg_wait_s() { return 60; }        // keep retrying the link this long (a hand-held probe)
int cfg_bootend() { return 0; }        // FUSE.BOOTEND to set (1..63 x 256 B), 0 = leave the fuses

export float updi_phase;      // 0 wait blob, 1 link, 2 prog mode, 3 signature, 4 erase,
                              // 5 write, 6 verify, 7 finish, 8 done, 9 error
export float updi_progress;   // 0..1 over write + verify
export float updi_error;      // 0 none; see fail() below
export float updi_signature;  // the chip's 3 signature bytes as one number
export float updi_page;       // the page being written / verified
export float updi_waiting;    // 1 while no chip answers yet (keep the probe on the pads)

state int phase;
state int page;
state int err;
state int sig;
state float waited;  // s spent waiting for the chip to answer
state int opened;    // the UART is open
state int sub;       // the programming-mode step (phase 2)
state float pwait;   // s waited in that step
state int erased;    // the chip-erase key was used once

// -- UPDI link layer ----------------------------------------------------------------------------
// Every byte sent comes back as an echo; uart_tx checks it (1 = echo matched).
int op(int code) { return uart_tx(85) * uart_tx(code); }  // SYNC 0x55, then the opcode

int ack() { return uart_rx() == 64; }                        // 0x40

int stcs(int a, int v) { return op(192 + a) * uart_tx(v); }  // STCS 0xC0|a: no response

int ldcs(int a) {                                           // LDCS 0x80|a -> one byte, or -1
  if (op(128 + a) == 0) { return -1; }
  return uart_rx();
}

int lds(int addr) {                                         // LDS, 16-bit address, byte data
  if (op(4) * uart_tx(addr % 256) * uart_tx(addr / 256) == 0) { return -1; }
  return uart_rx();
}

int sts(int addr, int v) {                                  // STS, 16-bit address, byte data
  if (op(68) * uart_tx(addr % 256) * uart_tx(addr / 256) * ack() == 0) { return 0; }
  return uart_tx(v) * ack();
}

int st_ptr(int addr) {                                      // ST ptr, 16-bit address
  return op(105) * uart_tx(addr % 256) * uart_tx(addr / 256) * ack();
}

int repeat(int n) { return op(160) * uart_tx(n - 1); }      // REPEAT: the next op n times

int key_nvmprog() {                                         // KEY 64: "NVMProg " LSB first
  return op(224) * uart_tx(32) * uart_tx(103) * uart_tx(111) * uart_tx(114) * uart_tx(80) *
         uart_tx(77) * uart_tx(86) * uart_tx(78);
}

int key_erase() {                                           // KEY 64: "NVMErase" LSB first
  return op(224) * uart_tx(101) * uart_tx(115) * uart_tx(97) * uart_tx(114) * uart_tx(69) *
         uart_tx(77) * uart_tx(86) * uart_tx(78);
}

int reset_pulse() { return stcs(8, 89) * stcs(8, 0); }      // ASI_RESET_REQ 0x59, then release

// NVMCTRL (0x1000): wait until neither flash nor EEPROM is busy. 1 ready, 0 timeout,
// -1 write error (STATUS.WRERROR).
int nvm_ready() {
  int r = 0;
  for (int i = 0; i < 200; i = i + 1) {
    if (r == 0) {
      int st = lds(4098);
      if (st >= 0) {
        if ((st / 4) % 2 == 1) { r = -1; }
        if (r == 0 && st % 4 == 0) { r = 1; }
      }
    }
  }
  return r;
}

int nvm_cmd(int c) { return sts(4096, c); }

// ASI_SYS_STATUS (bit 0 LOCKSTATUS, bit 3 NVMPROG), or -1.
int sys_status() { return ldcs(11); }

void fail(int code) {
  // 1 no UPDI answer, 2 key refused, 3 locked and the erase key failed, 4 wrong signature,
  // 5 chip erase, 6 page write, 7 verify mismatch, 8 UART pins refused, 9 empty blob,
  // 10 the BOOTEND fuse didn't take
  err = code;
  phase = 9;
}

void leave() {
  int a = reset_pulse();
  a = stcs(3, 12);                                          // CTRLB: UPDIDIS | CCDETDIS
  a = uart_cfg(3, 0);                                       // close the UART
}

void poll() {
  int len = blob_len();
  int pg = cfg_page();
  int pages = (len + pg - 1) / pg;
  int ph = phase;  // one step per poll: a phase set below runs on the next poll
  if (ph == 0) {
    if (len > 0) { phase = 1; }
  }
  if (ph == 1 && opened == 0) {
    // Open the UART once; the link attempts below repeat each poll until the chip answers.
    if (uart_cfg(4, cfg_tx_pin()) * uart_cfg(5, cfg_rx_pin()) * uart_cfg(6, 20) *
        uart_cfg(3, cfg_baud()) == 0) {
      fail(8);
    } else {
      opened = 1;
    }
  }
  if (ph == 1 && opened == 1) {
    if (phase == 1) {
      int b = uart_break(2);
      int ok = stcs(3, 8) * stcs(2, 128);                   // CTRLB CCDETDIS, CTRLA IBDLY
      if (ok == 1 && ldcs(0) > 0) {
        phase = 2;
        updi_waiting = 0.0;
      } else {
        // No answer yet: retry every poll (a fresh double BREAK each time) until
        // cfg_wait_s, so a probe can be put on the pads after the flasher starts.
        waited = waited + dt;
        updi_waiting = 1.0;
        if (waited > float(cfg_wait_s())) { fail(1); }
      }
    }
  }
  if (ph == 2) {
    // Programming mode, as pymcuprog's enter_progmode / unlock, one step per poll:
    // sub 0: the NVMProg key and a reset; sub 1: wait (up to 0.3 s) for SYS_STATUS to
    // show NVMPROG with LOCKSTATUS clear (the chip reads as locked for a moment while
    // it comes out of reset); still locked then: the chip-erase key and a reset, and
    // sub 2: wait (up to 1 s) for the erase to unlock it, then sub 0 again.
    if (sub == 0) {
      if (key_nvmprog() == 0 || (ldcs(7) / 16) % 2 == 0) {  // ASI_KEY_STATUS.NVMPROG
        fail(2);
      } else {
        int ok = reset_pulse();
        pwait = 0.0;
        sub = 1;
      }
    } else {
      int st = sys_status();
      if (sub == 1) {
        if (st >= 0 && st % 2 == 0 && (st / 8) % 2 == 1) {   // unlocked, in NVMPROG
          phase = 3;
          sub = 0;
        } else {
          pwait = pwait + dt;
          if (pwait > 0.3) {
            if (st >= 0 && st % 2 == 1 && erased == 0) {
              int ok = key_erase() * reset_pulse();             // unlock by chip erase
              erased = 1;
              pwait = 0.0;
              sub = 2;
            } else {
              if (st >= 0 && st % 2 == 1) { fail(3); } else { fail(2); }
            }
          }
        }
      } else {
        if (st >= 0 && st % 2 == 0) {
          sub = 0;                                            // unlocked: key again
        } else {
          pwait = pwait + dt;
          if (pwait > 1.0) { fail(3); }
        }
      }
    }
  }
  if (ph == 3) {
    sig = lds(4352) * 65536 + lds(4353) * 256 + lds(4354);  // SIGROW 0x1100..0x1102
    if (cfg_signature() != 0 && sig != cfg_signature()) { fail(4); } else { phase = 4; }
  }
  if (ph == 4) {
    if (len > 0) {
      if (nvm_ready() == 1 && nvm_cmd(5) == 1 && nvm_ready() == 1) {  // CHER
        phase = 5;
        page = 0;
        int be = cfg_bootend();
        if (be > 0 && be < 64) {
          // Fuse write (nvmp0.write_fuse): NVMCTRL.ADDR = 0x1288, DATA = value, WFU.
          int ok = sts(4104, 136) * sts(4105, 18) * sts(4102, be) * nvm_cmd(7) * nvm_ready();
          if (ok != 1 || lds(4744) != be) { fail(10); }
        }
      } else {
        fail(5);
      }
    } else {
      fail(9);
    }
  }
  if (ph == 5) {
    // One page: clear the page buffer, fill it, write it.
    int n = len - page * pg;
    if (n > pg) { n = pg; }
    int ok = nvm_ready() * nvm_cmd(4);                      // PBC
    ok = ok * nvm_ready();
    int s = blob_seek(page * pg / 64);
    ok = ok * st_ptr(cfg_flash_base() + page * pg) * repeat(n);
    for (int i = 0; i < 64; i = i + 1) {
      if (ok == 1 && i < n) {
        int b = blob_next();
        if (i == 0) { ok = op(100); }                       // ST *ptr++, byte
        ok = ok * uart_tx(b) * ack();
      }
    }
    if (ok == 1 && nvm_cmd(1) == 1 && nvm_ready() == 1) {   // WP
      page = page + 1;
      if (page >= pages) {
        phase = 6;
        page = 0;
      }
    } else {
      fail(6);
    }
  }
  if (ph == 6) {
    int n = len - page * pg;
    if (n > pg) { n = pg; }
    int s = blob_seek(page * pg / 64);
    int ok = st_ptr(cfg_flash_base() + page * pg) * repeat(n) * op(36);  // LD *ptr++
    for (int i = 0; i < 64; i = i + 1) {
      if (ok == 1 && i < n) {
        if (uart_rx() != blob_next()) { ok = 0; }
      }
    }
    if (ok == 1) {
      page = page + 1;
      if (page >= pages) { phase = 7; }
    } else {
      fail(7);
    }
  }
  if (ph == 7) {
    leave();
    phase = 8;
  }
  if (ph == 9 && err < 100) {
    // Once after a failure: release the chip and the pin.
    leave();
    err = err + 100;
  }
  updi_phase = float(phase);
  updi_error = float(err % 100);
  updi_signature = float(sig);
  updi_page = float(page);
  if (pages > 0) {
    float done = 0.0;
    if (phase == 5) { done = float(page) / float(pages) * 0.5; }
    if (phase == 6) { done = 0.5 + float(page) / float(pages) * 0.5; }
    if (phase >= 7 && phase != 9) { done = 1.0; }
    updi_progress = done;
  }
}
