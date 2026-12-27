"""A P4 + C6 board stays reachable at its largest configuration (1024+1024 LEDs, Ethernet).

The P4's LED buffers, its link to the C6 and Ethernet share one internal DMA heap. When the
link got the leftovers, a lamp with this configuration saved came up with no link: nothing
could reach it any more, to undo the setting either. On a seeded `esp32p4-c6` unit with the
`ethernet` cap (rig-4's p4-c / p4-d):

  1. flash the player (full erase), Improv-provision it onto the rig's AP;
  2. over wss, set 1024 LEDs on both channels, let it restart, and check it answers;
  3. turn Ethernet on (saved), then restart the board;
  4. it must answer over wss again, still have both counts stored, and say how many LEDs its
     buffers hold (fewer than configured is allowed, silence is not).

    bazel test //pi/hitl/harness:p4_big_lamp --test_output=streamed \\
        --test_arg=--server=http://hitl-rig-4:8087

--bundle runs a released image's .tar instead of this tree's.
--tracker (an image built with --//firmware/p4:tracker) also checks the Welcome's
"tracker_off": absent on a fresh lamp and while the tracker runs, there when the largest
configuration left it no memory.
"""

from __future__ import annotations

import asyncio
import sys
import time

import hitl_ws
from hitl_client import Reservation, ReserveError
from hitl_map_upload import _open_ws, _rpc
from hitl_p4_eth_runtime import _ask, _bundle, flash, front_end_address
from hitl_p4_eth_runtime import parse_args as eth_args
from p4_big_lamp_core import Lamp, tracker_verdict, verdict
from p4_eth_runtime_core import ETH_DHCP
from provision import HarnessError, dut_target, provision_dut

PER_CHANNEL = 1024
RESTART_S = 90.0  # a restart that also brings the C6 back up takes ~10 s


async def _hardware(ws_url: str, seconds: float) -> dict | None:
    """get_hardware_config on a fresh session, or None if the lamp never answers."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            sock = await _open_ws(ws_url, True, end)
            try:
                return await _rpc(sock, {"type": "get_hardware_config"}, "hardware_config_state")
            finally:
                await sock.close()
        except (
            Exception,
            SystemExit,
        ) as e:  # the front end answers player_unavailable while the P4 is down
            print(f"[big] not answering yet: {type(e).__name__}: {e}", flush=True)
            await asyncio.sleep(3)
    return None


async def _set_counts(ws_url: str) -> None:
    sock = await _open_ws(ws_url, True, time.monotonic() + hitl_ws.CONNECT_SETTLE)
    try:
        for ch in (0, 1):
            msg = {"type": "set_hardware_config", "channel": ch, "led_count": PER_CHANNEL}
            await _rpc(sock, msg, "hardware_config_state")
            print(f"[big] channel {ch} = {PER_CHANNEL} accepted", flush=True)
    finally:
        await sock.close()


async def _tracker_off(ws_url: str) -> bool:
    """Does a fresh connection's welcome say the tracker is off for lack of memory?"""
    sock = await _open_ws(ws_url, True, time.monotonic() + RESTART_S)
    try:
        hello = {"type": "hello", "client": "hitl_p4_big_lamp", "app_version": "1"}
        w = await _rpc(sock, hello, "welcome")
        print(f"[big] features: {w.get('features')}", flush=True)
        return "tracker_off" in w.get("features", [])
    finally:
        await sock.close()


def _wake_tracker(res, host: str) -> None:
    """What the host's lighthouse service does: any /lh/ OSC sets the tracker up."""
    code = (
        "import socket; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); "
        f"[s.sendto(b'/lh/hello\\0\\0\\0,\\0\\0\\0', ('{host}', 9000)) for _ in range(5)]"
    )
    res.ssh_serialized(f'python3 -c "{code}"', capture=True, timeout=30)
    time.sleep(8)


async def _set_ethernet(ws_url: str, seconds: float) -> str:
    """Save Ethernet on; the last state it reports."""
    sock = await _open_ws(ws_url, True, time.monotonic() + hitl_ws.CONNECT_SETTLE)
    last = ""
    try:
        msg = {"type": "set_ethernet_config", "config": ETH_DHCP, "commit": True}
        await _ask(sock, msg, 5, "enable")
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            s = await _ask(sock, {"type": "get_ethernet_state"}, 5, "state")
            last = "up" if s.link_up and s.ip else (s.error or s.detail or "down")
            await asyncio.sleep(2)
    finally:
        await sock.close()
    return last


def lamp(hw: dict | None) -> Lamp | None:
    if hw is None:
        return None
    counts = {int(c.get("channel", 0)): int(c.get("ledCount", 0)) for c in hw.get("channels", [])}
    return Lamp((counts.get(0, 0), counts.get(1, 0)), int(hw.get("ledCapacity", 0) or 0))


def run(args) -> int:
    res = Reservation(
        server=args.server,
        owner=args.owner,
        sku="esp32p4-c6",
        require_caps=["ethernet"],
        device=args.device,
    )
    big = after = None
    eth = ""
    errs: list[str] = []
    said: dict[str, bool] = {}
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
            if args.tracker:
                said["fresh"] = asyncio.run(_tracker_off(url))
                _wake_tracker(res, host)
                said["running"] = asyncio.run(_tracker_off(url))
            asyncio.run(_set_counts(url))
            time.sleep(8)  # it restarts to resize its buffers
            big = lamp(asyncio.run(_hardware(url, RESTART_S)))
            print(f"RESULT with 1024+1024 LEDs: {big}", flush=True)
            if big is not None:
                eth = asyncio.run(_set_ethernet(url, 16))
                print(f"RESULT ethernet at run time: {eth}", flush=True)
                # Opening the CH343 port resets the P4 (RTS -> EN).
                proc = res.ssh_serialized("hitl-monitor --seconds 25", capture=True, timeout=90)
                sys.stdout.write((proc.stdout or "") + (proc.stderr or ""))
                after = lamp(asyncio.run(_hardware(url, RESTART_S)))
                print(f"RESULT restarted with Ethernet saved: {after}", flush=True)
                if args.tracker and after is not None:
                    time.sleep(10)  # it starts once the boot is confirmed
                    said["largest"] = asyncio.run(_tracker_off(url))
    except (HarnessError, ReserveError) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        errs.append(str(e))
    finally:
        res.release()
    why = errs + verdict(big, after, "\n".join(res.serial_logs.values()), PER_CHANNEL)
    if args.tracker:
        why += tracker_verdict(said)
    print(f"RESULT p4_big_lamp verdict={'FAIL' if why else 'PASS'} why={'; '.join(why) or '-'}")
    if why:
        print(res.serial_tail(), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    argv = sys.argv[1:]
    ns = eth_args([a for a in argv if a != "--tracker"])
    ns.tracker = "--tracker" in argv
    sys.exit(run(ns))
