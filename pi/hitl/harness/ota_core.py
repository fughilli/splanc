"""Over-the-air update client + the OTA gate's verdicts (docs/design/ota.md).

`push()` drives one update through any `Link` (a wss session that can be reopened):
the app's handoff (ota_begin -> REBOOTING -> reconnect to the loader), the
stop-and-wait chunk stream with resume (a dropped link or a device reset re-sends
ota_begin and continues from the offset the loader reports), ota_finish, and the
wait for the new app to prove healthy (or for the loader to report the rollback).
The same client is what the HITL gate (hitl_ota.py) and a developer
(`ota_push.py --url ...`) use; tests/test_ota_core.py runs it against a simulated
device (app + loader + slot + rollback).

The `.ota` package is the 108-byte signed manifest followed by the image.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import struct
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Protocol

import ledmapper_pb2 as pb

MANIFEST_LEN = 108

MODE_APP = pb.OtaStatus.MODE_APP
MODE_LOADER = pb.OtaStatus.MODE_LOADER
IDLE = pb.OtaStatus.STATE_IDLE
REBOOTING = pb.OtaStatus.STATE_REBOOTING
RECEIVING = pb.OtaStatus.STATE_RECEIVING
INSTALLED = pb.OtaStatus.STATE_INSTALLED
FAILED = pb.OtaStatus.STATE_FAILED
DOWNLOADING = pb.OtaStatus.STATE_DOWNLOADING
VERIFYING = pb.OtaStatus.STATE_VERIFYING


class OtaError(RuntimeError):
    """The update failed; `code` is the device's refusal code (or a client one)."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code


@dataclass
class Manifest:
    version: int
    size: int
    sha256: bytes
    flags: int
    signature: bytes

    @staticmethod
    def parse(b: bytes) -> "Manifest":
        if len(b) != MANIFEST_LEN:
            raise OtaError("bad_package", f"manifest is {len(b)} bytes, want {MANIFEST_LEN}")
        version, size = struct.unpack_from("<II", b, 0)
        (flags,) = struct.unpack_from("<I", b, 40)
        return Manifest(version, size, b[8:40], flags, b[44:])


def split_package(pkg: bytes) -> tuple[bytes, bytes, Manifest]:
    """`.ota` -> (manifest bytes, image, parsed manifest); checks the image matches."""
    if len(pkg) <= MANIFEST_LEN:
        raise OtaError("bad_package", "too short")
    manifest, image = pkg[:MANIFEST_LEN], pkg[MANIFEST_LEN:]
    m = Manifest.parse(manifest)
    if m.size != len(image) or hashlib.sha256(image).digest() != m.sha256:
        raise OtaError("bad_package", "image does not match its manifest")
    return manifest, image, m


def client(**arm: Any) -> bytes:
    """ClientMessage with one arm, e.g. client(ota_chunk=pb.OtaChunk(...))."""
    return pb.ClientMessage(**arm).SerializeToString()


def server(raw: bytes) -> tuple[str, Any]:
    m = pb.ServerMessage.FromString(raw)
    arm = m.WhichOneof("msg")
    return arm or "", getattr(m, arm) if arm else None


class Link(Protocol):
    """A reconnectable session to the device (wss in the field and on the rig)."""

    async def open(self, deadline: float) -> pb.Welcome:
        """(Re)connect and do hello -> welcome, retrying until `deadline`."""

    async def send(self, frame: bytes) -> None: ...

    async def recv(self, timeout: float) -> bytes: ...

    async def close(self) -> None: ...


class LinkDropped(ConnectionError):
    pass


async def rpc(link: Link, frame: bytes, want: str = "ota_status", timeout: float = 30.0) -> Any:
    await link.send(frame)
    end = time.monotonic() + timeout
    while True:
        left = end - time.monotonic()
        if left <= 0:
            raise TimeoutError(f"no {want} reply")
        arm, msg = server(await link.recv(left))
        if arm == want:
            return msg
        if arm == "error":
            raise OtaError(msg.code or "error", msg.message)


