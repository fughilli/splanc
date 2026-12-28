"""Offline tests: the rig-side scripts that own a player's console decode its deferred-log
records (led_freeze_probe, rejoin_probe, mesh_serial_bridge, hitl_device_cert's race
script, wired provisioning), with the decoder shipped beside them. Each runs against a
fake player console (deflog_fake) instead of a board."""

from __future__ import annotations

import contextlib
import importlib
import io
import json
import os
import re
import select
import socket
import subprocess
import sys
import threading
import time
from unittest import mock

import deflog_fake as fake
import deflog_live
import dut_console
import serial_capture as sc


def _image():
    img = fake.Image()
    recs = {
        "a": img.record(b"[a] n=%d %s\n", ("i", -3), ("S", b"by-offset")),
        "fx1": img.record(b"[fx] t=%.2f frame=%u\n", ("f", 1.5), ("u", 90)),
        "fx2": img.record(b"[fx] t=%.2f frame=%u\n", ("f", 1.6), ("u", 91)),
        "boot": img.record(b"[boot] reset_reason=%s\n", ("S", b"USB (11)")),
    }
    return img, recs


def _fresh(name: str, serial_mod):
    """Import harness module `name` against a fake `serial` (a new copy each time)."""
    sys.modules.pop(name, None)
    with mock.patch.dict(sys.modules, {"serial": serial_mod}):
        return importlib.import_module(name)


# -- shipping ------------------------------------------------------------------------------


def test_console_readers_get_the_decoder_shipped_beside_them():
    for name in ("led_freeze_probe.py", "rejoin_probe.py", "mesh_serial_bridge.py"):
        extra = sc.console_companions([f"/r/{name}", "/r/other.py"])
        assert sorted(os.path.basename(p) for p in extra) == ["deflog_live.py", "logstrings.py"]
        assert all(os.path.exists(p) for p in extra)
    assert sc.console_companions(["/r/bundle.tar", "/r/hitl_improv.py"]) == []


def test_reservation_scp_to_and_put_add_the_decoder():
    import hitl_client

    res = object.__new__(hitl_client.Reservation)
    res._tmp = "/tmp/hitl-x"
    calls = []
    res._scp = lambda locals_, dest, targets: calls.append((list(locals_), dest, list(targets)))
    got = res.scp_to(["/l/mesh_serial_bridge.py", "/l/improv.py"])
    assert got == ["/tmp/hitl-x/mesh_serial_bridge.py", "/tmp/hitl-x/improv.py"]
    (locals_, dest, targets), = calls
    assert dest == "/tmp/hitl-x/"
    assert {os.path.basename(p) for p in locals_} == {
        "mesh_serial_bridge.py",
        "improv.py",
        "deflog_live.py",
        "logstrings.py",
    }
    assert "/tmp/hitl-x/deflog_live.py" in targets
    calls.clear()
    res.scp_to(["/l/bundle.tar"])
    assert calls == [(["/l/bundle.tar"], "/tmp/hitl-x/", ["/tmp/hitl-x/bundle.tar"])]
    calls.clear()
    res.put("/l/rejoin_probe.py")
    assert [os.path.basename(p) for p in calls[0][0]] == ["deflog_live.py", "logstrings.py"]
    assert calls[1] == (["/l/rejoin_probe.py"], "/tmp/hitl-x/rejoin_probe.py", ["/tmp/hitl-x/rejoin_probe.py"])


# -- deflog_live.Reader --------------------------------------------------------------------


def test_reader_lines_decode_and_keep_arrival_stamps():
    img, r = _image()
    board = fake.Board([], img.string, img.build)
    rd = deflog_live.Reader(board.written, clock=lambda: 50.0)
    out = rd.feed(b"plain\r\n" + fake.frame(r["a"]) + b"tail\n", 10.0)
    for t in range(20):  # the board's answers
        out += rd.feed(board.read(4096), 11.0 + t)
    out += rd.close(40.0)
    lines = [ln for _, ln in out if not ln.startswith(("[log]", "[logstr]"))]
    assert lines == ["plain", "[a] n=-3 by-offset", "tail"]
    assert dict((ln, t) for t, ln in out)["[a] n=-3 by-offset"] == 10.0


