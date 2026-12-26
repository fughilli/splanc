"""ap_drop on hardware (#1793): a lamp keeps its Wi-Fi link through a deauth / disassoc
damaged on the air, and still drops it on a genuine one, as fast as before.

Two C6 players on one rig (`:esp32c6_netstack_meshdev`, every console through the
non-resetting bridge; the DUT serial logs are saved under --out and named on FAIL). Setup:
hitl_mesh_clock_schedule.setup_pair (flash, wire-provision onto the rig AP, an effect). DUT a
is the lamp under test, b the helper: its dev console's `WIFI SPOOF` sends a deauth /
disassoc to a's MAC as if from the AP (A2 = A3 = the BSSID), unicast:

  damaged   --damaged-n of each kind with a reserved reason code, as a frame damaged on the
            air reads (alternately 0, CI 51180468887's false disconnect from a QoS Null, and
            0x1a40, a beacon's TSF bits): a logs them ignored, keeps its link (no "WiFi
            DEAUTH/DISASSOC" line) and the app's wss session on it answers
  genuine   one deauth (reason 7), then one disassoc (reason 8), defined reasons: to a it is the
            AP's. a drops the link within ap_drop_core.GATE_ACT_MS of b's send (rig clock,
            both consoles on one rig) and is back (4-way complete) within GATE_REJOIN_S

Unicast only: a group-addressed spoof would reach every lamp on the rig's AP, other tests'
too. The broadcast case (the same reason rule) is host-tested (ap_drop_test). The target
is a's own MAC, read from a's console in this reservation, and the firmware sends only to a
lamp it hears in its own mesh (this run's key): never another test's lamp or anyone else's
device. The command exists only in the dev image (release_strings_test).

    bazel run -c opt //pi/hitl/harness:ap_drop -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import time
from contextlib import ExitStack

import ap_drop_core as core
from hitl_mesh_clock_schedule import Conn, Skip, setup_pair


def _log(msg: str) -> None:
    print(f"[ap_drop] {msg}", flush=True)


def _lines(d, i0: int) -> list[tuple[int, str]]:
    with d.cv:
        return [(x.host_us, x.text) for x in d.stamped[i0:]]


def _n(d) -> int:
    with d.cv:
        return len(d.stamped)


def _mac(d) -> str:
    m = d.mark()
    d.send("WIFI MAC")
    line = d.wait_raw(r"\[wifi\] mac [0-9a-f:]{17}", 8.0, m)
    return re.search(r"mac ([0-9a-f:]{17})", line).group(1)


DAMAGED_REASONS = (0, 0x1A40)


def _spoof(h, kind: str, mac: str, reason: int) -> bool:
    """One spoofed frame the lamp ACKed (the helper retries on the air; up to 3 commands)."""
    for _ in range(3):
        line = _spoof_once(h, kind, mac, reason)
        if "submit=1" in line and "acked=0" not in line:
            return True
        _log(f"helper: not delivered ({line.strip()}); again")
    return False


def _spoof_once(h, kind: str, mac: str, reason: int) -> str:
    m = h.mark()
    h.send(f"WIFI SPOOF {kind} {mac} {reason}")
    line = h.wait_raw(r"\[wifi\] console: (spoofed|SPOOF)", 5.0, m)
    if "refused" in line:
        _log(f"helper refused: {line.strip()}")
    return line


async def damaged_phase(t, h, mac: str, kind: str, args) -> core.Phase:
    p = core.Phase(kind, True)
    c = await Conn.open(t.url)
    try:
        it, ih = _n(t), _n(h)
        for i in range(args.damaged_n):
            reason = DAMAGED_REASONS[i % len(DAMAGED_REASONS)]
            p.sent += await asyncio.to_thread(_spoof, h, kind, mac, reason)
            await asyncio.sleep(args.gap_s)
        await asyncio.sleep(2.0)
        try:
            await c.call(
                {"type": "hello", "client": "ap_drop", "app_version": "1"}, "welcome", timeout=8.0
            )
            p.wss_alive = True
        except Exception as e:  # noqa: BLE001 — a closed or silent session is the finding
            _log(f"damaged {kind}: the session did not answer: {type(e).__name__}: {e}")
            p.wss_alive = False
        p.target, p.helper = _lines(t, it), _lines(h, ih)
    finally:
        try:
            await c.close()
        except Exception:  # noqa: BLE001
            pass
    return p


def genuine_phase(t, h, mac: str, kind: str, reason: int, args) -> core.Phase:
    p = core.Phase(kind, False)
    it, ih, m = _n(t), _n(h), t.mark()
    p.sent = int(_spoof(h, kind, mac, reason))
    try:
        t.wait_raw(r"\*\*\* WiFi (DEAUTH|DISASSOC)", 5.0, m)
        t.wait_raw(r"4-WAY COMPLETE", core.GATE_REJOIN_S + 5.0, m)
    except TimeoutError as e:
        _log(f"genuine {kind}: {e}")
    time.sleep(args.settle_s)  # the lease, before the next phase
    p.target, p.helper = _lines(t, it), _lines(h, ih)
    return p


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    args.units = args.units or [None, None]
    record: dict = {"test": "ap_drop", "args": dict(vars(args)), "units": {}}
    duts: list = []
    phases: list[core.Phase] = []
    verdict, why = "FAIL", ["no verdict"]
    try:
        with ExitStack() as stack:
            setup_pair(args, stack, record, duts)
            t, h = duts[0], duts[1]
            mac = _mac(t)
            record["target_mac"] = mac
            _log(f"lamp {t.label} ({t.res._unit}) at {mac}; helper {h.label} ({h.res._unit})")
            for kind in ("deauth", "disassoc"):
                phases.append(asyncio.run(damaged_phase(t, h, mac, kind, args)))
                _log(json.dumps(core.summary(phases[-1])))
            for kind, reason in (("deauth", 7), ("disassoc", 8)):
                phases.append(genuine_phase(t, h, mac, kind, reason, args))
                _log(json.dumps(core.summary(phases[-1])))
            verdict, why = core.verdict(phases)
    except Skip as e:
        verdict, why = "FAIL", [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 — a driver failure after setup is a FAIL
        verdict, why = "FAIL", [f"driver: {type(e).__name__}: {e}"]
    record.update({"phases": [core.summary(p) for p in phases], "verdict": verdict, "why": why})
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    _log(f"RESULT {verdict} {why}")
    if verdict == "FAIL":
        for d in duts:
            _log(f"DUT serial log ({d.label}, {d.res._unit}): {d.log.name}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "ap_drop"))
    ap.add_argument("--units", nargs="+", default=None, help="the lamp's unit, then the helper's")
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
    ap.add_argument("--damaged-n", type=int, default=10, help="damaged frames of each kind")
    ap.add_argument("--gap-s", type=float, default=0.5)
    ap.add_argument("--settle-s", type=float, default=8.0)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=10.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/ap_drop"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
