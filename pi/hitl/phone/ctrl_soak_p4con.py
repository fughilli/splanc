#!/usr/bin/env python3
"""On rig-5: stream the P4 boards' consoles (epoch-stamped, label-prefixed) to stdout,
and write any line appended to /tmp/ctrlsoak-p4/cmd-<label> to that board's console.
usage: p4con.py label=/dev/serial/by-id/...  [...]   (stops when stdin closes / SIGTERM)

The P4 console is text by default; deferred-log records, if a board sends them, are
decoded by deflog_live when it sits beside this file (with tools/logstrings.py)."""
import os
import sys
import threading
import time

import serial

try:
    from deflog_live import Reader
except ImportError:  # read raw
    Reader = None

boards = dict(a.split("=", 1) for a in sys.argv[1:])
lock = threading.Lock()


def out(label, line):
    with lock:
        sys.stdout.write(f"{time.time():.3f} {label} {line}\n")
        sys.stdout.flush()


def run(label, path):
    s = serial.Serial()
    s.port, s.baudrate, s.timeout = path, 115200, 0.2
    s.dtr = False
    s.rts = False  # asks for no reset; the CH343 still resets the P4 on open
    s.open()
    cmdf = f"/tmp/ctrlsoak-p4/cmd-{label}"
    open(cmdf, "a").close()
    off = os.path.getsize(cmdf)
    buf = b""
    wlock = threading.Lock()

    def send(b):
        with wlock:
            s.write(b)

    rd = Reader(send) if Reader is not None else None
    while True:
        d = s.read(4096)
        if rd is not None:
            for _t, ln in rd.feed(d):
                out(label, ln)
        elif d:
            buf += d
            *lines, buf = buf.split(b"\n")
            for ln in lines:
                out(label, ln.decode("utf-8", "replace").rstrip("\r"))
        sz = os.path.getsize(cmdf)
        if sz > off:
            with open(cmdf, "rb") as f:
                f.seek(off)
                new = f.read()
            off = sz
            for c in new.splitlines():
                if c.strip():
                    # A leading newline: the first byte after the port opens arrives garbled
                    # (the CH343's reset on open), and a "\xffMESH LEAVE" is not a command.
                    send(b"\n" + c.strip() + b"\n")
                    out(label, "[soak] > " + c.decode())


for label, path in boards.items():
    threading.Thread(target=run, args=(label, path), daemon=True).start()
try:
    sys.stdin.read()
finally:
    pass
