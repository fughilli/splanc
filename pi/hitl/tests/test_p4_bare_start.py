"""Dry run of the P4 bare-start board script (pi/hitl/harness/hitl_p4_bare_start.py) against
a fake rig, every phase to the end, clean-up included.

The fake lamp is as strict as board holds 1 to 3 showed the real one to be:

- the kiosk is refused ("kiosk_no_effect") until an effect is loaded;
- a session takes nothing before its hello (a map upload on no session fails);
- the C6 line is today's: "C6 front end up over SDIO, image 769e919c (matches)";
- every open of the port by hitl-monitor (after hitl-flash --monitor too, and --reset)
  pulses EN: a POWERON, which clears the start streak and the test image's crash count;
  only hitl-flash's own read after its reset and the always-on capture never reset;
- the P4 console carries Log() output only: the test image's crash line shows only if
  main.cpp prints it with Log().printf (Serial never reaches that console);
- a crashing start answers neither Wi-Fi nor Bluetooth; set_led_count restarts the player;
- an image built without --//firmware/ota:trust=test refuses every test-signed update
  ("bad_signature", hold 4); the trust is read from the flashed bundle's P4 app image;
- the capture notes every pause and restart, and reads on for a moment after a tool is
  called, before the tool takes the port (the ssh round trip);
- a C6 line can land in the middle of the P4's "[safe] start=" and "[boot] reset_reason="
  lines.

The fake runs on its own clock, LAMP_RATE times the wall clock (the loop's 5 s per start,
the bare start ~30 s after a reset), and records every port open with its reason.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import heapq
import json
import os
import re
import shlex
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

import hitl_p4_bare_start as b
import ota_core as oc
import websockets.asyncio.server as wss
from server import proto_wire as pw

LAMP_RATE = 5.0  # lamp seconds per wall second
FE_MAC = "02:00:00:00:B5:01"
NAME = "Led Widget B5B501"
ADDR = "10.0.0.50"
BUILT = 1019004  # the dev build's LM_VERSION 1.19.4-397-g...: the bare start's floor
C6_LINE = "[link] C6 front end up over SDIO, image 769e919c (matches)"
BOOT_DELAY = 1.0  # lamp s from a reset to the app's first lines
CRASH_AFTER = 4.0  # the test image crashes 4 s into a normal or safe start
POST_FLASH_S = 30.0  # hitl-flash reads its own console this long after the reset
ESPTOOL_CONNECT_S = 3.0  # a flash's first seconds: the board still runs
FLASH_S = 110.0  # writing a bundle
SSH_S = 0.5  # from a tool's call to its taking the port: the capture still reads


def main_cpp() -> str:
    """firmware/player_app/main.cpp, from runfiles or the source tree."""
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (
        os.path.join(os.environ.get("RUNFILES_DIR", ""), "_main/firmware/player_app/main.cpp"),
        os.path.join(here, "../../../firmware/player_app/main.cpp"),
    ):
        if os.path.exists(p):
            return open(p, encoding="utf-8").read()
    raise FileNotFoundError("firmware/player_app/main.cpp")


def crash_line_reaches_console(src: str) -> bool:
    """Whether the test image's crash line goes to the P4 console: printed by Log().printf,
    not Serial (holds 1 to 3: Serial output never shows there)."""
    m = re.search(r"#if defined\(LM_P4_CRASH_UNLESS_BARE\)(.*?)#endif", src, re.S)
    if not m:
        return False
    call = re.search(r"(\w+(?:\(\))?)\.printf\(\s*\"\[safe\] test image: crashing", m.group(1))
    return bool(call) and call.group(1) == "Log()"


def image_trust(tar_path: str) -> str:
    """Which ring the flashed bundle's P4 app trusts, as the board would."""
    try:
        ring = b.image_ring(b.p4_app(tar_path)[1])
    except b.HarnessError:
        return "none"
    return (
        "release" if "release" in ring.values() else ("test" if "test" in ring.values() else "none")
    )


def runfile(path: str) -> str:
    from python.runfiles import runfiles

    try:
        return runfiles.Create().Rlocation(path) or path
    except ValueError:  # imported from outside its runfiles (a dry run on real bundles)
        return path


