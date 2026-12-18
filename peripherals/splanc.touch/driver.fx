// splanc.touch: a Qwiic capacitive touch button (ATtiny1616 + PTC), I2C 0x30..0x3F.
// The registry's reference driver (peripherals/splanc.touch/peripheral.json); register map
// in REGISTERS.md. The agent's template fills the address (0x30 | the A3..A0 jumpers).
//
// poll() checks WHO_AM_I, then reads the tap counter, the latched events and the live
// state. Hot-plug at any time: while nothing answers at the address it publishes
// touch_ok = 0 (i2c_present is not a bus error); a module that comes back (or restarted:
// its UPTIME_S went backwards) is identified again and its tap counter re-baselined, so a
// replug never fires phantom taps. A tap fires `touch_tap` (the same trigger as the TTP223 touch driver, so
// effects and the lamp-power toggle work with either module); one counted while the
// lamp wasn't polling still fires, from the counter's difference. A hold fires
// `touch_long`.
export trigger touch_tap;
export trigger touch_long;
export float touch_down;      // 1 while touched
export float touch_delta;     // PTC counts over the baseline (touch is positive)
export float touch_ok;        // 1 once the module answered as a splanc.touch

int cfg_addr() { return 48; }  // 0x30: no address jumper soldered

state int found;
state int last_taps;
state int last_up;

void poll() {
  int a = cfg_addr();
  if (i2c_present(a) == 0) {             // unplugged: say so, start over when it is back
    found = 0;
    touch_ok = 0.0;
    touch_down = 0.0;
    touch_delta = 0.0;
    return;
  }
  if (found == 0) {
    if (i2c_read8(a, 0) != 124) {        // WHO_AM_I 0x7C (something else at this address)
      touch_ok = 0.0;
      return;
    }
    last_taps = i2c_read8(a, 4);         // TAP_COUNT: count taps from now on
    last_up = i2c_read8(a, 13);          // UPTIME_S
    found = 1;
  }
  int taps = i2c_read8(a, 4);
  int events = i2c_read8(a, 3);          // EVENTS: latched, cleared by this read
  int status = i2c_read8(a, 2);
  int up = i2c_read8(a, 13);
  touch_delta = float(i2c_read16s(a, 6));
  if (taps < 0 || events < 0 || status < 0 || up < 0) {
    found = 0;                           // a bus error (a replug mid-poll): identify again
    return;
  }
  if (up < last_up && !(last_up > 250 && up < 5)) {
    last_taps = 0;                       // the module restarted: its counter began at 0
  }
  last_up = up;
  int n = (taps - last_taps + 256) % 256;
  last_taps = taps;
  for (int i = 0; i < 8; i = i + 1) {
    if (i < n) { fire(touch_tap); }
  }
  if ((events / 4) % 2 == 1) { fire(touch_long); }
  touch_down = float(status % 2);
  touch_ok = 1.0;
}
