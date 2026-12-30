"""hitl-monitor (the rig toolbox's serial reader, nix/container.nix) says when it can't
open its port instead of retrying in silence (#2135: a dead tty node looked exactly like
a silent board). Runs the toolbox's own script against a missing port, a pty, and a
failing esptool reset."""

import os
import pty
import re
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - offline: fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        if (base / relpath).is_file():
            return base / relpath
    return None


def _monitor_script(tmp_path):
    src = _repo_file("pi/hitl/nix/container.nix").read_text()
    m = re.search(r'destination = "/bin/hitl-monitor";\n\s*text = \'\'\n(.*?)\n\s*\'\';', src, re.S)
    assert m, "hitl-monitor block not found in container.nix"
    body = textwrap.dedent(m.group(1))
    assert body.startswith("#!${pyEnv}/bin/python3\n")
    path = tmp_path / "hitl-monitor"
    path.write_text(body.split("\n", 1)[1])
    return path


def _env(extra=None):
    # The child needs this test's pyserial: hand it our import path.
    e = dict(os.environ, PYTHONPATH=os.pathsep.join(p for p in sys.path if p))
    e.pop("HITL_TTY", None)
    e.update(extra or {})
    return e


def _run(script, *args, env=None, timeout=20):
    return subprocess.run(
        [sys.executable, str(script), *args],
        capture_output=True,
        text=True,
        env=_env(env),
        timeout=timeout,
    )


def test_missing_port_is_reported_once_and_at_the_end(tmp_path):
    script = _monitor_script(tmp_path)
    port = str(tmp_path / "ttyACM6")
    r = _run(script, "--port", port, "--seconds", "1")
    lines = r.stderr.splitlines()
    cannot = [ln for ln in lines if ln.startswith("hitl-monitor: cannot open %s (" % port)]
    assert len(cannot) == 1, r.stderr  # each distinct error once, not every 0.1 s
    assert "No such file" in cannot[0] or "could not open" in cannot[0], cannot
    assert lines[-1].startswith("hitl-monitor: never opened %s in" % port), r.stderr
    assert r.stdout == ""


def test_open_port_reads_quietly(tmp_path):
    script = _monitor_script(tmp_path)
    master, slave = pty.openpty()
    try:
        p = subprocess.Popen(
            [sys.executable, str(script), "--port", os.ttyname(slave), "--seconds", "3"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=_env(),
        )
        time.sleep(1.0)  # let it open; the line below is then read, whatever the load
        os.write(master, b"[boot] reset_reason=1\r\n")
        out, err = p.communicate(timeout=20)
    finally:
        os.close(master)
        os.close(slave)
    assert "[boot] reset_reason=1" in out
    assert err == "", err


def test_failed_reset_is_reported(tmp_path):
    script = _monitor_script(tmp_path)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "esptool"
    fake.write_text(
        "#!/bin/sh\necho 'A fatal error occurred: Could not open /dev/ttyACM6'\nexit 2\n"
    )
    fake.chmod(0o755)
    port = str(tmp_path / "ttyACM6")
    r = _run(
        script,
        "--port",
        port,
        "--reset",
        "--seconds",
        "0.3",
        env={"PATH": str(bin_dir) + os.pathsep + os.environ.get("PATH", "")},
    )
    assert re.search(
        r"hitl-monitor: reset of .* failed \(esptool exit 2\): .*Could not open", r.stderr
    ), r.stderr


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-v"]))
