// Two splanc.touch modules on one Qwiic chain as one driver (a lamp runs one driver at a
// time): A (0x31) and B (0x30). Hot-plug safe like the reference driver: a module that
// disappears reads as not touched and is re-baselined when it returns, so a replug never
// fires phantom taps.
//
// B separates a tap from a hold cleanly, from the module's latched EVENTS (touch-down and
// release, so a tap shorter than a poll still counts): a press released within 0.4 s
// fires touch_b ON RELEASE; a press still down at 0.4 s is a hold (touch_b_hold = 1 until
// release) and never fires touch_b.
export trigger touch_a;      // a tap on A (on touch-down: toggles feel instant)
export trigger touch_b;      // a short tap on B (on release)
export float touch_b_hold;   // 1 while B is held past 0.4 s

int cfg_addr_a() { return 49; }  // 0x31
int cfg_addr_b() { return 48; }  // 0x30

state int a_seen;
state int a_last;
state int b_seen;
state int b_pressing;
state float b_press_t;

void poll() {
  int a = cfg_addr_a();
  int b = cfg_addr_b();
  if (i2c_present(a) == 1) {
    int t = i2c_read8(a, 4);                 // TAP_COUNT
    if (t >= 0) {
      if (a_seen == 0) { a_last = t; a_seen = 1; }
      int n = (t - a_last + 256) % 256;
      a_last = t;
      for (int i = 0; i < 4; i = i + 1) {
        if (i < n) { fire(touch_a); }
      }
    } else {
      a_seen = 0;
    }
  } else {
    a_seen = 0;
  }
  if (i2c_present(b) == 1) {
    int ev = i2c_read8(b, 3);                // EVENTS: bit 0 down, bit 1 release (cleared by the read)
    int st = i2c_read8(b, 2);                // STATUS bit 0: touched now
    if (ev >= 0 && st >= 0) {
      if (b_seen == 0) {
        b_seen = 1;                          // (re)found: drop whatever it latched before
        b_pressing = st % 2;
        b_press_t = 1.0;                     // a press already under way counts as a hold
      } else {
        int down = ev % 2;
        int up = (ev / 2) % 2;
        if (down == 1) {
          b_pressing = 1;
          b_press_t = 0.0;
        }
        if (b_pressing == 1) { b_press_t = b_press_t + dt; }
        if (b_pressing == 1 && (up == 1 || st % 2 == 0)) {
          if (b_press_t < 0.4) { fire(touch_b); }   // short: a tap, on release
          b_pressing = 0;
        }
      }
      if (b_pressing == 1 && b_press_t >= 0.4) { touch_b_hold = 1.0; } else { touch_b_hold = 0.0; }
    } else {
      b_seen = 0;
      touch_b_hold = 0.0;
    }
  } else {
    b_seen = 0;
    b_pressing = 0;
    touch_b_hold = 0.0;
  }
}
