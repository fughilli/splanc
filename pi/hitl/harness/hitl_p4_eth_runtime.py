"""Ethernet enabled at runtime on a P4 + C6 board, with the link to the C6 held (#1213).

On a seeded `esp32p4-c6` unit (rig-4's p4-c / p4-d, pi/hitl/reserve/README.md):

  1. flash //firmware/player_app:esp32p4_player_c6_flashbundle (full erase; the P4 brings
     its C6 to the front end it carries), Improv-provision the board onto the rig's AP;
  2. on ONE wss session, held throughout: set_ethernet_config off, get_ethernet_state
     every 1 s for 5 s, set_ethernet_config DHCP client (IP101 31/52/51), then
     get_ethernet_state every 1 s for --follow seconds;
  3. from the reservation container, the board's Ethernet address must answer a TCP
     connect (refused or accepted, never silent): the rig LAN reaches the board.

FAIL when any request goes unanswered or answers player_unavailable / an error, Ethernet
never gets a link and an address, the P4 reopens its link to the C6 ("reopening the
link") or panics. Pure logic: p4_eth_runtime_core.

    bazel test //pi/hitl/harness:p4_eth_runtime --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087
"""

from __future__ import annotations

import argparse
import asyncio
import os
import ssl
import sys
import time

import hitl_ws
from hitl_client import Reservation, ReserveError
from p4_eth_runtime_core import ETH_DHCP, ETH_OFF, Step, ble_address, classify, ip4, verdict
from provision import HarnessError, dut_target, ensure_booted, provision_dut


def flash(res: Reservation, bundle: str, monitor_seconds: float) -> str:
    remote = f"{res.tmp}/{os.path.basename(bundle)}"
    res.scp_to([bundle])
    cmd = f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds {monitor_seconds:g}"
    print(f"[flash] {cmd}", flush=True)
    proc = res.ssh_serialized(cmd, capture=True, timeout=monitor_seconds + 180)
    log = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(log)
    if proc.returncode != 0:
        raise HarnessError(f"hitl-flash exited {proc.returncode}")
    return ensure_booted(res, log, monitor_seconds)


def front_end_address(res: Reservation, log: str, seconds: float) -> str:
    """The C6's Improv BLE address, off the P4's own console (never a stray board's)."""
    addr = ble_address(log)
    if addr:
        return addr
    # Not in the flash window (a C6 update at first boot takes longer): read on.
    # Opening the CH343 port resets the P4 (RTS -> EN), which prints it again.
    proc = res.ssh_serialized(
        f"hitl-monitor --seconds {seconds:g}", capture=True, timeout=seconds + 60
    )
    more = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(more)
    addr = ble_address(more)
    if not addr:
        raise HarnessError("the P4 never printed its front end's identity (C6 not up?)")
    return addr


async def _ask(sock, msg: dict, timeout: float, name: str) -> Step:
    from server import proto_wire

    t0 = time.monotonic()
    await sock.send(proto_wire.encode_client(msg))
    end = t0 + timeout
    while True:
        left = end - time.monotonic()
        if left <= 0:
            return classify(name, None, (time.monotonic() - t0) * 1000)
        try:
            raw = await asyncio.wait_for(sock.recv(), left)
        except asyncio.TimeoutError:
            return classify(name, None, (time.monotonic() - t0) * 1000)
        reply = proto_wire.decode_server(raw)
        if reply.get("type") in ("ethernet_state", "error"):
            return classify(name, reply, (time.monotonic() - t0) * 1000)
        # anything else (a status push) is not this request's answer


async def held_session(ws_url: str, follow: int) -> list[Step]:
    import websockets
    from server import proto_wire

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    deadline = time.monotonic() + hitl_ws.CONNECT_SETTLE
    while True:
        try:
            sock = await websockets.connect(
                ws_url, ssl=ctx, open_timeout=hitl_ws.OPEN_TIMEOUT, max_size=2**22
            )
            break
        except (OSError, TimeoutError, websockets.exceptions.WebSocketException) as e:
            if time.monotonic() >= deadline:
                raise HarnessError(f"wss never opened at {ws_url}: {type(e).__name__}: {e}")
            await asyncio.sleep(1.5)
    steps: list[Step] = []

    def log(s: Step) -> None:
        steps.append(s)
        print(
            f"[eth] {s.name}: {s.kind} {s.ms:.0f} ms link={s.link_up} ip={s.ip} "
            f"{s.error or s.detail}".rstrip(),
            flush=True,
        )

    try:
        await sock.send(
            proto_wire.encode_client({"type": "hello", "client": "hitl-p4-eth", "appVersion": "0"})
        )
        await asyncio.wait_for(sock.recv(), hitl_ws.RPC_TIMEOUT)  # welcome
        state = {"type": "get_ethernet_state"}
        log(
            await _ask(
                sock, {"type": "set_ethernet_config", "config": ETH_OFF, "commit": True}, 3, "off"
            )
        )
        for i in range(5):
            log(await _ask(sock, state, 2, f"off-{i}"))
            await asyncio.sleep(1)
        log(
            await _ask(
                sock,
                {"type": "set_ethernet_config", "config": ETH_DHCP, "commit": True},
                3,
                "enable",
            )
        )
        for i in range(follow):
            log(await _ask(sock, state, 2, f"after-{i}"))
            await asyncio.sleep(1)
    finally:
        await sock.close()
    return steps


