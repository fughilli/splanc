"""Console steps after a flash (the workshop sets, docs/design/ota.md "Workshop USB flash").

ota_flash's launcher runs esptool, then this with the same arguments: it takes --port
(or -p) from them, opens the board's console with DTR and RTS released (no reset), lets
it boot, and types each --step's command until a line containing its expect text comes
back. Saved settings are untouched: this only does what typing the commands would.

    flash_console.py --step 'OTA DEBUG ON' '[ota] debug mode ON' [esptool args…] --port /dev/cu…
"""

import argparse
import sys
import time

import serial


def port_from(argv):
    for i, a in enumerate(argv):
        if a in ("--port", "-p") and i + 1 < len(argv):
            return argv[i + 1]
        if a.startswith("--port="):
            return a.split("=", 1)[1]
    return None


def wait_for(s, expect, seconds):
    end = time.monotonic() + seconds
    seen = ""
    while time.monotonic() < end:
        chunk = s.read(4096).decode(errors="replace")
        if not chunk:
            continue
        seen = (seen + chunk)[-8192:]
        if expect in seen:
            return True
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", nargs=2, action="append", metavar=("SEND", "EXPECT"), default=[])
    ap.add_argument("--boot-seconds", type=float, default=8.0)
    ap.add_argument("--tries", type=int, default=8)
    args, rest = ap.parse_known_args()
    port = port_from(rest)
    if not port:
        print(
            "flash_console: no --port in the arguments; type the steps on the console yourself:",
            file=sys.stderr,
        )
        for send, _ in args.step:
            print("  " + send, file=sys.stderr)
        return 2
    # The native USB-Serial-JTAG re-enumerates after esptool's reset: wait for the port.
    s = None
    end = time.monotonic() + 15
    while s is None:
        try:
            s = serial.Serial()
            s.port, s.baudrate, s.timeout = port, 115200, 0.2
            s.dtr = False
            s.rts = False
            s.open()
        except serial.SerialException:
            s = None
            if time.monotonic() > end:
                print("flash_console: %s did not come back after the flash" % port, file=sys.stderr)
                return 1
            time.sleep(0.25)
    print("flash_console: waiting for the board to boot…")
    wait_for(s, "\x00never\x00", args.boot_seconds)
    for send, expect in args.step:
        for attempt in range(1, args.tries + 1):
            print("flash_console: %s%s" % (send, "" if attempt == 1 else " (try %d)" % attempt))
            s.write((send + "\r\n").encode())
            if wait_for(s, expect, 4.0):
                print("flash_console: confirmed: %s" % expect)
                break
        else:
            print(
                "flash_console: the board never confirmed %r (expected %r)" % (send, expect),
                file=sys.stderr,
            )
            return 1
    s.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