OTA_SIGN = runfile("_main/firmware/ota/ota_sign")
TEST_KEY = runfile("_main/firmware/ota/keys/test.key")
LM_VERSION = "1.19.4-40-gabcdef0123"  # the fake images' LM_VERSION: bare floor BUILT
C6_BUNDLE = b"C6B1" + bytes((i * 13) & 0xFF for i in range(20000))


def p4_app(ring_key: bytes, carried: bytes = C6_BUNDLE) -> bytes:
    """An ESP32-P4 app image as the receiver and the harness read it: header (chip 0x12,
    hash appended), one segment with esp_app_desc, the keyring frames (ota_key::kRing:
    id, pad, name pointer, has, key), LM_VERSION and the carried C6 bundle's SHA-256."""
    second = b.KEYS["test_backup"] if ring_key == b.TEST_PUB else b.KEYS["backup"]
    desc = struct.pack("<I", 0xABCD5432) + bytes(12) + b"abcdef0".ljust(32, b"\0") + bytes(208)
    ring = b"".join(
        bytes([kid, 0, 0, 0]) + b"\x00\x10\x00\x40\x01" + k + b"\0\0\0"
        for kid, k in ((0, ring_key), (1, second))
    )
    data = desc + ring + LM_VERSION.encode() + b"\0" + hashlib.sha256(carried).digest()
    data += bytes(-len(data) % 4)
    hdr = bytearray(24)
    hdr[0], hdr[1], hdr[23] = 0xE9, 1, 1
    hdr[12:14] = struct.pack("<H", 0x12)
    body = bytes(hdr) + struct.pack("<II", 0x40000000, len(data)) + data
    body += bytes(((len(body) + 1 + 15) & ~15) - len(body))
    return body + hashlib.sha256(body).digest()


def partitions() -> bytes:
    """The P4 table: app0 / app1 of 3 MB, nothing over the front-end areas."""
    rows = [(0, 16, 0x10000, 0x300000, b"app0"), (0, 17, 0x400000, 0x300000, b"app1")]
    return b"".join(
        b"\xaa\x50" + bytes([t, st]) + struct.pack("<II", a, n) + name.ljust(16, b"\0") + bytes(4)
        for t, st, a, n, name in rows
    )


def bundle(d: str, name: str, app: str, key: bytes) -> str:
    """A flash bundle whose P4 app image trusts the ring that `key` heads."""
    import io
    import tarfile

    p = os.path.join(d, name)
    files = (("flash.json", b"{}"), ("partitions_p4_ota.bin", partitions()), (app, p4_app(key)))
    with tarfile.open(p, "w") as t:
        for n, data in files:
            ti = tarfile.TarInfo(n)
            ti.size = len(data)
            t.addfile(ti, io.BytesIO(data))
    return p


def package(version: int, d: str) -> bytes:
    """A P4 update package signed with the TEST key by ota_sign: manifest || image, padded,
    then the C6 bundle it carries."""
    app = p4_app(b.TEST_PUB)
    payload = app + b"\xff" * (-len(app) % 4096) + C6_BUNDLE
    pin, mout = os.path.join(d, f"payload-{version}.bin"), os.path.join(d, f"m-{version}.bin")
    with open(pin, "wb") as f:
        f.write(payload)
    subprocess.run(
        [OTA_SIGN, "sign", "--key-file", TEST_KEY, "--version", str(version), "--board", "16"]
        + ["--in", pin, "--out", mout],
        check=True,
        capture_output=True,
    )
    return open(mout, "rb").read() + payload


