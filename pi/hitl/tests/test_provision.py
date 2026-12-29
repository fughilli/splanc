"""Pure-logic tests for the boot-retry backstop in the HITL provision helpers
(FUG-130). A freshly-flashed C6 intermittently latches USB download mode instead
of booting the app (a post-flash reset / GPIO9-strap race); `ensure_booted`
re-resets and re-reads the serial a bounded number of times before declaring a
boot failure. No hardware: a fake reservation feeds `ensure_booted` a scripted
sequence of serial logs and records the `hitl-monitor --reset` calls it makes."""

import os
import shlex
import subprocess
import sys
import time
import types

import provision
import pytest
from provision import (
    BOOT_ATTEMPTS,
    HarnessError,
    ble_advertising,
    ensure_booted,
    in_download_mode,
    provision_backoff,
    provision_dut,
    stop_on_match,
)

BOOTED = "…\nSPI_FAST_FLASH_BOOT\n[ble] advertising …\n"
DOWNLOAD = "ESP-ROM:esp32c6\nrst:0x15 (USB_UART_HPSYS),boot:0x0 (USB_BOOT)\nwait usb download\n"
SILENT = "(no serial captured)\n"


class FakeProc:
    def __init__(self, stdout="", stderr="", returncode=0):
        self.stdout, self.stderr, self.returncode = stdout, stderr, returncode


class FakeRes:
    """Returns a scripted serial log for each `hitl-monitor --reset` it's asked."""

    def __init__(self, reset_logs, returncode=0):
        self._reset_logs = list(reset_logs)
        self._returncode = returncode
        self.reset_calls = []

    def ssh(self, cmd, capture=False, timeout=None):
        assert "hitl-monitor --reset" in cmd
        self.reset_calls.append(cmd)
        log = self._reset_logs.pop(0) if self._reset_logs else SILENT
        return FakeProc(stdout=log, returncode=self._returncode)

    # ensure_booted runs the resets through ssh_serialized (a per-rig flock on
    # serialize-flash rigs); it's transparent — same command, same result — so
    # delegate to ssh (which records the call + returns the scripted log).
    def ssh_serialized(self, cmd, capture=False, timeout=None, lock_dir=None):
        return self.ssh(cmd, capture=capture, timeout=timeout)


def test_in_download_mode_detects_rom_downloader():
    assert in_download_mode(DOWNLOAD)
    assert in_download_mode("boot:0x0 (USB_BOOT)")
    assert not in_download_mode(BOOTED)
    assert not in_download_mode(SILENT)


def test_already_booted_makes_no_reset():
    res = FakeRes([])
    assert ensure_booted(res, BOOTED, monitor_seconds=12) is BOOTED
    assert res.reset_calls == []  # booted on the first look — no retry


def test_the_apps_first_line_proves_the_boot_without_the_rom_banner():
    # A port opened just after a flash can miss the ROM's banner.
    log = "[boot] reset_reason=USB (11)\n[ble] advertising\n"
    res = FakeRes([])
    assert ensure_booted(res, log, monitor_seconds=12) is log
    assert res.reset_calls == []


def test_recovers_from_download_mode_on_retry():
    # Initial flash landed in download mode; the first reset boots the app.
    res = FakeRes([BOOTED])
    out = ensure_booted(res, DOWNLOAD, monitor_seconds=12)
    assert "SPI_FAST_FLASH_BOOT" in out
    assert len(res.reset_calls) == 1


def test_recovers_on_the_last_allowed_reset():
    # Stays in download mode until the final reset, then boots — still passes.
    res = FakeRes([DOWNLOAD] * (BOOT_ATTEMPTS - 2) + [BOOTED])
    out = ensure_booted(res, DOWNLOAD, monitor_seconds=12)
    assert "SPI_FAST_FLASH_BOOT" in out
    assert len(res.reset_calls) == BOOT_ATTEMPTS - 1  # one reset per re-observation


def test_persistent_download_mode_reports_stuck_strap():
    res = FakeRes([DOWNLOAD] * 10)
    with pytest.raises(HarnessError) as e:
        ensure_booted(res, DOWNLOAD, monitor_seconds=12)
    assert "USB download mode" in str(e.value) and "BOOT" in str(e.value)
    assert len(res.reset_calls) == BOOT_ATTEMPTS - 1  # bounded, not unbounded


