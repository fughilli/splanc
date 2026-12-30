"""HITL: the P4 keeps its C6 front end in per-slot areas above the partition table, and
updates across that change leave a working lamp (firmware/p4/frontend_area).

On one P4 board with its C6 (rig-4's esp32p4-c6 units):

  upgrade    USB-flash the older release (1.19.x, test-trusted build), provision it, name
             it and set 512+512 LEDs (see OLD); update it to this tree's package, resetting
             the P4 once near the end of the transfer. The new image boots, uses the front
             end from after the image (1.19.x wrote the whole payload into the slot), the
             C6 comes up, and the name and LED counts are kept. Then 1024+1024.
  area       update this tree's package onto itself (the other slot): the P4 is reset at
             three points while it writes the front end into that slot's area, resuming
             each time; it boots from the area with the C6 up. Perf reports taken between
             chunks: late frames while it writes the area are no worse than while it
             writes the slot (what an update does today).
  area 2     once more, into the first slot, reset after the last chunk and before the
             boot record is switched: both slots now hold the new layout.
  downgrade  back to 512+512, then update the older package back (over two new-layout
             slots): it boots, the C6 comes up on that image's front end, settings kept.
  late       this tree with a running effect, updated onto itself, perf reports between
             chunks only (no resets): the late-frame comparison on its own.
  noareas    USB-flash this tree with a partition table that has an entry at 0x800000: the
             P4 refuses the areas, and an update keeps the front end after the image in
             the slot (as 1.19.x did) and still brings the C6 up. Then the board gets the
             plain bundle back.

The reset is the P4's EN line (opening its CH343 port); the rigs have no power switch,
so the flash chip finishes the page it was programming. Within that, a cut lands at an
arbitrary point of the transfer.

    bazel run //pi/hitl/harness:p4_frontend_area -- --server http://hitl-rig-4:8087 \\
        --old-bundle fw-1.19.5-test.tar --old-ota fw-1.19.5-test.ota \\
        --new-bundle esp32p4_player_c6_flashbundle.tar --new-ota esp32p4_player_c6_ota_test.ota

Prints `RESULT p4_frontend_area verdict=PASS|FAIL why=...`.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import os
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time

import ota_core as oc
import p4_frontend_area_core as core
import serial_capture
from hitl_client import Reservation, ReserveError
from hitl_p4_big_lamp import RESTART_S, _hardware, lamp
from hitl_p4_eth_ddp import _configure
from hitl_p4_eth_runtime import flash, front_end_address
from p4_eth_ddp_core import Shape
from provision import HarnessError, dut_target, provision_dut

NAME = "fe-area-gate"


def live_serial(res: Reservation) -> str:
    """The reservation's serial capture so far, read in place: the capture keeps running
    (serial_capture.fetch_cmd would stop it, and every boot after would go unseen)."""
    d = res._serial_dir()
    cmd = f'for f in {d}/*.log; do echo "{serial_capture.FILE_MARK}${{f##*/}}"; cat "$f"; done'
    p = res.ssh(cmd, capture=True, timeout=60, _raw=True)
    return "\n".join(serial_capture.parse_fetch(p.stdout or "").values())


def since(res: Reservation, mark: int) -> tuple[str, int]:
    text = live_serial(res)
    return text[mark:], len(text)


def reset_p4(res: Reservation, seconds: float = 20) -> str:
    """Opening the CH343 port resets the P4 (RTS -> EN); its boot is printed."""
    p = res.ssh_serialized(
        f"hitl-monitor --seconds {seconds:g}", capture=True, timeout=seconds + 60
    )
    return (p.stdout or "") + (p.stderr or "")


async def _sock(url: str, seconds: float):
    import websockets

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    end = time.monotonic() + seconds
    while True:
        try:
            s = await websockets.connect(url, ssl=ctx, max_size=2**22, open_timeout=10)
            await s.send(oc.client(hello=oc.pb.Hello(client="fe_area_gate", app_version="1")))
            w = await _arm(s, "welcome", 15)
            return s, w
        except Exception as e:  # noqa: BLE001 - the P4 is booting: player_unavailable
            if time.monotonic() > end:
                raise HarnessError(f"no session within {seconds:g} s: {e}") from e
            await asyncio.sleep(3)


async def _arm(sock, want: str, timeout: float = 30.0):
    end = time.monotonic() + timeout
    while True:
        arm, msg = oc.server(await asyncio.wait_for(sock.recv(), max(0.01, end - time.monotonic())))
        if arm == want:
            return msg
        if arm == "error" and want != "welcome":
            raise oc.OtaError(msg.code or "error", msg.message)


def _perf_sample(r, offset: int, session: int, t: float) -> core.PerfSample:
    # BASIC fills the per-frame ticks; the report's own rollups stay 0.
    fc = [x.frame_cycles for x in r.ticks if x.frame_cycles]
    return core.PerfSample(
        offset,
        r.overruns,
        r.dropped_frames,
        max(fc, default=r.frame_cycles_max),
        sum(fc) // len(fc) if fc else r.frame_cycles_mean,
        session,
        t,
        fc,
    )


async def idle(url: str, seconds: float) -> list[core.PerfSample]:
    """Perf reports once a second for `seconds` with nothing being written: the baseline."""
    sock, _ = await _sock(url, RESTART_S)
    out: list[core.PerfSample] = []
    try:
        await sock.send(oc.client(set_perf=oc.pb.SetPerf(mode=1, interval_ms=0)))
        await _arm(sock, "perf_report")
        t0 = time.monotonic()
        while time.monotonic() - t0 < seconds:
            await asyncio.sleep(1.0)
            await sock.send(oc.client(get_perf_report=oc.pb.GetPerfReport()))
            out.append(_perf_sample(await _arm(sock, "perf_report"), -1, 0, time.monotonic() - t0))
    finally:
        await sock.close()
    return out


async def update(
    url: str, pkg: bytes, *, cuts: list[int], on_cut, perf: bool, downgrade: bool = False
) -> list[core.PerfSample]:
    """Streams `pkg`; at each offset in `cuts` (ascending) drops the session and calls
    `on_cut` (the reset), then resumes. Returns the perf samples taken between chunks."""
    manifest, image, m = oc.split_package(pkg)
    cuts = sorted(cuts)
    samples: list[core.PerfSample] = []
    session = -1
    while True:
        sock, _ = await _sock(url, RESTART_S)
        session += 1
        t0 = time.monotonic()
        try:
            if perf:
                await sock.send(oc.client(set_perf=oc.pb.SetPerf(mode=1, interval_ms=0)))
                await _arm(sock, "perf_report")
            await sock.send(
                oc.client(ota_begin=oc.pb.OtaBegin(manifest=manifest, allow_downgrade=downgrade))
            )
            st = await _arm(sock, "ota_status")
            if st.state == oc.FAILED:
                raise HarnessError(f"ota_begin refused: {st.error}")
            offset, chunk = st.offset, min(st.max_chunk or 4096, 4096)
            print(f"[ota] {'resumed at' if offset else 'from'} {offset} of {m.size}", flush=True)
            last_perf = 0.0
            cut = False
            while offset < m.size:
                if cuts and offset >= cuts[0]:
                    cuts.pop(0)
                    cut = True
                    break
                end = min(offset + chunk, m.size)
                await sock.send(
                    oc.client(ota_chunk=oc.pb.OtaChunk(offset=offset, data=image[offset:end]))
                )
                st = await _arm(sock, "ota_status")
                if st.state == oc.FAILED and st.error != "out_of_order":
                    raise HarnessError(f"chunk at {offset}: {st.error}")
                offset = st.offset
                if perf and time.monotonic() - last_perf >= 1.0:
                    last_perf = time.monotonic()
                    await sock.send(oc.client(get_perf_report=oc.pb.GetPerfReport()))
                    r = await _arm(sock, "perf_report")
                    samples.append(_perf_sample(r, offset, session, time.monotonic() - t0))
                    x = samples[-1]
                    print(
                        f"[perf] s{x.session} +{x.t:.0f}s at {x.offset} overruns {x.overruns}"
                        f" dropped {x.dropped} max {x.frame_max} mean {x.frame_mean}",
                        flush=True,
                    )
            if not cut and cuts and offset >= cuts[0]:
                cuts.pop(0)  # everything written, the boot record not yet switched
                cut = True
            if cut:
                await sock.close()
                print(f"[ota] reset at {offset}", flush=True)
                on_cut(offset)
                continue
            await sock.send(oc.client(ota_finish=oc.pb.OtaFinish()))
            st = await _arm(sock, "ota_status", 90)
            if st.state != oc.INSTALLED:
                raise HarnessError(f"ota_finish: {oc.pb.OtaStatus.State.Name(st.state)} {st.error}")
            print("[ota] installed", flush=True)
            return samples
        finally:
            await sock.close()


async def _name(url: str, name: str | None) -> str:
    """Sets the device name (if `name`), returns the one the welcome reports."""
    from fx_bench import _rpc
    from hitl_map_upload import _open_ws

    sock = await _open_ws(url, True, time.monotonic() + RESTART_S)
    try:
        if name:
            w = await _rpc(sock, {"type": "set_device_name", "name": name}, "welcome", timeout=20)
        else:
            w = await _rpc(sock, {"type": "hello", "client": "fe_area_gate"}, "welcome", timeout=20)
        return w.get("deviceName", "")
    finally:
        await sock.close()


# The older release runs at 512+512, not 1024+1024: 1.19.5 with Ethernet switched on
# (as _configure does) can't keep its C6 link at 1024+1024 after the resize reboot (the
# link's DMA buffers came after the LED buffers and Ethernet; "[link] out of memory",
# fixed by #1638/#1703 after 1.19.5), so the lamp answers nothing but "player
# unavailable". 512+512 is that image's boot size (no resize reboot).
OLD = Shape(512, 512, 0)
BIG = Shape(1024, 1024, 0)


def counts(s: Shape) -> tuple[int, int]:
    return (s.gpio0, s.gpio1)


def configure(url: str, shape: Shape) -> None:
    asyncio.run(_configure(url, shape))
    if (got := lamp(asyncio.run(_hardware(url, RESTART_S)))) is None or got.counts != counts(shape):
        raise HarnessError(f"not at {shape.gpio0}+{shape.gpio1}: {got}")


def settings_kept(url: str, shape: Shape) -> list[str]:
    why = []
    name = asyncio.run(_name(url, None))
    if name != NAME:
        why.append(f"device name {name!r}, not {NAME!r}")
    got = lamp(asyncio.run(_hardware(url, RESTART_S)))
    if got is None or got.counts != counts(shape):
        why.append(f"LED counts not kept ({shape.gpio0}+{shape.gpio1}): {got}")
    return why


def wait_boot(res: Reservation, mark: int, seconds: float = 150) -> str:
    """The serial log from `mark` once the P4 has rebooted and its C6 is up (or `seconds`)."""
    end = time.monotonic() + seconds
    text = ""
    while time.monotonic() < end:
        text, _ = since(res, mark)
        if core.C6_UP.search(text) and core.RUNNING.search(text):
            time.sleep(5)  # the lines that follow
            return since(res, mark)[0]
        time.sleep(5)
    return text


def no_areas_bundle(bundle: str, out_dir: str) -> str:
    """`bundle` with an extra table entry at 0x800000."""
    with tarfile.open(bundle) as t:
        files = {m.name: t.extractfile(m).read() for m in t.getmembers() if m.isfile()}
    man = json.loads(files["flash.json"])
    name = next(i["file"] for i in man["images"] if int(i["offset"], 16) == 0x8000)
    files[name] = core.table_with(files[name], "squatter", 0x800000, 0x10000)
    out = os.path.join(out_dir, "noareas_" + os.path.basename(bundle))
    with tarfile.open(out, "w") as t:
        for n in ["flash.json"] + [k for k in files if k != "flash.json"]:
            info = tarfile.TarInfo(n)
            info.size = len(files[n])
            t.addfile(info, io.BytesIO(files[n]))
    return out


def provision(res: Reservation, log: str, args) -> str:
    creds = res.wifi()
    if not creds:
        raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
    addr = front_end_address(res, log, args.monitor_seconds)
    redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
    return redirect


def scenario_chain(res: Reservation, args, old_pkg: bytes, new_pkg: bytes) -> list[str]:
    why: list[str] = []
    log = flash(res, args.old_bundle, args.monitor_seconds)
    host, port = dut_target(provision(res, log, args), "wss")
    with res.forward(host, port) as local:
        url = f"wss://localhost:{local}/ws"
        asyncio.run(_name(url, NAME))
        os.environ.setdefault("HITL_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb")
        configure(url, OLD)

        # upgrade: 1.19.x writes it all into its slot.
        _, mark = since(res, 0)
        n = len(oc.split_package(new_pkg)[1])
        # Perf on: the older release's restart after the reset, for comparison with this
        # tree's (late.resumed below).
        up = asyncio.run(
            update(url, new_pkg, cuts=[int(n * 0.9)], on_cut=lambda _o: reset_p4(res), perf=True)
        )
        print(
            f"[late] older release, after its reset: {core.late_by_phase(up, n).resumed}",
            flush=True,
        )
        boot = wait_boot(res, mark)
        why += [f"upgrade: {w}" for w in core.check_boot(boot, areas=True, from_slot=True)]
        why += [f"upgrade: {w}" for w in settings_kept(url, OLD)]
        # 1024+1024 with Ethernet and a running effect: the frames the late-frame check reads.
        configure(url, BIG)

        # area: this tree onto itself, reset three times inside the area's part.
        image = oc.split_package(new_pkg)[1]
        split = core.bundle_at(image)
        if split is None:
            raise HarnessError("the new package carries no front end after its image")
        cuts = [split + int((len(image) - split) * f) for f in (0.1, 0.5, 0.9)]
        _, mark = since(res, 0)
        samples = asyncio.run(
            update(url, new_pkg, cuts=cuts, on_cut=lambda _o: reset_p4(res), perf=True)
        )
        boot = wait_boot(res, mark)
        if not core.INTO_AREA.search(boot):
            why.append("area: the receiver never wrote the front end into an area")
        why += [f"area: {w}" for w in core.check_boot(boot, areas=True, from_slot=False)]
        why += [f"area: {w}" for w in settings_kept(url, BIG)]
        late = core.late_by_phase(samples, split)
        print(f"[late] slot {late.slot} area {late.area}", flush=True)
        print(f"[late] this tree, after its resets: {late.resumed}", flush=True)
        if v := core.late_verdict(late):
            why.append(f"area: {v}")

        # area again, into the other slot: both slots now hold the new layout. Reset once
        # after the last chunk, before ota_finish: the area is written, the boot record not
        # yet switched.
        _, mark = since(res, 0)
        asyncio.run(
            update(url, new_pkg, cuts=[len(image)], on_cut=lambda _o: reset_p4(res), perf=False)
        )
        boot = wait_boot(res, mark)
        if not core.INTO_AREA.search(boot):
            why.append("area 2: the receiver never wrote the front end into an area")
        why += [f"area 2: {w}" for w in core.check_boot(boot, areas=True, from_slot=False)]
        why += [f"area 2: {w}" for w in settings_kept(url, BIG)]

        # downgrade: the older package back, over two slots of the new layout (at the
        # older release's size, see OLD).
        configure(url, OLD)
        _, mark = since(res, 0)
        asyncio.run(update(url, old_pkg, cuts=[], on_cut=None, perf=False, downgrade=True))
        boot = wait_boot(res, mark)
        why += [f"downgrade: {w}" for w in core.check_old_boot(boot)]
        why += [f"downgrade: {w}" for w in settings_kept(url, OLD)]
    return why


def scenario_noareas(res: Reservation, args, new_pkg: bytes) -> list[str]:
    why: list[str] = []
    with tempfile.TemporaryDirectory() as d:
        log = flash(res, no_areas_bundle(args.new_bundle, d), args.monitor_seconds)
    if not core.AREAS_NOT_USABLE.search(log):
        why.append("noareas: the P4 did not refuse the areas at boot")
    host, port = dut_target(provision(res, log, args), "wss")
    with res.forward(host, port) as local:
        url = f"wss://localhost:{local}/ws"
        _, mark = since(res, 0)
        asyncio.run(update(url, new_pkg, cuts=[], on_cut=None, perf=False))
        boot = wait_boot(res, mark)
        if core.INTO_AREA.search(boot):
            why.append("noareas: the receiver wrote into an area")
        why += [f"noareas: {w}" for w in core.check_boot(boot, areas=False, from_slot=True)]
    flash(res, args.new_bundle, args.monitor_seconds)  # the board as it was
    return why


def scenario_late(res: Reservation, args, new_pkg: bytes) -> list[str]:
    """This tree at 1024+1024 with Ethernet and a running effect, updated onto itself twice
    (into each slot) with perf reports between chunks and no resets: late frames while the
    area is written against while the slot is (what an update does today). Two updates so
    each side has core.MIN_REPORTS reports; the verdict is core.late_mark."""
    log = flash(res, args.new_bundle, args.monitor_seconds)
    host, port = dut_target(provision(res, log, args), "wss")
    image = oc.split_package(new_pkg)[1]
    split = core.bundle_at(image)
    if split is None:
        raise HarnessError("the new package carries no front end after its image")
    samples: list[core.PerfSample] = []
    with res.forward(host, port) as local:
        url = f"wss://localhost:{local}/ws"
        os.environ.setdefault("HITL_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb")
        configure(url, BIG)
        time.sleep(20)  # the resize reboot's own work
        base = asyncio.run(idle(url, 90))
        for n in range(2):
            _, mark = since(res, 0)
            samples += asyncio.run(update(url, new_pkg, cuts=[], on_cut=None, perf=True))
            boot = wait_boot(res, mark)
            if not core.C6_UP.search(boot):
                raise HarnessError(f"update {n + 1}: the C6 never came up after it")
            time.sleep(20)  # the boot's own work, before the next update's reports
    late = core.late_by_phase(samples, split)
    for name, ph in (
        ("idle", core.frames(base)),
        ("slot", core.frames(late.slot_samples)),
        ("area", core.frames(late.area_samples)),
    ):
        print(f"[frames] {name}: {ph}", flush=True)
    print(
        f"[late] slot {late.slot} spread {late.slot.spread():.2f} counts {late.slot.counts}\n"
        f"[late] area {late.area} spread {late.area.spread():.2f} counts {late.area.counts}",
        flush=True,
    )
    v = core.late_mark(late)
    return [f"late: {v}"] if v else []


def run(args) -> int:
    old_pkg = open(args.old_ota, "rb").read()
    new_pkg = open(args.new_ota, "rb").read()
    why: list[str] = []
    board = args.device
    for name in args.scenarios.split(","):
        # Every scenario runs at 1024+1024 with Ethernet: only a board with the Ethernet
        # cap can hold that (and later scenarios stay on the board the first one got).
        res = Reservation(
            server=args.server,
            owner=args.owner,
            sku="esp32p4-c6",
            device=board,
            require_caps=["ethernet"],
        )
        try:
            res.acquire()
            board = board or res.unit or None
            print(f"[fe] {name} on {board}", flush=True)
            if name == "chain":
                why += scenario_chain(res, args, old_pkg, new_pkg)
            elif name == "noareas":
                why += scenario_noareas(res, args, new_pkg)
            elif name == "late":
                why += scenario_late(res, args, new_pkg)
            else:
                raise HarnessError(f"no scenario {name!r}")
        except (
            HarnessError,
            ReserveError,
            oc.OtaError,
            subprocess.CalledProcessError,
            RuntimeError,
            SystemExit,  # hitl_map_upload gives up on a lamp that never answers this way
        ) as e:
            why.append(f"{name}: {e}")
        finally:
            print(f"[fe] after {name}: {why or 'all checks passed'}", flush=True)
            res.release()
            if why:
                print(res.serial_tail(400), file=sys.stderr)
    print(
        f"RESULT p4_frontend_area verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}"
    )
    return 1 if why else 0


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", "http://hitl-rig-4:8087"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "p4-frontend-area"))
    ap.add_argument("--device", default=None)
    ap.add_argument("--old-bundle", required=True)
    ap.add_argument("--old-ota", required=True)
    ap.add_argument("--new-bundle", required=True)
    ap.add_argument("--new-ota", required=True)
    ap.add_argument("--scenarios", default="chain,noareas")
    ap.add_argument("--monitor-seconds", type=float, default=60)
    ap.add_argument("--improv-timeout", type=float, default=90)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
