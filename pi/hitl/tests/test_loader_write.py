"""hitl_loader_write.py on fakes: what its checks can and cannot miss (#2501 review)."""

from __future__ import annotations

import contextlib
import io
import os
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

import hitl_loader_write as lw

SUM_A = "a" * 64
SUM_B = "b" * 64


class FakeCon:
    def __init__(self, *_a, **_k):
        self.lines = []

    def ask(self, *_a, **_k):
        return "lease 10.0.0.9"  # the console never prints a refused block

    def close(self):
        pass


class FakeRig:
    """The reservation API phase_full and run use. `after` is the factory sector's digest on
    the second read (the first is SUM_A)."""

    def __init__(self, after=SUM_A, flash_rc=0, restore_rc=0):
        self.tmp = tempfile.mkdtemp()
        self.esptool_before = "default_reset"
        self._unit = "c6-fake"
        self.reads = 0
        self.after, self.flash_rc, self.restore_rc = after, flash_rc, restore_rc
        self.cmds = []

    def wifi(self):
        return ("test-net", "test-pass")

    def scp_to(self, paths):
        return [os.path.join(self.tmp, os.path.basename(p)) for p in paths]

    def acquire(self):
        pass

    def release(self):
        pass

    def ssh_serialized(self, cmd, capture=False, timeout=None, **_):
        self.cmds.append(cmd)
        if "read_flash" in cmd:
            self.reads += 1
            s = SUM_A if self.reads == 1 else self.after
            return subprocess.CompletedProcess(cmd, 0, f"{s}  /tmp/f.bin\n", "")
        if "hitl-flash" in cmd and "restore" in cmd:
            out = "identity c6 build 5cace5a7\n" if self.restore_rc == 0 else ""
            return subprocess.CompletedProcess(cmd, self.restore_rc, out, "")
        if "hitl-flash" in cmd:
            return subprocess.CompletedProcess(cmd, self.flash_rc, "4MB flash\n", "")
        return subprocess.CompletedProcess(cmd, 0, "", "")


class FakeHold:
    def __init__(self):
        self.con = FakeCon()
        self.ip = "10.0.0.9"
        self.checks = []

    def check(self, ok, what):
        self.checks.append((what, bool(ok)))
        return ok

    def begin_expect(self, manifest, error, what):
        self.checks.append((what, True))

    def status(self):
        return types.SimpleNamespace(state="IDLE")


def nvs_script() -> str:
    d = tempfile.mkdtemp()
    p = os.path.join(d, "nvs_full.py")
    with open(p, "w") as f:
        f.write("import sys\nopen(sys.argv[1], 'wb').write(b'\\xff' * 4096)\n")
    return p


class PhaseFull(unittest.TestCase):
    def run_full(self, after):
        r, h = FakeRig(after=after), FakeHold()
        a = types.SimpleNamespace(signed_good=(b"M", b"S"), nvs_full=nvs_script())
        with mock.patch.object(lw, "Console", FakeCon), mock.patch.object(
            lw.time, "sleep", lambda s: None
        ):
            lw.phase_full(h, a, r)
        return dict(h.checks), r

    def test_a_changed_factory_sector_fails_the_check(self):
        """Review point 2: the old check looked for a console line the firmware prints only on a
        refused block, so it passed whatever happened to the flash."""
        checks, r = self.run_full(after=SUM_B)
        what = [w for w in checks if w.startswith("nothing was erased")]
        self.assertEqual(len(what), 1, checks)
        self.assertFalse(checks[what[0]], what[0])
        self.assertEqual(r.reads, 2)

    def test_an_unchanged_factory_sector_passes(self):
        checks, _ = self.run_full(after=SUM_A)
        what = [w for w in checks if w.startswith("nothing was erased")]
        self.assertTrue(checks[what[0]], what[0])

    def test_an_unread_sector_is_not_a_pass(self):
        self.assertFalse(lw.nothing_erased(SUM_A, "")[0])
        self.assertFalse(lw.nothing_erased("", SUM_A)[0])


class Cleanup(unittest.TestCase):
    def run_run(self, rig, phases=("write",)):
        d = tempfile.mkdtemp()
        a = types.SimpleNamespace(
            phases=list(phases), server=None, owner="t", unit=None, out=None,
            bundle=os.path.join(d, "b.tar"), restore_bundle=os.path.join(d, "restore.tar"),
            app_ota="x", ota_sign="x", key="x", loader="x", loader_other="x", loader_crash="x",
            loader_version="1020000", restore_version="1.19.5", restore_build="5cace5a7",
            nvs_full="x",
        )  # fmt: skip
        hc = types.ModuleType("hitl_client")
        hc.Reservation = lambda **kw: rig
        pv = types.ModuleType("provision")
        pv.wire_provision_dut = lambda *x: None
        out = io.StringIO()
        with mock.patch.dict(sys.modules, {"hitl_client": hc, "provision": pv}), mock.patch.object(
            lw, "signed", lambda *x: (b"M", b"S")
        ), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            rc = lw.run(a)
        return rc, [x for x in out.getvalue().splitlines() if x.strip()]

    def test_a_failed_flash_still_restores_and_reports(self):
        """Review point 3: a failed first flash raised SystemExit, which skipped the RESULT line."""
        rc, lines = self.run_run(FakeRig(flash_rc=2))
        self.assertEqual(rc, 1)
        self.assertTrue(any(x.endswith("PUBLISHED BACK c6-fake phase write") for x in lines), lines)
        self.assertTrue(
            lines[-1].endswith("RESULT FAIL write: RuntimeError('flash rc=2')"), lines[-1]
        )

    def test_a_restore_that_never_reads_back_says_incomplete(self):
        rig = FakeRig(flash_rc=2, restore_rc=1)
        rc, lines = self.run_run(rig)
        self.assertEqual(rc, 1)
        self.assertEqual(sum("restore.tar" in c for c in rig.cmds), 2)  # two tries, never more
        self.assertTrue(any("CLEANUP INCOMPLETE c6-fake phase write" in x for x in lines), lines)
        self.assertIn("restore to 1.19.5 not confirmed", lines[-1])

    def test_a_stop_from_outside_still_restores_and_runs_nothing_more(self):
        """A SIGTERM at the hold limit (SystemExit through the handler) mid-phase."""
        rig = FakeRig()
        plain = rig.ssh_serialized

        def stop_in_flash(cmd, *x, **k):
            if "hitl-flash" in cmd and "restore" not in cmd:
                raise SystemExit("stopped by signal 15")
            return plain(cmd, *x, **k)

        rig.ssh_serialized = stop_in_flash
        rc, lines = self.run_run(rig, phases=("write", "crash"))
        self.assertEqual(rc, 1)
        self.assertTrue(any(x.endswith("PUBLISHED BACK c6-fake phase write") for x in lines), lines)
        self.assertIn("crash: not run (stopped)", lines[-1])


if __name__ == "__main__":
    unittest.main()