def test_persistent_silence_reports_generic_boot_failure():
    # No download-mode marker and no boot banner → the generic message, not the
    # stuck-strap one (which would misdirect a human to the BOOT button).
    res = FakeRes([SILENT] * 10)
    with pytest.raises(HarnessError) as e:
        ensure_booted(res, SILENT, monitor_seconds=12)
    assert "did not boot from flash" in str(e.value)
    assert "USB download mode" not in str(e.value)


def test_reset_command_failure_surfaces():
    res = FakeRes([DOWNLOAD], returncode=1)
    with pytest.raises(HarnessError) as e:
        ensure_booted(res, DOWNLOAD, monitor_seconds=12)
    assert "hitl-monitor exited 1" in str(e.value)


def test_single_attempt_does_not_reset():
    # attempts=1 means "just check the flash log"; there is no reset budget.
    res = FakeRes([BOOTED])
    with pytest.raises(HarnessError):
        ensure_booted(res, DOWNLOAD, monitor_seconds=12, attempts=1)
    assert res.reset_calls == []


# -- ImprovBLE re-provision backoff (FUG-137) ------------------------------- #


def test_provision_backoff_is_zero_on_first_attempt():
    # The first try never waits — backoff only pads the RETRIES.
    assert provision_backoff(1) == 0.0


def test_provision_backoff_grows_and_caps():
    # 2, 4, 8, … then clamped at the cap so a dead board still fails fast.
    seq = [provision_backoff(a) for a in range(2, 8)]
    assert seq[0] == 2.0 and seq[1] == 4.0 and seq[2] == 8.0
    assert all(b <= 8.0 for b in seq)
    assert seq == sorted(seq)  # monotonic non-decreasing


MAC_LINE = '[ble] advertising "Led Widget CA2BFE" as 8C:FD:49:12:31:72 (Improv service)\n'


class ProvisionRes:
    """A fake reservation for provision_dut: records reset ssh calls, serves the
    reserved board's MAC on its serial (`serial`: one text per call, the last repeats),
    and never actually ships files. Paired with a fake provisioner injected via monkeypatch."""

    tmp = "/tmp/hitl-res-fake"

    def __init__(self, *serial):
        self.reset_calls = 0
        self.serial = list(serial or [MAC_LINE])

    def scp_to(self, locals_, remote_dir=None):
        return []

    def ssh(self, cmd, capture=False, timeout=None):
        # reserved_board_ble_mac + the per-retry reset both go through here.
        self.reset_calls += 1
        text = self.serial.pop(0) if len(self.serial) > 1 else self.serial[0]
        if isinstance(text, Exception):
            raise text
        return FakeProc(stdout=text)

    # Both USB-serial ops (the MAC read + the per-retry reset) run through
    # ssh_serialized on serialize-flash rigs; it's transparent, so delegate to ssh.
    def ssh_serialized(self, cmd, capture=False, timeout=None, lock_dir=None):
        return self.ssh(cmd, capture=capture, timeout=timeout)


def test_provision_dut_backs_off_between_attempts(monkeypatch):
    # First two attempts fail, third succeeds: provision_dut should sleep with the
    # backoff schedule before each RETRY (not before the first attempt).
    calls = {"n": 0}

    def fake_provisioner(res, ssid, password, timeout, address=None):
        calls["n"] += 1
        if calls["n"] < 3:
            raise HarnessError("unable_to_connect")
        return "http://10.0.0.9/"

    slept = []
    monkeypatch.setattr("provision._run_provisioner", fake_provisioner)

    url = provision_dut(ProvisionRes(), "ssid", "pw", timeout=5, attempts=3, sleep=slept.append)
    assert url == "http://10.0.0.9/"
    assert calls["n"] == 3
    # Two retries → two backoffs, in increasing order, matching the schedule.
    assert slept == [provision_backoff(2), provision_backoff(3)]


def test_provision_dut_raises_after_exhausting_attempts(monkeypatch):
    def always_fail(res, ssid, password, timeout, address=None):
        raise HarnessError("unable_to_connect")

    monkeypatch.setattr("provision._run_provisioner", always_fail)
    with pytest.raises(HarnessError) as e:
        provision_dut(ProvisionRes(), "ssid", "pw", timeout=5, attempts=2, sleep=lambda _s: None)
    assert "unable_to_connect" in str(e.value)


