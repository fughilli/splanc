"""HITL gate (#867): the lamp doesn't freeze while it saves an effect.

One C6. The blank blocks of its storage are filled first, so that nearly every save has to
erase a used one (a new lamp's storage is blank, and the fault doesn't show until it was
written through once). Then an effect change every few seconds, each saved to /lfs/fx.pb.
Limits and what counts: save_freeze_core. Never a SKIP: too few such saves FAILS too.

    bazel run //pi/hitl/harness:save_freeze_netstack -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import sys
import time

import hitl_ws
import save_freeze_core as core
from flash_render_core import suspend_state
from hitl_effect_store import _b64, _rlocation, connect, hello, line_map

# The storage partition of the C6 player's package (partitions_huge_app).
OFF, SIZE, BLOCK = 0x310000, 0xE0000, 4096
FILL = f"""
import sys
d = sys.argv[1]
b = open(d + "/fs.bin", "rb").read()
assert len(b) == {SIZE}, len(b)
B = [b[i : i + {BLOCK}] for i in range(0, {SIZE}, {BLOCK})]
blank = [x == b"\\xff" * {BLOCK} for x in B]
print("used", blank.count(False), "filled", blank.count(True))
assert 0 < blank.count(False) < 60, "not the storage of a freshly flashed lamp"
full = b"".join(b"\\0" * {BLOCK} if e else x for x, e in zip(B, blank))
open(d + "/full.bin", "wb").write(full)
"""


def _log(msg: str) -> None:
    print(msg, flush=True)


def fill_storage(r) -> str:
    """Zeros into every blank block of the storage area, the used ones as they were."""
    code = base64.b64encode(FILL.encode()).decode()
    esp = 'esptool --chip esp32c6 --port "$HITL_TTY" --before ${HITL_ESPTOOL_BEFORE:-usb_reset}'
    keep = "--flash_mode keep --flash_freq keep --flash_size keep"
    p = r.ssh_serialized(
        f"set -e; echo {code} | base64 -d > {r.tmp}/fill.py; "
        f"timeout -k 5 60 {esp} --after no_reset read_flash {OFF:#x} {SIZE:#x} {r.tmp}/fs.bin; "
        f"python3 {r.tmp}/fill.py {r.tmp}; "
        f"timeout -k 5 90 {esp} --after hard_reset write_flash {keep} {OFF:#x} {r.tmp}/full.bin",
        capture=True,
        timeout=180,
    )
    out = (p.stdout or "") + (p.stderr or "")
    if p.returncode or "Hash of data verified" not in out:
        raise RuntimeError(f"storage not filled (rc={p.returncode}): {out[-600:]}")
    return next(x for x in out.splitlines() if x.startswith("used "))


async def submit_map(c, leds: int) -> None:
    """In windows, as the app does: the lamp takes no record over 6 KB."""
    frame = c.pw.encode_client(line_map(leds))
    offs = range(0, len(frame), 1024)
    for seq, off in enumerate(offs):
        last = seq == len(offs) - 1
        chunk = {"type": "upload_chunk", "upload_id": 1, "seq": seq, "last": last, "kind": "MAP"}
        chunk["payload"] = _b64(frame[off : off + 1024])
        want = "result_ready" if last else "chunk_ack"
        rep = await c.call(chunk, want)
        if rep.get("type") != want:
            raise RuntimeError(f"map: {str(rep)[:200]}")


async def drive(url: str, fxb: bytes, args) -> tuple[list[float], float]:
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    try:
        await hello(c)
        await submit_map(c, args.leds)
        await c.call({"type": "set_led_count", "led_count": args.leds}, "led_count_state")
    except Exception as e:  # noqa: BLE001 - over 512 LEDs the lamp restarts for bigger buffers
        _log(f"[save] setup link ended: {type(e).__name__}: {e}")
    finally:
        await c.close()
    await asyncio.sleep(12)  # that restart, and the map's own save
    c = await connect(url, hitl_ws.CONNECT_SETTLE)
    try:
        await hello(c)
        rep = await c.call({"type": "set_led_count", "led_count": args.leds}, "led_count_state")
        if rep.get("type") != "led_count_state":
            raise RuntimeError(f"LED count: {str(rep)[:200]}")
        sent = []
        for i in range(args.loads):
            t = time.time()
            rep = await c.call(
                {
                    "type": "submit_effect",
                    "effect_id": f"__save{i:03d}",
                    "fxb": _b64(fxb),
                    "activate": True,
                },
                "result_ready",
            )
            if rep.get("type") != "result_ready":
                raise RuntimeError(f"load {i}: {str(rep)[:200]}")
            sent.append(t)
            await asyncio.sleep(max(0.1, args.gap - (time.time() - t)))
        return sent, time.time()
    finally:
        await c.close()


def run(args) -> int:
    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    with open(args.fxb, "rb") as f:
        fxb = f.read()
    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[save] FAIL: no DUT ({e})")
        return 1
    sent: list[float] = []
    end = 0.0
    boot = why = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("save", r)
        r.scp_to([args.bundle])
        fp = r.ssh_serialized(
            f"hitl-flash {r.tmp}/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 10",
            capture=True,
            timeout=240,
        )
        boot = (fp.stdout or "") + (fp.stderr or "")
        if fp.returncode != 0:
            return setup_failed("save", f"flash failed rc={fp.returncode}", boot)
        _log(f"[save] storage: {fill_storage(r)}")
        # esptool can leave the board silent after its last reset.
        fp = r.ssh_serialized("hitl-monitor --reset --seconds 10", capture=True, timeout=90)
        boot += (fp.stdout or "") + (fp.stderr or "")
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("save", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            sent, end = asyncio.run(drive(f"wss://localhost:{lp}/ws", fxb, args))
    except Exception as e:  # noqa: BLE001
        why = f"{type(e).__name__}: {e}"
        _log(f"[save] driver: {why}")
    finally:
        r.release()  # fetches the DUT serial log
    if not sent:
        return setup_failed("save", f"no load was sent ({why or 'no error recorded'})")
    text = "\n".join(r.serial_logs.values())
    ld = core.loads(text, sent, end)
    state = suspend_state([(0.0, x) for x in (boot + "\n" + text).splitlines()])[0]
    verdict, said = core.verdict(ld, core.resets(text, sent[0], end), state)
    if why:
        verdict, said = "FAIL", f"{why}; until then: {said}"
    for i, x in enumerate(ld):
        _log(f"[save] load {i}: {json.dumps(x)}")
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump({"verdict": verdict, "why": said, "loads": ld}, f, indent=1)
        with open(os.path.join(args.out, "serial.log"), "w") as f:
            f.write(text)
    _log(f"[save] RESULT {verdict} {said}")
    if verdict == "FAIL":
        _log(r.serial_tail())
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "save-freeze"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument("--bundle", default=_rlocation(os.environ.get("HITL_BUNDLE_RUNFILE", "")))
    ap.add_argument("--fxb", default=_rlocation("_main/pi/hitl/harness/meshEmber.fxb"))
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--loads", type=int, default=42, help="effect changes; 30 have to count")
    ap.add_argument("--gap", type=float, default=4.0, help="seconds between them")
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
