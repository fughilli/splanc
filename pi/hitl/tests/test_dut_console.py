"""dut_console: a command gets through whatever is already waiting in the lamp's line buffer."""

import os
import pty
import re
import shutil
import subprocess
import sys
import time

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


@pytest.fixture(params=["timeout", "no timeout"])
def rig_path(request, tmp_path):
    """A rig's PATH, and a Mac rig's, which has no timeout(1)."""
    for name in ("sh", "sleep", "timeout"):
        if name == "timeout" and (request.param != name or not shutil.which(name)):
            continue
        (tmp_path / name).symlink_to(shutil.which(name))
    (tmp_path / "python3").write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
    (tmp_path / "python3").chmod(0o755)
    return {"PATH": str(tmp_path)}


def test_a_bounded_command_runs_with_and_without_timeout(rig_path):
    cmd = dut_console.bounded_cmd(dut_console.write_cmd("it's on", "/dev/stdout") + "; exit 7", 10)
    p = subprocess.run(["/bin/sh", "-c", cmd], capture_output=True, env=rig_path)
    assert (p.returncode, p.stdout) == (7, b"\nit's on\n"), p.stderr


def test_a_bounded_command_ends_at_its_bound(rig_path):
    cmd = dut_console.bounded_cmd("exec sleep 30", 0.5)
    t0 = time.monotonic()
    p = subprocess.run(["/bin/sh", "-c", cmd], capture_output=True, env=rig_path)
    assert p.returncode != 0 and time.monotonic() - t0 < 20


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
