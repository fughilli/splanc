"""HITL measurement (ctrldrop C13): how long a littlefs write holds the C6's loopTask.

loopTask services the netstack (RX ring, TCP, wss) and the mesh. A flash write done on it
(fx.pb on an effect change, fx_sel.pb once the controls go quiet) is a loop gap of the
write's whole duration. This drives an app-style 60 Hz slider drag over wss on one DUT and,
while it runs, the writes the control link causes:

1. setup: erase-fs flash, wire-provision, a 60-LED map, an effect running;
2. drag_only: the drag alone (the baseline loop gaps, no writes);
3. writes: cycles of an effect change (submit_effect activate: /lfs/fx.pb) and a commit burst
   (3 x set_uniforms commit=true), the drag paused briefly so the coalesced fx_sel.pb save
   lands, then the drag again.

It reports the firmware's 5 s `[net] ... loop_gap_max=` windows of each phase, the `[fs]
wrote` lines in them, the drag's reply RTTs, and `[late]` frames. Not a gate: an A/B tool.

    bazel run //pi/hitl/harness:flash_loopgap_netstack -- --out /tmp/x
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import time

import hitl_ws
from hitl_effect_store import _b64, _rlocation, compile_src, connect, line_map

FX_A = """uniform float speed : 0.0 .. 4.0 = 1.0;
void update() {}
vec3 shade(Led led) {
  float p = fract(led.pos.x * 3.0 + time * speed);
  return vec3(p, 0.3, 1.0 - p);
}
"""
FX_B = """uniform float speed : 0.0 .. 4.0 = 1.0;
void update() {}
vec3 shade(Led led) {
  float p = fract(led.pos.x * 2.0 - time * speed);
  return vec3(0.2, p, 1.0 - p);
}
"""

_NET = re.compile(r"\[net\] t=(\d+) .*?loop_gap_max=(\d+)us")
_FS = re.compile(r"\[fs\] wrote (\S+) (\d+) B us=(\d+)(.*)")
_LATE = re.compile(r"\[late\]")
_KV = re.compile(r"(\w+)=(\d+)(?:/(\d+))?")
# The serial capture stamps each line with the rig's UTC wall clock.
_TS = re.compile(r"^(\d\d):(\d\d):(\d\d\.\d+)Z ")


def _log(msg: str) -> None:
    print(msg, flush=True)


class Link:
    """One wss connection: a reader owns recv(); calls wait on the replies it collects."""

    def __init__(self, c):
        self.c = c
        self.replies: list[tuple[float, dict]] = []
        self.task = asyncio.create_task(self._read())
        self.cv = asyncio.Condition()

    async def _read(self) -> None:
        while True:
            raw = await self.c.sock.recv()
            m = self.c.pw.decode_server(raw)
            async with self.cv:
                self.replies.append((time.monotonic(), m))
                self.cv.notify_all()

    async def send(self, flat: dict) -> None:
        await self.c.sock.send(self.c.pw.encode_client(flat))

    async def call(self, flat: dict, expect: str, timeout: float = hitl_ws.RPC_TIMEOUT) -> dict:
        start = len(self.replies)
        await self.send(flat)
        t_end = time.monotonic() + timeout
        seen = start
        while True:
            async with self.cv:
                while seen >= len(self.replies):
                    left = t_end - time.monotonic()
                    if left <= 0:
                        raise TimeoutError(f"no {expect} reply")
                    await asyncio.wait_for(self.cv.wait(), left)
                while seen < len(self.replies):
                    m = self.replies[seen][1]
                    seen += 1
                    if m.get("type") in (expect, "error"):
                        return m


async def drag(link: Link, on: asyncio.Event, stop: asyncio.Event, stats: dict) -> None:
    """The app's live sender: set_uniforms (commit=false) every 1/60 s while `on`, up to two in
    flight, each released by its playback_state reply or after 100 ms. RTTs per send."""
    inflight: list[float] = []
    seen = len(link.replies)
    seq = 0
    while not stop.is_set():
        now = time.monotonic()
        while seen < len(link.replies):
            t, m = link.replies[seen]
            seen += 1
            if m.get("type") == "playback_state" and inflight:
                stats["rtt"].append((t, (t - inflight.pop(0)) * 1000))
        inflight = [t0 for t0 in inflight if now - t0 < 0.1]
        if on.is_set() and len(inflight) < 2:
            seq += 1
            v = 0.5 + 2.0 * (seq % 60) / 59
            await link.send(
                {"type": "set_uniforms", "values": [{"slot": 0, "value": [v]}], "commit": False}
            )
            inflight.append(now)
            stats["sent"] += 1
        await asyncio.sleep(max(0.0, 1 / 60 - (time.monotonic() - now)))


async def drive(url: str, fx: dict[str, bytes], leds: int, cycles: int, marks: list) -> dict:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    link = Link(c)
    stats: dict = {"rtt": [], "sent": 0}
    on, stop = asyncio.Event(), asyncio.Event()

    def mark(name: str) -> None:
        marks.append((name, time.time()))
        _log(f"[flg] {name} at {time.time():.2f}")

    try:
        await link.call({"type": "hello", "client": "flash_loopgap", "app_version": "1"}, "welcome")
        await link.call(line_map(leds), "result_ready")
        await link.call({"type": "set_led_count", "led_count": leds}, "led_count_state")
        mark("anchor_fx")  # the fx.pb write this causes anchors device time
        await link.call(
            {
                "type": "submit_effect",
                "effect_id": "__flgA",
                "fxb": _b64(fx["A"]),
                "activate": True,
            },
            "result_ready",
        )
        await asyncio.sleep(8.0)
        dt = asyncio.create_task(drag(link, on, stop, stats))
        mark("drag_only")
        on.set()
        await asyncio.sleep(25.0)
        mark("writes")
        for i in range(cycles):
            key = "B" if i % 2 == 0 else "A"
            await asyncio.sleep(1.0)
            mark(f"fx{i}")
            await link.send(
                {
                    "type": "submit_effect",
                    "effect_id": f"__flg{key}",
                    "fxb": _b64(fx[key]),
                    "activate": True,
                }
            )
            await asyncio.sleep(2.0)
            mark(f"commit{i}")
            for v in (1.0, 1.5, 2.0):
                await link.send(
                    {"type": "set_uniforms", "values": [{"slot": 0, "value": [v]}], "commit": True}
                )
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.5)
            on.clear()  # the performer lets go: the coalesced fx_sel save lands ~1.5 s later
            await asyncio.sleep(1.6)
            on.set()  # ...and grabs again while it writes
            await asyncio.sleep(4.8)
        mark("end")
        on.clear()
        stop.set()
        await dt
        await asyncio.sleep(6.0)  # the last [net] window
    finally:
        link.task.cancel()
        await c.close()
    return stats


def _stamp(line: str, day0: float) -> float | None:
    """The capture's UTC time of day on `line`, as epoch seconds on the day starting at day0."""
    m = _TS.match(line)
    if not m:
        return None
    return day0 + int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def parse(text: str, day0: float = 0.0) -> tuple[list[dict], list[dict], int]:
    """([net] windows with the [fs] writes logged since the previous one, writes, late lines).
    A window's `at` is its line's capture time (epoch s, on the UTC day starting at day0)."""
    windows: list[dict] = []
    writes: list[dict] = []
    cur: list[dict] = []
    late = 0
    for line in text.splitlines():
        if _LATE.search(line):
            late += 1
        m = _FS.search(line)
        if m:
            w = {"path": m.group(1), "bytes": int(m.group(2)), "us": int(m.group(3))}
            for k, a, b in _KV.findall(m.group(4)):
                w[k] = int(a) if not b else [int(a), int(b)]
            writes.append(w)
            cur.append(w)
            continue
        m = _NET.search(line)
        if m:
            windows.append(
                {
                    "t": int(m.group(1)),
                    "at": _stamp(line, day0),
                    "gap_us": int(m.group(2)),
                    "writes": cur,
                }
            )
            cur = []
    return windows, writes, late