def test_reader_raw_and_without_the_decoder():
    img, r = _image()
    rd = deflog_live.Reader(None, decode=False)
    assert not rd.decoding and rd.error == "decoding off"
    out = rd.feed(b"x\n" + fake.frame(r["a"]) + b"\n", 1.0)
    assert out[0] == (1.0, "x") and "\x02" in out[1][1]
    with mock.patch.object(deflog_live, "logstrings", None):
        rd = deflog_live.Reader(None)
    assert not rd.decoding and rd.error == "no logstrings module"


def test_reader_falls_back_to_raw_on_a_decoder_failure():
    rd = deflog_live.Reader(lambda b: None)
    rd.live.feed = mock.Mock(side_effect=RuntimeError("boom"))
    rd.feed(b"abc\n", 1.0)
    assert not rd.decoding and "RuntimeError: boom" in rd.error
    assert rd.feed(b"def\n", 2.0) == [(2.0, "def")]


# -- led_freeze_probe ----------------------------------------------------------------------


def test_led_freeze_probe_reads_fx_records():
    img, r = _image()
    script = [b"boot text\n", fake.frame(r["fx1"]), fake.frame(r["a"]), fake.frame(r["fx2"])]
    board = fake.Board(script, img.string, img.build, read_size=7)
    smod = fake.serial_module({"/dev/fake": board})
    probe = _fresh("led_freeze_probe", smod)
    assert probe.Reader is deflog_live.Reader
    p = smod.Serial("/dev/fake", timeout=0.01)
    tmax, fmax, frames = probe.read_window(probe.Lines(p), 1.5)
    assert (round(tmax, 2), fmax, frames) == (1.6, 91, [90, 91])
    assert board.lines[0] == "LOG ID"


# -- rejoin_probe --------------------------------------------------------------------------


def test_rejoin_probe_console_decodes_the_boot_and_finds_the_lease():
    img, r = _image()
    lease = "[t=900] *** DHCP LEASE ACQUIRED — IP 10.9.8.7 over heapless WiFi ***\n"
    script = [b"ESP-ROM:esp32c6\n", fake.frame(r["boot"]), lease.encode()]
    board = fake.Board(script, img.string, img.build, read_size=5)
    smod = fake.serial_module({"/dev/fake": board})
    probe = _fresh("rejoin_probe", smod)
    with mock.patch.dict(sys.modules, {"serial": smod}):
        con = probe.Console("/dev/fake")
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:  # waitfor-exempt: in-process test wait
            got = [ln for _, ln in con.snapshot()]
            if any("LEASE" in ln for ln in got):
                break
            time.sleep(0.02)
        assert con.write(b"CLOCK RESTART\n")
        time.sleep(0.1)
        con.finish()
    got = [ln for _, ln in con.snapshot()]
    assert "[boot] reset_reason=USB (11)" in got
    boot = got.index("[boot] reset_reason=USB (11)")
    assert any(m in got[boot] for m in probe.BOOT_MARKERS)
    m = [probe.LEASE_RE.search(ln) for ln in got]
    assert [x.group(2) for x in m if x] == ["10.9.8.7"]
    assert boot < [i for i, x in enumerate(m) if x][0]
    assert "CLOCK RESTART" in board.lines and board.lines[0] == "LOG ID"


# -- mesh_serial_bridge --------------------------------------------------------------------


class _SlowStdin:
    """stdin that sends `lines` after `delay` s, then EOF."""

    def __init__(self, lines, delay):
        self.lines, self.delay = lines, delay

    def __iter__(self):
        time.sleep(self.delay)
        yield from self.lines


def _bridge(board, *args):
    smod = fake.serial_module({"/dev/fake": board})
    br = _fresh("mesh_serial_bridge", smod)
    out = io.StringIO()
    argv = ["mesh_serial_bridge.py", "--port", "/dev/fake", "--seconds", "5", *args]
    with mock.patch.object(sys, "argv", argv), mock.patch.object(
        sys, "stdin", _SlowStdin(["MESH STATUS\n"], 1.0)
    ), contextlib.redirect_stdout(out):
        assert br.main() == 0
    return out.getvalue().splitlines()


