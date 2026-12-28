#!/usr/bin/env python3
"""Send the numbers a USB device prints to a Splanc effect, over the network.

Many boards show up on a computer as a serial port and print one reading per line. This
script takes the last number of each line and sends it to one uniform of the running effect.

    python3 -m pip install pyserial
    python3 usb_to_osc.py /dev/ttyACM0 192.168.1.42 level

Use "-" as the port to type numbers yourself.
"""

import re
import socket
import struct
import sys

OSC_PORT = 9000


def pad(b: bytes) -> bytes:
    return b + b"\0" * (4 - len(b) % 4)


def osc(name: str, value: float) -> bytes:
    return pad(b"/" + name.encode()) + pad(b",f") + struct.pack(">f", value)


def lines(port: str):
    if port == "-":
        yield from sys.stdin
        return
    import serial  # pyserial

    with serial.Serial(port, 115200, timeout=None) as s:
        while True:
            yield s.readline().decode("ascii", "replace")


def main() -> None:
    port, lamp, uniform = sys.argv[1:4]
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    for line in lines(port):
        numbers = re.findall(r"-?\d+(?:\.\d+)?", line)
        if numbers:
            udp.sendto(osc(uniform, float(numbers[-1])), (lamp, OSC_PORT))


if __name__ == "__main__":
    main()
