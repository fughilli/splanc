"""mesh_reform_heap: a lamp in no mesh listens again after a phone's BLE link, the app on wss.

One C6 in no mesh, wire-provisioned onto the rig's AP, a large effect loaded over wss. A lamp
that is only listening for an open mesh turns its mesh off and FREES the block while a BLE
central is connected (mesh_glue.h discovery_central, #1360). When the central goes,
discovery comes back if the heap has room, else declines (`discovery: off (...)`) and
retries on a bounded backoff until it does. Before the retry (released 1.19.4 too) one
decline stopped discovery until a reboot: the lamp never showed up to be invited.

Two kinds of cycle, each deterministic (none depends on BLE reconnect timing):

  field    the set-up flow. A bare BLE link (what Improv provisioning leaves) connects;
           it only connects, so it must not pause discovery (#1719: a central pauses it on
           its first setup use, mesh_disc_pause.h). Then the app's wss session opens and
           stays open (busy pings). A TLS client with the central still connected is setup,
           so the session may pause discovery; the lamp ends the bare link at that
           session's TLS handshake (netstack_transport.cpp serve_slot, #192: disc 0x16), so
           a paused discovery resumes while the handshake's buffers are allocated, when it
           most often declines. The cycle checks that the bare link alone did not pause,
           that the lamp ended the link (else the flow changed: FAIL), and that it is
           listening at the end within --resume-s, the session still open (by itself after
           a pause; never having stopped, without one).
  kiosk    a live player session (the hold sends a player hello: a kiosk visitor, the
           app's offline link). The lamp keeps it through the wss session, and discovery
           stays paused while it is connected; when it goes, the lamp is listening again
           within --resume-s, the session still open.

A cycle whose BLE link never came up (no pause seen) is the rig's: tried again, at most
twice, then FAIL (owner rule D-648: a rig problem fails, never a SKIP). The effect keeps
running; the DUT's serial log is under --out, with results.json. Logged besides: each
decline (what discovery saw and needed), the retries, the resume delay, and each cycle's
heap (free, largest) before the visit, after it and once listening again, with the run's
tightest margin (largest free block after a visit over the block the lamp allocates). Run
main and a change on the same board (--units) to compare.

    bazel run //pi/hitl/harness:mesh_reform_heap -- --server http://<rig>:8087 \\
        --units c6-70c6bc --out /tmp/mesh_reform_heap
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import sys
import threading
import time
from contextlib import ExitStack

from hitl_led_timing import _hold as _ws_hold
from hitl_mesh_smoke import MeshDut, _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_reform_core import (
    FLOOR,
    LINK_END_WAIT_S,
    NOT_RESUMED,
    events,
    grade_cycle,
    heap_floor_check,
    heap_margin,
    heap_trace,
    lamp_ended_link,
    link_ended,
    needed_bytes,
)
from mesh_smoke_core import is_reset
from provision import _BLE_MAC_RE, ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))


def _log(msg: str) -> None:
    print(f"[mesh_reform_heap] {msg}", flush=True)


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    shipped = [
        os.path.join(_HERE, f)
        for f in ("mesh_serial_bridge.py", "mesh_ble_hold.py", "hitl_improv.py", "improv.py")
    ]
    from mesh_gang import acquire_gang

    results: dict = {"cycles": []}
    with ExitStack() as stack:
        (r,) = acquire_gang(stack, [args.unit], args.server, args.owner)
        _log(f"reserved {r._unit} ({r.id})")
        d = MeshDut(r, "a", args.out)
        stack.callback(d.close)
        wifi = r.wifi()
        if not wifi:
            raise SystemExit("the rig serves no AP")
        ssid, psk = wifi
        boot = _flash(r, bundle, "a")
        if not ble_advertising(boot):
            p = r.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
            boot = (p.stdout or "") + (p.stderr or "")
        m = _BLE_MAC_RE.search(boot)
        if not m:
            raise SystemExit("no BLE address in the boot log")
        ble = m.group(1).lower()
        with open(os.path.join(args.out, "flash.log"), "w") as f:
            f.write(boot)
        r.scp_to(shipped)
        d.start(args.bridge_seconds)

        def provision() -> str:
            m0 = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            ip = _wait_lease(d, m0, args.lease_timeout)
            port = stack.enter_context(r.forward(ip, 443))
            return f"wss://localhost:{port}/ws"

        url = provision()
        asyncio.run(_load_effect(url, fxb, args.leds))
        if not d.alive():  # resized its LED buffers: a reboot before anything else
            d.proc = None
            d.start(args.bridge_seconds)
            url = provision()
            asyncio.run(_load_effect(url, fxb, args.leds))
        time.sleep(3.0)
        setup_mark = d.mark()
        m0 = d.mark()
        d.send("MESH DISCOVER on")  # a fresh boot listens already (#721); this makes sure
        d.wait_raw(r"\[mesh\] discovery on", 10, m0)
        m0 = d.mark()
        d.send("MESH INFO")  # listening: the mesh's size; else why it isn't listening
        line = d.wait_raw(r"\[mesh\] (info .*state_bytes=|discovery: )", 10, m0)
        if m := re.search(r"state_bytes=(\d+)", line):
            state_bytes = int(m.group(1))
            need = needed_bytes(state_bytes)
        else:  # waiting for room: what it needs is in the line
            state_bytes = None
            m = re.search(r"needs (\d+) and", line)
            need = int(m.group(1)) if m else None
            _log(f"not listening at setup: {line.strip()}")
        results.update(unit=r._unit, ble=ble, state_bytes=state_bytes, needed=need)
        _log(f"state_bytes={state_bytes}: MESH ON needs one {need}-byte block")
        if args.sweep:  # measure only: the heap at each LED count (docs/design/mesh-ram-plan.md)
            results["sweep"] = _sweep(d, provision, fxb, args)
            with open(os.path.join(args.out, "results.json"), "w") as f:
                json.dump(results, f, indent=1)
            for row in results["sweep"]:
                _log(f"SWEEP {json.dumps(row)}")
            return 0
        if args.probe_member:  # a member before the update, then 1024 LEDs: it rejoins
            results.update(_probe_member(d, url, provision, args))
            with open(os.path.join(args.out, "results.json"), "w") as f:
                json.dump(results, f, indent=1)
            _log(f"RESULT {results['verdict']} {results['probe']} {results['problems']}")
            return 0 if results["verdict"] == "PASS" else 1
        if args.probe_listen:  # (a lamp with too many LEDs) say why, and keep the floor
            results.update(_probe_listen(d, url))
            with open(os.path.join(args.out, "results.json"), "w") as f:
                json.dump(results, f, indent=1)
            _log(f"RESULT {results['verdict']} {results['probe']}")
            return 0 if results["verdict"] == "PASS" else 1
        cycles_mark = d.mark()

        hello_b64 = _player_hello_b64()
        plan = ["field"] * args.field + ["kiosk"] * args.kiosk
        for n, kind in enumerate(plan, 1):
            for attempt in range(3):
                cyc = _cycle(d, r, url, ble, kind, hello_b64, args)
                cyc.update(cycle=n, attempt=attempt + 1)
                results["cycles"].append(cyc)
                dc = cyc.get("declined")
                seen = (dc["discovery_off"], dc["largest"], dc["free"], dc["needs"]) if dc else None
                _log(
                    f"cycle {n} ({kind}, try {attempt + 1}): resumed={cyc.get('resumed')} "
                    f"in {cyc.get('resume_s')} s declined={seen} retries={cyc.get('retries')} "
                    f"problems={cyc.get('problems') or cyc.get('infra')} "
                    f"heap={cyc.get('heap')}"
                )
                if "infra" not in cyc:
                    break
        resets = [t for t in d.since(setup_mark) if is_reset(t)]
        results["resets"] = resets[:5]
        # The lowest free heap: the lamp's own minimum (esp_get_minimum_free_heap_size, in
        # its periodic [player-netstack] line) before and after the cycles, and the lowest
        # free heap any of its lines showed during them.
        results.update(heap_floor_check(d.since(0)[:cycles_mark], d.since(cycles_mark)))

    judged = [c for c in results["cycles"] if "infra" not in c]
    problems = []
    for n, kind in enumerate(plan, 1):
        tries = [c for c in results["cycles"] if c["cycle"] == n]
        done = [c for c in tries if "infra" not in c]
        if not done:
            problems.append(f"cycle {n} ({kind}): {tries[-1]['infra']} (3 tries)")
        for c in done:
            problems += [f"cycle {n} ({kind}): {p}" for p in c["problems"]]
    if results.get("resets"):
        problems.append(f"the DUT reset: {results['resets'][0]}")
    if results.get("floor_breached"):
        problems.append(
            f"the free heap went under the {FLOOR} B floor during the cycles "
            f"(lamp minimum {results['min_ever_end']})"
        )
    results["declines"] = sum(1 for c in judged if c.get("declined"))
    results["resume_s_max"] = max(
        (c["resume_s"] for c in judged if c.get("resume_s") is not None), default=None
    )
    results["heap_margin"] = heap_margin(judged, results["needed"])
    results["verdict"] = "FAIL" if problems else "PASS"
    results["problems"] = problems
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(results, f, indent=1)
    _log(
        f"RESULT {results['verdict']} needed={results['needed']} cycles={len(judged)} "
        f"declines={results['declines']} resume_s_max={results['resume_s_max']} "
        f"min_ever={results.get('min_ever_start')}->{results.get('min_ever_end')} "
        f"lowest_seen={results.get('lowest_free_seen')} "
        f"heap_margin={results['heap_margin']} {problems}"
    )
    return 0 if not problems else 1


_NS = re.compile(r"\[player-netstack\] map=\d+ leds heap=(\d+) max=(\d+) min=(\d+)")


def _heap_now(d, since: int, wait_s: float = 12.0) -> dict | None:
    """The next periodic `[player-netstack]` heap line after `since` (every ~5 s)."""
    end = time.monotonic() + wait_s
    while time.monotonic() < end:
        for t in d.since(since):
            if m := _NS.search(t):
                return {"free": int(m.group(1)), "largest": int(m.group(2)), "min": int(m.group(3))}
        time.sleep(0.5)
    return None


def _sweep(d, provision, fxb: bytes, args) -> list[dict]:
    """For each LED count in --sweep (N, or N+M for two channels): set it, restart (the LED
    buffers are sized at boot), settle, then the heap idle and with an app session open,
    and what discovery says. Leaves the lamp at --leds on one channel."""
    from hitl_led_timing import _setup

    rows = []
    for spec in args.sweep.split(","):
        c0, _, c1 = spec.partition("+")
        n0, n1 = int(c0), int(c1 or 0)
        url = provision()
        asyncio.run(
            _setup(url, base64.b64encode(fxb).decode("ascii"), n0 + n1, n0 if n1 else 0, not n1)
        )
        time.sleep(2.0)
        m0 = d.mark()
        if d.alive():
            d.send("CLOCK RESTART")
        time.sleep(8.0)
        if not d.alive():  # the bridge goes with the USB console on some resets
            d.proc = None
            d.start(args.bridge_seconds)
            m0 = d.mark()
        url = provision()
        asyncio.run(
            _setup(url, base64.b64encode(fxb).decode("ascii"), n0 + n1, n0 if n1 else 0, not n1)
        )
        time.sleep(max(args.settle_s, 20.0))  # discovery's boot attempt and its first retry
        boot = d.since(m0)
        idle = _heap_now(d, d.mark())
        m1 = d.mark()
        d.send("MESH INFO")
        try:
            info = d.wait_raw(r"\[mesh\] (info |discovery: )", 10, m1).strip()
        except TimeoutError:
            info = None
        stop, stats = threading.Event(), {}
        ws = threading.Thread(
            target=lambda: asyncio.run(_ws_hold(url, "busy", stop, stats)), daemon=True
        )
        ws.start()
        time.sleep(3.0)
        session = _heap_now(d, d.mark())
        stop.set()
        ws.join(30)
        row = {
            "leds": spec,
            "idle": idle,
            "with_app_session": session,
            "listening": bool(info and "state_bytes=" in info),
            "info": info,
            "discovery": [t.strip() for t in boot if "[mesh] discovery:" in t][-3:],
            "led_lines": [t.strip() for t in boot if "[led]" in t or "[ram]" in t][-4:],
            "heap_lines": [t.strip() for t in boot if "[mesh] heap " in t][-2:],
        }
        rows.append(row)
        _log(f"sweep {spec}: idle {idle} session {session} listening={row['listening']}")
    url = provision()
    asyncio.run(_setup(url, base64.b64encode(fxb).decode("ascii"), args.leds, 0, True))
    d.send("CLOCK RESTART")
    return rows


def _probe_listen(d, url: str) -> dict:
    """A lamp that never has room: the console says it has too many LEDs, MESH ON refuses
    to go under the heap floor, and the app's get_mesh carries MeshState.listen."""
    from hitl_led_timing import _connect_ws, _rpc, _ssl_ctx

    m0 = d.mark()
    d.send("MESH INFO")
    why = d.wait_raw(r"\[mesh\] discovery: too many LEDs", 10, m0)
    m0 = d.mark()
    d.send("MESH ON")
    on = d.wait_raw(r"\[mesh\] (fail on|ok on|warn on)", 10, m0)

    async def get_mesh() -> dict:
        sock = await _connect_ws(url, _ssl_ctx(url))
        async with sock:
            await _rpc(sock, {"type": "hello", "client": "reform", "app_version": "1"}, "welcome")
            return await _rpc(sock, {"type": "get_mesh"}, "mesh")

    st = asyncio.run(get_mesh()).get("state") or {}
    listen = st.get("listen") or {}
    probe = {
        "too_many_line": why.strip(),
        "mesh_on": on.strip(),
        "listen": listen,
        "on": bool(st.get("on")),
    }
    problems = []
    if "fail on: would leave" not in on:
        problems.append("MESH ON did not refuse at the heap floor")
    if not listen.get("tooManyLeds"):
        problems.append("get_mesh has no listen.too_many_leds")
    if not listen.get("maxLeds"):
        problems.append("get_mesh has no listen.max_leds")
    return {"probe": probe, "problems": problems, "verdict": "FAIL" if problems else "PASS"}


