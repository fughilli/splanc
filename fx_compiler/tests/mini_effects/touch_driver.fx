// Driver: read one splanc.touch and publish its tap counter to the other pieces.
// The count goes out as a float: an int crosses the mesh as its raw bits, and an effect's
// `uniform float` would read 5 taps as 7e-45.
export float taps : topic "pad/taps";

int cfg_addr() { return 49; }  // 0x31: what the bus scan found on the owner's board 3 (factory: 0x30)

void poll() {
  if (i2c_present(cfg_addr()) == 0) { return; }
  int n = i2c_read8(cfg_addr(), 4);  // TAP_COUNT
  if (n >= 0) { taps = float(n); }
}
