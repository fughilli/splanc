"""The reserved C6's serial-side steps on a Mac bench (darwin runner), in-session.

A Linux rig container gives the Android lane `hitl-flash`, `hitl-monitor`, GNU `stty
-F`/`timeout` and the DUT at /dev/ttyACM0. A darwin session (hitl-rig-mac-2) has none
of those: the board is a /dev/cu.usbmodem* port found by its MAC (HITL_ADAPTER_SERIAL,
serial_discovery.py), and the tools are esptool.py + the nix python with pyserial. This
script is the Mac's stand-in for the three things android_journeys does on the DUT's
console, with the same output the Linux path parses:

  flash BUNDLE      full-chip erase + write the flash bundle (hitl-flash --erase-fs),
                    apply the host's DUT TX attenuation, then reset into the app and
                    print its boot log (exit 3 when it never booted the app)
  prov --ssid S     send `PROV <ssid> <pass>` (pass from --pass-file, never argv) and
                    print the console until the board reports it joined (+3 s), or
                    --timeout; provision.parse_wire_log reads the result
  capture --out F   append the console to F until killed or --seconds

The port is opened DTR-first (DTR on, then RTS off), so attaching never resets the
board: the native-USB C6 resets only on RTS asserted with DTR deasserted. Only `flash`
resets it, on purpose (ios_serial_diag.app_reset: into the app, not download mode).

Every console line is the decoded text: the firmware's `Log().printf` lines arrive as
deferred-log records, rendered by deflog_live (staged beside this file with
tools/logstrings.py), which asks the board for their strings (LOG ID / LOGSTR). Without
it the console is read raw.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time

try:
    from deflog_live import Reader
except ImportError:  # not staged: the console is read raw
    Reader = None

BOOT_MARKER = "SPI_FAST_FLASH_BOOT"  # provision.BOOT_MARKER: the ROM booted from flash
APP_MARKER = re.compile(r'\[ble\] advertising "')  # the netstack app's own boot banner
JOINED = re.compile(r"DHCP LEASE ACQUIRED|TCP LISTEN on|PROV re-received")  # provision
JOINED_GRACE_S = 3.0
TXATTEN_FILE = "/etc/hitl/dut-txatten-db"  # hitl-darwin.nix dutTxAttenDb


def _log(msg: str) -> None:
    print(f"[mac-dut] {msg}", flush=True)


def is_p4(chip: str | None = None) -> bool:
    """An ESP32-P4 + C6 board (behind a CH343 bridge), by the flash bundle's chip or the
    unit's HITL_CHIP (catalog-mac.json p4-i)."""
    return (chip or os.environ.get("HITL_CHIP") or "").strip().lower() == "esp32p4"


def resolve_port() -> str:
    """The reserved board's port, by its USB serial (HITL_ADAPTER_SERIAL): a C6's MAC on
    Espressif's native USB, or, for a P4 board, its CH343 bridge's serial on any vendor."""
    import serial_discovery

    want = os.environ.get("HITL_ADAPTER_SERIAL") or None
    fallback = os.environ.get("HITL_ESP_PORT") or None
    if is_p4() and want:
        return serial_discovery.select_port(want, vid=None, fallback=fallback).device
    return serial_discovery.select_port(want, fallback=fallback).device


def open_port(wait: float = 15.0):
    """Open the board's port without resetting it; waits out a re-enumeration (a chip
    reset re-enumerates the native USB port, so its name can come back changed)."""
    import serial

    deadline = time.monotonic() + wait
    while True:
        try:
            sp = serial.Serial()
            sp.port = resolve_port()
            sp.baudrate = 115200
            sp.timeout = 0.2
            sp.dtr = True  # USB-CDC TX is gated on DTR; set before RTS, never the reverse
            sp.rts = False
            sp.open()
            return sp
        except Exception as e:  # noqa: BLE001 — not back yet
            if time.monotonic() >= deadline:
                raise SystemExit(f"[mac-dut] the board's serial port did not open: {e}") from e
            time.sleep(0.5)


