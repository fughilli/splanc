#!/usr/bin/env python3
"""Sensor-core HP-cost bench (docs/design/lp-core.md §2): what the IMU path costs
the C6's one HP core while an effect renders, natively and through the driver VM.

No HITL DUT has an IMU, so the image under test is the netstack player built with
`--per_file_copt=firmware/player_app/sensor_bus.cpp@-DLM_SENSOR_SIM`: a fake
MPU-6050 register file on a fake bus whose transactions BLOCK for a 400 kHz bus's
time (the CPU stays free, like the interrupt-driven i2c_master). Run it once on
that image and once on the plain image (the no-sensor baseline):

  1. reserve -> flash --erase-fs -> provision -> wss (as the other harnesses),
  2. a 300-LED plasma (the fx_perf_bench trig-heavy effect) renders,
  3. `native`: 8 s, then --windows FULL perf windows (frame cycles min/mean/max, overruns,
     dropped frames, fps, heap) + get_sensors (fusion cycles, samples, rate),
  4. `driver`: submit_driver(mpu6050.fx, feed_imu, 10 ms) -> the driver task polls
     the IMU (its own task + bus lock); 8 s, perf windows + get_driver_state,
  5. release; the DUT serial log's `[sensor-sim]` lines give the sensor task's
     own CPU per poll (bus waits excluded) and its share of the core.

  bazel run //pi/hitl/harness:sensor_cost_bench -- --bundle <tar> --label sim --out /tmp/sim.json
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import ssl
import subprocess
import sys
import tempfile
import time

import hitl_ws


def _log(msg: str) -> None:
    print(msg, flush=True)


def _rlocation(rloc: str) -> str | None:
    try:
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(rloc)
    except Exception:
        return None
    return path if path and os.path.exists(path) else None


def compile_file(fx_compile: str, path: str) -> bytes:
    with tempfile.TemporaryDirectory() as d:
        op = os.path.join(d, "e.fxb")
        subprocess.run([fx_compile, path, op], check=True)
        with open(op, "rb") as f:
            return f.read()


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def line_map(n: int) -> dict:
    leds = [{"id": i, "xyz": [i / max(1, n - 1), 0.3, 0.1]} for i in range(n)]
    return {"type": "submit_map", "map": {"map_id": "__sensorcost", "led_count": n, "leds": leds}}


def perf_summary(r: dict) -> dict:
    g = lambda *ks: next((r.get(k) for k in ks if r.get(k) is not None), 0)  # noqa: E731
    return {
        "fps": g("currentFps", "current_fps"),
        "frame_min": g("frameCyclesMin", "frame_cycles_min"),
        "frame_mean": g("frameCyclesMean", "frame_cycles_mean"),
        "frame_max": g("frameCyclesMax", "frame_cycles_max"),
        "budget": g("budgetCycles", "budget_cycles"),
        "overruns": g("overruns"),
        "dropped": g("droppedFrames", "dropped_frames"),
        "heap_free": g("heapFree", "heap_free"),
        "heap_min_free": g("heapMinFree", "heap_min_free"),
    }


SIM_RE = re.compile(
    r"\[sensor-sim\] task polls=(\d+) cpu/poll mean=(\d+) min=(\d+) busy=([\d.]+)% \| xfers=(\d+) "
    r"bus-wait/xfer=(\d+)(?: cyc \| drv polls=(\d+) cpu/poll=(\d+) busy=([\d.]+)%)?"
)


def parse_sim(serial: str) -> list[dict]:
    out = []
    for m in SIM_RE.finditer(serial):
        out.append(
            {
                "polls": int(m[1]),
                "cpu_mean": int(m[2]),
                "cpu_min": int(m[3]),
                "busy_pct": float(m[4]),
                "xfers": int(m[5]),
                "wait_per_xfer": int(m[6]),
                # The driver task's polls (driver phase), fake bus waits excluded.
                "drv_polls": int(m[7] or 0),
                "drv_cpu_mean": int(m[8] or 0),
                "drv_busy_pct": float(m[9] or 0.0),
            }
        )
    return out


class Conn:
    def __init__(self, sock):
        from server import proto_wire

        self.pw = proto_wire
        self.sock = sock

    async def drain(self, quiet: float = 0.3) -> None:
        while True:
            try:
                await asyncio.wait_for(self.sock.recv(), quiet)
            except asyncio.TimeoutError:
                return

    async def call(
        self, flat: dict, expect: str | None, timeout: float = hitl_ws.RPC_TIMEOUT
    ) -> dict:
        await self.sock.send(self.pw.encode_client(flat))
        t_end = time.monotonic() + timeout
        while True:
            raw = await asyncio.wait_for(self.sock.recv(), max(0.1, t_end - time.monotonic()))
            msg = self.pw.decode_server(raw)
            if expect is None or msg.get("type") in (expect, "error"):
                return msg

    async def submit_chunked(self, flat: dict, kind: str) -> dict:
        """A big message (the 300-LED map) as upload_chunk windows: the heapless
        netstack can't take it as one TLS record (fx_bench._submit_map)."""
        from map_upload_core import window_plan

        frame = self.pw.encode_client(flat)
        windows = window_plan(len(frame), 1024)
        if len(windows) <= 1:
            return await self.call(flat, "result_ready")
        r: dict = {}
        for seq, off, end, last in windows:
            chunk = {
                "type": "upload_chunk",
                "upload_id": 1,
                "seq": seq,
                "last": last,
                "kind": kind,
                "payload": _b64(frame[off:end]),
            }
            r = await self.call(chunk, "result_ready" if last else "chunk_ack")
        return r

    async def perf(self, seconds: float) -> dict:
        await self.call({"type": "set_perf", "mode": "FULL", "interval_ms": 0}, "perf_report")
        await asyncio.sleep(seconds)
        await self.drain()
        r = await self.call({"type": "get_perf_report"}, "perf_report")
        await self.call({"type": "set_perf", "mode": "OFF"}, "perf_report")
        await self.drain()
        return perf_summary(r)