class Lamp:
    """One P4 + C6 board on its own clock. Console lines go to whoever holds the port:
    the capture (dut0.log) or the hitl-flash / hitl-monitor that took it."""

    def __init__(self, serial_dir: str, crash_logged: bool):
        self.lock = threading.RLock()
        self.crash_logged = crash_logged
        self.cap = os.path.join(serial_dir, "dut0.log")
        open(self.cap, "w").close()
        self.vbase, self.tref = 0.0, time.monotonic()
        self.events: list = []  # heap of (v, seq, fn)
        self.cur: float | None = None  # the event being run: its time is "now"
        self.seq = 0
        self.sink: list[str] | None = None  # None: the capture
        self.image = "old"
        self.creds = False
        self.kiosk = {"enabled": False, "secret": ""}
        self.effect = False
        self.app_version = 0
        self.state = "off"  # running | looping | bare | down
        self.reach_at = 1e18
        self.i = 0  # starts since the last POWERON
        self.opens: list[tuple[str, str]] = []  # (what opened the port, start kinds before)
        self.kinds: list[str] = []  # every start: "<reason>:<kind>"
        self.conns: set = set()
        self.ota = None
        self.trust = "release"
        self.loop = asyncio.new_event_loop()
        ready = threading.Event()
        threading.Thread(target=self._serve, args=(ready,), daemon=True).start()
        ready.wait(10)

    # --- clock + console --------------------------------------------------------------
    def now(self) -> float:
        return self.vbase + (time.monotonic() - self.tref) * LAMP_RATE

    def t(self) -> float:
        return self.cur if self.cur is not None else self.now()

    def jump(self, dt: float) -> None:
        """Time the rig spends with the port (a flash, a monitor) passes at once."""
        self.vbase += dt
        self.advance()

    def at(self, dt: float, fn) -> None:
        self.seq += 1
        heapq.heappush(self.events, (self.t() + dt, self.seq, fn))

    def at_v(self, v: float, fn) -> None:
        self.seq += 1
        heapq.heappush(self.events, (v, self.seq, fn))

    def advance(self, to: float | None = None) -> None:
        with self.lock:
            to = self.now() if to is None else to
            while self.events and self.events[0][0] <= to:
                v, _, fn = heapq.heappop(self.events)
                self.cur = v
                try:
                    fn(v)
                finally:
                    self.cur = None

    def emit(self, v: float, line: str) -> None:
        if self.sink is not None:
            self.sink.append(line)
        else:
            with open(self.cap, "a", encoding="utf-8") as f:
                f.write(f"{v:09.3f} {line}\n")

    # --- resets + starts --------------------------------------------------------------
    def reset(self, reason: str, opener: str | None = None) -> None:
        """POWERON (EN) or a software reset: the board starts over from now."""
        with self.lock:
            if self.cur is None:
                self.advance()
            if opener:
                self.opens.append((opener, ",".join(self.kinds[-3:])))
            self.events.clear()
            self.drop_all()
            self.state = "down"
            self.at(BOOT_DELAY, lambda t: self.start(t, reason))

    def start(self, v: float, reason: str) -> None:
        rom = {
            "POWERON": "0x1 (POWERON)",
            "PANIC": "0xc (SW_CPU_RESET)",
            "SW": "0xc (SW_CPU_RESET)",
        }
        app = {"POWERON": "POWERON (1)", "PANIC": "PANIC (4)", "SW": "SW (3)"}
        self.emit(v, "ESP-ROM:esp32p4-eco7-20260109")
        self.emit(v, f"rst:{rom[reason]},boot:0x30f (SPI_FAST_FLASH_BOOT)")
        self.i = 0 if reason == "POWERON" else self.i + 1
        if self.image == "crash" and self.i >= 6:
            # As on the board (hold 4): the C6's line in the middle of the app's.
            self.emit(v, "[boot] res[c6] front-end areas: flash 16 MB, 6 partitions: usable")
            self.emit(v, f"et_reason={app[reason]}")
        else:
            self.emit(v, f"[boot] reset_reason={app[reason]}")
        if self.image == "crash":
            i = self.i
            if i >= 6:
                # As on the board: a C6 line lands in the middle of the [safe] line.
                self.emit(
                    v,
                    "[safe] start=bare failed=[c6] front-end areas: flash 16 MB, 6 partitions: usable",
                )
                self.emit(v, "6 cause=2 remembered=0")
                self.emit(
                    v, "[safe] bare start (try 0): status and an update only, no settings read"
                )
                self.kinds.append(f"{reason}:bare")
                self.up(v, bare=True)
                return
            kind = "first" if i == 0 else ("normal" if i < 3 else "safe")
            failed = i if i <= 3 else i - 3
            if i:
                self.emit(v, f"[safe] start={kind} failed={failed} cause=2 remembered=0")
            if self.crash_logged:
                as_ = "safe" if kind == "safe" else "normal"
                self.emit(
                    v,
                    f"[safe] test image: crashing on purpose in 4 s (start={as_}, crash {i + 1} of 16)",
                )
            self.kinds.append(f"{reason}:{kind}+crash")
            self.state = "looping"
            self.at_v(v + CRASH_AFTER, self.crash)
            return
        self.kinds.append(f"{reason}:{self.image}")
        self.up(v, bare=False)

    def crash(self, v: float) -> None:
        self.emit(v, "abort() was called at PC 0x400109a9 on core 1")
        self.emit(v, "Backtrace: 0x4ff00a1e:0x4ff3c1a0")
        self.state = "down"
        self.at_v(v + BOOT_DELAY, lambda t: self.start(t, "PANIC"))

    def up(self, v: float, bare: bool) -> None:
        build = "5cace5a7" if self.image == "release" else "a755541a"
        self.emit(v, f'[player] identity 02:00:00:00:B5:02 / "{NAME}" build {build}')
        self.emit(v, C6_LINE)
        self.emit(v, f'[player] identity from the front end: {FE_MAC} "{NAME}"')
        self.emit(v, "[ble] advertising")
        self.emit(v, "[heap] boot done: 120000 B free")
        self.state = "bare" if bare else "running"
        self.reach_at = v + 3.0

    def reachable(self) -> bool:
        with self.lock:
            self.advance()
            return self.state in ("running", "bare") and self.creds and self.now() >= self.reach_at

    def ble_up(self) -> bool:
        with self.lock:
            self.advance()
            return self.state in ("running", "bare")

    # --- the rig's tools ------------------------------------------------------------------
    def take_port(self, what: str) -> None:
        self.jump(SSH_S)  # the capture reads on until the tool has the port
        self.emit(self.t(), f"[capture] paused for: {what}")

    def give_back(self) -> None:
        self.sink = None
        self.emit(self.t(), "[capture] started on /dev/ttyACM7 (non-resetting)")

    def flash(self, tar_path: str, erase: bool, monitor: bool, seconds: float) -> str:
        tar = os.path.basename(tar_path)
        with self.lock:
            self.advance()
            self.take_port(f"hitl-flash {tar_path}")
            self.sink = []  # the board runs on while esptool connects; nobody reads it
            self.jump(ESPTOOL_CONNECT_S)
            self.sink = out = ["esptool v5.6.0"]
            self.opens.append(("hitl-flash", ",".join(self.kinds[-3:])))
            self.events.clear()
            self.drop_all()
            self.state = "down"
            self.jump(FLASH_S)
            self.image = "crash" if "crash" in tar else ("release" if "1.19.5" in tar else "normal")
            self.trust = image_trust(tar_path)
            self.app_version = 0  # the record is bound to the slot's hash: a USB flash drops it
            if erase:
                self.creds, self.effect = False, False
                self.kiosk = {"enabled": False, "secret": ""}
            out.append("Hash of data verified.")
            out.append("Hard resetting via RTS pin...")
            self.at(BOOT_DELAY, lambda t: self.start(t, "POWERON"))
            self.jump(POST_FLASH_S)  # hitl-flash's own read: no reset
            if monitor:
                self.reset("POWERON", opener="hitl-monitor after hitl-flash")
                self.jump(seconds)
            self.give_back()
            return "\n".join(out) + "\n"

    def monitor(self, seconds: float, reset: bool) -> str:
        with self.lock:
            self.advance()
            self.take_port(f"hitl-monitor {'--reset ' if reset else ''}--seconds {seconds:g}")
            self.sink = out = []
            self.reset("POWERON", opener="hitl-monitor --reset" if reset else "hitl-monitor")
            self.jump(seconds)
            self.give_back()
            return "\n".join(out) + "\n"

    def provision(self, address: str) -> str:
        with self.lock:
            self.advance()
            want = b.ble_address(f'[player] identity from the front end: {FE_MAC} "{NAME}"')
            if self.state != "running" or address != want:
                raise b.HarnessError(f"no Improv device {address}")
            self.creds = True
            self.reach_at = self.now() + 3.0
            return f"http://{ADDR}/"

    # --- the player protocol ----------------------------------------------------------
    def welcome(self) -> bytes:
        w = {"type": "welcome", "mac": FE_MAC.lower(), "deviceName": NAME, "fwVersion": "x"}
        if self.state == "bare":
            w["safeStart"] = {"waitingForUpdate": True}
        return pw.encode_server(w)

    def ota_status(self, state, offset=0) -> bytes:
        st = oc.pb.OtaStatus(
            state=state, offset=offset, max_chunk=4096, slot_size=8 << 20, mode=oc.MODE_APP
        )
        st.app_version = self.app_version
        return oc.pb.ServerMessage(ota_status=st).SerializeToString()

    def handle(self, raw: bytes, sess: dict) -> list[bytes]:
        """One client frame -> its replies. A session takes nothing before its hello."""
        with self.lock:
            self.advance()
            m = pw.decode_client(raw)
            t = m["type"]
            if not sess.get("hello"):
                if t != "hello":
                    raise ConnectionAbortedError(f"{t} before hello")
                sess["hello"] = True
                return [self.welcome()]
            if t == "hello":
                return [self.welcome()]
            if t == "get_ota_status":
                return [self.ota_status(oc.IDLE)]
            if t in ("ota_begin", "ota_chunk", "ota_finish", "ota_abort"):
                return self.handle_ota(raw)
            if self.state == "bare":
                return [err("bare_start")]
            return self.handle_normal(m, sess)

    def handle_ota(self, raw: bytes) -> list[bytes]:
        c = oc.pb.ClientMessage.FromString(raw)
        arm = c.WhichOneof("msg")
        if arm == "ota_begin":
            if self.trust != "test":  # the packages here are test-signed
                st = oc.pb.OtaStatus(state=oc.FAILED, error="bad_signature", mode=oc.MODE_APP)
                return [oc.pb.ServerMessage(ota_status=st).SerializeToString()]
            man = oc.Manifest.parse(c.ota_begin.manifest)
            floor = BUILT if self.state == "bare" else (0 if c.ota_begin.allow_downgrade else BUILT)
            if man.version < floor:
                return [err("downgrade", "below the installed version")]
            self.ota = {"version": man.version, "size": man.size, "off": 0}
            return [self.ota_status(oc.RECEIVING, 0)]
        if self.ota is None:
            return [err("ota_idle")]
        if arm == "ota_chunk":
            if c.ota_chunk.offset != self.ota["off"]:
                return [err("ota_offset")]
            self.ota["off"] += len(c.ota_chunk.data)
            return [self.ota_status(oc.RECEIVING, self.ota["off"])]
        if arm == "ota_abort":
            self.ota = None
            return [self.ota_status(oc.IDLE)]
        if arm == "ota_finish":
            if self.ota["off"] != self.ota["size"]:
                return [err("ota_short")]
            self.app_version, self.image, self.ota = self.ota["version"], "next", None
            out = [self.ota_status(oc.INSTALLED, self.app_version)]
            self.at(0.5, lambda t: self.reset("SW"))
            return out
        return [err("unknown")]

    def handle_normal(self, m: dict, sess: dict) -> list[bytes]:
        t, k = m["type"], self.kiosk
        locked = k["enabled"] and not sess.get("unlocked")
        if t == "set_led_count":
            self.at(0.5, lambda _t: self.reset("SW"))  # sizes its buffers: a restart
            return [pw.encode_server({"type": "led_count_state", "ledCount": m.get("ledCount", 0)})]
        if t == "get_hardware_config":
            return [pw.encode_server({"type": "hardware_config_state"})]
        if t == "upload_chunk":
            return [pw.encode_server({"type": "result_ready" if m.get("last") else "chunk_ack"})]
        if t == "submit_effect":
            self.effect = True
            return [pw.encode_server({"type": "result_ready"})]
        if t == "set_kiosk_config":
            if locked:
                return [err("kiosk_locked")]
            if m.get("enabled") and not self.effect:
                return [err("kiosk_no_effect")]
            k["enabled"] = bool(m.get("enabled"))
            k["secret"] = m.get("ownerSecret") or k["secret"]
            return [self.kiosk_status(sess)]
        if t == "kiosk_unlock":
            if not k["enabled"] or m.get("secret") != k["secret"]:
                return [err("kiosk_bad_secret")]
            sess["unlocked"] = True
            return [self.kiosk_status(sess)]
        if t == "get_kiosk_status":
            return [self.kiosk_status(sess)]
        if t == "ota_reboot":
            return [err("ota_idle")]
        if t == "set_device_name":
            return [err("kiosk_locked")] if locked else [self.welcome()]
        return [err("unknown_request", t)]

    def kiosk_status(self, sess: dict) -> bytes:
        return pw.encode_server(
            {
                "type": "kiosk_status",
                "enabled": self.kiosk["enabled"],
                "ownerUnlocked": bool(sess.get("unlocked")),
            }
        )

    def ble_exchange(self, frames: list[bytes]) -> dict:
        if not self.ble_up():
            return {"ok": False, "error": "no device", "replies_b64": [], "link_losses": []}
        sess: dict = {}
        replies = []
        for f in frames:
            try:
                out = self.handle(f, sess)
            except ConnectionAbortedError as e:
                return {"ok": False, "error": str(e), "replies_b64": replies, "link_losses": []}
            replies += [base64.b64encode(x).decode("ascii") for x in out[:1]]
        return {"ok": True, "replies_b64": replies, "link_losses": []}

    # --- wss (plain ws here) ----------------------------------------------------------
    def _serve(self, ready):
        asyncio.set_event_loop(self.loop)

        async def main():
            self.server = await wss.serve(self._conn, "127.0.0.1", 0, max_size=2**22)
            self.port = self.server.sockets[0].getsockname()[1]
            ready.set()
            await asyncio.Future()

        self.loop.run_until_complete(main())

    async def _conn(self, ws):
        if not self.reachable():
            await ws.close()
            return
        self.conns.add(ws)
        sess: dict = {}
        try:
            async for raw in ws:
                try:
                    out = self.handle(raw, sess)
                except ConnectionAbortedError:
                    return
                for x in out:
                    await ws.send(x)
        finally:
            self.conns.discard(ws)

    def drop_all(self) -> None:
        for ws in list(self.conns):
            asyncio.run_coroutine_threadsafe(ws.close(), self.loop)