class Console:
    """Line reader over the board's port that reopens after a disconnect."""

    def __init__(self) -> None:
        self.sp = open_port()
        self.buf = b""
        self.rd = Reader(self._ask) if Reader is not None else None

    def write(self, data: bytes) -> None:
        self.sp.write(data)
        self.sp.flush()

    def _ask(self, data: bytes) -> None:
        """The decoder's questions to the board (LOG ID / LOGSTR)."""
        try:
            self.write(data)
        except Exception:  # noqa: BLE001 — the port went away: it re-asks after reopen
            pass

    def lines(self, deadline: float, partial: bool = True):
        """Yield decoded console lines until `deadline` (monotonic); with `partial`, an
        unterminated last line too (else it waits for the next call)."""
        while time.monotonic() < deadline:
            try:
                chunk = self.sp.read(4096)
            except Exception:  # noqa: BLE001 — the board reset: its port went away
                if self.rd is not None:
                    yield from (ln for _, ln in self.rd.lost())
                self.close()
                self.sp = open_port(max(1.0, deadline - time.monotonic()))
                continue
            if self.rd is not None:
                yield from (ln for _, ln in self.rd.feed(chunk))
                continue
            if not chunk:
                continue
            self.buf += chunk
            while b"\n" in self.buf:
                raw, self.buf = self.buf.split(b"\n", 1)
                yield raw.decode("utf-8", "replace").rstrip("\r")
        if partial and self.rd is not None:
            last = self.rd.partial()
            if last:
                yield last
        if partial and self.buf:
            yield self.buf.decode("utf-8", "replace").rstrip("\r")
            self.buf = b""

    def close(self) -> None:
        try:
            self.sp.close()
        except Exception:  # noqa: BLE001
            pass


def esptool_tool(manifest: dict) -> str:
    """The flasher for a bundle: esptool 5 (`esptool5`, hitl-darwin.nix) for the ESP32-P4,
    whose ROM esptool 4.x cannot sync with (as hitl-flash on the rigs); else esptool.py."""
    return "esptool5" if is_p4(manifest.get("chip")) else "esptool.py"


def esptool_cmd(manifest: dict, image_dir: str, port: str, version: str) -> list[str]:
    """esptool argv for a flash bundle's flash.json, with a full-chip erase first (the
    HITL clean slate, as hitl-flash --erase-fs). esptool v5 spells subcommands and
    options with dashes; this bench's 4.x with underscores. --before usb_reset: the
    bench C6 is a native USB-Serial-JTAG board, never left to esptool's auto-detect.
    A P4 board sits behind a CH343, so it gets the classic DTR/RTS default_reset."""
    v5 = version.split(".", 1)[0].isdigit() and int(version.split(".", 1)[0]) >= 5
    sub = (lambda s: s.replace("_", "-")) if v5 else (lambda s: s)
    before = "default_reset" if is_p4(manifest.get("chip")) else "usb_reset"
    cmd = [esptool_tool(manifest), "--chip", manifest["chip"], "--port", port, "--baud", "460800"]
    cmd += ["--before", sub(before), "--after", sub("hard_reset"), sub("write_flash")]
    for opt, key in (("--flash_mode", "flash_mode"), ("--flash_freq", "flash_freq")):
        cmd += [sub(opt), manifest.get(key, "keep")]
    cmd += [sub("--flash_size"), manifest.get("flash_size", "keep"), sub("--erase-all")]
    for img in manifest["images"]:
        cmd += [img["offset"], os.path.join(image_dir, img["file"])]
    return cmd


def _esptool_version(tool: str = "esptool.py") -> str:
    out = subprocess.run([tool, "version"], capture_output=True, text=True).stdout
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", out)
    return m.group(0) if m else "4"


