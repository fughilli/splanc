"""Send one line to a DUT's USB console and read the answer: the one place that knows how.

The firmware's console collects characters until a line end and then acts on the whole line
(netstack_transport.cpp). Characters already waiting there glue themselves to the next
command: `abckiosk off` matches nothing, the lamp says nothing, and the test sees a lamp that
ignored it. The likely source is the port itself: a fresh tty has echo on, and `stty` can only
turn it off by opening the port first, so the lamp's own log can be sent straight back to it,
cut off mid-line. Measured on a C6: 20 of 20 commands lost after an echoing reader, 5 of 5
after three characters without a line end.

So: echo off first, and every write starts with a line end. It finishes whatever is waiting;
an empty line does nothing.

Pure string building, so the simulator backend (pyrite_backend._tty) reads the same commands."""

from __future__ import annotations

import shlex

TTY = "/dev/ttyACM0"


def raw_cmd(tty: str = TTY) -> str:
    """Raw mode, echo off."""
    return f"stty -F {tty} raw -echo 115200 2>/dev/null"


def write_cmd(line: str | None, tty: str = TTY) -> str:
    """Write `line` on a line of its own; None writes only a line end (wakes the CDC TX)."""
    if line is None:
        return f"printf '\\n' > {tty}"
    return f"printf '\\n%s\\n' {shlex.quote(line)} > {tty}"


def window_cmd(
    seconds: float,
    line: str | None = None,
    lead: float = 0.5,
    pidfile: str | None = None,
    write_timeout: float | None = None,
) -> str:
    """Read the console for `seconds`, writing `line` `lead` s after the reader attached.
    `pidfile` gets the reader's pid; `write_timeout` bounds a write that may block."""
    write = write_cmd(line)
    if write_timeout is not None:
        write = f"timeout {write_timeout:g} sh -c {shlex.quote(write)}"
    mark = f"echo $! > {pidfile}; " if pidfile else ""
    return f"{raw_cmd()}; timeout {seconds:g} cat {TTY} & {mark}sleep {lead:g}; {write}; wait"