def err(code: str, message: str = "") -> bytes:
    return pw.encode_server({"type": "error", "code": code, "message": message})


class FakeReservation:
    """The reservation API the script uses, on the fake lamp. ssh is strict: a command
    it does not know fails the run."""

    def __init__(self, lamp: Lamp, serial_dir: str):
        self.lamp = lamp
        self.dir = serial_dir
        self.tmp = tempfile.mkdtemp()
        self.id, self.host, self._unit = "fake", "fake-rig", "p4-e"
        self.unknown: list[str] = []

    def acquire(self):
        self.acquired = getattr(self, "acquired", 0) + 1

    def release(self):
        pass

    def wifi(self):
        return ("test-net", "test-pass")

    def _serial_dir(self):
        return self.dir

    def scp_to(self, paths):
        for p in paths:
            shutil.copy(p, self.tmp)

    def forward(self, host, port):
        assert host == ADDR, f"forward to {host}: not the provisioned address"
        return contextlib.nullcontext(self.lamp.port)

    def ssh_serialized(self, cmd, capture=False, timeout=None, **_):
        a = shlex.split(cmd)
        if a[0] == "hitl-flash":
            out = self.lamp.flash(
                a[1],
                "--erase-fs" in a,
                "--monitor" in a,
                float(a[a.index("--monitor-seconds") + 1]) if "--monitor" in a else 0,
            )
            return subprocess.CompletedProcess(cmd, 0, out, "")
        if a[0] == "hitl-monitor":
            out = self.lamp.monitor(float(a[a.index("--seconds") + 1]), "--reset" in a)
            return subprocess.CompletedProcess(cmd, 0, out, "")
        self.unknown.append(cmd)
        return subprocess.CompletedProcess(cmd, 127, "", f"unknown {a[0]}")

    def ssh(self, cmd, capture=False, timeout=None, **_):
        if "/dev/tcp/" in cmd:
            up = self.lamp.reachable() and f"/dev/tcp/{ADDR}/" in cmd
            return subprocess.CompletedProcess(cmd, 0, "up\n" if up else "down\n", "")
        if "hitl_ble_player.py exchange" in cmd:
            a = shlex.split(cmd.split("python3", 1)[1])
            if "--frames-file" in a:
                text = open(a[a.index("--frames-file") + 1], encoding="ascii").read()
                frames = [base64.b64decode(x) for x in text.split()]
            else:
                frames = [base64.b64decode(x) for x in a[a.index("--frames-b64") + 1].split(",")]
            r = self.lamp.ble_exchange(frames)
            return subprocess.CompletedProcess(cmd, 0 if r["ok"] else 1, json.dumps(r) + "\n", "")
        if cmd.startswith("python3 -c") and "HITL-SERIAL-FILE" in cmd:
            self.lamp.advance()
            return subprocess.run(["bash", "-c", cmd], capture_output=True, text=True)
        self.unknown.append(cmd)
        return subprocess.CompletedProcess(cmd, 127, "", "unknown command")


