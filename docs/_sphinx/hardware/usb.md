# USB devices

A piece can read one kind of USB device by itself today: a Vive tracker. Everything else
goes through
a computer, which sends the values to the piece over the network.

```{mermaid}
flowchart LR
    t["Vive Tracker 3.0"] -- "USB" --> p4["ESP32-P4 piece"]
    d["Any USB device"] -- "USB" --> pc["Computer or<br/>Raspberry Pi"]
    pc -- "OSC over Wi-Fi" --> any["Any piece"]
```

## What works today

| Device                         | Where to plug it in           | Status                                                                                  |
| ------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------- |
| Vive Tracker 3.0               | ESP32-P4, high-speed USB port | Released: firmware 1.19.5. See the {doc}`Vive guide <../docs/guides/vive-tracker-lamp>` |
| Any device a computer can read | Computer or Raspberry Pi      | Released: every piece listens for OSC                                                   |
| Any other device               | ESP32-P4                      | Not built. [#1998](https://github.com/fughilli/splanc/issues/1998) tracks it            |
| Any device                     | ESP32-C6                      | Not possible: its USB port is for flashing and the console                              |

A driver can't reach the USB port, not even on the ESP32-P4. Drivers do have a serial line,
but it is
for wires on two pins, not for a USB plug, and it uses a format made for programming chips
({doc}`../drivers/engine`).

## Send values from a computer

Every piece listens for **OSC**, a simple message format that many music and stage programs
use. The message `/level 0.7` sets the uniform `level` of the running effect. The
{doc}`user guide <../docs/user-guide>` explains the format under "OSC & TouchOSC".

### Example: a USB sensor board

Many small boards print their readings as lines of text over USB. This script passes the
last number
of each line to one uniform:

```{literalinclude} ../docs/examples/usb_to_osc.py
:language: python
:start-at: import re
```

And an effect that shows the value:

```{literalinclude} ../docs/examples/level_meter.fx
:language: cpp
```

1. Start the effect on the piece.
2. Find the piece's address in the app, under **Device information**.
3. Install the serial library: `python3 -m pip install pyserial`.
4. Run [the
   script](https://github.com/fughilli/splanc/blob/main/docs/examples/usb_to_osc.py) with
   your port, the piece's address and the uniform's name:
   `python3 usb_to_osc.py /dev/ttyACM0 192.168.1.42 level`

No board at hand? Use `-` as the port and type numbers between 0 and 1.

```{note}
An automated test runs this script, types numbers into it and checks the messages it sends. We
haven't run it with a USB board and a real piece.
```

### Good to know

- The values must fit the uniform's range. Scale them in the script if needed.
- OSC messages can get lost. Send the value again from time to time, even when it doesn't
  change.
- Anyone on the same network can send OSC to your pieces.
- For keyboards, game controllers or MIDI devices, use a library that reads them on the
  computer and
  keep the `osc` function. For MIDI, you can also connect the controller to the app.
