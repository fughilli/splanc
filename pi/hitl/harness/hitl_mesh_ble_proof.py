"""mesh_ble_proof: force both BLE-link cases of the peer-proof rule on real C6s (#1200).

Three DUTs on one rig, the dev mesh image (no firmware hook). a and b form mesh A on
Wi-Fi (MESH KEY). c is a Bluetooth-only lamp (`MESH AIR off`, `MESH IP off`).

  foreign  c keys into mesh F: another mesh id with A's 16-bit beacon tag, so c takes an A
           member as its BLE parent (the collision that let a stranger in before #1200).
           No member of A ever counts c, each such link closes at about PROVE_US (20 s),
           c counts no one, and a and b stay formed members.
  genuine  c keys into A: it can reach the mesh only over a BLE parent link. The link forms,
           both ends prove it (prove_ms > 0) and count each other (parent peers=2, other 1,
           c 1), and it holds with no foreign close. Repeated --genuine-n times (c's mesh
           off and on) for prove_ms's spread; each must prove inside half of PROVE_US.
  stale    c's mesh goes off with its link up: its parent stops counting it (the link
           closes with c's mesh; before, the parent counted c for minutes).

Only links between a, b and c are timed and counted: each lamp's console names its peer, and
boards on other rigs are in Bluetooth range (#1855). While such a stranger holds one of the
three lamps' only connection, the foreign case waits that much longer.

No DUT may reset. Writes results.json under --out; exit 0 iff every case passes.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import sys
import threading
import time
from contextlib import ExitStack

from hitl_mesh_apply_at_skew import TimeDut
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_ble_proof_core import (
    ble_address,
    colliding_id,
    foreign_problems,
    genuine_peers_problem,
    held_by_stranger,
    link_spans,
    member_link_problem,
    mesh_tag,
    own_durations,
    own_foreign_closes,
    parse_ble,
    peers_of,
    prove_problem,
    stranger_s,
)
from mesh_smoke_core import formed, is_reset
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))


def _log(msg: str) -> None:
    print(f"[ble_proof] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def ble_line(d) -> dict:
    """d's `[ble]` MESH INFO line (mesh_ble_proof_core.parse_ble), {} if none came."""
    for attempt in (1, 2):
        m = d.mark()
        d.send("MESH INFO")
        try:
            d.wait_raw(r"\[mesh\] infoend", 8.0, m)
        except TimeoutError:
            continue
        for t in d.since(m):
            b = parse_ble(t)
            if b is not None:
                return b
        return {}
    return {}


def peers(d) -> int | None:
    """d's mesh/peers (the BLE peer counts only once proven), from MESH TOPICS."""
    m = d.mark()
    d.send("MESH TOPICS")
    try:
        d.wait_raw(r"\[mesh\] topicsend", 8.0, m)
    except TimeoutError:
        pass
    return peers_of(d.since(m))


