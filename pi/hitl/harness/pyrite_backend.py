"""HITL_BACKEND=pyrite: a `Reservation` whose "rig" is one simulated ESP32-C6 in pyrite (`sim run --scenario`).

The on-hardware tests run unchanged: they still call res.scp_to / res.ssh("hitl-flash ...") / provision_dut /
res.forward / res.wifi, and this class answers those calls from the simulator instead of a Raspberry Pi.
See pi/hitl/sim/README.md for what is served and what raises NotImplementedError.

Env: PYRITE_SIM (sim binary), PYRITE_PEERS (a github.com/simantic-dev/examples checkout: the BLE
central + WS2812 peers; the C6 ROM is built into sim), PYRITE_WS2812 (override the decoder peer
path), HITL_PYRITE_ESPTOOL (esptool command),
HITL_PYRITE_IMAGE (boot this merged flash image at acquire, for --skip-flash runs),
HITL_PYRITE_LOGDIR (dump the last boot's full serial there),
HITL_PYRITE_VTIME=1 (the test code's clock is the sim's virtual time, and the gateway answers NTP
from it: sim/shims/python/vtime.py;
needs a sim with `gateway: ntp:`, 0.11.10 or later),
HITL_PYRITE_RFC2217=1 (`hitl-monitor --reset` resets the chip in place over RFC 2217; needs a sim
with `bridge: rfc2217:`, 0.11.10 or later).
Rig-side `python3 <script>` commands run locally against the bleak shim (sim/shims/python/bleak)
over the sim's host-driven BLE central.
"""

from __future__ import annotations

import atexit
import base64
import importlib.util
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from string import Template

import hitl_client
import provision
from hitl_client import Reservation, ReserveError

_HERE = os.path.dirname(os.path.abspath(__file__))
_SIM_DIR = os.path.join(_HERE, "..", "sim")
_SHIMS = os.path.join(_SIM_DIR, "shims", "python")

SSID, PSK = "splanclab", "splanc-pass-123"  # the in-engine AP and the scripted phone share these
_FLASH_SIZE = 4 << 20
_MAX_WALL_S = float(os.environ.get("HITL_PYRITE_MAX_WALL", "3600"))
# The sim runs slower than real time on a loaded host, so "seconds of serial" cannot be wall seconds: a
# monitor returns once its marker shows, or after this many times the requested window.
_PATIENCE = 8.0
# The simulated chip's factory base MAC (eFuse; set by the scenario's `mac:`). The rig daemon names a board
# c6-<last three bytes of its USB serial>, which on a C6 is this MAC.
_MAC = "24:0a:c4:ef:ea:5e"
_UNIT = "c6-" + _MAC.replace(":", "")[-6:]


