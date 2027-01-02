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

import safe_start_gate_core as core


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
    # the app's own trial (stored Wi-Fi): valid already, no "marked valid" line to wait for
    assert bs(b"[ota] layout=loader+app slot=app pending=2 net_required=1\n") == ("valid", "")


def test_loader_layout_from_the_manifest():
    ll = _toolbox()["loader_layout"]
    assert ll({"ota": {"layout": "loader-app-v1"}, "images": []})
    assert ll({"images": [{"offset": "0x10000", "file": "esp32c6_loader_testkey.bin"}]})
    assert not ll({"images": [{"offset": "0x10000", "file": "esp32c6_netstack.bin"}]})


def test_an_app_only_bundle_is_not_a_loader_layout():
    # Every bundle carries the second-stage bootloader at 0x0; that is not the update
    # loader (the netstack bundles of CI: no ota block, app at 0x10000).
    ll = _toolbox()["loader_layout"]
    app_only = {
        "chip": "esp32c6",
        "images": [
            {"offset": "0x0", "file": "esp32c6_bootloader.bin"},
            {"offset": "0x8000", "file": "partitions_huge_app.bin"},
            {"offset": "0xe000", "file": "boot_app0.bin"},
            {"offset": "0x10000", "file": "esp32c6_netstack.bin"},
        ],
    }
    assert not ll(app_only)
    with_loader = dict(app_only)
    with_loader["images"] = app_only["images"][:3] + [
        {"offset": "0x10000", "file": "esp32c6_loader.bin"},
        {"offset": "0x110000", "file": "esp32c6_netstack.bin"},
    ]
    assert ll(with_loader)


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


class _P4(_Dut):
    """A P4 whose front end is up only after `up_s`; it passes MESH lines on from then."""

    def __init__(self, clock, up_s):
        super().__init__(clock)
        self.up_at, self.in_mesh = clock.t + up_s, True

    def serial_module(self):
        dut, base = self, super().serial_module().Serial

        class Serial(base):
            def write(self, b):
                super().write(b)
                if b == b"MESH LEAVE\n" and dut.clock.t >= dut.up_at:
                    dut.in_mesh = False
                    dut.pending_out.append("[link] console -> front end: MESH LEAVE\n")

        return types.SimpleNamespace(Serial=Serial)


def test_an_erased_p4_takes_its_front_end_out_of_an_old_mesh(monkeypatch):
    # Rig run 2026-12-29: the membership survived --erase-fs, MESH_ADMIN_LOCKED.
    clock = _Clock()
    dut = _P4(clock, up_s=12)
    monkeypatch.setitem(sys.modules, "serial", dut.serial_module())
    monkeypatch.setitem(sys.modules, "time", clock)
    _toolbox()["post_flash"]("/dev/ttyACM0", "", 20, False, leave_mesh=True)
    assert not dut.in_mesh and dut.opens == 1
    assert dut.writes[-1] == b"WIFI TXATTEN 20\n"  # the next step still runs


def test_a_front_end_that_stays_down_only_warns(monkeypatch, capsys):
    clock = _Clock()
    dut = _P4(clock, up_s=1e9)
    monkeypatch.setitem(sys.modules, "serial", dut.serial_module())
    monkeypatch.setitem(sys.modules, "time", clock)
    t0 = clock.t
    _toolbox()["post_flash"]("/dev/ttyACM0", "", 0, False, leave_mesh=True)
    assert clock.t - t0 < 45
    assert "WARNING: DUT did not confirm front end out of any mesh" in capsys.readouterr().err


def test_only_a_full_erase_of_a_p4_with_a_front_end_leaves_the_mesh():
    leave = _toolbox()["leave_old_mesh"]
    p4 = {"chip": "esp32p4", "images": [{"offset": "0x700000", "file": "c6_bundle.bin"}]}
    c6 = {"chip": "esp32c6", "images": [{"offset": "0x10000", "file": "esp32c6_netstack.bin"}]}
    assert leave(p4, True)
    assert not leave(p4, False)  # an update keeps the lamp's mesh
    assert not leave(c6, True)


def test_the_main_flow_fails_as_rig_trouble_on_the_loader():
    src = _hitl_flash_src()
    assert "leave_mesh=leave_old_mesh(m, a.erase_fs)," in src
    assert "came up in its update loader after the flash" in src
    assert "sys.exit(4)" in src and "sys.exit(5)" in src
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


# --- which loader outcomes are expected, rig trouble, or the firmware's own fault -----
# Train 1226-471: hitl_ota's migrate_phase1 flashes table + erased otadata + loader and
# nothing at the app slot, so the loader serving (reason=no_app) is the point of the
# step; a check that called every loader "rig trouble" failed ota_gate 3/3.

