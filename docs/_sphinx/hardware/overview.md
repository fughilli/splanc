# Connecting hardware

This page helps you choose how to connect a sensor, a button or any other device to a piece.

```{mermaid}
flowchart TD
    q{"What do you have?"}
    q -- "I2C module<br/>(Qwiic, STEMMA QT)" --> i2c["Plug it into the<br/>sensor connector"]
    q -- "Button or touch board<br/>with an on/off output" --> pin["Wire it to a free pin"]
    q -- "Vive tracker" --> vive["USB port of<br/>an ESP32-P4"]
    q -- "Any other USB device" --> pc["Plug it into a computer"]
    i2c --> drv["Driver on the piece"]
    pin --> drv
    vive --> fw["Built into the firmware"]
    pc -- "network (OSC)" --> uni["Values in your effect"]
    drv --> uni
    fw --> uni
```

## What you need

| Connection                                              | Works on           | Status                                                              |
| ------------------------------------------------------- | ------------------ | ------------------------------------------------------------------- |
| I2C and Qwiic modules, with a driver                    | ESP32-C6, ESP32-P4 | Released: firmware 1.19.5                                           |
| Motion sensor (MPU-6050 family), without a driver       | ESP32-C6, ESP32-P4 | Released: firmware 1.19.5                                           |
| Clock chip (DS3231, PCF8563, RV-3028), without a driver | ESP32-C6           | Released: firmware 1.19.5                                           |
| Button or touch board on a pin, with a driver           | ESP32-C6, ESP32-P4 | Released: firmware 1.19.5                                           |
| Vive Tracker 3.0 over USB                               | ESP32-P4           | Released: firmware 1.19.5                                           |
| Values from a computer or phone (OSC)                   | All                | Released: firmware 1.19.5                                           |
| Other USB devices plugged into the piece                |                    | Not built ([#1998](https://github.com/fughilli/splanc/issues/1998)) |

## Pins

| Signal             | ESP32-C6 (SuperMini and similar)                                                           | ESP32-P4 (Waveshare ESP32-P4-WIFI6)        |
| ------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Sensor data (SDA)  | GPIO 6                                                                                     | GPIO 7                                     |
| Sensor clock (SCL) | GPIO 7                                                                                     | GPIO 8                                     |
| Free for drivers   | Any pin that isn't used by LEDs, the sensor bus, USB (12, 13) or flash (18, 19, 24 and up) | 2 to 5, 20 to 23, 26, 27, 32, 33, 46 to 48 |

On an ESP32-C6, also avoid pins 4, 5, 8, 9 and 15. The chip reads them when it starts, and a
connected module can stop it from starting correctly.

These boards don't have a Qwiic socket. Use a Qwiic cable with loose ends and connect the four
wires: ground, 3.3 V, SDA and SCL.

## Power

- **Sensors get 3.3 V.** The pins of both chips are made for 3.3 V. A module that puts 5 V on
  SDA, SCL or another pin can damage the controller.
- **LEDs get their own supply.** Don't power a strip from the controller board. Connect the
  grounds of the supply, the strip and the controller.
- **Add up the current** of everything on the 3.3 V pin, and compare it with what your
  controller
  board can deliver. Its data sheet has the number.
- **Unplug the power before you change wires.** A plugged-in Qwiic module may be swapped
  while the
  piece runs, if its driver handles that. Ours does.

## Next steps

- {doc}`qwiic`: connect an I2C module and see its first value.
- {doc}`usb`: what works over USB today.
- {doc}`../docs/guides/vive-tracker-lamp`: a piece that knows where it is.
- {doc}`../drivers/engine`: how drivers work.