def txatten_db(path: str = TXATTEN_FILE) -> int:
    """The host's DUT TX attenuation (dB, 0 = none, capped at 25 like hitl-flash)."""
    try:
        with open(path) as f:
            digits = "".join(c for c in f.read() if c.isdigit())
    except OSError:
        return 0
    return min(int(digits), 25) if digits else 0


def apply_txatten(con: Console, att: int, timeout: float = 30.0) -> None:
    """`WIFI TXATTEN <dB>` once a second until the app confirms (container.nix's
    apply_txatten). Only warns: a firmware without the command runs at full power."""
    want = f"[wifi] TXATTEN {att} dB"
    end = time.monotonic() + timeout
    last = 0.0
    while time.monotonic() < end:
        if time.monotonic() - last >= 1.0:
            con.write(f"WIFI TXATTEN {att}\n".encode())
            last = time.monotonic()
        for line in con.lines(min(end, time.monotonic() + 1.0), partial=False):
            print(line, flush=True)
            if want in line:
                _log(f"DUT TX attenuation {att} dB applied")
                return
            if "TXATTEN unsupported" in line or "WIFI SCANMISS <n>" in line:
                _log("this firmware has no WIFI TXATTEN; full power")
                return
    _log(f"WARNING: DUT did not confirm TX attenuation {att} dB")


def booted(text: str) -> bool:
    """The flashed app is running: the ROM's flash-boot line, or the app's own banner
    (a capture that attached just after the ROM line still proves the app booted)."""
    return BOOT_MARKER in text or bool(APP_MARKER.search(text))


# A hitl serial logger (serial_capture.py's REMOTE_LOGGER) runs as
# <py> /tmp/hitl-serial-<reservation>/logger.py ...
LOGGER_CMD = re.compile(r"/hitl-serial[^ ]*/logger\.py\b")


def parse_holders(lsof_out: str) -> list[tuple[int, str]]:
    """(pid, command line) per process in `lsof -F pc` output (one `p<pid>` line per process)."""
    out, pid = [], None
    for line in lsof_out.splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
            out.append((pid, ""))
    return out


