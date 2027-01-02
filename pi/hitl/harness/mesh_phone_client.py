"""A phone's way into each lamp, over and over — runs INSIDE a rig reservation container
(mesh_phone_in): scan for the lamp, connect, say hello over the player transport, leave.

    python3 mesh_phone_client.py --addresses <mac,mac> --tries 5 --limit-s 30 --seed 7

Per try one JSON line {"address", "ok", "s", "error"}: `s` from the first scan to the lamp's
answer. Tries take the lamps in turn, a random 1-8 s apart. The rig's Bluetooth adapter is
shared: each try holds its lock, and the wait for it isn't counted."""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import random
import sys
import time

import hitl_improv as hi
from mesh_ble_hold import _player_hello


async def one(address: str, hello: bytes, limit_s: float) -> dict:
    t0 = time.monotonic()
    err = "not advertising"
    while (left := limit_s - (time.monotonic() - t0)) > 0:
        try:
            dev, _ = await asyncio.wait_for(hi.find(address, "", scan_seconds=2.0), left)
            if dev is None:
                continue
            left = limit_s - (time.monotonic() - t0)
            client = await asyncio.wait_for(
                hi._connect(dev, tries=6, connect_timeout=12.0), max(1, left)
            )
        except Exception as e:  # noqa: BLE001 - tried again until the limit
            err = f"{type(e).__name__}: {e}"[:120]
            continue
        try:
            ok = await _player_hello(client, hello)
        except Exception as e:  # noqa: BLE001
            ok, err = False, f"{type(e).__name__}: {e}"[:120]
        s = time.monotonic() - t0
        try:
            await client.disconnect()
        except Exception:  # noqa: BLE001
            pass
        if ok:
            return {"address": address, "ok": s <= limit_s, "s": round(s, 1), "error": ""}
        err = err if err != "not advertising" else "no answer"
    return {"address": address, "ok": False, "s": round(time.monotonic() - t0, 1), "error": err}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--addresses", required=True)
    ap.add_argument("--tries", type=int, default=5, help="per lamp")
    ap.add_argument("--limit-s", type=float, default=30.0)
    ap.add_argument("--hello-b64", required=True)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    rnd, hello = random.Random(a.seed), base64.b64decode(a.hello_b64)
    for _ in range(a.tries):
        for address in a.addresses.split(","):
            with hi._adapter_lock():
                print(json.dumps(asyncio.run(one(address, hello, a.limit_s))), flush=True)
            time.sleep(rnd.uniform(1, 8))
    return 0


if __name__ == "__main__":
    sys.exit(main())
