"""P4 + C6 release gate: one seeded `esp32p4-c6` unit, the field configuration, the
upgrade from the last release, a rollback, a downgrade, DDP output and a control soak.

The phases run in ONE reservation, each on the device the previous one left:

  setup     USB-flash the OLD release's test-trust bundle (--erase-fs), Improv-provision,
            then the field shape: 343 LEDs on GPIO channel 0 + 1277 on DDP channel 2 =
            1620 LEDs (the 1.19.0 rollback class), Ethernet DHCP, a line map and a stored
            activated effect. The LED count reboots the board to size its buffers.
  upgrade   OTA old -> NEW (the candidate): the new P4 boots pending verify, reflashes its
            C6 with the front end it carries at 1620 LEDs, and must prove healthy. The
            map, LED config and the effect must survive.
  rollback  OTA NEW -> BAD (a package known to fail its trial boot at 1620 LEDs, 1.19.0):
            the bootloader must roll back to NEW, which puts its own C6 back. If BAD
            does NOT fail on this board the phase says so and re-installs NEW. NEW refuses
            a BAD from before 1.19.4; the phase then checks that and says NOT_VERIFIED.
  downgrade OTA NEW -> OLD (allow_downgrade), healthy; then OLD -> NEW again, healthy. A
            released, proven NEW from 1.20.0 on refuses an OLD from before 1.20.0: checked.
  ddp       the DDP channel's frames: ethernet_state.tx_frames advance at the render
            rate; a UDP listener in the reservation container counts packets when the
            board can reach it.
  soak      --soak-min minutes of set_uniforms at --soak-hz on one wss session: every
            request answered, the P4 never reopens its C6 link, no panic.

Every phase checks the P4 console (the reservation's serial capture, plus per-phase
monitors saved under --log-dir) for panics, aborts, watchdogs and link reopens.

Prints one `RESULT phase=<p> verdict=PASS|FAIL ...` per phase and exits 1 on any FAIL.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import ipaddress
import json
import os
import re
import shlex
import ssl
import statistics
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field

import hitl_ws
import ota_core as oc
from hitl_client import Reservation, ReserveError
from p4_eth_runtime_core import ETH_DHCP, ble_address, ip4
from private_target import local_target
from provision import HarnessError, dut_target, ensure_booted, provision_dut

GPIO_LEDS = 343
DDP_LEDS = 1277
DDP_CHANNEL = 2
EFFECT_ID = "__rel"
EFFECT_SRC = """uniform float level : 0.0 .. 1.0 = 0.5;
void update() {}
vec3 shade(Led led) { return vec3(level, led.pos.x, 0.2); }
"""

# What must never appear on the P4 console during a phase.
BAD_CONSOLE = [
    (re.compile(r"Guru Meditation"), "panic"),
    (re.compile(r"abort\(\) was called"), "abort"),
    (re.compile(r"assert failed|assertion .* failed", re.I), "assert"),
    (re.compile(r"Task watchdog got triggered|task_wdt:"), "task_wdt"),
    (re.compile(r"Interrupt wdt timeout"), "int_wdt"),
    (re.compile(r"reopening the link"), "link_reopen"),
    (re.compile(r"Brownout"), "brownout"),
]


def crashes(text: str) -> dict[str, int]:
    """Crash signatures (BAD_CONSOLE minus link reopens) in a console capture."""
    hits = {}
    for rx, what in BAD_CONSOLE:
        n = len(rx.findall(text)) if what != "link_reopen" else 0
        if n:
            hits[what] = n
    return hits


def log(msg: str) -> None:
    print(msg, flush=True)


@dataclass
class Phase:
    name: str
    checks: list[tuple[str, bool, str]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    unverified: list[str] = field(default_factory=list)

    def check(self, what: str, ok: bool, detail: str = "") -> bool:
        self.checks.append((what, ok, detail))
        log(f"[{self.name}] {'ok  ' if ok else 'FAIL'} {what}: {detail}")
        return ok

    def note(self, s: str) -> None:
        self.notes.append(s)
        log(f"[{self.name}] note: {s}")

    @property
    def verdict(self) -> str:
        if not self.checks:  # a phase that checked nothing never ran: a failure (D-648)
            return "FAIL"
        if not all(ok for _, ok, _ in self.checks):
            return "FAIL"
        return "NOT_VERIFIED" if self.unverified else "PASS"

    def line(self) -> str:
        bad = [f"{w}({d})" for w, ok, d in self.checks if not ok]
        return (
            f"RESULT phase={self.name} verdict={self.verdict} checks={len(self.checks)}"
            + (f" failed={'; '.join(bad)}" if bad else "")
            + (f" not_verified={'; '.join(self.unverified)}" if self.unverified else "")
        )


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


SCHEME = ["wss"]  # tests run the fake board over plain ws


def _ssl() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


class Conn:
    """A flat-dict wss session (server.proto_wire)."""

    def __init__(self, sock):
        from server import proto_wire

        self.pw = proto_wire
        self.sock = sock

    @classmethod
    async def open(
        cls, port: int, within: float, verify=None, scheme: str = "wss"
    ) -> tuple["Conn", dict]:
        import websockets

        end = time.monotonic() + within
        last = None
        while time.monotonic() < end:
            try:
                sock = await websockets.connect(
                    f"{SCHEME[0]}://127.0.0.1:{port}/ws",
                    ssl=_ssl() if SCHEME[0] == "wss" else None,
                    max_size=2**22,
                    open_timeout=hitl_ws.OPEN_TIMEOUT,
                )
                c = cls(sock)
                w = await c.call(
                    {"type": "hello", "client": "hitl-p4-gate", "appVersion": "1"}, "welcome"
                )
                if w.get("type") == "welcome":
                    if verify is not None:
                        try:
                            verify(w)
                        except IdentityMismatch:
                            await c.close()
                            raise
                    return c, w
                last = w
                await c.close()
            except Exception as e:  # noqa: BLE001 — booting; retry
                last = e
            await asyncio.sleep(2.0)
        raise HarnessError(f"no welcome within {within:.0f}s ({last})")

    async def send(self, flat: dict) -> None:
        await self.sock.send(self.pw.encode_client(flat))

    async def call(self, flat: dict, expect: str, timeout: float = hitl_ws.RPC_TIMEOUT) -> dict:
        await self.send(flat)
        end = time.monotonic() + timeout
        while True:
            raw = await asyncio.wait_for(self.sock.recv(), max(0.1, end - time.monotonic()))
            msg = self.pw.decode_server(raw)
            if msg.get("type") in (expect, "error"):
                return msg

    async def close(self) -> None:
        try:
            await asyncio.wait_for(self.sock.close(), 5)
        except Exception:  # noqa: BLE001
            pass


class WssLink:
    """ota_core.Link over a fixed local tunnel port."""

    def __init__(self, gate: "Gate") -> None:
        self.gate = gate
        self.sock = None

    async def open(self, deadline: float):
        import websockets

        last = None
        while time.monotonic() < deadline:
            try:
                port = await asyncio.to_thread(self.gate.port)
                left = max(3.0, min(25.0, deadline - time.monotonic()))
                self.sock = await websockets.connect(
                    f"{SCHEME[0]}://127.0.0.1:{port}/ws",
                    ssl=_ssl() if SCHEME[0] == "wss" else None,
                    max_size=2**22,
                    open_timeout=left,
                )
                await self.sock.send(
                    oc.client(hello=oc.pb.Hello(client="hitl-p4-gate", app_version="1"))
                )
                while True:
                    arm, msg = oc.server(await asyncio.wait_for(self.sock.recv(), timeout=left))
                    if arm == "welcome":
                        self.gate.verify({"deviceName": msg.device_name, "mac": msg.mac})
                        return msg
            except BaseException as e:  # noqa: BLE001
                # Ctrl-C under asyncio.run arrives here as CancelledError: re-raise it, or the
                # retry loop swallows it and the run (and its reservation) goes on.
                if isinstance(
                    e, (KeyboardInterrupt, SystemExit, asyncio.CancelledError, IdentityMismatch)
                ):
                    await self.close()
                    raise
                last = e
                await self.close()
                await asyncio.sleep(2.0)
        raise TimeoutError(f"no welcome ({type(last).__name__}: {last})")

    async def send(self, frame: bytes) -> None:
        try:
            await self.sock.send(frame)
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def recv(self, timeout: float) -> bytes:
        try:
            return await asyncio.wait_for(self.sock.recv(), timeout=timeout)
        except asyncio.TimeoutError:
            raise TimeoutError("recv")
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def close(self) -> None:
        if self.sock is not None:
            try:
                await asyncio.wait_for(self.sock.close(), timeout=5)
            except Exception:  # noqa: BLE001
                pass
            self.sock = None


def refusal(running: str, version: int) -> str | None:
    """How the healthy new firmware `running` (its fwVersion) answers a package of `version`
    sent with allow_downgrade: a refusal code, or None if it takes it (firmware/ota/src/
    manifest.rs: C6_FLASHER_FLOOR, version_floor; a development build has no floor)."""
    if version < 1_019_004:
        return "radio_layout"
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(-rc\d*)?", running)
    own = int(m[1]) * 1_000_000 + int(m[2]) * 1000 + int(m[3]) if m else 0
    return "security_floor" if own >= 1_020_000 > version else None


def from_in_app_updater(st) -> bool:
    """The P4's own ota_status, not its C6 front end's (web/src/net/otaUpdate.ts)."""
    return st.slot_size > 0 and st.error not in ("legacy_layout", "player_unavailable")


async def push_inapp(
    link: WssLink, pkg: bytes, *, allow_downgrade: bool, health_s: float = 360.0
) -> dict:
    """The web app's in-app (P4) update, one chunk in flight. Returns a summary dict
    with outcome "ok" | "rolled_back" | "timeout" | a refusal code."""
    manifest, image, m = oc.split_package(pkg)
    out: dict = {"version": m.version, "size": m.size, "resumes": 0}
    t0 = time.monotonic()
    w = await link.open(time.monotonic() + 120)
    out["features"] = list(w.features)
    offset = None
    chunk = 4096
    while True:
        try:
            if offset is None:
                st = await oc.rpc(
                    link,
                    oc.client(
                        ota_begin=oc.pb.OtaBegin(manifest=manifest, allow_downgrade=allow_downgrade)
                    ),
                )
                if st.state == oc.FAILED:
                    out["outcome"] = st.error or "refused"
                    out["final"] = oc.status_dict(st)
                    return out
                offset = st.offset
                chunk = min(st.max_chunk or 4096, 4096)
                log(f"[ota] begin v{m.version} {m.size} B at {offset} (chunk {chunk})")
            last_print = 0
            while offset < m.size:
                end = min(offset + chunk, m.size)
                st = await oc.rpc(
                    link, oc.client(ota_chunk=oc.pb.OtaChunk(offset=offset, data=image[offset:end]))
                )
                if st.state == oc.FAILED and st.error != "out_of_order":
                    out["outcome"] = st.error
                    out["final"] = oc.status_dict(st)
                    return out
                offset = st.offset
                if offset - last_print >= 256 * 1024:
                    last_print = offset
                    log(f"[ota] {offset}/{m.size} ({time.monotonic() - t0:.0f}s)")
            break
        except (oc.LinkDropped, TimeoutError, ConnectionError, OSError) as e:
            out["resumes"] += 1
            log(f"[ota] link dropped at {offset}: {e}; resume #{out['resumes']}")
            if out["resumes"] > 8:
                out["outcome"] = "link"
                return out
            await link.close()
            await link.open(time.monotonic() + 120)
            offset = None
    out["transfer_s"] = round(time.monotonic() - t0, 1)
    try:
        st = await oc.rpc(link, oc.client(ota_finish=oc.pb.OtaFinish()), timeout=90.0)
        if st.state != oc.INSTALLED:
            out["outcome"] = st.error or "not_installed"
            out["final"] = oc.status_dict(st)
            return out
    except (oc.LinkDropped, TimeoutError, ConnectionError, OSError) as e:
        log(f"[ota] finish reply lost ({e}); the health check decides")
    log(f"[ota] installed after {time.monotonic() - t0:.0f}s; waiting for the trial boot")
    await link.close()
    await asyncio.sleep(5.0)
    t3 = time.monotonic()
    end = t3 + health_s
    final = None
    out["outcome"] = "timeout"
    while time.monotonic() < end:
        try:
            await link.open(min(end, time.monotonic() + 60))
            st = await oc.rpc(link, oc.client(get_ota_status=oc.pb.GetOtaStatus()), timeout=10)
        except Exception as e:  # noqa: BLE001
            log(f"[ota] health: not answering yet ({type(e).__name__})")
            await link.close()
            await asyncio.sleep(3.0)
            continue
        await link.close()
        if not from_in_app_updater(st):
            log(f"[ota] health: front end answers for the P4 (error={st.error!r}); waiting")
            await asyncio.sleep(3.0)
            continue
        final = oc.status_dict(st)
        if st.last_result == "rolled_back":
            out["outcome"] = "rolled_back"
            break
        if st.mode == oc.MODE_APP and st.last_result == "ok" and st.app_version == m.version:
            out["outcome"] = "ok"
            break
        log(f"[ota] health: {final['last_result']!r} app_version={st.app_version}")
        await asyncio.sleep(3.0)
    if out["outcome"] == "timeout" and final and final["app_version"] not in (0, m.version):
        out["outcome"] = "rolled_back"
    out["health_s"] = round(time.monotonic() - t3, 1)
    out["final"] = final
    return out


class IdentityMismatch(BaseException):
    """The board that answered is not the board in this reservation: stop the gate.
    (A BaseException so no retry loop catches it.)"""


FE_IDENTITY_RE = re.compile(r'identity from the front end: ([0-9A-Fa-f:]{17}) "([^"]+)"')
C6_UPDATE_RE = re.compile(
    r"\[link\] C6 runs image ([0-9a-f]{8}), this P4 carries ([0-9a-f]{8}): (\S.*)"
)
C6_UP_RE = re.compile(r"C6 front end up over SDIO \(image ([0-9a-f]{8})\)")


def fe_identity(text: str) -> tuple[str, str] | None:
    """The LAST front-end identity the P4 printed on its own console: (MAC, name)."""
    m = FE_IDENTITY_RE.findall(text or "")
    return (m[-1][0].lower(), m[-1][1]) if m else None


def peek_cmd(d: str) -> str:
    """Print every capture log in `d` WITHOUT stopping the logger (serial_capture's
    dump stops it: gate run 5 lost its console that way)."""
    script = (
        "import os,sys\nd=sys.argv[1]\n"
        "for n in sorted(os.listdir(d)):\n"
        " if n.endswith('.log'):\n"
        "  sys.stdout.write('@@@HITL-SERIAL-FILE '+n+'\\n')\n"
        "  sys.stdout.write(open(os.path.join(d,n),encoding='utf-8',errors='replace').read())\n"
    )
    return f"python3 -c {shlex.quote(script)} {shlex.quote(d)}"


class Gate:
    def __init__(self, args, res=None) -> None:
        self.args = args
        self.last_console = ""  # the console of the last ota() phase (restarts counts panics)
        self.rx_gate: "Gate | None" = None  # tests put a fake receiver here
        self.eth_ip: str | None = None
        SCHEME[0] = getattr(args, "scheme", "wss")
        self.res = res or Reservation(
            server=args.server, owner=args.owner, sku="esp32p4-c6", device=args.device
        )
        self.scheme = getattr(args, "scheme", "wss")
        self.host: str | None = None  # the address the board was provisioned to; never changes
        self.identity: tuple[str, str] | None = None  # (front-end MAC, device name) from OUR serial
        self._fwd = None
        self._port: int | None = None
        self.phases: list[Phase] = []
        self.console_seen = 0
        self._c = None
        self.ask_retries = 0

    # --- the board in this reservation, and only it -----------------------------
    def identity_of(self, text: str) -> tuple[str, str] | None:
        """The identity this board's Welcome carries, from its own console: on a P4, its
        front end's (MAC, name)."""
        return fe_identity(text)

    def bind(self, console_text: str) -> None:
        ident = self.identity_of(console_text)
        if not ident:
            raise HarnessError("the P4 console never printed its front end's identity")
        self.identity = ident
        log(f"[bind] this reservation's board: front end {ident[0]} {ident[1]!r}")

    def rebind(self) -> None:
        """After a reboot, take the identity the P4 printed LAST on this reservation's own
        serial (a new C6 front end could in principle report a new MAC)."""
        ident = self.identity_of(self.capture_text())
        if ident and ident != self.identity:
            log(f"[bind] this reservation's serial now reports front end {ident[0]} {ident[1]!r}")
            self.identity = ident

    def verify(self, welcome: dict) -> None:
        """Every session's welcome must carry the bound board's front-end MAC (the P4's
        Welcome reports its front end's MAC: main.cpp lm_link_identity) and name."""
        mac = (welcome.get("mac") or "").lower()
        name = welcome.get("deviceName") or welcome.get("device_name") or ""
        if self.identity is not None and (mac, name) != self.identity:
            self.rebind()  # only ever from THIS reservation's serial
        if self.identity is None or (mac, name) != self.identity:
            raise IdentityMismatch(
                f"welcome from {mac or '?'} {name!r} at {self.host}, but this reservation's board is "
                f"{self.identity!r}: aborting (never talk to another board)"
            )

    def _open_forward(self) -> int:
        self._close_forward()
        self._fwd = self.res.forward(self.host, 443)
        self._port = self._fwd.__enter__()
        return self._port

    def _close_forward(self) -> None:
        if self._fwd is not None:
            try:
                self._fwd.__exit__(None, None, None)
            except Exception:  # noqa: BLE001
                pass
            self._fwd = None
            self._port = None

    def _reachable(self) -> bool:
        p = self.res.ssh(
            f'timeout 3 bash -c "exec 3<>/dev/tcp/{self.host}/443" 2>/dev/null && echo up || echo down',
            capture=True,
            timeout=30,
        )
        return (p.stdout or "").strip().endswith("up")

    def port(self) -> int:
        """The local tunnel port to the board's wss at its PROVISIONED address. No
        searching: if the board is not there, this raises and the caller waits or fails."""
        if self.host is None:
            raise HarnessError("no provisioned address")
        if not self._reachable():
            self._close_forward()
            raise ConnectionError(f"the board is not answering at {self.host}")
        if self._port is None:
            self._open_forward()
        return self._port

    # --- console --------------------------------------------------------------
    def console(self, seconds: float, tag: str, reset: bool = False) -> str:
        """Read the P4 console for `seconds` through hitl-monitor (pauses the capture;
        --reset pulses the CH343's RTS -> the P4's EN). Saved under --log-dir."""
        cmd = f"hitl-monitor {'--reset ' if reset else ''}--seconds {seconds:g}"
        p = self.res.ssh_serialized(cmd, capture=True, timeout=seconds + 90)
        text = (p.stdout or "") + (p.stderr or "")
        self.save(f"console-{tag}.log", text)
        return text

    def capture_text(self) -> str:
        """The reservation's always-on serial capture so far, read without stopping it."""
        import serial_capture

        d = self.res._serial_dir()
        p = self.res.ssh(peek_cmd(d), capture=True, timeout=90)
        logs = serial_capture.parse_fetch(p.stdout or "")
        return "\n".join(logs.values())

    def console_since(self, tag: str) -> str:
        text = self.capture_text()
        new = text[self.console_seen :] if len(text) >= self.console_seen else text
        self.console_seen = len(text)
        self.save(f"serial-{tag}.log", new)
        return new

    def save(self, name: str, text: str) -> None:
        os.makedirs(self.args.log_dir, exist_ok=True)
        with open(os.path.join(self.args.log_dir, name), "w", encoding="utf-8") as f:
            f.write(text)

    def console_checks(self, ph: Phase, text: str, allow: tuple[str, ...] = ()) -> None:
        hits = {}
        for rx, what in BAD_CONSOLE:
            if what in allow:
                continue
            n = len(rx.findall(text))
            if n:
                hits[what] = n
        n = len(text.splitlines())
        ph.check("console_clean", not hits, str(hits) if hits else f"{n} lines")
        if n < self.args.min_console_lines:
            ph.unverified.append(f"console: only {n} serial lines captured for this phase")
        ident = self.identity_of(text)
        if ident is not None and self.identity is not None:
            ph.check(
                "console_identity",
                ident[0] == self.identity[0],
                f"front end {ident[0]} on this reservation's serial (bound {self.identity[0]})",
            )
        heap = re.findall(r"[^\n]*(?:heap|free internal|largest)[^\n]*", text, re.I)
        if heap:
            ph.note("heap lines: " + " | ".join(h.strip()[:160] for h in heap[-4:]))

    # --- device state ----------------------------------------------------------
    async def state(self) -> dict:
        self._c = None
        port = await asyncio.to_thread(self.port)
        self._c, w = await Conn.open(port, 120, self.verify)
        try:
            st = {"welcome": w}
            self.running = w.get("fwVersion") or ""
            st["hw"] = await self._ask({"type": "get_hardware_config"}, "hardware_config_state")
            st["fx"] = await self._ask({"type": "get_effect_uniforms"}, "effect_uniforms")
            st["eth"] = await self._ask({"type": "get_ethernet_state"}, "ethernet_state", 5)
            await asyncio.sleep(5.0)
            st["eth2"] = await self._ask({"type": "get_ethernet_state"}, "ethernet_state", 5)
            st["ota"] = await self._ask({"type": "get_ota_status"}, "ota_status", 10)
        finally:
            await self._drop()
        return st

    def state_checks(self, ph: Phase, st: dict, fw_commit: str | None) -> None:
        w = st["welcome"]
        if ph.name != "setup":
            ph.check(
                "requests_answered", self.ask_retries == 0, f"{self.ask_retries} retried requests"
            )
        self.ask_retries = 0
        if fw_commit:
            ph.check(
                "fw_commit",
                (w.get("fwGitCommit") or "") == fw_commit,
                f"{(w.get('fwGitCommit') or '')[:10]} want {fw_commit[:10]}",
            )
        chans = {
            int(c.get("channel", 0) or 0): int(c.get("ledCount", c.get("led_count", 0)) or 0)
            for c in st["hw"].get("channels") or []
        }
        cap = int(st["hw"].get("ledCapacity", 0) or 0)
        ph.check(
            "led_config",
            chans.get(0) == GPIO_LEDS
            and (chans.get(DDP_CHANNEL) == DDP_LEDS or cap >= GPIO_LEDS + DDP_LEDS),
            f"channels {chans}, capacity {cap}",
        )
        eid = st["fx"].get("effectId") or st["fx"].get("effect_id") or ""
        ph.check("effect_survives", eid == EFFECT_ID, f"playing {eid!r}")
        a, b = st["eth"], st["eth2"]
        fa, fb = int(a.get("txFrames", 0) or 0), int(b.get("txFrames", 0) or 0)
        fps = (fb - fa) / 5.0
        ph.check(
            "ddp_tx_frames",
            fps >= 10.0,
            f"SENT {fps:.1f} frames/s (receive not verified here), "
            f"tx_errors {b.get('txErrors', 0)}, link {b.get('linkUp')}",
        )
        ph.note(f"ota_status {json.dumps(st['ota'])[:300]}")

    # --- phases ----------------------------------------------------------------
    def flash(self, ph: Phase, tar: str, tag: str) -> str:
        remote = f"{self.res.tmp}/{os.path.basename(tar)}"
        self.res.scp_to([tar])
        p = self.res.ssh_serialized(
            f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds 75",
            capture=True,
            timeout=600,
        )
        flog = (p.stdout or "") + (p.stderr or "")
        self.save(f"console-{tag}.log", flog)
        ph.check(f"usb_flash_{tag}", p.returncode == 0, f"hitl-flash rc={p.returncode}")
        return flog

    def setup(self) -> Phase:
        ph = Phase("setup")
        a = self.args
        if a.prep_tar:
            # Put a DIFFERENT main front end on the C6 first (that P4 updates its C6), so
            # the upgrade's trial boot really reflashes the C6: the OLD release cannot
            # write a C6 that runs main's flasher layout (it writes the C6 only through the ROM path, the IO9 wire).
            flog = self.flash(ph, a.prep_tar, "prep")
            m = C6_UPDATE_RE.findall(flog) + [(x, x, "up") for x in C6_UP_RE.findall(flog)]
            ph.note(f"prep: C6 images seen {m}")
        remote = f"{self.res.tmp}/{os.path.basename(a.old_tar)}"
        self.res.scp_to([a.old_tar])
        cmd = f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds 60"
        p = self.res.ssh_serialized(cmd, capture=True, timeout=600)
        flog = (p.stdout or "") + (p.stderr or "")
        self.save("console-setup-flash.log", flog)
        ph.check("usb_flash_old", p.returncode == 0, f"hitl-flash rc={p.returncode}")
        # The first boots after --erase-fs run with Ethernet off (no saved config): they must
        # not crash (a boot test for every image the gate flashes; #1481 crash-looped here).
        bad = crashes(flog)
        ph.check(
            "boot_clean_eth_off",
            not bad,
            (
                f"{bad} in the 60 s after the flash (Ethernet off)"
                if bad
                else "no crash, Ethernet off"
            ),
        )
        flog = ensure_booted(self.res, flog, 60)
        addr = ble_address(flog)
        if not addr:
            more = self.console(60, "setup-identity")
            addr = ble_address(more)
        ph.check("front_end_identity", bool(addr), str(addr))
        self.bind(flog if self.identity_of(flog) else self.console(60, "setup-bind"))
        creds = self.res.wifi()
        redirect = provision_dut(self.res, creds[0], creds[1], 120, address=addr)
        host, _ = dut_target(redirect, "wss")
        self.host = host
        ph.note(f"provisioned at {host}; bound to {self.identity}")
        asyncio.run(self._configure(ph))
        txt = self.console_since("setup")
        n = len(re.findall(r"reopening the link", txt))
        if n:
            ph.note(
                f"OLD release reopened its C6 link {n}x around the Ethernet bring-up (known; fixed on main by #1213)"
            )
        self.console_checks(ph, txt, allow=("link_reopen",))
        return ph

    async def _ask(
        self, flat: dict, expect: str, timeout: float = 15.0, tries: int = 4, within: float = 120.0
    ) -> dict:
        """One request on the held session; on a timeout or a dropped session, reopen
        and ask again (the OLD release reopens its C6 link when Ethernet comes up)."""
        last = None
        for i in range(tries):
            try:
                if self._c is None:
                    port = await asyncio.to_thread(self.port)
                    self._c, w = await Conn.open(port, within, self.verify)
                return await self._c.call(flat, expect, timeout)
            except Exception as e:  # noqa: BLE001
                last = e
                self.ask_retries += 1
                log(f"[ask] {flat['type']}: {type(e).__name__} {e}; reopening ({i + 1}/{tries})")
                if self._c is not None:
                    await self._c.close()
                self._c = None
                if i + 1 < tries:
                    await asyncio.sleep(5.0)
        raise HarnessError(f"{flat['type']}: no answer after {tries} tries ({last})")

    async def _submit_map(self, flat: dict) -> dict:
        """Chunked like the web client (upload_chunk windows): a C6 front end drops a
        TLS record over ~6 KB, and a 1620-LED map is far bigger."""
        from map_upload_core import window_plan
        from server import proto_wire

        frame = proto_wire.encode_client(flat)
        windows = window_plan(len(frame))
        uid = int(time.time()) & 0xFFFF
        r: dict = {}
        for seq, off, end, last in windows:
            chunk = {
                "type": "upload_chunk",
                "upload_id": uid,
                "seq": seq,
                "last": last,
                "kind": "MAP",
                "payload": base64.b64encode(frame[off:end]).decode("ascii"),
            }
            r = await self._c.call(chunk, "result_ready" if last else "chunk_ack", 60)
            if r.get("type") == "error":
                return r
        log(f"[setup] map {len(frame)} B in {len(windows)} windows")
        return r

    async def _drop(self) -> None:
        if self._c is not None:
            await self._c.close()
        self._c = None

    async def _configure(self, ph: Phase) -> None:
        self._c = None
        port = await asyncio.to_thread(self.port)
        self._c, w = await Conn.open(port, hitl_ws.CONNECT_SETTLE, self.verify)
        ph.note(
            f"old fw {w.get('fwVersion')} {str(w.get('fwGitCommit'))[:10]} features {w.get('features')}"
        )
        ph.check("ota_inapp", "ota_inapp" in (w.get("features") or []), "")
        r = await self._ask(
            {"type": "set_ethernet_config", "config": ETH_DHCP, "commit": True},
            "ethernet_state",
            10,
        )
        ph.check("eth_enable", not r.get("error"), str(r.get("error") or "ok"))
        # Field shape: Ethernet persisted, then brought up at BOOT (a 1.19.3 P4 can wedge
        # its C6 link when Ethernet comes up at runtime: #1426). Reset
        # the P4 over its console (CH343 RTS -> EN) and reconnect.
        await self._drop()
        await asyncio.sleep(2.0)
        boot = await asyncio.to_thread(self.console, 45, "setup-eth-boot", True)
        ph.note(
            f"eth-at-boot reset: {len(re.findall(r'reopening the link', boot))} link reopens in the first 45 s"
        )
        ip = None
        for _ in range(30):
            r = await self._ask({"type": "get_ethernet_state"}, "ethernet_state", 5)
            if r.get("linkUp") and r.get("ip"):
                ip = ip4(int(r["ip"]))
                break
            await asyncio.sleep(2.0)
        ph.check("eth_address", ip is not None, str(ip))
        self.eth_ip = ip
        target = self.ddp_target_ip()
        r = await self._ask(
            {
                "type": "set_network_output",
                "output": {
                    "channel": DDP_CHANNEL,
                    "protocol": "NET_PROTOCOL_DDP",
                    "ip": target,
                    "port": 4048,
                    "name": "gate",
                },
                "commit": True,
            },
            "ethernet_state",
            10,
        )
        ph.check(
            "ddp_output",
            not r.get("error"),
            f"target {ip4(target)} {r.get('error') or ''}",
        )
        await asyncio.sleep(1.0)
        r1 = await self._ask(
            {"type": "set_led_count", "led_count": GPIO_LEDS, "channel": 0}, "led_count_state", 15
        )
        r2 = await self._ask(
            {"type": "set_led_count", "led_count": DDP_LEDS, "channel": DDP_CHANNEL},
            "led_count_state",
            15,
        )
        ph.note(f"led_count replies {r1} {r2}")
        await self._drop()
        # A bigger LED count restarts the player to size its buffers.
        await asyncio.sleep(15.0)
        hw = await self._ask({"type": "get_hardware_config"}, "hardware_config_state", 15, tries=8)
        ph.note(f"hardware_config {json.dumps(hw)[:400]}")
        total = GPIO_LEDS + DDP_LEDS
        leds = [{"id": i, "xyz": [i / (total - 1), 0.0, 0.0]} for i in range(total)]
        r = await self._submit_map(
            {"type": "submit_map", "map": {"map_id": "__relmap", "led_count": total, "leds": leds}}
        )
        ph.check("map", r.get("type") == "result_ready", str(r)[:200])
        r = await self._ask(
            {
                "type": "submit_effect",
                "effect_id": EFFECT_ID,
                "name": "release gate",
                "fxb": _b64(self.fxb),
                "activate": True,
            },
            "result_ready",
            30,
        )
        ph.check("effect", r.get("type") == "result_ready", str(r)[:200])
        await asyncio.sleep(3.0)
        await self._drop()
        st = await self.state()
        self.state_checks(ph, st, self.args.old_commit)

    def ddp_target_ip(self) -> int:
        """The reservation container's address on the rig LAN, as a DDP target."""
        # The container's source address toward the board's Ethernet address (no
        # hostname -I / ip in the container image).
        script = (
            "import socket,sys\ns=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)\n"
            "s.connect((sys.argv[1],4048)); print(s.getsockname()[0])"
        )
        p = self.res.ssh(
            f"python3 -c {shlex.quote(script)} {self.eth_ip}", capture=True, timeout=30
        )
        addrs = re.findall(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b", p.stdout or "")
        addrs = [a for a in addrs if not a.startswith(("127.", "0."))]
        log(
            f"[setup] container address toward the board: {addrs} ({(p.stderr or '').strip()[:120]})"
        )
        self.container_ips = addrs
        if not addrs:
            raise HarnessError("the container has no address toward the board's Ethernet")
        return ddp_ip(addrs[0])

    def ota(
        self,
        name: str,
        pkg_path: str,
        *,
        allow_downgrade: bool,
        want: str,
        commit: str | None,
        allow_console: tuple[str, ...] = (),
    ) -> tuple[Phase, dict]:
        ph = Phase(name)
        pkg = open(pkg_path, "rb").read()
        link = WssLink(self)
        r = asyncio.run(push_inapp(link, pkg, allow_downgrade=allow_downgrade))
        log(f"[{name}] {json.dumps(r)[:600]}")
        self.save(f"ota-{name}.json", json.dumps(r, indent=1))
        ph.check(
            "outcome",
            r.get("outcome") == want,
            f"{r.get('outcome')} (want {want}) transfer {r.get('transfer_s')}s health {r.get('health_s')}s",
        )
        st = asyncio.run(self.state())
        self.state_checks(ph, st, commit)
        txt = self.console_since(name)
        self.last_console = txt
        self.console_checks(ph, txt, allow_console)
        ups = C6_UPDATE_RE.findall(txt)
        if ups:
            ph.note(f"C6 updates in this phase: {ups}")
        if name == "upgrade":
            reflashed = any(u[0] != u[1] for u in ups)
            if self.args.prep_tar:
                ph.check(
                    "c6_reflashed_on_trial_boot",
                    reflashed,
                    f"{ups or 'no C6 update line on the console'}",
                )
            elif not reflashed:
                ph.unverified.append(
                    "C6 reflash on the trial boot not exercised (front end already current)"
                )
        return ph, r

    def refused(self, pkg_path: str) -> str | None:
        """The answer the firmware running now must give to this package (None: taken)."""
        with open(pkg_path, "rb") as f:
            return refusal(self.running, oc.split_package(f.read())[2].version)

    def downgrade(self) -> list[Phase]:
        a = self.args
        no = self.refused(a.old_pkg)
        ph, _ = self.ota(
            "downgrade",
            a.old_pkg,
            allow_downgrade=True,
            want=no or "ok",
            commit=a.new_commit if no else a.old_commit,
        )
        if no:
            ph.note(f"refused ({no}), NEW still runs: nothing to upgrade again")
            return [ph]
        again, _ = self.ota(
            "re-upgrade", a.new_pkg, allow_downgrade=False, want="ok", commit=a.new_commit
        )
        return [ph, again]

    def rollback(self) -> list[Phase]:
        a = self.args
        if no := self.refused(a.bad_pkg):
            ph, _ = self.ota(
                "rollback", a.bad_pkg, allow_downgrade=True, want=no, commit=a.new_commit
            )
            ph.unverified.append(f"rollback: NEW refuses this BAD package ({no})")
            return [ph]
        ph, r = self.ota(
            "rollback",
            a.bad_pkg,
            allow_downgrade=True,
            want="rolled_back",
            commit=a.new_commit,
            allow_console=("panic", "abort", "assert", "task_wdt", "int_wdt", "link_reopen"),
        )
        out = [ph]
        if r.get("outcome") == "ok":
            ph.note("the BAD package did NOT fail its trial boot on this board: re-installing NEW")
            ph2, _ = self.ota(
                "rollback-reinstall",
                a.new_pkg,
                allow_downgrade=False,
                want="ok",
                commit=a.new_commit,
            )
            out.append(ph2)
        return out

    def restarts(self) -> list[Phase]:
        """N back-to-back OTA installs on main, alternating --new-pkg and --alt-pkg: each one
        ends in the OTA hand-off restart (esp_restart 400 ms after "installed"). 1.19.3 once
        panicked there (Core 1 store fault on CACHE_SYNC_ADDR_REG while core 0 was in the
        same ROM cache-sync routine); this measures whether main's hand-off does too. Render
        and DDP output keep running throughout (setup loaded them)."""
        a = self.args
        out: list[Phase] = []
        panics = 0
        for k in range(a.restarts):
            to_alt = k % 2 == 0
            ph, _ = self.ota(
                f"restart-{k + 1}",
                a.alt_pkg if to_alt else a.new_pkg,
                allow_downgrade=True,
                want="ok",
                commit=a.alt_commit if to_alt else a.new_commit,
                allow_console=("panic",),  # counted below, so one panic doesn't hide the rest
            )
            n = len(PANIC_RE.findall(self.last_console))
            panics += n
            ph.check("no_handoff_panic", n == 0, f"{n} panic(s) in this hand-off")
            out.append(ph)
        summary = Phase("restarts")
        summary.check(
            "handoff_panics",
            panics == 0,
            f"{panics} panic(s) in {a.restarts} OTA hand-off restarts on main",
        )
        out.append(summary)
        return out

    async def _one(self, flat: dict, expect: str, timeout: float = 10.0) -> dict:
        """One request on a fresh session to this board."""
        self._c = None
        port = await asyncio.to_thread(self.port)
        self._c, _ = await Conn.open(port, 120, self.verify)
        try:
            return await self._ask(flat, expect, timeout)
        finally:
            await self._drop()

    def receiver(self) -> "Gate":
        """The DDP receiver board (--ddp-receiver): a gate of its own, with its own
        reservation and its own identity binding, set up from --receiver-tar."""
        a = argparse.Namespace(**vars(self.args))
        a.device = a.ddp_receiver
        a.old_tar = a.receiver_tar
        a.old_commit = a.receiver_commit
        a.prep_tar = None
        a.log_dir = os.path.join(self.args.log_dir, "receiver")
        os.makedirs(a.log_dir, exist_ok=True)
        rx = Gate(a)
        rx.fxb = self.fxb  # the effect setup() loads (run() compiles it once)
        return rx

    def ddp_to_board(self, ph: Phase) -> Phase:
        """DDP output checked at another rig P4: it counts what arrives on udp/4048
        (ethernet_state.ddp_rx_frames / ddp_rx_bytes) and never renders it."""
        rx = self.rx_gate or self.receiver()
        try:
            rx.res.acquire()
            log(f"[ddp] receiver reserved {rx.res.id} unit {rx.res._unit}")
            rph = rx.setup()
            rph.name = "ddp-receiver-setup"
            self.phases.append(rph)
            if not rx.eth_ip:
                ph.check(
                    "ddp_received", False, f"receiver {rx.args.device} has no Ethernet address"
                )
                return ph
            target = ddp_ip(rx.eth_ip)
            r = asyncio.run(
                self._one(
                    {
                        "type": "set_network_output",
                        "output": {
                            "channel": DDP_CHANNEL,
                            "protocol": "NET_PROTOCOL_DDP",
                            "ip": target,
                            "port": 4048,
                            "name": "gate-rx",
                        },
                        "commit": False,
                    },
                    "ethernet_state",
                )
            )
            ph.check(
                "ddp_retarget",
                not r.get("error"),
                f"target {rx.eth_ip}:4048 ({rx.args.device}) {r.get('error') or ''}",
            )
            time.sleep(2.0)
            e0 = asyncio.run(rx._one({"type": "get_ethernet_state"}, "ethernet_state"))
            t0 = time.monotonic()
            time.sleep(10.0)
            e1 = asyncio.run(rx._one({"type": "get_ethernet_state"}, "ethernet_state"))
            dt = time.monotonic() - t0
            if "ddpRxFrames" not in e1:
                ph.check(
                    "ddp_received",
                    False,
                    f"receiver {rx.args.device} reports no ddp_rx_frames (image without the counter?)",
                )
                return ph
            n = int(e1.get("ddpRxFrames", 0)) - int(e0.get("ddpRxFrames", 0))
            b = int(e1.get("ddpRxBytes", 0)) - int(e0.get("ddpRxBytes", 0))
            ph.check(
                "ddp_received",
                n > 0,
                f"{n} datagrams / {b} bytes in {dt:.1f} s at {rx.args.device} ({rx.eth_ip})",
            )
            ph.note(f"~{b / dt / (DDP_LEDS * 3):.1f} frames/s of {DDP_LEDS} LEDs by bytes")
            me = asyncio.run(self._one({"type": "get_ethernet_state"}, "ethernet_state"))
            ph.note(f"sender tx_frames {me.get('txFrames')} tx_errors {me.get('txErrors', 0)}")
            return ph
        finally:
            rx._close_forward()
            rx.res.release()

    def ddp(self) -> Phase:
        ph = Phase("ddp")
        if getattr(self.args, "ddp_receiver", None):
            ph = self.ddp_to_board(ph)
            st = asyncio.run(self.state())
            self.state_checks(ph, st, self.args.new_commit)
            return ph
        script = (
            "import socket,time\n"
            "s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('0.0.0.0',4048)); s.settimeout(0.5)\n"
            "n=b=0; t=time.time(); pix=0\n"
            "while time.time()-t<10:\n"
            " try:\n  d,_=s.recvfrom(2048); n+=1; b+=len(d)\n"
            " except Exception: pass\n"
            "print(f'packets={n} bytes={b}')\n"
        )
        p = self.res.ssh(f"python3 -c {shlex.quote(script)}", capture=True, timeout=60)
        out = (p.stdout or "").strip()
        m = re.search(r"packets=(\d+) bytes=(\d+)", out)
        n = int(m.group(1)) if m else 0
        if n:
            ph.check(
                "ddp_received", n > 0, f"{out} in 10 s at the container ({self.container_ips})"
            )
            ph.note(
                f"~{int(m.group(2)) / 10 / (DDP_LEDS * 3):.1f} frames/s of {DDP_LEDS} LEDs by bytes"
            )
        else:
            ph.unverified.append(
                "ddp_receive: no receiver the board can reach; tx_frames only show frames were SENT"
            )
            ph.note(
                f"no DDP packets reached the container ({out!r}, {self.container_ips}): "
                "container not routable from the rig LAN"
            )
        st = asyncio.run(self.state())
        self.state_checks(ph, st, self.args.new_commit)
        return ph

    def soak(self) -> Phase:
        ph = Phase("soak")
        res = asyncio.run(self._soak())
        self.save("soak.json", json.dumps(res, indent=1))
        n = res["sent"]
        ph.check(
            "answered",
            res["timeouts"] == 0 and res["errors"] == 0,
            f"{n} set_uniforms, {res['timeouts']} timeouts, {res['errors']} errors, {res['reconnects']} reconnects",
        )
        ph.check(
            "latency",
            res["p99_ms"] is not None and res["p99_ms"] < 500,
            f"p50 {res['p50_ms']} ms p99 {res['p99_ms']} ms max {res['max_ms']} ms",
        )
        ph.check("ddp_kept_rendering", res["min_fps"] >= 10.0, f"min DDP fps {res['min_fps']:.1f}")
        self.console_checks(ph, self.console_since("soak"))
        return ph

    async def _soak(self) -> dict:
        port = await asyncio.to_thread(self.port)
        c, _ = await Conn.open(port, 60, self.verify)
        lat: list[float] = []
        res = {"sent": 0, "timeouts": 0, "errors": 0, "reconnects": 0, "min_fps": 1e9}
        end = time.monotonic() + self.args.soak_min * 60
        period = 1.0 / self.args.soak_hz
        next_eth = time.monotonic()
        last_frames = None
        i = 0
        while time.monotonic() < end:
            t0 = time.monotonic()
            v = 0.5 + 0.5 * ((i % 40) / 40.0)
            i += 1
            try:
                r = await c.call(
                    {"type": "set_uniforms", "values": [{"slot": 0, "value": [v]}]},
                    "playback_state",
                    2.0,
                )
                res["sent"] += 1
                if r.get("type") == "error":
                    res["errors"] += 1
                    log(f"[soak] error {r}")
                else:
                    lat.append((time.monotonic() - t0) * 1000)
            except (asyncio.TimeoutError, TimeoutError):
                res["sent"] += 1
                res["timeouts"] += 1
                log(f"[soak] timeout at #{i}")
            except Exception as e:  # noqa: BLE001
                res["reconnects"] += 1
                res["errors"] += 1
                log(f"[soak] session dropped: {e}")
                await c.close()
                port = await asyncio.to_thread(self.port)
                c, _ = await Conn.open(port, 60, self.verify)
            if time.monotonic() >= next_eth:
                try:
                    e = await c.call({"type": "get_ethernet_state"}, "ethernet_state", 3)
                    f = int(e.get("txFrames", 0) or 0)
                    now = time.monotonic()
                    if last_frames is not None:
                        fps = (f - last_frames[0]) / (now - last_frames[1])
                        res["min_fps"] = min(res["min_fps"], fps)
                    last_frames = (f, now)
                except Exception as e:  # noqa: BLE001
                    log(f"[soak] eth state failed: {e}")
                next_eth = time.monotonic() + 30
                if lat:
                    log(
                        f"[soak] {res['sent']} sent, p50 {statistics.median(lat):.0f} ms, "
                        f"max {max(lat):.0f} ms, {res['timeouts']} timeouts"
                    )
            await asyncio.sleep(max(0.0, period - (time.monotonic() - t0)))
        await c.close()
        lat.sort()
        res["p50_ms"] = round(lat[len(lat) // 2], 1) if lat else None
        res["p99_ms"] = round(lat[int(len(lat) * 0.99)], 1) if lat else None
        res["max_ms"] = round(lat[-1], 1) if lat else None
        if res["min_fps"] == 1e9:
            res["min_fps"] = 0.0
        return res

    # --- driver -------------------------------------------------------------------
    def run(self) -> int:
        a = self.args
        self.fxb = compile_fx(a.fx_compile, EFFECT_SRC)
        want = a.phases.split(",")
        try:
            self.res.acquire()
            log(f"[gate] reserved {self.res.id} on {self.res.host} unit {self.res._unit}")
            self.phases.append(self.setup())
            if "upgrade" in want:
                self.phases.append(
                    self.ota(
                        "upgrade", a.new_pkg, allow_downgrade=False, want="ok", commit=a.new_commit
                    )[0]
                )
            if "rollback" in want:
                self.phases.extend(self.rollback())
            if "downgrade" in want:
                self.phases.extend(self.downgrade())
            if "restarts" in want:
                self.phases.extend(self.restarts())
            if "ddp" in want:
                self.phases.append(self.ddp())
            if "soak" in want:
                self.phases.append(self.soak())
        except IdentityMismatch as e:
            ph = Phase("identity")
            ph.check("same_board", False, str(e))
            self.phases.append(ph)
        except (HarnessError, ReserveError, Exception) as e:  # noqa: BLE001
            ph = Phase("harness")
            ph.check("ran", False, f"{type(e).__name__}: {e}")
            self.phases.append(ph)
            import traceback

            traceback.print_exc()
        finally:
            self._close_forward()
            os.environ.setdefault("HITL_SERIAL_LOG_DIR", a.log_dir)
            self.res.release()
        for ph in self.phases:
            log(ph.line())
            for n in ph.notes:
                log(f"    {n}")
        self.save(
            "results.json",
            json.dumps(
                [
                    {
                        "phase": p.name,
                        "verdict": p.verdict,
                        "checks": p.checks,
                        "notes": p.notes,
                        "not_verified": p.unverified,
                    }
                    for p in self.phases
                ],
                indent=1,
            ),
        )
        return (
            0 if all(p.verdict == "PASS" for p in self.phases) else 1
        )  # NOT_VERIFIED is not a pass


def ddp_ip(addr: str) -> int:
    """`addr` as set_network_output carries it; ValueError unless it is a local address."""
    return int(ipaddress.IPv4Address(local_target(addr)))


PANIC_RE = re.compile(r"Guru Meditation Error")  # one per crash


def compile_fx(fx_compile: str, src: str) -> bytes:
    with tempfile.TemporaryDirectory() as d:
        sp, op = os.path.join(d, "e.fx"), os.path.join(d, "e.fxb")
        open(sp, "w").write(src)
        subprocess.run([fx_compile, sp, op], check=True, capture_output=True)
        return open(op, "rb").read()


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-4:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "p4-release-gate")
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--old-tar", required=True, help="old release test-trust USB bundle")
    ap.add_argument("--old-pkg", required=True)
    ap.add_argument("--old-commit")
    ap.add_argument("--new-pkg", required=True)
    ap.add_argument("--new-commit")
    ap.add_argument("--bad-pkg", required=True)
    ap.add_argument("--fx-compile", required=True, help="fx_compile from the OLD tree")
    ap.add_argument("--phases", default="upgrade,rollback,downgrade,ddp,soak")
    ap.add_argument("--soak-min", type=float, default=10.0)
    ap.add_argument(
        "--ddp-receiver",
        help="phase ddp: a second rig P4 (unit name) that counts the DDP it receives",
    )
    ap.add_argument("--receiver-tar", help="USB bundle for --ddp-receiver (needs the rx counter)")
    ap.add_argument("--receiver-commit")
    ap.add_argument("--restarts", type=int, default=0, help="phase restarts: N OTA hand-offs")
    ap.add_argument("--alt-pkg", help="phase restarts: a second main package to alternate with")
    ap.add_argument("--alt-commit")
    ap.add_argument("--soak-hz", type=float, default=20.0)
    ap.add_argument("--log-dir", required=True)
    ap.add_argument(
        "--prep-tar", help="a main USB bundle whose C6 front end differs from --new-pkg's"
    )
    ap.add_argument("--min-console-lines", type=int, default=40)
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(Gate(parse_args()).run())
