"""Lamps of one mesh that ran apart meet again (docs/design/mesh.md §6.2, "who gives way"), on four
C6 boards of one rig: a and b on the rig's AP (a is the app's gateway), c and d mesh-only (off the
AP). The `:esp32c6_netstack_meshdev` image; every console through the `--abs` serial bridge.

Per meeting, with an effect playing on all four and a new group schedule of one rule a minute:

  apart    pair: c and d move to another channel (MESH CAMP ch) and hear only each other.
           lone: c's mesh radio is off (MESH AIR off). Then MESH TIMESTEP puts the lamps that left
           20 s ahead or behind. The first rule is due while they are apart.
  meet     they come back seconds before the second rule is due, so the jump lands next to it.
           Who has to give way: of two pairs the one behind, a lone lamp in any case.
  after    the third rule.

Judged per meeting by mesh_meet_core.judge (one jump, on the right side only; the effect keeps
running, on the wire too; every rule once, on time, on every lamp), then all four mesh times over
the last minute. A meeting whose jump the logic analyzer missed counts as NOT MEASURED. At the end
d is put 45 ms off and the user sets a time and a zone in the app (mesh_meet_core.set_problems).

    bazel run -c opt //pi/hitl/harness:mesh_meet -- --server http://<rig>:8087 --out /tmp/meet
"""

from __future__ import annotations

import argparse
import asyncio
import dataclasses
import json
import os
import re
import sys
import threading
import time
from contextlib import ExitStack

import clock_app_core as clk
import hitl_mesh_clock_schedule as cs
import la_timing
import mesh_meet_core as core
from hitl_led_capture import _channel_map
from hitl_mesh_apply_at_skew import TimeDut
from mesh_smoke_core import is_reset
from schedule_core import applied
from time_base_skew_core import frames_by_channel

AHEAD_US = 20_000_000
MINUTE = 60
APART_CH = 6


def _log(msg: str) -> None:
    print(f"[mesh_meet] {msg}", flush=True)


@dataclasses.dataclass(frozen=True)
class Plan:
    name: str
    left: tuple[str, ...]  # who leaves
    ahead_us: int
    yields: tuple[str, ...]
    tap: str  # the lamp on the analyzer: one that jumps
    lead_s: float  # back together this long before the second rule


# The group rule waits 8 s, a lone lamp's 2 s: once just after the rule, once just before it.
PLANS = [
    Plan("pairs, a+b behind", ("c", "d"), AHEAD_US, ("a", "b"), "b", 6.0),
    Plan("pairs, c+d behind", ("c", "d"), -AHEAD_US, ("c", "d"), "c", 12.0),
    Plan("pairs, a+b behind, again", ("c", "d"), AHEAD_US, ("a", "b"), "b", 12.0),
    Plan("pairs, c+d behind, again", ("c", "d"), -AHEAD_US, ("c", "d"), "c", 6.0),
    Plan("lone lamp ahead", ("c",), AHEAD_US, ("c",), "c", 8.0),
    Plan("lone lamp behind", ("c",), -AHEAD_US, ("c",), "c", 14.0),
]


#: The capture starts this long before the return: a lamp can jump within a second of it, and
#: the frames `core.AROUND_S` before the jump count.
LEAD_IN_S = 3.0
TRIES = 3  # per meeting: lamps that find each other before the planned return are parted again


class Capture:
    """One analyzer capture in the background."""

    def __init__(self, server: str, unit: str, seconds: float) -> None:
        self.server, self.unit, self.ms = server, unit, int(seconds * 1000)
        self.res: dict = {}
        self.error = ""
        self.th = threading.Thread(target=self._run, daemon=True)
        self.th.start()

    def _run(self) -> None:
        import urllib.request

        body = la_timing.timing_request(
            self.unit, self.ms, include_frames=True, include_pixels=True, max_pixel_frames=4000
        )
        req = urllib.request.Request(
            self.server.rstrip("/") + "/shared/logic-analyzer",
            data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=120 + self.ms / 1000.0) as r:
                self.res = json.loads(r.read())
        except Exception as e:  # noqa: BLE001 - reported as "not measured"
            self.error = f"{type(e).__name__}: {e}"

    def frames(self) -> list:
        self.th.join(180.0)
        by = frames_by_channel(self.res) if self.res else {}
        return next(iter(by.values()), [])


def rules_of(d: TimeDut, t0: float) -> list[core.Rule]:
    """Every rule applied since `t0` (harness monotonic s)."""
    utc = time.time() * 1e3 - time.monotonic() * 1e3
    out = []
    clock = [(x.host_us / 1e3, x.text) for x in d.window(0.0) if "[clock]" in x.text]
    for ln in d.window(t0):
        rig = ln.host_us / 1e3
        for ap in applied(ln.text):
            err = core.stated_err_ms(clock, rig)
            out.append(core.Rule(ap.rule, ap.unix_ms, rig, (ln.arrive_us or 0) / 1e3 + utc, err))
    return out


