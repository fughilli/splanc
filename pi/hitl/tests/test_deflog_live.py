"""Offline tests for the rig's deferred-log readers: deflog_live (the live-port layer on
tools/logstrings.py), the always-on logger (serial_capture.REMOTE_LOGGER), the console
exchange (dut_console) and the rig image's hitl-monitor (pi/hitl/nix/container.nix),
each against a fake player console (deflog_fake) instead of a board."""

from __future__ import annotations

import base64
import io
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import threading
import time
from unittest import mock


import deflog_fake as fake
import deflog_live
import dut_console
import logstrings as ls
import serial_capture as sc

HERE = os.path.dirname(os.path.abspath(__file__))


def _image():
    img = fake.Image()
    recs = {
        "a": img.record(b"[a] n=%d %s\n", ("i", -3), ("S", b"by-offset")),
        "b": img.record(b"[b] %.1fC %s\n", ("f", 28.75), ("s", b"inline")),
        "c": img.record(b"[c] %lu%%\n", ("u", 90)),
    }
    return img, recs


class Port:
    """A Live on a fake board, driven by hand: what it writes goes to the board."""

    def __init__(self, board, **kw):
        self.board = board
        self.live = deflog_live.Live(board.written, **kw)
        self.t = 1000.0

    def feed(self, data: bytes, dt: float = 0.01):
        self.t += dt
        return self.live.feed(data, self.t)

    def pump(self, steps: int = 20, dt: float = 0.01):
        """Read what the board has (its answers) until quiet."""
        out = []
        for _ in range(steps):
            data = self.board.read(4096)
            out += self.feed(data, dt) if data else self.live.poll(self.t + dt)
            self.t += dt
        return out


def text(pieces) -> str:
    return "".join(s for _, s in pieces)


PROTOCOL = re.compile(r"\[logstr\] \d+ (?:[0-9a-f]*|\?)\n|\[log\] build=[^\n]*\n")


def strip_protocol(s: str) -> str:
    """Drop the board's answers to the reader (build + LOGSTR lines), wherever they
    landed (the fake board answers between any two reads, even mid-line)."""
    return PROTOCOL.sub("", s)


# -- deflog_live.Live ----------------------------------------------------------------------


def test_frames_interleaved_with_text_decode_via_logstr():
    img, r = _image()
    board = fake.Board([], img.string, img.build)
    p = Port(board)
    stream = (
        b"ESP-ROM:esp32c6-20220919\r\n"
        + fake.frame(r["a"])
        + b"plain line\n"
        + fake.frame(fake.text_record(b"[t] text record\n"))
        + fake.frame(r["b"])
        + fake.frame(r["c"])
    )
    out = p.feed(stream) + p.pump()
    assert strip_protocol(text(out)) == (
        "ESP-ROM:esp32c6-20220919\r\n[a] n=-3 by-offset\nplain line\n[t] text record\n"
        "[b] 28.8C inline\n[c] 90%\n"
    )
    # The build first, then batched lookups (not one round trip per string).
    assert board.lines[0] == "LOG ID"
    assert all(ln.startswith("LOGSTR ") for ln in board.lines[1:])
    assert len(board.lines) <= 3


def test_plain_text_never_writes_to_the_port():
    board = fake.Board([], lambda o: None, (1, 2, 3))
    p = Port(board)
    out = p.feed(b"just a console\nwith \x01 bytes\n") + p.pump()
    assert text(out) == "just a console\nwith \x01 bytes\n"
    assert board.lines == []


def test_partial_frames_across_reads_byte_by_byte():
    img, r = _image()
    script = [fake.frame(r["a"]), b"mid\n", fake.frame(r["b"])]
    board = fake.Board(script, img.string, img.build, read_size=1)
    p = Port(board)
    out = p.pump(steps=1000)
    assert strip_protocol(text(out)) == "[a] n=-3 by-offset\nmid\n[b] 28.8C inline\n"


def test_corrupt_frame_is_shown_not_lost():
    img, r = _image()
    bad = bytearray(fake.frame(r["c"]))
    bad[-1] ^= 0x5A  # CRC fails
    board = fake.Board([], img.string, img.build)
    p = Port(board)
    out = p.feed(bytes(bad) + b"\n" + b"z" * 200 + b"\nafter\n" + fake.frame(r["c"])) + p.pump()
    s = strip_protocol(text(out))
    assert s.startswith("\x02")  # the would-be frame start, as text
    assert s.endswith("after\n[c] 90%\n")
    assert p.live.bad_frames >= 1