def run(args) -> int:
    fx = {"A": compile_src(args.fx_compile, FX_A), "B": compile_src(args.fx_compile, FX_B)}
    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[flg] FAIL: no DUT ({e})")
        return 1
    marks: list = []
    stats: dict = {}
    bench = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("flg", r)
        if args.bundle:
            r.scp_to([args.bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "flg", f"flash failed rc={fp.returncode}", (fp.stdout or "") + (fp.stderr or "")
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("flg", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            stats = asyncio.run(
                drive(f"wss://localhost:{lp}/ws", fx, args.leds, args.cycles, marks)
            )
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"[flg] driver: {bench}")
    finally:
        r.release()
    text = "\n".join(r.serial_logs.values())
    t0 = marks[0][1] if marks else time.time()
    day0 = t0 - t0 % 86400  # the UTC day the run started on (a run never spans midnight)
    windows, writes, late = parse(text, day0)

    def phase_of(at: float | None) -> str:
        """The drive phase a window closed in (5 s windows: the last mark before its line)."""
        if at is None:
            return "?"
        name = "pre"
        for n, t in marks:
            if t <= at:
                name = n
        return name

    for w in windows:
        p = phase_of(w["at"])
        w["phase"] = (
            "drag_only"
            if p == "drag_only"
            else ("writes" if p.startswith(("fx", "commit", "writes")) else p)
        )
    summary: dict = {}
    for ph in ("drag_only", "writes"):
        ws = [w for w in windows if w["phase"] == ph]
        with_w = [w["gap_us"] for w in ws if w["writes"]]
        without = [w["gap_us"] for w in ws if not w["writes"]]
        summary[ph] = {
            "windows": len(ws),
            "gap_max_us_with_writes": max(with_w, default=None),
            "gap_max_us_without_writes": max(without, default=None),
            "gaps_with_writes": sorted(with_w),
            "gaps_without_writes": sorted(without),
        }
    rtts = sorted(x for _, x in stats.get("rtt", []))
    summary["drag"] = {
        "sent": stats.get("sent"),
        "replies": len(rtts),
        "rtt_p50_ms": rtts[len(rtts) // 2] if rtts else None,
        "rtt_p99_ms": rtts[int(len(rtts) * 0.99)] if rtts else None,
        "rtt_max_ms": rtts[-1] if rtts else None,
    }
    summary["late_lines"] = late
    summary["bench_error"] = bench
    hot = [w for w in writes if w["path"] in ("/lfs/fx.pb", "/lfs/fx_sel.pb")]
    summary["writes_fx"] = [(w["path"], w["bytes"], w["us"]) for w in hot]
    _log("[flg] " + json.dumps(summary, indent=1))
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(
                {"summary": summary, "windows": windows, "writes": writes, "marks": marks},
                f,
                indent=1,
            )
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    return 0 if not bench else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "flash-loopgap"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument(
        "--bundle",
        default=_rlocation(
            os.environ.get(
                "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
            )
        ),
    )
    ap.add_argument("--no-bundle", dest="bundle", action="store_const", const=None)
    ap.add_argument(
        "--fx-compile", default=_rlocation("_main/fx_compiler/fx_compile") or "fx_compile"
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--cycles", type=int, default=8)
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
