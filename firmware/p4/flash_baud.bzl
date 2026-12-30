"""The baud the P4 boards are flashed at over their USB-UART bridge.

Without it esptool flashes at its default 115200: the P4 player's 2.6 MB app (1.9 MB
compressed) then takes about 3 minutes on the wire. The Waveshare ESP32-P4 boards
carry a WCH CH343 bridge (a USB CDC-ACM device on Linux and macOS, rated to 6 Mbaud),
and the P4's esptool stub follows it to this rate.

Measured on hitl-rig-5 (CH343 + P4 rev 3.2, esptool 5.6, full four-image flash):

    baud       app write   whole flash
    115200     184.5 s     195.2 s  (esptool's default)
    921600      38.8 s      48.4 s
    2000000     27.1 s      36.6 s
    3000000     23.7 s      33.1 s
    4000000     22.5 s      32.0 s  (median of 50 flashes in a row, 50/50 verified)

The write is the wire time plus ~17 s of the stub writing the P4's flash (it answers
each 16 KB block only once it is written), so rates past 4 Mbaud buy little.
`bazel run ... -- -b 921600` still overrides it (a later --baud wins).
"""

P4_FLASH_BAUD = "4000000"
