// The C6 control for the netstack C5 port's M3 probe (c5_sta_probe.c): the same station
// and ACK study on a C6, on the same AP, so the C5's loss can be told apart from the
// channel's. The C6 build runs on the Arduino core, whose console is Serial.
#include <Arduino.h>
#include <stdarg.h>

extern "C" void c5_sta_probe_main(void);

extern "C" int probe_printf(const char *fmt, ...) {
  char b[512];
  va_list a;
  va_start(a, fmt);
  int n = vsnprintf(b, sizeof b, fmt, a);
  va_end(a);
  if (n > (int)sizeof b - 1) n = sizeof b - 1;
  if (n > 0) Serial.write(reinterpret_cast<const uint8_t *>(b), n);
  return n;
}

extern "C" int probe_getc(void) { return Serial.available() ? Serial.read() : -1; }

void setup() {
  Serial.begin(115200);
  delay(300);
  c5_sta_probe_main();  // never returns
}

void loop() { delay(1000); }
