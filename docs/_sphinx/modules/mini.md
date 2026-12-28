# splanc.mini

splanc.mini is a controller board made for interactive pieces. It has two LED outputs, sensors,
a microphone and a Qwiic socket, and it takes its power from USB-C. You don't need a separate
LED supply.

```{mermaid}
flowchart LR
    usb["USB-C power<br/>5 to 20 V"] --> rail["LED supply<br/>5 V or 12 V"]
    rail --> p1["LED output 1"]
    rail --> p2["LED output 2"]
    subgraph board["On the board"]
        mcu["ESP32-C6"]
        imu["Motion"]
        mag["Compass"]
        baro["Air pressure"]
        mic["Microphone"]
    end
    imu --> mcu
    mag --> mcu
    baro --> mcu
    mic --> mcu
    qwiic["Qwiic socket"] <--> mcu
```

## Status

| Part                                     | Status                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| The board                                | First version, tried on the bench. Not for sale                                 |
| Its firmware                             | Not in a release yet                                                            |
| Power, LED outputs, motion sensor, Qwiic | Measured on real boards                                                         |
| Compass and air pressure                 | Checked in simulation; no recorded run on a board                               |
| Microphone and beat                      | The microphone has recorded on a real board; the beat was checked in simulation |

```{warning}
On the first version, the four buttons are wired incorrectly: a fitted button permanently connects its
signal to ground, and the board can't start. The buttons had to be removed. The next version fixes this.
```

## Power

The board asks the USB-C power supply for up to 20 V and makes its own LED voltage from that.

| Supply                  | What the board gets                               |
| ----------------------- | ------------------------------------------------- |
| A plain USB port        | It limits itself to 5 V and 900 mA                |
| A 20 V USB-C power bank | 20 V, up to 3.25 A (measured with one power bank) |

Both LED outputs share one voltage: **5 V or 12 V**. You change it through the agent. The app
shows the voltage, but has no switch for it.

```{warning}
12 V destroys 5 V LED strips. Check **every** connected strip before you switch. The agent asks you to
confirm that all strips are made for 12 V. A new board starts at 5 V, but it **remembers 12 V** when the
power goes off. Switch back to 5 V before you connect a 5 V strip.
```

**Protection:** each output has an electronic fuse that opens at about 2 A, and the firmware
dims the picture to stay below the limits of the fuse and the power supply. It also dims when
the board gets too hot: from 85 °C on, and to black at 100 °C.

**Measured:** 5.05 to 5.08 V and 11.7 to 11.8 V on the LED supply. A string of 50 LEDs ran at
11.79 V. Depending on the load, the board can make a quiet high-pitched sound.

## Connectors

| Connector   | Pins                                            |
| ----------- | ----------------------------------------------- |
| LED outputs | 1: 5 V or 12 V, 2: data (5 V signal), 3: ground |
| Qwiic       | 3.3 V, ground, SDA, SCL. It has its own fuse    |
| USB-C       | Power, flashing and the console                 |

Modules in the Qwiic socket use their own bus, so their addresses can't clash with the parts on
the board. {doc}`splanc.touch <touch>` works there (tested).

## What effects get

All sensors are built into the firmware. They need no {doc}`driver <../drivers/engine>`, so
your one driver stays free for a Qwiic module.

| Sensor       | Uniforms                                                                       |
| ------------ | ------------------------------------------------------------------------------ |
| Motion       | `imu_gravity`, `imu_quat`, `imu_euler`, `imu_gyro`, `imu_shake`, `imu_tap`     |
| Compass      | `imu_heading_valid`. When it is 1, the third part of `imu_euler` is a heading  |
| Air pressure | `baro_alt` (height since the start, in meters), `baro_pressure`                |
| Microphone   | `audio_level`, `audio_peak`, `audio_bands_lo`, `audio_bands_hi`, `audio_onset` |
| Beat         | `audio_beat`, `audio_beat_phase`, `audio_bpm`, `audio_beat_conf`               |

**The compass** learns its calibration while you turn the board in your hands, in at least two
directions. It remembers the result.

**Sound** is not recorded for effects. The board turns it into a few numbers, 100 times per
second.

## Ideas

- {ref}`Magic rocks <recipe-rocks>`: the motion sensor is already on the board.
- {ref}`Light on the beat <recipe-beat>`, in one piece or across a room.
- {ref}`A touch lamp <recipe-touch>`, with splanc.touch in the Qwiic socket.
