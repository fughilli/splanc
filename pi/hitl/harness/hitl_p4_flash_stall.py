"""HITL visit for #1925: does flash auto-suspend on the ESP32-P4 keep the lights smooth while
an update or a settings write erases flash, and is every update still intact?

UN-9: "lights stay smooth while the system does its own work in the background".

On one rig-4 P4 board with its C6 (esp32p4-c6, Ethernet cap), in visits of at most
`--hold-min` (30) minutes each, the owner's limit on a dev hold of a rig board. A visit
starts an update only if it ends inside the hold. Each visit flashes its own starting image
(both chips: the bundle carries the C6 front end), so any one can be repeated alone, and
saves its results.json and serial log to `--out`:

  --visit sfdp   before anything is flashed, read the flash's own SFDP table over esptool
                 (read-only). A JEDEC basic table of fewer than 16 DWORDs (JESD216 v1.0, 9
                 on a GD25Q128C) has no suspend fields: then the new image is not flashed.
  any other      flash `--bundle`, provision, 1024+1024 + Ethernet + an effect; then
                 `--writers`: the app's flash writers with the effect running (stored
                 effects, two maps, keypoints, committed settings, a rename) and an idle
                 minute; `--updates N` of `--ota` onto itself (each into the other slot);
                 `--cuts N`: one clean update whose per-chunk reply times show which chunks
                 erase a 64 KB block, then updates in which the P4 is reset (EN, through its
                 CH343 RTS line, from a helper already holding the port) while such a chunk
                 is handled, until N resets landed inside an erase; each resumes, installs
                 and boots. `--checksums`: esptool's on-chip checksum of both slots and both
                 front-end areas against the package, so damage is pinned to one visit.

Per update: wall time, the firmware's own transfer split (`[ota] transfer:`) and, on the
new image, `[ota] erases:`; late frames (`[late]` lines, a render interval over 1.5 frame
periods) inside the update's window. Writes the lot to `--out`/results.json.

    bazel run //pi/hitl/harness:p4_flash_stall -- --device p4-d --visit after-1 \\
        --bundle A.tar --ota A.ota --expect-suspend --writers --updates 6 --checksums

A measurement visit, not a CI gate: it prints `RESULT p4_flash_stall ...` with the numbers
and the checks that failed (an update that didn't install or boot, a checksum mismatch,
fewer than `--cuts` resets inside an erase).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import re
import shlex
import signal
import statistics
import subprocess
import sys
import tempfile
import time

import flash_render_core as frc
import ota_core as oc
import p4_frontend_area_core as core
import serial_capture
from hitl_client import Reservation
from hitl_p4_big_lamp import RESTART_S
from hitl_p4_eth_ddp import _effect
from hitl_p4_frontend_area import (
    BIG,
    _arm,
    _perf_sample,
    _sock,
    configure,
    idle,
    provision,
    since,
)
from provision import HarnessError, dut_target, ensure_booted

SLOTS = (0x010000, 0x400000)
SFDP_LINE = re.compile(r"SFDP\[(\d+)\.\.(\d+)\]:[ \t]*((?:(?:0x)?[0-9A-Fa-f]{2}[ \t]*)+)")
TRANSFER = re.compile(
    r"\[ota\] transfer: (\d+) chunks, (\d+) B in (\d+) ms: inflate (\d+) ms, erase (\d+) ms,"
    r" write (\d+) ms, the rest (-?\d+) ms"
)
ERASES = re.compile(r"\[ota\] erases: (\d+), longest (\d+) ms, suspends (\d+), auto-suspend (\w+)")
ERASE_AT = re.compile(r"\[ota\] erase at (\d+) (\d+) B us=(\d+) suspends=(\d+)")
SUSPEND_LINE = re.compile(
    r"\[flash\] auto-suspend (.*?) jedec=([0-9a-f]+)(?: sfdp=(-?\d+) trs_us=(\d+))?"
)
REBOOT = re.compile(r"ESP-ROM:")  # once per boot (its rst:0x line follows)
# The app's first line about its slots after a boot (the bootloader prints no "Loaded app"
# line on these images).
BOOTED = re.compile(r"\[ota\] layout=\S+ running=(\w+)")


def log(msg: str) -> None:
    print(msg, flush=True)


def flash(res: Reservation, bundle: str, monitor_seconds: float) -> str:
    """hitl_p4_eth_runtime.flash with room for the 16 MB --erase-all: it took 236 s of that
    helper's 240 s, and 255 s once (both runs on p4-d, 12-28)."""
    remote = f"{res.tmp}/{os.path.basename(bundle)}"
    res.scp_to([bundle])
    cmd = f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds {monitor_seconds:g}"
    t0 = time.monotonic()
    # A stop while the chip is erased or half written would leave it with no app at all
    # (12-28 13:29Z: a SIGTERM 32 s into this --erase-all left p4-c rebooting forever, both
    # slots unbootable). So a SIGTERM waits for the flash to finish, then takes effect.
    pending: list[int] = []

    def defer(signum, _frame):
        pending.append(signum)
        log("[flash] SIGTERM while flashing: finishing the flash first")

    old = signal.signal(signal.SIGTERM, defer)
    try:
        proc = res.ssh_serialized(cmd, capture=True, timeout=monitor_seconds + 480)
    finally:
        signal.signal(signal.SIGTERM, old)
        if pending:
            os.kill(os.getpid(), signal.SIGTERM)
    out = (proc.stdout or "") + (proc.stderr or "")
    log(f"[flash] {time.monotonic() - t0:.0f} s, rc {proc.returncode}")
    if proc.returncode != 0:
        raise HarnessError(f"hitl-flash exited {proc.returncode}: {out[-1500:]}")
    return ensure_booted(res, out, monitor_seconds)