async def _ask(url: str, flat: dict, expect: str) -> dict:
    from hitl_led_timing import _connect_ws, _rpc, _ssl_ctx

    sock = await _connect_ws(url, _ssl_ctx(url), 90.0)
    async with sock:
        await _rpc(sock, {"type": "hello", "client": "reform", "app_version": "1"}, "welcome")
        return await _rpc(sock, flat, expect)


def _probe_member(d, url: str, provision, args) -> dict:
    """A lamp that was in a mesh before the update, with many LEDs (#1688): MESH ON refuses
    under the heap floor only for a new join, so this one rejoins its mesh after the restart
    that resizes it to `--member-leds` and after every restart since, warned on the console
    and shown in the app (get_mesh: on, a member, MeshState.listen state 7). Joins at the
    set-up LED count first (room), as the app does (mesh_admin provision, persisted)."""
    from hitl_mesh_join_admin import Tool, _b64, admin_msg
    from mesh_join_admin_core import admin_error

    tool = Tool(_runfile(args.tool))
    probe: dict = {"setup_leds": args.leds, "member_leds": args.member_leds}
    problems: list[str] = []
    rep = asyncio.run(
        _ask(
            url,
            admin_msg(
                "provision",
                mesh_id=tool.mesh_id,
                site_secret=_b64(tool.new["site_secret"]),
                admin_key=_b64(tool.new["admin_key"]),
            ),
            "mesh",
        )
    )
    probe["provision"] = admin_error(rep)
    if probe["provision"] != "MESH_ADMIN_OK":
        return {"probe": probe, "problems": [f"provision: {probe['provision']}"], "verdict": "FAIL"}
    st = asyncio.run(_ask(url, {"type": "get_mesh"}, "mesh")).get("state") or {}
    probe["joined"] = {"on": bool(st.get("on")), "member": bool(st.get("member"))}

    def restarted(why: str, kick) -> dict:
        """Restart (`kick`), then what the lamp said and its get_mesh afterwards."""
        m0 = d.mark()
        kick()
        time.sleep(8.0)
        if not d.alive():  # the bridge goes with the USB console on some resets
            d.proc = None
            d.start(args.bridge_seconds)
            m0 = d.mark()
        nonlocal_url = provision()  # it leases again (a new forward)
        lines = d.since(m0)
        boot = next((t for t in lines if "[mesh] boot: this fixture is in a mesh" in t), None)
        warn = next((t for t in lines if "[mesh] warn on:" in t), None)
        refused = next((t for t in lines if "[mesh] fail on:" in t), None)
        m1 = d.mark()
        d.send("MESH INFO")
        info = d.wait_raw(r"\[mesh\] (info |discovery: )", 10, m1)
        st = asyncio.run(_ask(nonlocal_url, {"type": "get_mesh"}, "mesh")).get("state") or {}
        out = {
            "boot_line": boot and boot.strip(),
            "warn_line": warn and warn.strip(),
            "refused": refused and refused.strip(),
            "info": info.strip(),
            "on": bool(st.get("on")),
            "member": bool(st.get("member")),
            "listen": st.get("listen") or {},
        }
        if not (out["on"] and out["member"]):
            problems.append(
                f"{why}: not back in its mesh (get_mesh on={out['on']} member={out['member']})"
            )
        if refused:
            problems.append(f"{why}: MESH ON refused a stored membership: {refused.strip()}")
        if out["listen"].get("state") != 7:
            problems.append(f"{why}: get_mesh has no listen state 7 ({out['listen']})")
        if not warn and boot:
            problems.append(f"{why}: rejoined under the floor without the warning")
        return out, nonlocal_url

    def resize() -> None:
        asyncio.run(
            _ask(
                url,
                {"type": "set_led_count", "led_count": args.member_leds, "channel": 0},
                "led_count_state",
            )
        )

    probe["after_update"], url2 = restarted(f"resized to {args.member_leds} LEDs", resize)
    probe["after_restart"], url2 = restarted("a restart", lambda: d.send("CLOCK RESTART"))
    # Leave the DUT as found: out of the mesh, the set-up LED count.
    m0 = d.mark()
    d.send("MESH LEAVE")
    try:
        d.wait_raw(r"\[mesh\] (ok leave|left)", 10, m0)
    except TimeoutError:
        problems.append("MESH LEAVE: no reply (cleanup)")
    try:
        asyncio.run(
            _ask(
                url2,
                {"type": "set_led_count", "led_count": args.leds, "channel": 0},
                "led_count_state",
            )
        )
    except Exception as e:  # noqa: BLE001 — cleanup only; the next run flashes anyway
        _log(f"cleanup: LED count back to {args.leds}: {e}")
    return {"probe": probe, "problems": problems, "verdict": "FAIL" if problems else "PASS"}