def test_provisioning_is_pinned_to_the_reserved_board(monkeypatch):
    # A first read without the address (the port was away for a moment) is read again.
    seen = []
    monkeypatch.setattr(
        "provision._run_provisioner",
        lambda *a, address=None: seen.append(address) or "http://10.0.0.9/",
    )
    for res in (
        ProvisionRes(),
        ProvisionRes("(no MAC)\n", MAC_LINE),
        ProvisionRes(OSError("port gone"), MAC_LINE),
    ):
        provision_dut(res, "ssid", "pw", timeout=5)
    assert seen == ["8c:fd:49:12:31:72"] * 3


@pytest.mark.parametrize("serial", ["(no MAC)\n", OSError("could not open port")])
def test_no_address_on_the_boards_serial_never_scans_by_name(monkeypatch, serial):
    # 12-28: with its own board's port gone, loaded_tls took ap_drop's board on another rig.
    monkeypatch.setattr(
        "provision._run_provisioner", lambda *a, **k: pytest.fail("provisioned some board by name")
    )
    res = ProvisionRes(serial)
    with pytest.raises(HarnessError, match="no BLE MAC after 2 resets"):
        provision_dut(res, "ssid", "pw", timeout=5)
    assert res.reset_calls == 2


# --- wired (serial) provisioning: the lease is the authoritative success signal ----
from provision import wire_provision_dut  # noqa: E402

# A real capture from the amd-rig phone bench: the 4-way completes and the heapless
# stack prints the DHCP lease, but the `[wire] PROV received` ack raced the `cat`
# attaching to the tty and never made it into the window (see wire_provision_dut).
LEASE_NO_ACK = (
    "ASSOCIATED -> 4-way\n"
    "4-way: diag=3f (parse=1 mic=1 install=1 ack=1 secure=1 micok=1)\n"
    "*** 4-WAY COMPLETE — CCMP KEYS INSTALLED, LINK UP ***\n"
    "DHCP reply: type=5 yiaddr=192.168.60.141\n"
    "*** DHCP LEASE ACQUIRED — IP 192.168.60.141 over heapless WiFi ***\n"
    "*** TCP LISTEN on 192.168.60.141:443 — heapless server ***\n"
)
ACK_NO_LEASE = "[wire] PROV received\nASSOCIATED -> 4-way\n(association stalls, no lease)\n"
SILENT_SERIAL = "(idle; neither ack nor lease)\n"


class WireRes:
    """Feeds wire_provision_dut one scripted serial capture via ssh_serialized."""

    def __init__(self, serial):
        self._serial = serial
        self.calls = []

    def ssh_serialized(self, cmd, capture=False, timeout=None, lock_dir=None):
        self.calls.append(cmd)
        return FakeProc(stdout=self._serial, returncode=0)


def test_wire_provision_lease_is_success_even_without_the_ack():
    # The false-failure we hit on the bench: lease present, ack missing → still success.
    url = wire_provision_dut(WireRes(LEASE_NO_ACK), "amd-rig-ap", "amd-rig-provision", timeout=5)
    assert url == "http://192.168.60.141/"


def test_wire_provision_accepts_tcp_listen_ip_when_already_leased():
    # An already-provisioned DUT re-PROV'd while it still holds its lease prints no fresh
    # "LEASE ACQUIRED", but the server's "TCP LISTEN on <ip>:443" still carries the IP.
    serial = (
        "ASSOCIATED -> 4-way\n"
        "4-WAY COMPLETE — CCMP KEYS INSTALLED, LINK UP\n"
        "*** TCP LISTEN on 192.168.60.141:443 — heapless server ***\n"
    )
    url = wire_provision_dut(WireRes(serial), "amd-rig-ap", "pw", timeout=5)
    assert url == "http://192.168.60.141/"


def test_wire_provision_accepts_re_received_on_a_board_already_joined():
    # Firmware that persists WiFi credentials rejoins on its own after a reset; a PROV for
    # that same network keeps the link and answers with its IP at once. The reader must be
    # attached before the PROV is written, or that one line is missed.
    serial = (
        "[t=12001] [wire] PROV received (ssid=amd-rig-ap) — already joined, link kept; "
        "PROV re-received at IP 169.254.100.23\n"
    )
    res = WireRes(serial)
    url = wire_provision_dut(res, "amd-rig-ap", "pw", timeout=5)
    assert url == "http://169.254.100.23/"
    # One descriptor reads and writes: the read loop is running before the PROV write.
    script = shlex.split(res.calls[0])[2]
    assert script.count("os.open(") == 1  # one open (each open toggles DTR)
    assert "now - start >= 0.5" in script  # the write waits until the reader is running


