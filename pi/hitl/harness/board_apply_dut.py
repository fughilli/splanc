#!/usr/bin/env python3
"""DUT side of the `board_apply_gate` HITL (board_apply_core.py has the why): runs in the
reservation container. Full-erase flash of a loader-layout bundle, `BOARD <board>` while
the fresh install is on probation, one USB port reset (esptool's hard reset: RTS), then
watch whether the install survives and proves healthy. Prints the serial log with
`=== <PHASE>` markers for board_apply_core.verdict; always exits 0 (the verdict is the
host's). Finally puts the unit's own board setting back (/run/hitl/dut/board-<unit>, or
`default`), so a later test sees the DUT as the rig configures it.

Usage: board_apply_dut.py BUNDLE --port PORT [--board xiao-c6]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import time

import serial


def out(s: str) -> None:
    sys.stdout.write(s)
    sys.stdout.flush()


class Console:
    """The DUT's USB-Serial-JTAG console. Opens without touching DTR/RTS (no reset) and
    reopens after a re-enumeration (a chip reset drops the port for a moment)."""

    def __init__(self, port: str) -> None:
        self.port = port
        self.ser: serial.Serial | None = None
        self.buf = ""

    def _open(self) -> bool:
        if self.ser is not None:
            return True
        try:
            # RTS before DTR: on the USB-Serial-JTAG, DTR low while RTS is high resets
            # the chip, and pyserial clears DTR first when both are cleared at open. So
            # open with only RTS cleared (DTR high alone does nothing outside a reset),
            # then drop DTR: no reset, and the test's only one is hard_reset()'s.
            s = serial.Serial()
            s.port, s.baudrate, s.timeout = self.port, 115200, 0.2
            s.rts = False
            s.open()
            s.dtr = False
            self.ser = s
            return True
        except Exception:  # noqa: BLE001 - the port is mid re-enumeration
            time.sleep(0.2)
            return False

    def _drop(self) -> None:
        try:
            if self.ser is not None:
                self.ser.close()
        except Exception:  # noqa: BLE001
            pass
        self.ser = None

    def pump(self, seconds: float, until: str | None = None, send: str | None = None) -> str:
        """Read (echoing) for up to `seconds`; stop early once `until` appears in what
        this call read. `send` is written once a second meanwhile."""
        end, got, last = time.time() + seconds, "", 0.0
        while time.time() < end:
            if not self._open():
                continue
            try:
                if send and time.time() - last >= 1.0:
                    self.ser.write(send.encode() + b"\n")
                    last = time.time()
                chunk = self.ser.read(4096)
            except Exception:  # noqa: BLE001 - the chip reset under us
                self._drop()
                continue
            if chunk:
                t = chunk.decode("utf-8", "replace")
                out(t)
                got += t
                if until and until in got:
                    break
        self.buf += got
        return got

    def hard_reset(self) -> None:
        """esptool's USB-Serial-JTAG hard reset (RTS pulse): reset reason USB, which the
        loader counts like a power loss."""
        for _ in range(25):
            if self._open():
                try:
                    self.ser.dtr = False
                    self.ser.rts = True
                    time.sleep(0.1)
                    self.ser.rts = False
                    return
                except Exception:  # noqa: BLE001
                    self._drop()
        out("\n[board-apply] WARNING: could not pulse RTS (port never reopened)\n")


def flash(bundle: str, port: str) -> int:
    d = tempfile.mkdtemp(prefix="board-apply-")
    with tarfile.open(bundle) as t:
        t.extractall(d)  # noqa: S202 - our own build output
    m = json.load(open(os.path.join(d, "flash.json")))
    cmd = [
        "esptool",
        "--chip",
        m["chip"],
        "--port",
        port,
        "--baud",
        "460800",
        "--before",
        "usb_reset",
        "--after",
        "hard_reset",
        "write_flash",
        "--flash_mode",
        m.get("flash_mode", "keep"),
        "--flash_freq",
        m.get("flash_freq", "keep"),
        "--flash_size",
        m.get("flash_size", "keep"),
        "--erase-all",
    ]
    for img in m["images"]:
        cmd += [img["offset"], os.path.join(d, img["file"])]
    out("+ " + " ".join(cmd) + "\n")
    return subprocess.call(cmd, stdout=sys.stdout, stderr=subprocess.STDOUT)


def unit_board() -> str:
    unit = os.environ.get("HITL_UNIT", "").strip()
    try:
        return open(f"/run/hitl/dut/board-{unit}").read().strip() or "default"
    except OSError:
        return "default"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("--port", required=True)
    ap.add_argument("--board", default="xiao-c6")
    a = ap.parse_args()
    rc = flash(a.bundle, a.port)
    out(f"\n=== FLASHED rc={rc}\n")
    if rc:
        return 0
    con = Console(a.port)
    # The fresh install's first boot, on probation (loader -> app).
    con.pump(25.0, until="[sched] boot:")
    out("\n=== BOARD SENT\n")
    con.pump(15.0, until=f"[board] {a.board}", send=f"BOARD {a.board}")
    con.pump(3.0)  # what follows the answer: a restart here is the bug
    out("\n=== PORT RESET\n")
    con.hard_reset()
    # Loader retry -> app -> healthy after 20 s (or the loader's recovery).
    con.pump(60.0, until="marked valid")
    con.pump(2.0)
    out("\n=== WATCH END\n")
    want = unit_board()
    con.pump(10.0, until="[board] ", send=f"BOARD {want}")
    out(f"\n=== RESTORED board={want}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