# Run in the reservation's container: a TCP connect to the board's Ethernet address. lwIP
# answers a closed port with a reset, so "refused" (or a connect) means the address is
# there; only silence (a timeout, no route) means it isn't.
_PROBE = (
    'python3 -c "import socket,sys\n'
    "s=socket.socket(); s.settimeout(3)\n"
    "try:\n s.connect((sys.argv[1],80)); print('open')\n"
    "except ConnectionRefusedError: print('refused')\n"
    "except Exception as e: print('silent', type(e).__name__)\" {ip}"
)


def eth_reachable(res: Reservation, ip: str) -> bool:
    out = ""
    for _ in range(3):
        proc = res.ssh(_PROBE.format(ip=ip), capture=True, timeout=30)
        out = (proc.stdout or "").strip()
        print(f"[eth] probe {ip}:80 from the rig -> {out}", flush=True)
        if out in ("open", "refused"):
            return True
        time.sleep(2)
    return False


def _bundle(args) -> str:
    if args.bundle:
        return args.bundle
    from python.runfiles import runfiles

    r = runfiles.Create()
    path = r.Rlocation(os.environ["HITL_BUNDLE_RUNFILE"]) if r else None
    if not path or not os.path.isfile(path):
        raise HarnessError("no flash bundle: pass --bundle")
    return path


def run(args) -> int:
    # Only P4 boards with the Ethernet PHY fitted and cabled carry the `ethernet` cap
    # (seeded per unit: rig-4's p4-c/p4-d); the others answer phy_not_found.
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"],
        device=args.device,
    )
    steps: list[Step] = []
    reachable: bool | None = None
    errs: list[str] = []
    try:
        bundle = _bundle(args)
        res.acquire()
        creds = res.wifi()
        if not creds:
            raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
        log = flash(res, bundle, args.monitor_seconds)
        addr = front_end_address(res, log, args.monitor_seconds)
        print(f"[improv] the board's front end advertises as {addr}", flush=True)
        redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
        host, port = dut_target(redirect, "wss")
        with res.forward(host, port) as local_port:
            steps = asyncio.run(held_session(f"wss://localhost:{local_port}/ws", args.follow))
        up = next((s for s in steps if s.name.startswith("after-") and s.link_up and s.ip), None)
        if up is not None:
            reachable = eth_reachable(res, ip4(up.ip))
    except (HarnessError, ReserveError) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        errs.append(str(e))
    finally:
        res.release()
    console = "\n".join(res.serial_logs.values())
    v = verdict(steps, console, reachable)
    v.reasons = errs + v.reasons
    if v.reasons:
        v.status = "FAIL"
    print(v.line(), flush=True)
    if v.status != "PASS":
        print(res.serial_tail(), file=sys.stderr)
        return 1
    print("PASS", flush=True)
    return 0


def parser() -> argparse.ArgumentParser:
    """The P4 harnesses' common arguments (hitl_p4_tracker_bench.py adds its own)."""
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", help="rig base URL (else the harness picks one)")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"), help="pin a board by name")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE"), help="P4 flash bundle .tar")
    ap.add_argument("--monitor-seconds", type=float, default=45.0)
    ap.add_argument("--improv-timeout", type=float, default=90.0)
    ap.add_argument(
        "--follow", type=int, default=30, help="seconds of state polls after the enable"
    )
    # hitl_test fan-out args (accepted, unused: this test is P4-only).
    ap.add_argument("--sku", help=argparse.SUPPRESS)
    ap.add_argument("--require-caps", help=argparse.SUPPRESS)
    return ap


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    return parser().parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
