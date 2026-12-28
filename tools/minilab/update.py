#!/usr/bin/env python3
"""TEST ONLY: updates a Splanc lamp over Wi-Fi with a signed package, and gives it the test mesh's key.

    bazel run //tools/minilab:update -- status --host 192.0.2.7
    bazel run //tools/minilab:update -- install --host 192.0.2.7 --package /path/x.ota
    bazel run //tools/minilab:update -- join --host 192.0.2.7

install: the lamp restarts into its recovery program, takes the package, starts it, and this
waits until the lamp says the new firmware is healthy. If it doesn't become healthy the lamp
goes back to the recovery program, which stays on the Wi-Fi: run install again with a good
package. An interrupted transfer continues where it was. Settings stay.

join: puts the lamp into the recorder's test mesh (the key in ~/.splanc-minilab/key, made if
missing); the lamp keeps it and rejoins after every start. The key is sent over the lamp's
encrypted connection and never printed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import ssl
import sys
import time

import ota_core as oc
import websockets

# This folder before tools/: there "minilab" is the folder itself, a package under bazel run.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from minilab import KEYFILE, load_key  # noqa: E402

pb = oc.pb


class Lamp:
    """ota_core.Link straight to a lamp's address (the certificate is the lamp's own)."""

    def __init__(self, host: str, port: int = 443):
        self.url = "wss://%s:%d/ws" % (host, port)
        self.sock = None

    async def open(self, deadline: float):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        last: Exception | None = None
        while time.monotonic() < deadline:
            left = max(3.0, min(25.0, deadline - time.monotonic()))
            try:
                self.sock = await websockets.connect(
                    self.url, ssl=ctx, max_size=2**22, open_timeout=left
                )
                await self.send(oc.client(hello=pb.Hello(client="minilab", app_version="1")))
                end = time.monotonic() + left
                while time.monotonic() < end:
                    arm, msg = oc.server(await self.recv(left))
                    if arm == "welcome":
                        return msg
                last = TimeoutError("no welcome")
            except Exception as e:  # noqa: BLE001 (it is restarting: try again)
                last = e
            await self.close()
            await asyncio.sleep(1.5)
        raise TimeoutError("no answer from the lamp (%s: %s)" % (type(last).__name__, last))

    async def send(self, frame: bytes) -> None:
        try:
            await self.sock.send(frame)
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def recv(self, timeout: float) -> bytes:
        try:
            return await asyncio.wait_for(self.sock.recv(), timeout=timeout)
        except asyncio.TimeoutError as e:
            raise TimeoutError("no reply") from e
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def close(self) -> None:
        s, self.sock = self.sock, None
        if s is not None:
            try:
                await asyncio.wait_for(s.close(), timeout=5)
            except Exception:  # noqa: BLE001
                pass


async def status(lamp: Lamp, within: float = 60) -> dict:
    w = await lamp.open(time.monotonic() + within)
    try:
        out = {"fw": w.fw_version, "recovery_program": oc.in_loader(w)}
        out["ota"] = oc.status_dict(await oc.rpc(lamp, oc.client(get_ota_status=pb.GetOtaStatus())))
        if not oc.in_loader(w):
            m = await oc.rpc(lamp, oc.client(get_mesh=pb.GetMesh()), "mesh")
            s = m.state
            out["mesh"] = {
                "on": s.on,
                "phase": s.phase,
                "mesh_id": "%08x" % s.mesh_id,
                "channel": s.channel,
                "members": len(s.members),
            }
        return out
    finally:
        await lamp.close()


async def install(lamp: Lamp, pkg: bytes, expect_healthy: bool = True) -> oc.PushResult:
    last = [0.0]

    def progress(phase: str, info: dict) -> None:
        now = time.monotonic()
        if phase == "transfer" and info["offset"] < info["size"] and now - last[0] < 5:
            return
        last[0] = now
        print(phase, json.dumps(info, default=str), flush=True)

    return await oc.push(
        lamp, pkg, allow_downgrade=True, progress=progress, expect_healthy=expect_healthy
    )


async def join(lamp: Lamp, keyfile: str) -> dict:
    mesh_id, site = load_key(keyfile)
    await lamp.open(time.monotonic() + 60)
    try:
        p = pb.MeshProvision(mesh_id=int(mesh_id, 16), site_secret=bytes.fromhex(site), force=True)
        m = await oc.rpc(lamp, oc.client(mesh_admin=pb.MeshAdmin(provision=p)), "mesh")
        return {"error": int(m.admin.error)}
    finally:
        await lamp.close()


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("what", choices=("status", "install", "join"))
    ap.add_argument("--host", required=True, help="the lamp's address")
    ap.add_argument("--port", type=int, default=443, help=argparse.SUPPRESS)
    ap.add_argument("--package", help="install: the signed .ota file")
    ap.add_argument("--key", default=KEYFILE, help=argparse.SUPPRESS)
    a = ap.parse_args()
    lamp = Lamp(a.host, a.port)
    try:
        if a.what == "status":
            print(json.dumps(asyncio.run(status(lamp)), indent=1, default=str))
        elif a.what == "join":
            r = asyncio.run(join(lamp, os.path.expanduser(a.key)))
            print("joined" if r["error"] == 0 else "refused: %s" % r)
            return int(r["error"] != 0)
        else:
            if not a.package:
                ap.error("install needs --package")
            with open(os.path.expanduser(a.package), "rb") as f:
                pkg = f.read()
            r = asyncio.run(install(lamp, pkg))
            times = (r.transfer_s or 0, r.healthy_s or 0)
            print(
                "%s: version %s, transfer %.0f s, healthy after %.0f s"
                % (r.outcome, r.version, *times)
            )
    except (oc.OtaError, TimeoutError, OSError) as e:
        print("FAILED: %s" % e)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