def in_loader(w: pb.Welcome) -> bool:
    return w.HasField("ota") and w.ota.mode == MODE_LOADER


@dataclass
class PushResult:
    """What happened, for logs and the gate's verdicts."""

    version: int = 0
    size: int = 0
    handoff_s: float | None = None  # app -> loader (welcome in the loader)
    transfer_s: float | None = None
    bytes_sent: int = 0
    resumes: int = 0
    resumed_from: list[int] = field(default_factory=list)
    finish_s: float | None = None
    boot_s: float | None = None  # INSTALLED -> the new app's welcome
    healthy_s: float | None = None  # -> last_result "ok"
    final: dict[str, Any] = field(default_factory=dict)  # last ota_status, as a dict
    outcome: str = ""  # "ok" | "rolled_back" | "unconfirmed" | a refusal code

    def throughput_kib_s(self) -> float | None:
        if not self.transfer_s:
            return None
        return self.bytes_sent / 1024 / self.transfer_s


def status_dict(st: Any) -> dict[str, Any]:
    return {
        "mode": pb.OtaStatus.Mode.Name(st.mode),
        "state": pb.OtaStatus.State.Name(st.state),
        "version": st.version,
        "size": st.size,
        "offset": st.offset,
        "error": st.error,
        "app_version": st.app_version,
        "app_fw_version": st.app_fw_version,
        "loader_reason": st.loader_reason,
        "last_result": st.last_result,
        "loader_version": st.loader_version,
        "key_epoch": st.key_epoch,
        "revoked_keys": st.revoked_keys,
        "security_floor": st.security_floor,
        "board": st.board,
    }


Progress = Callable[[str, dict[str, Any]], None]


def _noop(_phase: str, _info: dict[str, Any]) -> None:
    pass


