// Driver: read one splanc.touch and publish its tap counter to the other pieces.
export float taps : topic "pad/taps";

int cfg_addr() { return 48; }  // 0x30

void poll() {
  if (i2c_present(cfg_addr()) == 0) { return; }
  int n = i2c_read8(cfg_addr(), 4);  // TAP_COUNT
  if (n >= 0) { taps = n; }
}