_OTA = {"layout": "loader-app-v1", "app_offset": "0x1c0000", "app_slot_size": "0x240000"}
_FULL = {
    "chip": "esp32c6",
    "ota": _OTA,
    "images": [
        {"offset": "0x0", "file": "bootloader.bin"},
        {"offset": "0x8000", "file": "partitions.bin"},
        {"offset": "0x10000", "file": "esp32c6_loader.bin"},
        {"offset": "0x1c0000", "file": "esp32c6_netstack.bin"},
    ],
}
_PHASE1 = dict(_FULL, images=_FULL["images"][:3])  # hitl_ota.split_bundle's phase 1
_PHASE2 = dict(_FULL, images=_FULL["images"][3:])  # ... and phase 2: the app alone

NO_APP = "[t=120] [loader] recovery: reason=no_app last=\n"
XIAO_ROLLED_BACK = (
    PROBATION_BOOT
    + "[t=358] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0 pc_from=rom\n"
    + RETRY.splitlines(True)[1]
    + PROBATION_BOOT
    + "[t=371] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0 pc_from=rom\n"
    + ROLLED_BACK
)
PANIC_ROLLED_BACK = (
    PROBATION_BOOT
    + "[t=402] [loader] app boot died at step 7 (netstack) reset=4 pc=0x42001234 exc=7 pc_from=panic\n"
    + ROLLED_BACK
)


def test_bundle_has_app_from_the_manifest():
    has = _toolbox()["bundle_has_app"]
    assert has(_FULL) and has(_PHASE2)
    assert not has(_PHASE1)
    # no "ota" block (a plain/legacy bundle): assume an app
    assert has({"images": [{"offset": "0x10000", "file": "esp32c6_netstack.bin"}]})


def test_loader_verdict_separates_expected_rig_and_firmware():
    v = _toolbox()["loader_verdict"]
    # the app runs: nothing to judge
    assert v("valid", "", b"", True) == ("ok", "")
    # a bundle with no app: the loader is the expected result
    assert v("loader", "no_app", NO_APP.encode(), False) == ("ok", "")
    # an app was written, the loader finds none: the flash did not land
    assert v("loader", "no_app", NO_APP.encode(), True)[0] == "rig"
    assert v("loader", "incomplete", b"", True)[0] == "rig"
    # rolled back because the HOST reset it in its verify window (USB reset, 11)
    kind, why = v("loader", "rolled_back", XIAO_ROLLED_BACK.encode(), True)
    assert kind == "rig" and "reset=11" in why
    # rolled back after a panic: the firmware's own fault
    kind, why = v("loader", "rolled_back", PANIC_ROLLED_BACK.encode(), True)
    assert kind == "fail" and "reset=4" in why
    # failed its health check (no boot-died line at all), or crash-looped: the firmware's
    assert v("loader", "rolled_back", ROLLED_BACK.encode(), True)[0] == "fail"
    assert v("loader", "crash_loop", b"[loader] recovery: reason=crash_loop\n", True)[0] == "fail"


def _main(monkeypatch, tmp_path, capsys, manifest, console, argv=()):
    """Run hitl-flash's main() on a bundle with `manifest`; esptool and the port faked,
    the console after the flash = `console`. -> (exit code, stderr)."""
    import io
    import json
    import tarfile

    import hitl_flash as hf

    bundle = tmp_path / "b.tar"
    with tarfile.open(bundle, "w") as t:
        blob = json.dumps(manifest).encode()
        ti = tarfile.TarInfo("flash.json")
        ti.size = len(blob)
        t.addfile(ti, io.BytesIO(blob))
        for img in manifest["images"]:
            ti = tarfile.TarInfo(img["file"])
            ti.size = 4
            t.addfile(ti, io.BytesIO(b"\0\0\0\0"))
    calls = []

    def post_flash(port, board, att, wait_valid, out=None, **kw):
        calls.append(wait_valid)
        if out is not None:
            out[:] = [console.encode()]
        return hf.boot_state(console.encode())

    monkeypatch.setattr(hf, "post_flash", post_flash)
    monkeypatch.setattr(
        hf,
        "syntax",
        lambda tool="esptool": ("write_flash", "--flash_mode", "--flash_freq", "--flash_size"),
    )
    monkeypatch.setattr(hf.subprocess, "call", lambda cmd: 0)
    monkeypatch.setattr(hf, "txatten_db", lambda: 0)
    monkeypatch.setenv("HITL_UNIT", "c6-107950")
    monkeypatch.setattr(sys, "argv", ["hitl-flash", str(bundle), *argv])
    try:
        hf.main()
        rc = 0
    except SystemExit as e:
        rc = e.code or 0
    return rc, capsys.readouterr().err, calls


