"""Full map + mesh + driver at 580+580 LEDs on one C6: Bluetooth and drivers keep working (#2225).

The C6's heaviest everyday combination: 580+580 LEDs, a full map, an effect running, the
lamp a mesh member, and a touch driver. With the driver in the main heap (an order of
allocations changed on main), the BLE controller's 292/132 B DMA-capable requests failed
after every MESH ON, and a replacement driver was refused, which 1.19.5 accepted. No board
test combined these, so it reached main unnoticed. This one does, in a few minutes:

  setup     flash; join the rig AP; join a throwaway mesh (mesh_admin provision); the touch
            driver at the default LED count; then 580+580 (a restart), the full 1160-LED map,
            meshStorm and the driver again
  replace   a larger driver (the touch driver plus padding: a different program size), then
            the original: each accepted and running
  cycles    --cycles x (MESH OFF, MESH ON with one Bluetooth request while it starts)

Passes iff (mesh_driver_ram_core): every replacement accepted and running, every MESH ON ok,
every Bluetooth request answered, no `[heap] alloc FAILED` and no restart in the whole run,
frames in every cycle, `[drv] main heap:` lines only while the padded replacement is loaded
(the original belongs in low-power RAM, confirmed by the first report after it is back), and
every Bluetooth request answered within 30 s not counting the wait for the rig's adapter.
The pre-fix image fails in the first cycle (rig 4: failures within 7 s of every MESH ON).

    bazel run //pi/hitl/harness:mesh_driver_ram_netstack   # any rig with a free C6, as CI
    bazel run //pi/hitl/harness:mesh_driver_ram_netstack -- --server http://hitl-rig-4:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack

import hitl_led_timing as T
import mesh_driver_ram_core as core
from ble_lock_core import PROVISION_LOCK_WAIT_S, ssh_limit_s
from hitl_client import Reservation
from hitl_mesh_invite import Tool, admin_msg
from hitl_mesh_smoke import MeshDut, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_join_admin_core import admin_error
from server import proto_wire

_HERE = os.path.dirname(os.path.abspath(__file__))
HELLO = {"type": "hello", "client": "mesh_driver_ram", "app_version": "1"}
GET = {"type": "get_hardware_config"}
_BLE_MAC = re.compile(r"advertising\b.*?\bas\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")


def _log(msg: str) -> None:
    print(f"[mesh_driver_ram] {msg}", flush=True)


def compile_fx(fx_compile: str, src: str) -> bytes:
    with tempfile.TemporaryDirectory() as td:
        sp, op = os.path.join(td, "d.fx"), os.path.join(td, "d.fxb")
        with open(sp, "w") as f:
            f.write(src)
        subprocess.run([fx_compile, sp, op], check=True)
        with open(op, "rb") as f:
            return f.read()


def padded_driver(src: str, lines: int = 60) -> str:
    """The touch driver with `lines` dead statements in poll(): the same driver, a larger
    program (a replacement of a different size, which needs a new program block)."""
    pad = "".join(
        f"  if (uptime > {1000.5 + k:.1f}) {{ held = held * 0.{101 + k} + since_fire * 1.{101 + k}; }}\n"
        for k in range(lines)
    )
    i = src.rindex("}")  # the end of poll(), the program's last function
    return src[:i] + pad + src[i:]


def b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


class Lamp:
    def __init__(self, res: Reservation, bundle: str, out: str) -> None:
        self.res = res
        boot = _flash(res, bundle, "a")
        m = _BLE_MAC.search(boot)
        if not m:
            raise SystemExit("no BLE advertising address in the boot log")
        self.ble = m.group(1).lower()
        res.scp_to(
            [
                os.path.join(_HERE, x)
                for x in (
                    "mesh_serial_bridge.py",
                    "hitl_ble_player.py",
                    "hitl_improv.py",
                    "improv.py",
                )
            ]
        )
        self.d = MeshDut(res, "a", out)
        self.d.start(3600)

    def ble_ask(self, *msgs: dict) -> dict:
        """One phone-side exchange over Bluetooth: {ok, s, error}."""
        frames = ",".join(b64(proto_wire.encode_client(m)) for m in (HELLO,) + msgs)
        t0 = time.monotonic()
        p = self.res.ssh(
            f"PYTHONPATH={self.res.tmp} python3 {self.res.tmp}/hitl_ble_player.py exchange "
            f"--frames-b64 {frames} --timeout 60 --address {self.ble} "
            f"--lock-wait {PROVISION_LOCK_WAIT_S:g}",
            capture=True,
            timeout=ssh_limit_s(240, PROVISION_LOCK_WAIT_S),
        )
        try:
            r = json.loads((p.stdout or "").strip().splitlines()[-1])
        except (ValueError, IndexError):
            r = {"ok": False, "error": "no result: " + ((p.stderr or "") + (p.stdout or ""))[-300:]}
        out = {"ok": bool(r.get("ok")), "s": round(time.monotonic() - t0, 1)}
        # Where the time went, from the tool's log: the wait for the rig's shared adapter
        # (another run's turn), rescans before the lamp was seen, connect attempts, the reply.
        err = p.stderr or ""
        lk = re.search(r"adapter lock held \(waited ([0-9.]+)s\)", err)
        out["lock_s"] = float(lk.group(1)) if lk else None
        out["rescans"] = err.count("scanning again")
        out["connects"] = err.count("connected=")
        if r.get("rtts_ms"):
            out["rtt_ms"] = r["rtts_ms"]
        if not r.get("ok"):
            out["error"] = str(r.get("error"))[:200]
        return out

    def restart(self) -> int:
        m = self.d.mark()
        self.d.send("CLOCK RESTART")
        time.sleep(8)
        if not self.d.alive():
            self.d.proc = None
            self.d.start(3600)
        return m


async def _ws(url: str, *msgs, leds: int = 0, effect: bytes = b"", driver: bytes = b"") -> list:
    r = []
    async with await T._connect_ws(url, T._ssl_ctx(url), 60.0) as s:
        await T._rpc(s, HELLO, "welcome")
        for m, want in msgs:
            r.append(await T._rpc(s, m, want))
        if leds:
            await T._submit_map(s, leds)
        if effect:
            await T._rpc(
                s,
                {
                    "type": "submit_effect",
                    "effect_id": "__ram",
                    "fxb": b64(effect),
                    "activate": True,
                },
                "result_ready",
            )
        if driver:
            r.append(
                await T._rpc(
                    s,
                    {"type": "submit_driver", "fxb": b64(driver), "poll_interval_ms": 10},
                    "driver_state",
                )
            )
    return r


def submit_driver(url: str, fxb: bytes) -> dict:
    try:
        st = asyncio.run(_ws(url, driver=fxb))[-1]
        return {"ok": True, "running": bool(st.get("running"))}
    except (Exception, SystemExit) as e:  # an error reply raises in _rpc
        return {"ok": False, "error": str(e)[:200]}


def driver_running(url: str) -> bool:
    st = asyncio.run(_ws(url, ({"type": "get_driver_state"}, "driver_state")))[0]
    return bool(st.get("running"))


def run(args: argparse.Namespace) -> dict:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    fx_compile = _runfile(args.fx_compile)
    with open(_runfile(args.touch_driver)) as f:
        touch_src = f.read()
    drv = compile_fx(fx_compile, touch_src)
    drv_big = compile_fx(fx_compile, padded_driver(touch_src))
    with open(_runfile(args.effect), "rb") as f:
        storm = f.read()
    tool = Tool(_runfile(args.admin_tool))
    kb = lambda k: b64(bytes.fromhex(tool.new[k]))  # noqa: E731
    join = admin_msg(
        "provision", mesh_id=tool.mesh_id, site_secret=kb("site_secret"), admin_key=kb("admin_key")
    )
    result: dict = {"want_cycles": args.cycles, "leds": f"{args.leds}+{args.leds}"}
    with ExitStack() as st:
        res = Reservation(server=args.server, owner=args.owner, sku="esp32c6", device=args.unit)
        res.acquire()
        st.callback(res.release)
        result["unit"] = res.unit
        lamp = Lamp(res, _runfile(args.bundle), args.out)
        st.callback(lamp.d.close)
        d = lamp.d
        ssid, psk = res.wifi()

        def lease(m: int) -> str:
            return f"wss://localhost:{st.enter_context(res.forward(_wait_lease(d, m, 90), 443))}/ws"

        m = d.mark()
        d.send(f"PROV {ssid} {psk}", secret=True)
        url = lease(m)
        r = asyncio.run(_ws(url, (join, "mesh")))
        _log(f"mesh join: {admin_error(r[0])}")
        asyncio.run(_ws(url, driver=drv))  # the driver first, at the default count
        for ch in (0, 1):
            msg = {
                "type": "set_hardware_config",
                "channel": ch,
                "led_count": args.leds,
                "commit": True,
            }
            asyncio.run(_ws(url, (msg, "hardware_config_state")))
        time.sleep(5)
        m = lamp.restart()
        url = lease(m)
        on = d.wait_raw(r"\[mesh\] (ok|fail) on", 60, m)
        _log(f"after the restart at {args.leds}+{args.leds}: {on[:120]}")
        k0 = d.mark()  # everything from the full load on counts
        asyncio.run(_ws(url, leds=2 * args.leds, effect=storm, driver=drv))
        time.sleep(10)
        replace = {}
        kp = d.mark()  # the padded driver goes in: main-heap reports are allowed from here...
        for name, fxb in (("touch+padding", drv_big), ("touch", drv)):
            r = submit_driver(url, fxb)
            time.sleep(3)
            r["running_after"] = r["ok"] and driver_running(url)
            replace[name] = r
            _log(f"replace with {name}: {json.dumps(r)}")
        result["replace"] = replace
        ko = d.mark()  # ...until the original is confirmed running again: none from here on
        # The first periodic report (every 5 s) must show the original in low-power RAM.
        try:
            d.wait_raw(r"\[stack\] free", 15, ko)
            time.sleep(1)  # its `[drv] main heap:` line, if any, follows at once
        except TimeoutError:
            pass
        cycles = []
        for i in range(1, args.cycles + 1):
            m = d.mark()
            d.send("MESH OFF")
            d.wait_raw(r"\[mesh\] ok off", 20, m)
            time.sleep(8)
            m2 = d.mark()
            d.send("MESH ON")
            ble = lamp.ble_ask(GET)  # a phone while the mesh starts
            try:
                on = d.wait_raw(r"\[mesh\] (ok|fail) on", 45, m2)
            except TimeoutError:
                on = None
            time.sleep(15)
            row = core.cycle_row(i, d.since(m), on, ble)
            cycles.append(row)
            _log(f"cycle {json.dumps(row)}")
        result["cycles"] = cycles
        lines = d.since(k0)
        result["alloc_failed"] = core.alloc_failures(lines)
        result["restarts"] = core.restarts(lines)
        result["placement"] = core.driver_placement(
            lines[: kp - k0], lines[kp - k0 : ko - k0], lines[ko - k0 :]
        )
        hm = [
            int(g.group(1))
            for x in lines
            for g in [re.search(r"\[player-netstack\].* min=(\d+) ", x)]
            if g
        ]
        result["heap_min"] = hm[-1] if hm else None
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_driver_ram"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_driver_ram")
    )
    ap.add_argument("--leds", type=int, default=580, help="LEDs per channel (two channels)")
    ap.add_argument("--cycles", type=int, default=3)
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE_RUNFILE", ""))
    ap.add_argument("--admin-tool", default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", ""))
    ap.add_argument("--effect", default=os.environ.get("MESH_STORM_RUNFILE", ""))
    ap.add_argument("--fx-compile", default=os.environ.get("FX_COMPILE_RUNFILE", ""))
    ap.add_argument("--touch-driver", default=os.environ.get("TOUCH_DRIVER_RUNFILE", ""))
    args = ap.parse_args()
    r = run(args)
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(r, f, indent=1)
    for p in core.problems(r):
        _log(f"PROBLEM {p}")
    print(core.summary(r), flush=True)
    return 0 if core.verdict(r) == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
