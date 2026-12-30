# ptc_touch (vendored)

An open driver for the Peripheral Touch Controller (PTC) of the tinyAVR 1-series. Microchip
documents the PTC only through its binary QTouch library; this one is reverse-engineered.

- Upstream: <https://github.com/MX682X/ptc_touch>
- Commit: `651db78f89633a35cd5412c481c631c2e74c9307` (2024-03-25), library version 0.1.0
- Files: `src/ptc_touch.c`, `src/ptc_touch.h`, `src/ptc_touch_io.h`, `src/ptc_touch_types.h`,
  `LICENSE`, unmodified.
- License: GNU LGPL 2.1 (`LICENSE`). It is linked statically into the splanc.touch firmware
  (`//peripherals/splanc.touch/firmware`), whose full source is in this repository under the
  AGPL-3.0, so a user can relink it with a modified copy of this library.

Used by: `peripherals/splanc.touch/firmware` (ATtiny1616, one self-capacitance node on PA4).