# -- SFDP (read-only, esptool) ----------------------------------------------------------


# esptool 5 for the ESP32-P4 (4.8.1 cannot sync with its rev 3.x ROM; hitl_flash.flasher).
ESPTOOL = 'esptool5 --chip esp32p4 --port "${HITL_TTY:-/dev/ttyACM0}"'


def _sfdp_read(res: Reservation, addrs: list[int]) -> dict[int, int]:
    """One esptool read of 4 SFDP bytes per address: {address: byte}."""
    steps = [f"{ESPTOOL} --after no-reset read-flash-sfdp {a} 4" for a in addrs]
    p = res.ssh_serialized("; ".join(steps), capture=True, timeout=60 + 20 * len(addrs))
    out = (p.stdout or "") + (p.stderr or "")
    got: dict[int, int] = {}
    for m in SFDP_LINE.finditer(out):
        a = int(m.group(1))
        for i, b in enumerate(m.group(3).split()):
            got[a + i] = int(b, 16)
    missing = [a for a in addrs if a not in got]
    if missing:
        raise HarnessError(f"esptool gave no SFDP bytes at {missing}: {out[-1500:]}")
    return got


def sfdp_table(res: Reservation) -> dict:
    """The SFDP header and the JEDEC basic table, decoded as lm_sfdp.h does."""
    b = _sfdp_read(res, [0, 4, 8, 12])
    hdr = bytes(b[i] for i in range(16))
    out: dict = {"header": hdr.hex()}
    if hdr[:4] != b"SFDP":
        out["verdict"] = "no SFDP signature"
        return out
    out["revision"] = f"{hdr[5]}.{hdr[4]}"
    out["param_headers"] = hdr[6] + 1
    if hdr[8] != 0x00 or hdr[15] != 0xFF:
        out["verdict"] = "first parameter header is not the JEDEC basic table"
        return out
    dwords = hdr[11]
    ptp = hdr[12] | hdr[13] << 8 | hdr[14] << 16
    out.update(basic_rev=f"{hdr[10]}.{hdr[9]}", dwords=dwords, ptp=ptp)
    t = _sfdp_read(res, [ptp + 4 * i for i in range(dwords)])
    dw = [
        int.from_bytes(bytes(t[ptp + 4 * i + k] for k in range(4)), "little") for i in range(dwords)
    ]
    out["table"] = [f"{x:08x}" for x in dw]
    if dwords < 16:
        out["verdict"] = f"short table ({dwords} DWORDs): no suspend fields"
        return out
    d12, d13 = dw[11], dw[12]
    ops = [(d13 >> (8 * k)) & 0xFF for k in range(4)]
    out["suspend_supported"] = not (d12 & 0x80000000)
    out["opcodes"] = [f"{x:02x}" for x in ops]
    out["erase_resume_to_suspend_us"] = (((d12 >> 20) & 0xF) + 1) * 64
    if d12 & 0x80000000:
        out["verdict"] = "DWORD 12 says no suspend/resume"
    elif ops != [0x7A, 0x75, 0x7A, 0x75]:
        out["verdict"] = "DWORD 13 is not 75h/7Ah"
    else:
        out["verdict"] = "ok"
    return out


# -- reset from a helper already holding the port --------------------------------------

# The capture logger keeps the CH343 port open at DTR=0 RTS=0 (serial_capture). Opening it
# again raises both lines (1,1: running); dropping RTS first, then DTR, gets back to (0,0)
# without passing (0,1), which is EN low. A reset is then RTS high for 30 ms.
_RESETTER = r"""
import os, sys, time, serial
s = serial.Serial(os.environ.get("HITL_TTY", "/dev/ttyACM0"), 115200)
s.rts = False
s.dtr = False
print("ready", flush=True)
for line in sys.stdin:
    if line.startswith("p"):
        print("pong", flush=True)
    elif line.startswith("r"):
        s.rts = True
        time.sleep(0.03)
        s.rts = False
        print("reset", flush=True)
"""


