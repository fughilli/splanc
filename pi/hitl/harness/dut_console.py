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

In a test use `Reservation.console(line, expect)`: it writes the line and nothing else, reads the
answer from the rig's own recording (serial_capture), and raises NoAnswer unless the lamp itself
confirms. Never open the port to read it while the recorder runs: two readers split the bytes and
one of them fails, which looks like a lamp that did nothing (#2057's memory test, a key-frame test).

Pure string building, so the simulator backend (pyrite_backend._tty) reads the same commands."""

from __future__ import annotations

import re
import shlex
from typing import NamedTuple

TTY = "/dev/ttyACM0"


def raw_cmd(tty: str = TTY) -> str:
    """Raw mode, echo off."""
    return f"stty -F {tty} raw -echo 115200 2>/dev/null"


def write_cmd(line: str | None, tty: str = TTY) -> str:
    """Write `line` on a line of its own; None writes only a line end (wakes the CDC TX)."""
    if line is None:
        return f"printf '\\n' > {tty}"
    return f"printf '\\n%s\\n' {shlex.quote(line)} > {tty}"


def bounded_cmd(cmd: str, seconds: float) -> str:
    """`cmd` under sh, stopped after `seconds`. A Mac rig has no timeout(1); every rig has python3."""
    run = (
        "import subprocess as s,sys;_,c,t=sys.argv;"
        "sys.exit(s.run(['sh','-c',c],timeout=float(t)).returncode)"
    )
    q = shlex.quote(cmd)
    return (
        f"if command -v timeout >/dev/null 2>&1; then timeout {seconds:g} sh -c {q}; "
        f"else python3 -c {shlex.quote(run)} {q} {seconds:g}; fi"
    )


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


# A released C6 waits in its ROM loader (dut_park) until a flash or a reset starts the app.
SILENT = "(nothing at all: was the board flashed or restarted in this reservation?)"


class NoAnswer(RuntimeError):
    """The lamp did not confirm a console command. Left alone it ends the test as failed."""


class Answer(NamedTuple):
    line: str  # the first line that matched, with the recorder's time stamp
    since: int  # where the recording stood when the command went out (for console_wait)


LIVE, SIZE = "@@@HITL-REC live", "@@@HITL-REC size "


def dut_tty(dut: int = 0) -> str:
    """The DUT's port as the reservation's shell names it (a P4's is not ttyACM0)."""
    if dut:
        return f'"${{HITL_TTY_{dut}:?no such DUT}}"'
    return '"${HITL_TTY:-${HITL_ESP_PORT:-/dev/ttyACM0}}"'


def recording_cmd(rec_dir: str, dut: int = 0, since: int | None = None) -> str:
    """Whether the recorder runs, how long its log is and, with `since`, the log from there."""
    log = shlex.quote(f"{rec_dir}/dut{dut}.log")
    pid = shlex.quote(f"{rec_dir}/pid")
    cmd = f'kill -0 "$(cat {pid})" 2>/dev/null && echo "{LIVE}"; '
    cmd += f'n=$(wc -c < {log}) || exit 3; echo "{SIZE}"$n'
    return cmd if since is None else cmd + f"; tail -c +{since + 1} {log}"


def parse_recording(out: str) -> tuple[bool, int, list[str]]:
    """(recorder running, log size, lines) of recording_cmd's output."""
    head, _, rest = out.partition(SIZE)
    size, _, text = rest.partition("\n")
    if not size.strip().isdigit():
        raise NoAnswer(f"the rig's serial recording can't be read: {out[-300:]!r}")
    return LIVE in head, int(size), text.splitlines()


def first_match(lines: list[str], expect: str) -> str | None:
    return next((x for x in lines if re.search(expect, x)), None)