def port_holders(port: str) -> list[tuple[int, str]]:
    """Every process with `port` open, with its full command line (macOS lsof + ps)."""
    try:
        lsof = "/usr/sbin/lsof" if os.path.exists("/usr/sbin/lsof") else "lsof"
        r = subprocess.run([lsof, "-F", "p", port], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return []
    held = []
    for pid, _ in parse_holders(r.stdout):
        if pid == os.getpid():
            continue
        ps = subprocess.run(
            ["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True
        )
        held.append((pid, ps.stdout.strip()))
    return held


def free_port(port: str) -> None:
    """Before esptool: nobody else may hold the port. This session's own capture is paused
    around `flash` (serial_capture.wrap_port_cmd) and units are exclusive, so a hitl
    serial logger still on the port belongs to a reservation that is over (a killed or
    cancelled client never stops its logger on a Mac: the host's one /tmp, no container).
    Stop those; name any other holder, so a "multiple access on port" failure says who."""
    for pid, cmd in port_holders(port):
        if LOGGER_CMD.search(cmd):
            _log(f"{port} held by a leftover serial logger pid {pid} ({cmd[:160]}): stopping it")
            try:
                os.kill(pid, 15)
            except OSError as e:
                _log(f"could not stop pid {pid}: {e}")
                continue
            for _ in range(40):
                try:
                    os.kill(pid, 0)
                except OSError:
                    break
                time.sleep(0.05)
        else:
            _log(f"{port} is held by pid {pid}: {cmd[:200]}")


def cmd_flash(a: argparse.Namespace) -> int:
    work = tempfile.mkdtemp(prefix="mac-dut-flash-", dir=a.workdir or None)
    with tarfile.open(a.bundle) as t:
        if hasattr(tarfile, "data_filter"):  # 3.12+: plain files only, no metadata games
            t.extractall(work, filter="data")
        else:
            t.extractall(work)
    with open(os.path.join(work, "flash.json")) as f:
        manifest = json.load(f)
    if is_p4(manifest.get("chip")):
        os.environ.setdefault("HITL_CHIP", "esp32p4")  # resolve_port/open_port: any vendor
    port = resolve_port()
    _log(f"board port {port} ({manifest.get('chip')})")
    tool = esptool_tool(manifest)
    cmd = esptool_cmd(manifest, work, port, _esptool_version(tool))
    free_port(port)
    print("+ " + " ".join(cmd), flush=True)
    rc = subprocess.call(cmd)
    if rc:
        _log(f"esptool failed (exit {rc})")
        for pid, holder in port_holders(port):
            _log(f"{port} is held by pid {pid}: {holder[:200]}")
        return rc
    time.sleep(1.5)  # the post-flash reset re-enumerates the native USB port
    from ios_serial_diag import app_reset

    for attempt in range(1, a.attempts + 1):
        con = Console()
        try:
            if attempt == 1 and txatten_db():
                apply_txatten(con, txatten_db())
            _log(
                f"reset into the app, reading the boot log {a.monitor_seconds:g}s "
                f"(attempt {attempt}/{a.attempts})"
            )
            app_reset(con.sp)
            seen = []
            for line in con.lines(time.monotonic() + a.monitor_seconds):
                print(line, flush=True)
                seen.append(line)
        finally:
            con.close()
        if booted("\n".join(seen)):
            _log("the board booted the flashed app")
            return 0
    _log(f"the board did not boot the app (no {BOOT_MARKER!r} / app banner in its console)")
    return 3


def cmd_prov(a: argparse.Namespace) -> int:
    with open(a.pass_file, encoding="utf-8") as f:
        password = f.read().strip("\r\n")
    if " " in a.ssid:
        raise SystemExit(
            f"[mac-dut] wired provisioning can't carry an SSID with a space: {a.ssid!r}"
        )
    con = Console()
    try:
        end = time.monotonic() + a.timeout
        for line in con.lines(time.monotonic() + 0.5):  # attach before the PROV
            print(line, flush=True)
        _log(f"sending wired PROV (ssid={a.ssid!r})")
        con.write(f"PROV {a.ssid} {password}\n".encode())
        stop = end
        while time.monotonic() < stop:
            for line in con.lines(min(stop, time.monotonic() + 0.5), partial=False):
                print(line, flush=True)
                if JOINED.search(line) and stop == end:
                    stop = min(end, time.monotonic() + JOINED_GRACE_S)
        for line in con.lines(time.monotonic()):  # whatever is left buffered
            print(line, flush=True)
    finally:
        con.close()
    return 0


def cmd_capture(a: argparse.Namespace) -> int:
    con = Console()
    try:
        with open(a.out, "a", encoding="utf-8") as f:
            for line in con.lines(time.monotonic() + a.seconds):
                f.write(line + "\n")
                f.flush()
    finally:
        con.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    sub = ap.add_subparsers(dest="cmd", required=True)
    fl = sub.add_parser("flash", allow_abbrev=False)
    fl.add_argument("bundle")
    fl.add_argument("--monitor-seconds", type=float, default=8.0)
    fl.add_argument("--attempts", type=int, default=3)
    fl.add_argument("--workdir", default="")
    pr = sub.add_parser("prov", allow_abbrev=False)
    pr.add_argument("--ssid", required=True)
    pr.add_argument("--pass-file", required=True, help="file holding the network's PSK")
    pr.add_argument("--timeout", type=float, default=240.0)
    ca = sub.add_parser("capture", allow_abbrev=False)
    ca.add_argument("--out", required=True)
    ca.add_argument("--seconds", type=float, default=600.0)
    a = ap.parse_args(argv)
    return {"flash": cmd_flash, "prov": cmd_prov, "capture": cmd_capture}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