class Resetter:
    def __init__(self, res: Reservation):
        import base64

        b64 = base64.b64encode(_RESETTER.encode()).decode()
        remote = (
            serial_capture.PY_SELECT
            + f'"$PY" -u -c "import base64;exec(base64.b64decode(\'{b64}\'))"'
        )
        argv = res._ssh_base() + [f"{res.user}@{res.host}", "sh", "-c", shlex.quote(remote)]
        self.p = subprocess.Popen(
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1
        )
        line = self.p.stdout.readline().strip()
        if line != "ready":
            raise HarnessError(f"reset helper did not start: {line!r}")

    def ping_ms(self) -> float:
        t0 = time.monotonic()
        self.p.stdin.write("p\n")
        self.p.stdin.flush()
        self.p.stdout.readline()
        return (time.monotonic() - t0) * 1000

    def fire(self) -> None:
        self.p.stdin.write("r\n")
        self.p.stdin.flush()

    def done(self) -> None:
        self.p.stdout.readline()

    def close(self) -> None:
        try:
            self.p.stdin.close()
            self.p.wait(10)
        except Exception:  # noqa: BLE001
            self.p.kill()


# -- software restarts (the start-up's switch to auto-suspend, #2012 on the C6) ---------

# Runs on the rig beside the serial recorder: writes the app's console "CLOCK RESTART"
# (esp_restart) as `printf > $HITL_TTY` does (#2094's way: the recorder holds the port, so
# nothing resets), follows the recorder's files for the boot, and prints one JSON line per
# restart. A boot that doesn't reach the app's slot line within 60 s ends the run and the
# board is left as it is. (Setting RTS/DTR from a second pyserial handle, or pausing the
# recorder and opening the port, got no console answer on p4-c.)
_RESTARTER = r"""
import glob, json, os, random, sys, time
tty = os.environ.get("HITL_TTY", "/dev/ttyACM0")
d, n, budget = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
pos = {f: os.path.getsize(f) for f in glob.glob(d + "/*.log")}
def more():
    out = ""
    for f in glob.glob(d + "/*.log"):
        with open(f, "rb") as h:
            h.seek(pos.get(f, 0))
            b = h.read()
            pos[f] = pos.get(f, 0) + len(b)
            out += b.decode("utf-8", "replace")
    return out
def send(line):
    # Like `printf > $HITL_TTY`: the recorder holds the port open, so this open changes no
    # modem line (no reset) and only writes.
    fd = os.open(tty, os.O_WRONLY | os.O_NOCTTY)
    try:
        os.write(fd, b"\n" + line + b"\n")
    finally:
        os.close(fd)
def wait(text, until, want):
    while time.monotonic() < until:
        time.sleep(0.25)
        text += more()
        if all(w in text for w in want):
            return text, True
    return text, False
end = time.monotonic() + budget
# No probe: on the P4 the console's own replies (Serial) go to its unwired USB port; only
# the log (UART0) reaches the recorder. A restart shows as a new boot with reset_reason=SW.
print(json.dumps({"probe": True, "tty": tty, "tail": ""}), flush=True)
i = 0
no_ack = 0
while i < n and time.monotonic() < end - 70:
    more()
    t0 = time.monotonic()
    send(b"CLOCK RESTART")
    text, ok = wait("", t0 + 20, ["ESP-ROM:", "[flash] auto-suspend", "[ota] layout="])
    rec = {"i": i, "ack": "ESP-ROM:" in text, "booted": ok}
    if not ok:
        text, ok = wait(text, t0 + 60, ["ESP-ROM:", "[ota] layout="])
        rec["late_boot"] = ok
        rec["tail"] = text[-3000:]
    text, _ = wait(text, time.monotonic() + 1.0, ["never"])  # the boot's next lines
    rec["s"] = round(time.monotonic() - t0, 2)
    rec["roms"] = text.count("ESP-ROM:")

    def after(key, n):
        return [l.split(key, 1)[1][:n] for l in text.splitlines() if key in l]

    rec["rst"] = ["0x" + x for x in after("rst:0x", 38)]
    rec["prev"] = after("[boot] previous boot", 200)
    rec["suspend"] = after("[flash] auto-suspend", 80)
    rec["reason"] = after("[boot] reset_reason=", 30)
    print(json.dumps(rec), flush=True)
    i += 1
    no_ack = 0 if rec["ack"] else no_ack + 1
    if not any(x.strip().startswith("on ") for x in rec["suspend"]):
        break  # not this image, or auto-suspend off: these restarts don't count
    if no_ack >= 2 or (rec["ack"] and not ok):
        break  # a board that didn't come back is left as it is, for a look
    # the app's console starts about 2 s after its slot line
    wait("", time.monotonic() + random.uniform(2.5, 5.0), ["never"])
print(json.dumps({"done": i}), flush=True)
"""