async def set_rules(gw: cs.Conn, first: int, op: int, members: int) -> dict[int, float]:
    levels = (0.4, 0.8, 0.5)
    rules = [
        {
            "id": i + 1,
            "label": f"meet {i + 1}",
            "minute_of_day": ((first + i * MINUTE) % 86400) // 60,
            "brightness": {"level": levels[i]},
        }
        for i in range(3)
    ]
    inner = {"type": "set_schedule", "rules": rules, "replace_all": True}
    await gw.call(cs.mesh_send(inner, op), "mesh", "schedule_state")
    r = await gw.result(op, 10.0) or {}
    good = ("MESH_MEMBER_OK", 0, "0", None)  # (None: proto3 leaves the default out)
    ok = [m for m in r.get("members") or [] if m.get("status") in good]
    _log(f"schedule to {len(ok)}/{members} members: {json.dumps(r)[:300]}")
    if len(ok) != members:
        raise RuntimeError(f"the schedule reached {len(ok)} of {members} members")
    return {i + 1: (first + i * MINUTE) * 1000.0 for i in range(3)}


async def until(gw: cs.Conn, utc_s: float, polls: list | None = None) -> None:
    """Wait, with the gateway session kept busy; `polls` gets (unix ms off UTC, err, rtt)."""
    while (left := utc_s - time.time()) > 0:
        t = time.monotonic()
        st, off = await cs.get_clock(gw)
        if polls is not None:
            polls.append((off, float(st.get("errMs") or 0), (time.monotonic() - t) * 1e3))
        await asyncio.sleep(min(1.0, max(0.05, left)))


async def meet(
    p: Plan, k: int, duts: dict, gw: cs.Conn, home: int, args, err: float
) -> core.Meeting:
    t0 = time.monotonic()
    marks = {n: d.mark() for n, d in duts.items()}
    first = cs.next_minute(time.time(), 25.0)
    targets = await set_rules(gw, first, 810 + k, len(duts) - 1)
    gone = [duts[n] for n in p.left]
    pair = len(gone) > 1
    for d in gone:
        d.send("MESH BLE off")  # else a lamp without Wi-Fi peers meets the others over Bluetooth
        d.send(f"MESH CAMP ch {APART_CH}" if pair else "MESH AIR off")
    await until(gw, time.time() + 4.0)
    for d in gone:
        d.send("MESH BLE off")  # a link that was just being set up outlives the first one
    await until(gw, time.time() + 3.0)  # 7 s: past PEER_STALE_US: nobody pulls anyone back
    for d in gone:
        d.send(f"MESH TIMESTEP {p.ahead_us}")
    await until(gw, first + MINUTE - p.lead_s - LEAD_IN_S)
    apart = {n: core.steps_count(d.since(marks[n])) for n, d in duts.items()}
    injected = [t for d in gone for t in d.since(marks[d.label]) if "ok timestep" in t]
    if len(injected) != len(gone):
        raise RuntimeError(f"{p.name}: MESH TIMESTEP answered {len(injected)} of {len(gone)} times")
    cap = Capture(args.server, duts[p.tap].res._unit, args.capture_s)
    await asyncio.sleep(LEAD_IN_S)
    early = core.early_jumps({n: d.since(marks[n]) for n, d in duts.items()}, p.left)
    t_back = time.monotonic()
    back = {n: d.mark() for n, d in duts.items()}
    for d in gone:
        d.send(f"MESH CAMP ch {home}" if pair else "MESH AIR on")
        d.send("MESH BLE on")
    _log(f"{p.name}: back together; steps while apart {apart}")
    polls: list = []
    await until(gw, first + 2 * MINUTE + 5.0, polls)
    m = core.Meeting(p.name, p.yields, p.ahead_us, targets, clock_err_ms=err, early=early)
    for n, d in duts.items():
        # Rules count from the start of the meeting, jumps and loads from the return.
        m.lamps[n] = core.lamp_of(d.since(back[n]), rules_of(d, t0), is_reset)
        m.lamps[n].skips = [t for t in d.since(marks[n]) if "[sched] skip" in t]
    m.frames = cap.frames()
    if cap.error:
        _log(f"{p.name}: capture: {cap.error}")
    # The second rule is on the wire and in the log: it ties the capture to the jump's log line.
    seen = duts[p.tap].window(t_back)
    jumps = [x.host_us / 1e3 for x in seen if re.search(r"\[mt\] step ", x.text)]
    bright = core.brightness_step_s(m.frames)
    second = [r.rig_ms for r in m.lamps[p.tap].rules if r.rule == 2]
    if jumps and second and bright is not None:
        m.jump_s = bright + (jumps[0] - second[0]) / 1e3
    worst = [(o, e, r) for o, e, r in polls if o == o and abs(o) > e + r / 2 + core.CLOCK_SLACK_MS]
    m.gw_clock = {"polls": len(polls), "off": worst[:5]}
    return m