def test_stray_frame_start_in_a_quiet_console_is_text():
    board = fake.Board([], lambda o: None, (1, 2, 3))
    p = Port(board)
    out = p.feed(b"a\x02\x40quiet\n")  # 0x02 then a "length" the rest can't fill
    assert text(out) == "a"
    out = p.pump(steps=60, dt=0.02)  # > STALE_FRAME_S of quiet
    assert text(out) == "\x02\x40quiet\n"


def test_utf8_split_across_reads():
    board = fake.Board([], lambda o: None, (1, 2, 3))
    p = Port(board)
    b = "DHCP LEASE ACQUIRED — IP\n".encode()
    cut = b.index("—".encode()) + 1
    out = p.feed(b[:cut]) + p.feed(b[cut:])
    assert text(out) == "DHCP LEASE ACQUIRED — IP\n"


def test_stamps_are_arrival_times_not_answer_times():
    img, r = _image()
    board = fake.Board([], img.string, img.build)
    p = Port(board)
    held = p.feed(fake.frame(r["a"]) + b"next\n", dt=0)
    t_arrived = p.t
    assert held == []  # waiting on strings
    out = p.pump(steps=30, dt=0.05)  # the answers take a while
    got = [(t, s) for t, s in out if s.startswith(("[a]", "next"))]
    assert [s for _, s in got] == ["[a] n=-3 by-offset\n", "next\n"]
    assert all(t == t_arrived for t, _ in got)


def test_deaf_board_gives_up_with_the_record_bytes():
    img, r = _image()
    board = fake.Board([], img.string, img.build, answer=False)
    p = Port(board, retry_s=0.2, give_up_s=0.6)
    out = p.feed(fake.frame(r["a"]) + b"after\n") + p.pump(steps=10, dt=0.1)
    s = strip_protocol(text(out))
    off = img.at[b"[a] n=%d %s\n"]
    assert s == f"<?fmt @{off:#x} rec={r['a'].hex()}>\nafter\n"
    assert sum(ln.startswith("LOGSTR") for ln in board.lines) >= 2  # re-asked first
    # The next record on that string doesn't wait again.
    assert strip_protocol(text(p.feed(fake.frame(r["a"])))).startswith("<?fmt")


def test_unknown_offset_answer_shows_the_record():
    img, r = _image()
    board = fake.Board([], lambda off: None, img.build)  # every answer is "?"
    p = Port(board)
    out = p.feed(fake.frame(r["c"]) + b"x\n") + p.pump()
    off = img.at[b"[c] %lu%%\n"]
    assert strip_protocol(text(out)) == f"<?fmt @{off:#x} rec={r['c'].hex()}>\nx\n"


def test_port_lost_flushes_held_and_partial_frame():
    img, r = _image()
    board = fake.Board([], img.string, img.build, answer=False)
    p = Port(board)
    f = fake.frame(r["b"])
    out = p.feed(fake.frame(r["c"]) + f[:5])
    out += p.live.port_lost(p.t)
    s = text(out)
    assert "<?fmt" in s and r["c"].hex() in s
    assert f"<?partial frame {f[:5].hex()}>" in s
    # After the reopen the build is asked again before any string.
    board.lines.clear()
    board.answer = True
    out = p.feed(fake.frame(r["c"])) + p.pump()
    assert board.lines[0] == "LOG ID"
    assert strip_protocol(text(out)) == "[c] 90%\n"


def test_string_cache_per_build_skips_the_questions():
    img, r = _image()
    with tempfile.TemporaryDirectory() as d:
        board = fake.Board([], img.string, img.build)
        p = Port(board, cache_dir=d)
        p.feed(fake.frame(r["a"]))
        p.pump()
        p.live.close(p.t)
        assert os.listdir(d)
        board2 = fake.Board([], img.string, img.build)
        q = Port(board2, cache_dir=d)
        out = q.feed(fake.frame(r["a"])) + q.pump()
        assert strip_protocol(text(out)) == "[a] n=-3 by-offset\n"
        assert board2.lines == ["LOG ID"]  # the build only: every string came from the cache


def _fixture():
    with open(os.path.join(HERE, "testdata", "deflog_capture.json")) as f:
        fx = json.load(f)
    strings = {int(k): bytes.fromhex(v) for k, v in fx["strings"].items()}
    return bytes.fromhex(fx["raw_hex"]), strings, ls.BuildId.parse(fx["build"]), fx["text"]


