"""Serial console bridge for the mesh spike — runs INSIDE a rig reservation container.

stdin lines -> the DUT's USB-serial console; every console line -> stdout, prefixed with
the container's monotonic ms ("<ms> <line>"), or with --abs the host's CLOCK_MONOTONIC in
µs (shared by every reservation container on a rig, so lines from several DUTs compare;
reads return at the first byte, so the stamp is the line's arrival, not a buffer flush).
Opens the port WITHOUT resetting the C6 (RTS dropped before DTR, as serial_capture.py
does), so a DUT keeps its link and its running effect. Exits on stdin EOF or after --seconds;
with --eof-rc N a stdin EOF exits N, so a rig-side restart loop can tell "our end closed"
from "the port went away" and stop (hitl_safe_start.Console).

<<<<<<< HEAD
    python3 mesh_serial_bridge.py [--port /dev/ttyACM0] [--seconds 900] [--eof-rc 3]
=======
Deferred-log records (the firmware's `Log().printf` lines, binary on the wire) come out
as their text: deflog_live (shipped beside this file by Reservation.scp_to, with
tools/logstrings.py) renders them, asking the board for strings (LOG ID / LOGSTR, written
between the stdin lines). A line is stamped with its bytes' arrival, even when it waited
for a string. --raw (or no decoder) forwards the console's bytes as they are.

    python3 mesh_serial_bridge.py [--port /dev/ttyACM0] [--seconds 900] [--raw]
>>>>>>> facb75a41 (hitl + tools: every console reader decodes deferred log records; one text-mode smoke test)
"""

from __future__ import annotations

import argparse
import sys
import threading
import time

import serial  # pyserial (present in every reservation container: hitl-monitor uses it)

try:
    from deflog_live import Reader
except ImportError:
    Reader = None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="/dev/ttyACM0")
    ap.add_argument("--seconds", type=float, default=900.0)
    ap.add_argument("--abs", action="store_true", help="host-monotonic µs stamps")
<<<<<<< HEAD
    ap.add_argument("--eof-rc", type=int, default=0, help="exit status after stdin EOF")
=======
    ap.add_argument("--raw", action="store_true", help="don't decode deferred-log records")
>>>>>>> facb75a41 (hitl + tools: every console reader decodes deferred log records; one text-mode smoke test)
    a = ap.parse_args()
    # Linux cdc-acm raises DTR+RTS together on open, which leaves the C6 running; then drop
    # RTS FIRST, then DTR (serial_capture.py): the other order passes through EN low = reset.
    s = None
    for _ in range(50):  # a just-reset C6 re-enumerates: wait for the port (10 s)
        try:
            s = serial.Serial(a.port, 115200, timeout=0.2)
            break
        except (OSError, serial.SerialException) as e:
            print(f"0 #bridge waiting for {a.port}: {e}", flush=True)
            time.sleep(0.2)
    if s is None:
        print("0 #bridge no port", flush=True)
        return 2
    s.rts = False
    s.dtr = False
    t0 = time.monotonic()
    stop = threading.Event()

    def stamp(t: float) -> int:
        if a.abs:
            return int(t * 1_000_000)
        return int((t - t0) * 1000)

    wlock = threading.Lock()

    def send(data: bytes) -> None:
        with wlock:
            s.write(data)
            s.flush()

    dec = None if Reader is None else Reader(send, decode=not a.raw, clock=time.monotonic)
    if dec is None or not dec.decoding:
        why = "no deflog_live" if dec is None else dec.error
        print(f"0 #bridge records not decoded ({why})", flush=True)

    def emit(lines) -> None:
        for t, line in lines:
            print(f"{stamp(t)} {line.rstrip()}", flush=True)

    def reader() -> None:
        buf = b""
        while not stop.is_set():
            try:
                chunk = s.read(max(1, s.in_waiting)) if a.abs else s.read(4096)
            except Exception as e:  # noqa: BLE001 — a re-enumerating port ends the bridge
                if dec is not None:
                    emit(dec.close())
                print(f"{int((time.monotonic() - t0) * 1000)} #bridge read error {e!r}", flush=True)
                stop.set()
                return
            now = time.monotonic()
            if dec is not None:
                emit(dec.feed(chunk, now))
                continue
            if not chunk:
                continue
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                print(f"{stamp(now)} {line.decode('utf-8', 'replace').rstrip()}", flush=True)

    th = threading.Thread(target=reader, daemon=True)
    print("0 #bridge up", flush=True)
    th.start()

    eof = threading.Event()

    def writer() -> None:
        first = b"\n"  # finishes characters already waiting there (dut_console.py)
        for line in sys.stdin:
<<<<<<< HEAD
            s.write(first + line.rstrip("\n").encode() + b"\n")
            first = b""
            s.flush()
        eof.set()
=======
            send(line.rstrip("\n").encode() + b"\n")
>>>>>>> facb75a41 (hitl + tools: every console reader decodes deferred log records; one text-mode smoke test)
        stop.set()

    threading.Thread(target=writer, daemon=True).start()
    while not stop.is_set() and time.monotonic() - t0 < a.seconds:
        time.sleep(0.2)
    stop.set()
    th.join(timeout=1.0)
    if dec is not None:
        emit(dec.close())
    s.close()
    try:
        print(f"{int((time.monotonic() - t0) * 1000)} #bridge down", flush=True)
    except BrokenPipeError:  # our end is gone: nobody to tell
        pass
    return a.eof_rc if eof.is_set() else 0


if __name__ == "__main__":
    sys.exit(main())