async def user_sets(duts: dict, gw: cs.Conn, args, record: dict) -> tuple[list[str], list[str]]:
    """An hour on and another zone, from the app, while d slews back from 45 ms off."""
    a, d = duts["a"], duts["d"]
    ntp = {"type": "set_clock_config", "ntp_enabled": False}  # else a keeps the internet's time
    await gw.call(ntp, "clock_state")
    d.send("MESH TIMESTEP 45000")
    await until(gw, time.time() + 6.0)
    off = core.own_off_ms([x.text for x in d.window(time.monotonic() - 4.0)])
    marks, t0 = {n: x.mark() for n, x in duts.items()}, time.monotonic()
    dev, rtt = await cs.sync(gw, args.pings)

    def push(ahead_s: float, tz: str) -> dict:
        return {
            "type": "set_wall_clock",
            "unix_ms": int(round((time.time() + ahead_s) * 1000.0)),
            "at_device_ms": int(round(time.monotonic() * 1000.0 + dev)),
            "err_ms": int(max(1.0, rtt / 2 + clk.HOST_ERR_MS)),
            # The user's choice: the app's own sync may not move a set clock by an hour.
            "pushed_by": "WALL_CLOCK_PUSHER_MANUAL",
            "tz": tz,
        }

    await gw.call(push(3600.0, "JST-9"), "clock_state")
    set_line = a.wait_raw(r'\[clock\] valid=1 .*tz="JST-9"', 5.0, marks["a"])
    set_ms = next(x.host_us for x in a.window(t0) if x.text == set_line) / 1e3
    await until(gw, time.time() + core.SET_S)
    for x in duts.values():
        x.send("CLOCK STATUS")
    await until(gw, time.time() + 2.0)
    st, ahead = await cs.get_clock(gw)
    lines = {n: [(x.host_us / 1e3, x.text) for x in m.window(t0)] for n, m in duts.items()}
    why, miss = core.set_problems(set_ms, lines, "JST-9", off)
    err = float(st.get("errMs") or 0)
    if abs(ahead - 3_600_000.0) > err + core.CLOCK_SLACK_MS + 10.0:
        why.append(f"set: the gateway is {ahead:.0f} ms ahead, not an hour (+-{err:.0f})")
    record["set"] = {"off_ms": off, "ahead_ms": ahead, "problems": why, "missing": miss}
    _log(f"the user sets the clock, d {off} ms off: {'; '.join(why + miss) or 'ok'}")
    await gw.call(push(0.0, "UTC0"), "clock_state")
    await gw.call({**ntp, "ntp_enabled": True}, "clock_state")
    await until(gw, time.time() + 4.0)
    return why, miss


