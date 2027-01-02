"""Device-clock soak: hold 1-3 C6 DUTs on the rig AP, rendering an effect with the mesh on
and mesh traffic flowing, for --soak-seconds, and count every backwards step of the device
clock (esp_timer / millis()).

Each DUT runs the meshdev image. The firmware's own checks report on the serial console:

  [mono] ...            the systimer guard's counters on the [net] cadence (checks,
                        repairs per counter, the largest step undone)
  [clock] millis() stepped ...   the render loop saw millis() run backwards (must be 0)

The full console of every DUT is saved under --out (serial-<label>-<unit>.log) with
results.json. With --inject-every N, every N s each DUT is told `CLOCK DAMAGE 0 <bit>` (the field
fault, injected); every injection must come back as a repair. Exit 0 iff no DUT's
millis() ever stepped back (and every injection was repaired).

    bazel run //pi/hitl/harness:clock_soak -- --units c6-711f48 c6-711130 \\
        --soak-seconds 7200 --out /tmp/clock_soak
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import secrets
import sys
import threading
import time
from contextlib import ExitStack

from hitl_client import Reservation
from hitl_mesh_smoke import LABELS, MeshDut, _load_effect, _start_bridge, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
# The bit from which CLOCK DAMAGE clears the esp_timer counter, cycled: the field fault
# (26: -84 x 2^24 ticks at 90 s), a mid-bits one (18) and a deep one (30).
INJECT_BITS = (26, 18, 30)
STEP_RE = re.compile(r"\[clock\] millis\(\) stepped (-?\d+) ms")
DAMAGE_RE = re.compile(r"\[mono\] damage unit=0 bit=\d+ ([0-9a-f]+)->([0-9a-f]+)")
KV_RE = re.compile(r"(\w+)=(-?\d+)")


def _log(msg: str) -> None:
    print(f"[clock_soak] {msg}", flush=True)


def summarize(lines: list[str]) -> dict:
    """Per-DUT verdict inputs from its console lines."""
    steps = [int(m.group(1)) for t in lines if (m := STEP_RE.search(t))]
    mono: dict[str, int] = {}
    events = []
    boots = 0
    damaged = 0
    for t in lines:
        if (m := DAMAGE_RE.search(t)) and m.group(1) != m.group(2):
            damaged += 1
        if "[mono] checks=" in t:
            mono = {k: int(v) for k, v in KV_RE.findall(t[t.find("[mono] ") :])}
        if "[mono] REPAIR" in t or "[cw] EVENT" in t:
            events.append(t.strip())
        if "rst:0x" in t:
            boots += 1
    return {"steps": steps, "mono": mono, "events": events, "boots": boots, "damaged": damaged}


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    shipped = [os.path.join(_HERE, "mesh_serial_bridge.py")]
    record: dict = {"args": dict(vars(args)), "units": {}}
    duts: list[MeshDut] = []
    with ExitStack() as stack:
        units = args.units or [None] * args.duts
        for i, unit in enumerate(units):
            r = Reservation(server=args.server, owner=args.owner, device=unit, sku="esp32c6")
            stack.enter_context(r)
            _log(f"reserved {r._unit} ({r.id})")
            d = MeshDut(r, LABELS[i], args.out)
            stack.callback(d.close)
            duts.append(d)
        wifi = duts[0].res.wifi()
        if not wifi:
            raise SystemExit("[clock_soak] the rig serves no AP")
        ssid, psk = wifi
        bridge_s = args.soak_seconds + 900
        boot: dict[str, str] = {}
        ts = [
            threading.Thread(
                target=lambda d=d: boot.__setitem__(d.label, _flash(d.res, bundle, d.label))
            )
            for d in duts
        ]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        for d in duts:
            text = boot.get(d.label, "")
            with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                f.write(text)
            if not ble_advertising(text):
                p = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                if not ble_advertising((p.stdout or "") + (p.stderr or "")):
                    raise SystemExit(f"[clock_soak] {d.label}: app never came up")
            d.res.scp_to(shipped)
            _start_bridge(d, bridge_s)
        for d in duts:
            m = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            d.ip = _wait_lease(d, m, args.lease_timeout)
            _log(f"{d.label} ({d.res._unit}) leased {d.ip}")
        for d in duts:
            with d.res.forward(d.ip, 443) as port:
                asyncio.run(_load_effect(f"wss://localhost:{port}/ws", fxb, args.leds))
            if not d.alive():
                m0 = d.mark()
                _start_bridge(d, bridge_s)
                d.send(f"PROV {ssid} {psk}", secret=True)
                d.ip = _wait_lease(d, m0, args.lease_timeout)
        record["units"] = {d.label: {"unit": d.res._unit, "ip": d.ip} for d in duts}
        if not args.no_mesh:
            mesh_id = f"{secrets.randbits(31) | 1:08x}"
            site = secrets.token_hex(32)
            for d in duts:
                d.alone()
                m = d.mark()
                d.send("MESH ON")
                d.mesh("ok", m, 10.0)
                d.send(f"MESH KEY {mesh_id} {site}", secret=True)
                d.mesh("ok", m, 5.0, mesh_id=mesh_id)
                d.paths_on()
        for d in duts:
            for c in args.console:
                d.send(c)
        t0 = time.monotonic()
        tag = 100
        k = 0
        injected = 0
        last_inject = time.monotonic()
        while time.monotonic() - t0 < args.soak_seconds:
            if not args.no_mesh:
                tag += 1
                s = duts[k % len(duts)]
                k += 1
                try:
                    s.test(
                        tag=tag,
                        n=args.frames,
                        iv=args.interval_us,
                        dst="all",
                        port=18,
                        len=args.length,
                    )
                except Exception as e:  # noqa: BLE001 — traffic is load, not the verdict
                    _log(f"traffic from {s.label}: {e!r}")
            for d in duts:
                if not d.alive():
                    _log(f"{d.label}: bridge died; restarting")
                    _start_bridge(d, bridge_s)
            if args.inject_every and time.monotonic() - last_inject >= args.inject_every:
                last_inject = time.monotonic()
                bit = INJECT_BITS[injected % len(INJECT_BITS)]
                injected += 1
                for d in duts:
                    d.send(f"CLOCK DAMAGE 0 {bit}")
            time.sleep(args.period)
            el = int(time.monotonic() - t0)
            if el // 600 != (el - int(args.period)) // 600:
                _log(
                    f"{el}s: " + json.dumps({d.label: summarize(d.since(0))["mono"] for d in duts})
                )
        res = {}
        ok = True
        for d in duts:
            s = summarize(d.since(0))
            res[d.label] = {"unit": d.res._unit, **s}
            if s["steps"]:
                ok = False
            # Every injected fault that changed the counter must have been repaired.
            if s["mono"].get("fixed0", 0) < s["damaged"]:
                ok = False
        record["injected"] = injected
        record["results"] = res
        record["soak_seconds"] = args.soak_seconds
        record["pass"] = ok
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1)
        _log(json.dumps(res, indent=1))
        _log("PASS" if ok else "FAIL: millis() stepped back")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "clock_soak"))
    ap.add_argument("--units", nargs="+", default=None, help="1-3 C6 unit names")
    ap.add_argument("--duts", type=int, default=3)
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb"),
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--soak-seconds", type=float, default=3600.0)
    ap.add_argument("--period", type=float, default=10.0, help="seconds between traffic bursts")
    ap.add_argument("--frames", type=int, default=200)
    ap.add_argument("--interval-us", type=int, default=20000)
    ap.add_argument("--length", type=int, default=100, help="mesh test frame bytes (<= 200)")
    ap.add_argument(
        "--console",
        action="append",
        default=[],
        help="console line sent to every DUT before the soak (e.g. 'MESH RATE b 0')",
    )
    ap.add_argument("--no-mesh", action="store_true")
    ap.add_argument(
        "--inject-every",
        type=float,
        default=0.0,
        help="seconds between injected esp_timer faults (CLOCK DAMAGE; 0 = none)",
    )
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/clock_soak")
    )
    args = ap.parse_args()
    if args.units:
        args.duts = len(args.units)
    if not 1 <= args.duts <= 3:
        ap.error("1-3 DUTs")
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
