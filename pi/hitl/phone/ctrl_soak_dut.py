"""Every lamp's console for the control-link soak, on the Mac bench (darwin session).

One reader thread per C6 owns its port for the whole run (opened DTR-first, so
attaching never resets the board; mac_dut.open_port), stamps every line with this
host's wall clock and appends it to `<label>.serial.log`. The soak asks it for lines
since a mark (the evidence window of a drop), waits for a pattern, sends console
commands (`PROV`, `MESH INFO`) and performs the topology events that are DUT actions:

  reset       an EN pulse with IO9 released: the lamp reboots into its app, as a
              watchdog or brown-out reset does (ios_serial_diag.app_reset)
  hard_off N  the lamp vanishes abruptly and stays gone N s, then cold-boots: the EN
              pulse with IO9 held low parks the chip in the ROM download loop (radio
              off, no app, no goodbye on the mesh or the socket), then an app reset.
              This is the power cut the bench can do without switchable USB ports:
              what the phone and the mesh see is the same (the lamp drops off the air
              mid-frame and comes back from a cold boot later), only VBUS stays up.

Ports are found by the board's MAC (serial_discovery), so a re-enumeration after a
reset or a download-mode bounce is followed to the port's new name.

Lines are the decoded text: the firmware's `Log().printf` lines (deferred-log records on
the wire) are rendered by deflog_live, staged beside this file with tools/logstrings.py,
which asks the board for their strings; a line keeps its bytes' arrival stamp. Without
it the console is logged raw.
"""

from __future__ import annotations

import os
import re
import threading
import time

try:
    from deflog_live import Reader
except ImportError:  # not staged: log the console raw
    Reader = None

BOOT_RE = re.compile(r"SPI_FAST_FLASH_BOOT|rst:0x[0-9a-f]+ \(")
DOWNLOAD_RE = re.compile(r"waiting for download|DOWNLOAD\(USB/UART0\)|boot:0x[0-9a-f]+ \(DOWNLOAD")


def _open(mac: str, wait: float):
    import serial
    import serial_discovery

    deadline = time.monotonic() + wait
    while True:
        try:
            port = serial_discovery.select_port(mac).device
            sp = serial.Serial()
            sp.port = port
            sp.baudrate = 115200
            sp.timeout = 0.2
            sp.dtr = True  # USB-CDC TX is gated on DTR; set before RTS, never the reverse
            sp.rts = False
            sp.open()
            return sp
        except Exception:  # noqa: BLE001  (not enumerated yet)
            if time.monotonic() >= deadline:
                return None
            time.sleep(0.3)