def test_migrate_phase1_leaves_the_loader_serving_and_passes(monkeypatch, tmp_path, capsys):
    rc, err, calls = _main(monkeypatch, tmp_path, capsys, _PHASE1, NO_APP)
    assert rc == 0, err
    assert "as expected" in err and "RIG:" not in err
    assert calls == [False]  # no wait for a valid app that is not there


def test_no_app_after_writing_an_app_stays_rig_trouble(monkeypatch, tmp_path, capsys):
    import verdict_core

    rc, err, _ = _main(monkeypatch, tmp_path, capsys, _FULL, NO_APP)
    assert rc == 4 and "hitl-flash: RIG: DUT c6-107950" in err and "reason=no_app" in err
    assert verdict_core.classify_attempt(
        "reserved: id=ab on http://hitl-rig-1:8087 unit=c6-107950 class=pr-ci\n" + err
    ) == ("rig", "dut_in_loader on hitl-rig-1")
    # the phase-2 bundle (the app alone) is judged the same
    rc, err, _ = _main(monkeypatch, tmp_path, capsys, _PHASE2, NO_APP)
    assert rc == 4


def test_new_firmware_falling_back_fails_and_is_not_rig_trouble(monkeypatch, tmp_path, capsys):
    import verdict_core

    rc, err, _ = _main(monkeypatch, tmp_path, capsys, _FULL, PANIC_ROLLED_BACK)
    assert rc == 5, err
    assert "hitl-flash: FAIL:" in err and "reason=rolled_back" in err and "RIG:" not in err
    kind, _ = verdict_core.classify_attempt(
        "reserved: id=ab on http://hitl-rig-1:8087 unit=c6-107950 class=pr-ci\n" + err
    )
    assert kind != "rig"


def test_the_caller_can_say_what_it_expects(monkeypatch, tmp_path, capsys):
    # --expect app on a bundle without one: the loader is then rig trouble
    rc, _, _ = _main(monkeypatch, tmp_path, capsys, _PHASE1, NO_APP, ["--expect", "app"])
    assert rc == 4
    # --expect loader on a full bundle: the loader serving is accepted
    rc, err, _ = _main(monkeypatch, tmp_path, capsys, _FULL, NO_APP, ["--expect", "loader"])
    assert rc == 0 and "as expected" in err


# --- one watched boot instead of two -------------------------------------------------
# post_flash's own port open already shows a whole boot; hitl-monitor's open after it
# reset the board only to watch the same boot again (8-12 s on every flash).

BOOT = (
    "rst:0x15 (USB_UART_HPSYS),boot:0x6c (SPI_FAST_FLASH_BOOT)\n"
    "[boot] reset_reason=USB (11)\n"
    '[ble] advertising "Led Widget 53DD5E" as cc:fd:49:10:ff:ce (Improv service)\n'
    "[heap] boot done: internal free 45028, largest block 27636; PSRAM free 0\n"
)


def test_a_complete_boot_needs_every_line_after_the_last_reset():
    cb = _toolbox()["complete_boot"]
    assert cb(BOOT.encode())
    for i in range(4):
        assert not cb("".join(BOOT.splitlines(True)[:i]).encode())
    without_ble = [ln for ln in BOOT.splitlines(True) if "[ble]" not in ln]
    assert not cb("".join(without_ble).encode())
    # the ROM's banner lost while the USB re-enumerated (ab run, c6 on 2026-12-27)
    assert cb("".join(BOOT.splitlines(True)[1:]).encode())
    # a reset after the evidence: only the new boot counts, whichever line shows it
    assert not cb((BOOT + BOOT.splitlines(True)[1]).encode())
    assert not cb((BOOT + BOOT.splitlines(True)[0]).encode())
    assert cb((BOOT + BOOT).encode())
    assert not cb((BOOT + "Guru Meditation Error: Core 0 panic'ed\n").encode())
    assert not cb((BOOT + ROLLED_BACK).encode())
    assert not cb(b"boot:0x0 (USB_BOOT) wait usb download\n")


def test_when_one_boot_is_enough():
    ok = _toolbox()["one_boot_enough"]
    assert ok("esp32c6", True, True, {})
    assert not ok("esp32c6", False, True, {})  # keeps its credentials: the rejoin follows
    assert not ok("esp32c6", True, False, {})
    assert not ok("esp32p4", True, True, {})
    assert not ok("esp32c6", True, True, {"HITL_FLASH_MONITOR": "full"})


