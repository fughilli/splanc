#!/usr/bin/env python3
"""Rig-side probe for the fast-rejoin HITL gate (hitl_fast_rejoin.py): reset a
provisioned, leased netstack DUT one way and time how long it takes to be back on the
network, from the rig (network-local to the DUT, so no tunnel skews the numbers).

Runs INSIDE the reservation container (python3 + pyserial + esptool, stdlib only
otherwise; it is copied in by the harness).

    rejoin_probe.py --mode soft|hard|cold|gap --ip <the DUT's current IP> [--seconds 60]
        [--port /dev/ttyACM0] [--before usb_reset] [--log FILE]

  soft  a firmware-initiated restart: `CLOCK RESTART` on the serial console (the same
        planned-restart path an OTA handoff or a resize reboot takes);
  hard  a chip reset from the rig (esptool's reset: like a crash or a watchdog, the
        firmware gets no chance to say goodbye; RTC memory survives it);
  cold  `WIFI COLD` (the firmware carries nothing in RTC memory into the next boot), then
        the chip reset: the bench's stand-in for a power cut;
  gap   like cold, but the chip is first held in ROM download mode (radio off, the AP
        hears nothing, not even ACKs) for --gap seconds: a lamp switched off for a while,
        or reflashed (the field incident). Times count from the reset that ends the gap;
  deaf  `WIFI DEAF` + `WIFI COLD`, then the chip reset: the next boot ignores the AP's auth
        answers on its factory MAC (the stale-station AP, injected), so it must detect that
        and rejoin on its alternate MAC (a new lease / IP, which the probe follows);
  m4loss `WIFI M4LOSS`, then the chip reset: the next boot's first message 4 of the key
        handshake is lost, so the AP repeats message 3; the board must answer that instead of
        being thrown out 3 s later (deauth reason 15).

Before the reset it requires a wss baseline (TLS + upgrade + hello -> welcome) on --ip;
after it, it waits for the reset to show on the console, then polls wss on the lease
IP the new boot prints (or the old IP until it prints one) until a welcome arrives.
The console's `Log().printf` lines arrive as deferred-log records; deflog_live (shipped
beside this file by Reservation.scp_to, with tools/logstrings.py) renders them, asking
the board for their strings (LOG ID / LOGSTR). Without it the console is read raw.

Prints one `PROBE_JSON {...}` line (all times in seconds from the reset trigger, host
clock) followed by the boot's serial capture between `----- serial -----` markers.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import threading
import time

try:
    from deflog_live import Reader
except ImportError:  # read raw (the records' lines won't match)
    Reader = None

# The ROM banner, or the firmware's own first line (a chip reset re-enumerates the USB
# port, and the reader is often back only after the ROM has printed).
BOOT_MARKERS = ("SPI_FAST_FLASH_BOOT", "[boot] reset_reason=")
LEASE_RE = re.compile(r"\[t=(\d+)\] \*\*\* DHCP LEASE ACQUIRED — IP (\d{1,3}(?:\.\d{1,3}){3})")
LISTEN_RE = re.compile(r"TCP LISTEN on (\d{1,3}(?:\.\d{1,3}){3})")
# A console that missed every boot marker: past this, its lines are the new boot's (the reset
# is over within 1 s, and no boot leases before ~7 s).
BOOT_BLIND_S = 3.0


def find_lease(lines, t0: float, boot_at: float | None, now: float):
    """(host time, ip, firmware ms or None) of the new boot's lease, or None.

    The markers can be lost with the USB port's re-enumeration. The lease must still be
    found: on its alternate MAC the board has another IP, and a probe that doesn't know it
    polls the old one for the whole window (7 of 215 CI attempts' "never back" and the failed
    baselines after them)."""
    if boot_at is None and now - t0 < BOOT_BLIND_S:
        return None
    since = boot_at if boot_at is not None else t0 + BOOT_BLIND_S
    for ts, ln in lines:
        if ts < since:
            continue
        m = LEASE_RE.search(ln)
        if m:
            return ts, m.group(2), int(m.group(1))
        m = LISTEN_RE.search(ln)
        if m:
            return ts, m.group(1), None
    return None


def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _f_bytes(field: int, data: bytes) -> bytes:
    return _varint((field << 3) | 2) + _varint(len(data)) + data


def _hello() -> bytes:
    return _f_bytes(1, _f_bytes(1, b"rejoin_probe") + _f_bytes(2, b"1"))  # ClientMessage.hello


def _recv_exact(s, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        d = s.recv(n - len(buf))
        if not d:
            raise ConnectionError("closed")
        buf += d
    return bytes(buf)


def _ws_send(s, payload: bytes) -> None:
    hdr = bytearray([0x82, 0x80 | len(payload)])  # hello is < 126 bytes
    mask = os.urandom(4)
    s.sendall(bytes(hdr) + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(payload)))


def _ws_recv(s) -> bytes:
    b0, b1 = _recv_exact(s, 2)
    ln = b1 & 0x7F
    if ln == 126:
        ln = int.from_bytes(_recv_exact(s, 2), "big")
    elif ln == 127:
        ln = int.from_bytes(_recv_exact(s, 8), "big")
    if b1 & 0x80:
        mask = _recv_exact(s, 4)
        return bytes(x ^ mask[i & 3] for i, x in enumerate(_recv_exact(s, ln)))
    return _recv_exact(s, ln)


def wss_welcome(ip: str, connect_s: float = 1.0, session_s: float = 6.0) -> str:
    """One wss session up to the welcome: 'ok' or a short failure reason."""
    try:
        raw = socket.create_connection((ip, 443), timeout=connect_s)
    except OSError as e:
        return f"connect:{type(e).__name__}"
    try:
        raw.settimeout(session_s)
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        s = ctx.wrap_socket(raw, server_hostname=ip)
        key = base64.b64encode(os.urandom(16)).decode()
        s.sendall(
            (
                f"GET /ws HTTP/1.1\r\nHost: {ip}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            ).encode()
        )
        resp = b""
        while b"\r\n\r\n" not in resp:
            d = s.recv(1)
            if not d:
                return "upgrade:closed"
            resp += d
        if b" 101" not in resp.split(b"\r\n", 1)[0]:
            return "upgrade:" + resp.split(b"\r\n", 1)[0].decode("latin1")[:40]
        _ws_send(s, _hello())
        for _ in range(16):
            p = _ws_recv(s)
            if p[:1] == b"\x0a":  # ServerMessage.welcome = 1 (field 1, wire type 2)
                return "ok"
        return "no-welcome"
    except (OSError, ConnectionError, ssl.SSLError) as e:
        return f"session:{type(e).__name__}"
    finally:
        try:
            raw.close()
        except OSError:
            pass


class Console:
    """Background reader of the DUT's USB-Serial-JTAG console that survives the
    re-enumeration a chip reset causes; lines are stamped with the host clock."""

    def __init__(self, port: str) -> None:
        import serial  # noqa: F401  (fail early if pyserial is missing)

        self.port = port
        self.lines: list[tuple[float, str]] = []
        self.lock = threading.Lock()
        self.ser = None
        self.paused = threading.Event()
        self.stop = threading.Event()
        self._partial = b""
        self.wlock = threading.Lock()
        self.reader = (
            Reader(self._send, clock=time.monotonic) if Reader is not None else None
        )
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _open(self):
        import serial

        # Non-resetting attach (serial_capture.capture): cdc-acm raises DTR+RTS together
        # on open, (1,1) leaves the C6 running; drop RTS FIRST, then DTR. The other
        # order passes through (DTR,RTS)=(0,1) = EN low = a chip reset.
        s = serial.Serial(self.port, 115200, timeout=0.1)
        try:
            s.rts = False
            s.dtr = False
        except Exception:
            pass
        return s

    def _run(self) -> None:
        while not self.stop.is_set():
            if self.paused.is_set():
                time.sleep(0.05)
                continue
            if self.ser is None:
                try:
                    self.ser = self._open()
                except Exception:
                    time.sleep(0.05)
                    continue
            try:
                chunk = self.ser.read(4096)
            except Exception:
                self._close()
                time.sleep(0.05)
                continue
            now = time.monotonic()
            if self.reader is not None:
                self._keep(self.reader.feed(chunk, now))
                continue
            if not chunk:
                continue
            data = self._partial + chunk
            *full, self._partial = data.split(b"\n")
            with self.lock:
                for ln in full:
                    self.lines.append((now, ln.decode("utf-8", "replace").rstrip("\r")))

    def _keep(self, lines: list[tuple[float, str]]) -> None:
        if lines:
            with self.lock:
                self.lines.extend(lines)

    def _send(self, data: bytes) -> None:
        """The decoder's questions to the board (from the reader thread)."""
        s = self.ser
        if s is None:
            return
        try:
            with self.wlock:
                s.write(data)
                s.flush()
        except Exception:
            pass

    def _close(self) -> None:
        if self.reader is not None:
            self._keep(self.reader.lost(time.monotonic()))
        if self.ser is not None:
            try:
                self.ser.close()
            except Exception:
                pass
        self.ser = None

    def write(self, data: bytes) -> bool:
        for _ in range(40):
            s = self.ser
            if s is not None:
                try:
                    with self.wlock:
                        s.write(data)
                        s.flush()
                    return True
                except Exception:
                    pass
            time.sleep(0.05)
        return False

    def release(self) -> None:
        """Let go of the port (esptool needs it exclusively)."""
        self.paused.set()
        time.sleep(0.15)
        self._close()

    def resume(self) -> None:
        self.paused.clear()

    def finish(self) -> None:
        """Stop reading; what the decoder still holds comes out (as undecoded records)."""
        self.stop.set()
        self.thread.join(timeout=1.0)
        if self.reader is not None:
            self._keep(self.reader.close(time.monotonic()))

    def snapshot(self, since: float = 0.0) -> list[tuple[float, str]]:
        with self.lock:
            return [x for x in self.lines if x[0] >= since]