def write(d: str, name: str, data: bytes) -> str:
    p = os.path.join(d, name)
    with open(p, "wb") as f:
        f.write(data)
    return p


class BareStartDryRun(unittest.TestCase):
    def run_script(
        self, crash_logged: bool, normal_key: bytes = b.TEST_PUB, extra=("--usb-repeat",)
    ):
        d = tempfile.mkdtemp()
        serial = os.path.join(d, "serial")
        os.makedirs(serial)
        lamp = Lamp(serial, crash_logged)
        res = FakeReservation(lamp, serial)
        tars = {
            "esp32p4_player_c6_flashbundle.tar": bundle(
                d, "esp32p4_player_c6_flashbundle.tar", "esp32p4_player_c6.bin", normal_key
            ),
            "esp32p4_player_c6_crash_flashbundle.tar": bundle(
                d,
                "esp32p4_player_c6_crash_flashbundle.tar",
                "esp32p4_player_c6_crash.bin",
                b.TEST_PUB,
            ),
            "esp32p4-player-1.19.5.tar": bundle(
                d, "esp32p4-player-1.19.5.tar", "esp32p4_player_c6.bin", b.RELEASE_PUB
            ),
        }
        args = b.parse_args(
            [
                "--normal-tar", tars["esp32p4_player_c6_flashbundle.tar"],
                "--crash-tar", tars["esp32p4_player_c6_crash_flashbundle.tar"],
                "--update-pkg", write(d, "next.ota", package(999000000, d)),
                "--older-pkg", write(d, "older.ota", package(900101, d)),
                "--cleanup-tar", tars["esp32p4-player-1.19.5.tar"],
                "--log-dir", os.path.join(d, "logs"),
                "--scheme", "ws",
                "--fx-compile", "unused",
                "--ota-sign", OTA_SIGN,
                *extra,
            ]
        )  # fmt: skip
        gate = b.BareGate(args, res=res)
        with (
            mock.patch.object(
                b, "provision_dut", lambda r, s, p, t, address: lamp.provision(address)
            ),
            mock.patch.object(b, "compile_fx", lambda tool, src: b"FXB0"),
        ):
            rc = gate.run()
        return rc, gate, lamp, res

    def test_every_phase_passes_and_nothing_resets_the_loop(self):
        self.assertTrue(crash_line_reaches_console(main_cpp()), "crash line not via Log()")
        rc, gate, lamp, res = self.run_script(crash_logged=True)
        verdicts = {p.name: p.verdict for p in gate.phases}
        failed = [(p.name, w, d) for p in gate.phases for w, ok, d in p.checks if not ok]
        self.assertEqual(failed, [])
        self.assertEqual(
            verdicts,
            {"setup": "PASS", "usb": "PASS", "bare": "PASS", "ble": "PASS", "cleanup": "PASS"},
        )
        self.assertEqual(rc, 0)
        self.assertEqual(res.unknown, [])
        # Every port open, in order: only the steps meant to reset.
        self.assertEqual(
            [o for o, _ in lamp.opens],
            [
                "hitl-flash",  # setup: the normal bundle
                "hitl-monitor after hitl-flash",  # setup reads its boot
                "hitl-flash",  # usb: the crash image (no monitor)
                "hitl-monitor --reset",  # the one deliberate pulse
                "hitl-flash",  # the second flash, while it loops
                "hitl-flash",  # clean-up: 1.19.5
                "hitl-monitor after hitl-flash",
            ],
        )
        # The second flash landed in a loop, not in a bare start.
        self.assertNotIn("bare", lamp.opens[4][1])
        # From the second flash to the bare start: one POWERON (its reset), then panics.
        last = max(i for i, k in enumerate(lamp.kinds) if k == "POWERON:first+crash")
        after = lamp.kinds[last:]
        bare_at = next(i for i, k in enumerate(after) if k.endswith(":bare"))
        self.assertEqual([k.split(":")[0] for k in after[1 : bare_at + 1]], ["PANIC"] * bare_at)
        usb = next(p for p in gate.phases if p.name == "usb")
        self.assertTrue(
            any("starts after the first flash: POWERON:first+crash" in n for n in usb.notes)
        )
        bare = next(p for p in gate.phases if p.name == "bare")
        st = [n for n in bare.notes if n.startswith("starts up to the bare start")][0]
        self.assertTrue(st.endswith("PANIC:safe+crash, PANIC:bare"), st)  # the split line parsed
        self.assertNotIn("first", st.split("POWERON:first+crash", 1)[1])

    def test_hold5_plan_no_usb_repeat_and_offline_offers(self):
        """The fifth hold's plan: setup, the crash flash, bare (Wi-Fi refusals and the older
        package), the whole update over Bluetooth, clean-up by USB. Every package went through
        the receiver's checks (ota_sign offer) first, with the board's expected answer."""
        rc, gate, lamp, res = self.run_script(crash_logged=True, extra=())
        failed = [(p.name, w, d) for p in gate.phases for w, ok, d in p.checks if not ok]
        self.assertEqual(failed, [])
        self.assertEqual(rc, 0)
        self.assertEqual(
            [o for o, _ in lamp.opens],
            ["hitl-flash", "hitl-monitor after hitl-flash", "hitl-flash", "hitl-flash",
             "hitl-monitor after hitl-flash"],
        )  # fmt: skip
        pre = gate.preflight()
        got = {w: d for w, ok, d in pre.checks if ok}
        self.assertEqual(got["offer_older_wifi"], "want downgrade, got downgrade (begin)")
        self.assertEqual(got["offer_update_ble"], "want ok, got ok")
        self.assertIn("bare_floor", got)
        self.assertIn("update_layout", got)

    def test_release_trust_bundle_stops_before_any_reservation(self):
        """Hold 4: bundles built without --//firmware/ota:trust=test. Caught offline."""
        rc, gate, lamp, res = self.run_script(crash_logged=True, normal_key=b.RELEASE_PUB)
        self.assertEqual(rc, 1)
        self.assertEqual(getattr(res, "acquired", 0), 0)
        self.assertEqual(lamp.opens, [])

    def test_serial_crash_line_fails_usb_and_ble_still_runs(self):
        """Hold 3: no crash line on the console. usb fails; bare and ble still run and pass."""
        rc, gate, lamp, res = self.run_script(crash_logged=False)
        verdicts = {p.name: p.verdict for p in gate.phases}
        self.assertEqual(verdicts["usb"], "FAIL")
        loops = next(c for c in gate.phases[1].checks if c[0] == "loops")
        self.assertFalse(loops[1])
        self.assertEqual(verdicts["bare"], "PASS")
        self.assertEqual(verdicts["ble"], "PASS")
        self.assertEqual(verdicts["cleanup"], "PASS")
        self.assertEqual(rc, 1)

    def test_fake_is_strict(self):
        d = tempfile.mkdtemp()
        lamp = Lamp(d, True)
        lamp.image, lamp.state, lamp.creds, lamp.reach_at = "normal", "running", True, 0
        sess: dict = {}
        with self.assertRaises(ConnectionAbortedError):  # nothing before the hello
            lamp.handle(pw.encode_client({"type": "upload_chunk", "seq": 0, "last": True}), sess)
        lamp.handle(pw.encode_client({"type": "hello", "client": "t"}), sess)
        r = pw.decode_server(
            lamp.handle(pw.encode_client({"type": "set_kiosk_config", "enabled": True}), sess)[0]
        )
        self.assertEqual(r.get("code"), "kiosk_no_effect")
        self.assertFalse(crash_line_reaches_console(
            '#if defined(LM_P4_CRASH_UNLESS_BARE)\n Serial.printf("[safe] test image: crashing on purpose");\n#endif'
        ))  # fmt: skip
        # A plain hitl-monitor open is a POWERON: it clears the streak.
        lamp.image = "crash"
        lamp.monitor(40, reset=False)
        lamp.monitor(12, reset=False)
        self.assertEqual(
            lamp.kinds[-3:], ["POWERON:first+crash", "PANIC:normal+crash", "PANIC:normal+crash"]
        )


if __name__ == "__main__":
    unittest.main()