def _player_hello_b64() -> str:
    from server import proto_wire  # driver-side codec (this runner, not the rig)

    hello = proto_wire.encode_client(
        {"type": "hello", "client": "mesh_reform_heap_kiosk", "app_version": "1"}
    )
    return base64.b64encode(hello).decode("ascii")


def _hold_thread(res, address: str, seconds: float, hello_b64: str | None):
    """mesh_ble_hold.py on the rig, in a thread; its output lands in the returned list."""
    out: list = []
    extra = f" --player-hello-b64 {hello_b64}" if hello_b64 else ""

    def go() -> None:
        cmd = (
            f"cd {res.tmp} && python3 -u mesh_ble_hold.py --address {address} "
            f"--seconds {seconds:.0f}{extra}"
        )
        p = res.ssh(cmd, capture=True, timeout=seconds + 120)
        out.append(((p.stdout or "") + (p.stderr or "")).strip())

    th = threading.Thread(target=go, daemon=True)
    th.start()
    return th, out


def _cycle(d, r, url: str, ble: str, kind: str, hello_b64: str, args) -> dict:
    """One field or kiosk cycle (see the module doc); the lamp is listening at its end."""
    heap_mark = d.mark()
    d.send("MESH INFO")  # the heap before the visit (`heap now`), for the cycle's margin
    try:
        d.wait_raw(r"\[mesh\] heap now ", 10, heap_mark)
    except TimeoutError:
        pass  # recorded as a missing `before`
    start = d.mark()
    hold_s = args.hold_s if kind == "kiosk" else 20.0  # field: the lamp ends it in seconds
    th, out = _hold_thread(r, ble, hold_s, hello_b64 if kind == "kiosk" else None)
    bare_paused = False
    if kind == "field":
        # A bare link only connects: it must NOT pause discovery (#1719, mesh_disc_pause.h);
        # the app's session below may, while the link is still up.
        try:
            d.wait_raw(r"\[ble\] link state=\d+ connected=1", 90, start)
        except TimeoutError:
            th.join(hold_s + 130)
            return grade_cycle(kind, events(d.since(start)), False, "".join(out), linked=False)
        time.sleep(args.settle_s)
        bare_paused = any("paused_free" in e for e in events(d.since(start)))
    else:
        try:
            d.wait_raw(r"discovery: paused while a BLE central", 90, start)
        except TimeoutError:
            th.join(hold_s + 130)
            return grade_cycle(kind, events(d.since(start)), False, "".join(out))
        time.sleep(args.settle_s)  # the hello answered before the wss client shows up
    stop = threading.Event()
    stats: dict = {}

    def app_session() -> None:
        try:
            asyncio.run(_ws_hold(url, "busy", stop, stats))
        except Exception as e:  # noqa: BLE001 — recorded
            stats["error"] = f"{type(e).__name__}: {e}"

    ws = threading.Thread(target=app_session, daemon=True)
    ws.start()
    t_end = time.monotonic() + 30.0
    while not stats.get("connected") and "error" not in stats and time.monotonic() < t_end:
        time.sleep(0.2)
    session_open = bool(stats.get("connected"))
    th.join(hold_s + 130)  # field: the lamp ended the link; kiosk: the hold's time is up
    # The central gone, the app session open: the lamp must listen again by itself.
    t_off = time.monotonic()
    resume_s = None
    while time.monotonic() - t_off < args.resume_s:
        ev = events(d.since(start))
        last = max((i for i, e in enumerate(ev) if "paused_free" in e), default=-1)
        if any("discovery_on" in e for e in ev[last + 1 :]):
            resume_s = round(time.monotonic() - t_off, 1)
            break
        if last < 0 and kind == "field":  # never paused: the block was kept, still listening
            resume_s = 0.0
            break
        time.sleep(1.0)
    if resume_s is not None:
        # Grade only once the lamp's own link-end line is in: it can trail the resume (the
        # lamp logs "central gone" first; the serial bridge adds its delay), a kiosk link's
        # end (#1753) and a field cycle's disc 0x16 alike (#1741's A/B: 400 ms late, graded
        # "the lamp did not end the bare BLE link"). Bounded; if it never comes, grade_cycle
        # still fails the cycle (a lamp that really kept the link).
        ended = link_ended if kind == "kiosk" else lamp_ended_link
        t_end = time.monotonic() + LINK_END_WAIT_S
        while not ended(events(d.since(start))) and time.monotonic() < t_end:
            time.sleep(0.2)
    g = grade_cycle(
        kind, events(d.since(start)), session_open, "".join(out), bare_paused=bare_paused
    )
    g["resume_s"] = resume_s
    if resume_s is None:
        g["resumed"] = False
        if NOT_RESUMED not in g.get("problems", []):
            g.setdefault("problems", []).append(NOT_RESUMED)
    stop.set()
    ws.join(30)
    g["app_session"] = {k: v for k, v in stats.items() if k in ("connected", "pings", "error")}
    g["ble_hold"] = "".join(out)[-400:]
    g["heap"] = heap_trace(events(d.since(heap_mark)))
    if not g.get("resumed"):  # listening again for the next cycle (recorded above)
        m1 = d.mark()
        d.send("MESH DISCOVER on")
        try:
            d.wait_raw(r"\[mesh\] discovery on", 10, m1)
        except TimeoutError:
            pass
    time.sleep(2.0)
    return g


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--probe-listen",
        action="store_true",
        help="a lamp with too many LEDs: check why it isn't listening and MESH ON's floor, no cycles",
    )
    ap.add_argument(
        "--probe-member",
        action="store_true",
        help="join a mesh at --leds, then resize to --member-leds and restart: the stored "
        "membership must rejoin (warned, listen state 7), never be refused; no cycles",
    )
    ap.add_argument("--member-leds", type=int, default=1024)
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
        help="mesh_admin_tool (--probe-member: the admin side of the app's provision)",
    )
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument(
        "--units",
        nargs=1,
        dest="unit_list",
        default=None,
        help="the C6 unit (same board for A/B runs)",
    )
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/heavySession.fxb"),
    )
    ap.add_argument("--leds", type=int, default=300)
    ap.add_argument(
        "--sweep",
        default="",
        help="measure only: the heap at each LED count, e.g. 300,480,560,600,1024,1024+1024",
    )
    ap.add_argument("--field", type=int, default=3, help="set-up flow cycles (bare BLE link)")
    ap.add_argument("--kiosk", type=int, default=2, help="live player session cycles")
    ap.add_argument("--hold-s", type=float, default=30.0, help="a kiosk hold's length")
    ap.add_argument(
        "--settle-s",
        type=float,
        default=6.0,
        help="the bare link (field) or the player hello (kiosk) before the wss session",
    )
    ap.add_argument(
        "--resume-s", type=float, default=150.0, help="how long the lamp may take to listen again"
    )
    ap.add_argument("--bridge-seconds", type=float, default=3600)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_reform_heap")
    )
    args = ap.parse_args()
    args.unit = args.unit_list[0] if args.unit_list else None
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
