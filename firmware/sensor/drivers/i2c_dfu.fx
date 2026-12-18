// I2C firmware update for registry modules with the splanc I2C bootloader (splanc.touch:
// peripherals/splanc.touch/bootloader/boot.c). A driver-VM program like updi_flash.fx, but
// over the module's own Qwiic connection: no probe. The agent's update_peripheral uploads
// the APP image (linked at cfg_app_start, e.g. splanc_touch.bin) as the driver blob,
// submits this driver and follows dfu_phase until 8 (done) or 9 (error).
//
// One step per poll: the app's COMMAND 0xB1 resets it into the bootloader (WHO_AM_I 0x7D on
// the same address; a module already there, e.g. after a cut update, is used as it is), then
// per 64 B page: set ADDR, 64 DATA bytes, the write command; then, after the module's
// busy time (it can't answer I2C while it erases and writes: ~10 ms, more on the first
// page, which also writes the app-state flag to EEPROM), the result and a read-back; then BOOT, and the app must answer again (WHO_AM_I 0x7C).
// A cut anywhere leaves the module in its bootloader at the same address: run this again.

int cfg_addr() { return 48; }           // the module's I2C address (0x30)
int cfg_app_start() { return 1024; }    // 0x0400: where the app is linked (after the bootloader)
int cfg_page() { return 64; }           // flash page bytes
int cfg_app_who() { return 124; }       // the app's WHO_AM_I (0x7C)
int cfg_boot_who() { return 125; }      // the bootloader's WHO_AM_I (0x7D)
int cfg_flash_end() { return 16384; }   // the end of flash (ATtiny1616)

export float dfu_phase;     // 0 wait blob, 1 find, 2 entering the bootloader, 3 write,
                            // 4 verify, 6 boot, 7 app back?, 8 done, 9 error
export float dfu_progress;  // 0..1
export float dfu_error;     // see fail()
export float dfu_page;
export float dfu_version;   // the app's FW_VERSION after the update

state int phase;
state int page;
state int err;
state float waited;
state float busy;   // s since the last page write command

void fail(int code) {
  // 1 nothing (or not this module) at the address, 2 it didn't enter the bootloader, 3 empty
  // or too big an image, 4 the bootloader refused a page, 5 read-back mismatch, 6 the app
  // didn't come back after BOOT
  err = code;
  phase = 9;
}

int image_byte(int i, int n) {
  if (i < n) { return blob_next(); }
  return 255;  // the last page is padded with erased flash
}

void poll() {
  int a = cfg_addr();
  int len = blob_len();
  int pg = cfg_page();
  int pages = (len + pg - 1) / pg;
  int ph = phase;  // one step per poll
  if (ph == 0) {
    if (len > 0) { phase = 1; }
  }
  if (ph == 1) {
    if (len > cfg_flash_end() - cfg_app_start()) {
      fail(3);
    } else {
      int who = i2c_read8(a, 0);
      if (who == cfg_boot_who()) {
        phase = 3;
        page = 0;
      } else if (who == cfg_app_who()) {
        int ok = i2c_write(a, 31, 177);  // COMMAND 0xB1: reset into the bootloader
        waited = 0.0;
        phase = 2;
      } else {
        fail(1);
      }
    }
  }
  if (ph == 2) {
    waited = waited + dt;
    if (i2c_read8(a, 0) == cfg_boot_who()) {
      phase = 3;
      page = 0;
    } else if (waited > 3.0) {
      fail(2);
    }
  }
  if (ph == 3) {
    int at = cfg_app_start() + page * pg;
    int n = len - page * pg;
    int ok = i2c_write(a, 4, at / 256) * i2c_write(a, 5, at % 256);
    int s = blob_seek(page * pg / 64);
    for (int i = 0; i < 64; i = i + 1) {
      if (ok == 1) { ok = i2c_write(a, 6, image_byte(i, n)); }
    }
    ok = ok * i2c_write(a, 8, 87);  // 'W': erase + write the page
    if (ok == 1) {
      phase = 4;
      busy = 0.0;
    } else {
      fail(4);
    }
  }
  if (ph == 4) {
    busy = busy + dt;
  }
  if (ph == 4 && busy >= 0.03) {
    int at = cfg_app_start() + page * pg;
    int n = len - page * pg;
    int ok = 1;
    int res = i2c_read8(a, 9);             // RESULT; -1 while it is still busy
    if (res < 0) {
      ok = 2;                              // not answering yet: ask again next poll
      if (busy > 0.5) { fail(4); }
    } else if (res != 0) {
      ok = 0;
      fail(4);
    }
    if (ok == 1) { ok = i2c_write(a, 4, at / 256) * i2c_write(a, 5, at % 256); }
    int s = blob_seek(page * pg / 64);
    for (int i = 0; i < 32; i = i + 1) {
      if (ok == 1) {
        int w = i2c_read16(a, 6);  // two flash bytes, big-endian on the wire
        int hi = image_byte(i * 2, n);
        int lo = image_byte(i * 2 + 1, n);
        if (w != hi * 256 + lo) { ok = 0; }
      }
    }
    if (ok == 1) {
      page = page + 1;
      if (page >= pages) { phase = 6; } else { phase = 3; }
    } else if (ok == 0 && phase == 4) {
      fail(5);
    }
  }
  if (ph == 6) {
    int ok = i2c_write(a, 8, 66);  // 'B': mark the app valid and start it
    waited = 0.0;
    phase = 7;
  }
  if (ph == 7) {
    waited = waited + dt;
    if (i2c_read8(a, 0) == cfg_app_who()) {
      dfu_version = float(i2c_read8(a, 1));
      phase = 8;
    } else if (waited > 3.0) {
      fail(6);
    }
  }
  dfu_phase = float(phase);
  dfu_error = float(err);
  dfu_page = float(page);
  if (pages > 0) {
    float done = float(page) / float(pages);
    if (phase >= 6 && phase != 9) { done = 1.0; }
    dfu_progress = done;
  }
}