def _watch(monkeypatch, dut, clock):
    monkeypatch.setitem(sys.modules, "serial", dut.serial_module())
    monkeypatch.setitem(sys.modules, "time", clock)
    seen = [b""]
    tb = _toolbox()
    tb["post_flash"]("/dev/ttyACM0", "", 20, False, out=seen, watch_boot=True)
    return tb["complete_boot"](seen[0])


def test_the_watched_boot_ends_soon_after_its_last_line_on_one_open(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    dut.pending_out = BOOT.splitlines(True)
    t0 = clock.t
    assert _watch(monkeypatch, dut, clock)
    assert dut.opens == 1 and dut.resets == 0
    assert 1.0 <= clock.t - t0 < 5


def test_a_boot_that_never_completes_gives_up_and_leaves_the_full_window(monkeypatch):
    clock = _Clock()
    dut = _Dut(clock)
    dut.pending_out = BOOT.splitlines(True)[:3]
    t0 = clock.t
    assert not _watch(monkeypatch, dut, clock)
    assert dut.opens == 1 and 10.0 <= clock.t - t0 < 13


def test_tests_about_the_flash_or_the_boot_keep_the_second_boot():
    for f in ("board_apply", "ota", "stable_identity", "device_cert"):
        src = _repo_file(f"pi/hitl/harness/hitl_{f}.py")
        if src is not None:
            assert "HITL_FLASH_MONITOR=full" in src.read_text(), f
    # safe_start_gate and crash_guard_check: every flash command comes from flash_cmd.
    assert core.flash_cmd("fw.tar", 25).startswith("HITL_FLASH_MONITOR=full hitl-flash fw.tar ")
    src = _repo_file("pi/hitl/harness/hitl_safe_start.py")
    if src is not None:
        assert "core.flash_cmd(" in src.read_text() and " hitl-flash " not in src.read_text()


# -- the storage rule (#2041): clear another firmware's storage area, never a lamp's --------

TABLE = (
    b"\xaa\x50\x01\x02"
    + (0x9000).to_bytes(4, "little")
    + (0x5000).to_bytes(4, "little")
    + b"nvs".ljust(16, b"\0")
    + bytes(4)
    + b"\xaa\x50\x01\x82"
    + (0x160000).to_bytes(4, "little")
    + (0x60000).to_bytes(4, "little")
    + b"spiffs".ljust(16, b"\0")
    + bytes(4)
    + b"\xff" * 64
)


def _head(block=None, fill=b"\x5a"):
    h = bytearray(fill * 8192)
    if block is not None:
        h[block * 4096 + 8 : block * 4096 + 16] = b"littlefs"
    return bytes(h)


def test_the_storage_rule_keeps_every_lamps_data():
    tb = _toolbox()
    rule = tb["storage_before_install"]
    assert tb["storage_area"](TABLE) == (0x160000, 0x60000)
    assert tb["storage_area"](b"\xff" * 96) is None
    assert rule(_head(0), _head(0)) == rule(_head(1), _head(1)) == "keep"
    assert rule(_head(), _head(1)) == rule(_head(1), _head()) == "keep"  # one bad read
    assert rule(_head(), _head()[:-1]) == rule(b"", b"") == "keep"
    assert rule(_head(fill=b"\xff"), _head(fill=b"\xff")) == "keep"  # blank already
    assert rule(_head(), _head()) == "erase"


def _clear(monkeypatch, heads, rc=0):
    import hitl_flash

    ran = []

    def call(cmd):
        ran.append(cmd)
        if "read-flash" in cmd:
            if rc:
                return rc
            with open(cmd[-1], "wb") as f:
                f.write(heads.pop(0))
        return 0

    monkeypatch.setattr(hitl_flash.subprocess, "call", call)
    base = ["esptool", "--port", "p", "--after", "hard-reset"]
    assert hitl_flash.clear_foreign_storage(base, True, (0x160000, 0x60000))
    # The firmware on the board never runs between the reads, the erase and the write.
    assert all(c[c.index("--after") + 1] == "no-reset" and c.count("--after") == 1 for c in ran)
    return [c for c in ran if "erase-region" in c]


def test_only_another_firmwares_storage_is_erased(monkeypatch):
    assert _clear(monkeypatch, [_head(), _head()])[0][-2:] == ["0x160000", "0x60000"]
    assert _clear(monkeypatch, [_head(0), _head(0)]) == []
    assert _clear(monkeypatch, [], rc=2) == []  # a failed read erases nothing