async def drive(duts: dict, args, record: dict) -> tuple[list[str], list[str]]:
    a = duts["a"]
    problems: list[str] = []
    missing: list[str] = []
    record["so_far"] = (problems, missing)
    gw = await cs.Conn.open(a.url)
    try:
        await gw.call({"type": "get_mesh"}, "mesh")
        off, _ = await cs.sync(gw, args.pings)
        epoch = int(round(time.monotonic() * 1000.0 + off + 1500.0))
        await gw.call({"type": "set_time_base", "epoch_ms": epoch}, "welcome")
        off, rtt = await cs.sync(gw, args.pings)
        err = max(1.0, rtt / 2 + clk.HOST_ERR_MS)
        marks = {n: d.mark() for n, d in duts.items()}
        await gw.call(
            {
                "type": "set_wall_clock",
                "unix_ms": int(round(time.time() * 1000.0)),
                "at_device_ms": int(round(time.monotonic() * 1000.0 + off)),
                "err_ms": int(err),
                "pushed_by": "WALL_CLOCK_PUSHER_APP",
                "tz": "UTC0",
            },
            "clock_state",
        )
        for n in "bcd":
            duts[n].wait_raw(r"\[mt\] clock taken", 40.0, marks[n])
        # c and d leave the AP for good (as an invited lamp does): mesh-only from here on.
        home = 0
        record["camped"] = True
        for n in "cd":
            m = duts[n].mark()
            duts[n].send("MESH CAMP on")
            home = int(
                re.search(r"camp on ch=(\d+)", duts[n].wait_raw(r"camp on ch=\d+", 10.0, m))[1]
            )
        if home == APART_CH:
            raise RuntimeError(f"the AP is on channel {APART_CH}, where the lamps should go apart")
        await until(gw, time.time() + 20.0)
        record.update(meetings=[], early=[])
        for k, p in enumerate(PLANS):
            for _ in range(TRIES):
                m = await meet(p, k, duts, gw, home, args, err)
                if not m.early:
                    break
                bad = core.early_problems(m)
                problems += bad
                record["early"].append({"name": p.name, "jumps": m.early, "problems": bad})
                _log(f"{p.name}: they met too soon {m.early}: {'; '.join(bad) or 'again'}")
            else:
                missing.append(f"{p.name}: never kept apart in {TRIES} tries")
                continue
            why, miss = core.judge(m)
            if m.gw_clock["off"]:
                why.append(f"{p.name}: the gateway's clock went off: {m.gw_clock}")
            problems += why
            missing += miss
            d = dataclasses.asdict(m)
            fr = d.pop("frames") or []
            d["frames"] = len(fr)
            d["problems"], d["missing"] = why, miss
            record["meetings"].append(d)
            _log(f"{p.name}: {'; '.join(why + miss) or 'ok'} ({len(fr)} frames, jump {m.jump_s})")
        t0 = time.monotonic()
        await until(gw, time.time() + 62.0)
        lines = {n: [(x.host_us, x.text) for x in d.window(t0)] for n, d in duts.items()}
        record["apart_ms"] = core.time_apart({n: core.stamps(v) for n, v in lines.items()})
        why, miss = core.time_problems(record["apart_ms"])
        problems += why
        missing += miss
        why, miss = await user_sets(duts, gw, args, record)
        problems += why
        missing += miss
        await gw.call(
            cs.mesh_send({"type": "delete_schedule", "all": True}, 900), "mesh", "schedule_state"
        )
        await gw.result(900, 6.0)
    finally:
        await gw.close()
    return problems, missing


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    record: dict = {"args": dict(vars(args))}
    held: list[TimeDut] = []
    problems, missing = ["no verdict"], []
    try:
        taps = _channel_map(args.server)
        for i in (1, 2):
            if args.units[i] not in taps:
                raise cs.Skip(f"{args.units[i]} (lamp {'abcd'[i]}) has no analyzer tap: {taps}")
        with ExitStack() as stack:
            cs.setup_pair(args, stack, record, held, member_ntp_off=True)
            duts = {d.label: d for d in held}

            def restore() -> None:
                for n in "cd":
                    try:
                        m = duts[n].mark()
                        duts[n].send("MESH AIR on")
                        duts[n].send("MESH BLE on")
                        if record.get("camped"):  # else it never left the AP: no new lease
                            duts[n].send("MESH CAMP off")
                            cs._wait_lease(duts[n], m, 60.0)
                        asyncio.run(cs.member_ntp(duts[n].url, True, args.pings))
                    except Exception as e:  # noqa: BLE001 - best effort, logged
                        _log(f"{n}: not restored: {type(e).__name__}: {e}")
                for d in held:
                    d.send("MESH OFF")

            stack.callback(restore)
            for n in "cd":
                asyncio.run(cs.member_ntp(duts[n].url, False, args.pings))
            problems, missing = asyncio.run(drive(duts, args, record))
    except cs.Skip as e:
        problems = [f"bench: {e}"]
    except Exception as e:  # noqa: BLE001 - a failure of the driver is a FAIL
        problems, missing = record.get("so_far", ([], []))
        problems.append(f"driver: {type(e).__name__}: {e}")
    verdict = core.verdict(problems, missing)
    record.pop("so_far", None)
    record.update(verdict=verdict, problems=problems, missing=missing)
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    for w in problems + missing:
        _log(w)
    _log(f"VERDICT {verdict}; mesh times at the end {record.get('apart_ms')}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"), required=False)
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_meet"))
    ap.add_argument("--units", nargs=4, required=True, help="a b c d; b and c on the analyzer")
    ap.add_argument("--bundle", default=os.environ.get("MESH_BUNDLE_RUNFILE"))
    ap.add_argument("--fxb", default=os.environ.get("MESH_FXB_RUNFILE"))
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=40.0)
    ap.add_argument("--sync-timeout", type=float, default=40.0)
    ap.add_argument("--settle", type=float, default=15.0)
    ap.add_argument("--pings", type=int, default=12)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=2400.0)
    ap.add_argument("--capture-s", type=float, default=30.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_meet")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
