"""mesh_ble_relay: a Bluetooth-only lamp gets every change, also when its parent hears another
member repeat the change first.

Three real C6s on one rig, one dev mesh:
  a        sends the changes (brightness), each twice, the first time as if another member had
           repeated it (`MESH CTL2`, dev image); never links
  b        a member on Wi-Fi: the only one that takes d's link
  d        Bluetooth-only (`MESH AIR off`, `MESH IP off`)

A member drops its repeat of a message when another repeats it first. While it is the only way
to a linked lamp it must not. With a fourth lamp as the other member, which of the two repeats
first depends on where they stand; here b hears a repeat before its own is due every time, which
its `duplicates` counter confirms. Changes are counted by each lamp's own `ctl_ok` counter, not
by log lines (the console drops some). Pure logic: mesh_ble_relay_core.

    bazel run -c opt //pi/hitl/harness:mesh_ble_relay -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import threading
import time
from contextlib import ExitStack

from hitl_mesh_apply_at_skew import TimeDut
from hitl_mesh_ble_proof import ble_line
from hitl_mesh_smoke import _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_ble_relay_core import problems
from mesh_smoke_core import formed, is_reset

_HERE = os.path.dirname(os.path.abspath(__file__))


def _log(msg: str) -> None:
    print(f"[ble_relay] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def ctl_ok(d) -> int | None:
    """How many relayed changes d says it applied (MESH INFO's `gw` line)."""
    for _ in range(4):
        m = d.mark()
        d.send("MESH INFO")
        try:
            return int(d.mesh("gw", m, 6.0)["ctl_ok"])
        except (TimeoutError, KeyError, ValueError):
            continue
    return None


def duplicates(d) -> int | None:
    """How many repeats of packets it already had d heard (MESH STATS' `meshst` line)."""
    for _ in range(4):
        m = d.mark()
        d.send("MESH STATS")
        try:
            return int(d.mesh("meshst", m, 6.0)["duplicates"])
        except (TimeoutError, KeyError, ValueError):
            continue
    return None


def run(args: argparse.Namespace) -> int:
    from mesh_gang import acquire_gang
    from server import proto_wire

    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    bundle = _runfile(args.bundle)
    shipped = [
        os.path.join(_HERE, f) for f in ("mesh_serial_bridge.py", "hitl_improv.py", "improv.py")
    ]
    rec: dict = {"units": {}, "why": []}
    why: list[str] = rec["why"]
    duts: list[TimeDut] = []
    with ExitStack() as stack:
        for i, r in enumerate(acquire_gang(stack, args.units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            dut = TimeDut(r, "abd"[i], args.out)
            stack.callback(dut.close)
            duts.append(dut)
        a, b, d = duts
        rec["units"] = {x.label: x.res._unit for x in duts}
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("rig serves no AP")
        failed: list[str] = []

        def flash(x: TimeDut) -> None:
            try:
                _flash(x.res, bundle, x.label)
            except SystemExit as e:
                failed.append(f"{x.label}: {e}")

        ts = [threading.Thread(target=flash, args=(x,)) for x in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        if failed:
            raise SystemExit(f"flash did not complete: {failed}")
        for x in duts:
            x.res.scp_to(shipped)
            x.proc = None
            x.start(args.bridge_seconds)
            m = x.mark()
            x.send(f"PROV {wifi[0]} {wifi[1]}", secret=True)
            x.ip = _wait_lease(x, m, args.lease_timeout)
            _log(f"{x.label} ({x.res._unit}) leased")
        start = {x.label: x.mark() for x in duts}

        mesh, site = secrets.randbits(31) | 1, secrets.token_hex(32)

        def key(x: TimeDut) -> None:
            x.alone()
            m = x.mark()
            x.send("MESH ON")
            x.mesh("ok", m, 10.0)
            # Off as shipped (ble_leg.rs LASTING_LINKS): a fresh mesh starts without them.
            x.cmd("MESH BLE lasting", "ok", 5.0)
            x.paths_on()
            if x is d:
                x.cmd("MESH AIR off", "ok", 5.0)
                x.cmd("MESH IP off", "ok", 5.0)
            m = x.mark()
            x.send(f"MESH KEY {mesh:08x} {site}", secret=True)
            x.mesh("ok", m, 5.0, mesh_id=f"{mesh:08x}")

        def mesh_off(x: TimeDut) -> None:
            m = x.mark()
            x.send("MESH OFF")
            try:
                x.mesh("ok", m, 10.0)
            except TimeoutError:
                pass

        with ExitStack() as ap:
            if not args.no_ap_lock:
                ap.enter_context(a.res.ap_lock("mesh_ble_relay"))
            for x in (a, b):
                key(x)
            ids = {}
            for x in (a, b):
                x.info3()
                ids[x.label] = x.node_id

            end = time.monotonic() + args.form_timeout
            while not (formed(a.nb(), [ids["b"]]) and formed(b.nb(), [ids["a"]])):
                if time.monotonic() > end:
                    raise SystemExit("bench: a and b never formed on Wi-Fi")
                time.sleep(0.5)
            a.cmd("MESH BLE off", "ok", 5.0)
            key(d)
            t0 = time.monotonic()
            while True:
                bl = ble_line(d)
                if bl.get("link") and bl.get("prove_ms", 0) > 0:
                    break
                if time.monotonic() - t0 > args.link_timeout:
                    break
                time.sleep(1.0)
            rec["link_s"] = round(time.monotonic() - t0, 1)
            rec["d_ble"] = bl
            if not (bl.get("link") and ble_line(b).get("link")):
                why.append("d never linked to b")
            else:
                time.sleep(2.0)
                before = {x.label: ctl_ok(x) for x in (b, d)}
                heard = duplicates(b)
                for k in range(args.changes):
                    msg = proto_wire.encode_client(
                        {"type": "set_brightness", "brightness": 0.2 + 0.01 * (k % 20)}
                    )
                    a.send(f"MESH CTL2 {msg.hex()}")
                    time.sleep(args.every_ms / 1000)
                time.sleep(2.0)
                after = {x.label: ctl_ok(x) for x in (b, d)}
                heard2 = duplicates(b)
                rec["applied"] = applied = {
                    k: None if before[k] is None or after[k] is None else after[k] - before[k]
                    for k in after
                }
                rec["repeats"] = rep = None if heard is None or heard2 is None else heard2 - heard
                rec["b_ble"] = ble_line(b)
                _log(f"of {args.changes} changes applied {applied}; b heard {rep} repeats")
                why += problems(args.changes, applied, rep)
            for x in duts:
                rs = [t for t in x.since(start[x.label]) if is_reset(t)]
                if rs:
                    why.append(f"{x.label}: reset {rs[:2]}")
        for x in duts:
            mesh_off(x)
    verdict = "PASS" if not why else "FAIL"
    rec["verdict"] = verdict
    with open(os.path.join(args.out, "results.json"), "w") as fh:
        json.dump(rec, fh, indent=1, default=str)
    _log(f"RESULT {verdict} {why}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_ble_relay"))
    ap.add_argument("--units", nargs=3, default=[None] * 3)
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument("--changes", type=int, default=60)
    ap.add_argument("--every-ms", type=int, default=250)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--link-timeout", type=float, default=60.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=900.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_ble_relay")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