async def push(
    link: Link,
    pkg: bytes,
    *,
    allow_downgrade: bool = False,
    progress: Progress = _noop,
    reconnect_s: float = 120.0,
    health_s: float = 240.0,
    max_resumes: int = 8,
    chunk_bytes: int | None = None,
    interrupt: Callable[[int], Awaitable[bool]] | None = None,
    expect_healthy: bool = True,
    key_epoch: bytes = b"",
) -> PushResult:
    """Install `pkg` on the device behind `link`. Raises OtaError on a refusal.

    `interrupt(offset)` (tests/HITL) is awaited after each acknowledged chunk; when it
    returns True the link is treated as dropped (the caller cut power or the link), and
    the transfer resumes. With `expect_healthy=False` the call returns as soon as the
    outcome is known (a rollback is then the expected end, not an error).
    """
    manifest, image, m = split_package(pkg)
    r = PushResult(version=m.version, size=m.size)
    t0 = time.monotonic()
    w = await link.open(time.monotonic() + reconnect_s)
    st = await rpc(link, client(get_ota_status=pb.GetOtaStatus()))
    if st.error == "legacy_layout":
        raise OtaError("legacy_layout", "this device needs the one-time USB migration first")
    if not in_loader(w):
        progress("handoff", {"from": status_dict(st)})
        for _ in range(3):  # bounded, as the app's client (MAX_HANDOFFS)
            st = await rpc(
                link,
                client(
                    ota_begin=pb.OtaBegin(
                        manifest=manifest, allow_downgrade=allow_downgrade, key_epoch=key_epoch
                    )
                ),
            )
            if st.state == FAILED:
                raise OtaError(st.error, "refused by the app")
            if st.state != REBOOTING:
                raise OtaError(
                    "protocol", f"app answered ota_begin with {pb.OtaStatus.State.Name(st.state)}"
                )
            await link.close()
            if st.error != "proving_loader":
                w = await _reopen_until(link, lambda w: in_loader(w), reconnect_s, "the loader")
                break
            # A written loader not started here yet (#1989): a short visit proves it and the
            # app comes back by itself; then the same offer again, as the app's client does.
            progress("proving_loader", {})
            await asyncio.sleep(3.0)
            w = await _reopen_until(
                link, lambda w: not in_loader(w), reconnect_s, "the app after the proving visit"
            )
        else:
            raise OtaError("back_in_app", "the app kept coming back instead of its loader")
        r.handoff_s = time.monotonic() - t0

    # In the loader: begin (or resume) and stream.
    t1 = time.monotonic()
    offset = None
    while True:
        try:
            if offset is None:
                st = await rpc(
                    link,
                    client(
                        ota_begin=pb.OtaBegin(
                            manifest=manifest, allow_downgrade=allow_downgrade, key_epoch=key_epoch
                        )
                    ),
                )
                if st.state == FAILED:
                    r.final = status_dict(st)
                    r.outcome = st.error
                    raise OtaError(st.error, "refused by the loader")
                offset = st.offset
                if offset:
                    r.resumed_from.append(offset)
                chunk = min(chunk_bytes or st.max_chunk or 4096, st.max_chunk or 4096)
                progress("transfer", {"offset": offset, "size": m.size})
            while offset < m.size:
                end = min(offset + chunk, m.size)
                st = await rpc(
                    link, client(ota_chunk=pb.OtaChunk(offset=offset, data=image[offset:end]))
                )
                if st.state == FAILED and st.error != "out_of_order":
                    r.final = status_dict(st)
                    r.outcome = st.error
                    raise OtaError(st.error, f"chunk at {offset}")
                r.bytes_sent += end - offset if st.state != FAILED else 0
                offset = st.offset
                progress("transfer", {"offset": offset, "size": m.size})
                if interrupt is not None and await interrupt(offset):
                    raise LinkDropped("interrupted")
            break
        except (LinkDropped, TimeoutError, ConnectionError, OSError) as e:
            r.resumes += 1
            if r.resumes > max_resumes:
                raise OtaError("link", f"gave up after {max_resumes} resumes: {e}") from e
            progress("resume", {"after": str(e), "resumes": r.resumes})
            await link.close()
            w = await _reopen_until(
                link, lambda w: in_loader(w), reconnect_s, "the loader (resume)"
            )
            offset = None
    r.transfer_s = time.monotonic() - t1

    t2 = time.monotonic()
    st = await rpc(link, client(ota_finish=pb.OtaFinish()), timeout=60.0)
    r.finish_s = time.monotonic() - t2
    if st.state != INSTALLED:
        r.final = status_dict(st)
        r.outcome = st.error or "not_installed"
        raise OtaError(r.outcome, "finish refused")
    progress("installed", {"version": m.version})
    await link.close()

    # The new app boots pending verify; it marks itself valid once healthy, or the
    # bootloader / its health check rolls it back to the loader.
    t3 = time.monotonic()
    end = t3 + health_s
    while True:
        w = await _reopen_until(
            link, lambda w: True, max(5.0, end - time.monotonic()), "the device"
        )
        if r.boot_s is None and not in_loader(w):
            r.boot_s = time.monotonic() - t3
        try:
            st = await rpc(link, client(get_ota_status=pb.GetOtaStatus()))
        except (TimeoutError, ConnectionError, OSError):
            st = None
        if st is not None:
            r.final = status_dict(st)
            if st.mode == MODE_LOADER and st.last_result == "rolled_back":
                r.outcome = "rolled_back"
                progress("rolled_back", r.final)
                break
            if st.mode == MODE_APP and st.last_result == "ok" and st.app_version == m.version:
                r.outcome = "ok"
                r.healthy_s = time.monotonic() - t3
                progress("healthy", r.final)
                break
            # A C6 player on its own trial (firmware/player_app/trial.h) that is reachable but
            # missed something by the deadline keeps the update and says so: never "ok".
            if (
                st.mode == MODE_APP
                and st.last_result == "unconfirmed"
                and st.app_version == m.version
            ):
                r.outcome = "unconfirmed"
                progress("unconfirmed", r.final)
                break
            # After "installed" the loader still answers for a moment before it restarts, with the
            # reason it was started for. That says nothing about the new app: look again.
            if (
                st.mode == MODE_LOADER
                and st.last_result != "installed"
                and st.loader_reason in ("no_app", "incomplete")
            ):
                r.outcome = st.loader_reason
                break
        if time.monotonic() >= end:
            r.outcome = r.outcome or "timeout"
            break
        await link.close()
        await asyncio.sleep(3.0)
    await link.close()
    if expect_healthy and r.outcome != "ok":
        raise OtaError(r.outcome, f"after install: {r.final}")
    return r


