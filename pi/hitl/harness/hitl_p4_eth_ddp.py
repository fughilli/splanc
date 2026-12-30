"""A P4 + C6 board keeps driving its LEDs with Ethernet on, at the LED counts real lamps use.

The LED buffers, the link to the C6 and Ethernet share the P4's internal DMA heap. A lamp with
343 LEDs on its strip and 1277 over DDP ran on firmware 1.19.4; after #1638 it still answered,
but Ethernet was refused for memory and those 1277 LEDs got nothing. So this counts frames.
On a seeded `esp32p4-c6` unit with the `ethernet` cap (rig-4's p4-c / p4-d), for each shape of
p4_eth_ddp_core.SHAPES:

  1. save the LED counts, a DDP output and Ethernet on; upload a map and a running effect;
  2. restart the board, so all of it comes from flash as after an update;
  3. Ethernet must be up, DDP frames sent and the strips driven at MIN_FPS or more.

    bazel test //pi/hitl/harness:p4_eth_ddp --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087

--bundle runs a released image's .tar instead of this tree's.
"""

from __future__ import annotations

import asyncio
import base64
import os
import sys
import time

import hitl_ws
from hitl_client import Reservation, ReserveError
from hitl_map_upload import _open_ws, _rpc, _submit_chunked
from hitl_p4_eth_runtime import _bundle, flash, front_end_address
from hitl_p4_eth_runtime import parse_args as eth_args
from map_upload_core import synth_output_map
from p4_eth_ddp_core import SHAPES, Seen, Shape, verdict, wire_fps
from p4_eth_runtime_core import ETH_DHCP
from private_target import local_target
from provision import HarnessError, dut_target, provision_dut

NET_CHANNEL = 2
DDP_PORT = 4048
RESTART_S = 90.0  # a restart that also brings the C6 back up takes ~10 s
CONSOLE_S = 40  # opening the console restarts the P4; the effect runs from ~12 s
WINDOW_S = 6.0
ETH_UP_S = 30.0  # link and DHCP lease after it is switched on


def _effect() -> bytes:
    path = os.environ["HITL_FXB_RUNFILE"]
    if not os.path.isabs(path):
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(path)
    with open(path, "rb") as f:
        return f.read()


async def _session(url: str, seconds: float):
    return await _open_ws(url, True, time.monotonic() + seconds)


async def _gateway(sock) -> int:
    """The gateway DHCP gave the board's Ethernet."""
    end = time.monotonic() + ETH_UP_S
    while time.monotonic() < end:
        state = await _rpc(sock, {"type": "get_ethernet_state"}, "ethernet_state")
        if state.get("linkUp") and state.get("gateway"):
            return int(state["gateway"])
        await asyncio.sleep(1)
    raise RuntimeError(f"Ethernet never got an address: {state}")


async def _configure(url: str, shape: Shape, ethernet: bool = True) -> None:
    """`ethernet=False`: left off, for a board without the PHY."""
    sock = await _session(url, hitl_ws.CONNECT_SETTLE)
    try:
        if ethernet:
            msg = {"type": "set_ethernet_config", "config": ETH_DHCP, "commit": True}
            await _rpc(sock, msg, "ethernet_state", timeout=15)
        if shape.net:
            # The gateway: the one address on the cable that surely answers ARP (sends to one
            # that doesn't fail with ENOMEM). DDP is UDP to a closed port there.
            gateway = await _gateway(sock)
            local_target(gateway)
            output = {
                "channel": NET_CHANNEL,
                "protocol": "NET_PROTOCOL_DDP",
                "ip": gateway,
                "port": DDP_PORT,
                "name": "hitl",
            }
            msg = {"type": "set_network_output", "output": output, "commit": True}
            await _rpc(sock, msg, "ethernet_state", timeout=15)
        # The network LEDs first: the last shape's would count against the strips' new totals.
        for ch, n in ((NET_CHANNEL, shape.net), (0, shape.gpio0), (1, shape.gpio1)):
            msg = {"type": "set_hardware_config", "channel": ch, "led_count": n, "commit": True}
            await _rpc(sock, msg, "hardware_config_state", timeout=15)
    finally:
        await sock.close()
    await asyncio.sleep(12)  # it restarts to resize its buffers
    sock = await _session(url, RESTART_S)
    try:
        await _submit_chunked(sock, synth_output_map(shape.total, "__ethddp"), "MAP", 1, "map")
        effect = {
            "type": "submit_effect",
            "effect_id": "__ethddp",
            "fxb": base64.b64encode(_effect()).decode("ascii"),
            "activate": True,
        }
        await _rpc(sock, effect, "result_ready", timeout=30)
    finally:
        await sock.close()


async def _look(url: str) -> Seen:
    try:
        sock = await _session(url, RESTART_S)
    except SystemExit:  # _open_ws gives up that way
        return Seen(answered=False)
    try:
        hw = await _rpc(sock, {"type": "get_hardware_config"}, "hardware_config_state")
        a = await _rpc(sock, {"type": "get_ethernet_state"}, "ethernet_state")
        t0 = time.monotonic()
        await asyncio.sleep(WINDOW_S)
        b = await _rpc(sock, {"type": "get_ethernet_state"}, "ethernet_state")
        errors = int(b.get("txErrors") or 0) - int(a.get("txErrors") or 0)
        sent = int(b.get("txFrames") or 0) - int(a.get("txFrames") or 0)
        return Seen(
            capacity=int(hw.get("ledCapacity") or 0),
            link_up=bool(b.get("linkUp")),
            error=str(b.get("error") or ""),
            ddp_fps=sent / (time.monotonic() - t0),
            ddp_errors=errors,
        )
    finally:
        await sock.close()


def run(args) -> int:
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"],
        device=args.device,
    )
    why: list[str] = []
    try:
        bundle = _bundle(args)
        res.acquire()
        creds = res.wifi()
        if not creds:
            raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
        log = flash(res, bundle, args.monitor_seconds)
        addr = front_end_address(res, log, args.monitor_seconds)
        redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout, address=addr)
        host, port = dut_target(redirect, "wss")
        with res.forward(host, port) as local:
            url = f"wss://localhost:{local}/ws"
            for shape in SHAPES:
                asyncio.run(_configure(url, shape))
                # Opening the CH343 port resets the P4 (RTS -> EN).
                proc = res.ssh_serialized(
                    f"hitl-monitor --seconds {CONSOLE_S}", capture=True, timeout=CONSOLE_S + 60
                )
                console = (proc.stdout or "") + (proc.stderr or "")
                sys.stdout.write(console)
                seen = asyncio.run(_look(url))
                seen.wire_fps = wire_fps(console)
                bad = verdict(shape, seen, console)
                why += bad
                print(f"RESULT shape={shape} {'FAIL' if bad else 'PASS'} {seen}", flush=True)
                if not seen.answered:
                    break
    except (HarnessError, ReserveError, RuntimeError, SystemExit) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        why.append(str(e))
    finally:
        res.release()
    print(f"RESULT p4_eth_ddp verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}")
    if why:
        print(res.serial_tail(), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(run(eth_args()))