def _load_vtime():
    spec = importlib.util.spec_from_file_location("vtime", os.path.join(_SHIMS, "vtime.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _vtime() -> bool:
    return os.environ.get("HITL_PYRITE_VTIME") == "1"


def _rfc2217() -> bool:
    return os.environ.get("HITL_PYRITE_RFC2217") == "1"


_USJ_HEX = re.compile(
    r"^\[([\d.]+)s\] \(usj\) ((?:[0-9A-Fa-f]{2} ?)+)$"
)  # hex, not --ascii: that turns every non-ASCII byte into "."
_FRAME = re.compile(r"^\[(strip1?)\] WS2812 frame (\d+): (\d+) px grb=(.*?) bad=(\d+)")


def _dilate_timeouts() -> None:
    """The sim runs HITL_PYRITE_TIME_SCALE times slower than silicon (a loaded host: 5-10x), so the fixed wall timeouts
    a test gives plain urlopen / socket.create_connection (the cert-page GET's 15 s, the manifest
    probe) and websockets.connect's open_timeout stretch by it.
    """
    import socket
    import urllib.request

    scale = float(os.environ.get("HITL_PYRITE_TIME_SCALE", "1"))
    if scale == 1 or getattr(socket.create_connection, "dilated", False):
        return
    orig_open, orig_conn = urllib.request.urlopen, socket.create_connection

    def stretch(t):
        return t * scale if isinstance(t, (int, float)) else t

    def urlopen(url, data=None, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, **kw):
        return orig_open(url, data, stretch(timeout), **kw)

    def create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, *a, **kw):
        return orig_conn(address, stretch(timeout), *a, **kw)

    create_connection.dilated = True
    urllib.request.urlopen, socket.create_connection = urlopen, create_connection
    if not _vtime():  # virtual time replaces the sleeps itself
        _dilate_sleeps()
    try:
        import websockets

        orig_ws = websockets.connect

        def connect(*a, **kw):  # the tests' own open_timeout (8-25 s) is a silicon number
            kw["open_timeout"] = stretch(kw.get("open_timeout", 10))
            for k in (
                "ping_interval",
                "ping_timeout",
            ):  # the keepalive is wall time too (library default 20 s)
                kw[k] = stretch(kw.get(k, 20))
            return orig_ws(*a, **kw)

        websockets.connect = connect
    except ImportError:
        pass


_CURRENT: "PyriteReservation | None" = None


def _free_port_block(n: int) -> list[int]:
    """n free localhost ports for this process's sim, which binds them only when it boots. They come from a block
    of its own (by pid) below the range the kernel picks ports from: asking the kernel for one free port at a time
    gave the same port twice, and another test's socket could take one before the boot."""
    for i in range(1000):
        base = 20000 + (os.getpid() + i) % 1000 * 10
        socks = []
        try:
            for port in range(base, base + n):
                for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
                    socks.append(socket.socket(socket.AF_INET, kind))
                    socks[-1].bind(("127.0.0.1", port))
            return list(range(base, base + n))
        except OSError:
            continue
        finally:
            for s in socks:
                s.close()
    raise ReserveError("no free block of localhost ports")


def _seen(log: str, pattern: str, arm: str) -> bool:
    """Whether a line matches `pattern`; with `arm`, only from the first line that matches it on."""
    armed = not arm
    for line in log.splitlines():
        armed = armed or bool(re.search(arm, line))
        if armed and re.search(pattern, line):
            return True
    return False


def _stamp(t: float) -> str:  # serial_capture.py's line prefix, which the gates' parsers expect
    return time.strftime("%H:%M:%S", time.gmtime(t)) + ".%03dZ " % int((t % 1) * 1000)


def _dilate_sleeps() -> None:
    """A test's `sleep(s)` of a second or more waits for the DUT (a debounced flash save, a
    fallback, a lease): sleep s seconds of the
    sim's own clock (the newest serial timestamp), not wall seconds, which the sim spends at well under real time.
    """
    import asyncio

    orig_sleep, orig_async = time.sleep, asyncio.sleep

    def sim_wait(delay):
        res = _CURRENT
        if not res or not res._proc or delay < 1:
            return None
        return res, res._vt + delay, time.monotonic() + delay * _PATIENCE

    def sleep(delay):
        w = sim_wait(delay)
        if not w:
            return orig_sleep(delay)
        res, until, end = w
        while res._vt < until and time.monotonic() < end and res._proc and res._proc.poll() is None:
            orig_sleep(0.25)

    async def asleep(delay, result=None):
        w = sim_wait(delay)
        if not w:
            return await orig_async(delay, result)
        res, until, end = w
        while res._vt < until and time.monotonic() < end and res._proc and res._proc.poll() is None:
            await orig_async(0.25)
        return result

    time.sleep, asyncio.sleep = sleep, asleep


class PyriteReservation(Reservation):
    """Same API as Reservation; one sim process per reservation, started by hitl-flash."""

    def __init__(self, *a, **kw) -> None:
        super().__init__(*a, **kw)
        self._dir: str | None = None
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Condition()
        self._serial: list[str] = []  # USB-Serial-JTAG text of the current boot
        self._history: list[str] = []  # the boots before it
        self._stamps: list[float] = (
            []
        )  # time of each line of _history + _serial (the rig's capture stamps its lines)
        self._peer: list[str] = []  # stderr: [phone] / [strip] lines of the current boot
        self._t0 = 0.0
        self._epoch = 0.0
        self._vt = 0.0  # virtual seconds of the newest serial line
        self._boot_vt = 0.0  # _vt at the last in-place reset (0 after a sim start)
        self._ubuf = b""  # USJ bytes of an unfinished line
        self._ports: dict[int, int] = {}
        self._ble_port = self._mdns_port = self._usj_port = 0
        self._image: str | None = None
        self._regions: list[tuple[int, bytes]] = []
        self._clock = None  # vtime.Clock under HITL_PYRITE_VTIME=1

    def dut_board(self) -> str:
        """The simulated C6 uses the default SuperMini wiring (GPIO20 and GPIO14)."""
        return "default"

    # --- lifecycle -----------------------------------------------------
    def acquire(self) -> None:
        global _CURRENT
        _dilate_timeouts()
        _CURRENT = self
        self._dir = tempfile.mkdtemp(prefix="hitl-pyrite-")
        self.id, self.host, self._unit = "pyrite", "127.0.0.1", _UNIT
        self.server = self._serve_status()
        ports = _free_port_block(7)
        self._ports = dict(zip((443, 80, 81), ports))
        # _osc_port: the gateway's UDP forward to the DUT's OSC port 9000
        self._osc_port, self._ble_port, self._mdns_port, self._usj_port = ports[3:]
        os.makedirs(os.path.join(self._dir, "lock"))
        if _vtime() and not self._clock:
            vtime = _load_vtime()
            self._clock = vtime.Clock(os.path.join(self._dir, "vtime"), create=True)
            vtime.install(
                self._clock,
                (os.path.dirname(os.path.abspath(__file__)) + os.sep,),
                exclude=(__file__,),
            )
            print(
                "pyrite: virtual time: the test code's time/monotonic/sleep follow the sim's clock",
                flush=True,
            )
        for f in (
            "bleak",
            "sitecustomize.py",
            "vtime.py",
        ):  # a raw _ssh_base() command sets PYTHONPATH to tmp alone
            os.symlink(os.path.abspath(os.path.join(_SHIMS, f)), os.path.join(self._dir, f))
        self.user = "pyrite"
        atexit.register(self._stop)
        print(f"reserved: pyrite sim in {self._dir}", flush=True)
        if os.environ.get("HITL_PYRITE_IMAGE"):
            self._image = os.environ["HITL_PYRITE_IMAGE"]
            self._start()

    def _serve_status(self) -> str:
        """The rig daemon's HTTP face the LED test reads directly: /status (a logic analyzer is present) and the
        analyzer broker's `capture` op, answered by the WS2812 decoder peer. Any other op is a 400 (the caller then
        grades without the analyzer), never a 5xx: hitl_client.daemon_call takes that for a restarting daemon and
        retries it for 180 s.
        """
        import http.server

        me = self

        class H(http.server.BaseHTTPRequestHandler):
            def _send(self, code: int, body: dict) -> None:
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self._send(
                    200,
                    {
                        "host": "pyrite-sim",
                        "provisioning": {"ssid": SSID, "psk": PSK},
                        "shared": [{"kind": "logic-analyzer", "present": True}],
                        "units": [
                            {
                                "name": me._unit,
                                "type": "esp32c6",
                                "capabilities": ["chip:esp32c6"],
                                "active": {"id": me.id, "unit": me._unit},
                            }
                        ],
                    },
                )

            def do_POST(self):
                body = json.loads(
                    self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}"
                )
                if body.get("op") != "capture":
                    return self._send(
                        400,
                        {
                            "error": f"pyrite backend serves analyzer op 'capture' only, not {body.get('op')!r}"
                        },
                    )
                try:
                    self._send(200, json.loads(me._hitl_capture([])))
                except Exception as e:  # noqa: BLE001
                    self._send(500, {"error": str(e)})

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self._http = srv
        return f"http://127.0.0.1:{srv.server_port}"

    def release(self, outcome: str | None = None) -> None:
        failing = hitl_client._exc_is_failure(sys.exc_info()[1])
        self._stop()
        if getattr(self, "_http", None):
            self._http.shutdown()
        text = "".join(
            f"{_stamp(t)}{ln}\n" for t, ln in zip(self._stamps, self._history + self._serial)
        )
        if os.environ.get(
            "HITL_PYRITE_LOGDIR"
        ):  # the whole last boot's serial + peer log, for evidence
            with open(
                os.path.join(os.environ["HITL_PYRITE_LOGDIR"], f"{os.getpid()}.serial.log"), "w"
            ) as f:
                f.write(
                    text
                    + "\n----- peers (sim stderr) -----\n"
                    + "".join(f"{ln}\n" for ln in self._peer)
                )
        if text:
            self.serial_logs["usj"] = text
            hitl_client._SERIAL_LOGS.append([f"{_UNIT} usj (sim)", text, False])
        if failing:
            hitl_client._dump_serial_logs()
        self.id = None
        if self._dir:
            shutil.rmtree(self._dir, ignore_errors=True)
            self._dir = None

    # --- the sim -------------------------------------------------------
    def _render(self, name: str, **kw) -> str:
        with open(os.path.join(_SIM_DIR, name + ".tmpl")) as f:
            body = Template(f.read()).substitute(**kw)
        path = os.path.join(self._dir, name)
        with open(path, "w") as f:
            f.write(body)
        return path

    def _start(self, keep_flash: bool = False) -> None:
        """Boot the sim. `keep_flash`: boot the flash as the previous run left it (the sim dumps it
        at SIGTERM), as a chip reset does."""
        self._stop()
        state = os.path.join(self._dir, "flash.state")
        boot = self._image
        if keep_flash and os.path.exists(state) and os.path.getsize(state) == _FLASH_SIZE:
            boot = os.path.join(self._dir, "flash.boot")
            shutil.copy(state, boot)
        elif os.path.exists(state):
            os.remove(state)
        sf = os.environ.get("PYRITE_PEERS") or ""
        central = os.path.join(sf, "peers/ble/host_central.py")
        ws2812 = os.environ.get("PYRITE_WS2812") or os.path.join(sf, "peers/led/ws2812.py")
        for p in (central, ws2812):
            if not os.path.isfile(p):
                raise ReserveError(
                    f"PYRITE_PEERS={sf!r} is not a simantic-dev/examples checkout with {p}"
                )
        # serial stamps (and, under virtual time, NTP and the test's clock) are epoch + sim seconds
        epoch = self._clock.sim_started() if self._clock else time.time()
        phone = self._render(
            "phone.py",
            port=self._ble_port,
            central=central,
            vtime=repr(os.path.join(self._dir, "vtime") if self._clock else ""),
        )
        board = self._render("dev.board", phone=phone, ws2812=ws2812)
        scenario = self._render(
            "scenario.yaml",
            flash=boot,
            board=board,
            ssid=SSID,
            psk=PSK,
            p443=self._ports[443],
            p80=self._ports[80],
            p81=self._ports[81],
            mdns=self._mdns_port,
            osc=self._osc_port,
            usj=self._usj_port,
            usj_bridge="rfc2217" if _rfc2217() else "tcp",
            ntp=f", ntp: {epoch:.6f}" if self._clock else "",
            mac=_MAC,
            timeout=int(_MAX_WALL_S * 2),
        )
        sim = os.environ.get("PYRITE_SIM", "sim")
        with self._lock:
            self._history += (
                self._serial
            )  # the rig's serial capture runs across resets: the gates grade every boot
            self._serial, self._peer = [], []
            self._vt, self._boot_vt, self._ubuf = 0.0, 0.0, b""
        self._t0 = time.monotonic()
        self._epoch = epoch
        self._proc = subprocess.Popen(
            [
                sim,
                "run",
                "--scenario",
                scenario,
                *(["--real-time"] if os.environ.get("PYRITE_SIM_REALTIME", "1") != "0" else []),
                "--dump-mem",
                f"{state}@0x30000000+{_FLASH_SIZE:#x}",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            start_new_session=True,
        )
        for stream, sink in ((self._proc.stdout, self._serial), (self._proc.stderr, self._peer)):
            threading.Thread(
                target=self._pump, args=(self._proc, stream, sink), daemon=True
            ).start()
        self._wall = threading.Timer(_MAX_WALL_S, self._stop)  # bound every sim run
        self._wall.daemon = True
        self._wall.start()

    def _sim_sleep(self, secs: float) -> None:
        """`secs` of the sim's time (of the host's without HITL_PYRITE_VTIME)."""
        self._clock.sleep(secs) if self._clock else time.sleep(secs)

    def _reset_chip(self) -> None:
        """A host's hard reset over RFC 2217 (DTR off, RTS on, RTS off): the chip reboots, while the sim's clock, AP
        and BLE peers run on. Returns once the ROM banner of the new boot is in the serial log. RTS is held for
        100 sim ms, as esptool does. Sent in one packet, on and off reached the sim at the same instant, and in 4 of
        39 CI runs of led_groups the chip never reset.
        """
        with self._lock:
            mark = len(self._serial)
        end = time.monotonic() + 30 * _PATIENCE
        with socket.create_connection(("127.0.0.1", self._usj_port), timeout=30) as s:
            # IAC SB COM-PORT SET-CONTROL <DTR off | RTS on | RTS off> IAC SE
            dtr_off, rts_on, rts_off = (bytes([255, 250, 44, 5, v, 255, 240]) for v in (9, 11, 12))
            s.sendall(dtr_off + rts_on)
            self._sim_sleep(0.1)
            s.sendall(rts_off)
            s.settimeout(0.2)
            while time.monotonic() < end and self._proc and self._proc.poll() is None:
                try:
                    if not s.recv(65536):
                        time.sleep(0.2)
                except OSError:
                    pass
                with self._lock:
                    for i in range(mark, len(self._serial)):
                        if self._serial[i].startswith("ESP-ROM:"):
                            self._history += self._serial[:i]
                            del self._serial[:i]  # in place: the pump thread holds this list
                            self._boot_vt = self._vt
                            return
        raise ReserveError("no ROM banner after the RFC 2217 reset")

    def _pump(self, proc, stream, sink: list) -> None:
        for line in stream:
            line = line.rstrip("\n")
            if sink is self._serial:
                m = _USJ_HEX.match(line)
                if not m:
                    continue  # uart0 hex dump etc.
                self._vt = float(m.group(1))
                self._ubuf += bytes.fromhex(m.group(2).replace(" ", ""))
                *done, self._ubuf = self._ubuf.split(b"\n")
                for raw in done:
                    with self._lock:
                        sink.append(raw.decode("utf-8", "replace").rstrip("\r"))
                        self._stamps.append(
                            time.time()
                            if os.environ.get("HITL_PYRITE_WALL_STAMPS") and not self._clock
                            else self._epoch + self._vt
                            # default: the DUT's clock (stdout arrives in bursts); wall: when the line
                            # arrived, to match tests that mark phases with time.time()
                        )
                        self._lock.notify_all()
                continue
            with self._lock:
                sink.append(line)
                self._lock.notify_all()
        if (
            self._clock and self._proc is proc and sink is self._serial
        ):  # it died on its own: do not freeze the test's sleeps
            proc.wait()
            self._clock.sim_stopped()

    def _stop(self) -> None:
        p, self._proc = self._proc, None
        if p and p.poll() is None:
            try:
                os.killpg(p.pid, 15)
                p.wait(
                    timeout=30
                )  # the sim dumps the flash (hitl-monitor --reset boots from it) before it exits
            except Exception:  # noqa: BLE001
                os.killpg(p.pid, 9)
                p.wait()
        if self._clock:
            self._clock.sim_stopped()

    def _wait(self, sink: list, pred, timeout: float):
        """Block until pred(text of sink) is truthy, the sim dies, or `timeout` s; return pred's last value."""
        end = time.monotonic() + timeout
        with self._lock:
            while True:
                v = pred("\n".join(sink))
                if v or time.monotonic() >= end or (self._proc and self._proc.poll() is not None):
                    return v
                self._lock.wait(timeout=1.0)

    def _log(self) -> str:
        with self._lock:
            return "\n".join(self._serial) + "\n"

    # --- Reservation API -----------------------------------------------
    def _serial_start(self) -> None:  # no tty to tap: the serial IS the sim's stdout
        pass

    @property
    def tmp(
        self,
    ) -> str:  # this machine is the "rig": the scratch dir is the reservation's own temp dir
        return self._dir

    def put(self, local: str, name: str | None = None) -> str:
        name = name or os.path.basename(local)
        shutil.copyfile(
            local, os.path.join(self._dir, name)
        )  # not the mode: a bazel-out file is 0555 and could not be shipped twice
        return f"{self.tmp}/{name}"

    def scp_to(self, locals_: list[str], remote_dir: str | None = None) -> list[str]:
        if remote_dir is None:
            return [self.put(p) for p in locals_]
        os.makedirs(self._local(remote_dir), exist_ok=True)
        out = []
        for p in locals_:
            dest = remote_dir.rstrip("/") + "/" + os.path.basename(p)
            shutil.copyfile(p, self._local(dest))
            out.append(dest)
        return out

    def ssh(
        self, remote_cmd, capture: bool = False, timeout: float | None = None, _raw: bool = False
    ):
        argv = shlex.split(remote_cmd) if isinstance(remote_cmd, str) else list(remote_cmd)
        while argv and re.fullmatch(r"\w+=\S*", argv[0]):
            argv.pop(0)  # leading VAR=value env assignments (e.g. a PYTHONPATH prefix)
        if not argv:
            raise NotImplementedError("empty command")
        shipped = re.fullmatch(r"echo (\S+) \| base64 -d > (/tmp/\S+) && (.+)", str(remote_cmd))
        if shipped:  # a script sent inline, then run
            with open(self._local(shipped.group(2)), "wb") as f:
                f.write(base64.b64decode(shipped.group(1)))
            return self.ssh(shipped.group(3), capture=capture, timeout=timeout)
        if argv[:2] == ["python3", "-c"] and argv[2:3] == [provision._WIRE_PY]:
            # provision.wire_provision_dut: write the PROV line, echo the console until joined
            ssid, password, window = argv[4], argv[5], float(argv[6])
            return self._console(f"PROV {ssid} {password}\n".encode(), window)
        if "/dev/ttyACM0" in str(remote_cmd):
            return self._tty(str(remote_cmd))
        parts = [p.strip() for p in str(remote_cmd).split(";")]
        if len(parts) > 1 and all(re.match(r"(mkdir|rm|kill) ", p) for p in parts):
            for p in parts:
                self.ssh(p)
            return subprocess.CompletedProcess(argv, 0, "", "")
        stop = None
        if argv[:2] == ["python3", "-c"] and argv[2] == provision._STOP_ON_MATCH_PY:
            # provision.stop_on_match(cmd, pattern, grace, arm): end the capture early
            pattern, grace, arm = argv[4], float(argv[5]), (argv[6:] or [""])[0]
            stop = lambda log: _seen(log, pattern, arm), grace  # noqa: E731
            argv = shlex.split(argv[3])
        while re.match(r"HITL_FLASH_\w+=", argv[0]):  # a setting of the rig's hitl-flash
            argv = argv[1:]
        tool = os.path.basename(argv[0])
        if tool == "hitl-flash":
            out = self._hitl_flash(argv[1:])
        elif tool == "hitl-monitor":
            out = self._hitl_monitor(argv[1:], stop)
        elif tool == "hitl-capture":
            out = self._hitl_capture(argv[1:])
        elif tool == "python3":
            return self._python(argv[1:], timeout)
        elif tool == "true":  # heavy_effect_reachability's _rig_ok probe: the "rig" is this host
            out = ""
        elif tool == "mkdir":
            for d in (a for a in argv[1:] if not a.startswith("-")):
                os.makedirs(self._local(d), exist_ok=True)
            out = ""
        elif argv[:2] == ["test", "-s"]:
            f = self._local(argv[2])
            ok = os.path.isfile(f) and os.path.getsize(f) > 0
            return subprocess.CompletedProcess(argv, 0 if ok else 1, "", "")
        elif argv[:2] == ["rm", "-f"] or argv[:2] == ["kill", "$(cat"]:
            # `kill $(cat F)`: F is a console window's pid file (_tty), which ends with it
            for f in (a.rstrip(")") for a in argv[2:] if a.startswith("/")):
                if os.path.exists(self._local(f)):
                    os.remove(self._local(f))
            out = ""
        else:
            raise NotImplementedError(
                f"pyrite backend cannot run {' '.join(argv)[:80]!r} on the rig: only hitl-flash, hitl-monitor, "
                "hitl-capture, mkdir and `python3 <shipped script>` are served by the simulator"
            )
        return subprocess.CompletedProcess(argv, 0, out, "")

    def ssh_serialized(self, remote_cmd, capture=False, timeout=None, lock_dir=None):
        return self.ssh(remote_cmd, capture=capture, timeout=timeout)

    @contextmanager
    def ap_lock(self, reason: str = "", heartbeat: float = 10.0, lock_dir: str | None = None):
        yield  # one DUT on its own simulated AP: no airtime to share

    def wifi(self):
        return (SSID, PSK)

    def wifi_stations(self, dut_ip: str | None = None) -> dict:
        raise NotImplementedError(
            "per-station AP link stats (bitrate, retries, signal): the in-engine AP does not report them"
        )

    def assert_reachable(self, host, ports=(80, 81, 443), tries=3, connect_timeout=2) -> None:
        pass  # forward() reaches the DUT through the sim gateway; the connect itself proves it

    @contextmanager
    def forward(self, remote_host: str, remote_port: int, local_port: int | None = None):
        # The sim gateway's ports are fixed: a requested local port is the same one anyway.
        if remote_port not in self._ports:
            raise NotImplementedError(
                f"pyrite gateway forwards device ports 443/80/81 only, not {remote_port}"
            )
        port = self._ports[remote_port]
        print(
            f"tunnel: localhost:{port} -> (sim gateway) -> {remote_host}:{remote_port}", flush=True
        )
        yield port

    # --- rig commands ----------------------------------------------------
    def _hitl_flash(self, args: list[str]) -> str:
        bundle = os.path.join(self._dir, os.path.basename(args[0]))
        secs = (
            float(args[args.index("--monitor-seconds") + 1]) if "--monitor-seconds" in args else 0.0
        )
        self._image = self._merge(bundle)
        state = os.path.join(self._dir, "flash.state")
        if "--erase-fs" not in args and self._proc:
            # the sim dumps its flash: write the bundle's images over it, like an esptool update
            # without an erase
            self._stop()
            if os.path.exists(state) and os.path.getsize(state) == _FLASH_SIZE:
                buf = bytearray(open(state, "rb").read())
                for off, data in self._regions:
                    buf[off : off + len(data)] = data
                with open(state, "wb") as f:
                    f.write(buf)
                self._start(keep_flash=True)
            else:
                self._start()
        else:
            self._start()  # --erase-fs: an erased filesystem cold boot (the sim's flash is the file)
        if "--monitor" not in args:
            return "flashed (sim restarted with the new image)\n"
        self._watch(secs)
        return self._log()

    def _hitl_monitor(self, args: list[str], stop=None) -> str:
        secs = float(args[args.index("--seconds") + 1]) if "--seconds" in args else 5.0
        if "--reset" in args:
            if not self._image:
                raise ReserveError("hitl-monitor --reset before any flash: no firmware image")
            # a chip reset: stored credentials, the device cert and the filesystem survive
            if _rfc2217() and self._proc:
                self._reset_chip()
            else:
                self._start(keep_flash=True)
        self._watch(secs, stop)
        return self._log()

    def _watch(self, secs: float, stop=None) -> None:
        """The serial window: `secs` seconds of the sim's own time since boot (a rejoin or lease
        inside the window must show up
        in the text the test parses), and the BLE marker; bounded by _PATIENCE wall seconds per window second.
        `stop` = (pred(log), grace): end it `grace` sim seconds after pred is true instead.
        """
        matched = None

        def stopped() -> bool:
            nonlocal matched
            if stop and matched is None and stop[0](self._log()):
                matched = self._vt
            return matched is not None and self._vt >= matched + stop[1]

        end = time.monotonic() + secs * _PATIENCE
        if not stop:
            self._wait(self._serial, lambda t: "[ble] advertising" in t, secs * _PATIENCE)
        if (
            self._clock
            and self._proc
            and self._proc.poll() is not None
            and any("unknown field `ntp`" in x for x in self._peer)
        ):
            raise ReserveError(
                "HITL_PYRITE_VTIME=1 needs a sim with `gateway: ntp:` (0.11.10 or later): update sim, or unset it"
            )
        while (
            self._vt < self._boot_vt + secs
            and not stopped()
            and time.monotonic() < end
            and self._proc
            and self._proc.poll() is None
        ):
            time.sleep(0.5)

    def _merge(self, bundle: str) -> str:
        """flash bundle .tar (flash.json + bins) -> one 4 MB image, as the rig's hitl-flash would write it."""
        d = bundle + ".d"
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        subprocess.run(["tar", "-xf", bundle, "-C", d], check=True)
        with open(os.path.join(d, "flash.json")) as f:
            spec = json.load(f)
        if spec.get("chip") != "esp32c6":
            raise NotImplementedError(
                f"pyrite backend simulates the ESP32-C6 only, not {spec.get('chip')}"
            )
        out = os.path.join(self._dir, "merged.bin")
        esptool = shlex.split(
            os.environ.get("HITL_PYRITE_ESPTOOL")
            or os.path.expanduser("~/.espressif/python_env/idf6.1_py3.15_env/bin/python")
            + " -m esptool"
        )
        cmd = esptool + ["--chip", "esp32c6", "merge_bin", "--pad-to-size", "4MB", "-o", out]
        self._regions = (
            []
        )  # (offset, bytes) of each image, for an update that keeps the rest of the flash
        for im in spec["images"]:
            cmd += [im["offset"], os.path.join(d, im["file"])]
            with open(os.path.join(d, im["file"]), "rb") as f:
                self._regions.append((int(im["offset"], 0), f.read()))
        subprocess.run(cmd, check=True, capture_output=True)
        return out

    def _tty(self, cmd: str) -> subprocess.CompletedProcess:
        """The DUT's USB-CDC console as the rig scripts use it: `printf ... > /dev/ttyACM0` writes
        the sim's USB-Serial-JTAG RX (the
        scenario's `uart` bridge), `timeout N cat /dev/ttyACM0` is the serial text that follows (the sim's USJ capture).
        """
        cands = [t for t in shlex.split(cmd) if "printf" in t and "ttyACM0" in t] + [
            cmd
        ]  # a `sh -c` wrapper first: its text is unquoted
        data = b""
        for c in cands:
            end = c.find("> /dev/ttyACM0")
            start = c.rfind("printf", 0, end)
            if end > 0 and start >= 0:
                fmt, *vals = shlex.split(c[start:end])[1:]
                data = (fmt.encode().decode("unicode_escape") % tuple(vals)).encode()
                break
        if not data and "printf" in cmd:
            raise NotImplementedError(f"cannot parse the tty write in {cmd[:100]!r}")
        m = re.search(r"timeout\s+([\d.]+)\s+cat\s+/dev/ttyACM0", cmd)
        if not data and not m:
            # Never pass it over in silence: a provisioning command this did not know wrote
            # nothing, and 17 tests failed as if the lamp had not answered (2026-12-26).
            raise NotImplementedError(f"the simulator does not serve {cmd[:100]!r} on the tty")
        # `cat ... & echo $! > F`: the reader's pid file; the window ends when it is gone
        pid = re.search(r"echo \$! > ([^\s;]+)", cmd)
        pid = self._local(pid.group(1)) if pid else None
        return self._console(data, float(m.group(1)) if m else 0.0, pid)

    def _console(
        self, data: bytes, window: float, pid: str | None = None
    ) -> subprocess.CompletedProcess:
        """Write `data` to the DUT's console; the output is the serial text of `window` s."""
        if not self._proc:
            raise ReserveError("no sim running: flash first")
        with self._lock:
            mark, vt0 = len(self._serial), self._vt
        end_at = time.monotonic() + window * _PATIENCE
        prov = data.lstrip().startswith(b"PROV ")
        lease = re.compile(
            r"DHCP LEASE ACQUIRED|TCP LISTEN on|PROV re-received|\[wire\] PROV.*(fail|reject)", re.I
        )
        sock = socket.create_connection(
            ("127.0.0.1", self._usj_port), timeout=30
        )  # the bridge hands TX to a connected client: drain it
        sock.settimeout(0.2)
        try:
            sock.sendall(data.replace(b"\xff", b"\xff\xff") if _rfc2217() else data)  # telnet IAC
            lease_vt = None
            if pid:
                with open(pid, "w") as f:
                    f.write("1\n")
            while time.monotonic() < end_at and self._proc and self._proc.poll() is None:
                if pid and not os.path.exists(pid):
                    break
                try:
                    sock.recv(65536)
                except OSError:
                    pass
                with self._lock:
                    tail = self._serial[mark:]
                if prov and lease.search("\n".join(tail)):
                    # the rig's capture runs its whole window: the firmware persists fresh
                    # credentials ~15 s after the lease
                    lease_vt = self._vt if lease_vt is None else lease_vt
                    if self._vt >= lease_vt + 20:
                        break
                if not prov and self._vt >= vt0 + max(
                    window, 1.0
                ):  # the rig's `timeout N cat`: N seconds of the DUT's clock
                    break
        finally:
            sock.close()
        with self._lock:
            out = "".join(f"{ln}\n" for ln in self._serial[mark:])
        return subprocess.CompletedProcess(["tty"], 0, out, "")

    def _local(self, path: str) -> str:
        """A rig path (/tmp/x) is the reservation's temp dir here: scp_to put the shipped files
        there. (On Linux that dir is itself in /tmp.)"""
        if path.startswith("/tmp/") and not path.startswith(self._dir):
            return os.path.join(self._dir, os.path.relpath(path, "/tmp"))
        return path

    def _rig_env(self) -> dict[str, str]:
        return dict(
            **({"HITL_PYRITE_VTIME_FILE": os.path.join(self._dir, "vtime")} if self._clock else {}),
            HITL_PYRITE_RIGSIDE="1",
            HOST_CENTRAL_PORT=str(self._ble_port),
            HITL_BLE_ADAPTER_LOCK=os.path.join(self._dir, "lock", "adapter.lock"),
            HITL_PYRITE_NETMAP=",".join(
                [f"tcp:{d}={p}" for d, p in self._ports.items()]
                + [f"udp:5353={self._mdns_port}", f"udp:9000={self._osc_port}"]
            ),
        )

    def _ssh_base(self) -> list[str]:
        """For a test that Popens `_ssh_base() + [user@host, *cmd]` itself: run cmd here, joined and
        given to a shell as ssh does."""
        env = self._rig_env() | {
            "PATH": os.path.dirname(sys.executable) + os.pathsep + os.environ.get("PATH", "")
        }
        return ["env", *(f"{k}={v}" for k, v in env.items()), "sh", "-c", 'shift; eval "$*"', "ssh"]

    def _python(self, args: list[str], timeout: float | None) -> subprocess.CompletedProcess:
        """`python3 <script> ...` / `python3 -c <code> ...` as the rig container would run it, but
        here: the shipped scripts' bleak
        is the shim over the sim's host-driven BLE central, and connections to the DUT's LAN ports
        go to the sim gateway.
        """
        if not self._proc:
            raise ReserveError("no sim running: flash first")
        args = [self._local(a) for a in args]
        env = dict(
            os.environ,
            PYTHONPATH=os.pathsep.join(
                p for p in (_SHIMS, self._dir, os.environ.get("PYTHONPATH", "")) if p
            ),
            **self._rig_env(),
        )
        # the script's own asyncio timeouts are silicon numbers: sitecustomize stretches them by
        # HITL_PYRITE_TIME_SCALE (in env)
        scale = float(os.environ.get("HITL_PYRITE_TIME_SCALE", "1"))
        r = subprocess.run(
            [sys.executable, *args],
            capture_output=True,
            text=True,
            env=env,
            cwd=self._dir,
            timeout=None if timeout is None else timeout * max(scale, 1) * _PATIENCE,
        )
        return r

    def _hitl_capture(self, args: list[str]) -> str:
        """The WS2812 decoder peer on GPIO20 (channel 0): the first frame decoded after the call, as
        {pixels:[{r,g,b}]}."""
        with self._lock:
            seen = sum(1 for x in self._peer if x.startswith("[strip] WS2812 frame"))
        frame = lambda _t: next(  # noqa: E731
            (
                m
                for x in self._peer[::-1]
                if (m := _FRAME.match(x)) and m.group(1) == "strip" and int(m.group(2)) > seen
            ),
            None,
        )
        m = self._wait(self._peer, frame, 60 * _PATIENCE)
        if not m:
            raise ReserveError("no WS2812 frame on GPIO20 after the capture started")
        pix = [bytes.fromhex(p) for p in m.group(4).split()]
        # the wire is GRB; the rig's decoder reports r,g,b
        return json.dumps({"pixels": [{"r": p[1], "g": p[0], "b": p[2]} for p in pix]}) + "\n"
