(touch-driver)=

# A driver, line by line

This is the real driver for **splanc.touch**, our Qwiic touch module. It has run on real
hardware: two modules on an ESP32-P4 dev kit
([#979](https://github.com/fughilli/splanc/pull/979)). The code below is taken from the
repository when these pages are built, so it is always the current version.

The module does the hard part. It senses the finger, counts taps and holds the results in
numbered **registers**. The driver reads the registers over I2C and turns them into values for
effects.

| Register | Name        | Meaning                                                  |
| -------- | ----------- | -------------------------------------------------------- |
| 0        | `WHO_AM_I`  | Always 124. It proves that this is a splanc.touch        |
| 2        | `STATUS`    | Bit 0 is 1 while the pad is touched                      |
| 3        | `EVENTS`    | What happened since the last read. Bit 2 is a long press |
| 4        | `TAP_COUNT` | Goes up by one per tap, and starts again after 255       |
| 6, 7     | `DELTA`     | How strong the touch is                                  |
| 13       | `UPTIME_S`  | Seconds since the module started                         |

{doc}`../peripherals/splanc.touch/REGISTERS` has the full list.

## What it publishes

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: export trigger touch_tap
:end-at: export float touch_ok
```

Two events and three values. `touch_ok` tells an effect whether the module is there at all.
Every driver should have a value like this.

## Its settings and its memory

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: int cfg_addr
:end-at: state int last_up
```

`cfg_addr` is a setting. The module can use any address from 48 to 63 (`0x30` to `0x3F`), so
the agent fills in the right one. Numbers are decimal in this language, so the comment gives
the hexadecimal form from the datasheet.

The `state` values survive from one poll to the next. The driver needs the previous tap count
to see how many taps are new.

## First question: is it there?

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: void poll()
:end-before: if (found == 0)
```

`i2c_present` only asks whether anything answers. If the cable is out, the driver says so and
returns. Without this check, the next read would fail and the engine would drop the poll.
Effects would keep the last values, and the pad could seem to be touched forever.

## Second question: is it the right part?

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: if (found == 0)
:end-before: int taps
```

Different parts can share an address, so the driver checks the ID. Then it remembers the
current tap count. Taps from before this moment don't count.

## Read everything

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: int taps
:end-before: if (up < last_up
```

A failed read returns -1. That happens when someone pulls the cable in the middle of a poll.
The driver then starts over with the first question.

## Did the module restart?

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: if (up < last_up
:end-before: int n =
```

If the uptime went backward, the module restarted and its tap counter is 0 again. The second
half of the condition covers the normal wrap from 255 to 0.

## Turn counts into events

```{literalinclude} ../peripherals/splanc.touch/driver.fx
:language: cpp
:start-at: int n =
:end-at: touch_ok = 1.0;
```

`n` is the number of new taps, also across the wrap at 255. The driver fires once for each. So
a quick double tap between two polls still counts as two.

Loops need a fixed upper limit, so this one runs 8 times and fires only for the first `n`.
There are no bit operators either: `(events / 4) % 2` reads bit 2.

## What to copy

1. Check `i2c_present` first, and publish an "ok" value.
2. Check the ID register before you trust the rest.
3. Prefer counters to yes/no flags. A counter doesn't lose events between two polls.
4. Put every setting in a `cfg_*` function.
5. Handle -1.

## Next steps

- Use it: {doc}`engine` shows a matching effect.
- Read two modules with one driver:
  [`two_touch.fx`](https://github.com/fughilli/splanc/blob/main/peripherals/splanc.touch/examples/two_touch.fx).
- Share your own driver: {doc}`../peripherals/CONTRIBUTING`.
