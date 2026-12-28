// Driver for an APDS-9960 distance sensor: how close is a hand?
export float hand_near;      // 0 = nothing there, 1 = very close
export trigger hand_arrive;  // fires when a hand comes close
export float hand_ok;        // 1 while the sensor answers

int cfg_addr() { return 57; }       // 0x39, the only address this part has
int cfg_threshold() { return 80; }  // raw reading that counts as "close"

state int ready;
state int close;

void poll() {
  int a = cfg_addr();
  if (i2c_present(a) == 0) {
    ready = 0;
    close = 0;
    hand_near = 0.0;
    hand_ok = 0.0;
    return;
  }
  if (ready == 0) {
    if (i2c_read8(a, 146) != 171) { return; }  // register ID (0x92) must be 0xAB
    if (i2c_write(a, 128, 5) == 0) { return; } // register ENABLE (0x80): power + proximity
    ready = 1;
    return;                                    // the first reading comes with the next poll
  }
  int raw = i2c_read8(a, 156);                 // register PDATA (0x9C): 0 far, 255 near
  int on = i2c_read8(a, 128);
  if (raw < 0 || on != 5) {                    // failed read, or the sensor lost its setting
    ready = 0;
    return;
  }
  hand_ok = 1.0;
  hand_near = float(raw) / 255.0;
  if (close == 0 && raw > cfg_threshold()) {
    close = 1;
    fire(hand_arrive);
  }
  if (close == 1 && raw < cfg_threshold() / 2) { close = 0; }
}