def mesh_state(d) -> dict:
    kv = d.info3()
    return {
        k: kv.get(k)
        for k in ("phase", "id", "mesh_id", "paused_ms", "member_ms", "heap_free", "heap_largest")
        if k in kv
    }


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    bundle = _runfile(args.bundle)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    shipped = [
        os.path.join(_HERE, f) for f in ("mesh_serial_bridge.py", "hitl_improv.py", "improv.py")
    ]
    from mesh_gang import acquire_gang

    rec: dict = {"units": {}, "genuine": {}, "foreign": {}, "why": []}
    why: list[str] = rec["why"]
    duts: list[TimeDut] = []
    with ExitStack() as stack:
        for i, r in enumerate(acquire_gang(stack, args.units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, "abc"[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        a, b, c = duts
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("rig serves no AP")
        ssid, psk = wifi
        boot: dict[str, str] = {}
        addr: dict[str, str] = {}

        def flash(d: TimeDut) -> None:
            try:
                log = _flash(d.res, bundle, d.label)
                addr[d.label] = ble_address(log)
                boot[d.label] = log
            except (SystemExit, ValueError) as e:
                _log(f"{d.label}: {e}")

        ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        for d in duts:
            if d.label not in boot:
                raise SystemExit(f"{d.label}: flash did not complete")
            if not ble_advertising(boot[d.label]):
                p = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                boot[d.label] = (p.stdout or "") + (p.stderr or "")
                if not ble_advertising(boot[d.label]):
                    raise SystemExit(f"{d.label}: app never came up after flash")
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)

        def lease(d: TimeDut, since: int) -> None:
            d.ip = _wait_lease(d, since, args.lease_timeout)
            port = stack.enter_context(d.res.forward(d.ip, 443))
            d.url = f"wss://localhost:{port}/ws"
            _log(f"{d.label} ({d.res._unit}) leased")

        for d in duts:
            m = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            lease(d, m)
        for d in duts:
            asyncio.run(_load_effect(d.url, fxb, args.leds))
            if not d.alive():
                m0 = d.mark()
                d.proc = None
                d.start(args.bridge_seconds)
                d.send(f"PROV {ssid} {psk}", secret=True)
                lease(d, m0)
        time.sleep(4.0)
        rec["units"] = {d.label: d.res._unit for d in duts}
        start = {d.label: d.mark() for d in duts}

        with ExitStack() as ap:
            if not args.no_ap_lock:
                ap.enter_context(a.res.ap_lock("mesh_ble_proof"))
            mesh_a = secrets.randbits(31) | 1
            mesh_f = colliding_id(mesh_a)
            assert mesh_tag(mesh_f) == mesh_tag(mesh_a) and mesh_f != mesh_a
            site_a, site_f = secrets.token_hex(32), secrets.token_hex(32)
            for d in duts:
                d.alone()

            def key(d: TimeDut, mesh_id: int, site: str, air: bool) -> None:
                m = d.mark()
                d.send("MESH ON")
                d.mesh("ok", m, 10.0)
                # Off as shipped (ble_leg.rs LASTING_LINKS): a fresh mesh starts without them.
                d.cmd("MESH BLE lasting", "ok", 5.0)
                d.paths_on()
                if not air:
                    d.cmd("MESH AIR off", "ok", 5.0)
                    d.cmd("MESH IP off", "ok", 5.0)
                m = d.mark()
                d.send(f"MESH KEY {mesh_id:08x} {site}", secret=True)
                d.mesh("ok", m, 5.0, mesh_id=f"{mesh_id:08x}")

            # ---- mesh A on Wi-Fi ---------------------------------------------------------
            ble_before = {d.label: ble_line(d) for d in (a, b)}
            key(a, mesh_a, site_a, True)
            key(b, mesh_a, site_a, True)
            ids = {}
            for d in (a, b):
                d.info3()
                ids[d.label] = d.node_id
            own = {"a": {addr["c"]}, "b": {addr["c"]}, "c": {addr["a"], addr["b"]}}

            def rig_now() -> float:
                return max((x.host_us for d in duts for x in d.stamped[-1:]), default=0) / 1e6

            def spans(d: TimeDut, since: float = 0.0) -> list[dict]:
                """d's links that were up at rig-clock second `since` or came later."""
                got = link_spans(d.since_timed(start[d.label]))
                return [x for x in got if x["down"] is None or x["down"] > since]

            def linked(d: TimeDut, bl: dict) -> bool:
                """d holds a link, and not with a board from outside this test."""
                return bool(bl.get("link")) and not held_by_stranger(spans(d), own[d.label])

            end = time.monotonic() + args.form_timeout
            while time.monotonic() < end and not (
                formed(a.nb(), [ids["b"]]) and formed(b.nb(), [ids["a"]])
            ):
                time.sleep(0.5)
            if not (formed(a.nb(), [ids["b"]]) and formed(b.nb(), [ids["a"]])):
                why.append("bench: a and b never formed on Wi-Fi")
                raise SystemExit("not formed")
            _log("a+b formed on Wi-Fi")
            problem = member_link_problem(ble_before, {d.label: ble_line(d) for d in (a, b)})
            if problem:
                why.append(problem)

            def c_off() -> None:
                m = c.mark()
                c.send("MESH OFF")
                try:
                    c.mesh("ok", m, 10.0)
                except TimeoutError:
                    pass

            def wait_unlinked(s: float) -> float | None:
                t = time.monotonic()
                while time.monotonic() - t < s:
                    if not any(ble_line(d).get("link") for d in (a, b)):
                        return round(time.monotonic() - t, 1)
                    time.sleep(1.0)
                return None

            # ---- foreign: c in F (a different mesh id, A's beacon tag) -------------------
            # c's link must be the first one: each lamp has one connection, so with a and b still
            # linked (to each other, or to another bench's lamp) c could not link at all, and
            # what was timed was their link (trains 1226-455 and -456).
            f = rec["foreign"]
            f["free_after_s"] = wait_unlinked(60)
            if f["free_after_s"] is None:
                why.append("foreign: a or b still held a Bluetooth link before c came")
                raise SystemExit("no free lamp")
            base = {d.label: ble_line(d) for d in (a, b)}
            f["base"] = base
            base_peers = {d.label: peers(d) for d in (a, b)}
            f["base_peers"] = base_peers
            at = rig_now()
            key(c, mesh_f, site_f, False)
            base["c"] = ble_line(c)
            _log(
                f"foreign: c keyed into F (tag {mesh_tag(mesh_f):04x} = A's), peers before {base_peers}"
            )
            t0 = time.monotonic()
            trace = []
            durations: list[dict] = []
            strangers = 0.0
            max_peers = {"a": 0, "b": 0}
            c_peers_max = 0
            # Until --foreign-links links have come and gone (each held ~PROVE_US), at most
            # --foreign-s, and as long again as strangers held a lamp (at most twice in all).
            while (
                time.monotonic() - t0 < args.foreign_s + min(strangers, args.foreign_s)
                and len(durations) < args.foreign_links
            ):
                now = round(time.monotonic() - t0, 1)
                row = {"t": now}
                for d in (a, b):
                    bl = ble_line(d)
                    p = peers(d)
                    row[d.label] = {
                        "link": bl.get("link"),
                        "foreign": bl.get("foreign"),
                        "other_mesh": bl.get("other_mesh"),
                        "peers": p,
                    }
                    if p is not None:
                        max_peers[d.label] = max(max_peers[d.label], p)
                pc = peers(c)
                row["c_peers"] = pc
                # c listened (in no mesh, counting every lamp it heard) until its key: those
                # Wi-Fi neighbours age out within a few seconds (seen: 6 -> 0 in 5 s).
                if now >= args.settle_s:
                    c_peers_max = max(c_peers_max, pc or 0)
                trace.append(row)
                got_links = {d.label: spans(d, at) for d in duts}
                durations = [
                    {"dut": x, "s": s_}
                    for x in ("a", "b")
                    for s_ in own_durations(got_links[x], own[x])
                ]
                strangers = sum(stranger_s(v, own[k], at, rig_now()) for k, v in got_links.items())
                time.sleep(0.5)
            f["trace"] = trace
            f["durations"] = durations
            f["links"] = got_links
            f["addr"] = addr
            f["strangers_s"] = round(strangers, 1)
            f["max_peers"] = max_peers
            f["c_peers_max"] = c_peers_max
            end_ble = {d.label: ble_line(d) for d in (a, b, c)}
            f["end_ble"] = end_ble
            f["state"] = {d.label: mesh_state(d) for d in (a, b)}
            # Either end closes it at PROVE_US: the member (no frame of A came) or c (no frame
            # of F came); c's link waited from slightly earlier, so it is usually c.
            closed = sum(
                own_foreign_closes(
                    end_ble[d.label].get("foreign", 0) - base[d.label].get("foreign", 0),
                    spans(d, at),
                    own[d.label],
                )
                for d in duts
            )
            other = sum(
                end_ble[x].get("other_mesh", 0) - base[x].get("other_mesh", 0) for x in ("a", "b")
            )
            f["closed_foreign"] = closed
            f["other_mesh"] = other
            c_end = {
                k: end_ble["c"].get(k) for k in ("connects", "up", "down", "foreign", "other_mesh")
            }
            _log(
                f"foreign: durations={durations} closed_foreign={closed} other_mesh={other} "
                f"max_peers={max_peers} c_peers_max={c_peers_max} c_end={c_end} "
                f"strangers held a lamp for {strangers:.1f} s"
            )
            why += foreign_problems(base_peers, max_peers, durations, closed, c_peers_max)
            if not (formed(a.nb(), [ids["b"]]) and formed(b.nb(), [ids["a"]])):
                why.append("foreign: a and b no longer formed")

            # ---- genuine: c BLE-only in A -----------------------------------------------
            g = rec["genuine"]
            c_off()
            g["unlinked_s"] = wait_unlinked(30)
            key(c, mesh_a, site_a, False)
            c.info3()
            ids["c"] = c.node_id
            before = {d.label: ble_line(d).get("foreign", 0) for d in (a, b, c)}
            at = rig_now()
            t0 = time.monotonic()
            got = None
            samples = []
            while time.monotonic() - t0 < args.link_timeout:
                bc = ble_line(c)
                samples.append({"t": round(time.monotonic() - t0, 1), "c": bc})
                if linked(c, bc) and bc.get("prove_ms", 0) > 0:
                    got = bc
                    break
                time.sleep(2.0)
            g["link_s"] = round(time.monotonic() - t0, 1) if got else None
            g["c_ble"] = got or (samples[-1]["c"] if samples else {})
            par = None
            if not got:
                why.append(f"genuine: c never proved a BLE link in {args.link_timeout:.0f}s")
            else:
                _log(
                    f"genuine: c linked + proved after {g['link_s']} s: {got.get('link')} prove_ms={got['prove_ms']}"
                )
                time.sleep(3.0)
                bl = {d.label: ble_line(d) for d in (a, b, c)}
                par = next((x for x in (a, b) if linked(x, bl[x.label])), None)
                g["ble"] = bl
                g["parent"] = par.label if par else None
                pe = {d.label: peers(d) for d in (a, b, c)}
                g["peers"] = pe
                _log(
                    f"genuine: parent={g['parent']} peers={pe} prove_ms="
                    + json.dumps(
                        {k: (v.get("prove_ms"), v.get("prove_ms_max")) for k, v in bl.items()}
                    )
                )
                if par is None:
                    why.append("genuine: no member of A shows the link")
                else:
                    pp = genuine_peers_problem(pe, par.label)
                    if pp:
                        why.append(pp)
                time.sleep(args.hold_s)
                bh = {d.label: ble_line(d) for d in (a, b, c)}
                g["after_hold"] = bh
                if not linked(c, bh["c"]):
                    why.append("genuine: c's link dropped during the hold")
                fg = {
                    d.label: own_foreign_closes(
                        bh[d.label].get("foreign", 0) - before[d.label],
                        spans(d, at),
                        own[d.label],
                    )
                    for d in duts
                }
                if any(fg.values()):
                    why.append(f"genuine: a proven link closed as foreign: {fg}")
                g["peers_after_hold"] = {d.label: peers(d) for d in (a, b, c)}

            # ---- repeats: the genuine link again, to see prove_ms's spread ----------------
            # Each cycle: c's mesh off (its link closes with it), on again, BLE-only in A.
            # While the link is up and not proven yet, c's envelope counters every ~0.5 s say
            # what kept its parent's frames from opening.
            cycles = rec["cycles"] = []
            for k in range(1, args.genuine_n):
                cy: dict = {"k": k}
                c_off()
                cy["unlinked_s"] = wait_unlinked(20)
                key(c, mesh_a, site_a, False)
                t0 = time.monotonic()
                env: list = []
                got = None
                while time.monotonic() - t0 < args.link_timeout:
                    bc = ble_line(c)
                    if linked(c, bc) and bc.get("prove_ms", 0) > 0:
                        got = bc
                        break
                    if bc.get("link"):
                        try:
                            e = c.stats()["env"]
                            env.append(
                                {
                                    "t": round(time.monotonic() - t0, 1),
                                    "up_ms": bc["link"]["up_ms"],
                                    "rx": bc.get("rx"),
                                    **{
                                        x: e.get(x)
                                        for x in (
                                            "opened",
                                            "unsynced",
                                            "too_old",
                                            "dup",
                                            "bad_mic",
                                            "no_key",
                                            "unreserved",
                                            "foreign",
                                            "sealed",
                                            "sealed_long",
                                            "plain",
                                        )
                                    },
                                }
                            )
                        except TimeoutError:
                            pass
                        time.sleep(0.3)
                    else:
                        time.sleep(1.0)
                cy["env"] = env
                if not got:
                    cy["fail"] = "no proven link"
                    why.append(
                        f"genuine cycle {k}: c never proved a BLE link in {args.link_timeout:.0f}s"
                    )
                    cycles.append(cy)
                    continue
                cy["link_s"] = round(time.monotonic() - t0, 1)
                cy["c_prove_ms"] = got["prove_ms"]
                time.sleep(1.0)
                par_k = next((x for x in (a, b) if linked(x, ble_line(x))), None)
                cy["parent"] = par_k.label if par_k else None
                cy["parent_prove_ms"] = ble_line(par_k).get("prove_ms") if par_k else None
                _log(
                    f"cycle {k}: linked {cy['link_s']} s, prove_ms c={cy['c_prove_ms']} "
                    f"parent({cy['parent']})={cy['parent_prove_ms']} env samples={len(env)}"
                )
                cycles.append(cy)
            pm = [g["c_ble"].get("prove_ms")] if g.get("link_s") else []
            pm += [cy["c_prove_ms"] for cy in cycles if "c_prove_ms" in cy]
            pp = [((g.get("ble") or {}).get(g.get("parent") or "", {}) or {}).get("prove_ms")] + [
                cy.get("parent_prove_ms") for cy in cycles
            ]
            pp = [x for x in pp if x]
            rec["prove_ms"] = {"c": pm, "parent": pp}
            _log(
                f"prove_ms over {len(pm)} genuine links: c(central) {sorted(pm)}; parent(peripheral) {sorted(pp)}"
            )
            pr = prove_problem(pm + pp)
            if pr:
                why.append(pr)
            # stale needs c linked: link it once more
            par = None
            c_off()
            wait_unlinked(20)
            key(c, mesh_a, site_a, False)
            t0 = time.monotonic()
            while time.monotonic() - t0 < args.link_timeout:
                if ble_line(c).get("prove_ms", 0) > 0:
                    par = next((x for x in (a, b) if linked(x, ble_line(x))), None)
                    break
                time.sleep(1.0)

            # ---- stale: c's mesh goes off with the link up --------------------------------
            s = rec["stale"] = {}
            if par is not None:
                c_off()
                t0 = time.monotonic()
                dropped = None
                while time.monotonic() - t0 < args.stale_s:
                    p = peers(par)
                    if p is not None and p <= 1:
                        dropped = round(time.monotonic() - t0, 1)
                        break
                    time.sleep(1.0)
                s["parent_uncounted_s"] = dropped
                s["parent_ble"] = ble_line(par)
                _log(
                    f"stale: c's mesh off; parent {par.label} stopped counting it after {dropped} s; "
                    f"ble={s['parent_ble'].get('link')}"
                )
                if dropped is None:
                    why.append(
                        f"stale: parent {par.label} still counts c {args.stale_s:.0f} s after c's mesh went off"
                    )

            for d in duts:
                rs = [t for t in d.since(start[d.label]) if is_reset(t)]
                if rs:
                    why.append(f"{d.label}: reset {rs[:2]}")
                paused = [t for t in d.since(start[d.label]) if "discovery: paused" in t]
                if d is not c and paused:
                    why.append(f"{d.label}: mesh paused: {paused[:2]}")
                if d is not c and mesh_state(d).get("phase") != "member":
                    why.append(f"{d.label}: no longer a member")
        for d in duts:
            m = d.mark()
            d.send("MESH OFF")
            try:
                d.mesh("ok", m, 5.0)
            except TimeoutError:
                pass
    verdict = "PASS" if not why else "FAIL"
    rec["verdict"] = verdict
    with open(os.path.join(args.out, "results.json"), "w") as fh:
        json.dump(rec, fh, indent=1, default=str)
    _log(f"RESULT {verdict} {why}")
    return 0 if verdict == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_ble_proof"))
    ap.add_argument("--units", nargs="+", default=[None, None, None])
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb",
        default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshNeighbourProbe.fxb"),
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--link-timeout", type=float, default=120.0)
    ap.add_argument("--hold-s", type=float, default=20.0)
    ap.add_argument("--stale-s", type=float, default=40.0)
    ap.add_argument("--settle-s", type=float, default=8.0)
    ap.add_argument(
        "--genuine-n",
        type=int,
        default=10,
        help="genuine links in all (the first one checked in full)",
    )
    ap.add_argument("--foreign-s", type=float, default=90.0)
    ap.add_argument("--foreign-links", type=int, default=1, help="foreign links to see close")
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--bridge-seconds", type=float, default=1800.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_ble_proof")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
