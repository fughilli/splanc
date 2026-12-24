"""Mesh clock synchronisation and control "fights" on hardware: a gateway and at least
three members of one rig, one of them a P4 + C6 unit at 1620 LEDs.

From field testing: lamps of one mesh popped effect phase while every member reported
`timeErrUs=40` and `sync=2` (#1424), and lamps reloaded their effects when a gateway catch-up
fought a local load (#1416, #1439). This gate measures what the lights do, not what the
members say about themselves (mesh_sync_fight_core explains each observable):

  setup     flash every unit (--erase-fs), Improv onto the rig AP, a map on each; the P4
            member gets the field shape (343 + 1277 = 1620 LEDs, no strip needed)
  form      a closed mesh (this run's admin key) on every unit; every member joined and
            listed by the gateway; the gateway's app session unlocked with a grant
  synced    every unit reports mesh time synced
  phase     the integrator effect shared through the gateway, then --measure-s of
            measurement: mesh-time agreement at the rig AP's beacons (fine), each member's
            effect time against the rig's capture clock (coarse, includes the P4's render
            clock), and the integrator's start on every member (shared-state phase)
  reboot-*  a member is reset (a C6, then the P4): its clock re-converges within a bound,
            it steps at most once while it rejoins, nobody else steps or reloads, and its
            integrator comes back in phase (shared state restored by the catch-up)
  rf        one member's mesh radio is off for --rf-off-s (MESH OFF / MESH ON on its own
            console): it free-runs, then slews back; nobody else is disturbed
  gateway   the app session moves to another member (the old one closes): a new share goes
            out through it; no member leaves sync or steps, no phase pop
  split     two members' mesh radios off at once for --split-off-s (the remaining side has
            no step quorum); both re-merge within a bound, steps only while rejoining
  fight-local   with the whole-mesh session live, an effect loaded directly on one member
            (no mesh): it keeps it, the others keep the mesh's, no reload loop; a new app
            session's catch-up keeps it (#1416/#1439, as //pi/hitl/harness:p4_mesh_member);
            a newer whole-mesh share wins everywhere
  fight-two two app sessions on two fixtures share different effects at once, --fight-rounds
            times alternating who sends first: every member converges on one effect, the
            same rule picks it every round, and nothing reloads after
  soak      --soak-min minutes of whole-mesh driving (set_uniforms through the gateway every
            --drive-s) on the integrator effect: no phase pop, no reload, agreement held
  leave     every unit leaves the mesh (the rig as found), on every exit path

Safety: each unit is bound to the identity its own reservation's serial printed; every
Welcome must carry it (hitl_p4_release_gate.Gate.verify); boards are reached only at their
provisioned addresses, never looked up by name or found by scanning. Leaving the mesh is in a
`finally` (the app leave with the provisioner token, else MESH LEAVE on the unit's own
console). Every failure's DUT logs are under --log-dir and the reservations' serial captures.

Prints one `RESULT phase=<p> verdict=PASS|FAIL|NOT_VERIFIED` per phase and a `METRICS` json
line; exit 0 only when every phase passes.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import math
import os
import re
import secrets
import signal
import sys
import time
from contextlib import ExitStack

import hitl_p4_mesh_member as mm
import hitl_p4_release_gate as rg
import mesh_sync_fight_core as core
from mesh_join_admin_core import admin_error

Phase = rg.Phase
log = mm.log

# The integrator effect: `secs + frac` (acc) integrates dt (shared: a catch-up restores
# it), `tt` is the frame's time; the harness reads them from the VM. `level` is what the
# soak drives (it never touches acc). acc is split into whole seconds and a fraction below
# one: one f32 accumulator drifted against `time` by tens of ms a minute on hardware
# (run 2: adding a ~12 ms dt to a ~500 s f32 rounds the same way every frame), which would
# read as a phase pop; below 1.0 the rounding stays under 0.2 ms a minute. secs wraps at an
# hour (bounded state). State slots: secs 0, frac 1, tt 2 (fx_compile --disasm).
# MESH OFF / ON (mesh_glue.h) print "ok off" / "ok on ..." then the heap line; a P4's
# forwarded copy of the C6's console has dropped the "ok" line (run 5) while keeping the
# heap line, so either is the answer.
WEAK_RE = re.compile(r"\[wifi\] TXATTEN (\d+) dB")
OFF_RE = re.compile(r"\[mesh\] (ok off|heap after_off)")
ON_RE = re.compile(r"\[mesh\] (ok on|heap after_on)")
INT_ID = "__sync_int"
INT_SRC = """uniform float level : 0.0 .. 1.0 = 0.6;
shared state float secs;
shared state float frac;
state float tt;
void update() {
  frac = frac + dt;
  if (frac >= 1.0) { frac = frac - 1.0; secs = secs + 1.0; }
  if (secs >= 3600.0) { secs = secs - 3600.0; }
  tt = time;
}
vec3 shade(Led led) {
  float p = fract(frac * 0.25 + secs * 0.25 + led.pos.x);
  return vec3(p * level, 0.2 * level, (1.0 - p) * level);
}
"""
SOLIDS = {
    "E1": (0.8, 0.1, 0.1),
    "E2": (0.1, 0.8, 0.1),
    "E3": (0.1, 0.1, 0.8),
    "E4": (0.8, 0.8, 0.1),
    "E5": (0.1, 0.8, 0.8),
    "E6": (0.8, 0.1, 0.8),
}
P4_GPIO_LEDS, P4_DDP_LEDS, P4_DDP_CHANNEL = 343, 1277, 2


# ------------------------------------------------------------------------------------------
# Time
# ------------------------------------------------------------------------------------------


class Clock:
    """The rig capture's time scale (UTC seconds of the day, as the capture stamps lines)
    and the harness's waits. The offline test swaps in logical time."""

    def __init__(self) -> None:
        # Seconds since the UTC midnight the run started on: the capture's stamps are UTC
        # seconds of the day, and parse_capture puts each line on the day nearest this.
        self._base = time.time() // core.DAY * core.DAY

    def stamp(self) -> float:
        return time.time() - self._base

    def mono(self) -> float:
        return time.monotonic()

    async def sleep(self, s: float) -> None:
        await asyncio.sleep(s)


# ------------------------------------------------------------------------------------------
# A unit on the rig
# ------------------------------------------------------------------------------------------


class Node:
    """One unit of the mesh, bound to its own reservation (hitl_p4_mesh_member.Unit: the
    release gate's board handling). Holds at most one wss session to it: a fixture takes
    one client, and on the gateway that session is the app's."""

    def __init__(self, unit: mm.Unit) -> None:
        self.u = unit
        self.label = unit.label
        self.kind = "p4" if unit.sku == "esp32p4-c6" else "c6"
        self.conn = None
        self.session_id = 0  # the admin session this node's connection unlocked (0: none)
        self.evs: list[core.Ev] = []
        self.meshed = False
        self.token = None
        self.now = lambda: None  # the harness clock (SyncFight sets it): see parse_capture

    # --- session --------------------------------------------------------------------
    async def session(self):
        if self.conn is None:
            port = await asyncio.to_thread(self.u.port)
            self.conn, _ = await rg.Conn.open(port, 120, self.u.verify)
            self.session_id = 0
        return self.conn

    async def close(self) -> None:
        if self.conn is not None:
            await self.conn.close()
        self.conn = None
        self.session_id = 0

    async def call(self, msg: dict, expect: str, timeout: float = 15.0) -> dict:
        """One request on this node's session; a dropped session is reopened once (a new
        session: on the gateway that ends the app session, so the caller re-unlocks)."""
        for attempt in (0, 1):
            try:
                c = await self.session()
                return await c.call(msg, expect, timeout)
            except rg.IdentityMismatch:
                raise
            except Exception as e:  # noqa: BLE001
                await self.close()
                if attempt:
                    raise
                log(f"[{self.label}] {msg['type']}: {type(e).__name__} {e}; reopening")
        raise AssertionError("unreachable")

    # --- console --------------------------------------------------------------------
    async def pull(self, tag: str) -> list[core.Ev]:
        text = await asyncio.to_thread(self.u.console_since, tag)
        new = core.parse_capture(text, self.evs[-1].t if self.evs else None, ref=self.now())
        self.evs.extend(new)
        return new

    async def console_line(self, line: str) -> str:
        return await asyncio.to_thread(self.u.console_line, line)

    async def reboot(self, tag: str) -> str:
        """Reset the unit (its reservation's console RTS -> EN). The capture pauses only for
        the few seconds the monitor holds the port."""
        await self.close()
        return await asyncio.to_thread(self.u.console, 8, tag, True)

    def booted(self, console: str) -> bool:
        return "ESP-ROM" in console or self.u.identity_of(console) is not None

    def save(self, name: str, text: str) -> None:
        self.u.save(name, text)