def test_mesh_serial_bridge_forwards_records_as_text():
    img, r = _image()
    script = [b"[mesh] text line\n", fake.frame(r["a"]), b"after\n"]
    board = fake.Board(script, img.string, img.build, read_size=4)
    lines = _bridge(board)
    body = [ln.split(" ", 1)[1] for ln in lines]
    assert body[0] == "#bridge up"
    assert "[a] n=-3 by-offset" in body
    assert body.index("[mesh] text line") < body.index("[a] n=-3 by-offset") < body.index("after")
    assert body[-1] == "#bridge down"
    assert all(re.match(r"^\d+ ", ln) for ln in lines)
    assert "MESH STATUS" in board.lines and board.lines[0] == "LOG ID"


def test_mesh_serial_bridge_raw_forwards_bytes_and_says_so():
    img, r = _image()
    board = fake.Board([b"hello\n", fake.frame(r["a"]) + b"\n"], img.string, img.build)
    body = [ln.split(" ", 1)[1] for ln in _bridge(board, "--raw")]
    assert "#bridge records not decoded (decoding off)" in body
    assert "hello" in body
    assert "LOG ID" not in board.lines


# -- dut_console.python_cmd + hitl_device_cert's race script -------------------------------


def _run_sh(cmd: str, timeout: float = 30.0, **kw):
    return subprocess.run(
        ["sh", "-c", cmd.replace("python3 ", sys.executable + " ", 1)],
        capture_output=True,
        text=True,
        timeout=timeout,
        **kw,
    )


def test_python_cmd_installs_the_decoder_and_passes_args():
    script = "import sys\nfrom deflog_live import Reader\nprint(Reader.__name__, sys.argv[1:])\n"
    p = _run_sh(dut_console.python_cmd(script, ["a b", "-", "c'd"]))
    assert p.returncode == 0, p.stderr
    assert p.stdout.strip() == "Reader ['a b', '-', \"c'd\"]"


def test_device_cert_race_script_decodes_the_console():
    import hitl_device_cert

    img, r = _image()
    board = fake.Board([b"booted\n", fake.frame(r["a"])], img.string, img.build)
    # A socketpair stands in for the tty (the script takes "fd:<n>"): a macOS pty
    # drops input here, and the rig's console is a Linux cdc-acm tty anyway.
    mine, theirs = socket.socketpair()
    stop = threading.Event()

    def pump():
        sent_lease = None
        while not stop.is_set():
            if select.select([mine], [], [], 0.02)[0]:
                data = mine.recv(4096)
                if not data:
                    return
                board.written(data)
            data = board.read(4096)
            if data:
                mine.sendall(data)
            # The lease once the record's strings were asked (and answered, 0.5 s on).
            if sent_lease is None and any(ln.startswith("LOGSTR") for ln in board.lines):
                sent_lease = time.monotonic()
            if sent_lease and time.monotonic() - sent_lease > 0.5:
                lease = "*** DHCP LEASE ACQUIRED — IP 10.1.2.3 over heapless WiFi ***\n"
                with board.lock:  # a unit of its own: never inside an answer
                    board.script.append(lease.encode())
                sent_lease = float("inf")

    th = threading.Thread(target=pump, daemon=True)
    th.start()
    try:
        fd = theirs.fileno()
        cmd = dut_console.python_cmd(hitl_device_cert.RACE_SCRIPT, [f"fd:{fd}", "ssid", "pw", "0", "10"])
        p = _run_sh(cmd, pass_fds=(fd,))
    finally:
        stop.set()
        th.join(2)
        mine.close()
        theirs.close()
    m = re.search(r"^RACE_JSON (.*)$", p.stdout, re.M)
    assert m, p.stdout + p.stderr
    out = json.loads(m.group(1))
    assert out["ip"] == "10.1.2.3", (out, p.stderr)
    serial = [re.sub(r"^\s*-?[\d.]+ ", "", ln).strip() for ln in out["serial"]]
    assert "booted" in serial and "[a] n=-3 by-offset" in serial, serial
    assert "PROV ssid pw" in board.lines and "LOG ID" in board.lines