def test_wire_provision_no_ack_no_lease_reports_prov_not_received():
    with pytest.raises(HarnessError) as e:
        wire_provision_dut(WireRes(SILENT_SERIAL), "amd-rig-ap", "pw", timeout=5)
    assert "never acked" in str(e.value)


def test_wire_provision_ack_but_no_lease_reports_no_lease():
    with pytest.raises(HarnessError) as e:
        wire_provision_dut(WireRes(ACK_NO_LEASE), "amd-rig-ap", "pw", timeout=5)
    assert "never got a DHCP lease" in str(e.value)


def test_wire_provision_rejects_ssid_with_space():
    with pytest.raises(HarnessError) as e:
        wire_provision_dut(WireRes(LEASE_NO_ACK), "has space", "pw", timeout=5)
    assert "space" in str(e.value)


def test_ble_advertising_accepts_either_boot_marker():
    # The one-shot line, or the periodic status line in Advertising (6) / Connected (7):
    # the netstack's non-blocking serial can drop the one-shot line in the boot burst.
    assert ble_advertising('[ble] advertising "Led Widget" as d8:e6 (Improv)')
    assert ble_advertising("[t=4649] [ble] link state=6 connected=0 leased=0")
    assert ble_advertising("[t=9] [ble] link state=7 connected=1 leased=0")
    # Still bringing the controller up (states 0..5, 8..12): not yet advertising.
    assert not ble_advertising("[t=1] [ble] link state=5 connected=0 leased=0")
    assert not ble_advertising("[t=1] [ble] link state=12 connected=0 leased=0")
    assert not ble_advertising("")


# --- stop_on_match: the generated reader, run for real under sh --------------------

# A console that keeps printing until its own 20 s bound (the fake DUT's periodic lines).
_TICKS = "i=0; while [ $i -lt 200 ]; do printf 'tick\\n'; sleep 0.1; i=$((i+1)); done"