def pulls_image(w: pb.Welcome) -> bool:
    """A Splanc MAX (docs/design/max-ota.md): it downloads its own image."""
    return "ota_pull" in list(w.features)


async def pull(
    link: Link,
    manifest: bytes,
    *,
    source_url: str = "",
    allow_downgrade: bool = False,
    key_epoch: bytes = b"",
    progress: Progress = _noop,
    within_s: float = 1800.0,
    poll_s: float = 2.0,
    expect_healthy: bool = True,
    interrupt: Callable[[dict[str, Any]], Awaitable[bool]] | None = None,
) -> PushResult:
    """Update a PULL device (Splanc MAX): send only the 108-byte manifest, then follow
    the device's own download -> import -> reboot into the new system ONCE -> health
    check over get_ota_status, reconnecting through every reboot. Mirrors
    web/src/net/otaUpdate.ts pullUpdate. `interrupt(status)` (HITL) is awaited after
    every status read; True = the caller cut the power, keep polling."""
    m = Manifest.parse(manifest[:MANIFEST_LEN])
    r = PushResult(version=m.version, size=m.size)
    t0 = time.monotonic()
    await link.open(time.monotonic() + 120)
    st = await rpc(
        link,
        client(
            ota_begin=pb.OtaBegin(
                manifest=manifest[:MANIFEST_LEN],
                allow_downgrade=allow_downgrade,
                key_epoch=key_epoch,
                source_url=source_url,
            )
        ),
    )
    r.final = status_dict(st)
    if st.state == FAILED:
        r.outcome = st.error
        raise OtaError(st.error, "refused")
    progress("download", {"offset": st.offset, "size": m.size})
    installed = False
    end = t0 + within_s
    while True:
        if st is not None:
            r.final = status_dict(st)
            if st.state == FAILED and not installed:
                r.outcome = st.error
                raise OtaError(st.error, "failed on the device")
            if st.state == DOWNLOADING:
                r.bytes_sent = st.offset
                progress("download", {"offset": st.offset, "size": m.size})
            elif st.state in (VERIFYING, INSTALLED):
                if r.transfer_s is None:
                    r.transfer_s = time.monotonic() - t0
                    r.bytes_sent = m.size
                if st.state == INSTALLED and not installed:
                    installed = True
                    r.finish_s = time.monotonic() - t0
                    progress("installed", {"version": m.version})
            elif st.state == IDLE:
                if st.last_result == "ok" and st.app_version == m.version:
                    r.outcome = "ok"
                    r.healthy_s = time.monotonic() - t0
                    progress("healthy", r.final)
                    break
                if st.last_result == "rolled_back" and (installed or st.version == m.version):
                    r.outcome = "rolled_back"
                    progress("rolled_back", r.final)
                    break
                if st.last_result == "installed":
                    if not installed:
                        installed = True
                        r.finish_s = time.monotonic() - t0
                    if r.boot_s is None:
                        r.boot_s = time.monotonic() - t0
                        progress("trial", r.final)
                elif st.last_result == "aborted":
                    r.outcome = "aborted"
                    raise OtaError("aborted", "cancelled on the device")
            if interrupt is not None and await interrupt(r.final):
                r.resumes += 1
        if time.monotonic() >= end:
            r.outcome = r.outcome or "timeout"
            break
        await asyncio.sleep(poll_s)
        try:
            st = await rpc(link, client(get_ota_status=pb.GetOtaStatus()), timeout=15.0)
        except (OtaError, TimeoutError, ConnectionError, OSError, LinkDropped):
            st = None
            r.resumes += 1
            await link.close()
            try:
                await link.open(min(end, time.monotonic() + 60))
            except (TimeoutError, ConnectionError, OSError):
                pass
    await link.close()
    if expect_healthy and r.outcome != "ok":
        raise OtaError(r.outcome, f"after install: {r.final}")
    return r