# Console fault injections per mode, in order, and the line that acknowledges each
# (netstack_transport.cpp's WIFI console). A command the console never acknowledged
# did not take: the round would time an ordinary boot.
INJECTIONS = {
    "hard": [],
    "cold": ["cold"],
    "gap": ["cold"],
    "deaf": ["deaf", "cold"],
    "m4loss": ["m4loss"],
}
INJECTION_CMD = {"deaf": b"WIFI DEAF\n", "m4loss": b"WIFI M4LOSS\n", "cold": b"WIFI COLD\n"}
INJECTION_ACK = {
    "deaf": "[wifi] console: the next boot ignores auth answers",
    "m4loss": "[wifi] console: the next boot loses its first message 4",
    "cold": "[wifi] console: no sequence carry into the next boot",
}
ACK_WAIT_S = 1.0


def inject(con, name: str, wait_s: float = ACK_WAIT_S) -> tuple[bool, int]:
    """Send one console fault injection and wait for its acknowledgement; send it once more
    if none came (a console line lost on the way in, train 1227-501). -> (acknowledged,
    re-sends)."""
    for sends in (1, 2):
        t = time.monotonic()
        if con.write(INJECTION_CMD[name]):
            while time.monotonic() - t < wait_s:
                if any(INJECTION_ACK[name] in ln for _, ln in con.snapshot(t)):
                    return True, sends - 1
                time.sleep(0.02)
    return False, 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--mode", choices=["soft", "hard", "cold", "gap", "deaf", "m4loss", "check"], required=True
    )
    ap.add_argument("--gap", type=float, default=40.0)
    ap.add_argument("--ip", required=True)
    ap.add_argument("--seconds", type=float, default=60.0)
    ap.add_argument("--port", default=os.environ.get("HITL_TTY", "/dev/ttyACM0"))
    ap.add_argument("--before", default="usb_reset")
    ap.add_argument("--log")
    a = ap.parse_args()

    out: dict = {"mode": a.mode, "ip_before": a.ip}
    if a.mode == "check":
        # No reset: how long until a wss welcome on --ip, polled from now (the improv
        # mode's tail, after the harness re-provisioned the board over BLE).
        t0 = time.monotonic()
        r = "none"
        while time.monotonic() - t0 < a.seconds:
            r = wss_welcome(a.ip)
            if r == "ok":
                out["wss_s"] = round(time.monotonic() - t0, 3)
                break
            time.sleep(0.2)
        out["wss_last_fail"] = "" if r == "ok" else r
        print("PROBE_JSON " + json.dumps(out), flush=True)
        return 0
    con = Console(a.port)
    base = "none"
    t_base = time.monotonic()
    # Retried for ~15 s: right after a provision the first wss session can wait on the
    # LAN cert re-issue.
    for _ in range(10):
        base = wss_welcome(a.ip)
        if base == "ok":
            break
        time.sleep(1.0)
    out["baseline"] = base
    if base != "ok":
        print("PROBE_JSON " + json.dumps(out), flush=True)
        # What the board was doing while nobody could connect to it.
        print("----- serial -----")
        for ts, ln in con.snapshot():
            print(f"{ts - t_base:+9.3f} {ln}")
        print("----- end serial -----", flush=True)
        return 2

    t0 = time.monotonic()
    if a.mode == "soft":
        out["trigger_ok"] = con.write(b"CLOCK RESTART\n")
    else:
        out["resends"] = 0
        for name in INJECTIONS.get(a.mode, []):
            ok, resent = inject(con, name)
            out[f"{name}_ok"] = ok
            out["resends"] += resent
            if not ok and "injection_lost" not in out:
                # The round still resets (the board must not carry a half-set fault into
                # the next round), but it proves nothing: the gate reports a bench fault.
                out["injection_lost"] = name
        con.release()
        if a.mode == "gap":
            # Into the ROM bootloader and stay there (no app, no radio) for the gap.
            g = subprocess.run(
                [
                    "esptool",
                    "--port",
                    a.port,
                    "--before",
                    a.before,
                    "--after",
                    "no_reset",
                    "chip_id",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=30,
            )
            out["gap_ok"] = g.returncode == 0
            out["gap_s"] = a.gap
            time.sleep(a.gap)
        t0 = time.monotonic()
        r = subprocess.run(
            ["esptool", "--port", a.port, "--before", a.before, "--after", "hard_reset", "run"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=30,
        )
        out["trigger_ok"] = r.returncode == 0
        con.resume()
    out["trigger_s"] = round(time.monotonic() - t0, 3)

    deadline = t0 + a.seconds
    boot_at = lease_at = wss_at = None
    lease_ip = None
    fw_lease_ms = None
    attempts = 0
    last_fail = ""
    while time.monotonic() < deadline:
        lines = con.snapshot(t0)
        if boot_at is None:
            for ts, ln in lines:
                if any(m in ln for m in BOOT_MARKERS):
                    boot_at = ts
                    break
        if lease_ip is None:
            found = find_lease(lines, t0, boot_at, time.monotonic())
            if found:
                lease_at, lease_ip, fw_lease_ms = found
        # Only probe once the reset is proven (the old boot must not answer for the new
        # one), or after 3 s without a boot line (a console that missed the banner).
        if boot_at is None and time.monotonic() - t0 < BOOT_BLIND_S:
            time.sleep(0.1)
            continue
        ip = lease_ip or a.ip
        attempts += 1
        r = wss_welcome(ip)
        if r == "ok":
            wss_at = time.monotonic()
            out["wss_ip"] = ip
            break
        last_fail = r
        if r.startswith("connect:"):
            time.sleep(0.2)
    out.update(
        {
            "boot_s": None if boot_at is None else round(boot_at - t0, 3),
            "lease_s": None if lease_at is None else round(lease_at - t0, 3),
            "lease_ip": lease_ip,
            "fw_lease_ms": fw_lease_ms,
            "wss_s": None if wss_at is None else round(wss_at - t0, 3),
            "wss_attempts": attempts,
            "wss_last_fail": last_fail,
        }
    )
    # Let the tail of the boot log land, then report.
    time.sleep(1.0)
    con.finish()
    lines = con.snapshot(t0 - 2.0)
    text = "\n".join(f"{ts - t0:+9.3f} {ln}" for ts, ln in lines)
    if a.log:
        with open(a.log, "w") as f:
            f.write(text + "\n")
    print("PROBE_JSON " + json.dumps(out), flush=True)
    print("----- serial -----")
    print(text)
    print("----- end serial -----", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