def restart_run(res: Reservation, n: int, budget_s: float, tag: str, out_dir: str) -> dict:
    import base64

    b64 = base64.b64encode(_RESTARTER.encode()).decode()
    d = res._serial_dir()
    remote = (
        serial_capture.PY_SELECT
        + f'"$PY" -u -c "import base64;exec(base64.b64decode(\'{b64}\'))" {shlex.quote(d)} {n} {budget_s:.0f}'
    )
    argv = res._ssh_base() + [f"{res.user}@{res.host}", "sh", "-c", shlex.quote(remote)]
    recs: list[dict] = []
    p = subprocess.Popen(argv, stdout=subprocess.PIPE, text=True, bufsize=1)
    raw = open(os.path.join(out_dir, "restarts.jsonl"), "a")
    try:
        for line in p.stdout:
            raw.write(line)
            raw.flush()
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if "probe" in r:
                log(f"[{tag}] console probe {json.dumps(r)[:1800]}")
            if "i" in r:
                recs.append(r)
                if not r["booted"] or len(r["rst"]) != 1 or r["prev"] or r["roms"] != 1:
                    log(f"[{tag}] restart {r['i']}: {json.dumps(r)[:3500]}")
                elif r["i"] % 25 == 0:
                    log(f"[{tag}] restart {r['i']} ok in {r['s']} s ({r['rst'][0]})")
        p.wait(timeout=budget_s + 120)
    finally:
        if p.poll() is None:
            p.terminate()
        raw.close()
    alltext = [x for r in recs for x in r["rst"]]
    out = {
        "restarts": len(recs),
        "booted": sum(r["booted"] for r in recs),
        "starts": sum(r["roms"] for r in recs),
        "no_ack": sum(not r["ack"] for r in recs),
        "hangs": [r for r in recs if not r["booted"]],
        "tg1_wdt": sum("0x8 " in x or x.startswith("0x8 ") or "TG1" in x for x in alltext),
        "other_rst": sorted({x for x in alltext if not x.startswith("0xc ")}),
        "prev_died": [p for r in recs for p in r["prev"]],
        "suspend_off": [
            r["i"]
            for r in recs
            if r["booted"] and not any(x.strip().startswith("on ") for x in r["suspend"])
        ],
        "first_suspend": next((x for r in recs for x in r["suspend"]), ""),
        "boot_s": [
            min((r["s"] for r in recs if r["booted"]), default=0),
            max((r["s"] for r in recs if r["booted"]), default=0),
        ],
    }
    log(f"[{tag}] restarts {json.dumps({k: v for k, v in out.items() if k != 'hangs'})}")
    return out


# -- one update, with per-chunk reply times and optional resets ------------------------


async def stream(
    url: str,
    pkg: bytes,
    *,
    perf: bool = True,
    cuts: dict[int, float] | None = None,
    resetter: Resetter | None = None,
    on_reset=None,
) -> dict:
    """Streams `pkg` to INSTALLED. `cuts`: chunk offset -> seconds; that chunk is sent and
    the P4 reset that long after (`on_reset(offset)` waits for the boot). Returns the
    per-chunk reply times, perf samples and what each cut saw."""
    manifest, image, m = oc.split_package(pkg)
    pending = sorted(cuts or [])
    lat: dict[int, float] = {}
    samples: list[core.PerfSample] = []
    cut_log: list[dict] = []
    session = -1
    stalls: list[dict] = []
    t_start = time.time()
    while True:
        sock, _ = await _sock(url, RESTART_S)
        session += 1
        t0 = time.monotonic()
        try:
            if perf:
                await sock.send(oc.client(set_perf=oc.pb.SetPerf(mode=1, interval_ms=0)))
                await _arm(sock, "perf_report")
            await sock.send(oc.client(ota_begin=oc.pb.OtaBegin(manifest=manifest)))
            st = await _arm(sock, "ota_status")
            if st.state == oc.FAILED:
                raise HarnessError(f"ota_begin refused: {st.error}")
            offset, chunk = st.offset, min(st.max_chunk or 4096, 4096)
            if session:
                log(f"[ota] resumed at {offset} of {m.size}")
            last_perf = 0.0
            reset = False
            while offset < m.size:
                end = min(offset + chunk, m.size)
                msg = oc.client(ota_chunk=oc.pb.OtaChunk(offset=offset, data=image[offset:end]))
                if pending and offset >= pending[0]:
                    target = pending.pop(0)
                    delay = cuts[target]
                    await sock.send(msg)
                    t_send = time.time()
                    await asyncio.sleep(delay)
                    resetter.fire()
                    acked = None
                    try:
                        st = await _arm(sock, "ota_status", 1.5)
                        acked = st.offset
                    except Exception:  # noqa: BLE001 - the reset dropped the session
                        pass
                    resetter.done()
                    cut_log.append(
                        {
                            "offset": offset,
                            "target": target,
                            "delay_ms": round(delay * 1000, 1),
                            "acked": acked,
                            "t_send": t_send,
                        }
                    )
                    log(
                        f"[cut] chunk at {offset}: reset {delay * 1000:.0f} ms after sending, ack {acked}"
                    )
                    reset = True
                    break
                tc = time.monotonic()
                await sock.send(msg)
                st = await _arm(sock, "ota_status")
                lat[offset] = (time.monotonic() - tc) * 1000
                if st.state == oc.FAILED and st.error != "out_of_order":
                    raise HarnessError(f"chunk at {offset}: {st.error}")
                offset = st.offset
                if perf and time.monotonic() - last_perf >= 1.0:
                    last_perf = time.monotonic()
                    await sock.send(oc.client(get_perf_report=oc.pb.GetPerfReport()))
                    r = await _arm(sock, "perf_report")
                    samples.append(_perf_sample(r, offset, session, time.monotonic() - t0))
            if reset:
                await sock.close()
                on_reset(offset)
                continue
            await sock.send(oc.client(ota_finish=oc.pb.OtaFinish()))
            st = await _arm(sock, "ota_status", 90)
            if st.state != oc.INSTALLED:
                raise HarnessError(f"ota_finish: {oc.pb.OtaStatus.State.Name(st.state)} {st.error}")
            return {
                "t_start": t_start,
                "t_end": time.time(),
                "lat": lat,
                "samples": samples,
                "cuts": cut_log,
                "sessions": session + 1,
                "stalls": stalls,
            }
        except asyncio.TimeoutError:
            # A reply that never came (12-28 p4-d, the image without auto-suspend: the C6's
            # "forward: no reply to 4108 B in 10000 ms" and the P4's "front end quiet"): the
            # app starts a new session and resumes, and so does this, counting it.
            stalls.append({"session": session, "t": round(time.time() - t_start, 1)})
            log(f"[ota] no reply in session {session}: resuming (stall {len(stalls)})")
            if len(stalls) > 3:
                raise HarnessError(f"{len(stalls)} stalled sessions in one update") from None
        finally:
            await sock.close()