# ------------------------------------------------------------------------------------------
# The scenario
# ------------------------------------------------------------------------------------------


def mesh_send(inner: dict, op: int, lead_ms: int = 0, timeout_ms: int = 12000) -> dict:
    m = mm.mesh_send(inner, op, timeout_ms=timeout_ms)
    if lead_ms:
        m["lead_ms"] = lead_ms
    return m


def submit(eid: str, fxb: bytes) -> dict:
    return {
        "type": "submit_effect",
        "effect_id": eid,
        "fxb": base64.b64encode(fxb).decode(),
        "activate": True,
        "deck": 0,
    }


class SyncFight:
    def __init__(self, args, nodes: list[Node], clock: Clock, tool, fx: dict[str, bytes]):
        self.args = args
        self.nodes = nodes
        self.gw = nodes[0]  # the app's gateway (a C6 player)
        self.clock = clock
        self.tool = tool
        self.fx = fx
        self.phases: list[Phase] = []
        self.metrics: dict = {}
        self.op = 900
        self.mesh_look = ""  # the last whole-mesh effect
        self.integ: dict[str, list[core.Integ]] = {n.label: [] for n in nodes}
        self.integ_ok: dict[str, bool] = {}
        self.seq = 0
        self.node_of: dict[str, int] = {}  # member label -> its mesh node id (form)
        self.weak_on: set[str] = set()  # units whose TX is capped (weak-soak); undone on exit
        self.weak_base: dict[str, int] = {}  # their TXATTEN before (the rig's cap): restored
        for n in nodes:
            n.now = clock.stamp  # every unit's capture on the harness clock's one time scale

    # --- helpers ------------------------------------------------------------------------
    def node(self, label: str) -> Node:
        return next(n for n in self.nodes if n.label == label)

    def members(self) -> list[Node]:
        return [n for n in self.nodes if n is not self.gw]

    def c6_members(self) -> list[Node]:
        return [n for n in self.members() if n.kind == "c6"]

    def p4_members(self) -> list[Node]:
        return [n for n in self.members() if n.kind == "p4"]

    async def pull_all(self, tag: str) -> None:
        for n in self.nodes:
            await n.pull(tag)

    def window(self, n: Node, t0: float, t1: float = math.inf) -> list[core.Ev]:
        return [e for e in n.evs if t0 <= e.t <= t1]

    async def unlock(self, n: Node) -> str | None:
        """An app session on `n`: its connection unlocks the admin session with a grant for
        a new session id (a new connection first when `fresh`)."""
        s = (await n.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
        session = secrets.randbits(31) | 1
        grant = self.tool.grant(
            session,
            int(s.get("node", 0)),
            mm._unb64(s.get("deviceKey")),
            int(s.get("meshS", 0)) + 3600,
        )
        rep = await n.call(
            mm.admin_msg("unlock", grant=base64.b64encode(grant).decode()), "mesh", 15
        )
        err = admin_error(rep)
        if err in (None, "MESH_ADMIN_OK"):
            n.session_id = session
        return err

    async def new_app_session(self, n: Node) -> str | None:
        await n.close()
        return await self.unlock(n)

    async def share(self, via: Node, eid: str, lead_ms: int | None = None) -> dict:
        self.op += 1
        op = self.op
        inner = submit(eid, self.fx[eid])
        lead = self.args.lead_ms if lead_ms is None else lead_ms
        rep = await via.call(mesh_send(inner, op, lead), "mesh", 30)
        res = rep.get("result") or {}
        end = self.clock.mono() + 30
        while int(res.get("opId", 0) or 0) != op and self.clock.mono() < end:
            r = await via.call({"type": "get_mesh"}, "mesh", 5)
            res = ((r.get("state") or {}).get("lastResult")) or {}
            if int(res.get("opId", 0) or 0) == op:
                break
            await self.clock.sleep(1.0)
        return res

    async def drive(self, via: Node, level: float) -> str:
        """One live whole-mesh control, as the app's fader sends it (hitl_mesh_gateway
        `live`): a seq'd set_uniforms (commit false) on arrival, no member answers asked
        for; the gateway acks it (control_ack). The integrator effect's `level` only: no
        reload, no acc. Returns "ack", "refused: ..." or "no_ack" (the gateway may drop an
        ack when its window is full). A missed ack never reopens the session: a new
        connection is a new app session, and the old one's grant would be gone."""
        self.op += 1
        self.seq += 1
        inner = {
            "type": "set_uniforms",
            "deck": 0,
            "values": [{"slot": 0, "value": [level]}],
            "seq": self.seq,
            "commit": False,
        }
        msg = mm.mesh_send(inner, self.op)
        msg["want_reply"] = False
        try:
            c = await via.session()
            rep = await c.call(msg, "control_ack", 3.0)
        except (asyncio.TimeoutError, TimeoutError):
            return "no_ack"
        if rep.get("type") == "control_ack":
            return "ack"
        return f"refused: {json.dumps(rep)[:160]}"

    async def playing(self, n: Node) -> str:
        try:
            r = await n.call({"type": "get_effect_uniforms"}, "effect_uniforms", 10)
        except rg.IdentityMismatch:
            raise
        except Exception as e:  # noqa: BLE001
            return f"({type(e).__name__})"
        return r.get("effectId") or r.get("effect_id") or ""

    async def plays(self, nodes: list[Node] | None = None) -> dict[str, str]:
        return {n.label: await self.playing(n) for n in nodes or self.nodes}

    async def wait_plays(self, want: dict[str, str], timeout: float) -> dict[str, str]:
        end = self.clock.mono() + timeout
        got: dict[str, str] = {}
        while True:
            got = {lbl: await self.playing(self.node(lbl)) for lbl in want}
            if got == want or self.clock.mono() >= end:
                return got
            await self.clock.sleep(2.0)

    async def wait_converged(
        self, timeout: float, among: set[str]
    ) -> tuple[str | None, dict[str, str]]:
        """Until every member plays the same one of `among`."""
        end = self.clock.mono() + timeout
        while True:
            got = await self.plays()
            w = core.converged(got)
            if w in among:
                return w, got
            if self.clock.mono() >= end:
                return None, got
            await self.clock.sleep(2.0)

    async def read_integ(self, n: Node) -> core.Integ | None:
        """(time, acc) from n's VM: get_fx_snapshot of the STATE section (acc = secs + frac,
        slots 0 and 1, shared; tt slot 2). None if n cannot serve it (or runs another
        effect)."""
        if self.integ_ok.get(n.label) is False:
            return None
        try:
            r = await n.call(
                {
                    "type": "get_fx_snapshot",
                    "section": "SECTION_STATE",
                    "deck": 0,
                    "offset": 0,
                    "max_len": 12,
                },
                "fx_debug",
                10,
            )
        except rg.IdentityMismatch:
            raise
        except Exception as e:  # noqa: BLE001
            log(f"[{n.label}] fx snapshot: {type(e).__name__} {e}")
            return None
        ch = r.get("chunk") or {}
        data = base64.b64decode(ch.get("data") or "")
        if r.get("type") == "error" or len(data) < 12:
            if n.label not in self.integ_ok:
                log(f"[{n.label}] no integrator state: {json.dumps(r)[:200]}")
            self.integ_ok[n.label] = False
            return None
        self.integ_ok[n.label] = True
        secs, frac, tt = core.decode_state(data)[:3]
        acc = secs + frac
        x = core.Integ(self.clock.stamp(), tt, acc)
        self.integ[n.label].append(x)
        return x

    async def sample_integ(self) -> dict[str, core.Integ]:
        out = {}
        for n in self.nodes:
            x = await self.read_integ(n)
            if x is not None:
                out[n.label] = x
        return out

    # --- measurement ----------------------------------------------------------------------
    def measure(
        self,
        ph: Phase,
        t0: float,
        t1: float,
        disturbed: dict[str, float] | None = None,
        harness_loads: dict[str, int] | None = None,
        integ_from: float | None = None,
    ) -> dict:
        """Everything over [t0, t1] (capture time): clock agreement, steps, pops, loads,
        integrator. `disturbed`: {member: when it was disturbed}; its re-convergence is
        measured and its rejoin step allowed. `harness_loads`: loads the harness itself
        caused per member (shares, local loads); any other is a reload."""
        disturbed = disturbed or {}
        harness_loads = harness_loads or {}
        a = self.args
        labels = [n.label for n in self.nodes]
        aps = {n.label: core.ap_samples(self.window(n, t0, t1)) for n in self.nodes}
        table = core.by_second(aps)
        m: dict = {"window_s": round(t1 - t0, 1)}

        # Re-convergence of each disturbed member, against the undisturbed ones.
        steady = [lbl for lbl in labels if lbl not in disturbed]
        reconv: dict[str, float | None] = {}
        for lbl, td in disturbed.items():
            rel = core.rel_offset(table, lbl, steady)
            reconv[lbl] = core.reconverge(rel, td, a.agree_gate_us)
            bound = core.RECONVERGE_S.get(ph.name.split("-")[0], 120.0)
            ph.check(
                f"{lbl}_reconverged",
                reconv[lbl] is not None and reconv[lbl] <= bound,
                (
                    f"{reconv[lbl]:.1f} s (bound {bound:.0f} s)"
                    if reconv[lbl] is not None
                    else f"never within {a.agree_gate_us} us of the others"
                ),
            )
        m["reconverge_s"] = {k: (round(v, 1) if v is not None else None) for k, v in reconv.items()}

        # Agreement over the seconds where every member was in step (after re-convergence).
        t_ok = max(
            [t0] + [disturbed[k] + v for k, v in reconv.items() if v is not None], default=t0
        )
        ag = core.agreement(table, labels, t_ok)
        sp = core.stats([x for _, x in ag])
        m["agree_us"] = sp.__dict__
        if sp.n >= a.min_agree_samples:
            ph.check(
                "clock_agreement", sp.max <= a.agree_gate_us, f"{sp} us (gate {a.agree_gate_us})"
            )
        else:
            ph.unverified.append(f"clock agreement: {sp.n} AP seconds with every member synced")
            ph.note(f"clock agreement: {sp}")
        for lbl in steady:
            rel = core.rel_offset(table, lbl, [x for x in steady if x != lbl])
            if rel:
                ph.note(f"{lbl}: offset to the others {core.stats([abs(d) for _, d in rel])} us")

        # Steps: none on an undisturbed member; one while a disturbed member rejoins.
        m["steps"], m["slewed_us"] = {}, {}
        for n in self.nodes:
            evs = self.window(n, t0, t1)
            st = core.steps(evs)
            td = disturbed.get(n.label)
            rc = reconv.get(n.label)
            rejoin, bad = core.step_violations(st, td, None if rc is None else td + rc)
            slewed, nsteps = core.slews(evs)
            m["steps"][n.label] = [d for _, d in st]
            m["slewed_us"][n.label] = slewed
            ph.check(
                f"{n.label}_steps",
                not bad,
                f"{len(st)} steps {[d for _, d in st]} us"
                + (f", rejoin {[d for _, d in rejoin]}" if rejoin else "")
                + f"; slewed {slewed} us",
            )

        # Effect phase pops (coarse oracle), and its end-to-end spread.
        fxt = {n.label: core.fx_times(self.window(n, t0, t1)) for n in self.nodes}
        m["fx_pops"] = {}
        for n in self.nodes:
            cuts = [disturbed[n.label]] if n.label in disturbed else []
            cuts += core.boots(self.window(n, t0, t1))
            if n.label in disturbed:  # its rejoin may re-align time before it re-converges
                rc = reconv.get(n.label)
                end = disturbed[n.label] + (rc if rc is not None else (t1 - t0))
                fx_n = [(t, x) for t, x in fxt[n.label] if t >= end]
            else:
                fx_n = fxt[n.label]
            pops = core.fx_pops(fx_n, a.fx_pop_s, cuts)
            m["fx_pops"][n.label] = [round(j, 3) for _, j in pops]
            if len(fx_n) >= 2 * core.FX_BLOCK:
                ph.check(
                    f"{n.label}_no_phase_pop",
                    not pops,
                    f"{len(fx_n)} [fx] lines, pops {[round(j, 3) for _, j in pops]} s",
                )
            else:
                ph.unverified.append(f"{n.label}: {len(fx_n)} [fx] t= lines")
        med, spread = core.fx_phase(fxt, t_ok, t1)
        m["fx_phase_ms"] = None if math.isnan(spread) else round(spread, 1)
        m["fx_offset_ms"] = {k: round(v * 1000, 1) for k, v in med.items()}
        if not math.isnan(spread):
            if len(med) == len(labels):
                ph.check(
                    "fx_phase",
                    spread <= a.fx_phase_gate_ms,
                    f"{spread:.1f} ms across members (gate {a.fx_phase_gate_ms}); "
                    + ", ".join(f"{k} {v * 1000:+.1f}" for k, v in med.items()),
                )
            else:
                ph.unverified.append(f"fx phase: only {sorted(med)} had [fx] lines")

        # Loads: none but the harness's own.
        m["loads"] = {}
        for n in self.nodes:
            ld = core.loads(self.window(n, t0, t1))
            m["loads"][n.label] = ld.summary()
            want = harness_loads.get(n.label, 0)
            ph.check(
                f"{n.label}_no_reload",
                ld.loads <= want,
                f"{ld.summary()} (harness caused {want})",
            )

        # Integrator: no start moved (a reload), and every member's start agrees.
        tf = t0 if integ_from is None else integ_from
        m["integ_reloads"], latest = {}, {}
        for lbl, xs in self.integ.items():
            lo = tf
            if lbl in disturbed:  # its effect re-aligns when it re-syncs; count from then
                rc = reconv.get(lbl)
                lo = max(lo, disturbed[lbl] + (rc if rc is not None else t1) + a.settle_s)
            xs = [x for x in xs if lo <= x.t <= t1]
            if not xs:
                continue
            rl = core.integ_reloads(xs, a.integ_tol_s)
            m["integ_reloads"][lbl] = [round(j, 3) for _, j in rl]
            m.setdefault("integ_reads", {})[lbl] = [(round(x.t, 3), x.tt, x.acc) for x in xs]
            latest[lbl] = xs[-1]
            ph.check(
                f"{lbl}_integrator_steady",
                not rl,
                f"{len(xs)} reads, start {xs[-1].start:.3f} s, jumps {[round(j, 3) for _, j in rl]}",
            )
        if len(latest) >= 2:
            s = core.integ_spread(latest)
            m["integ_spread_s"] = round(s, 4)
            ph.check(
                "integrator_phase",
                s <= a.integ_tol_s,
                f"{s * 1000:.1f} ms across {sorted(latest)} (tol {a.integ_tol_s * 1000:.0f} ms)",
            )
        missing = [n.label for n in self.nodes if self.integ_ok.get(n.label) is False]
        if missing:
            ph.note(f"integrator state not readable on {missing}")
        # Wall clock (RTC PR-8): one record in force per member. Its origin may move once
        # (a new gateway); records of two gateways alternating is a fight (run 2: every
        # 30 s, ~3.5 ms apart, after the session moved and the old gateway kept its grant).
        m["wall_flips"] = {}
        for n in self.nodes:
            takes = core.wall_takes(self.window(n, t0, t1))
            flips = core.wall_flips(takes)
            m["wall_flips"][n.label] = flips
            if flips > 1:
                ph.check(
                    f"{n.label}_wall_clock_one_origin",
                    False,
                    f"{flips} origin changes: {[(round(t), g, o) for t, g, o in takes][:8]}",
                )
        self.metrics[ph.name] = m
        return m

    def consoles(self, ph: Phase, t0: float, allow=()) -> None:
        """Panics, aborts and watchdogs on any unit in the phase; each unit's lines saved."""
        for n in self.nodes:
            evs = self.window(n, t0)
            text = "\n".join(core.fmt_line(e) for e in evs)
            n.save(f"serial-{ph.name}.log", text)
            hits = {what: len(rx.findall(text)) for rx, what in rg.BAD_CONSOLE if what not in allow}
            hits = {k: v for k, v in hits.items() if v}
            ph.check(
                f"{n.label}_console_clean", not hits, str(hits) if hits else f"{len(evs)} lines"
            )
            if hits:
                for line in text.splitlines()[-30:]:
                    log(f"    {n.label}| {line}")

    async def settle_and_measure(self, ph: Phase, seconds: float) -> tuple[float, float]:
        t0 = self.clock.stamp()
        end = self.clock.mono() + seconds
        while self.clock.mono() < end:
            await self.sample_integ()
            await self.clock.sleep(min(self.args.sample_s, max(0.0, end - self.clock.mono())))
        await self.sample_integ()
        await self.pull_all(ph.name)
        return t0, self.clock.stamp()

    # --- phases -----------------------------------------------------------------------
    async def form(self) -> Phase:
        ph = Phase("form")
        body = {
            "mesh_id": self.tool.mesh_id,
            "site_secret": mm._b64(self.tool.new["site_secret"]),
            "admin_key": mm._b64(self.tool.new["admin_key"]),
        }
        for n in self.nodes:
            n.meshed = True  # it may be in the mesh from here on, even if the reply is lost
            rep = await n.call(mm.admin_msg("provision", **body), "mesh", 15)
            n.token = (rep.get("admin") or {}).get("provisionerToken")
            err = admin_error(rep)
            ph.check(f"{n.label}_provision", err in (None, "MESH_ADMIN_OK"), str(err))
        t_prov = self.clock.mono()
        end = t_prov + self.args.form_timeout
        nodes_of: dict[str, int] = {}
        listed: set[int] = set()
        joined_s: dict[str, float] = {}
        while True:
            for n in self.members():
                s = (await n.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
                if int(s.get("phase", 0)) == 3:
                    nodes_of[n.label] = int(s.get("node", 0))
            gs = (await self.gw.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
            listed = {int(x.get("node", 0)) for x in gs.get("members", [])}
            for lbl, nid in nodes_of.items():
                if nid in listed and lbl not in joined_s:
                    joined_s[lbl] = round(self.clock.mono() - t_prov, 1)
            if len(nodes_of) == len(self.members()) and set(nodes_of.values()) <= listed:
                break
            if self.clock.mono() >= end:
                break
            await self.clock.sleep(3.0)
        for n in self.members():
            ph.check(
                f"{n.label}_joined",
                n.label in nodes_of and nodes_of[n.label] in listed,
                f"node {nodes_of.get(n.label, 0):04x}, gateway lists {sorted(f'{x:04x}' for x in listed)}",
            )
        self.node_of = dict(nodes_of)
        self.metrics["form"] = {"joined_s": joined_s}
        ph.note(f"joined (s after the last provision, 3 s polls): {joined_s}")
        err = await self.unlock(self.gw)
        ph.check("unlock", err in (None, "MESH_ADMIN_OK"), str(err))
        return ph

    async def synced(self) -> Phase:
        ph = Phase("synced")
        t_sync = self.clock.mono()
        end = t_sync + self.args.sync_timeout
        st: dict[str, dict] = {}
        synced_s: dict[str, float] = {}
        while True:
            for n in self.nodes:
                st[n.label] = (await n.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
            for lbl, s in st.items():
                if int(s.get("sync", 0)) == 2:
                    synced_s.setdefault(lbl, round(self.clock.mono() - t_sync, 1))
            if all(int(s.get("sync", 0)) == 2 for s in st.values()) or self.clock.mono() >= end:
                break
            await self.clock.sleep(3.0)
        for lbl, s in st.items():
            ph.check(
                f"{lbl}_synced",
                int(s.get("sync", 0)) == 2,
                f"sync {s.get('sync')} reported err {s.get('timeErrUs')} us gen {s.get('epochGen')}",
            )
        self.metrics["synced"] = {"synced_s": synced_s}
        ph.note(f"synced (s after form, 3 s polls): {synced_s}")
        return ph

    async def share_int(self, ph: Phase, via: Node | None = None) -> bool:
        via = via or self.gw
        res = await self.share(via, INT_ID)
        ok = res.get("error", "MESH_SEND_OK") == "MESH_SEND_OK" and bool(res)
        ph.check("shared", ok, json.dumps(res)[:200])
        got = await self.wait_plays({n.label: INT_ID for n in self.nodes}, self.args.play_timeout)
        ph.check("all_play", all(v == INT_ID for v in got.values()), str(got))
        self.mesh_look = INT_ID
        return ok

    async def phase(self) -> Phase:
        """Baseline: the integrator effect on every member, then a measurement window."""
        ph = Phase("phase")
        t_share = self.clock.stamp()
        await self.pull_all("phase-before")
        await self.share_int(ph)
        await self.clock.sleep(self.args.settle_s)  # every renderer back on its rate
        t0, t1 = await self.settle_and_measure(ph, self.args.measure_s)
        self.measure(
            ph,
            t0,
            t1,
            harness_loads={n.label: 0 for n in self.nodes},
            integ_from=t0,
        )
        tbs = {n.label: core.timebases(self.window(n, t_share)) for n in self.nodes}
        ph.note(
            "time base generations since the share: "
            + str({k: [g for _, g, _ in v] for k, v in tbs.items()})
        )
        self.consoles(ph, t_share)
        return ph

    async def reboot(self, target: Node) -> Phase:
        ph = Phase(f"reboot-{target.label}")
        await self.pull_all(f"{ph.name}-before")
        t_d = self.clock.stamp()
        boot = await target.reboot(ph.name)
        target.save(f"console-{ph.name}.log", boot)
        ph.check("reset", target.booted(boot), f"{len(boot)} B of boot console")
        got = await self.wait_plays({target.label: self.mesh_look}, self.args.rejoin_timeout)
        ph.check(
            "plays_after_rejoin",
            got[target.label] == self.mesh_look,
            f"playing {got[target.label]!r}",
        )
        await self.clock.sleep(self.args.settle_s)
        _, t1 = await self.settle_and_measure(ph, self.args.after_s)
        self.measure(
            ph,
            t_d,
            t1,
            disturbed={target.label: t_d},
            harness_loads={target.label: 1},  # the catch-up's load on the rebooted member
            integ_from=t_d,
        )
        self.consoles(ph, t_d, allow=("link_reopen",) if target.kind == "p4" else ())
        return ph

    async def mesh_cmd(self, n: Node, cmd: str, ok_re: re.Pattern, save_as: str) -> bool:
        """Type a MESH console command on n's own console and confirm the mesh answered it
        (on a P4 its C6 front end does, forwarded as `[c6] ...`, possibly after the
        console read ends: the capture is read for up to 10 s more). The line goes out after
        a bare CR LF: a P4 reads its console through a USB-UART bridge whose port open can
        leave a stray printable byte in the line buffer, and run 2 lost a `MESH OFF` that way
        (no `[link] console -> front end` line); the CR LF ends that junk as its own line."""
        out = await n.console_line("\r\n" + cmd)
        n.save(save_as, out)
        if ok_re.search(out):
            return True
        end = self.clock.mono() + 10
        while self.clock.mono() < end:
            if any(ok_re.search(e.text) for e in await n.pull(f"{save_as}-confirm")):
                return True
            await self.clock.sleep(1.0)
        return False

    async def radio_off(self, name: str, targets: list[Node], off_s: float) -> Phase:
        ph = Phase(name)
        await self.pull_all(f"{name}-before")
        t_off = self.clock.stamp()
        for n in targets:
            ok = await self.mesh_cmd(n, "MESH OFF", OFF_RE, f"console-{name}-off.log")
            ph.check(
                f"{n.label}_radio_off",
                ok,
                "MESH OFF " + ("took" if ok else "never answered [mesh] ok off"),
            )
        await self.clock.sleep(off_s)
        t_on = self.clock.stamp()
        for n in targets:
            ok = await self.mesh_cmd(n, "MESH ON", ON_RE, f"console-{name}-on.log")
            ph.check(
                f"{n.label}_radio_on",
                ok,
                "MESH ON " + ("took" if ok else "never answered [mesh] ok on"),
            )
        _, t1 = await self.settle_and_measure(ph, self.args.after_s)
        self.measure(
            ph,
            t_off,
            t1,
            disturbed={n.label: t_on for n in targets},
            harness_loads={},
            integ_from=t_off,
        )
        ph.note(f"radio off {off_s:.0f} s on {[n.label for n in targets]}")
        self.consoles(ph, t_off)
        return ph

    async def gateway_change(self) -> Phase:
        """The app session moves from the gateway to a member (a phone walking to another
        lamp); a new whole-mesh look goes out through it, then the session moves back."""
        ph = Phase("gateway")
        await self.pull_all("gateway-before")
        t0 = self.clock.stamp()
        new = self.c6_members()[0]
        await self.gw.close()  # the old app session ends
        err = await self.unlock(new)
        ph.check("new_gateway_unlocked", err in (None, "MESH_ADMIN_OK"), f"{new.label}: {err}")
        # Whole-mesh control through the new gateway: no reload, so every integrator must
        # run on through the move.
        outcomes: dict[str, int] = {}
        end = self.clock.mono() + self.args.after_s
        level = 0.4
        while self.clock.mono() < end:
            r = await self.drive(new, level)
            outcomes[r.split(":")[0]] = outcomes.get(r.split(":")[0], 0) + 1
            if r.startswith("refused"):
                ph.note(r)
            level = 1.0 - level
            await self.sample_integ()
            await self.clock.sleep(self.args.drive_s)
        ph.check(
            "driven_via_new",
            not outcomes.get("refused") and outcomes.get("ack", 0) >= sum(outcomes.values()) // 2,
            str(outcomes),
        )
        await self.pull_all("gateway")
        t1 = self.clock.stamp()
        self.measure(ph, t0, t1, harness_loads={}, integ_from=t0 - self.args.sample_s * 2)
        tbs = {n.label: [g for _, g, _ in core.timebases(self.window(n, t0))] for n in self.nodes}
        ph.note(f"time base generations: {tbs}")
        await new.close()  # back: the gateway's app session again
        err = await self.unlock(self.gw)
        ph.check("gateway_back", err in (None, "MESH_ADMIN_OK"), str(err))
        self.consoles(ph, t0)
        return ph

    async def fight_local(self) -> Phase:
        """A direct (non-mesh) load on a member while the whole-mesh session is live."""
        ph = Phase("fight-local")
        x = self.c6_members()[-1] if not self.p4_members() else self.p4_members()[0]
        others = [n for n in self.nodes if n is not x]
        await self.pull_all("fight-local-before")
        t0 = self.clock.stamp()
        r = await x.call(submit("E2", self.fx["E2"]), "result_ready", 30)
        ph.check("local_load", r.get("type") != "error", json.dumps(r)[:160])
        want = {x.label: "E2", **{n.label: self.mesh_look for n in others}}
        got = await self.wait_plays(want, self.args.play_timeout)
        ph.check("local_wins_on_its_member", got == want, str(got))
        await self.clock.sleep(self.args.hold_s)  # the whole-mesh session stays live
        got = await self.plays()
        ph.check("no_fight_while_live", got == want, str(got))
        await self.pull_all("fight-local-hold")
        t_hold = self.clock.stamp()
        ld = {n.label: core.loads(self.window(n, t0, t_hold)) for n in self.nodes}
        for n in self.nodes:
            ph.check(
                f"{n.label}_no_reload_loop",
                ld[n.label].loads == 0 and len(ld[n.label].fxpb_writes) <= (1 if n is x else 0),
                ld[n.label].summary(),
            )
        # A new app session catches the members up: x keeps its newer local look.
        x_text = ""
        err = await self.new_app_session(self.gw)
        ph.check("new_session", err in (None, "MESH_ADMIN_OK"), str(err))
        end = self.clock.mono() + self.args.catchup_timeout
        while self.clock.mono() < end:
            await x.pull("fight-local-catchup")
            x_text = "\n".join(e.text for e in self.window(x, t_hold))
            if mm.KEPT_RE.search(x_text) or any(
                c == "1" for c, _, _ in mm.APPLY_RE.findall(x_text)
            ):
                break
            await self.clock.sleep(3.0)
        kept = mm.KEPT_RE.findall(x_text)
        applied = [a for a in mm.APPLY_RE.findall(x_text) if a[0] == "1" and a[1] == "0"]
        ph.check(
            "catch_up_kept_local",
            bool(kept) and not applied,
            f"kept change_s={kept} applied={len(applied)}",
        )
        got = await self.plays()
        ph.check("still_local_after_catch_up", got == want, str(got))
        # A newer whole-mesh change wins everywhere.
        res = await self.share(self.gw, "E3")
        ph.check(
            "newer_shared",
            res.get("error", "MESH_SEND_OK") == "MESH_SEND_OK" and bool(res),
            json.dumps(res)[:160],
        )
        got = await self.wait_plays({n.label: "E3" for n in self.nodes}, self.args.play_timeout)
        ph.check("newer_share_wins_everywhere", all(v == "E3" for v in got.values()), str(got))
        self.mesh_look = "E3"
        await self.clock.sleep(self.args.hold_s)
        await self.pull_all("fight-local-after")
        t1 = self.clock.stamp()
        t_e3 = t1 - self.args.hold_s
        for n in self.nodes:
            ld = core.loads(self.window(n, t_e3, t1))
            ph.check(f"{n.label}_settled_after_newer", ld.loads == 0, ld.summary())
        self.metrics[ph.name] = {
            "winner_local": "local load (newer by mesh time)",
            "member": x.label,
        }
        self.consoles(ph, t0)
        return ph

    async def fight_two(self) -> Phase:
        """Two app sessions, on two fixtures, share different effects at once."""
        ph = Phase("fight-two")
        a_node, b_node = self.gw, self.c6_members()[0]
        err = await self.unlock(b_node)
        ph.check("second_client_unlocked", err in (None, "MESH_ADMIN_OK"), f"{b_node.label}: {err}")
        if err not in (None, "MESH_ADMIN_OK"):
            return ph
        clients = {"A": a_node, "B": b_node}
        pairs = [("E4", "E5"), ("E6", "E1"), ("E2", "E3"), ("E5", "E4")]
        rounds: list[core.Round] = []
        await self.pull_all("fight-two-before")
        t0 = self.clock.stamp()
        for k in range(self.args.fight_rounds):
            first = "A" if k % 2 == 0 else "B"
            second = "B" if first == "A" else "A"
            ea, eb = pairs[k % len(pairs)]
            sent = {"A": ea, "B": eb}

            async def later(c: str, delay: float):
                await self.clock.sleep(delay)
                return await self.share(clients[c], sent[c])

            res = await asyncio.gather(
                later(first, 0.0), later(second, self.args.fight_gap_s), return_exceptions=True
            )
            ph.note(f"round {k + 1}: {first} first; results {[str(r)[:120] for r in res]}")
            winner, got = await self.wait_converged(self.args.play_timeout, set(sent.values()))
            t_conv = self.clock.stamp()
            await self.clock.sleep(self.args.hold_s)
            await self.pull_all(f"fight-two-{k + 1}")
            n_loads = sum(
                core.loads(self.window(n, t_conv, self.clock.stamp())).loads for n in self.nodes
            )
            after = await self.plays()
            if core.converged(after) != winner:
                winner = None  # it moved again: a fight still going
            rounds.append(core.Round(first, sent, winner, n_loads))
            ph.check(f"round{k + 1}_converged", winner is not None, f"{got} then {after}")
            ph.check(
                f"round{k + 1}_no_reload_after",
                n_loads == 0,
                f"{n_loads} loads in the {self.args.hold_s:.0f} s hold",
            )
            if winner:
                self.mesh_look = winner
        rule, why = core.fight_rule(rounds)
        ph.check("deterministic", rule is not None, why)
        self.metrics[ph.name] = {
            "rule": rule,
            "rounds": [r.__dict__ for r in rounds],
        }
        await b_node.close()  # the second client goes away
        await self.clock.sleep(1.0)
        self.consoles(ph, t0)
        return ph

    async def soak(self) -> Phase:
        return await self.soak_run(Phase("soak"))

    def weak_labels(self) -> list[str]:
        return [x for x in self.args.weak.split(",") if x]

    async def weak_soak(self) -> Phase:
        """The soak again with one unit's transmit power capped (`WIFI TXATTEN`, every
        frame it sends: mesh and AP alike), the field's weak lamp; or both ends of one
        link (`--weak gw,m2`). Measured exactly as the soak, plus the health counters; the
        cap is undone on every exit path."""
        ph = Phase("weak-soak")
        a = self.args
        got_all: dict[str, list[int]] = {}
        for lbl in self.weak_labels():
            n = self.node(lbl)
            # The rig caps every DUT at flash time (container.nix: TXATTEN 20 on the bench
            # rigs, near-field), so read that first: it is what weak_off puts back, and the
            # weak unit is only (weak_db - base) dB weaker than the others.
            out = await n.console_line(f"\r\nWIFI TXATTEN\r\nWIFI TXATTEN {a.weak_db}")
            n.save("console-weak-on.log", out)
            got = [int(x) for x in WEAK_RE.findall(out)]
            got_all[lbl] = got
            if len(got) >= 2:
                self.weak_base[lbl] = got[0]
            self.weak_on.add(lbl)  # before the check: a lost reply may still have applied it
        ok = all(len(g) >= 2 and g[-1] == a.weak_db for g in got_all.values())
        ph.check("weak_applied", ok, f"TXATTEN (base, cap): {got_all}")
        if not ok:
            return ph
        for lbl in self.weak_labels():
            base = self.weak_base[lbl]
            ph.note(
                f"{lbl}: TX capped {a.weak_db} dB below full power; the rig's own cap is"
                f" {base} dB, so it is {a.weak_db - base} dB weaker than before"
            )
        if a.weak_pwr >= 0:
            # TXATTEN tops out at 25 dB, 5 dB over the rig's own cap; pinning the mesh TX
            # power (adaptive loop off, D-906) at a low byte makes the mesh links weaker still
            # (the byte sent is min(PWR, the TXATTEN cap): 0 is the PHY's floor).
            outs = {}
            for lbl in self.weak_labels():
                n = self.node(lbl)
                out = await n.console_line(f"\r\nMESH TXP fixed\r\nMESH PWR {a.weak_pwr}")
                n.save("console-weak-pwr.log", out)
                outs[lbl] = out
            ok = all("[mesh] ok txp" in o and "[mesh] ok pwr" in o for o in outs.values())
            ph.check(
                "weak_pwr_pinned",
                ok,
                f"MESH TXP fixed + PWR {a.weak_pwr}: "
                + ("ok" if ok else json.dumps({k: v[-200:] for k, v in outs.items()})),
            )
            if not ok:
                return ph
            ph.note(f"{a.weak}: mesh TX power pinned at byte {a.weak_pwr} (adaptive loop off)")
        await self.clock.sleep(a.settle_s)
        ph = await self.soak_run(ph)
        self.metrics.setdefault(ph.name, {})["weak_db"] = {
            "base": dict(self.weak_base),
            "cap": a.weak_db,
            "pwr": a.weak_pwr,
        }
        return ph

    async def weak_off(self) -> bool:
        all_ok = True
        for lbl in sorted(self.weak_on):
            n = self.node(lbl)
            base = self.weak_base.get(lbl, 20)
            try:
                undo = "\r\nMESH TXP auto" if self.args.weak_pwr >= 0 else ""
                out = await n.console_line(undo + f"\r\nWIFI TXATTEN {base}")
            except Exception as e:  # noqa: BLE001
                log(f"[weak] {lbl}: console unreachable: {type(e).__name__}: {e}")
                all_ok = False
                continue
            n.save("console-weak-off.log", out)
            m = WEAK_RE.search(out)
            if bool(m) and int(m.group(1)) == base:
                self.weak_on.discard(lbl)
            else:
                all_ok = False
                log(
                    f"[weak] {lbl}: TXATTEN {base} not confirmed: NEEDS a manual 'WIFI TXATTEN {base}'"
                )
        return all_ok

    async def links(self, tag: str) -> dict:
        """MESH NB (per-neighbour RSSI, ACKs), MESH STATS and the RX-vector settle counters
        (MESH RANGE) on every unit's console; and the addresses the gateway lists."""
        snap: dict = {}
        rxv: dict = {}
        for n in self.nodes:
            # One console visit (~10 s, the capture paused) for all four commands.
            try:
                txt = await n.console_line("\r\nMESH NB\r\nMESH STATS\r\nWIFI STATUS\r\nMESH RANGE")
            except Exception as e:  # noqa: BLE001
                txt = f"console: {type(e).__name__}: {e}"
            n.save(f"links-{tag}.log", txt)
            snap[n.label] = core.nb_rssi(txt)
            rxv[n.label] = core.rxv_settle(txt)
        log(f"[links] {tag}: " + json.dumps(snap))
        # Stamps a settle re-read found changed (side-queue copies taken before the MAC
        # wrote them back): cumulative since boot.
        log(f"[links] {tag} rxv settle: " + json.dumps(rxv))
        self.metrics.setdefault("rxv_settle", {})[tag] = rxv
        try:
            gs = (await self.gw.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
            addr = {
                f"{int(x.get('node', 0)):04x}": x.get("lanIpv4") or None
                for x in gs.get("members", [])
            }
            log(f"[links] {tag} member addresses (lanIpv4, base64): " + json.dumps(addr))
            self.metrics.setdefault("member_addr", {})[tag] = addr
        except rg.IdentityMismatch:
            raise
        except Exception as e:  # noqa: BLE001
            log(f"[links] {tag} member addresses: {type(e).__name__}: {e}")
        return snap

    async def health(self, h: core.Health, members_too: bool) -> None:
        """One health sample: the gateway's member list (on its own session, the app's),
        and, when `members_too`, each member's own get_mesh (its sync, its phase; an
        unreachable member counts too: its AP link is the one the phone would use)."""
        t = self.clock.stamp()
        try:
            gs = (await self.gw.call({"type": "get_mesh"}, "mesh", 10)).get("state") or {}
            listed = {int(x.get("node", 0)) for x in gs.get("members", [])}
            h.gw_sample(t, {lbl: nid in listed for lbl, nid in self.node_of.items()})
        except rg.IdentityMismatch:
            raise
        except Exception as e:  # noqa: BLE001
            h.gw_error(t, f"{type(e).__name__}")
        if not members_too:
            return
        for n in self.members():
            try:
                st = (await n.call({"type": "get_mesh"}, "mesh", 8)).get("state") or {}
                h.member_sample(t, n.label, int(st.get("phase", 0)), int(st.get("sync", 0)))
            except rg.IdentityMismatch:
                raise
            except Exception as e:  # noqa: BLE001
                h.member_sample(t, n.label, None, None, f"{type(e).__name__}")
                await n.close()

    async def soak_run(self, ph: Phase) -> Phase:
        a = self.args
        await self.pull_all(f"{ph.name}-before")
        snap0 = await self.links(f"{ph.name}-start")
        t_share = self.clock.stamp()
        if not await self.share_int(ph):
            return ph
        await self.clock.sleep(a.settle_s)
        t0 = self.clock.stamp()
        end = self.clock.mono() + a.soak_min * 60
        outcomes: dict[str, int] = {}
        next_pull = self.clock.mono() + 60
        next_members = self.clock.mono()
        h = core.Health([n.label for n in self.members()])
        level = 0.3
        while self.clock.mono() < end:
            try:
                r = await self.drive(self.gw, level)
            except rg.IdentityMismatch:
                raise
            except Exception as e:  # noqa: BLE001 - the session dropped: a new app session
                r = f"dropped: {type(e).__name__}"
                log(f"[{ph.name}] drive: {type(e).__name__} {e}")
                await self.new_app_session(self.gw)
            k = r.split(":")[0]
            outcomes[k] = outcomes.get(k, 0) + 1
            level = 0.3 + (level + 0.1 - 0.3) % 0.7
            members_too = self.clock.mono() >= next_members
            if members_too:
                next_members = self.clock.mono() + a.member_poll_s
            await self.health(h, members_too)
            if self.clock.mono() >= next_pull:
                await self.sample_integ()
                await self.pull_all(ph.name)
                next_pull = self.clock.mono() + 60
            await self.clock.sleep(a.drive_s)
        await self.sample_integ()
        await self.pull_all(ph.name)
        t1 = self.clock.stamp()
        snap1 = await self.links(f"{ph.name}-end")
        drives = sum(outcomes.values())
        ph.check(
            "driven",
            drives > 0
            and not outcomes.get("refused")
            and not outcomes.get("dropped")
            and outcomes.get("ack", 0) >= drives * 0.9,
            str(outcomes),
        )
        self.measure(ph, t0, t1, harness_loads={}, integ_from=t0)
        mt = {n.label: core.sync_losses(self.window(n, t0, t1)) for n in self.nodes}
        hs = h.summary()
        self.metrics[ph.name].update(
            drives=outcomes, health=hs, mt_unsynced=mt, rssi_start=snap0, rssi_end=snap1
        )
        for lbl, x in hs["members"].items():
            ph.check(
                f"{lbl}_stayed_listed",
                x["gw_drops"] == 0,
                f"gateway dropped it {x['gw_drops']}x (unlisted {x['gw_unlisted_s']} s), "
                f"rejoined {x['gw_rejoins']}x; own polls: unsynced {x['unsynced']}/{x['polls']}, "
                f"unreachable {x['unreachable']}/{x['polls']}; [mt] left synced {mt.get(lbl)}",
            )
        self.consoles(ph, t_share)
        return ph

    # --- leaving ------------------------------------------------------------------------
    async def leave(self) -> Phase:
        ph = Phase("leave")
        mismatch = None
        for n in self.nodes:
            if not n.meshed:
                continue
            err = "no provisioner token"
            try:
                if n.token:
                    rep = await n.call(mm.admin_msg("leave", provisioner_token=n.token), "mesh", 15)
                    err = admin_error(rep)
            except rg.IdentityMismatch as e:
                mismatch, err = e, "identity mismatch on the network"
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"
            if err in (None, "MESH_ADMIN_OK"):
                n.meshed = False
                ph.check(f"{n.label}_left", True, "app leave")
            else:
                ph.check(
                    f"{n.label}_left",
                    await self.console_leave(n),
                    f"app leave: {err}; MESH LEAVE on its console",
                )
        for n in self.nodes:
            await n.close()
        if mismatch is not None:
            self.phases.append(ph)
            raise mismatch
        return ph

    async def console_leave(self, n: Node) -> bool:
        try:
            text = await n.console_line("MESH LEAVE")
        except Exception as e:  # noqa: BLE001
            log(f"[leave] {n.label}: console unreachable: {type(e).__name__}: {e}")
            return False
        end = self.clock.mono() + 20
        while "[mesh] left the mesh" not in text and self.clock.mono() < end:
            text += "\n".join(e.text for e in await n.pull(f"{n.label}-leave"))
            await self.clock.sleep(2.0)
        n.save(f"console-{n.label}-leave.log", text)
        left = "[mesh] left the mesh" in text
        if left:
            n.meshed = False
        return left

    async def ensure_left(self) -> None:
        stuck = [n for n in self.nodes if n.meshed]
        if not stuck:
            return
        ph = Phase("cleanup")
        for n in stuck:
            ph.check(
                f"{n.label}_left", await self.console_leave(n), "MESH LEAVE on its own console"
            )
            if n.meshed:
                log(f"[cleanup] {n.label}: STILL IN THE MESH: needs a manual MESH LEAVE")
        self.phases.append(ph)

    # --- the run --------------------------------------------------------------------------
    def steps(self):
        a = self.args
        want = set(a.phases.split(","))
        reboot_targets = [self.c6_members()[0]] + self.p4_members()[:1]
        out = [("form", self.form), ("synced", self.synced), ("phase", self.phase)]
        if "reboot" in want:
            out += [
                (f"reboot-{t.label}", (lambda t: lambda: self.reboot(t))(t)) for t in reboot_targets
            ]
        rf_target = self.c6_members()[-1]
        out += [
            ("rf", lambda: self.radio_off("rf", [rf_target], a.rf_off_s)),
            ("gateway", self.gateway_change),
            ("split", lambda: self.radio_off("split", self.members()[-2:], a.split_off_s)),
            ("fight-local", self.fight_local),
            ("fight-two", self.fight_two),
            ("soak", self.soak),
        ]
        if a.weak:
            out.append(("weak-soak", self.weak_soak))
        keep = {"form", "synced", "phase"} | want | ({"weak-soak"} if a.weak else set())
        return [(n, f) for n, f in out if n.split("-")[0] in keep or n in keep]

    async def flow(self) -> None:
        try:
            for name, step in self.steps():
                ph = await step()
                self.phases.append(ph)
                if ph.verdict == "FAIL" and name in ("form", "synced"):
                    break
        except rg.IdentityMismatch as e:
            ph = Phase("identity")
            ph.check("same_board", False, str(e))
            self.phases.append(ph)
            raise
        finally:
            if not await self.weak_off():
                ph = Phase("cleanup-weak")
                ph.check(
                    f"{self.args.weak.replace(',', '+')}_txatten_restored",
                    False,
                    f"WIFI TXATTEN not confirmed on {sorted(self.weak_on)} (bases {self.weak_base})",
                )
                self.phases.append(ph)
            try:
                self.phases.append(await self.leave())
            except BaseException as e:  # noqa: BLE001 - ensure_left backstops it
                log(f"[leave] {type(e).__name__}: {e}")
                try:
                    await self.ensure_left()
                except BaseException as e2:  # noqa: BLE001
                    log(f"[cleanup] {type(e2).__name__}: {e2}")
                if not isinstance(e, Exception):
                    raise
            else:
                await self.ensure_left()

    def report(self, log_dir: str) -> int:
        for ph in self.phases:
            log(ph.line())
            for n in ph.notes:
                log(f"    {n}")
        log("METRICS " + json.dumps(self.metrics, default=str, sort_keys=True))
        os.makedirs(log_dir, exist_ok=True)
        with open(os.path.join(log_dir, "results.json"), "w") as f:
            json.dump(
                {
                    "phases": [
                        {
                            "phase": p.name,
                            "verdict": p.verdict,
                            "checks": p.checks,
                            "notes": p.notes,
                            "not_verified": p.unverified,
                        }
                        for p in self.phases
                    ],
                    "metrics": self.metrics,
                },
                f,
                indent=1,
                default=str,
            )
        return 0 if self.phases and all(p.verdict in ("PASS", "SKIP") for p in self.phases) else 1


# ------------------------------------------------------------------------------------------
# Hardware setup (rig only)
# ------------------------------------------------------------------------------------------


async def configure_p4(n: Node, ph: Phase) -> None:
    """The field shape on a P4 member: 343 LEDs on GPIO channel 0 + 1277 on DDP channel 2
    = 1620 rendered LEDs (no strip or DDP receiver needed: the renderer's load is the
    point). A bigger LED count restarts the player to size its buffers."""
    r1 = await n.call(
        {"type": "set_led_count", "led_count": P4_GPIO_LEDS, "channel": 0}, "led_count_state", 15
    )
    r2 = await n.call(
        {"type": "set_led_count", "led_count": P4_DDP_LEDS, "channel": P4_DDP_CHANNEL},
        "led_count_state",
        15,
    )
    ph.note(f"{n.label}: led_count replies {json.dumps(r1)[:160]} {json.dumps(r2)[:160]}")
    await n.close()
    await asyncio.sleep(15.0)


async def put_map(n: Node, ph: Phase) -> int:
    hw = await n.call({"type": "get_hardware_config"}, "hardware_config_state", 15)
    total = sum(int(c.get("ledCount", 0) or 0) for c in hw.get("channels", [])) or mm.LEDS
    n.u._c = await n.session()
    leds = [{"id": i, "xyz": [i / max(1, total - 1), 0.0, 0.0]} for i in range(total)]
    r = await n.u._submit_map(
        {"type": "submit_map", "map": {"map_id": "__syncmap", "led_count": total, "leds": leds}}
    )
    n.u._c = None
    ph.check(f"{n.label}_map", r.get("type") == "result_ready", f"{total} LEDs: {str(r)[:120]}")
    return total


def setup(nodes: list[Node]) -> Phase:
    ph = Phase("setup")
    for n in nodes:
        n.u.bring_up(ph)

    async def cfg():
        for n in nodes:
            c = await n.session()
            _ = c
            if n.kind == "p4":
                await configure_p4(n, ph)
            total = await put_map(n, ph)
            if n.kind == "p4":
                ph.check(
                    f"{n.label}_1620_leds", total == P4_GPIO_LEDS + P4_DDP_LEDS, f"{total} LEDs"
                )
            await n.close()

    asyncio.run(cfg())
    return ph


def run(args) -> int:
    def stop(sig, _frame):
        raise SystemExit(f"signal {sig}")

    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)
    from mesh_gang import acquire_gang

    units = [None if u == "any" else u for u in args.c6] + list(args.p4)
    skus = ["esp32c6"] * len(args.c6) + ["esp32p4-c6"] * len(args.p4)
    labels = (
        ["gw"]
        + [f"m{i}" for i in range(1, len(args.c6))]
        + [f"p4{chr(ord('a') + i)}" for i in range(len(args.p4))]
    )
    tool = mm.Tool(args.mesh_admin_tool)
    fx = {k: rg.compile_fx(args.fx_compile, mm.effect_src(*c)) for k, c in SOLIDS.items()}
    fx[INT_ID] = rg.compile_fx(args.fx_compile, INT_SRC)
    sf: SyncFight | None = None
    os.environ.setdefault("HITL_SERIAL_LOG_DIR", args.log_dir)
    with ExitStack() as stack:
        try:
            # The P4 queues only once the C6s are active: the C6 pool is the contended one
            # (run 3 held a P4 idle for an hour while three C6s waited behind CI).
            res = acquire_gang(
                stack,
                units,
                args.server,
                args.owner,
                skus=skus,
                last=[k == "esp32p4-c6" for k in skus],
            )
            nodes = []
            for lbl, r, sku in zip(labels, res, skus):
                tar = args.p4_tar if sku == "esp32p4-c6" else args.c6_tar
                nodes.append(Node(mm.Unit(lbl, args, r._unit, sku, tar, res=r)))
            log("[mesh] " + ", ".join(f"{n.label}={n.u.res._unit} ({n.u.res.id})" for n in nodes))
            sf = SyncFight(args, nodes, Clock(), tool, fx)
            ph = setup(nodes)
            sf.phases.append(ph)
            if ph.verdict != "FAIL":
                asyncio.run(sf.flow())
        except rg.IdentityMismatch as e:
            if sf is None or not any(p.name == "identity" for p in sf.phases):
                print(f"RESULT phase=identity verdict=FAIL failed=same_board({e})")
            if sf:
                asyncio.run(sf.ensure_left())
        except Exception as e:  # noqa: BLE001
            import traceback

            traceback.print_exc()
            if sf is None:
                print(f"RESULT phase=harness verdict=FAIL failed=ran({type(e).__name__}: {e})")
                return 1
            ph = Phase("harness")
            ph.check("ran", False, f"{type(e).__name__}: {e}")
            sf.phases.append(ph)
            try:
                asyncio.run(sf.ensure_left())
            except BaseException as e2:  # noqa: BLE001
                log(f"[cleanup] {type(e2).__name__}: {e2}")
        finally:
            if sf is not None:
                for n in sf.nodes:
                    n.u._close_forward()
    return sf.report(args.log_dir) if sf else 1


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-4:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "mesh-sync-fight")
    ap.add_argument(
        "--c6",
        nargs="+",
        default=["any", "any", "any"],
        help="C6 units (the first is the gateway); 'any' = a free one",
    )
    ap.add_argument("--p4", nargs="*", default=["p4-c"], help="P4 + C6 member units")
    ap.add_argument("--c6-tar", help="the C6 players' USB bundle")
    ap.add_argument("--p4-tar", help="the P4 + C6 units' USB bundle")
    ap.add_argument("--fx-compile", required=True)
    ap.add_argument("--mesh-admin-tool", required=True)
    ap.add_argument("--log-dir", required=True)
    ap.add_argument(
        "--phases",
        default="reboot,rf,gateway,split,fight-local,fight-two,soak",
        help="which phases after form/synced/phase (comma-separated)",
    )
    ap.add_argument("--lead-ms", type=int, default=1500)
    ap.add_argument("--form-timeout", type=float, default=180.0)
    ap.add_argument("--sync-timeout", type=float, default=120.0)
    ap.add_argument("--play-timeout", type=float, default=60.0)
    ap.add_argument("--rejoin-timeout", type=float, default=150.0)
    ap.add_argument("--catchup-timeout", type=float, default=90.0)
    ap.add_argument("--settle-s", type=float, default=10.0, help="after a load, before measuring")
    ap.add_argument("--measure-s", type=float, default=90.0)
    ap.add_argument("--after-s", type=float, default=60.0, help="measured after a disturbance")
    ap.add_argument("--sample-s", type=float, default=10.0, help="integrator reads this often")
    ap.add_argument("--hold-s", type=float, default=30.0)
    ap.add_argument("--rf-off-s", type=float, default=30.0)
    ap.add_argument("--split-off-s", type=float, default=60.0)
    ap.add_argument("--fight-rounds", type=int, default=4)
    ap.add_argument("--fight-gap-s", type=float, default=0.3)
    ap.add_argument("--soak-min", type=float, default=30.0)
    ap.add_argument("--drive-s", type=float, default=5.0)
    ap.add_argument("--agree-gate-us", type=float, default=core.AGREE_GATE_US)
    ap.add_argument("--fx-phase-gate-ms", type=float, default=core.FX_PHASE_GATE_MS)
    ap.add_argument("--fx-pop-s", type=float, default=core.FX_POP_S)
    ap.add_argument("--integ-tol-s", type=float, default=core.INTEGRATOR_TOL_S)
    ap.add_argument("--min-agree-samples", type=int, default=20)
    ap.add_argument("--min-console-lines", type=int, default=5)
    ap.add_argument(
        "--weak",
        default="",
        help="a unit label (m1, gw, ...) or both ends of a link (gw,m2): after the other"
        " phases, soak again with their TX capped",
    )
    ap.add_argument("--weak-db", type=int, default=25, help="the cap, dB below full (max 25)")
    ap.add_argument(
        "--weak-pwr",
        type=int,
        default=-1,
        help="also pin the weak member's mesh TX power byte (MESH TXP fixed; -1: adaptive)",
    )
    ap.add_argument("--member-poll-s", type=float, default=15.0, help="members' own get_mesh")
    ap.add_argument("--min-units", type=int, default=4, help="gateway + members (3: C6-only)")
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    ap.add_argument("--prep-tar", default=None, help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    a = parse_args()
    if len(a.c6) + len(a.p4) < max(3, a.min_units):
        sys.exit(f"a gateway and at least {max(3, a.min_units) - 1} members")
    bad = [x for x in a.weak.split(",") if x and not x.startswith(("m", "p4", "gw"))]
    if bad:
        sys.exit(f"--weak names units (gw, m1.., p4a..; comma list for both ends): {bad}")
    sys.exit(run(a))