def test_real_capture_decodes_via_logstr_like_the_table():
    raw, strings, build, want = _fixture()
    rng = random.Random(7)
    # Random read sizes: frames split anywhere (the answers still come between frames).
    board = fake.Board(fake.units(raw), strings.get, build, read_size=lambda: rng.randint(1, 64))
    p = Port(board)
    out = p.pump(steps=400)
    assert strip_protocol(text(out)) == want
    assert p.live.gave_up == 0


# -- the always-on logger (REMOTE_LOGGER) ----------------------------------------------------


def _logger_ns():
    ns: dict = {"__name__": "hitl_serial_logger"}
    exec(compile(sc.REMOTE_LOGGER, "logger.py", "exec"), ns)
    return ns


def _run_capture(board, seconds: float = 1.5, ns=None):
    ns = ns or _logger_ns()
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "dut0.log")
        log = ns["Log"](path)
        stop = threading.Event()
        with mock.patch.dict(sys.modules, {"serial": fake.serial_module({"/dev/fake": board})}):
            t = threading.Thread(target=ns["capture"], args=("/dev/fake", log, stop))
            t.start()
            time.sleep(seconds)
            stop.set()
            t.join(10)
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
        return lines, os.listdir(d)


def test_logger_decodes_records_before_line_splitting():
    img, r = _image()
    f = fake.frame(r["a"]) + fake.frame(r["b"])
    script = [b"[boot] reset_reason=USB (11)\r\n", f, b"tail text", b" done\n"]
    board = fake.Board(script, img.string, img.build, read_size=5)
    lines, files = _run_capture(board)
    body = [ln.split(" ", 1)[1] for ln in lines]
    assert "[boot] reset_reason=USB (11)" in body
    assert "[a] n=-3 by-offset" in body
    assert "[b] 28.8C inline" in body
    assert "tail text done" in body
    assert body.index("[a] n=-3 by-offset") < body.index("tail text done")
    for ln in lines:
        assert re.match(r"^\d\d:\d\d:\d\d\.\d{3}Z ", ln)
    assert any(n.startswith("logstrings-") for n in files)  # the per-build cache
    assert board.lines[0] == "LOG ID"


def test_logger_without_the_decoder_captures_raw():
    ns = _logger_ns()
    ns["deflog_live"] = None
    ns["DECODER_ERR"] = "ImportError: test"
    board = fake.Board([b"hello\n"], lambda o: None, (1, 2, 3))
    lines, _ = _run_capture(board, 0.8, ns)
    body = [ln.split(" ", 1)[1] for ln in lines]
    assert "hello" in body
    assert any("NOT decoded" in b for b in body)


def test_install_cmd_ships_the_decoder_beside_the_logger():
    src = sc.decoder_sources()
    assert set(src) == {"logstrings.py", "deflog_live.py"}
    assert "class Decoder" in src["logstrings.py"]
    with tempfile.TemporaryDirectory() as d:
        with mock.patch.object(sc, "PY_SELECT", f"PY={sys.executable}; "):
            cmd = sc.install_cmd(d)
        cmd = cmd.rsplit(" && ", 1)[0]  # write the files, don't start the daemon
        subprocess.run(["sh", "-c", cmd], check=True)
        assert sorted(os.listdir(d)) == ["deflog_live.py", "logger.py", "logstrings.py"]
        # The shipped logger imports the shipped decoder.
        out = subprocess.run(
            [sys.executable, "-c", "import runpy,sys; ns=runpy.run_path(sys.argv[1]); print(ns['deflog_live'] is not None, ns['DECODER_ERR'])", os.path.join(d, "logger.py")],
            capture_output=True,
            text=True,
            env={"PATH": os.environ.get("PATH", "")},
        )
        assert out.stdout.strip() == "True", out.stdout + out.stderr


# -- dut_console ---------------------------------------------------------------------------


