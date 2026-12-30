"""Offline tests: a stop (SIGTERM) during a flash never cuts the flash off (hitl_client
flash_guard). A P4's bundle flash erases the whole chip first, so a flash stopped part
way leaves no bootable app (#1925 p4-c, 12-28). The "rig" here is sh on this machine with
a fake hitl-flash that writes an image in steps; no hardware."""

from __future__ import annotations

import os
import signal
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest

import hitl_client

HARNESS = os.path.dirname(os.path.abspath(hitl_client.__file__))

# Stands in for `ssh user@host ARGS...`: like ssh, joins ARGS into one shell command here.
FAKE_SSH = "import os, sys\nos.execvp('sh', ['sh', '-c', ' '.join(sys.argv[2:])])\n"

# A flash that takes STEPS x 0.1 s and only ends the image with DONE when complete. Its
# process id is in hitl-flash.pid while it runs (tearDown).
FAKE_FLASH = textwrap.dedent(
    """\
    #!/bin/sh
    out="$1"; echo $$ > "$0.pid"; : > "$out"
    i=0
    while [ $i -lt "$STEPS" ]; do echo "chunk $i" >> "$out"; sleep 0.1; i=$((i+1)); done
    echo DONE >> "$out"; rm "$0.pid"
    """
)

# The test process: one flash through Reservation.ssh, as a harness does.
CHILD = textwrap.dedent(
    """\
    import sys
    sys.path.insert(0, {harness!r})
    import hitl_client
    r = hitl_client.Reservation.__new__(hitl_client.Reservation)
    r.user, r.host, r.id, r.server, r._unit = "agent", "rig", None, "", "p4-x"
    r._serial_on, r._toolbox_dir = False, None
    r._ssh_base = lambda: [sys.executable, {ssh!r}]
    print("flashing", flush=True)
    p = r.ssh("hitl-flash {image}", capture=True)
    print("flash rc", p.returncode, flush=True)
    """
)


class FlashStopTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        self.image = os.path.join(d, "image")
        ssh = os.path.join(d, "fake_ssh.py")
        with open(ssh, "w") as f:
            f.write(FAKE_SSH)
        flash = os.path.join(d, "hitl-flash")
        with open(flash, "w") as f:
            f.write(FAKE_FLASH)
        os.chmod(flash, os.stat(flash).st_mode | stat.S_IEXEC)
        self.child = os.path.join(d, "child.py")
        with open(self.child, "w") as f:
            f.write(CHILD.format(harness=HARNESS, ssh=ssh, image=self.image))
        self.env = dict(os.environ, PATH=d + os.pathsep + os.environ.get("PATH", ""))

    def tearDown(self) -> None:
        # Past the limit the stop leaves the flash running (on a rig: at the far end of the
        # ssh). End it first: its next write would put the image back into the folder while
        # that is being deleted (#2466).
        try:
            with open(os.path.join(self.tmp.name, "hitl-flash.pid")) as f:
                pid = int(f.read())
            os.kill(pid, signal.SIGKILL)
        except (FileNotFoundError, ProcessLookupError):
            pass  # it finished by itself
        else:
            end = time.monotonic() + 10
            while self._runs(pid):
                self.assertLess(time.monotonic(), end, "the fake flash did not end")
                time.sleep(0.01)  # waitfor-exempt: bounded by `end`
        self.tmp.cleanup()

    @staticmethod
    def _runs(pid: int) -> bool:
        """False once it is gone, or dead and not yet collected by init (a zombie)."""
        ps = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
        return ps.stdout.strip()[:1] not in ("", "Z")

    def _run(self, steps: int, limit: float, group: bool) -> tuple[int, str, str]:
        env = dict(self.env, STEPS=str(steps), HITL_FLASH_STOP_LIMIT_S=str(limit))
        p = subprocess.Popen(
            [sys.executable, self.child],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            start_new_session=True,
        )
        end = time.monotonic() + 10
        while time.monotonic() < end and not (
            os.path.exists(self.image) and os.path.getsize(self.image) > 0
        ):
            time.sleep(0.02)  # waitfor-exempt: bounded by `end`, polls the fake image
        self.assertTrue(os.path.exists(self.image), "the fake flash never started")
        if group:  # bazel's test timeout / a cancelled CI job: the whole process group
            os.killpg(p.pid, signal.SIGTERM)
        else:
            p.send_signal(signal.SIGTERM)
        out, _ = p.communicate(timeout=30)
        with open(self.image) as f:
            return p.returncode, out, f.read()

    def test_a_stop_waits_for_the_flash_then_ends_the_test(self) -> None:
        rc, out, image = self._run(steps=15, limit=30, group=False)
        self.assertTrue(image.endswith("DONE\n"), image)
        self.assertEqual(rc, 128 + signal.SIGTERM, out)
        self.assertIn("finishing it first", out)
        self.assertIn("the flash finished; stopping now", out)
        self.assertNotIn("flash rc", out)  # the test did not carry on past the flash
        self.assertNotIn(hitl_client.FLASH_NEEDED_MARK, out)

    def test_a_group_wide_stop_does_not_kill_the_flash(self) -> None:
        rc, out, image = self._run(steps=15, limit=30, group=True)
        self.assertTrue(image.endswith("DONE\n"), image)
        self.assertEqual(rc, 128 + signal.SIGTERM, out)

    def test_past_the_limit_it_stops_and_says_the_board_needs_flashing(self) -> None:
        rc, out, image = self._run(steps=60, limit=0.5, group=False)
        self.assertNotIn("DONE", image)
        self.assertEqual(rc, 128 + signal.SIGTERM, out)
        self.assertIn(hitl_client.FLASH_NEEDED_MARK + " p4-x", out)


class WhichCommandsTests(unittest.TestCase):
    def test_flash_writes(self) -> None:
        for cmd in (
            "hitl-flash /tmp/x/b.tar --erase-fs --monitor",
            "cd /tmp && hitl-flash b.bin",
            'esptool5 --chip esp32p4 --port "$HITL_TTY" write-flash 0x10000 a.bin',
            "esptool.py --port /dev/ttyACM0 erase_flash",
            "python3 -m esptool --port p erase-region 0x310000 0xE0000",
        ):
            self.assertTrue(hitl_client.is_flash_write(cmd), cmd)

    def test_not_flash_writes(self) -> None:
        for cmd in (
            "hitl-monitor --seconds 20",
            "esptool5 --chip esp32p4 --port p read-flash-sfdp 0 16",
            "esptool5 --port p verify-flash 0x10000 app.bin",
            "echo hitl-flashes",
        ):
            self.assertFalse(hitl_client.is_flash_write(cmd), cmd)


if __name__ == "__main__":
    unittest.main()
