"""The ESP32-C3 image boots on a real board, its Bluetooth is on the air, and it plays effects.

The C3 build was only ever compiled in CI, and crash-looped on hardware unnoticed. On a free
`esp32c3` unit (rig-1 has two): flash the image with a full erase, read the console for
MONITOR_S, and have the rig's Bluetooth look for the name the firmware says it advertises.
Fails on any panic or reset, a setup() that never finishes, or a board nobody hears.

Then, over Bluetooth (the C3 has no Wi-Fi yet): a map and three effects, kpSolid with its
uniforms changed while it plays. A boot alone missed effect code that panics on this chip
(#2292). Fails on a panic, a reset, a refused or unanswered message, or an effect that draws no
frame.

    bazel test //pi/hitl/harness:c3_boot --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-1:8087

--bundle runs another image's .tar instead of this tree's.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shlex
import sys
import time

from ble_lock_core import PROVISION_LOCK_WAIT_S
from c3_boot_core import advert, effects_verdict, verdict
from hitl_client import Reservation, ReserveError
from hitl_led_capture import _linear_map
from hitl_p4_eth_runtime import _bundle, flash
from map_upload_core import window_plan
from provision import HarnessError

MONITOR_S = 30.0  # a good boot takes ~3 s; the rest shows it stays up
LISTEN_S = 30.0
LEDS = 60
BLE_WINDOW = 1024  # as the app over Bluetooth; the device drops a larger single message
GAP_S = 2.5  # between two messages: the effect plays on
# kpSolid's uniforms (slot 0 tint, slot 3 gain), changed while it plays.
_CHANGES = [([0.0, 1.0, 0.0], 1.0), ([0.0, 0.0, 1.0], 0.5), ([1.0, 1.0, 0.0], 0.8)]
_HERE = os.path.dirname(os.path.abspath(__file__))


def _heard(res: Reservation, name: str, address: str) -> bool:
    """The rig's Bluetooth sees the board advertise `name` with the Improv service."""
    res.scp_to(
        [os.path.join(_HERE, n) for n in ("ble_name_watch.py", "hitl_improv.py", "improv.py")]
    )
    want = base64.b64encode(name.encode()).decode()
    proc = res.ssh(
        f"PYTHONPATH={res.tmp} python3 {res.tmp}/ble_name_watch.py --address {address} "
        f"--want {want} --b64 --timeout {LISTEN_S:g}",
        capture=True,
        timeout=LISTEN_S + 120,
    )
    print(f"[c3] scan: {(proc.stdout or '').strip()}", flush=True)
    sys.stderr.write(proc.stderr or "")
    lines = [ln for ln in (proc.stdout or "").splitlines() if ln.startswith("{")]
    return bool(lines) and bool(json.loads(lines[-1]).get("ok"))


def _map_windows() -> list[dict]:
    """The map in pieces, as the app sends it: one Bluetooth message holds about 1 KB."""
    from server import proto_wire

    raw = proto_wire.encode_client(_linear_map(LEDS))
    return [
        {
            "type": "upload_chunk",
            "upload_id": 1,
            "seq": seq,
            "last": last,
            "kind": "MAP",
            "payload": base64.b64encode(raw[a:b]).decode(),
        }
        for seq, a, b, last in window_plan(len(raw), BLE_WINDOW)
    ]


def _steps(effects: list[tuple[str, bytes]], play_s: float) -> list[tuple[str, dict]]:
    """(effect, message) in sending order; kpSolid gets the uniform changes."""
    out = [
        ("start", {"type": "hello", "client": "hitl_c3_boot", "app_version": "1"}),
        *(("start", m) for m in _map_windows()),
        ("start", {"type": "set_perf", "mode": "BASIC", "interval_ms": 0}),
    ]
    for name, fxb in effects:
        b64 = base64.b64encode(fxb).decode()
        out.append(
            (name, {"type": "submit_effect", "effect_id": name, "fxb": b64, "activate": True})
        )
        for tint, gain in _CHANGES if name == "kpSolid" else []:
            values = [{"slot": 0, "value": tint}, {"slot": 3, "value": [gain]}]
            out.append(
                (name, {"type": "set_uniforms", "deck": 0, "commit": False, "values": values})
            )
        for _ in range(max(2, round(play_s / GAP_S))):
            out.append((name, {"type": "get_perf_report"}))
    return out


def _play(res: Reservation, address: str, effects: list[tuple[str, bytes]], play_s: float) -> list:
    """Play `effects` over Bluetooth while the console is recorded; why it failed, if it did."""
    from server import proto_wire

    steps = _steps(effects, play_s)
    frames = ",".join(base64.b64encode(proto_wire.encode_client(m)).decode() for _, m in steps)
    res.scp_to([os.path.join(_HERE, "hitl_ble_player.py")])
    log = shlex.quote(res._serial_dir() + "/dut0.log")  # recorded without a reset all along
    before = int(res.ssh(f"wc -c < {log}", capture=True, timeout=30).stdout or 0)
    span = len(steps) * GAP_S + 120 + PROVISION_LOCK_WAIT_S
    proc = res.ssh(
        f"PYTHONPATH={res.tmp} python3 {res.tmp}/hitl_ble_player.py exchange "
        f"--frames-b64 {frames} --address {address} --gap-ms {GAP_S * 1000:g} --timeout 20 "
        f"--lock-wait {PROVISION_LOCK_WAIT_S:g}",
        capture=True,
        timeout=span,
    )
    sys.stderr.write(proc.stderr or "")
    time.sleep(5)  # a crash at the last message still reaches the console
    console = res.ssh(f"tail -c +{before + 1} {log}", capture=True, timeout=30).stdout or ""
    print(f"[c3] console while the effects played:\n{console}", flush=True)
    if not console.strip():
        raise HarnessError("no console output while the effects played")
    lines = [ln for ln in (proc.stdout or "").splitlines() if ln.startswith("{")]
    got = json.loads(lines[-1]) if lines else {"error": "the Bluetooth script gave no result"}
    replies = [proto_wire.decode_server(base64.b64decode(r)) for r in got.get("replies_b64", [])]
    for (name, msg), r in zip(steps, replies):
        if msg["type"] == "get_perf_report":
            print(f"[c3] {name}: {json.dumps(r)[:400]}", flush=True)
    return effects_verdict(steps, replies, got.get("error"), console)


def _effects(paths: list[str]) -> list[tuple[str, bytes]]:
    from hitl_fx_keypoints import _runfile

    out = []
    for p in paths:
        with open(_runfile(p), "rb") as f:
            out.append((os.path.basename(p).removesuffix(".fxb"), f.read()))
    return out


def run(args) -> int:
    res = Reservation(server=args.server, owner=args.owner, sku="esp32c3", device=args.device)
    try:
        bundle = _bundle(args)
        res.acquire()
        console = flash(res, bundle, MONITOR_S)
        seen = advert(console)
        why = verdict(console, _heard(res, *seen) if seen else None)
        if seen and not why and args.effects:
            why = _play(res, seen[1], _effects(args.effects), args.play_s)
    except (HarnessError, ReserveError) as e:
        why = [str(e)]
    finally:
        res.release()
    print(f"RESULT c3_boot verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}")
    return 1 if why else 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", help="rig base URL (else the harness picks one)")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"), help="pin a board by name")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE"), help="flash bundle .tar")
    ap.add_argument(
        "--effects",
        nargs="*",
        default=os.environ.get("C3_EFFECTS", "").split(),
        help="compiled effects (.fxb); none: only the boot",
    )
    ap.add_argument("--play-s", type=float, default=10.0, help="how long each effect plays")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
