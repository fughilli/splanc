"""HITL: a phone gets into every lamp of a mesh without a router, over Bluetooth.

A lamp has one Bluetooth connection. Without a router it is the only way in, so lamps must not
hold it among themselves (splanc_mesh::ble_leg::LASTING_LINKS). Two C6, neither on a router
(MESH CAMP on), that don't hear each other on Wi-Fi (b: MESH AIR off): the situation in which
lamps used to link to each other for good.

  join       both join the rig's access point once (the rig checks that), then leave it
  one_key    a and b in one mesh; after 60 s, `--tries` times per lamp the rig's Bluetooth
             adapter, as the phone, scans, connects and gets an answer
  other_key  the same mesh number, but b holds another secret (a lamp that missed a key change)
  control    lasting links switched on by console: after a phone's visit the lamps link, and
             from then on the phone stays out

Pass: every try of one_key and other_key in within 30 s, no link between lamps, the control as
described, no restart. Pure logic: mesh_phone_in_core.

    bazel run //pi/hitl/harness:mesh_phone_in -- --server http://<rig>:8087
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import sys
import threading
import time
from contextlib import ExitStack

from hitl_mesh_apply_at_skew import TimeDut
from hitl_mesh_smoke import _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_ble_proof_core import ble_address
from mesh_phone_in_core import case_problems, control_problems, links, tries
from mesh_smoke_core import is_reset
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
VISITS = 6  # rounds (a visit to each lamp) the control waits for the link
SETTLE_S = 60.0  # well past ble_leg.rs ORPHAN_US (30 s): from then on a lamp wanted a link


def _log(msg: str) -> None:
    print(f"[phone_in] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def run(args: argparse.Namespace) -> int:
    from mesh_gang import acquire_gang
    from server import proto_wire

    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    bundle = _runfile(args.bundle)
    hello = base64.b64encode(
        proto_wire.encode_client({"type": "hello", "client": "mesh_phone_in", "app_version": "1"})
    ).decode("ascii")
    shipped = [
        os.path.join(_HERE, f)
        for f in (
            "mesh_serial_bridge.py",
            "hitl_improv.py",
            "improv.py",
            "mesh_ble_hold.py",
            "mesh_phone_client.py",
        )
    ]
    rec: dict = {"cases": {}, "why": []}
    why: list[str] = rec["why"]
    duts: list[TimeDut] = []
    with ExitStack() as stack:
        for i, r in enumerate(acquire_gang(stack, args.units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, "ab"[i], args.out)
            stack.callback(d.close)
            duts.append(d)
        a, b = duts
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("rig serves no AP")
        boot: dict[str, str] = {}

        def flash(d: TimeDut) -> None:
            boot[d.label] = _flash(d.res, bundle, d.label)

        ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        addr: dict[str, str] = {}
        for d in duts:
            if d.label not in boot:
                raise SystemExit(f"{d.label}: flash did not complete")
            addr[d.label] = ble_address(boot[d.label])
            if not ble_advertising(boot[d.label]):
                p = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                if not ble_advertising((p.stdout or "") + (p.stderr or "")):
                    raise SystemExit(f"{d.label}: app never came up after flash")
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)
        for d in duts:
            m = d.mark()
            d.send(f"PROV {wifi[0]} {wifi[1]}", secret=True)
            _wait_lease(d, m, 90.0)
            _log(f"{d.label} ({d.res._unit}) joined the rig's access point once")
        rec["units"] = {d.label: d.res._unit for d in duts}
        start = {d.label: d.mark() for d in duts}
        mesh_id = secrets.randbits(31) | 1

        def mesh(d: TimeDut, site: str, lasting: bool) -> None:
            m = d.mark()
            d.send("MESH OFF")
            try:
                d.mesh("ok", m, 10.0)
            except TimeoutError:
                pass  # it was off
            d.alone()
            m = d.mark()
            d.send("MESH ON")
            d.mesh("ok", m, 10.0)
            if lasting:
                d.cmd("MESH BLE lasting", "ok", 5.0)
            d.paths_on()
            if d is b:
                d.cmd("MESH AIR off", "ok", 5.0)
                d.cmd("MESH IP off", "ok", 5.0)
            m = d.mark()
            d.send(f"MESH KEY {mesh_id:08x} {site}", secret=True)
            d.mesh("ok", m, 5.0, mesh_id=f"{mesh_id:08x}")
            d.cmd("MESH CAMP on", "camp", 5.0)

        def phone(n: int, limit_s: float) -> list[dict]:
            cmd = (
                f"cd {a.res.tmp} && python3 -u mesh_phone_client.py --addresses "
                f"{addr['a']},{addr['b']} --tries {n} --limit-s {limit_s:.0f} "
                f"--seed {args.seed} --hello-b64 {hello}"
            )
            p = a.res.ssh(cmd, capture=True, timeout=2 * n * (limit_s + 60) + 60)
            return tries(p.stdout or "")

        def case(name: str, sites: tuple[str, str], n: int, lasting: bool) -> None:
            m0 = {d.label: d.mark() for d in duts}
            for d, site in zip(duts, sites):
                mesh(d, site, lasting)
            time.sleep(SETTLE_S)
            # Both search for a partner, and a lamp that searches is none (stack.rs `ble_parent`).
            # After a phone's visit it pauses for 3 s (JOIN_LISTEN_US), and then the other links
            # to it: so the control lets the phone visit until they are linked.
            for _ in range(VISITS if lasting else 0):
                if all(links(d.since(m0[d.label])) for d in duts):
                    break
                phone(1, args.limit_s)
                time.sleep(4.0)
            before = {d.label: links(d.since(m0[d.label])) for d in duts}
            _log(f"{name}: links between lamps {before}; the phone tries {n} times per lamp")
            got = phone(n, args.limit_s)
            after = {d.label: links(d.since(m0[d.label])) for d in duts}
            bad = (
                control_problems(got, before) if lasting else case_problems(name, got, 2 * n, after)
            )
            rec["cases"][name] = {"links": after, "tries": got, "problems": bad}
            why.extend(bad)
            _log(f"{name}: {[(t['ok'], t['s']) for t in got]} {'; '.join(bad) or 'ok'}")

        with ExitStack() as ap:
            if not args.no_ap_lock:
                ap.enter_context(a.res.ap_lock("mesh_phone_in"))
            one, two = secrets.token_hex(32), secrets.token_hex(32)
            case("one_key", (one, one), args.tries, False)
            case("other_key", (one, two), args.tries, False)
            if not args.no_control:
                case("control", (one, one), 1, True)
        for d in duts:
            resets = [t for t in d.since(start[d.label]) if is_reset(t)]
            if resets:
                why.append(f"{d.label} restarted: {resets[:2]}")
            try:
                d.cmd("MESH CAMP off", "camp", 5.0)
                d.send("MESH LEAVE")
            except Exception as e:  # noqa: BLE001
                _log(f"{d.label}: cleanup {e!r}")
    rec["verdict"] = "FAIL" if why else "PASS"
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(rec, f, indent=1)
    print(f"mesh_phone_in {rec['verdict']} {why}")
    return 1 if why else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_phone_in"))
    ap.add_argument("--units", nargs=2, default=[None, None])
    ap.add_argument("--bundle", default=os.environ.get("MESH_BUNDLE_RUNFILE"))
    ap.add_argument("--tries", type=int, default=5, help="per lamp and case")
    ap.add_argument("--limit-s", type=float, default=30.0)
    ap.add_argument("--seed", type=int, default=secrets.randbits(16))
    ap.add_argument("--bridge-seconds", type=float, default=2400.0)
    ap.add_argument("--no-control", action="store_true")
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_phone_in")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
