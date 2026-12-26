#!/usr/bin/env python3
"""Put the COIL's reference map back on the player, if it isn't already there.

A mapping run can leave the player holding whatever that run solved. This reads the
stored map back (get_stored_map), compares its map_id with the reference bundle's
(a MappingBundle .binpb, as the app exports), and when they differ uploads the
reference OutputMap as a sharded submit_map, the way the app does
(web/src/net/client.ts sendChunked; pi/hitl/harness/hitl_map_upload.py). A new map
makes the player drop its stored topology; the reference bundle has none.

Only needs `websockets`: the few envelope fields are encoded by hand (field numbers
from shared/protocol/proto/ledmapper.proto), and the map itself is the bundle's
OutputMap bytes, unchanged.

    restore_map.py --ws wss://192.168.100.184/ws --bundle coil_reference.binpb [--force]

Exit 0: the reference map is on the player (already, or uploaded). 1: failed.
"""

from __future__ import annotations

import argparse
import asyncio
import ssl
import sys

import websockets

CHUNK = 4096  # must match web/src/net/client.ts CHUNK_BYTES

# ClientMessage arms / ServerMessage arms
C_HELLO, C_SUBMIT_MAP, C_GET_STORED_MAP, C_UPLOAD_CHUNK = 1, 13, 20, 29
S_WELCOME, S_RESULT_READY, S_ERROR, S_STORED_MAP_CHUNK, S_CHUNK_ACK = 1, 8, 9, 15, 18


def varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def f_bytes(field: int, data: bytes) -> bytes:
    return varint(field << 3 | 2) + varint(len(data)) + data


def f_int(field: int, n: int) -> bytes:
    return varint(field << 3) + varint(n)


def fields(buf: bytes) -> list[tuple[int, int | bytes]]:
    """Top-level (field, value) pairs: ints for varints, bytes for length-delimited."""
    out, i = [], 0
    while i < len(buf):
        key, i = _rv(buf, i)
        f, wt = key >> 3, key & 7
        if wt == 0:
            v, i = _rv(buf, i)
        elif wt == 2:
            n, i = _rv(buf, i)
            v, i = buf[i : i + n], i + n
        elif wt == 1:
            v, i = buf[i : i + 8], i + 8
        elif wt == 5:
            v, i = buf[i : i + 4], i + 4
        else:
            raise ValueError(f"wire type {wt}")
        out.append((f, v))
    return out


def _rv(buf: bytes, i: int) -> tuple[int, int]:
    n = shift = 0
    while True:
        b = buf[i]
        i += 1
        n |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return n, i


def first(buf: bytes, field: int, default=None):
    for f, v in fields(buf):
        if f == field:
            return v
    return default


def map_id(output_map: bytes) -> str:
    return (first(output_map, 1, b"") or b"").decode()


async def rpc(sock, frame: bytes, expect: int, timeout: float = 15.0) -> bytes:
    await sock.send(frame)
    while True:
        raw = await asyncio.wait_for(sock.recv(), timeout=timeout)
        if isinstance(raw, str):
            continue
        for f, v in fields(raw):
            if f == expect:
                return v
            if f == S_ERROR:
                raise RuntimeError(f"player error: {v!r}"[:300])


async def stored_map_id(sock) -> str:
    got = b""
    while True:
        chunk = await rpc(
            sock, f_bytes(C_GET_STORED_MAP, f_int(1, len(got)) + f_int(2, 1024)), S_STORED_MAP_CHUNK
        )
        total = first(chunk, 1, 0)
        data = first(chunk, 3, b"")
        if not data:
            break
        got += data
        if len(got) >= total:
            break
    om = first(got, 1, b"") if got else b""
    return map_id(om) if om else ""


async def run(ws: str, bundle: bytes, force: bool) -> bool:
    om = first(bundle, 1)
    if not om:
        print("reference bundle has no map", file=sys.stderr)
        return False
    want = map_id(om)
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    async with websockets.connect(
        ws, ssl=ctx if ws.startswith("wss:") else None, max_size=2**22, open_timeout=15
    ) as sock:
        await rpc(sock, f_bytes(C_HELLO, f_bytes(1, b"hitl-station") + f_bytes(2, b"1")), S_WELCOME)
        have = await stored_map_id(sock)
        if have == want and not force:
            print(f"reference map {want} already on the player")
            return True
        frame = f_bytes(C_SUBMIT_MAP, f_bytes(1, om))
        upload_id = 7
        n = (len(frame) + CHUNK - 1) // CHUNK
        for seq in range(n):
            last = seq == n - 1
            part = frame[seq * CHUNK : (seq + 1) * CHUNK]
            body = (
                f_int(1, upload_id)
                + f_int(2, seq)
                + (f_int(3, 1) if last else b"")
                + f_bytes(5, part)
            )  # kind MAP = 0 (default, omitted)
            reply = await rpc(
                sock,
                f_bytes(C_UPLOAD_CHUNK, body),
                S_RESULT_READY if last else S_CHUNK_ACK,
                timeout=30,
            )
            if last:
                got = map_id(reply) if reply else ""
                print(
                    f"uploaded reference map {want} over {have or 'none'} "
                    f"({len(frame)} B, {n} windows) -> result_ready {got}"
                )
                return got == want
    return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ws", required=True)
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    ok = asyncio.run(run(a.ws, open(a.bundle, "rb").read(), a.force))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