def wait_booted(res: Reservation, mark: int, seconds: float = 150) -> tuple[str, int]:
    """Serial from `mark` once the P4 has booted an app again with its C6 up."""
    end = time.monotonic() + seconds
    text, new = "", mark
    while time.monotonic() < end:
        time.sleep(5)  # waitfor-exempt: bounded by `seconds`, one serial read per pass
        text, new = since(res, mark)
        if BOOTED.search(text) and core.C6_UP.search(text):
            time.sleep(5)  # waitfor-exempt: the boot lines that follow
            text, new = since(res, mark)
            return text, mark + len(text)
    raise HarnessError(f"no boot with the C6 up within {seconds:g} s: {text[-1500:]}")


def late_in(text: str, a: float, b: float) -> dict:
    lines = frc.stamped(text)
    a, b = frc.day_seconds(a), frc.day_seconds(b)
    late = [x for x in frc.late_frames(lines) if a <= x["t"] <= b]
    return {
        "late": sum(x["n"] for x in late),
        "windows": len(late),
        "worst_ms": round(max((x["max_us"] for x in late), default=0) / 1000, 1),
    }


def update_record(text: str, u: dict, booted: str) -> dict:
    rec = {
        "wall_s": round(u["t_end"] - u["t_start"], 1),
        "sessions": u["sessions"],
        "stalls": len(u["stalls"]),
        **late_in(text, u["t_start"], u["t_end"]),
    }
    if m := list(TRANSFER.finditer(text)):
        g = [int(x) for x in m[-1].groups()]
        rec.update(
            chunks=g[0],
            bytes=g[1],
            span_ms=g[2],
            inflate_ms=g[3],
            erase_ms=g[4],
            write_ms=g[5],
            rest_ms=g[6],
        )
    if m := list(ERASES.finditer(text)):
        g = m[-1].groups()
        rec.update(
            erases=int(g[0]), longest_erase_ms=int(g[1]), suspends=int(g[2]), auto_suspend=g[3]
        )
    if m := BOOTED.search(booted):
        rec["booted_slot"] = m.group(1)
    lat = sorted(u["lat"].values())
    if lat:
        rec["chunk_ms_median"] = round(statistics.median(lat), 1)
        rec["chunk_ms_max"] = round(lat[-1], 1)
    if u["samples"]:
        rec["frames"] = str(core.frames(u["samples"]))
    return rec


# -- the app's flash writers (flash_render's phases, P4 sizes) -------------------------


async def rpc(c, flat: dict, timeout: float = 15.0) -> dict:
    """Send `flat`; the first reply (any type)."""
    await c.sock.send(c.pw.encode_client(flat))
    return c.pw.decode_server(await asyncio.wait_for(c.sock.recv(), timeout))


