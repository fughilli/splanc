// A stand-in for a C6 front end that hangs (docs/design/c6-sdio-dfu.md §2.2): a valid app
// that never brings up SDIO or the link. It carries the same boot-time strap check as
// the front end (c6dfu_boot_hook), so the P4 can still take it back with the strap. Bench
// only: //firmware/p4/c6flash:c6migrate installs it on "C6 STUCK" ("C6 RECOVER" undoes it).
#include <Arduino.h>
#include <stdio.h>

void setup() { printf("[stuck] hanging forever (only the SDIO D2 strap at reset gets this C6 back)\n"); }

void loop() { delay(1000); }