async def _reopen_until(
    link: Link, ok: Callable[[pb.Welcome], bool], within: float, what: str
) -> pb.Welcome:
    end = time.monotonic() + within
    last = None
    while time.monotonic() < end:
        try:
            w = await link.open(end)
        except (TimeoutError, ConnectionError, OSError) as e:
            last = e
            await asyncio.sleep(1.0)
            continue
        if ok(w):
            return w
        await link.close()
        await asyncio.sleep(2.0)
    raise OtaError("timeout", f"never reached {what} ({last})")


# -- the HITL gate's verdicts -------------------------------------------------------


@dataclass
class Check:
    name: str
    ok: bool | None  # None = not applicable on this run (doesn't gate on its own)
    detail: str = ""


def verdict(checks: list[Check]) -> str:
    """FAIL if any check failed, or if nothing could be checked (D-648: a run that
    proved nothing is never a SKIP); else PASS."""
    if any(c.ok is False for c in checks):
        return "FAIL"
    if not any(c.ok for c in checks):
        return "FAIL"
    return "PASS"


# What the loader writes to /lfs/.ota_migrated once it has gone through the old files
# (loader_main.cpp fs_prepare). littlefs keeps a file this short inside its metadata, so the
# line stands in the raw bytes; the USB installer reads it the same way (installSteps.ts).
COPY_RECORD = r"legacy=[0-9] copied=[0-9]+ failed=[0-9]+"
AREA_READ = "storage-area-read"
# Runs on the rig on the read area (argv[1]); its shell has python3 but no grep. AREA_READ comes
# last: a search that failed must not look like an area without a record.
FIND_RECORDS = (
    "import re,sys\n"
    "d = open(sys.argv[1], 'rb').read()\n"
    f"for m in re.findall(rb'{COPY_RECORD}', d): print(m.decode())\n"
    f"print('{AREA_READ}')"
)


def files_copied(found: str, before: str) -> tuple[int, str]:
    """(files the loader copied, in words) from FIND_RECORDS on the raw storage area. 0 if it says
    nothing. Of several records (littlefs can hold an old copy of its metadata) the lowest
    counts. A record that was there `before` the move proves nothing, and nor does one if the
    area could not be read then."""
    if re.search(COPY_RECORD, before):
        return 0, "a record of a copy was there before the move"
    if AREA_READ not in found or AREA_READ not in before:
        return 0, "the storage area could not be read"
    records = sorted(set(re.findall(COPY_RECORD, found)))
    if not records:
        return 0, "no record of a copy in the storage area"
    n = min(int(re.search(r"copied=(\d+)", x).group(1)) for x in records)
    return n, "; ".join(records)


def migration_checks(before: dict[str, Any], after: dict[str, Any]) -> list[Check]:
    """The one-time USB migration kept the device's state: same Wi-Fi (it rejoined
    with no provisioning), the same TLS identity (cert pin), the same stored map."""
    out = []
    out.append(
        Check(
            "migrate.rejoined_without_provisioning", bool(after.get("leased")), after.get("ip", "")
        )
    )
    if before.get("cert_sha256"):
        out.append(
            Check(
                "migrate.same_tls_identity",
                after.get("cert_sha256") == before.get("cert_sha256"),
                f"{before.get('cert_sha256', '')[:12]} -> {after.get('cert_sha256', '')[:12]}",
            )
        )
    if before.get("map_leds"):
        out.append(
            Check(
                "migrate.same_map",
                after.get("map_leds") == before.get("map_leds")
                and after.get("map_sha") == before.get("map_sha"),
                f"{before.get('map_leds')} LEDs -> {after.get('map_leds')}",
            )
        )
    out.append(
        Check(
            "migrate.loader_copied_littlefs",
            after.get("migrated_files", 0) > 0,
            f"{after.get('migrated_files')} ({after.get('migrated_how', '')})",
        )
    )
    return out