async def writers(url: str, fxb: bytes, phases: dict) -> None:
    import hitl_ws
    from hitl_effect_store import connect, hello, store
    from hitl_map_upload import _submit_chunked
    from map_upload_core import synth_output_map

    c = await connect(url, hitl_ws.CONNECT_SETTLE)

    def mark(name: str, t0: float) -> None:
        phases[name] = (t0, time.time())
        log(f"[writers] {name}: {time.time() - t0:.1f} s")

    try:
        await hello(c)
        t0 = time.time()
        for i in range(4):
            await store(c, f"__fsS{i}", f"Stall {i}", fxb)
            await asyncio.sleep(0.8)
        await c.call({"type": "delete_stored_effect", "effect_id": "__fsS1"}, "stored_effect_list")
        await asyncio.sleep(2.0)
        mark("effect_store", t0)

        t0 = time.time()
        for mid in ("__fsmap", "__ethddp"):
            await _submit_chunked(c.sock, synth_output_map(BIG.total, mid), "MAP", 7, "map")
            await asyncio.sleep(2.5)
        mark("map", t0)

        t0 = time.time()
        for i in range(3):
            await rpc(c, {"type": "save_keypoint", "deck": 0, "name": f"fs{i}"})
            await asyncio.sleep(0.8)
        await asyncio.sleep(1.5)
        mark("keypoints", t0)

        t0 = time.time()
        for v in (0.5, 1.5, 2.5):
            await rpc(
                c, {"type": "set_uniforms", "values": [{"slot": 0, "value": [v]}], "commit": True}
            )
            await asyncio.sleep(1.5)
        for g in (2.2, 2.6):
            await rpc(
                c,
                {
                    "type": "set_color_correction",
                    "gamma_r": g,
                    "gamma_g": g,
                    "gamma_b": g,
                    "commit": True,
                },
            )
            await asyncio.sleep(1.0)
        await rpc(
            c, {"type": "set_device_name", "name": f"Flash Stall {int(time.time()) % 1000}"}, 20
        )
        await asyncio.sleep(3.0)
        mark("settings", t0)
    finally:
        await c.close()


# -- one image -------------------------------------------------------------------------


class Hold:
    """The owner's limit on a dev hold of a rig board (30 min): start the next update only
    if it ends inside the hold, with the checksums still to take."""

    def __init__(self, minutes: float):
        self.end = time.monotonic() + minutes * 60

    def left_s(self) -> float:
        return self.end - time.monotonic()


def run_image(res: Reservation, args, hold: Hold, bundle: str, pkg: bytes) -> dict:
    tag = args.visit
    out: dict = {"image": os.path.basename(os.path.dirname(os.path.abspath(bundle)))}
    boot = flash(res, bundle, args.monitor_seconds)
    if m := SUSPEND_LINE.search(boot):
        out["boot_line"] = m.group(0)
    redirect = provision(res, boot, args)
    host, port = dut_target(redirect, "wss")
    with res.forward(host, port) as local:
        url = f"wss://localhost:{local}/ws"
        os.environ.setdefault("HITL_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb")
        configure(url, BIG)
        time.sleep(20)  # waitfor-exempt: the resize reboot's own writes settle
        text, _ = since(res, 0)
        if m := list(SUSPEND_LINE.finditer(text)):
            out["boot_line"] = m[-1].group(0)
        log(f"[{tag}] {out.get('boot_line', 'no [flash] auto-suspend line (old image)')}")

        if args.writers:
            phases: dict = {}
            asyncio.run(writers(url, _effect(), phases))
            time.sleep(3)  # waitfor-exempt: the last coalesced save lands
            text, _ = since(res, 0)
            rep = frc.report(text, phases)
            out["writers"] = {
                n: {
                    "late": rep.late_in(n),
                    "worst_ms": round(max((x["max_us"] for x in p["late"]), default=0) / 1000, 1),
                    "writes": len(p["writes"]),
                    "write_ms": round(sum(w["us"] for w in p["writes"]) / 1000, 1),
                }
                for n, p in rep.per_phase.items()
            }
            log(f"[{tag}] writers {json.dumps(out['writers'])}")

            t_idle = time.time()
            base = asyncio.run(idle(url, 60))
            text, _ = since(res, 0)
            out["idle"] = {**late_in(text, t_idle, time.time()), "frames": str(core.frames(base))}
            log(f"[{tag}] idle {out['idle']}")

        recs: list[dict] = []
        lat_first: dict[int, float] = {}
        # The cut visit's first update is a clean one: its reply times find the erasing
        # chunks. It is reported, but the counts the visit plan keeps are --updates.
        n_clean = args.updates + (1 if args.cuts else 0)
        need = args.update_s + 20 + (args.checksum_s if args.checksums else 0)
        for n in range(n_clean):
            if hold.left_s() < need + (args.cut_s if args.cuts else 0):
                out["stopped"] = f"hold: {hold.left_s():.0f} s left before update {n + 1}"
                log(f"[{tag}] {out['stopped']}")
                break
            _, mark = since(res, 0)
            u = asyncio.run(stream(url, pkg))
            booted, _ = wait_booted(res, mark)
            text, _ = since(res, 0)
            rec = update_record(text[mark:], u, booted)
            recs.append(rec)
            if n == 0:
                lat_first = u["lat"]
            log(f"[{tag}] update {n + 1}/{n_clean} {json.dumps(rec)}")
            time.sleep(20)  # waitfor-exempt: the boot's own work before the next update
        out["updates"] = recs

        if args.cuts and lat_first and "stopped" not in out:
            out["cuts"] = cut_run(res, url, pkg, lat_first, args.cuts, args, hold)
    if args.checksums and recs:
        out["checksums"] = checksums(res, pkg)
        log(f"[{tag}] checksums {out['checksums']}")
    return out


