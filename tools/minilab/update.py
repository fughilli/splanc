#!/usr/bin/env python3
"""TEST ONLY: updates a Splanc lamp over Wi-Fi with a signed package, and gives it the test mesh's key.

    bazel run //tools/minilab:update -- status --host 192.0.2.7
    bazel run //tools/minilab:update -- install --host 192.0.2.7 --package /path/x.ota
    bazel run //tools/minilab:update -- join --host 192.0.2.7

    bazel run //tools/minilab:update -- ranges --host 192.0.2.7 --out run-01/ranges.jsonl
    bazel run //tools/minilab:update -- restart --host 192.0.2.7 --times 20 --every 120
    bazel run //tools/minilab:update -- publish --host 192.0.2.7 --prefix rock/

ranges: every 10 s, what the lamp at --host knows of the whole mesh: each pair's range as each
end measured it, and how long each lamp has been running. One lamp is enough, also for pairs it
is not part of (the lamps tell each other every 10 s), and whether three ranges contradict each
other. Changes nothing. One lamp takes one Wi-Fi client at a time: close the live view first.
Until Ctrl-C or --seconds.

restart: a plain restart of the app, needs the lab image from its restart command on. Stops at
the first lamp that doesn't come back.

install: the lamp restarts into its recovery program, takes the package, starts it, and this
waits until the lamp says the new firmware is healthy. If it doesn't become healthy the lamp
goes back to the recovery program, which stays on the Wi-Fi: run install again with a good
package. An interrupted transfer continues where it was. Settings stay.

publish: how the lamp publishes its topics (motion sensor, driver) to the lamps around it: the
name put in front, and the rate. The lamp sends no answer to this; "sent" means that it was
still answering afterwards.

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
import triangles  # noqa: E402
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
            out["board_temp_c"] = None  # an extra: status works without it
            try:
                ask = oc.client(get_board_power=pb.GetBoardPower())
                p = await oc.rpc(lamp, ask, "board_power_state", timeout=8)
                out["board_temp_c"] = p.temp_mdeg / 1000 if p.supported else None
            except (oc.OtaError, TimeoutError) as e:
                print("board temperature not available: %s" % e)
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


async def publish(lamp: Lamp, prefix: str, hz: int) -> None:
    await lamp.open(time.monotonic() + 60)
    try:
        t = pb.TopicPublish(set=True, hz=hz, prefix=prefix)
        await lamp.send(oc.client(set_topic=pb.SetTopic(publish=t)))
        await oc.rpc(lamp, oc.client(get_mesh=pb.GetMesh()), "mesh")
    finally:
        await lamp.close()


async def mesh(lamp: Lamp) -> dict:
    """Everybody's ranges and uptime as one lamp knows them (it stays connected)."""
    pairs, up, at, cal = [], {}, 0, []

    def links(node: int, ns, age_ms: int) -> None:
        for n in ns:
            if n.HasField("range_m"):
                cal.append(n.range_calibrated)
                pairs.append(
                    {
                        "from": "%04x" % node,
                        "to": "%04x" % n.node,
                        "m": round(n.range_m, 3),
                        # From image 910009 on: the scatter of the better direction (over 0.5:
                        # doubtful; 2.55: not judged yet or impossible). Before: a standard error.
                        "quality_m": round(n.range_sigma_m, 3),
                        "phase": [n.range_phase_self, n.range_phase_peer],
                        "age_ms": age_ms,
                    }
                )

    while True:
        ask = pb.GetMesh(topology=True, topology_from=at)
        s = (await oc.rpc(lamp, oc.client(get_mesh=ask), "mesh")).state
        if at == 0:
            links(s.node, s.neighbours, 0)
        for m in s.members:
            up["%04x" % m.node] = {"s": m.uptime_s, "age_ms": m.seen_ms_ago, "heap_min": m.heap_min}
            if m.neighbours:
                links(m.node, m.neighbours, m.topology_ms_ago)
        if s.topology_next <= at:
            return {
                "me": "%04x" % s.node,
                "channel": s.channel,
                "calibrated": bool(cal) and all(cal),
                "pairs": pairs,
                "members": up,
            }
        at = s.topology_next