# -- Splanc MAX: is the fixture dark only for the reboot itself? -------------------
# (docs/design/max-ota.md "HITL"; the "effects must keep running" rule.) The MAX gate
# samples the player's health file (/run/ledmapper/health: `ticks` = frames the
# render loop pushed to SPI, `up_ms` = the player's uptime) about once a second
# across an update. These turn that timeline into the numbers the gate checks.


@dataclass
class RenderSample:
    t: float  # the gate's monotonic clock (s)
    boot: str  # the DUT's boot_id
    uptime: float  # the DUT's /proc/uptime (s)
    ticks: int
    up_ms: int


def parse_render_sample(line: str, t: float) -> RenderSample | None:
    """`S <boot_id> <uptime> listening=1 ticks=N up_ms=M` -> a sample (None if the
    player had no health file yet)."""
    parts = line.split()
    if len(parts) < 3 or parts[0] != "S":
        return None
    kv = dict(p.split("=", 1) for p in parts[3:] if "=" in p)
    if "ticks" not in kv or "up_ms" not in kv:
        return None
    try:
        return RenderSample(t, parts[1], float(parts[2]), int(kv["ticks"]), int(kv["up_ms"]))
    except ValueError:
        return None


def _advances(samples: list[RenderSample]) -> list[RenderSample]:
    """The samples at which a new frame had been rendered since the previous one
    (the same player run: its up_ms only grows)."""
    out = []
    for prev, s in zip(samples, samples[1:]):
        if s.up_ms >= prev.up_ms and s.ticks > prev.ticks:
            out.append(s)
    return out


@dataclass
class RenderWindow:
    staging_gap_s: float | None = None  # longest stretch with no new frame, old boot
    stop_lead_s: float | None = None  # last new frame -> the old boot's last sample
    start_uptime_s: float | None = None  # next boot: the DUT uptime the player started at
    first_frame_uptime_s: float | None = None  # next boot: uptime of the first new frame


def render_window(samples: list[RenderSample], old_boot: str) -> RenderWindow:
    """Across one reboot out of `old_boot`: did the old system render right up to
    the reboot (no parked effects while it downloaded and staged), and how soon
    after the next boot did the player start rendering again?"""
    w = RenderWindow()
    old = [s for s in samples if s.boot == old_boot]
    adv = _advances(old)
    if old and adv:
        times = [old[0].t] + [s.t for s in adv]
        w.staging_gap_s = max(b - a for a, b in zip(times, times[1:])) if len(times) > 1 else 0.0
        w.stop_lead_s = old[-1].t - adv[-1].t
    seen_old = False
    nxt: list[RenderSample] = []
    for s in samples:
        if s.boot == old_boot:
            seen_old = True
        elif seen_old and (not nxt or s.boot == nxt[0].boot):
            nxt.append(s)
    nadv = _advances(nxt)
    if nadv:
        s = nadv[0]
        w.start_uptime_s = s.uptime - s.up_ms / 1000.0
        w.first_frame_uptime_s = s.uptime
    return w


# -- the boot-progress mark (firmware/player_app/boot_mark.h) ------------------------------
# The loader logs "[loader] app boot died at step 5 (ota_boot) reset=4 pc=0x40800128 exc=0
# boots=3 fw=3f8dfdec pc_from=rom" when the app's last boot died before finishing (it rolled
# back); the app's next boot logs "[boot] previous boot died at step ...". The gate prints
# them beside a rollback, so a CI hit says where the boot died.

_BOOT_MARK_RE = re.compile(
    r"\[(?P<who>loader|boot)\] (?:app boot|previous boot) died at step (?P<step>\d+) "
    r"\((?P<name>[a-z_?]+)\) reset=(?P<reset>\d+) pc=(?P<pc>0x[0-9a-f]+) exc=(?P<exc>\d+) "
    r"boots=(?P<boots>\d+) fw=(?P<fw>[0-9a-f]+) pc_from=(?P<pc_from>\w+)"
)