def _run_wrapped(cmd: str, timeout: float = 30.0):
    t0 = time.monotonic()
    p = subprocess.run(
        ["sh", "-c", cmd.replace("python3 ", sys.executable + " ", 1)],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return p, time.monotonic() - t0


def test_stop_on_match_ends_the_capture_after_the_grace():
    # Leases at ~0.3 s, then keeps printing until the 20 s bound.
    capture = (
        "printf 'boot\\n'; sleep 0.3; printf '*** TCP LISTEN on 10.42.0.5:443 ***\\n'; " + _TICKS
    )
    p, took = _run_wrapped(stop_on_match(capture, provision._JOINED_LINE, 1.0))
    assert p.returncode == 0
    assert "TCP LISTEN on 10.42.0.5:443" in p.stdout and "tick" in p.stdout
    assert took < 6.0  # not the 20 s bound


def test_stop_on_match_without_a_match_runs_to_the_capture_bound_and_keeps_its_rc():
    capture = "printf 'assoc\\n'; sleep 1.0; printf 'no lease\\n'; exit 7"
    p, took = _run_wrapped(stop_on_match(capture, provision._JOINED_LINE, 0.5))
    assert p.returncode == 7
    assert p.stdout == "assoc\nno lease\n"
    assert took >= 1.0


def test_stop_on_match_never_kills_a_capture_without_a_match():
    # Its output ends before the process does: the exit code is still the capture's own.
    p, _ = _run_wrapped(stop_on_match("exec >&-; sleep 0.5; exit 7", "LEASE", 0.5))
    assert p.returncode == 7


def test_stop_on_match_survives_a_capture_that_is_gone_before_the_kill():
    # What macOS does for a process that has just ended: killpg says EPERM.
    argv = shlex.split(stop_on_match("echo LEASE; sleep 0.3", "LEASE", 0.0))
    eperm = "import os\ndef no(*a): raise PermissionError(1, 'Operation not permitted')\nos.killpg = no\n"
    p = subprocess.run([sys.executable, "-c", eperm + argv[2], *argv[3:]], capture_output=True)
    assert (p.returncode, p.stdout) == (0, b"LEASE\n"), p.stderr


def test_stop_on_match_ignores_matches_before_the_arm_line():
    # A lease line left over from the previous boot must not end this boot's capture.
    capture = (
        "printf 'DHCP LEASE ACQUIRED old\\n'; sleep 1.2; printf 'SPI_FAST_FLASH_BOOT\\n'; "
        "sleep 0.3; printf '[t=7000] *** DHCP LEASE ACQUIRED — IP 10.0.0.2 ***\\n'; " + _TICKS
    )
    p, took = _run_wrapped(
        stop_on_match(capture, "DHCP LEASE ACQUIRED", 0.3, arm="SPI_FAST_FLASH_BOOT")
    )
    assert p.returncode == 0 and "IP 10.0.0.2" in p.stdout
    assert 1.4 <= took < 6.0


def test_stop_on_match_keeps_the_command_visible_to_serial_capture():
    import serial_capture

    wrapped = stop_on_match("hitl-monitor --reset --seconds 40", "LEASE", 2.0, arm="BOOT")
    assert serial_capture.needs_port(wrapped)
    assert shlex.split(wrapped)[3] == "hitl-monitor --reset --seconds 40"


def test_wire_provision_stops_on_the_joined_line():
    res = WireRes(LEASE_NO_ACK)
    wire_provision_dut(res, "amd-rig-ap", "pw", timeout=60)
    argv = shlex.split(res.calls[0])
    assert argv[:2] == ["python3", "-c"]
    assert argv[3:7] == ["/dev/ttyACM0", "amd-rig-ap", "pw", "60"]
    assert argv[-1] == provision._JOINED_LINE


def test_wire_provision_can_keep_the_fixed_capture():
    # live_latency keeps the whole window after the PROV (no early stop at the join).
    res = WireRes(LEASE_NO_ACK)
    url = wire_provision_dut(res, "amd-rig-ap", "pw", timeout=60, stop_when_joined=False)
    assert url == "http://192.168.60.141/"
    assert shlex.split(res.calls[0])[-1] == r"(?!)"


def test_wire_provision_uses_the_port_so_serial_capture_pauses():
    import serial_capture

    res = WireRes(LEASE_NO_ACK)
    wire_provision_dut(res, "amd-rig-ap", "pw", timeout=60)
    assert serial_capture.needs_port(res.calls[0])


def test_wire_script_compiles():
    compile(provision._WIRE_PY, "wire_py", "exec")


def test_wire_provision_no_ack_names_the_device_written_to():
    # train 1226-452 (rig-1 c6-711f48): the lamp printed for the whole 60 s but never
    # read the PROV. The rig side now stops after WIRE_ACK_S and says where it wrote.
    serial = (
        "[mt] st unsynced now=8256617\n"
        "[wire] wrote the PROV line (31 bytes) to /dev/ttyACM0 -> /dev/ttyACM3 "
        "(char dev 166:3, USB serial 02:00:00:71:1F:48, port 3-2.4)\n"
        "[wire] kernel out-queue 0.5 s after the write: 0 bytes\n"
        "[mt] st unsynced now=10263009\n"
        "[wire] NO ACK within 8s of writing the PROV line to /dev/ttyACM0 -> /dev/ttyACM3 "
        "(char dev 166:3, USB serial 02:00:00:71:1F:48, port 3-2.4); kernel out-queue 0 bytes "
        "(they left the host: the lamp received or dropped them)\n"
    )
    with pytest.raises(HarnessError) as e:
        wire_provision_dut(WireRes(serial), "hitl-rig-1", "pw", timeout=60)
    msg = str(e.value)
    assert "never acked" in msg and "/dev/ttyACM3" in msg and "out-queue 0 bytes" in msg


# --- a DUT left in its update loader after the flash (rig-4 XIAOs, 1226-455/457) -----

_XIAO_FLASH_TAIL = (
    "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
    "[board] xiao-c6 applied (saved for the next boot)\n"
    "[t=358] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0 pc_from=rom\n"
    "[t=358] [loader] app rolled back by a power cut during its verify window: retrying it once\n"
    "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
    "[wifi] TXATTEN 20 dB (power byte 0x04)\n"
    "[t=356] [loader] recovery: reason=rolled_back last=\n"
    "[t=5001] [loader] status reason=rolled_back session=0 offset=0/0 leased=0 ws=0\n"
    "hitl-flash: DUT board xiao-c6 applied\n"
)


def test_loader_reason_reads_the_latest_boot():
    assert provision.loader_reason(_XIAO_FLASH_TAIL) == "rolled_back"
    # the one-retry line alone is not the loader serving
    assert provision.loader_reason(_XIAO_FLASH_TAIL.split("[wifi]")[0]) is None
    assert (
        provision.loader_reason(_XIAO_FLASH_TAIL + "[ota] healthy after 20000 ms: marked valid\n")
        is None
    )
    assert provision.loader_reason("") is None


def test_check_flash_names_the_unit_and_reason_as_rig_trouble():
    import verdict_core

    res = types.SimpleNamespace(_unit="c6-86ff9c", server="http://hitl-rig-4:8087")
    proc = types.SimpleNamespace(returncode=0, stdout=_XIAO_FLASH_TAIL, stderr="")
    with pytest.raises(provision.DutInLoaderError) as ei:
        provision.check_flash(proc, res=res)
    msg = str(ei.value)
    assert "c6-86ff9c" in msg and "reason=rolled_back" in msg
    assert verdict_core.classify_attempt(
        "reserved: id=ab on http://hitl-rig-4:8087 unit=c6-70d350 class=pr-ci\n"
        f"provision.DutInLoaderError: {msg}\n"
    ) == ("rig", "dut_in_loader on hitl-rig-4")
    # the rig side's own line (hitl-flash rc=4) reads the same
    proc = types.SimpleNamespace(
        returncode=4,
        stdout="",
        stderr="hitl-flash: RIG: DUT c6-86ff9c (/dev/ttyACM0) came up in its update loader "
        "after the flash (reason=rolled_back), not the app\n",
    )
    with pytest.raises(provision.DutInLoaderError, match="c6-86ff9c.*reason=rolled_back"):
        provision.check_flash(proc, res=res)
    # a healthy flash passes through
    ok = types.SimpleNamespace(returncode=0, stdout=_XIAO_FLASH_TAIL.split("[wifi]")[0], stderr="")
    assert provision.check_flash(ok, res=res) is ok


def test_check_flash_fails_firmware_that_falls_back_by_itself():
    import verdict_core

    res = types.SimpleNamespace(_unit="c6-107950", server="http://hitl-rig-1:8087")
    panic = (
        "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
        "[t=402] [loader] app boot died at step 7 (netstack) reset=4 pc=0x42001234 exc=7 pc_from=panic\n"
        "[t=402] [loader] recovery: reason=rolled_back last=\n"
    )
    proc = types.SimpleNamespace(returncode=0, stdout=panic, stderr="")
    with pytest.raises(provision.FlashError) as ei:
        provision.check_flash(proc, res=res)
    msg = str(ei.value)
    assert msg.startswith("FAIL:") and "reset=4" in msg and "c6-107950" in msg
    kind, _ = verdict_core.classify_attempt(
        "reserved: id=ab on http://hitl-rig-1:8087 unit=c6-107950 class=pr-ci\n"
        f"provision.FlashError: {msg}\n"
    )
    assert kind != "rig"
    # hitl-flash's own FAIL line (rc=5) reads the same
    proc = types.SimpleNamespace(
        returncode=5,
        stdout="",
        stderr="hitl-flash: FAIL: the flashed firmware on DUT c6-107950 (/dev/ttyACM0) did not "
        "stay up: it fell back to its update loader (reason=crash_loop)\n",
    )
    with pytest.raises(provision.FlashError, match="crash_loop"):
        provision.check_flash(proc, res=res)
    # an app-less bundle: the loader serving is expected
    provision.check_not_in_loader("[loader] recovery: reason=no_app last=\n", res, expect_app=False)
    with pytest.raises(provision.DutInLoaderError):
        provision.check_not_in_loader("[loader] recovery: reason=no_app last=\n", res)


def test_tty_probe_tells_a_dead_serial_node_from_a_live_one(tmp_path):
    # The probe a silent board gets before its reset (rig-5 12-28: the board came back as
    # ttyACM5 while the reservation still read ttyACM6): an unopenable node says so.
    def probe(tty):
        env = dict(os.environ, HITL_TTY=tty)
        return subprocess.run(
            ["bash", "-c", provision.TTY_PROBE], env=env, capture_output=True, text=True
        ).stdout

    assert "[tty-probe] /dev/null open ok" in probe("/dev/null")
    gone = str(tmp_path / "ttyACM6")
    assert f"[tty-probe] {gone} open failed errno 2" in probe(gone)
    assert provision.SILENT_RESET.startswith(provision.TTY_PROBE)
    assert provision.SILENT_RESET.endswith("hitl-monitor --reset --seconds 12")
