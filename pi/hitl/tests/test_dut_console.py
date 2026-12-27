"""dut_console: a command gets through whatever is already waiting in the lamp's line buffer."""

import os
import pty
import re
import subprocess
import sys

import dut_console
import pytest


def _lines(data: bytes) -> list[bytes]:
    """What the firmware's console acts on: every non-empty line."""
    return [x for x in re.split(rb"[\r\n]", data) if x]


def _written(cmd: str) -> bytes:
    return subprocess.run(["sh", "-c", cmd], capture_output=True, check=True).stdout


@pytest.mark.parametrize("line", ["kiosk off", "PROV net pass word", "it's $HOME `x` %s \\n"])
def test_the_command_is_a_line_of_its_own_after_leftovers(line):
    sent = _written(dut_console.write_cmd(line, "/dev/stdout"))
    assert _lines(b"[ft] r84:119" + sent) == [b"[ft] r84:119", line.encode()]
    assert _lines(sent) == [line.encode()]


def test_no_line_writes_only_a_line_end():
    assert _written(dut_console.write_cmd(None, "/dev/stdout")) == b"\n"


def test_raw_cmd_turns_echo_off():
    master, slave = pty.openpty()
    try:
        cmd = dut_console.raw_cmd(os.ttyname(slave))
        if sys.platform == "darwin":  # the rigs' GNU stty names the port with -F, BSD's with -f
            cmd = cmd.replace("stty -F ", "stty -f ")
        subprocess.run(["sh", "-c", cmd], check=True)
        os.write(master, b"log")
        os.set_blocking(master, False)
        with pytest.raises(BlockingIOError):  # nothing sent back
            os.read(master, 16)
    finally:
        os.close(master)
        os.close(slave)


def test_window_reads_before_it_writes():
    cmd = dut_console.window_cmd(6, "kiosk off", lead=2, pidfile="/tmp/x.pid")
    order = [
        cmd.index(x)
        for x in ("stty", "cat /dev", "echo $! > /tmp/x.pid", "sleep 2", "printf", "wait")
    ]
    assert order == sorted(order)