def erase_chunks(lat: dict[int, float], split: int) -> tuple[list[int], float]:
    """The chunks that start a 64 KB block of the slot (the payload lands in the slot at its
    own offset, so the receiver erases that block before writing the chunk), and the median
    reply. Not the reply times: on a slot erase-all left blank the erases are short."""
    med = statistics.median(lat.values())
    return sorted(o for o in lat if o and o % 0x10000 == 0 and o < split), med


def classify(text: str, start: int, cuts: list[dict]) -> None:
    """Marks each cut `in_erase`: the chunk starts a block, its reply never came, and the
    last `[ota] erase at` line before the reboot (printed when an erase ends) is not that
    block's while the first one after the reboot is: the reset stopped that block's erase,
    and the resumed update erased it again. The i-th reboot after `start` is the i-th cut's
    (the update's own restart comes after them)."""
    erases = [(m.start(), int(m.group(1))) for m in ERASE_AT.finditer(text)]
    boots = [m.start() for m in REBOOT.finditer(text, start)]
    for c, b in zip(cuts, boots):
        block = c["offset"] // 0x10000 * 0x10000
        before = [a for at, a in erases if at < b]
        after = [a for at, a in erases if at > b]
        c["last_erase_before"] = before[-1] if before else None
        c["first_erase_after"] = after[0] if after else None
        c["in_erase"] = bool(
            c["offset"] % 0x10000 == 0
            and c["acked"] is None
            and c["last_erase_before"] != block
            and c["first_erase_after"] == block
        )


