"""A long run of one mesh: an ESP32-P4 lamp and two C6 lamps on the given images, rendering,
for hours, with a command to every lamp every 10 s.

  setup     USB-flash every lamp (--erase-fs), Improv onto the rig AP, a map on each
  form      mesh_admin provision on all (this run's mesh id, site secret and admin key: a
            closed mesh); every lamp a member and time-synced; one effect shared to all
  soak      every --period s one mesh_send{set_brightness} to all with answers, entering the
            mesh through each lamp in turn, so every link carries commands both ways; every
            minute each lamp's own view of the mesh (member, synced, list complete); every
            lamp's console read as it grows
  leave     every lamp leaves the mesh

Pass marks (mesh_soak_core): no restart, always in the mesh, no low mark down by more than
1 KB after the first hour, no lamp silent for more than 30 s. Missed commands, Wi-Fi key and
lease renewals and slow loop passes are counted per hour. A renewal the network did not do in
the time is reported as not shown.

The run gives its boards back when a reservation has waited on the rig for --yield-after s,
or when the rig ends its hold. results.json and summary.txt under --out are rewritten every
minute, and the consoles are appended as they are read, so whatever ran is a usable result.
Exit: 0 the full time and every mark passed, 1 a mark failed, 3 ended early without a fault.

    bazel run //pi/hitl/harness:mesh_soak -- --units <p4> <c6> <c6> --server http://<rig>:8087 \\
        --p4-tar <p4 flash bundle> --c6-tar <c6 flash bundle> --soak-seconds 18000 --out <dir>
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import secrets
import shlex
import signal
import sys
import time
import traceback
from contextlib import ExitStack

import hitl_p4_mesh_member as mm
import hitl_p4_release_gate as rg
import mesh_soak_core as core
from hitl_client import RigLost, _get
from log_time import stamped
from mesh_gang import acquire_gang
from mesh_join_admin_core import admin_error

LABELS = ("p4", "c6-a", "c6-b")
GRANT_S = 3600  # an admin session's grant; taken anew before it runs out
RENEW_S = 3000
EFFECT = "soak"

# Every capture log's bytes from an offset on, without stopping the logger.
TAIL = (
    "import base64,json,os,sys\n"
    "d=sys.argv[1]; at=json.loads(sys.argv[2]); out={}\n"
    "for n in sorted(os.listdir(d)):\n"
    " if n.endswith('.log'):\n"
    "  f=open(os.path.join(d,n),'rb')\n"
    "  if at is None: out[n]=[f.seek(0,2),'']; continue\n"
    "  o=at.get(n,0); f.seek(o); b=f.read(1<<20); b=b[:b.rfind(b'\\n')+1]\n"
    "  out[n]=[o+len(b),base64.b64encode(b).decode()]\n"
    "print(json.dumps(out))\n"
)


def log(msg: str) -> None:
    print(f"{time.strftime('%H:%M:%S', time.gmtime())}Z [mesh_soak] {msg}", flush=True)


class Ended(Exception):
    """The run stops early, not by a fault of a lamp."""


class Lamp:
    """One lamp of the run: its board, its app session, and what is watched about it."""

    def __init__(self, unit: mm.Unit) -> None:
        self.u = unit
        self.label = unit.label
        self.watch = core.LampWatch(unit.label)
        self.conn = None
        self.granted = 0.0
        self.node = 0
        self.opening: asyncio.Task | None = None
        self.offsets: dict[str, int] | None = None

    async def close(self) -> None:
        if self.conn is not None:
            await self.conn.close()
        self.conn = None


class Soak:
    def __init__(self, args, lamps: list[Lamp], tool, fxb: bytes, queue_length) -> None:
        self.args, self.lamps, self.tool, self.fxb = args, lamps, tool, fxb
        self.queue_length = queue_length  # () -> reservations waiting on the rig
        self.op = 1000
        self.t0 = 0.0  # monotonic, when the soak phase began
        self.started = ""
        self.ended = "not started"
        self.complete = False
        self.phases: list[rg.Phase] = []
        self.yielding = core.YieldWatch(args.yield_after)
        self.stop: str | None = None

    def now(self) -> float:
        return time.monotonic() - self.t0

    # --- setup -------------------------------------------------------------------
    async def maps(self, ph: rg.Phase) -> None:
        for lamp in self.lamps:
            u = lamp.u
            port = await asyncio.to_thread(u.port)
            u._c, w = await rg.Conn.open(port, 120, u.verify)
            try:
                if self.args.leds:
                    await u._c.call(
                        {"type": "set_led_count", "led_count": self.args.leds},
                        "led_count_state",
                        20,
                    )
                hw = await u._c.call({"type": "get_hardware_config"}, "hardware_config_state", 15)
                n = sum(int(c.get("ledCount", 0) or 0) for c in hw.get("channels", []))
                n = n or self.args.leds or mm.LEDS
                leds = [{"id": i, "xyz": [i / max(1, n - 1), 0.0, 0.0]} for i in range(n)]
                r = await u._submit_map(
                    {
                        "type": "submit_map",
                        "map": {"map_id": "__meshmap", "led_count": n, "leds": leds},
                    }
                )
                ph.check(
                    f"{u.label}_map",
                    r.get("type") == "result_ready",
                    f"{n} LEDs, firmware {w.get('fwVersion')} {str(w.get('fwGitCommit'))[:10]}",
                )
            finally:
                await u._drop()

    async def form(self) -> rg.Phase:
        ph = rg.Phase("form")
        body = {
            "mesh_id": self.tool.mesh_id,
            "site_secret": mm._b64(self.tool.new["site_secret"]),
            "admin_key": mm._b64(self.tool.new["admin_key"]),
        }
        for lamp in self.lamps:
            lamp.u.meshed = True  # it may be in the mesh from here on, even if the reply is lost
            rep = await lamp.u.flat(mm.admin_msg("provision", **body), "mesh", 15)
            lamp.u.token = (rep.get("admin") or {}).get("provisionerToken")
            err = admin_error(rep)
            ph.check(f"{lamp.label}_provision", err in (None, "MESH_ADMIN_OK"), str(err))
        end = time.monotonic() + self.args.form_timeout
        bad: dict[str, str] = {}
        while True:
            states = {x.label: await x.u.mesh_state() for x in self.lamps}
            for x in self.lamps:
                x.node = int(states[x.label].get("node", 0) or 0)
            bad = {k: p for k, s in states.items() if (p := self.problem(s))}
            if not bad or time.monotonic() > end:
                break
            await asyncio.sleep(2.0)
        ph.check("one_synced_mesh", not bad, str(bad or "every lamp a member, synced, all listed"))
        return ph

    def problem(self, state: dict) -> str:
        """What is wrong with the mesh as one lamp sees it ("" = nothing)."""
        if int(state.get("phase", 0) or 0) != 3:
            return f"not a member (phase {state.get('phase', 0)})"
        if int(state.get("sync", 0) or 0) != 2:
            return f"time not synced ({state.get('sync', 0)})"
        seen = {int(m.get("node", 0) or 0) for m in state.get("members", [])}
        missing = [x.label for x in self.lamps if x.node not in seen | {int(state.get("node", 0))}]
        return f"does not list {missing}" if missing else ""

    # --- app sessions -------------------------------------------------------------
    async def open(self, lamp: Lamp, within: float) -> None:
        """A new app session on the lamp, with the admin session a mesh_send needs."""
        port = await asyncio.to_thread(lamp.u.port)
        conn, _ = await rg.Conn.open(port, within, lamp.u.verify)
        try:
            s = (await conn.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
            session = secrets.randbits(31) | 1
            grant = self.tool.grant(
                session,
                int(s.get("node", 0)),
                mm._unb64(s.get("deviceKey")),
                int(s.get("meshS", 0)) + GRANT_S,
            )
            rep = await conn.call(
                mm.admin_msg("unlock", grant=base64.b64encode(grant).decode()), "mesh", 15
            )
            if admin_error(rep) not in (None, "MESH_ADMIN_OK"):
                raise RuntimeError(f"unlock: {admin_error(rep)}")
        except BaseException:
            await conn.close()
            raise
        lamp.conn, lamp.granted = conn, time.monotonic()

    def reopen(self, lamp: Lamp, lost: bool = True) -> None:
        """Opens the lamp's session in the background: a lamp that is gone must not keep the
        others from getting their commands."""
        if lamp.opening is not None:
            return
        if lost:
            lamp.watch.reconnects.append(round(self.now(), 1))

        async def go() -> None:
            await lamp.close()
            while True:
                try:
                    return await self.open(lamp, 20)
                except Exception as e:  # noqa: BLE001
                    log(f"{lamp.label}: no app session yet ({type(e).__name__})")
                    await asyncio.sleep(3.0)

        lamp.opening = asyncio.create_task(go())
        # An identity mismatch (not an Exception) ends the run; see soak().
        lamp.opening.add_done_callback(lambda _t: None)

    def settle(self) -> None:
        for lamp in self.lamps:
            if lamp.opening is not None and lamp.opening.done():
                task, lamp.opening = lamp.opening, None
                task.result()

    # --- the load -----------------------------------------------------------------
    async def send(self, lamp: Lamp, inner: dict, timeout_s: float) -> dict:
        """One mesh_send through `lamp`, and its result."""
        self.op += 1
        op = self.op
        msg = mm.mesh_send(inner, op, timeout_ms=int(timeout_s * 1000))
        end = time.monotonic() + timeout_s + 3.0
        rep = await lamp.conn.call(msg, "mesh", timeout_s + 3.0)
        if rep.get("type") == "error":
            raise RuntimeError(f"refused: {rep.get('code') or rep.get('message')}")
        res = rep.get("result") or {}
        while int(res.get("opId", 0) or 0) != op:
            if time.monotonic() > end:
                raise TimeoutError("no result")
            await asyncio.sleep(0.3)
            rep = await lamp.conn.call({"type": "get_mesh"}, "mesh", 5)
            res = ((rep.get("state") or {}).get("lastResult")) or {}
        return res

    async def command(self, k: int) -> None:
        """One command for every lamp, through lamp k; through the next one if that fails (its
        own miss), so one lamp's trouble is not counted as the others'."""
        got = {x.label: "no lamp took the command" for x in self.lamps}
        inner = {"type": "set_brightness", "brightness": 0.30 + 0.02 * (k % 5)}
        for i in range(len(self.lamps)):
            lamp = self.lamps[(k + i) % len(self.lamps)]
            if lamp.conn is None:
                got[lamp.label] = "no app session"
                self.reopen(lamp)
                continue
            try:
                res = await self.send(lamp, inner, 4.0)
            except Exception as e:  # noqa: BLE001
                got[lamp.label] = f"{type(e).__name__}: {e}"[:120]
                await lamp.close()
                self.reopen(lamp)
                continue
            # Its own session may just have been lost; the mesh still brought the command.
            status = {
                int(m.get("node", 0) or 0): m.get("status", "MESH_MEMBER_OK")
                for m in res.get("members", [])
            }
            for x in self.lamps:
                if x is lamp:
                    code = int(res.get("gatewayStatus", 0) or 0)
                    got[x.label] = "" if not code else f"its own answer: {code}"
                else:
                    s = status.get(x.node, res.get("error") or "not expected to answer")
                    got[x.label] = "" if s in (0, "MESH_MEMBER_OK") else f"via {lamp.label}: {s}"
            break
        t = self.now()
        for x in self.lamps:
            x.watch.command(t, not got[x.label], got[x.label])

    async def membership(self) -> None:
        for lamp in self.lamps:
            if lamp.conn is None:
                continue  # its silence is counted by the commands
            try:
                rep = await lamp.conn.call({"type": "get_mesh"}, "mesh", 8)
            except Exception:  # noqa: BLE001
                await lamp.close()
                self.reopen(lamp)
                continue
            if rep.get("state"):
                lamp.watch.membership(self.now(), self.problem(rep["state"]))

    # --- consoles -----------------------------------------------------------------
    def read_console(self, lamp: Lamp) -> None:
        cmd = f"python3 -c {shlex.quote(TAIL)} {shlex.quote(lamp.u.res._serial_dir())} "
        cmd += shlex.quote(json.dumps(lamp.offsets))
        p = lamp.u.res.ssh(cmd, capture=True, timeout=60)
        if p.returncode != 0:
            raise RuntimeError(f"console read rc={p.returncode}")
        first = lamp.offsets is None
        lamp.offsets = lamp.offsets or {}
        wall, mono = time.time(), time.monotonic()
        for name, (offset, data) in json.loads(p.stdout).items():
            lamp.offsets[name] = offset
            if first or not data:
                continue
            text = base64.b64decode(data).decode("utf-8", "replace")
            with open(os.path.join(self.args.out, f"serial-{lamp.label}.log"), "a") as f:
                f.write(text)
            # The capture stamps the time of day on the rig's clock.
            for t, line in stamped(text, near_s=wall):
                lamp.watch.line(max(0.0, mono - self.t0 - (wall - t)), line)

    async def consoles(self) -> None:
        async def one(lamp: Lamp) -> None:
            try:
                await asyncio.to_thread(self.read_console, lamp)
            except RigLost:
                raise Ended("the rig ended the hold") from None
            except Exception as e:  # noqa: BLE001 - the next read starts at the same offset
                log(f"{lamp.label}: console not read ({type(e).__name__}: {e})")

        await asyncio.gather(*(one(x) for x in self.lamps))

    async def look_at_queue(self) -> None:
        try:
            n = await asyncio.to_thread(self.queue_length)
        except Exception as e:  # noqa: BLE001
            return log(f"rig status not read ({type(e).__name__})")
        if self.yielding.wanted(self.now(), n):
            raise Ended("somebody waits for a board on this rig")

    # --- the run ------------------------------------------------------------------
    async def soak(self) -> None:
        await asyncio.gather(*(self.open(x, 60) for x in self.lamps))
        inner = {
            "type": "submit_effect",
            "effect_id": EFFECT,
            "fxb": base64.b64encode(self.fxb).decode(),
            "activate": True,
            "deck": 0,
        }
        res = await self.send(self.lamps[0], inner, 20.0)
        playing = [await x.u.playing() for x in self.lamps]
        ph = rg.Phase("effect")
        ph.check("all_play_it", playing == [EFFECT] * len(self.lamps), f"{playing} {res}"[:300])
        self.phases.append(ph)
        if ph.verdict == "FAIL":
            raise RuntimeError("the lamps do not all play the shared effect")
        await self.consoles()  # where each console stands now: setup's restarts don't count
        self.t0 = time.monotonic()
        self.started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.ended = "still running"
        log(f"soak started for {self.args.soak_seconds:.0f} s")
        queue = asyncio.create_task(self.every(self.args.read_every, self.look_at_queue))
        console = asyncio.create_task(self.every(self.args.read_every, self.consoles))
        try:
            k, minute = 0, self.args.report_every
            while self.now() < self.args.soak_seconds:
                due = (k + 1) * self.args.period
                self.settle()
                await self.command(k)
                for lamp in self.lamps:
                    if lamp.conn is not None and time.monotonic() - lamp.granted > RENEW_S:
                        self.reopen(lamp, lost=False)
                        break  # one at a time
                if self.now() >= minute:
                    minute += self.args.report_every
                    await self.membership()
                    self.write()
                k += 1
                for task in (queue, console):
                    if task.done():
                        task.result()
                await asyncio.sleep(max(0.0, due - self.now()))
            await self.consoles()
            self.complete, self.ended = True, "full time"
        finally:
            for task in (queue, console, *(x.opening for x in self.lamps if x.opening)):
                task.cancel()
            self.write()
            for lamp in self.lamps:
                await lamp.close()

    async def every(self, seconds: float, step) -> None:
        while True:
            await asyncio.sleep(seconds)
            await step()

    async def leave(self) -> rg.Phase:
        ph = rg.Phase("leave")
        for lamp in self.lamps:
            u, err = lamp.u, "no provisioner token"
            if not u.meshed:
                continue
            try:
                if getattr(u, "token", None):
                    msg = mm.admin_msg("leave", provisioner_token=u.token)
                    err = admin_error(await u.flat(msg, "mesh", 15))
            except (Exception, rg.IdentityMismatch) as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"
            if err in (None, "MESH_ADMIN_OK"):
                u.meshed = False
                ph.check(f"{u.label}_left", True, "app leave")
            else:
                left = await asyncio.to_thread(mm.MeshGate.console_leave, None, u)
                ph.check(f"{u.label}_left", left, f"app leave: {err}; then on its console")
        return ph

    async def flow(self) -> None:
        self.phases.append(ph := await self.form())
        if ph.verdict == "FAIL":
            raise RuntimeError("the mesh did not form")
        await self.soak()

    def run(self) -> int:
        """Setup to the last word; the caller releases the boards."""
        fault = ""
        try:
            ph = rg.Phase("setup")
            self.phases.append(ph)
            for lamp in self.lamps:
                lamp.u.bring_up(ph)
            asyncio.run(self.maps(ph))
            if ph.verdict == "FAIL":
                raise RuntimeError("setup failed")
            asyncio.run(self.flow())
        except Ended as e:
            self.ended = str(e)
        except RigLost:
            self.ended = "the rig ended the hold"
        except (SystemExit, KeyboardInterrupt) as e:
            self.ended = f"stopped ({e or 'interrupt'})"
        except (Exception, rg.IdentityMismatch) as e:  # noqa: BLE001
            traceback.print_exc()
            fault = f"{type(e).__name__}: {e}"
            self.ended = f"fault: {fault}"
        log(f"ended: {self.ended}")
        result = self.write()  # before the leave: that may take a while, or be cut short
        try:
            if self.ended != "the rig ended the hold":
                self.phases.append(ph := asyncio.run(self.leave()))
                self.write()
                if ph.verdict == "FAIL" and ph.checks:
                    fault = fault or "a lamp may still be in the mesh"
        except BaseException as e:  # noqa: BLE001
            log(f"leave: {type(e).__name__}: {e}")
        print(self.summary(), flush=True)
        if fault or result == "FAIL":
            return 1
        return 0 if result == "PASS" else 3

    # --- results --------------------------------------------------------------------
    def checks(self) -> tuple[float, list[core.Check]]:
        if not self.started:
            return 0.0, []
        if self.ran is None and self.ended != "still running":
            self.ran = self.now()
        ran = self.now() if self.ran is None else self.ran
        return ran, core.judge([x.watch for x in self.lamps], ran)

    ran: float | None = None

    def write(self) -> str:
        """Rewrites results.json and summary.txt; returns the verdict."""
        ran, checks = self.checks()
        v = core.verdict(checks, self.complete)
        if self.ended.startswith("fault") or (self.started and not checks):
            v = "FAIL"
        record = {
            "verdict": v,
            "ended": self.ended,
            "started": self.started,
            "ran_s": round(ran),
            "planned_s": self.args.soak_seconds,
            "checks": [vars(c) for c in checks],
            "phases": [
                {"phase": p.name, "verdict": p.verdict, "checks": p.checks} for p in self.phases
            ],
            "lamps": {x.label: core.lamp_record(x.watch) for x in self.lamps},
        }
        for name, text in (
            ("results.json", json.dumps(record, indent=1)),
            ("summary.txt", self.summary(v, ran, checks)),
        ):
            path = os.path.join(self.args.out, name)
            with open(path + ".new", "w") as f:
                f.write(text + "\n")
            os.replace(path + ".new", path)
        return v

    def summary(self, v: str | None = None, ran: float = 0.0, checks=None) -> str:
        if v is None:
            with open(os.path.join(self.args.out, "summary.txt")) as f:
                return f.read().rstrip()
        out = [
            f"RESULT mesh_soak verdict={v} ran={ran / 3600:.2f}h of"
            f" {self.args.soak_seconds / 3600:.2f}h ended={self.ended!r}"
        ]
        out += [p.line() for p in self.phases]
        out += [f"{c.verdict:9} {c.name}: {c.detail}" for c in checks or []]
        for x in self.lamps if self.started else ():
            w = x.watch
            lows = ", ".join(f"{k} {m.at_hour}->{m.now}" for k, m in w.lows.items())
            out.append(
                f"{x.label}: commands/h {w.sent}, missed/h {w.missed or 0}, app sessions reopened"
                f" {len(w.reconnects)}x, slow loop lines/h {w.slow or 0}"
            )
            out.append(f"{x.label}: low marks, first hour -> now: {lows}")
        return "\n".join(out)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", required=True, help="the rig that holds the three units")
    ap.add_argument("--units", nargs=3, required=True, metavar=("P4", "C6", "C6"))
    ap.add_argument("--p4-tar", required=True)
    ap.add_argument("--c6-tar", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "mesh-soak")
    ap.add_argument("--soak-seconds", type=float, default=18000.0)
    ap.add_argument("--period", type=float, default=10.0, help="seconds between commands")
    ap.add_argument("--leds", type=int, default=0, help="LEDs per lamp (0 = as the image has it)")
    ap.add_argument("--yield-after", type=float, default=60.0)
    ap.add_argument(
        "--read-every", type=float, default=20.0, help="seconds between console and queue reads"
    )
    ap.add_argument("--report-every", type=float, default=60.0)
    ap.add_argument("--form-timeout", type=float, default=180.0)
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    ap.add_argument(
        "--mesh-admin-tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/plasmaHueFixed.fxb"),
    )
    args = ap.parse_args(argv)
    args.log_dir, args.min_console_lines = args.out, 0  # what mm.Unit reads
    return args


def _runfile(path: str) -> str:
    if os.path.exists(path):
        return path
    from python.runfiles import runfiles

    r = runfiles.Create()
    return (r.Rlocation(path) if r else None) or path


def main() -> int:
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    with open(_runfile(args.fxb), "rb") as f:
        fxb = f.read()

    def stop(sig, _frame):  # a cancelled job still leaves the mesh and writes its result
        raise SystemExit(f"signal {sig}")

    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)
    tool = mm.Tool(_runfile(args.mesh_admin_tool))
    with ExitStack() as stack:
        held = acquire_gang(stack, args.units, server=args.server, owner=args.owner)
        lamps = []
        for i, (label, res) in enumerate(zip(LABELS, held)):
            sku, tar = ("esp32p4-c6", args.p4_tar) if i == 0 else ("esp32c6", args.c6_tar)
            lamps.append(Lamp(mm.Unit(label, args, res._unit, sku, tar, res=res)))
            stack.callback(lamps[-1].u._close_forward)
        queue = lambda: int(_get(f"{args.server}/status").get("queue_length") or 0)  # noqa: E731
        return Soak(args, lamps, tool, fxb, queue).run()


if __name__ == "__main__":
    sys.exit(main())