class DutConsole:
    def __init__(self, label: str, mac: str, out_dir: str) -> None:
        self.label = label
        self.mac = mac
        self.path = os.path.join(out_dir, f"{label}.serial.log")
        self.f = open(self.path, "a", encoding="utf-8")
        self.lines: list[tuple[float, str]] = []
        self.lock = threading.Lock()
        self.port_lock = threading.Lock()
        self.sp = None
        self.stop = threading.Event()
        self.gaps: list[tuple[float, float]] = []  # (t_lost, t_back): port gone (reset)
        self.t = threading.Thread(target=self._run, name=f"dut-{label}", daemon=True)
        self.rd = Reader(self._ask) if Reader is not None else None

    def _ask(self, data: bytes) -> None:
        """The decoder's questions to the board (LOG ID / LOGSTR), from the reader."""
        with self.port_lock:
            try:
                if self.sp is not None:
                    self.sp.write(data)
                    self.sp.flush()
            except Exception:  # noqa: BLE001 — the port went away: re-asked after reopen
                pass

    def start(self) -> "DutConsole":
        self.sp = _open(self.mac, 20.0)
        if self.sp is None:
            raise RuntimeError(f"{self.label}: serial port for {self.mac} did not open")
        self._note(f"[soak] console attached ({self.sp.port})")
        self.t.start()
        return self

    def _note(self, s: str) -> None:
        self._add(time.time(), s)

    def _add(self, t: float, s: str) -> None:
        with self.lock:
            self.lines.append((t, s))
            self.f.write(f"{t:.3f} {s}\n")
            self.f.flush()

    def _run(self) -> None:
        buf = b""
        while not self.stop.is_set():
            sp = self.sp
            try:
                if sp is None:
                    raise OSError("no port")
                chunk = sp.read(4096)
            except Exception:  # noqa: BLE001  (reset: the port went away)
                t_lost = time.time()
                if self.rd is not None:
                    for t, s in self.rd.lost(t_lost):
                        self._add(t, s)
                with self.port_lock:
                    try:
                        if self.sp:
                            self.sp.close()
                    except Exception:  # noqa: BLE001
                        pass
                    self.sp = None
                    if self.stop.is_set():
                        return
                    self.sp = _open(self.mac, 30.0)
                t_back = time.time()
                self.gaps.append((t_lost, t_back))
                self._note(
                    f"[soak] console port lost {t_back - t_lost:.1f}s"
                    + ("" if self.sp else " (NOT back)")
                )
                if self.sp is None:
                    time.sleep(1.0)
                continue
            if self.rd is not None:
                for t, s in self.rd.feed(chunk, time.time()):
                    self._add(t, s)
                continue
            if not chunk:
                continue
            buf += chunk
            t = time.time()
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                self._add(t, raw.decode("utf-8", "replace").rstrip("\r"))

    # -- reading ------------------------------------------------------------------

    def mark(self) -> int:
        with self.lock:
            return len(self.lines)

    def since(self, mark: int) -> list[tuple[float, str]]:
        with self.lock:
            return list(self.lines[mark:])

    def window(self, t0: float, t1: float) -> list[tuple[float, str]]:
        with self.lock:
            return [x for x in self.lines if t0 <= x[0] <= t1]

    def wait(self, pattern: str, timeout: float, since: int | None = None) -> str | None:
        rx = re.compile(pattern)
        i = self.mark() if since is None else since
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            new = self.since(i)
            for _t, s in new:
                if rx.search(s):
                    return s
            i += len(new)
            time.sleep(0.1)
        return None

    # -- acting -------------------------------------------------------------------

    def send(self, text: str, secret: bool = False) -> None:
        with self.port_lock:
            if self.sp is None:
                raise RuntimeError(f"{self.label}: no console port")
            self.sp.write((text + "\n").encode())
            self.sp.flush()
        self._note("[soak] > " + (text.split(" ", 1)[0] + " <redacted>" if secret else text))

    def reset(self) -> None:
        """EN pulse, IO9 released: reboot into the app."""
        self._note("[soak] ACTION reset")
        with self.port_lock:
            sp = self.sp
            if sp is None:
                return
            try:
                sp.setDTR(False)
                sp.setRTS(True)
                time.sleep(0.1)
                sp.setRTS(False)
                time.sleep(0.05)
                sp.setDTR(True)
            except Exception as e:  # noqa: BLE001
                self._note(f"[soak] reset toggle failed: {e}")

    def hard_off(self, seconds: float) -> None:
        """Park the chip in the ROM download loop for `seconds` (radio dead), then
        reset into the app (a cold boot)."""
        self._note(f"[soak] ACTION hard_off {seconds:.1f}s")
        self.park()
        time.sleep(seconds)
        self.reset()

    def park(self) -> None:
        """Hold the chip in the ROM download loop (app and radio stopped) until reset()."""
        with self.port_lock:
            sp = self.sp
            if sp is not None:
                try:  # esptool's USB-Serial-JTAG reset into download mode
                    sp.setRTS(False)
                    sp.setDTR(False)
                    time.sleep(0.1)
                    sp.setDTR(True)
                    sp.setRTS(False)
                    time.sleep(0.1)
                    sp.setRTS(True)
                    sp.setDTR(False)
                    sp.setRTS(True)
                    time.sleep(0.1)
                    sp.setDTR(False)
                    sp.setRTS(False)
                except Exception as e:  # noqa: BLE001
                    self._note(f"[soak] park toggle failed: {e}")

    def close(self) -> None:
        self.stop.set()
        with self.port_lock:
            try:
                if self.sp:
                    self.sp.close()
            except Exception:  # noqa: BLE001
                pass
        self.t.join(timeout=3)
        self.f.close()