def _run_console(board, line, seconds=1.0, lead=0.1, raw=False):
    """REMOTE_CONSOLE as the runner loads it (modules from the shipped sources)."""
    src = {"console": dut_console.REMOTE_CONSOLE, **sc.decoder_sources()}
    argv = ["x", "/dev/fake", str(seconds), str(lead), "-" if line is None else "=" + line, "0", "1" if raw else "0", ""]
    b64 = base64.b64encode(json.dumps(src).encode()).decode()
    out, err = io.TextIOWrapper(io.BytesIO(), encoding="utf-8"), io.StringIO()
    mods = {"serial": fake.serial_module({"/dev/fake": board})}
    with mock.patch.dict(sys.modules, mods), mock.patch.object(sys, "argv", ["-c", b64] + argv[1:]), mock.patch.object(
        sys, "stdout", out
    ), mock.patch.object(sys, "stderr", err):
        sys.modules.pop("deflog_live", None)
        sys.modules.pop("logstrings", None)
        try:
            exec(compile(dut_console._RUNNER, "runner", "exec"), {"__name__": "__main__"})
        finally:
            sys.modules["deflog_live"] = deflog_live
            sys.modules["logstrings"] = ls
    out.flush()
    return out.buffer.getvalue().decode("utf-8", "replace"), err.getvalue()


def test_console_exchange_decodes_and_reports():
    img, r = _image()
    board = fake.Board([b"", fake.frame(r["a"]), b"text\n"], img.string, img.build)
    out, err = _run_console(board, "LOG BENCH 500")
    assert "LOG BENCH 500" in board.lines
    assert "[a] n=-3 by-offset\n" in out
    assert fake.BENCH_LINE.decode() in out
    assert re.search(r"\[dut_console\] records=\d+ bad_frames=0 undecoded=0", err)


def test_console_exchange_raw_keeps_the_bytes():
    img, r = _image()
    f = fake.frame(r["c"])
    board = fake.Board([f], img.string, img.build)
    out, err = _run_console(board, None, seconds=0.3, raw=True)
    assert "\x02" in out and board.lines == []
    assert "records not decoded" in err


def test_exchange_cmd_keeps_the_port_visible_and_falls_back_to_cat():
    cmd = dut_console.exchange_cmd("CLOCK RESTART", 8, lead=2)
    assert sc.needs_port(cmd)  # the always-on capture pauses around it
    assert "timeout 8 cat /dev/ttyACM0 & sleep 2" in cmd  # no python3+pyserial: the old recipe
    assert len(cmd) < 100_000  # one argv string (MAX_ARG_STRLEN 128 KiB), even base64'd again
    marked = dut_console.exchange_cmd(None, 30, pidfile="/tmp/x/console_idle.pid")
    assert marked.count("echo $! > /tmp/x/console_idle.pid; ") == 2  # decoded + fallback


def test_console_exchange_ends_early_on_sigterm():
    import signal

    board = fake.Board([b"line\n"], lambda o: None, (1, 2, 3))
    timer = threading.Timer(0.3, lambda: os.kill(os.getpid(), signal.SIGTERM))
    old = signal.getsignal(signal.SIGTERM)
    t0 = time.monotonic()
    timer.start()
    try:
        out, err = _run_console(board, None, seconds=20)
    finally:
        signal.signal(signal.SIGTERM, old)
    assert time.monotonic() - t0 < 5
    assert out == "line\n" and "[dut_console] records=0" in err


# -- hitl-monitor (pi/hitl/nix/container.nix) -----------------------------------------------


def _repo_file(rel: str) -> str | None:
    for base in (os.environ.get("TEST_SRCDIR", ""), os.path.join(HERE, "..", "..", "..")):
        for cand in (os.path.join(base, "_main", rel), os.path.join(base, rel)):
            if os.path.exists(cand):
                return cand
    return None


def _monitor_script(deflog_dir: str) -> str:
    path = _repo_file("pi/hitl/nix/container.nix")
    assert path, "container.nix not in runfiles"
    src = open(path).read()
    block = src[src.index("hitlMonitor = p.writeTextFile {") :]
    body = block[block.index("text = ''") + len("text = ''") : block.index("\n    '';")]
    lines = body.split("\n")[1:]
    pad = min(len(ln) - len(ln.lstrip()) for ln in lines if ln.strip())
    script = "\n".join(ln[pad:] for ln in lines)
    return script.replace("${deflogDir}", deflog_dir).replace("${pyEnv}", "/usr")