async def phases(
    url: str,
    fx: dict,
    leds: int,
    settle: float,
    window: float,
    windows: int,
    interval_ms: int = 10,
    also: tuple = (),
) -> dict:
    from hitl_led_capture import _connect_ws

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    c = Conn(await _connect_ws(url, ctx, settle_s=hitl_ws.CONNECT_SETTLE))
    out: dict = {}
    try:
        w = await c.call({"type": "hello", "client": "sensorcost", "app_version": "1"}, "welcome")
        out["fw"] = w.get("fwVersion")
        _log("[sensorcost] hello ok; map + effect")
        await c.submit_chunked(line_map(leds), "MAP")
        await c.call({"type": "set_led_count", "led_count": leds}, "led_count_state")
        r = await c.call(
            {
                "type": "submit_effect",
                "effect_id": "__plasma",
                "fxb": _b64(fx["plasma"]),
                "activate": True,
            },
            "result_ready",
        )
        out["effect"] = r.get("type")
        _log(f"[sensorcost] effect: {r.get('type')}; settling {settle} s")
        await asyncio.sleep(settle)
        out["native"] = {"perf": [await c.perf(window) for _ in range(windows)]}
        out["native"]["sensors"] = await c.call({"type": "get_sensors"}, "sensor_state")
        _log(f"[sensorcost] native: {json.dumps(out['native'])}")
        r = await c.call(
            {
                "type": "submit_driver",
                "fxb": _b64(fx["driver"]),
                "poll_interval_ms": interval_ms,
                "feed_imu": True,
            },
            "driver_state",
        )
        out["driver_submit"] = r
        await asyncio.sleep(settle)
        out["driver"] = {"perf": [await c.perf(window) for _ in range(windows)]}
        out["driver"]["state"] = await c.call({"type": "get_driver_state"}, "driver_state")
        out["driver"]["sensors"] = await c.call({"type": "get_sensors"}, "sensor_state")
        _log(f"[sensorcost] driver: {json.dumps(out['driver'])}")
        # More driver configurations in the same session (same flash, same unit):
        # each submit replaces the running driver.
        out["also"] = []
        for name, fxb, iv in also:
            await c.call(
                {
                    "type": "submit_driver",
                    "fxb": _b64(fxb),
                    "poll_interval_ms": iv,
                    "feed_imu": True,
                },
                "driver_state",
            )
            await asyncio.sleep(settle)
            ph = {"driver": name, "interval_ms": iv}
            ph["perf"] = [await c.perf(window) for _ in range(windows)]
            ph["state"] = await c.call({"type": "get_driver_state"}, "driver_state")
            ph["sensors"] = await c.call({"type": "get_sensors"}, "sensor_state")
            _log(f"[sensorcost] also: {json.dumps(ph)}")
            out["also"].append(ph)
        await c.call({"type": "remove_driver"}, "driver_state")
        # Native again: the reference at the end of the session too.
        await asyncio.sleep(settle)
        out["native_after"] = {"perf": [await c.perf(window) for _ in range(windows)]}
    finally:
        try:
            await asyncio.wait_for(c.sock.close(), 10)
        except Exception:  # noqa: BLE001
            pass
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--label", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "agent-c6lp"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--leds", type=int, default=300)
    ap.add_argument("--settle", type=float, default=8.0)
    ap.add_argument("--window", type=float, default=4.0)
    ap.add_argument("--windows", type=int, default=5, help="perf windows per phase")
    ap.add_argument(
        "--fx-compile", default=_rlocation("_main/fx_compiler/fx_compile") or "fx_compile"
    )
    ap.add_argument(
        "--plasma",
        default=_rlocation("_main/firmware/fx_perf_bench/effects/plasma.fx")
        or "firmware/fx_perf_bench/effects/plasma.fx",
    )
    ap.add_argument(
        "--interval-ms",
        type=int,
        default=10,
        help="driver poll interval (mpu6050_fifo.fx: 20 ms, 2 FIFO samples per poll)",
    )
    ap.add_argument(
        "--driver",
        default=_rlocation("_main/firmware/sensor/drivers/mpu6050.fx")
        or "firmware/sensor/drivers/mpu6050.fx",
    )
    ap.add_argument(
        "--also",
        action="append",
        default=[],
        metavar="DRIVER.fx@MS",
        help="another driver phase in the same session (repeatable), e.g. old.fx@10",
    )
    args = ap.parse_args()
    fx = {
        "plasma": compile_file(args.fx_compile, args.plasma),
        "driver": compile_file(args.fx_compile, args.driver),
    }
    also = []
    for spec in args.also:
        path, _, ms = spec.rpartition("@")
        also.append((os.path.basename(path), compile_file(args.fx_compile, path), int(ms)))

    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, provision_dut, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[sensorcost] FAIL: no DUT ({e})")
        return 1
    result: dict = {"label": args.label, "leds": args.leds}
    rc = 0
    try:
        ssid, pw = r.wifi() or (None, None)
        result["unit"] = getattr(r, "_unit", None)
        r.scp_to([args.bundle])
        fp = r.ssh_serialized(
            f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
            capture=True,
            timeout=240,
        )
        result["flash_rc"] = fp.returncode
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            _log(f"[sensorcost] wired provisioning failed ({e}); ImprovBLE")
            redirect = provision_dut(r, ssid, pw, 90)
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            result.update(
                asyncio.run(
                    phases(
                        f"wss://localhost:{lp}/ws",
                        fx,
                        args.leds,
                        args.settle,
                        args.window,
                        args.windows,
                        args.interval_ms,
                        tuple(also),
                    )
                )
            )
    except Exception as e:  # noqa: BLE001
        _log(f"[sensorcost] FAIL {type(e).__name__}: {e}")
        result["error"] = f"{type(e).__name__}: {e}"
        rc = 1
    finally:
        r.release()
        serial = r.serial_tail(4000)
        result["sim"] = parse_sim(serial)
        with open(args.out, "w") as f:
            json.dump(result, f, indent=1, default=str)
        with open(args.out + ".serial", "w") as f:
            f.write(serial)
        _log(f"[sensorcost] wrote {args.out} (+ .serial); sim lines: {len(result['sim'])}")
    return rc


if __name__ == "__main__":
    sys.exit(main())
