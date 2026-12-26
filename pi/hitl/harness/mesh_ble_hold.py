"""Hold a BLE central connection to a DUT — runs INSIDE a rig reservation container, for
the mesh spike's coex measurement (docs/design/mesh.md §4.3: the gateway's radio serves a
BLE connection and the mesh channel at once).

    python3 mesh_ble_hold.py --address <ble mac> --seconds N

Connects (with hitl_improv's retrying connect, under the rig's BLE-adapter lock), prints
`ble-hold: connected` once the link is up, holds it N seconds, disconnects and prints
`ble-hold: done connected_s=<s>` (or `ble-hold: failed <error>`). Ships with
hitl_improv.py + improv.py.

`--player-hello-b64 <frame>` makes it a live player session (a kiosk visitor, the app's
offline link): it sends that encoded hello over the BLE player transport and waits for the
reply (`ble-hold: player used` / `ble-hold: player no reply`). The lamp keeps such a link
when a wss client connects; a bare link, the one Improv provisioning leaves, it ends at the
wss handshake (netstack_transport.cpp serve_slot, #192).
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import struct
import sys
import time

import hitl_improv as hi

# Player-transport GATT UUIDs (hitl_ble_player.py; improv_ble.cpp / bleTransport.ts).
PLAYER_RX = "9f5b0001-8a2e-4c1d-9b3a-1f0e2d3c4b5a"  # app -> device (write)
PLAYER_TX = "9f5b0002-8a2e-4c1d-9b3a-1f0e2d3c4b5a"  # device -> app (notify)
WRITE_CHUNK = 180


async def _player_hello(client, hello: bytes, timeout: float = 8.0) -> bool:
    """One request over the player transport (length-prefixed frame); True on a reply."""
    got = asyncio.Event()
    await client.start_notify(PLAYER_TX, lambda _s, _d: got.set())
    wire = struct.pack(">I", len(hello)) + hello
    for off in range(0, len(wire), WRITE_CHUNK):
        await client.write_gatt_char(PLAYER_RX, wire[off : off + WRITE_CHUNK], response=True)
    try:
        await asyncio.wait_for(got.wait(), timeout)
        return True
    except asyncio.TimeoutError:
        return False


async def _hold(address: str, seconds: float, hello: bytes | None = None) -> int:
    dev, name = await hi.find(address, "", scan_seconds=6.0)
    if dev is None:
        print(f"ble-hold: failed {address} not advertising", flush=True)
        return 2
    client = await hi._connect(dev, tries=6, connect_timeout=12.0)
    t0 = time.monotonic()
    print(f"ble-hold: connected {name}", flush=True)
    dropped = False
    try:
        if hello is not None:
            ok = await _player_hello(client, hello)
            print(f"ble-hold: player {'used' if ok else 'no reply'}", flush=True)
        while time.monotonic() - t0 < seconds:
            await asyncio.sleep(0.5)
            if not client.is_connected:
                dropped = True
                break
    finally:
        held = time.monotonic() - t0
        try:
            await client.disconnect()
        except Exception:  # noqa: BLE001
            pass
    print(f"ble-hold: done connected_s={held:.1f} dropped={int(dropped)}", flush=True)
    return 1 if dropped else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--address", required=True)
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--player-hello-b64", default=None, help="hold a live player session")
    a = ap.parse_args()
    hello = base64.b64decode(a.player_hello_b64) if a.player_hello_b64 else None
    try:
        with hi._adapter_lock():
            return asyncio.run(_hold(a.address, a.seconds, hello))
    except Exception as e:  # noqa: BLE001
        print(f"ble-hold: failed {type(e).__name__}: {e}", flush=True)
        return 2


if __name__ == "__main__":
    sys.exit(main())