async def ranges(lamp: Lamp, out: str | None, every: float, seconds: float) -> None:
    end = time.monotonic() + seconds if seconds else float("inf")
    f = open(out, "a", encoding="utf-8") if out else None
    while time.monotonic() < end:
        try:
            if lamp.sock is None:
                await lamp.open(time.monotonic() + 60)
            r = {"t": time.time(), **await mesh(lamp)}
            r["triangles"] = triangles.broken(r["pairs"], r["calibrated"])
        except (oc.OtaError, TimeoutError, OSError) as e:
            r = {"t": time.time(), "error": str(e)[:120]}
            await lamp.close()
        if f:
            f.write(json.dumps(r) + "\n")
            f.flush()
        show = ["%s>%s %.2f m" % (p["from"], p["to"], p["m"]) for p in r.get("pairs", [])]
        for t in r.get("triangles", []):
            show.append("CAN'T ALL BE TRUE: %s (%.1f m over)" % ("-".join(t["lamps"]), t["over_m"]))
        print(
            time.strftime("%H:%M:%S"),
            "  ".join(show) or r.get("error", "no ranges yet"),
            flush=True,
        )
        await asyncio.sleep(every)


async def restart(lamp: Lamp, times: int, every: float) -> int:
    for i in range(times):
        t = time.time()
        await lamp.open(time.monotonic() + 60)
        try:
            ask = pb.OtaReboot(target=pb.OtaReboot.TARGET_APP)
            s = await oc.rpc(lamp, oc.client(ota_reboot=ask))
        finally:
            await lamp.close()
        if s.state != pb.OtaStatus.STATE_REBOOTING:
            print("not restarted: %s" % (s.error or "this image has no restart command"))
            return 1
        await asyncio.sleep(5)
        x = await status(lamp, 180)
        back = time.time() - t
        ok = not x["recovery_program"]
        word = "back" if ok else "in the RECOVERY PROGRAM"
        print("restart %d at %.3f: %s after %.0f s" % (i + 1, t, word, back), flush=True)
        if not ok:
            return 1
        if i + 1 < times:
            await asyncio.sleep(max(0.0, every - back))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("what", choices=("status", "install", "join", "ranges", "restart", "publish"))
    ap.add_argument("--host", required=True, help="the lamp's address")
    ap.add_argument("--port", type=int, default=443, help=argparse.SUPPRESS)
    ap.add_argument("--package", help="install: the signed .ota file")
    ap.add_argument("--key", default=KEYFILE, help=argparse.SUPPRESS)
    ap.add_argument("--out", help="ranges: also append to this file")
    ap.add_argument("--seconds", type=float, default=0, help="ranges: stop after this long")
    ap.add_argument("--times", type=int, default=1, help="restart: this often")
    ap.add_argument("--every", type=float, help="seconds (ranges: 10; restart: 120)")
    ap.add_argument("--prefix", default="rock/", help="publish: put before every topic name")
    ap.add_argument("--hz", type=int, default=20, help="publish: values a second, 0 to 50")
    a = ap.parse_args()
    lamp = Lamp(a.host, a.port)
    try:
        if a.what == "status":
            print(json.dumps(asyncio.run(status(lamp)), indent=1, default=str))
        elif a.what == "ranges":
            asyncio.run(ranges(lamp, a.out, a.every or 10, a.seconds))
        elif a.what == "restart":
            return asyncio.run(restart(lamp, a.times, a.every or 120))
        elif a.what == "publish":
            asyncio.run(publish(lamp, a.prefix, a.hz))
            print("sent: prefix %r, %d a second" % (a.prefix, a.hz))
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
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
