"""hitl-flash's post-flash step (nix/container.nix): one port open for the board and
the TX attenuation, held on a loader-layout bundle until the install is marked valid.

Every open of a native-USB C6's port resets it, and a fresh loader+app install boots on
probation for 20 s: the first reset in that window spends the loader's one power-loss
retry, the second rolls the install back. One open per step (board, TX attenuation,
then hitl-monitor) rolled every rig-4 XIAO back on the loader-layout mesh bundle
(trains 1226-455/457: three USB resets in each XIAO's flash log, "[loader] recovery:
reason=rolled_back"; the SuperMinis, with no board step, had two and were fine).
These run hitl_flash.py (the one source of the image's and the harness's hitl-flash)
against a fake serial port that counts opens.
"""

from __future__ import annotations

import os
import subprocess
import sys
import types
from pathlib import Path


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
        cand = base / relpath
        if cand.is_file():
            return cand
    return None


def _hitl_flash_src() -> str:
    return _repo_file("pi/hitl/harness/hitl_flash.py").read_text()


def _toolbox():
    import hitl_flash

    return vars(hitl_flash)


# The lines of the 1226-457 XIAO flash (c6-86ff9c), trimmed.
PROBATION_BOOT = (
    "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
    "[sched] boot: 0 rules, location none\n"
)
RETRY = (
    "[t=358] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0 pc_from=rom\n"
    "[t=358] [loader] app rolled back by a power cut during its verify window: retrying it once\n"
)
ROLLED_BACK = "[t=356] [loader] recovery: reason=rolled_back last=\n"
VALID = "[ota] healthy after 20000 ms: marked valid\n"


def test_boot_state_reads_the_latest_line():
    bs = _toolbox()["boot_state"]
    assert bs(b"") == ("", "")
    assert bs(PROBATION_BOOT.encode()) == ("pending", "")
    # the one-retry line is not the loader serving
    assert bs((PROBATION_BOOT + RETRY + PROBATION_BOOT).encode()) == ("pending", "")
    assert bs((PROBATION_BOOT + RETRY + PROBATION_BOOT + ROLLED_BACK).encode()) == (
        "loader",
        "rolled_back",
    )
    assert bs(b"[t=5001] [loader] status reason=rolled_back session=0\n") == (
        "loader",
        "rolled_back",
    )
    assert bs((PROBATION_BOOT + VALID).encode()) == ("valid", "")
    assert bs(b"[ota] layout=loader+app slot=app pending=0 net_required=0\n") == ("valid", "")


def test_loader_layout_from_the_manifest():
    ll = _toolbox()["loader_layout"]
    assert ll({"ota": {"layout": "loader-app-v1"}, "images": []})
    assert ll({"images": [{"offset": "0x10000", "file": "esp32c6_loader_testkey.bin"}]})
    assert not ll({"images": [{"offset": "0x10000", "file": "esp32c6_netstack.bin"}]})


class _Clock:
    def __init__(self):
        self.t = 1000.0

    def time(self):
        return self.t

    def sleep(self, s):
        self.t += s


class _Dut:
    """A C6 console behind a port that resets the chip on every open after the first
    (as the rig's native-USB DUTs do) and runs the loader's probation rule."""

    def __init__(self, clock, answers_board=True, answers_att=True):
        self.clock, self.opens, self.resets, self.writes = clock, 0, 0, []
        self.answers_board, self.answers_att = answers_board, answers_att
        self.retry_spent, self.rolled_back = False, False
        self.boot_at = clock.t
        self.pending_out = [PROBATION_BOOT]
        self.valid = False

    def reset(self):
        self.resets += 1
        if self.valid:
            self.boot_at = self.clock.t
            self.pending_out.append("[ota] layout=loader+app slot=app pending=0\n")
        elif not self.retry_spent:
            self.retry_spent = True
            self.boot_at = self.clock.t
            self.pending_out.append(RETRY + PROBATION_BOOT)
        else:
            self.rolled_back = True
            self.pending_out.append(ROLLED_BACK)

    def serial_module(self):
        dut = self

        class Serial:
            def __init__(self, port, baud, timeout=None):
                dut.opens += 1
                if dut.opens > 1:
                    dut.reset()
                self.dtr = self.rts = True

            def write(self, b):
                dut.writes.append(b)
                if dut.rolled_back:
                    return
                if b.startswith(b"BOARD ") and dut.answers_board:
                    dut.pending_out.append("[board] xiao-c6 applied (saved for the next boot)\n")
                if b.startswith(b"WIFI TXATTEN ") and dut.answers_att:
                    dut.pending_out.append("[wifi] TXATTEN 20 dB (power byte 0x04)\n")

            def read(self, n):
                dut.clock.sleep(0.2)
                if not dut.rolled_back and not dut.valid and dut.clock.t - dut.boot_at >= 20.0:
                    dut.valid = True
                    dut.pending_out.append(VALID)
                if dut.pending_out:
                    return dut.pending_out.pop(0).encode()
                return b""

            def close(self):
                pass

        return types.SimpleNamespace(Serial=Serial)