def cut_run(
    res: Reservation, url: str, pkg: bytes, lat: dict[int, float], want: int, args, hold: Hold
) -> dict:
    """Updates with resets inside a block erase until `want` landed inside one (at most 3
    updates; `classify` says which did)."""
    split = core.bundle_at(oc.split_package(pkg)[1]) or 0
    chunks, med = erase_chunks(lat, split)
    log(f"[cut] {len(chunks)} chunks start a slot block (median reply {med:.0f} ms)")
    if len(chunks) < want:
        raise HarnessError(f"only {len(chunks)} block-starting chunks")
    rst = Resetter(res)
    landed: list[dict] = []
    tries: list[dict] = []
    try:
        rtt = [rst.ping_ms() for _ in range(5)]
        rtt_ms = statistics.median(rtt)
        log(f"[cut] reset helper round trip {rtt_ms:.0f} ms")
        for attempt in range(3):
            if len(landed) >= want:
                break
            if hold.left_s() < args.cut_s + (args.checksum_s if args.checksums else 0):
                log(f"[cut] hold: {hold.left_s():.0f} s left, no further cut update")
                break
            n = want + 2
            step = max(1, len(chunks) // n)
            picks = {}
            for o in chunks[1 + attempt % step :: step][:n]:
                # The chunk reaches the P4 about half a normal reply after it is sent, and the
                # reset about half the helper's round trip after it is fired; a block erase
                # takes 105-125 ms with auto-suspend on (12-28 visits): land 20-60% into it.
                picks[o] = max(0.0, (med - rtt_ms) / 2000) + random.uniform(0.2, 0.6) * 0.110
            _, start = since(res, 0)
            mark = start

            def on_reset(_offset: int) -> None:
                nonlocal mark
                _, mark = wait_booted(res, mark, 120)

            u = asyncio.run(stream(url, pkg, cuts=picks, resetter=rst, on_reset=on_reset))
            booted, _ = wait_booted(res, mark)
            text, _ = since(res, 0)
            classify(text, start, u["cuts"])
            for c in u["cuts"]:
                c.pop("t_send", None)
                tries.append(c)
                if c["in_erase"]:
                    landed.append(c)
            log(
                f"[cut] update {attempt + 1}: {sum(1 for c in u['cuts'] if c['in_erase'])} of "
                f"{len(u['cuts'])} resets inside an erase; installed after {u['sessions']} sessions"
            )
            time.sleep(20)  # waitfor-exempt: the boot's own work
    finally:
        rst.close()
    return {"in_erase": len(landed), "tries": tries, "rtt_ms": round(statistics.median(rtt), 1)}


def checksums(res: Reservation, pkg: bytes) -> dict:
    """esptool's on-chip MD5 of both slots and both front-end areas against the package."""
    image = oc.split_package(pkg)[1]
    split = core.bundle_at(image)
    app, fe = image[:split], image[split:]
    files = {"app.bin": app, "fe.bin": fe}
    with tempfile.TemporaryDirectory() as d:
        paths = []
        for n, b in files.items():
            p = os.path.join(d, n)
            open(p, "wb").write(b)
            paths.append(p)
        res.scp_to(paths)
    regions = [(hex(s), "app.bin") for s in SLOTS] + [
        (hex(a), "fe.bin") for a in sorted(core.AREAS.values())
    ]
    out = {}
    for addr, f in regions:
        p = res.ssh_serialized(
            f"{ESPTOOL} verify-flash {addr} {res.tmp}/{f}",
            capture=True,
            timeout=300,
        )
        text = (p.stdout or "") + (p.stderr or "")
        ok = p.returncode == 0 and "digest matched" in text
        out[f"{addr} {f}"] = "ok" if ok else f"FAIL rc={p.returncode} {text[-300:]}"
    return out


def run(args) -> int:
    os.makedirs(args.out, exist_ok=True)
    results: dict = {"visit": args.visit}
    why: list[str] = []
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        device=args.device,
        require_caps=["ethernet"],
    )
    res.acquire()
    hold = Hold(args.hold_min)
    log(f"[fs] {args.visit} on {res.unit}")

    def save() -> None:
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(results, f, indent=1)

    try:
        if args.visit == "sfdp":
            results["sfdp"] = sfdp_table(res)
            log(f"[sfdp] {json.dumps(results['sfdp'])}")
            if results["sfdp"].get("verdict") != "ok":
                why.append(f"sfdp: {results['sfdp'].get('verdict')}: do not flash the new image")
        elif args.restarts:
            boot = "" if args.no_flash else flash(res, args.bundle, args.monitor_seconds)
            m = SUSPEND_LINE.search(boot)
            results["boot_line"] = m.group(0) if m else ""
            log(f"[{args.visit}] {results['boot_line'] or 'no [flash] auto-suspend line'}")
            r = restart_run(res, args.restarts, hold.left_s() - 60, args.visit, args.out)
            results["restarts"] = r
            if args.no_flash and r.get("first_suspend"):
                results["boot_line"] = "[flash] auto-suspend" + r["first_suspend"]
            if args.expect_suspend and "auto-suspend on" not in results["boot_line"]:
                why.append(f"boot: {results['boot_line'] or 'no auto-suspend line'}")
            if r["hangs"] or r["tg1_wdt"] or r["other_rst"] or r["prev_died"] or r["suspend_off"]:
                why.append(
                    f"restarts: {len(r['hangs'])} hangs, {r['tg1_wdt']} TG1, other {r['other_rst']},"
                    f" died {r['prev_died'][:3]}, suspend off {r['suspend_off'][:5]}"
                )
        else:
            r = run_image(res, args, hold, args.bundle, open(args.ota, "rb").read())
            results.update(r)
            if args.expect_suspend and "auto-suspend on" not in r.get("boot_line", ""):
                why.append(f"boot: {r.get('boot_line', 'no auto-suspend line')}")
            if args.cuts and r.get("cuts", {}).get("in_erase", 0) < args.cuts:
                why.append(f"{r.get('cuts', {}).get('in_erase', 0)} resets inside an erase")
            bad = {k: v for k, v in r.get("checksums", {}).items() if v != "ok"}
            if bad:
                why.append(f"checksums {bad}")
    except Exception as e:  # noqa: BLE001
        why.append(f"{type(e).__name__}: {e}")
    finally:
        results["why"] = why
        save()
        res.release()
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write("\n".join(res.serial_logs.values()))
        log(
            f"RESULT p4_flash_stall visit={args.visit} verdict={'FAIL' if why else 'DONE'}"
            f" why={'; '.join(why) or '-'}"
        )
    return 1 if why else 0


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", "http://hitl-rig-4:8087"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "p4-flash-stall"))
    ap.add_argument("--device", default=None)
    ap.add_argument("--visit", required=True, help="a name for this visit; 'sfdp' = the read only")
    ap.add_argument("--bundle", help="the flash bundle the visit starts from")
    ap.add_argument("--ota", help="the update package (test-signed) it installs")
    ap.add_argument("--writers", action="store_true", help="the app's writers + an idle minute")
    ap.add_argument("--updates", type=int, default=0)
    ap.add_argument("--cuts", type=int, default=0, help="resets inside an erase to land")
    ap.add_argument("--checksums", action="store_true")
    ap.add_argument(
        "--restarts", type=int, default=0, help="software restarts (CLOCK RESTART) only"
    )
    ap.add_argument("--no-flash", action="store_true", help="restarts on the image already there")
    ap.add_argument("--expect-suspend", action="store_true", help="the boot line must say on")
    ap.add_argument("--hold-min", type=float, default=30.0)
    ap.add_argument("--update-s", type=float, default=150.0, help="one update + its boot")
    ap.add_argument("--cut-s", type=float, default=420.0, help="one update with its resets")
    ap.add_argument("--checksum-s", type=float, default=150.0)
    ap.add_argument("--monitor-seconds", type=float, default=60)
    ap.add_argument("--improv-timeout", type=float, default=90)
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/p4fs"))
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
