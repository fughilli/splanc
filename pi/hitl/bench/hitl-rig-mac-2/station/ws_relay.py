"""Plain-ws -> wss relay for the hitl-rig-mac-2 tripod phones (scratch, bench-only).

Chrome 158 on Android refuses a self-signed player's wss even after the https
warning is clicked through (net::ERR_CERT_AUTHORITY_INVALID on the socket). The
phone instead dials ws://127.0.0.1:<port>/ws (adb-reversed to this Mac), and this
relays each connection to the fixture's wss, which is reached from the Mac.

  python3 ws_relay.py 127.0.0.1 8765 wss://192.168.100.184/ws
"""

import asyncio
import ssl
import sys

import websockets

host, port, upstream = sys.argv[1], int(sys.argv[2]), sys.argv[3]
ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE  # the fixture's self-signed cert; LAN-only, bench-only


async def pump(src, dst):
    async for msg in src:
        await dst.send(msg)


async def handle(client):
    print(f"[relay] phone connected; dialing {upstream}", flush=True)
    try:
        async with websockets.connect(upstream, ssl=ctx, max_size=None, open_timeout=10) as up:
            done, pending = await asyncio.wait(
                [asyncio.create_task(pump(client, up)), asyncio.create_task(pump(up, client))],
                return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()
    except Exception as e:  # noqa: BLE001
        print(f"[relay] session ended: {e!r}", flush=True)
    print("[relay] phone disconnected", flush=True)


async def main():
    async with websockets.serve(handle, host, port, max_size=None):
        print(f"[relay] ws://{host}:{port}/ws -> {upstream}", flush=True)
        await asyncio.Future()


asyncio.run(main())