def _run(monkeypatch, dut, clock, board, att, wait_valid, capsys=None):
    monkeypatch.setitem(sys.modules, "serial", dut.serial_module())
    monkeypatch.setitem(sys.modules, "time", clock)
    return _toolbox()["post_flash"]("/dev/ttyACM0", board, att, wait_valid)


def test_a_xiao_on_a_loader_bundle_opens_once_and_waits_for_valid(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    state = _run(monkeypatch, dut, clock, "xiao-c6", 20, True)
    assert state == ("valid", "")
    assert dut.opens == 1 and dut.resets == 0 and not dut.rolled_back
    assert dut.writes[0] == b"BOARD xiao-c6\n" and b"WIFI TXATTEN 20\n" in dut.writes
    # hitl-monitor's open after this only reboots a valid app
    dut.serial_module().Serial("/dev/ttyACM0", 115200)
    assert dut.resets == 1 and not dut.rolled_back


def test_the_old_one_open_per_step_sequence_rolls_back(monkeypatch):
    # The model itself: three opens inside the window (board, TX attenuation, monitor)
    # is what 1226-457 saw.
    clock = _Clock()
    dut = _Dut(clock)
    s = dut.serial_module()
    for _ in range(3):
        s.Serial("/dev/ttyACM0", 115200)
    assert dut.rolled_back


def test_a_rolled_back_install_is_reported_as_the_loader(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    dut.retry_spent = True
    dut.reset()  # already rolled back before we get there
    state = _run(monkeypatch, dut, clock, "xiao-c6", 20, True)
    assert state == ("loader", "rolled_back")


def test_unanswered_steps_give_up_and_still_wait_for_valid(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock, answers_board=False, answers_att=False)
    state = _run(monkeypatch, dut, clock, "xiao-c6", 20, True)
    assert state == ("valid", "") and dut.opens == 1


def test_a_plain_bundle_with_nothing_to_send_never_opens_the_port(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    assert _run(monkeypatch, dut, clock, "", 0, False) == ("", "")
    assert dut.opens == 0


def test_a_plain_bundle_returns_once_its_steps_are_done(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    t0 = clock.t
    _run(monkeypatch, dut, clock, "", 20, False)
    assert dut.opens == 1 and clock.t - t0 < 5


def test_the_main_flow_fails_as_rig_trouble_on_the_loader():
    src = _hitl_flash_src()
    assert "post_flash(a.port, board, att, wait_valid)" in src
    assert "came up in its update loader after the flash" in src
    assert "sys.exit(4)" in src
    # the old per-step opens are gone
    assert "apply_board(" not in src and "apply_txatten(" not in src


def test_the_image_builds_its_hitl_flash_from_the_same_file():
    nix = _repo_file("pi/hitl/nix/container.nix").read_text()
    assert "builtins.readFile ../harness/hitl_flash.py" in nix
    src = _hitl_flash_src()
    # the two markers container.nix fills in, and nothing else nix would expand
    assert 'HITL_MONITOR = "@hitlMonitor@"' in src and 'ESPTOOL5 = "@esptool5@"' in src
    assert "${" not in src and "''" not in src


def test_toolbox_ships_the_file_and_the_shim_falls_back(tmp_path):
    import toolbox

    # a stand-in for the image's hitl-flash, on PATH
    img = tmp_path / "img"
    img.mkdir()
    (img / "hitl-flash").write_text('#!/bin/sh\necho image-hitl-flash "$@"\n')
    (img / "hitl-flash").chmod(0o755)
    rdir = str(tmp_path / "res" / "toolbox")
    env = dict(os.environ, PATH=f"{img}:{os.environ.get('PATH', '/usr/bin:/bin')}")
    p = subprocess.run(
        ["sh", "-c", toolbox.install_cmd(rdir)], env=env, capture_output=True, text=True
    )
    assert p.returncode == 0, p.stderr
    assert toolbox.installed(p.stdout, rdir)
    assert (
        open(os.path.join(rdir, "hitl_flash.py"), "rb").read() == open(toolbox.SOURCE, "rb").read()
    )
    # the shim: the harness copy when python3 has pyserial, else the image's
    q = subprocess.run(
        ["sh", "-c", toolbox.with_path("hitl-flash --help", rdir)],
        env=env,
        capture_output=True,
        text=True,
    )
    out = q.stdout + q.stderr
    assert "--erase-fs" in out or "image-hitl-flash --help" in out, out
    # no hitl-flash in the toolbox: nothing shipped, no PATH prefix
    bare = dict(os.environ, PATH="/usr/bin:/bin")
    p = subprocess.run(
        ["sh", "-c", toolbox.install_cmd(rdir + "2")], env=bare, capture_output=True, text=True
    )
    assert not toolbox.installed(p.stdout, rdir + "2")


def test_with_path_is_idempotent():
    import toolbox

    once = toolbox.with_path("hitl-flash x", "/tmp/hitl-res-1/toolbox")
    assert once.startswith('export PATH=/tmp/hitl-res-1/toolbox:"$PATH"; ')
    assert toolbox.with_path(once, "/tmp/hitl-res-1/toolbox") == once
    assert toolbox.with_path("ls", None) == "ls"
