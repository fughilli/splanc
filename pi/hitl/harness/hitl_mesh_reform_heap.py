"""mesh_reform_heap: MESH ON on a fragmented heap after a BLE central freed the mesh's block.

One C6 in no mesh, wire-provisioned onto the rig's AP, a large effect loaded over wss. Each
cycle:

  pause    a BLE central connects (mesh_ble_hold.py, the rig's real BLE adapter) and a wss
           session arrives while it holds the link: a lamp that is only listening turns its
           mesh off and FREES the block (mesh_glue.h discovery_central; g_spare too; a central
           that only connects no longer pauses, mesh_disc_pause.h). Meanwhile a wss session
           loads the large effect again, then an app session opens and stays open (busy
           pings) until the lamp listens again: its TLS buffers sit in the hole the block
           left, the way a phone that provisioned over BLE and stays on wss leaves them
  resume   the central goes: discovery comes back if the heap has room (`[mesh] discovery:
           in no mesh`), else declines (`discovery: off (... largest free block N ...)`)
           and must retry by itself until it does; MESH ON only to restore a cycle that
           didn't (recorded as not resumed)
  off/on   the app session closed: MESH OFF / MESH ON a few times with a wss session between
           (the block kept in g_spare: these must never fail), then `MESH DISCOVER on`

Verdict: after the central goes, the lamp must listen for an open mesh again by itself
(discovery declines for want of room, then retries on a bounded backoff) within --resume-s,
with the app session still open, in every cycle. Before the retry (1.19.4 too) one decline
stopped discovery until a reboot: the lamp never showed up to be invited. Logged besides: the
largest free block at each resume and fresh MESH ON, and the margin to block + tick stack.
Run it on main and a change on the same board (--units) to compare. The effect keeps running;
the DUT's serial log is under --out; results.json.

    bazel run //pi/hitl/harness:mesh_reform_heap -- --server http://<rig>:8087 \\
        --units c6-70c6bc --out /tmp/mesh_reform_heap
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import threading
import time
from contextlib import ExitStack

from hitl_led_timing import _hold as _ws_hold
from hitl_mesh_smoke import MeshDut, _load_effect, _wait_lease
from hitl_mesh_spike import _ble_hold, _flash, _runfile
from mesh_smoke_core import is_reset
from provision import _BLE_MAC_RE, ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
_HEAP = re.compile(r"\[mesh\] heap (\w+) free=(\d+) min=(\d+) largest=(\d+)")
_FAIL = re.compile(r"\[mesh\] fail on: no (\d+)-byte block")
_OK_ON = re.compile(r"\[mesh\] ok on block=(\d+)( \(kept\))?")
_DOFF = re.compile(
    r"\[mesh\] discovery: off \(([^;]*); largest free block (\d+), free (\d+); needs (\d+)"
)
_DON = re.compile(r"\[mesh\] discovery: in no mesh \(([^)]*)\)")
_PAUSE = re.compile(r"\[mesh\] discovery: paused while a BLE central is connected \(free (\d+)\)")
TICK_STACK = 14 * 1024


def _log(msg: str) -> None:
    print(f"[mesh_reform_heap] {msg}", flush=True)


def needed_bytes(state_bytes: int) -> int:
    """The one allocation MESH ON makes: (ns_mesh_size rounded to 16) + the tick stack.
    ns_mesh_size = size_of Mesh (`state_bytes`) + its 8 B alignment on the C6."""
    return ((state_bytes + 8 + 15) & ~15) + TICK_STACK


def events(lines: list[str]) -> list[dict]:
    """The heap/on/off/discovery lines in order, parsed."""
    out: list[dict] = []
    for t in lines:
        if m := _HEAP.search(t):
            out.append({"heap": m.group(1), "free": int(m.group(2)), "largest": int(m.group(4))})
        elif m := _FAIL.search(t):
            out.append({"fail_on": int(m.group(1))})
        elif m := _OK_ON.search(t):
            out.append({"ok_on": int(m.group(1)), "kept": bool(m.group(2))})
        elif m := _DOFF.search(t):
            out.append(
                {
                    "discovery_off": m.group(1),
                    "largest": int(m.group(2)),
                    "free": int(m.group(3)),
                    "needs": int(m.group(4)),
                }
            )
        elif m := _DON.search(t):
            out.append({"discovery_on": m.group(1)})
        elif m := _PAUSE.search(t):
            out.append({"paused_free": int(m.group(1))})
    return out


def fresh_ons(ev: list[dict]) -> list[dict]:
    """Each MESH ON attempt: its `before_on` largest and outcome (`ok on` / `fail on`, the
    line right after; the `after_on` heap line follows the answer)."""
    res = []
    for i, e in enumerate(ev):
        if e.get("heap") != "before_on":
            continue
        nxt = next((x for x in ev[i + 1 : i + 4] if "ok_on" in x or "fail_on" in x), {})
        res.append(
            {
                "largest": e["largest"],
                "free": e["free"],
                "ok": "ok_on" in nxt,
                "kept": nxt.get("kept", False),
            }
        )
    return res


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    shipped = [
        os.path.join(_HERE, f)
        for f in ("mesh_serial_bridge.py", "mesh_ble_hold.py", "hitl_improv.py", "improv.py")
    ]
    from mesh_gang import acquire_gang

    results: dict = {"cycles": []}
    with ExitStack() as stack:
        (r,) = acquire_gang(stack, [args.unit], args.server, args.owner)
        _log(f"reserved {r._unit} ({r.id})")
        d = MeshDut(r, "a", args.out)
        stack.callback(d.close)
        wifi = r.wifi()
        if not wifi:
            raise SystemExit("the rig serves no AP")
        ssid, psk = wifi
        boot = _flash(r, bundle, "a")
        if not ble_advertising(boot):
            p = r.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
            boot = (p.stdout or "") + (p.stderr or "")
        m = _BLE_MAC_RE.search(boot)
        if not m:
            raise SystemExit("no BLE address in the boot log")
        ble = m.group(1).lower()
        with open(os.path.join(args.out, "flash.log"), "w") as f:
            f.write(boot)
        r.scp_to(shipped)
        d.start(args.bridge_seconds)

        def provision() -> str:
            m0 = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            ip = _wait_lease(d, m0, args.lease_timeout)
            port = stack.enter_context(r.forward(ip, 443))
            return f"wss://localhost:{port}/ws"

        url = provision()
        asyncio.run(_load_effect(url, fxb, args.leds))
        if not d.alive():  # resized its LED buffers: a reboot before anything else
            d.proc = None
            d.start(args.bridge_seconds)
            url = provision()
            asyncio.run(_load_effect(url, fxb, args.leds))
        time.sleep(3.0)
        setup_mark = d.mark()
        m0 = d.mark()
        d.send("MESH DISCOVER on")  # a fresh boot listens already (#721); this makes sure
        d.wait_raw(r"\[mesh\] discovery on", 10, m0)
        m0 = d.mark()
        d.send("MESH INFO")  # needs the mesh on (listening)
        state_bytes = int(
            re.search(
                r"state_bytes=(\d+)", d.wait_raw(r"\[mesh\] info .*state_bytes=", 10, m0)
            ).group(1)
        )
        need = needed_bytes(state_bytes)
        results.update(unit=r._unit, ble=ble, state_bytes=state_bytes, needed=need)
        _log(f"state_bytes={state_bytes}: MESH ON needs one {need}-byte block")

        valid = 0
        c = 0
        while valid < args.cycles and c < 3 * args.cycles:
            c += 1
            cyc: dict = {"cycle": c}
            start = d.mark()
            out: list = []
            th = threading.Thread(target=_ble_hold, args=(r, ble, args.hold_s, out))
            th.start()
            # The central only connects (no Improv write): discovery pauses when the wss
            # session below arrives while it is connected (mesh_disc_pause.h), not at the
            # connect. Wait for the link, then let the session trigger the pause.
            try:
                d.wait_raw(r"\[ble\] link state=7 connected=1", 90, start)
            except TimeoutError:
                pass
            # Held: a wss session loads the large effect again, then the app's session stays
            # open (busy pings) across the central going and the fresh MESH ON: its TLS
            # buffers, allocated while the block is freed, sit in the hole (the field case:
            # the phone provisions over BLE, then stays connected over wss).
            for _ in range(args.sessions):
                try:
                    asyncio.run(_load_effect(url, fxb, args.leds))
                except Exception as e:  # noqa: BLE001 — recorded; the heap is what's measured
                    cyc.setdefault("session_errors", []).append(f"{type(e).__name__}: {e}")
            try:
                d.wait_raw(r"discovery: paused while a BLE central", 30, start)
                cyc["paused"] = True
            except TimeoutError:
                cyc["paused"] = False
            stop = threading.Event()
            stats: dict = {}

            def app_session() -> None:
                try:
                    asyncio.run(_ws_hold(url, "busy", stop, stats))
                except Exception as e:  # noqa: BLE001
                    stats["error"] = f"{type(e).__name__}: {e}"

            ws = threading.Thread(target=app_session, daemon=True)
            ws.start()
            t_end = time.monotonic() + 20.0
            while not stats.get("connected") and "error" not in stats and time.monotonic() < t_end:
                time.sleep(0.2)
            cyc["app_session_open_while_held"] = bool(stats.get("connected")) and th.is_alive()
            th.join()
            cyc["ble_hold"] = out[-1] if out else ""
            time.sleep(3.0)  # the central gone: discovery resumes (or declines) on the next pass
            # The central may flap (bleak's connect retries: pause, resume, pause): what counts
            # is the resume after its last disconnect, with the app session still open.
            ev = events(d.since(start))
            last = max((i for i, e in enumerate(ev) if "paused_free" in e), default=None)
            # The lamp must listen again by itself (a decline retries, bounded backoff), with
            # the app session still open: no MESH ON from here. Waits up to --resume-s.
            t_off = time.monotonic()
            resumed = False
            while last is not None and time.monotonic() - t_off < args.resume_s:
                after = events(d.since(start))[last + 1 :]
                if any("discovery_on" in e for e in after):
                    resumed = True
                    break
                time.sleep(1.0)
            cyc["resumed"] = resumed
            cyc["resume_s"] = round(time.monotonic() - t_off, 1) if resumed else None
            after = events(d.since(start))[last + 1 :] if last is not None else []
            cyc["declined"] = next((e for e in after if "discovery_off" in e), None)
            ons = fresh_ons(after)
            cyc["fresh_on"] = ons[0] if ons else None
            if not resumed:  # put it back for the next cycle (recorded as not resumed)
                m1 = d.mark()
                d.send("MESH ON")
                try:
                    d.wait_raw(r"\[mesh\] (ok on|fail on)", 15, m1)
                except TimeoutError:
                    pass
            stop.set()
            ws.join(30)
            cyc["app_session"] = {
                k: v for k, v in stats.items() if k in ("connected", "pings", "error")
            }
            time.sleep(2.0)
            for k in range(args.offon):
                m1 = d.mark()
                d.send("MESH OFF")
                try:
                    d.wait_raw(r"\[mesh\] (ok|off)", 10, m1)
                except TimeoutError:
                    pass
                try:
                    asyncio.run(_load_effect(url, fxb, args.leds))
                except Exception as e:  # noqa: BLE001
                    cyc.setdefault("session_errors", []).append(f"{type(e).__name__}: {e}")
                m1 = d.mark()
                d.send("MESH ON")
                try:
                    d.wait_raw(r"\[mesh\] (ok on|fail on)", 15, m1)
                except TimeoutError:
                    pass
            m1 = d.mark()
            d.send("MESH DISCOVER on")
            try:
                d.wait_raw(r"\[mesh\] discovery on", 10, m1)
            except TimeoutError:
                pass
            ev = events(d.since(start))
            cyc["events"] = ev
            # After the resume: MESH OFF keeps the block (g_spare), so these ONs reuse it.
            ends = max((i for i, e in enumerate(ev) if e.get("heap") == "after_off"), default=0)
            cyc["spare_ons"] = [o for o in fresh_ons(ev[ends:])] if args.offon else []
            # A cycle counts when the central paused discovery while the app session was open:
            # not on a fresh ON (a lamp that never listens again, the bug, has none).
            cyc["valid"] = bool(cyc["paused"] and cyc["app_session_open_while_held"])
            valid += cyc["valid"]
            results["cycles"].append(cyc)
            fo, dc = cyc["fresh_on"], cyc["declined"]
            seen_dc = (
                f" (discovery saw largest {dc['largest']}: {dc['largest'] - need:+d})" if dc else ""
            )
            _log(
                f"cycle {c}: valid={cyc['valid']} resumed={cyc['resumed']} in {cyc['resume_s']} s "
                f"declined={dc} fresh_on={fo} "
                f"margin={(fo['largest'] - need) if fo else None}{seen_dc}"
            )
        resets = [t for t in d.since(setup_mark) if is_reset(t)]
        results["resets"] = resets[:5]

    vc = [c for c in results["cycles"] if c.get("valid")]
    fresh = [c["fresh_on"] for c in vc if c.get("fresh_on")]
    seen = [c["fresh_on"]["largest"] for c in vc if c.get("fresh_on")] + [
        c["declined"]["largest"] for c in vc if c.get("declined")
    ]
    spare = [o for c in results["cycles"] for o in c.get("spare_ons", []) if o["kept"]]
    results["valid_cycles"] = len(vc)
    results["min_largest_at_resume"] = min(seen, default=None)
    if results["min_largest_at_resume"] is not None:
        results["min_margin"] = results["min_largest_at_resume"] - results["needed"]
    # The field failure: after the central goes the lamp never listens again (one decline
    # stopped discovery until a reboot). It must resume by itself within --resume-s.
    results["not_resumed"] = sum(1 for c in vc if not c.get("resumed"))
    results["resume_s_max"] = max((c["resume_s"] for c in vc if c.get("resumed")), default=None)
    results["resume_short"] = sum(
        1 for c in vc if c.get("declined") and c["declined"]["largest"] < results["needed"]
    )
    results["fresh_failed"] = sum(1 for f in fresh if not f["ok"])
    results["spare_failed"] = sum(1 for o in spare if not o["ok"])
    problems = []
    if results["not_resumed"]:
        problems.append(
            f"{results['not_resumed']} of {len(vc)} cycles: not listening again "
            f"{args.resume_s:.0f} s after the central went"
        )
    if results["fresh_failed"]:
        problems.append(f"{results['fresh_failed']} of {len(fresh)} fresh MESH ON failed")
    if results["spare_failed"]:
        problems.append(f"{results['spare_failed']} MESH ON with the kept block failed")
    if not vc:
        problems.append(
            "no valid cycle (the app session never opened while the central held the link)"
        )
    if results.get("resets"):
        problems.append(f"the DUT reset: {results['resets'][0]}")
    results["verdict"] = "FAIL" if problems else "PASS"
    results["problems"] = problems
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(results, f, indent=1)
    _log(
        f"RESULT {results['verdict']} needed={results['needed']} "
        f"min_largest_at_resume={results['min_largest_at_resume']} "
        f"min_margin={results.get('min_margin')} valid={len(vc)} not_resumed={results['not_resumed']} "
        f"resume_s_max={results['resume_s_max']} {problems}"
    )
    return 0 if not problems else 1


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument(
        "--units",
        nargs=1,
        dest="unit_list",
        default=None,
        help="the C6 unit (same board for A/B runs)",
    )
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/heavySession.fxb"),
    )
    ap.add_argument("--leds", type=int, default=300)
    ap.add_argument("--cycles", type=int, default=4)
    ap.add_argument(
        "--sessions", type=int, default=1, help="wss effect loads while the central holds the link"
    )
    ap.add_argument("--offon", type=int, default=3, help="MESH OFF/ON pairs per cycle (kept block)")
    ap.add_argument("--hold-s", type=float, default=60.0)
    ap.add_argument(
        "--resume-s", type=float, default=150.0, help="how long the lamp may take to listen again"
    )
    ap.add_argument("--bridge-seconds", type=float, default=3600)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_reform_heap")
    )
    args = ap.parse_args()
    args.unit = args.unit_list[0] if args.unit_list else None
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
