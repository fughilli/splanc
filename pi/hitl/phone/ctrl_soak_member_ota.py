"""ota_member: a mesh member updates over the air while the phone drives the gateway.

The app only updates the lamp it is connected to, so this is a second client (another
phone, the agent, a scheduled update) updating a member while the user keeps moving
sliders through the gateway. The gateway's mesh loses that member for the update and
gets it back; the phone->gateway control link must not notice.

The env runner on the Mac has no protobuf, so it only asks: it logs a request line
(`request_line`) and carries on hammering. The orchestrator (ctrl_soak.py, which has
ota_core + the generated proto) follows that log, sees the request, and pushes the
package to the member over wss through a tunnel (`Pusher`). Each outcome is written to
<run_dir>/ota_member-<n>.json and logged.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import ssl
import threading
import time
from typing import Callable

REQUEST_RE = re.compile(r"OTA_MEMBER_REQUEST n=(\d+) scenario=(\d+) target=(\S+) ip=(\S+)")


def request_line(n: int, scenario: int, target: str, ip: str) -> str:
    return f"OTA_MEMBER_REQUEST n={n} scenario={scenario} target={target} ip={ip}"


def parse_request(line: str) -> dict | None:
    m = REQUEST_RE.search(line)
    if not m:
        return None
    return {"n": int(m[1]), "scenario": int(m[2]), "target": m[3], "ip": m[4]}


class WssLink:
    """ota_core.Link over wss to a local port (a tunnel to the member's :443)."""

    def __init__(self, port_fn: Callable[[], int]) -> None:
        self.port_fn = port_fn
        self.sock = None

    async def open(self, deadline: float):
        import ota_core as oc
        import websockets

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        last: BaseException | None = None
        while time.monotonic() < deadline:
            try:
                port = await asyncio.to_thread(self.port_fn)
                left = max(3.0, min(25.0, deadline - time.monotonic()))
                self.sock = await websockets.connect(
                    f"wss://127.0.0.1:{port}/ws", ssl=ctx, max_size=2**22, open_timeout=left
                )
                await self.sock.send(
                    oc.client(hello=oc.pb.Hello(client="ctrl_soak_ota", app_version="1"))
                )
                while True:
                    arm, msg = oc.server(await asyncio.wait_for(self.sock.recv(), timeout=left))
                    if arm == "welcome":
                        return msg
            except BaseException as e:  # noqa: BLE001 — the lamp is rebooting; retry
                if isinstance(e, (KeyboardInterrupt, SystemExit)):
                    raise
                last = e
                await self.close()
                await asyncio.sleep(1.5)
        raise TimeoutError(f"no welcome ({type(last).__name__}: {last})")

    async def send(self, frame: bytes) -> None:
        import ota_core as oc

        try:
            await self.sock.send(frame)
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def recv(self, timeout: float) -> bytes:
        import ota_core as oc

        try:
            return await asyncio.wait_for(self.sock.recv(), timeout=timeout)
        except asyncio.TimeoutError:
            raise TimeoutError("recv")
        except Exception as e:  # noqa: BLE001
            raise oc.LinkDropped(str(e)) from e

    async def close(self) -> None:
        if self.sock is not None:
            try:
                await asyncio.wait_for(self.sock.close(), timeout=5)
            except Exception:  # noqa: BLE001
                pass
            self.sock = None


def push(port_fn: Callable[[], int], pkg: bytes, log=print) -> dict:
    """One update of the lamp behind `port_fn`; returns its outcome (never raises)."""
    import ota_core as oc

    t0 = time.time()
    phases: list[tuple[float, str]] = []

    def progress(phase: str, _info: dict) -> None:
        if not phases or phases[-1][1] != phase:
            phases.append((round(time.time() - t0, 1), phase))

    out: dict = {"t0": t0}
    try:
        r = asyncio.run(oc.push(WssLink(port_fn), pkg, allow_downgrade=True, progress=progress))
        out.update({"outcome": "ok", "result": {k: v for k, v in vars(r).items()}})
    except Exception as e:  # noqa: BLE001
        out.update({"outcome": "failed", "error": f"{type(e).__name__}: {str(e)[:300]}"})
    out["s"] = round(time.time() - t0, 1)
    out["phases"] = phases
    log(f"ota_member: {out['outcome']} in {out['s']}s {out.get('error', '')}")
    return out


class Pusher:
    """Follows the runner's log lines; each request starts one push in a thread.
    `forward(ip)` is a context manager giving a local port tunnelled to ip:443."""

    def __init__(self, pkg: bytes, forward, out_dir: str, log=print) -> None:
        self.pkg = pkg
        self.forward = forward
        self.out_dir = out_dir
        self.log = log
        self.threads: list[threading.Thread] = []
        self.results: list[dict] = []

    def feed(self, line: str) -> None:
        req = parse_request(line)
        if not req:
            return
        th = threading.Thread(target=self._run, args=(req,), daemon=True)
        th.start()
        self.threads.append(th)

    def _run(self, req: dict) -> None:
        self.log(f"ota_member #{req['n']}: updating {req['target']} ({req['ip']})")
        try:
            with self.forward(req["ip"]) as port:
                res = push(lambda: port, self.pkg, self.log)
        except Exception as e:  # noqa: BLE001 — the tunnel itself
            res = {"outcome": "failed", "error": f"tunnel: {type(e).__name__}: {e}"}
        res.update(req)
        self.results.append(res)
        with open(os.path.join(self.out_dir, f"ota_member-{req['n']}.json"), "w") as f:
            json.dump(res, f, indent=1, default=str)

    def join(self, timeout: float) -> None:
        end = time.monotonic() + timeout
        for th in self.threads:
            th.join(max(0.0, end - time.monotonic()))
