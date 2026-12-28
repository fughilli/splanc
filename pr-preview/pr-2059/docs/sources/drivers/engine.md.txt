# How the driver engine works

A **driver** is a small program that runs on the controller and talks to hardware you plug in:
a touch pad, a light sensor, a clock chip. It reads the hardware and publishes values. Any
effect can use those values by name.

You don't build firmware for this. You send the driver to a running piece, and it starts right
away. An AI agent can write one from a datasheet.

```{mermaid}
flowchart LR
    hw["Module<br/>on the sensor connector"]
    subgraph c["Controller"]
        drv["Driver<br/><code>poll()</code>, every 5 ms to 10 s"]
        pool["Live values<br/><code>touch_down = 1</code>"]
        fx["Effect<br/>every frame"]
        power["Lamp power"]
    end
    mesh["Other pieces<br/>(topics)"]
    hw <-- "I2C, pins, serial" --> drv
    drv -- "exports" --> pool
    pool -- "same name" --> fx
    pool -- "trigger" --> power
    pool -.-> mesh
```

## What you need

| Feature                                                          | Status                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Drivers for I2C (Qwiic) modules and input pins                   | Released: firmware 1.19.5                                           |
| Drivers that use a serial line, and flashing modules from a lamp | Released: firmware 1.19.5                                           |
| Publishing a value to other pieces (`topic`)                     | On `main`, not released                                             |
| More than one driver at a time                                   | Not built ([#982](https://github.com/fughilli/splanc/issues/982))   |
| Drivers for USB devices                                          | Not built ([#1998](https://github.com/fughilli/splanc/issues/1998)) |

## A driver and its effect

The driver for {ref}`splanc.touch <touch-driver>`, our touch module, publishes these values:

```c
export trigger touch_tap;
export float touch_down;
```

An effect uses them by declaring uniforms with the same names:

```{literalinclude} ../docs/examples/touch_hue.fx
:language: cpp
```

That is the whole connection. If no driver is running, the uniforms are ordinary sliders, so
you can test the effect without the hardware.

## The parts of a driver

Drivers use the same language as {doc}`effects <../EFFECTS>`, but with `poll()` in place of
`shade()`:

| Part                            | What it does                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `void poll()`                   | Runs at a fixed interval, 10 ms unless you choose another                                                       |
| `export float name;`            | A value for effects. `int`, `vec2`, `vec3` and `vec4` work too                                                  |
| `export trigger name;`          | An event. The driver calls `fire(name)`, the effect asks `fired(name)`                                          |
| `state int name;`               | A value the driver keeps from one poll to the next                                                              |
| `int cfg_addr() { return 48; }` | A setting. The agent replaces the number when it deploys the driver, for example with the module's real address |
| `dt`                            | Seconds since the last poll                                                                                     |

A driver has no uniforms and no `update()`. A program is either a driver or an effect.

A trigger can also switch the lamp on and off, without any effect code. The app's **Sensors**
page and the agent tool `wire_trigger` set this up.

## Talking to hardware

| Call                                      | Use                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `i2c_present(addr)`                       | 1 if a module answers at this address, otherwise 0                  |
| `i2c_read8(addr, reg)`                    | Read one byte from a register                                       |
| `i2c_read16(addr, reg)`, `i2c_read16s(…)` | Read two bytes, high byte first; `s` means signed                   |
| `i2c_write(addr, reg, value)`             | Write one byte. Returns 1 if the module accepted it                 |
| `i2c_prefetch(addr, reg, n)`              | Read up to 32 registers in one go. The reads after it use this copy |
| `gpio_mode(pin, mode)`, `gpio_read(pin)`  | Read a pin. Pins are inputs only                                    |
| `uart_cfg`, `uart_tx`, `uart_rx`, …       | One serial line, sending and receiving in turn                      |
| `blob_len`, `blob_next`, `blob_seek`, …   | Read a file of up to 16 KB that was uploaded with the driver        |

The serial calls use a fixed format (8 data bits, even parity, 2 stop bits) and read back every
byte they send. They were made for programming chips, so they don't fit most serial modules,
which expect 8N1.

The engine refuses pins that are already in use: LED outputs, the I2C bus, USB and flash
memory. {doc}`../docs/design/sensor-core` lists the details of every call.

## Drawing always comes first

A driver can't stop the light:

- **Its own task.** The driver doesn't run inside a frame. After each poll it rests for at
  least as long as the poll took, so even a bad driver leaves half the processor free.
- **A work limit.** One poll can run 20,000 instructions. Then it is cut off.
- **Whole results only.** Effects get the values of a finished poll, at the start of a frame.
  They never see half of an update.
- **Its own memory.** A driver uses about 10 KB plus a small task, and only while it is loaded.

It isn't free, though. A motion sensor driver that polled every 10 ms used 2.7 % of an ESP32-C6
and made each frame 6 to 7 % slower (measured with a 300-LED effect and a simulated sensor). A
button or a temperature sensor needs far less: poll every 20 ms or every second.

### When something goes wrong

| What happens              | What the engine does                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| A read fails              | It returns -1, and the results of that poll are dropped. Effects keep the **last good values** |
| The module is unplugged   | The same, on every poll. Check `i2c_present` first and publish a value such as `touch_ok = 0`  |
| The controller restarts   | The driver is stored and starts again by itself                                                |
| You deploy another driver | It replaces the running one                                                                    |

## Limits

- One driver at a time. To use two modules, write one driver that reads both
  ([an example](https://github.com/fughilli/splanc/blob/main/peripherals/splanc.touch/examples/two_touch.fx)).
- I2C writes send one byte. Parts whose registers are 16 bits wide, such as the VCNL4040, can't
  be configured yet ([#2027](https://github.com/fughilli/splanc/issues/2027)).
- 8 exports, 4 KB of compiled code, and an interval of at least 5 ms.
- Input only on pins: a driver can't switch a relay or drive a motor directly. It can write to
  an I2C chip that does.
- For motion, use a supported sensor (the MPU-6050 family) instead of a driver. The firmware
  reads it itself, at a lower cost.

(flash-from-a-driver)=

## Flashing a module from a driver

This shows how far a driver can go. Some modules have their own small processor. splanc.touch
has an ATtiny1616. A lamp can program that chip with nothing but a driver: no programmer, no
computer connected to the module.

```{mermaid}
sequenceDiagram
    participant A as Agent
    participant L as Lamp (driver)
    participant M as Module (ATtiny1616)
    A->>L: firmware image (up to 16 KB)
    A->>L: flasher driver
    L->>M: open the programming link
    M-->>L: chip signature
    L->>M: erase, then write page by page
    M-->>L: read every page back
    L-->>A: progress, then done or an error
    A->>L: remove the flasher
```

Two drivers do this:

| Driver                                                                                                | Connection                                                         | When                                        |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------- |
| [`updi_flash.fx`](https://github.com/fughilli/splanc/blob/main/firmware/sensor/drivers/updi_flash.fx) | One wire to the chip's UPDI programming pad, plus 3.3 V and ground | The first time, on an empty chip            |
| [`i2c_dfu.fx`](https://github.com/fughilli/splanc/blob/main/firmware/sensor/drivers/i2c_dfu.fx)       | The normal Qwiic cable                                             | Updates, once the module has our bootloader |

They are worth reading if you plan a bigger driver:

- **One step per poll.** Each driver is a state machine: open the link, erase, write one page,
  and so on. No poll takes long, so the lamp keeps drawing.
- **The file comes in through `blob_*`.** The agent uploads the image first. The driver then
  reads it byte by byte.
- **Progress is an export.** `updi_phase`, `updi_progress` and `updi_error` are ordinary values
  that the agent watches.
- **It checks before it erases.** The flasher compares the chip's signature and stops if it is
  a different chip.
- **An interrupted I2C update can be repeated.** The module stays in its bootloader at the same
  address.

**Tested on hardware** in December 2026: an ESP32-P4 dev kit flashed two splanc.touch modules
over UPDI, then updated both over I2C ([#978](https://github.com/fughilli/splanc/pull/978)).
Automated tests also run both drivers against simulated chips.

**Limit:** if a module's own program hangs, it can't be asked to enter the bootloader. You then
need the UPDI wire again ([#984](https://github.com/fughilli/splanc/issues/984)).

## Testing a driver

1. **Compile it.** The agent does this when it deploys. In the repository:
   `bazel run //fx_compiler:fx_compile -- $PWD/my_driver.fx`.
2. **Try it without the module.** Deploy it to a piece with nothing plugged in. It should
   publish its "not there" value and count no bus errors.
3. **Simulate the module.** For a driver that goes into the repository, write a test with a
   fake module. `splanc_touch_driver_survives_hotplug` in
   [`fx_compiler/tests/driver.rs`](https://github.com/fughilli/splanc/blob/main/fx_compiler/tests/driver.rs)
   is a short example. It unplugs the module, plugs it back in and checks that no tap appears.
4. **Try it with the module.** Watch `driver_state` while you use it. It shows the exports, the
   number of polls and bus errors, and the cost of a poll.

## Going deeper

- {doc}`line-by-line`: the splanc.touch driver, explained.
- {doc}`agent`: let an AI agent find a module and write its driver.
- {doc}`../peripherals/README`: modules with a ready-made driver.
- {doc}`Sensor design <../docs/design/sensor-core>`: how the engine is built, with
  measurements.