@dataclass
class BootMark:
    who: str  # "loader" (seen at the rollback) or "app" (the next app boot's report)
    step: int
    name: str
    reset: int  # esp_reset_reason_t: 1 power-on, 3 sw, 4 panic, 5 int wdt, 6 task wdt, 7 wdt
    pc: int
    exc: int
    pc_from: str  # "rom" (the ROM's saved PC at the reset) or "panic" (the panic handler's)
    line: str


def parse_boot_marks(text: str) -> list[BootMark]:
    """Every boot-mark report in a serial log, in order."""
    out = []
    for line in text.splitlines():
        m = _BOOT_MARK_RE.search(line)
        if m:
            out.append(
                BootMark(
                    who="loader" if m["who"] == "loader" else "app",
                    step=int(m["step"]),
                    name=m["name"],
                    reset=int(m["reset"]),
                    pc=int(m["pc"], 16),
                    exc=int(m["exc"]),
                    pc_from=m["pc_from"],
                    line=line.strip(),
                )
            )
    return out


# -- A new loader, written by the proven app (#1989, docs/design/ota.md) --------------------

LDR_BLOCK = 4096
LDR_RECORD = LDR_BLOCK + 32  # each block followed by the next record's hash


def loader_chunks(stream: bytes, size: int, offset: int):
    """(offset, data) from `offset` on: each record as its block, then its 32-byte hash (a
    chunk never spans records, and the app checks a record when its last byte arrives)."""
    blocks = (size + LDR_BLOCK - 1) // LDR_BLOCK
    for i in range(blocks):
        start = i * LDR_RECORD
        blen = min(LDR_BLOCK, size - i * LDR_BLOCK)
        for a, b in ((start, start + blen), (start + blen, start + blen + 32)):
            if b > offset:
                lo = max(a, offset)
                yield lo, stream[lo:b]


async def push_loader(
    link: Link,
    manifest: bytes,
    stream: bytes,
    *,
    damage: Callable[[int, bytes], bytes] | None = None,
    interrupt: Callable[[int], Awaitable[bool]] | None = None,
) -> Any:
    """Begin (or resume) writing a loader through the app and stream it; returns the last
    OtaStatus. `damage(offset, data)` may alter a chunk (a damaged block: the app must
    refuse it and keep the offset); `interrupt(offset)` True: stop here (the caller resets
    the board or drops the link) and return the status so far. Raises OtaError on a
    refusal that ends the session."""
    m = Manifest.parse(manifest)
    st = await rpc(link, client(ota_begin=pb.OtaBegin(manifest=manifest)))
    if st.state == FAILED:
        raise OtaError(st.error, "loader write refused at begin")
    if st.state == INSTALLED:
        return st
    blocks = (m.size + LDR_BLOCK - 1) // LDR_BLOCK
    first = st.offset // LDR_RECORD
    for i in range(first, blocks):
        start = i * LDR_RECORD
        chunks = [(o, d) for o, d in loader_chunks(stream, m.size, start) if o < start + LDR_RECORD]
        hurt = False
        for off, data in chunks:
            sent = damage(off, data) if damage else data
            hurt |= sent != data
            st = await rpc(link, client(ota_chunk=pb.OtaChunk(offset=off, data=sent)))
            if st.state == FAILED:
                raise OtaError(st.error, f"loader chunk at {off}")
        if hurt:
            # The app checks a record when its last byte arrives: refused, wanted again.
            if st.error != "bad_chunk" or st.offset != start:
                raise OtaError(st.error or "accepted", "a damaged block was not refused")
            for off, data in chunks:
                st = await rpc(link, client(ota_chunk=pb.OtaChunk(offset=off, data=data)))
                if st.state == FAILED:
                    raise OtaError(st.error, f"loader chunk at {off}")
        if st.state == INSTALLED:
            return st
        if interrupt is not None and await interrupt(st.offset):
            return st
    return st
