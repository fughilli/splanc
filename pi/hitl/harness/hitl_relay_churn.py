"""Session churn against the P4 board's C6 front end (relay_main.cpp) on a HITL C6.

Field report: on a P4+C6 lamp the front end stopped accepting clients for minutes (a
browser hung in "connecting", app OTA failed "socket closed" / ota_status timeouts) and
only a reset cleared it. This drives the session-level events a phone and a browser
produce against the two wss slots, then checks a fresh client still gets in quickly:

  big      one TLS record bigger than the device's 6 KB mbedTLS input buffer (what a
           pipelined OTA's four chunks coalesce into when the sender's socket backs up);
  burst    four ~4.2 KB ota_chunk-sized frames written in one go (one TLS write);
  rx16k    one TLS record of exactly 16 KB, all WebSocket pings (desk D-889: the front end
           takes records up to 16 KB): every ping must be ponged on the same session;
  abandon  a TLS handshake, then the client goes away without a word;
  hold     two sessions held while a third client dials (the takeover / refusal path);
  close    many connect + one RPC + close cycles.

After each scenario a fresh client must open wss and get an answer within --recover
seconds; the time it takes is printed. `--no-assert` only reports.

    bazel run //pi/hitl/harness:relay_churn -- --server=http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import threading
import time

import hitl_ws
from big_record_core import PING_RECORD_PINGS
from hitl_client import Reservation, ReserveError
from hitl_frontend_relay import _bundle, flash
from private_target import local_target
from provision import HarnessError, dut_target, provision_dut


def _ctx() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


async def rpc_once(url: str, timeout: float = 8.0) -> str:
    import websockets
    from server import proto_wire

    sock = await websockets.connect(url, ssl=_ctx(), open_timeout=timeout)
    try:
        await sock.send(proto_wire.encode_client({"type": "get_wifi_policy"}))
        r = proto_wire.decode_server(await asyncio.wait_for(sock.recv(), timeout=timeout))
        return r.get("type", "?")
    finally:
        await sock.close()


async def recover(url: str, budget: float) -> float | None:
    """Seconds until a fresh client opens wss and is answered (None: not within budget)."""
    t0 = time.monotonic()
    while time.monotonic() - t0 < budget:
        try:
            if await rpc_once(url, timeout=min(8.0, budget)) == "wifi_policy_state":
                return round(time.monotonic() - t0, 2)
        except Exception as e:  # noqa: BLE001 — retry until the budget runs out
            print(f"  [recover] {type(e).__name__}: {e}", flush=True)
            await asyncio.sleep(1.0)
    return None


async def big_record(url: str, size: int) -> str:
    """One ws frame of `size` bytes in one TLS write (one record when size <= 16 KB)."""
    import websockets

    sock = await websockets.connect(url, ssl=_ctx(), open_timeout=10)
    try:
        await sock.send(b"\x00" * size)
        try:
            r = await asyncio.wait_for(sock.recv(), timeout=8)
            return f"reply {len(r)} B"
        except websockets.exceptions.ConnectionClosed as e:
            return f"closed by device ({e.rcvd.code if e.rcvd else 'no close frame'})"
        except TimeoutError:
            return "no reply in 8 s (session still open)"
    finally:
        await sock.close()


async def burst(url: str, n: int, size: int) -> str:
    """`n` frames of `size` bytes handed to TLS in one write: websockets' transport.write
    per frame, all before the loop yields, so asyncio's SSL layer sends them as one
    SSL_write (records of up to 16 KB)."""
    import websockets
    from server import proto_wire

    sock = await websockets.connect(url, ssl=_ctx(), open_timeout=10)
    try:
        frames = [
            proto_wire.encode_client(
                {"type": "ota_chunk", "offset": i * size, "data": b"\xa5" * size}
            )
            for i in range(n)
        ]
        # Masked client frames, written to the TLS transport in ONE call so they share
        # TLS records (asyncio's SSL layer cuts records at 16 KB), as a backed-up browser
        # socket coalesces queued frames.
        sock.transport.write(b"".join(_ws_frame(f) for f in frames))
        got = 0
        try:
            while got < n:
                await asyncio.wait_for(sock.recv(), timeout=8)
                got += 1
            return f"{got}/{n} replies"
        except websockets.exceptions.ConnectionClosed as e:
            return f"{got}/{n} replies, then closed by device ({e.rcvd.code if e.rcvd else 'no close frame'})"
        except TimeoutError:
            return f"{got}/{n} replies, then silence"
    finally:
        await sock.close()


def rx16k(host: str, port: int) -> str:
    """One TLS record of exactly 16384 B made of WebSocket pings (big_record_core.
    ping_record), written with one SSL_write (raw_wss). Before D-889 the device closed
    the session on any record over 6 KB; now every ping must be ponged."""
    from big_record_core import ping_record
    from raw_wss import RawWss

    ws = RawWss(host, port, timeout=10.0)
    try:
        rec, pings = ping_record()
        ws.send_record(rec)
        got = 0
        try:
            while got < pings:
                if ws.message().get("type") == "_pong":
                    got += 1
        except (ConnectionError, OSError) as e:
            return f"{got}/{pings} pongs to a {len(rec)} B record, then {type(e).__name__}: {e}"
        return f"{got}/{pings} pongs to a {len(rec)} B record"
    finally:
        ws.close()


def _ws_frame(payload: bytes) -> bytes:
    """A masked, final, binary WebSocket frame (RFC 6455 client side)."""
    n = len(payload)
    if n < 126:
        head = bytes([0x82, 0x80 | n])
    elif n < 65536:
        head = bytes([0x82, 0x80 | 126]) + n.to_bytes(2, "big")
    else:
        head = bytes([0x82, 0x80 | 127]) + n.to_bytes(8, "big")
    mask = os.urandom(4)
    return head + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(payload))


def abandon(host: str, port: int, n: int) -> str:
    """`n` TLS handshakes whose clients then drop their sockets with no TLS or WS close.
    Through the ssh tunnel the device still sees a FIN; what it never sees is a request."""
    done = 0
    for _ in range(n):
        raw = socket.create_connection((host, port), timeout=10)
        try:
            tls = _ctx().wrap_socket(raw, server_hostname="splanc")
            done += 1
            tls.close()
        except OSError as e:
            print(f"  [abandon] {type(e).__name__}: {e}", flush=True)
            raw.close()
    return f"{done}/{n} handshakes, all dropped"


def preconnect(host: str, port: int, n: int, hold: float) -> str:
    """`n` TLS handshakes left idle with no request for `hold` s (a browser's preconnect)."""
    socks = []
    for _ in range(n):
        try:
            raw = socket.create_connection((host, port), timeout=10)
            socks.append(_ctx().wrap_socket(raw, server_hostname="splanc"))
        except OSError as e:
            print(f"  [preconnect] {type(e).__name__}: {e}", flush=True)
    time.sleep(hold)
    for s in socks:
        try:
            s.close()
        except OSError:
            pass
    return f"{len(socks)}/{n} preconnected, idled {hold:g} s"


async def hold_two_and_dial(url: str, hold: float) -> str:
    import websockets
    from server import proto_wire

    held = []
    for i in range(2):
        try:
            s = await websockets.connect(url, ssl=_ctx(), open_timeout=10)
            await s.send(proto_wire.encode_client({"type": "get_wifi_policy"}))
            await asyncio.wait_for(s.recv(), timeout=8)
            held.append(s)
        except Exception as e:  # noqa: BLE001
            print(f"  [hold] session {i}: {type(e).__name__}: {e}", flush=True)
    third = "?"
    try:
        third = await rpc_once(url, timeout=10)
    except Exception as e:  # noqa: BLE001
        third = f"{type(e).__name__}: {e}"
    await asyncio.sleep(hold)
    for s in held:
        await s.close()
    return f"{len(held)} held; third client -> {third}"


async def close_cycles(url: str, n: int) -> str:
    ok = 0
    for _ in range(n):
        try:
            if await rpc_once(url) == "wifi_policy_state":
                ok += 1
        except Exception as e:  # noqa: BLE001
            print(f"  [close] {type(e).__name__}: {e}", flush=True)
    return f"{ok}/{n} cycles answered"


_HERE = os.path.dirname(os.path.abspath(__file__))
_BLE_MAC_RE = re.compile(r"advertising\b.*?\bas\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")


def _ping(res: Reservation, host: str, seconds: float) -> dict:
    """Echo probes from the rig container (rig_ping.py: the containers have no `ping`)."""
    n = int(seconds * 5)
    try:
        p = res.ssh(
            f"cd {res.tmp} && python3 -u rig_ping.py --host {local_target(host)} --count {n} --interval 0.2"
            " --timeout 0.8",
            capture=True,
            timeout=seconds + 90,
        )
    except subprocess.TimeoutExpired as e:
        return {"error": f"rig_ping timed out: {str(e.stdout or '')[-200:]}"}
    text = (p.stdout or "") + (p.stderr or "")
    m = re.search(r"^ping: (\{.*\})$", text, re.M)
    if not m:
        return {"error": text[-300:]}
    return json.loads(m.group(1))


def _station(res: Reservation, host: str) -> dict:
    """The rig AP's view of the DUT (iw station dump): rates, retries, failures, signal."""
    try:
        st = res.wifi_station(host) or {}
    except ReserveError as e:
        return {"error": str(e)}
    keys = (
        "signal_dbm",
        "tx_bitrate_mbps",
        "rx_bitrate_mbps",
        "tx_packets",
        "tx_retries",
        "tx_failed",
    )
    return {k: st.get(k) for k in keys}


def _phase(res: Reservation, host: str, seconds: float, label: str) -> dict:
    before = _station(res, host)
    out = _ping(res, host, seconds)
    after = _station(res, host)
    out["ap_before"], out["ap_after"] = before, after
    print(f"[link] {label}: {out}", flush=True)
    return out


def link_phases(res: Reservation, host: str, ble_mac: str, seconds: float) -> dict:
    """Ping the DUT from the rig: idle, with a BLE central holding a connection, idle again.
    Each phase carries the rig AP's station stats before and after (retries, failures)."""
    res.scp_to([os.path.join(_HERE, "rig_ping.py")])
    out = {"idle": _phase(res, host, seconds, "idle")}
    if not ble_mac:
        print("[link] no BLE address in the boot log: skipping the BLE phase", flush=True)
        return out
    res.scp_to(
        [os.path.join(_HERE, f) for f in ("mesh_ble_hold.py", "hitl_improv.py", "improv.py")]
    )
    held: list = []
    cmd = f"cd {res.tmp} && python3 -u mesh_ble_hold.py --address {ble_mac} --seconds {seconds + 30:.0f}"
    t = threading.Thread(
        target=lambda: held.append(res.ssh(cmd, capture=True, timeout=seconds + 180))
    )
    t.start()
    time.sleep(20)  # scan + connect
    out["ble_held"] = _phase(res, host, seconds, "ble held")
    t.join()
    hold = ((held[0].stdout or "") + (held[0].stderr or "")).strip() if held else ""
    out["ble_hold_log"] = hold[-400:]
    print(f"[link] {hold[-400:]}", flush=True)
    out["idle_after"] = _phase(res, host, seconds, "idle after")
    return out


SCENARIOS = ["close", "big", "burst", "rx16k", "abandon", "preconnect", "hold"]


def run_scenarios(url: str, host: str, port: int, args, rx16k_fail: list[str]) -> dict:
    out: dict = {}
    for rnd in range(args.rounds):
        for name in args.scenarios.split(","):
            t0 = time.monotonic()
            try:
                if name == "big":
                    what = asyncio.run(big_record(url, args.big_bytes))
                elif name == "burst":
                    what = asyncio.run(burst(url, 4, 4096))
                elif name == "rx16k":
                    what = rx16k(host, port)
                    if not what.startswith(f"{PING_RECORD_PINGS}/{PING_RECORD_PINGS} "):
                        rx16k_fail.append(f"r{rnd}: {what}")
                elif name == "abandon":
                    what = abandon(host, port, 4)
                elif name == "preconnect":
                    what = preconnect(host, port, 2, 6.0)
                elif name == "hold":
                    what = asyncio.run(hold_two_and_dial(url, 2.0))
                elif name == "close":
                    what = asyncio.run(close_cycles(url, 6))
                else:
                    raise HarnessError(f"unknown scenario {name}")
            except Exception as e:  # noqa: BLE001 — the scenario's failure is data
                what = f"{type(e).__name__}: {e}"
            rec = asyncio.run(recover(url, args.recover))
            key = f"r{rnd}:{name}"
            out[key] = {"what": what, "recover_s": rec, "took_s": round(time.monotonic() - t0, 1)}
            print(f"[{key}] {what}; fresh client in {rec} s", flush=True)
    return out


def run(args) -> int:
    res = Reservation(server=args.server, owner=args.owner, sku="esp32c6", device=args.device)
    result: dict = {}
    link: dict = {}
    errs: list[str] = []
    rx16k_fail: list[str] = []
    try:
        bundle = _bundle(args)
        res.acquire()
        creds = res.wifi()
        if not creds:
            raise HarnessError("the rig serves no provisioning AP (`hitl wifi`)")
        boot = flash(res, bundle, args.monitor_seconds)
        m = _BLE_MAC_RE.search(boot)
        ble_mac = m.group(1).lower() if m else ""
        redirect = provision_dut(res, creds[0], creds[1], args.improv_timeout)
        host, port = dut_target(redirect, "wss")
        with res.forward(host, port) as local_port:
            url = f"wss://localhost:{local_port}/ws"
            first = asyncio.run(recover(url, hitl_ws.CONNECT_SETTLE))
            print(f"[ws] first answer after {first} s", flush=True)
            if args.rounds > 0:
                result = run_scenarios(url, "localhost", local_port, args, rx16k_fail)
        if args.link_seconds > 0:
            link = link_phases(res, host, ble_mac, args.link_seconds)
        time.sleep(args.tail_seconds)
    except (HarnessError, ReserveError) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        errs.append(str(e))
    finally:
        res.release()
    errs += [f"16 KB TLS record not taken: {w}" for w in rx16k_fail]
    for k, v in result.items():
        if v["recover_s"] is None:
            errs.append(f"{k}: no fresh client within {args.recover:g} s after: {v['what']}")
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as f:
            json.dump({"scenarios": result, "link": link, "errors": errs}, f, indent=1)
    if args.serial_out:
        with open(args.serial_out, "w", encoding="utf-8") as f:
            f.write("\n".join(res.serial_logs.values()))
    for e in errs:
        print(f"FAIL: {e}", file=sys.stderr)
    if errs:
        print(res.serial_tail(), file=sys.stderr)
        return 0 if args.no_assert else 1
    print("PASS", flush=True)
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--bundle")
    ap.add_argument("--monitor-seconds", type=float, default=12.0)
    ap.add_argument("--improv-timeout", type=float, default=60.0)
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--scenarios", default=",".join(SCENARIOS))
    ap.add_argument("--big-bytes", type=int, default=12000)
    ap.add_argument("--recover", type=float, default=15.0)
    ap.add_argument("--link-seconds", type=float, default=0.0, help="ping phases (idle / BLE held)")
    ap.add_argument("--tail-seconds", type=float, default=5.0)
    ap.add_argument("--json-out")
    ap.add_argument("--serial-out")
    ap.add_argument("--no-assert", action="store_true")
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
