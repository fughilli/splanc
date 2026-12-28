// Arduino-core code the C6 and C3 netstack players link but never run, left out of the image.
//
// rgbLedWrite: digitalWrite() drives the "built-in RGB LED" pseudo pin through it, and it
// brings in the whole IDF RMT driver. Nothing here writes that pin: the one digitalWrite left in
// the image is the core's own, on the USB pins. The strips use PARLIO (or their own RMT code).
#include <stdint.h>

void rgbLedWrite(uint8_t pin, uint8_t r, uint8_t g, uint8_t b) {
  (void)pin;
  (void)r;
  (void)g;
  (void)b;
}
