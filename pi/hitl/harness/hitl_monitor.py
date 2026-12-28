"""hitl-monitor: read a reserved DUT's serial console (the C6's native USB-Serial-JTAG).

Reopens on a disconnect (a chip reset re-enumerates the device), so it catches the boot
log that follows a reset. --reset issues esptool's native-USB reset first. The player's
deferred-log records (binary frames) come out as text: the strings come from the board
(LOG ID / LOGSTR on the port, deflog_live.py) and are cached per build in
/tmp/hitl-deflog. --raw prints the bytes as they came.

ONE source for both copies, like hitl_flash.py: the rig image's /bin/hitl-monitor
(pi/hitl/nix/container.nix) and the harness's, which hitl_client ships into every
reservation with the decoder beside it (harness/toolbox.py), so decoding needs no rig
image update. Runs in the reservation container: stdlib + pyserial only.
"""

import argparse
import os
import re
import subprocess
import sys
import time

# Filled in by container.nix (replaceStrings); the harness copy has the decoder beside it.
DEFLOG_DIR = "@deflogDir@"
CACHE_DIR = "/tmp/hitl-deflog"


# --before from the DUT's catalog identity, never esptool's auto-detection: see
# hitl_flash.py (kept in step with esptool_reset.py by tests/test_esptool_reset.py).
def esptool_before(dut):
    suf = "" if str(dut) == "0" else "_" + str(dut)
    explicit = os.environ.get("HITL_ESPTOOL_BEFORE" + suf, "").strip()
    if explicit:
        return explicit.lower().replace("-", "_")
    if os.environ.get("HITL_UNIT_TYPE", "").strip() in ("esp32c6", "esp32c3"):
        return "usb_reset"
    if re.match(
        r"^[0-9A-Fa-f]{2}([:-]?[0-9A-Fa-f]{2}){5}$",
        os.environ.get("HITL_ADAPTER_SERIAL" + suf, "").strip(),
    ):
        return "usb_reset"
    return "default_reset"


def make_reader(port_write, raw=False):
    """The console's decoder (deflog_live.Reader). None only without deflog_live: the
    bytes then go out as they came (and stderr says why)."""
    if raw:
        return None
    try:
        for d in (DEFLOG_DIR, os.path.dirname(os.path.abspath(__file__))):
            if d and not d.startswith("@") and d not in sys.path:
                sys.path.insert(0, d)
        import deflog_live

        os.makedirs(CACHE_DIR, exist_ok=True)
        rd = deflog_live.Reader(port_write, cache_dir=CACHE_DIR)
        if rd.decoding:
            return rd
        why = rd.error
    except Exception as e:  # noqa: BLE001 — raw bytes still flow
        why = "%s: %s" % (type(e).__name__, e)
    sys.stderr.write("hitl-monitor: records not decoded (%s)\n" % why)
    return None


def monitor(port, baud, seconds, raw=False, out=None):
    import serial

    out = out or sys.stdout.buffer
    deadline = time.time() + seconds if seconds > 0 else None
    ser = None

    def port_write(b):
        if ser is not None:
            ser.write(b)

    def say(data):
        if data:
            out.write(data)
            out.flush()

    def text(pieces):
        return "".join(s for _, s in pieces).encode("utf-8", "replace")

    rd = make_reader(port_write, raw)
    try:
        # Past --seconds, up to 1.5 s more while records wait on a string answer.
        while (
            deadline is None
            or time.time() < deadline
            or (rd is not None and rd.waiting and time.time() < deadline + 1.5)
        ):
            if ser is None:
                try:
                    ser = serial.Serial(port, baud, timeout=0.2)
                    ser.dtr = False
                    ser.rts = False
                except Exception:
                    time.sleep(0.1)
                    continue
            try:
                chunk = ser.read(4096)
            except Exception:
                try:
                    ser.close()
                except Exception:
                    pass
                ser = None
                time.sleep(0.1)
                if rd is not None:
                    say(text(rd.pieces_lost()))
                continue
            say(chunk if rd is None else text(rd.pieces(chunk)))
    except KeyboardInterrupt:
        pass
    finally:
        if rd is not None:
            say(text(rd.pieces_lost()))
        if ser is not None:
            ser.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--dut", default="0", help="reserved DUT index (0,1,...); resolves --port from HITL_TTY[_N]"
    )
    ap.add_argument("--port", default=None, help="serial port (overrides --dut)")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--seconds", type=float, default=0.0, help="0 = until interrupted")
    ap.add_argument(
        "--reset", action="store_true", help="esptool hard-reset first (catch boot logs)"
    )
    ap.add_argument(
        "--raw", action="store_true", help="the console's bytes as they came (no record decoding)"
    )
    a = ap.parse_args()
    if a.port is None:
        suf = "" if str(a.dut) == "0" else "_" + str(a.dut)
        a.port = os.environ.get(
            "HITL_TTY" + suf, "/dev/ttyACM" + ("0" if suf == "" else str(a.dut))
        )
    if a.reset:
        # esptool knows the native USB-Serial-JTAG reset sequence; a bare RTS
        # pulse does NOT reset a native-USB C6. Say which reset (see above).
        subprocess.run(
            ["esptool", "--port", a.port, "--before", esptool_before(a.dut)]
            + ["--after", "hard_reset", "run"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    monitor(a.port, a.baud, a.seconds, a.raw)


if __name__ == "__main__":
    main()