def _run_monitor(board, *args, deflog_dir: str | None = None, hide_decoder: bool = False):
    with tempfile.TemporaryDirectory() as d:
        if deflog_dir is None:
            for name, s in sc.decoder_sources().items():
                with open(os.path.join(d, name), "w") as f:
                    f.write(s)
            deflog_dir = d
        script = _monitor_script(deflog_dir)
        out = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        err = io.StringIO()
        mods = {"serial": fake.serial_module({"/dev/fake": board})}
        if hide_decoder:
            mods["deflog_live"] = None  # `import deflog_live` raises
        with mock.patch.dict(sys.modules, mods), mock.patch.object(
            sys, "argv", ["hitl-monitor", "--port", "/dev/fake", *args]
        ), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stderr", err):
            exec(compile(script, "hitl-monitor", "exec"), {"__name__": "__main__"})
        out.flush()
        return out.buffer.getvalue(), err.getvalue()


def test_hitl_monitor_decodes_records():
    img, r = _image()
    board = fake.Board([b"boot\n", fake.frame(r["a"]), b"x\n"], img.string, img.build)
    out, err = _run_monitor(board, "--seconds", "0.6")
    s = strip_protocol(out.decode())
    assert s.startswith("boot\n[a] n=-3 by-offset\nx\n"), (s, err)


def test_hitl_monitor_raw_flag():
    img, r = _image()
    f = fake.frame(r["a"])
    board = fake.Board([b"boot\n", f], img.string, img.build)
    out, _ = _run_monitor(board, "--seconds", "0.3", "--raw")
    assert out == b"boot\n" + f
    assert board.lines == []


def test_hitl_monitor_without_the_decoder_passes_bytes_through():
    img, r = _image()
    f = fake.frame(r["a"])
    board = fake.Board([b"boot\n", f], img.string, img.build)
    with tempfile.TemporaryDirectory() as empty:
        out, err = _run_monitor(board, "--seconds", "0.3", deflog_dir=empty, hide_decoder=True)
    assert out == b"boot\n" + f
    assert "records not decoded" in err


# -- hitl-flash's TX-attenuation exchange (pi/hitl/nix/container.nix) ---------------------


def _flash_defs(deflog_dir: str) -> dict:
    """hitl-flash's function definitions (its script up to the argument parsing)."""
    path = _repo_file("pi/hitl/nix/container.nix")
    src = open(path).read()
    block = src[src.index("hitlFlash = p.writeTextFile {") :]
    body = block[block.index("text = ''") + len("text = ''") : block.index("\n    '';")]
    lines = body.split("\n")[1:]
    pad = min(len(ln) - len(ln.lstrip()) for ln in lines if ln.strip())
    script = "\n".join(ln[pad:] for ln in lines)
    script = script[: script.index("ap = argparse.ArgumentParser(")]
    script = script.replace("${deflogDir}", deflog_dir).replace("${pyEnv}", "/usr")
    script = re.sub(r"\$\{[^}]+\}", "x", script)
    ns: dict = {"__name__": "hitl_flash"}
    exec(compile(script, "hitl-flash", "exec"), ns)
    return ns


class TxattenBoard(fake.Board):
    """Answers WIFI TXATTEN <dB> as the app does (direct text, not a record), once it
    has booted (printed its script)."""

    def _command(self, line: str) -> None:
        w = line.split()
        if w[:2] == ["WIFI", "TXATTEN"]:
            self.lines.append(line)
            if self.script or self.current:
                return  # still booting: the console doesn't parse lines yet
            self.replies.append(b"[wifi] TXATTEN %s dB (power byte 0x40)\n" % w[2].encode())
            return
        super()._command(line)


def test_hitl_flash_txatten_echoes_the_boot_log_decoded():
    img, r = _image()
    board = TxattenBoard([b"ESP-ROM boot\n", fake.frame(r["a"]), fake.frame(r["c"])], img.string, img.build)
    with tempfile.TemporaryDirectory() as d:
        for name, s in sc.decoder_sources().items():
            with open(os.path.join(d, name), "w") as f:
                f.write(s)
        ns = _flash_defs(d)
        out = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        err = io.StringIO()
        mods = {"serial": fake.serial_module({"/dev/fake": board})}
        with mock.patch.dict(sys.modules, mods), mock.patch.object(sys, "stdout", out), mock.patch.object(
            sys, "stderr", err
        ), mock.patch.dict(os.environ, {}):
            ok = ns["apply_txatten"]("/dev/fake", 12, timeout=5.0)
        out.flush()
    s = strip_protocol(out.buffer.getvalue().decode())
    assert ok, err.getvalue()
    assert "ESP-ROM boot\n" in s and "[a] n=-3 by-offset\n" in s and "[c] 90%\n" in s, s
    assert "\x02" not in s
    assert "TX attenuation 12 dB applied" in err.getvalue()
