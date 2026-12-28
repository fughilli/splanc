#!/usr/bin/env python3
"""Rig-side probe for the LED-freeze regression (runs in the reservation, reads
/dev/ttyACM0). Prove the render loop keeps producing frames while the serial
console is NOT drained — the condition that froze the old blocking logger.

Read [fx] t=/frame= for a baseline, stop reading for GAP seconds (fills the host
buffer + device FIFO -> backpressure), then flush and read the LIVE frame. If t
advanced ~GAP and the ring dropped lines (proving the serial WAS backpressured),
render never stalled. Exits 0 on PASS, 1 on FAIL. Shipped + run by
//pi/hitl/harness:led_freeze.

`[fx] t=` lines are deferred-log records: deflog_live (shipped beside this file by
Reservation.scp_to, with tools/logstrings.py) decodes them, asking the board for the
strings. Without it the console is read raw and no [fx] line ever matches.
"""
import re
import sys
import time

import serial

try:
    from deflog_live import Reader
except ImportError:  # the probe still runs; [fx] records just won't decode
    Reader = None

GAP = 40
fx = re.compile(r"\[fx\] t=([\d.]+) frame=(\d+)")


class Lines:
    """The console's decoded lines (deferred-log records rendered)."""

    def __init__(self, p):
        self.p = p
        self.pending = []
        if Reader is not None:
            self.r = Reader(lambda b: (p.write(b), p.flush()))
        else:
            self.r = None
            self.buf = b""

    def readline(self):
        """One line (no newline), or "" after the port's read timeout with none."""
        if self.pending:
            return self.pending.pop(0)
        chunk = self.p.read(4096)
        if self.r is None:
            self.buf += chunk
            if b"\n" not in self.buf:
                return ""
            line, self.buf = self.buf.split(b"\n", 1)
            return line.decode("utf-8", "replace")
        self.pending = [t for _, t in self.r.feed(chunk)]
        return self.pending.pop(0) if self.pending else ""

    def flush_input(self):
        self.p.reset_input_buffer()
        self.pending = []
        if self.r is None:
            self.buf = b""
        else:
            self.r.drop()


def read_window(p, secs):
    end = time.time() + secs
    tmax = fmax = 0.0
    frames = []
    while time.time() < end:
        m = fx.search(p.readline())
        if m:
            tmax = max(tmax, float(m.group(1)))
            fv = int(m.group(2))
            fmax = max(fmax, fv)
            frames.append(fv)
    return tmax, int(fmax), frames


def main():
    # Open WITHOUT toggling DTR/RTS: a bare open resets the C6, which on a
    # freshly-flashed board can bounce it into the USB-download strap race and
    # kill the app (no [fx]). dtr/rts set before open() hold the lines steady.
    p = serial.Serial()
    p.port = "/dev/ttyACM0"
    p.baudrate = 115200
    p.timeout = 0.2
    p.dtr = False
    p.rts = False
    p.open()
    lines = Lines(p)

    # Wait for the render loop to be producing frames (tolerate a just-flashed
    # board still settling / a reset from a prior monitor), up to ~25s.
    t1 = f1 = 0
    deadline = time.time() + 25
    while time.time() < deadline:
        lines.flush_input()
        t1, f1, _ = read_window(lines, 4)
        if f1 > 0:
            break
    print(f"BEFORE gap:  t={t1:.2f}s frame={f1}", flush=True)
    if f1 == 0:
        print("FAIL — no [fx] frames before the gap (render not running / no serial)", flush=True)
        return 1

    print(f"... NOT reading serial for {GAP}s (backpressure) ...", flush=True)
    time.sleep(GAP)

    lines.flush_input()
    t2, f2, frames = read_window(lines, 8)
    print(f"AFTER {GAP}s gap: t={t2:.2f}s frame={f2}", flush=True)

    dt = t2 - t1
    jumps = sum(1 for a, b in zip(frames, frames[1:]) if b - a > 3)
    print(
        f"render advance: dt={dt:.1f}s (expect ~{GAP}); dropped-log jumps during stall: {jumps}",
        flush=True,
    )
    # PASS requires render to have advanced through the gap AND evidence the ring
    # actually overflowed (dropped lines) so the stall was a real backpressure.
    ok = dt > GAP * 0.8 and jumps >= 1
    print(
        (
            "PASS — render kept running through the serial stall"
            if ok
            else "FAIL — render stalled while serial was backpressured"
        ),
        flush=True,
    )
    p.close()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
