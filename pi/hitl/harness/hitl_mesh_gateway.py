"""Mesh M5 on hardware (docs/design/mesh.md §8, §15 M5 `mesh_gateway`): a client connected to
ONE fixture (the gateway) changes effect, sliders and brightness on every fixture meshed with
it, over wss and over BLE.

Holds the DUTs of one rig (per-run reservations, released at the end), flashes the
`:esp32c6_netstack_meshdev` image (desk #76), wire-provisions every DUT onto the rig AP
(AP-anchored, desk #66), loads a map + `meshTint` (one slider, `gain`) on deck A of every
DUT, and drives
each console through the non-resetting bridge (every line stamped with the rig's clock; the
full console of every DUT is saved under --out, so a failure comes with its firmware log).
Then, with the mesh formed and synced:

  sync      MESH ON, then the app's mesh_admin provision over wss with this run's mesh id,
            site secret and admin key (//firmware/mesh:mesh_admin_tool, as mesh_effect): a
            closed mesh. Not the dev MESH KEY: a dev mesh's envelope trust carries no M6
            effect share, so `deploy` never reached a member (D-745).

  gateway   a wss client on DUT a: get_mesh (opens the gateway session; lists b and c);
            the admin's grant unlocks it (b and c sync the admin session);
            DUT b's own set_time_base is REFUSED (desk #79: only the gateway's session starts
            a show epoch); a's set_time_base starts it and every DUT maps it
  deploy    a small effect (`meshHue`, 71 B: no uniforms) onto deck B of every DUT, through a
            only (one mesh_send{submit_effect}: since M6, #614, an effect share: every member
            fetches it and answers in the mesh result)
  control   rounds of mesh_send{set_brightness | set_crossfade (deck A <-> B: the effect
            changes) | set_uniforms (deck A gain)} with lead_ms, want_reply, through a only.
            Apply skew across a, b, c against the AP-beacon reference (M4's), the pushed
            MeshResult per round (every member OK), end-to-end latency
  live      a fader drag: seq'd set_uniforms (commit=false) at 20 Hz through a, on arrival;
            every member dispatches them
  devlog    (--devlog-seconds) a member's device log through a (docs/design/device-log.md L3):
            TEXT pages on a quiet mesh; the drag without reads, then the same drag with
            get_device_log{node} every 250 ms (each must be refused busy: no read goes out
            while controls flow, `[mesh] devlog sent=` on a); TEXT again after the drag
  commits   (--commit-seconds, ctrldrop C12) a drag of `gain` (as `drag`) with a slider release
            of one of deck A's OTHER uniforms every --commit-every s, in turn, awaited as
            the app sends it (want_reply, lead_ms). Needs an effect with more than one
            uniform: --fxb _main/pi/hitl/harness/meshMix.fxb. Then `gain`'s own release, and
            every DUT's deck-A uniforms read back over wss: each must hold the gateway's last
            commit of every slot (a commit overtaken on the air by a newer control and
            refused as stale by a member was lost)
  refused   disallowed arms relayed raw from a's console (`MESH CTL`, dev image: no gateway
            check): rename, OTA, Wi-Fi policy, time base, kiosk unlock; every member refuses
            each one, and a refuses a mesh_send carrying one
  ble       a's wss closed; a BLE central (the rig's adapter, in a's container) opens the
            gateway session, unlocks it with a grant and sends rounds of
            mesh_send{set_brightness} over the player BLE transport: skew, per-member
            results, latency
  off       MESH LEAVE (the rig as found: the membership is persisted); heap back

With --absent-member (ctrldrop C11, its own target //pi/hitl/harness:mesh_gateway_absent:
the OTA-layout image, test-key loader, so a member can update) the run is `gateway` then:

  absent    the app's 60 Hz slider drag through a, a committed value (awaited) every second,
            through an effect change (a whole-mesh share + crossfade: flash writes on every
            DUT), then while member b updates over the air (the real package through the loader: it says
            it is leaving at the handoff) and, once back, member c loses power (its console's
            esptool puts the C6 in ROM download mode: radio off, nothing ACKs; a DUT-side
            action), held --cut-seconds, then reset. Gate (mesh_gateway_core.absent_reasons):
            no BUSY, no socket close, every commit's result tells the truth about the away
            member, commits stop waiting for it, and it is waited for again once back

The effect keeps running throughout; render fps per phase from the [ft] lines; no resets.
Writes results.json + results.md to --out; exit 0 iff mesh_gateway_core.verdict passes.

    bazel run //pi/hitl/harness:mesh_gateway -- --server http://<rig>:8087 \\
        --units c6-123170 c6-711130 c6-711f48 --out /tmp/mesh_gateway
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import secrets
import sys
import threading
import time
from contextlib import ExitStack, contextmanager

import console_ask
import hitl_metrics
from ble_lock_core import ssh_limit_s
from hitl_mesh_apply_at_skew import TimeDut, _hello, _rpc
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _BLE_MAC_RE, _flash, _runfile
from mesh_apply_at_skew_core import ap_pairs, applies, oracle_rms_us
from mesh_gang import acquire_gang
from mesh_gateway_core import (
    ABSENT_TIMEOUT_MS,
    TELEMETRY_PART,
    absent_windows,
    all_ok,
    clock_errors,
    cluster_rounds,
    commit_mismatches,
    get_device_log_frame,
    gw_results,
    latency_summary,
    member_results,
    mesh_came_on,
    metrics,
    parse_device_log,
    parse_telemetry,
    refusals,
    skew_stats,
    verdict,
)
from mesh_smoke_core import formed, is_reset, render
from provision import SILENT_RESET, ble_advertising
from sync import best_sample, sync_sample

_HERE = os.path.dirname(os.path.abspath(__file__))
LABELS = "abc"

# Arms the relay allow-list leaves out (ledmapper.proto), as the app would encode them.
DISALLOWED = {
    27: {"type": "set_device_name", "name": "relayed-rename"},
    38: {"type": "set_time_base", "epoch_ms": 1},
    70: {"type": "ota_begin", "allow_downgrade": True},
    90: {"type": "set_wifi_policy"},
    94: {"type": "kiosk_unlock", "secret": "relayed"},
}


def _log(msg: str) -> None:
    print(f"[mesh_gateway] {msg}", flush=True)


def _enc(flat: dict) -> bytes:
    from server import proto_wire

    return proto_wire.encode_client(flat)


def _dec(b: bytes) -> dict:
    from server import proto_wire

    return proto_wire.decode_server(b)


def mesh_send(inner: dict, op: int, lead_ms: int = 0, want_reply: bool = True, **kw) -> dict:
    m = {
        "type": "mesh_send",
        "op_id": op,
        "targets": {},
        "inner": base64.b64encode(_enc(inner)).decode("ascii"),
        "want_reply": want_reply,
    }
    if lead_ms:
        m["lead_ms"] = lead_ms
    m.update(kw)
    return m


class Gw:
    """One client connection to the gateway: sends, the direct replies, the pushed results."""

    def __init__(self, sock) -> None:
        self.sock = sock
        self.results: dict[int, tuple[float, dict]] = {}
        self.replies: list[tuple[float, dict]] = []
        # Device-log replies (decoded by hand: mesh_gateway_core.parse_device_log).
        self.logs: list[tuple[float, dict]] = []
        self.cv = asyncio.Condition()
        self.task = asyncio.create_task(self._read())

    async def _read(self) -> None:
        try:
            async for raw in self.sock:
                t = time.monotonic()
                dl = parse_device_log(raw)
                if dl is not None:
                    async with self.cv:
                        self.logs.append((t, dl))
                        self.cv.notify_all()
                    continue
                msg = _dec(raw)
                async with self.cv:
                    r = msg.get("result") if msg.get("type") == "mesh" else None
                    # A pushed result (want_reply) carries no error; a refusal is a direct reply.
                    if (
                        r is not None
                        and r.get("opId")
                        and r.get("error", "MESH_SEND_OK") == "MESH_SEND_OK"
                    ):
                        self.results[int(r["opId"])] = (t, r)
                    else:
                        self.replies.append((t, msg))
                    self.cv.notify_all()
        except Exception:  # noqa: BLE001 — the socket closed
            pass

    async def request(self, flat: dict, timeout: float = 6.0) -> tuple[float, dict]:
        n = len(self.replies)
        t0 = time.monotonic()
        await self.sock.send(_enc(flat))
        async with self.cv:
            await asyncio.wait_for(self.cv.wait_for(lambda: len(self.replies) > n), timeout)
            return self.replies[n][0] - t0, self.replies[n][1]

    async def result(self, op: int, timeout: float = 5.0) -> tuple[float, dict] | None:
        async with self.cv:
            try:
                await asyncio.wait_for(self.cv.wait_for(lambda: op in self.results), timeout)
            except asyncio.TimeoutError:
                return None
            return self.results[op]

    async def device_log(self, node: int, offset: int = 0, timeout: float = 3.0) -> dict | None:
        """One TEXT page of member `node`'s log through this gateway: its device_log (a refusal
        comes at once, an answer is pushed when the member's frame is in), or None."""
        n = len(self.logs)
        t0 = time.monotonic()
        await self.sock.send(get_device_log_frame(node, offset=offset))
        async with self.cv:
            try:
                await asyncio.wait_for(self.cv.wait_for(lambda: len(self.logs) > n), timeout)
            except asyncio.TimeoutError:
                return None
            t, dl = self.logs[n]
            return dict(dl, ms=round((t - t0) * 1000, 1))

    async def telemetry(self, node: int, timeout: float = 3.0) -> dict | None:
        """Member `node`'s telemetry record (#1424) through this gateway: the device_log reply
        with `tm` (parsed) when it carried one, or None (no answer in time)."""
        n = len(self.logs)
        t0 = time.monotonic()
        await self.sock.send(get_device_log_frame(node, part=TELEMETRY_PART, max_bytes=0))
        async with self.cv:
            try:
                await asyncio.wait_for(self.cv.wait_for(lambda: len(self.logs) > n), timeout)
            except asyncio.TimeoutError:
                return None
            t, dl = self.logs[n]
        tm = (
            parse_telemetry(dl["data"])
            if not dl["error"] and dl.get("part") == TELEMETRY_PART
            else None
        )
        return dict(dl, tm=tm, ms=round((t - t0) * 1000, 1))

    async def close(self) -> None:
        self.task.cancel()
        try:
            await self.sock.close()
        except Exception:  # noqa: BLE001
            pass


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    console_ask.report_at_exit("mesh_gateway_absent" if args.absent_member else "mesh_gateway")
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    with open(_runfile(args.fxb_b), "rb") as fh:
        fxb_b = fh.read()
    shipped = [
        os.path.join(_HERE, f)
        for f in (
            "mesh_serial_bridge.py",
            "mesh_ble_gateway.py",
            "ble_lock_core.py",
            "hitl_ble_player.py",
            "hitl_improv.py",
            "improv.py",
        )
    ]
    record: dict = {"args": dict(vars(args)), "units": {}, "phases": {}, "fxb_b_bytes": len(fxb_b)}
    phases: dict[str, dict] = {}
    t_start = time.time()
    duts: list[TimeDut] = []

    @contextmanager
    def phase(name: str):
        t0 = time.monotonic()
        marks = {d.label: d.mark() for d in duts}
        p = phases.setdefault(name, {})
        try:
            yield p
        except Exception as e:  # noqa: BLE001 — recorded, judged by verdict()
            record.setdefault("errors", {})[name] = repr(e)
            _log(f"{name}: FAILED {e!r}")
        p["seconds"] = round(time.monotonic() - t0, 1)
        p["resets"] = sum(1 for d in duts for t in d.since(marks[d.label]) if is_reset(t))
        p["render"] = {d.label: render(d.since(marks[d.label])) for d in duts}
        p["clock_err_us"] = {d.label: clock_errors(d.since(marks[d.label])) for d in duts}
        mins = [r.get("fps_min") for r in p["render"].values() if r.get("fps_min") is not None]
        p["fps_min"] = min(mins) if mins else None
        shown = {k: v for k, v in p.items() if k != "clock_err_us"}
        _log(f"{name}: {json.dumps(shown, default=str)[:1800]}")

    def gw_counters(d: TimeDut) -> dict:
        for attempt in (1, 2):
            m = d.mark()
            d.send("MESH INFO")
            try:
                g = d.mesh("gw", m, 6.0)
                heap = d.mesh("heap", m, 4.0)
                try:
                    adm = d.mesh("admin", m, 3.0)
                except TimeoutError:
                    adm = {}
                return {
                    **{k: int(v) for k, v in g.items() if v.lstrip("-").isdigit()},
                    **{f"heap_{k}": v for k, v in heap.items()},
                    # Relayed controls a member refused as stale, or took late (C12).
                    **{
                        f"admin_{k}": int(v)
                        for k, v in adm.items()
                        if k
                        in (
                            "accepted",
                            "stale",
                            "late",
                            "late_applied",
                            "late_stripped",
                            "late_refused",
                        )
                        and v.lstrip("-").isdigit()
                    },
                }
            except TimeoutError:
                if attempt == 2:
                    return {}
        return {}

    def skew_since(t0: float, expected: int) -> dict:
        apps = {d.label: applies(d.window(t0)) for d in duts}
        pairs = {d.label: ap_pairs(d.window(t0 - 30.0)) for d in duts}
        cs = cluster_rounds(apps, pairs)
        s = skew_stats(cs, [d.label for d in duts], expected)
        s["clusters_detail"] = [
            {"skew_us": round(c.skew_us(), 1), "k": c.k, "n": len(c.ap_us)} for c in cs
        ]
        s["oracle_rms_us"] = {d.label: oracle_rms_us(pairs[d.label]) for d in duts}
        return s

    with ExitStack() as stack:
        units = args.units or [None] * args.duts
        # One rig's DUTs, all or none (mesh_gang: no split rigs, no deadlock in CI).
        for i, r in enumerate(acquire_gang(stack, units, args.server, args.owner)):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, LABELS[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        wifi = duts[0].res.wifi()
        if not wifi:
            raise SystemExit("[mesh_gateway] the rig serves no AP (AP-anchored test)")
        ssid, psk = wifi

        # ---- flash + boot -----------------------------------------------------------------
        boot: dict[str, str] = {}

        def flash(d: TimeDut) -> None:
            boot[d.label] = _flash(d.res, bundle, d.label)

        ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        for d in duts:
            if d.label not in boot:
                raise SystemExit(f"[mesh_gateway] {d.label}: flash did not complete")
            for attempt in range(1, 3):
                if ble_advertising(boot[d.label]):
                    break
                path = os.path.join(args.out, f"bootfail-{d.label}-{attempt}.log")
                with open(path, "w") as f:
                    f.write(boot[d.label])
                _log(f"{d.label} ({d.res._unit}): app silent after flash (log {path}); resetting")
                p = d.res.ssh(SILENT_RESET, capture=True, timeout=90)
                boot[d.label] = (p.stdout or "") + (p.stderr or "")
            if not ble_advertising(boot[d.label]):
                raise SystemExit(f"[mesh_gateway] {d.label}: app never came up")
            with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                f.write(boot[d.label])
            m = _BLE_MAC_RE.search(boot[d.label])
            d.ble_mac = m.group(1).lower() if m else ""
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)

        # ---- onto the AP, then a map + deck A's effect on every DUT -------------------------
        fwd: dict[str, ExitStack] = {}

        def lease(d: TimeDut, since: int) -> None:
            d.ip = _wait_lease(d, since, args.lease_timeout)
            if d.label in fwd:
                fwd.pop(d.label).close()
            es = ExitStack()
            port = es.enter_context(d.res.forward(d.ip, 443))
            fwd[d.label] = es
            stack.callback(es.close)
            d.url = f"wss://localhost:{port}/ws"
            _log(f"{d.label} ({d.res._unit}) leased {d.ip} (wss {d.url})")

        for d in duts:
            m = d.mark()
            d.send(f"PROV {ssid} {psk}", secret=True)
            lease(d, m)
        for d in duts:
            asyncio.run(_load_effect(d.url, fxb, args.leds))
            if not d.alive():  # resized its LED buffers: a reboot before any mesh state
                _log(f"{d.label}: rebooted to resize its LED buffers; bridge restarted")
                m0 = d.mark()
                d.proc = None
                d.start(args.bridge_seconds)
                d.send(f"PROV {ssid} {psk}", secret=True)
                lease(d, m0)
        # A fresh boot listens for an open mesh (#721): off, so the baseline is mesh off and
        # MESH ON makes a fresh mesh (before the settle: the render windows start after it).
        record["discovery_at_entry"] = {d.label: d.discovery_off() for d in duts}
        _log(f"discovery at entry (now off): {record['discovery_at_entry']}")
        time.sleep(args.settle)
        record["units"] = {
            d.label: {"unit": d.res._unit, "ip": d.ip, "ble": d.ble_mac} for d in duts
        }
        start_mark = {d.label: d.mark() for d in duts}
        a = duts[0]

        with ExitStack() as ap:
            if not args.no_ap_lock:
                ap.enter_context(a.res.ap_lock("mesh_gateway"))

            with phase("baseline"):
                time.sleep(args.render_seconds)

            # A closed mesh with this run's admin key (mesh_admin_tool), as the app forms
            # one: M6 effect shares need the admin session (a dev MESH KEY mesh drops them).
            # (Imported here: hitl_mesh_join_admin imports this module.)
            from hitl_mesh_join_admin import Tool, _b64, admin_msg
            from mesh_join_admin_core import admin_error

            tool = Tool(_runfile(args.tool))
            session = secrets.randbits(31) | 1

            async def provision(d: TimeDut) -> str | None:
                c = Gw(await _hello(d.url))
                try:
                    _, rep = await c.request(
                        admin_msg(
                            "provision",
                            mesh_id=tool.mesh_id,
                            site_secret=_b64(tool.new["site_secret"]),
                            admin_key=_b64(tool.new["admin_key"]),
                        )
                    )
                    return admin_error(rep)
                finally:
                    await c.close()

            def grant(st: dict) -> str:
                g = tool.grant(
                    session,
                    int(st["node"]),
                    base64.b64decode(st.get("deviceKey") or ""),
                    int(st.get("meshS", 0)) + args.grant_ttl_s,
                )
                return base64.b64encode(g).decode()

            with phase("sync") as p:
                key_t = {}
                p["provision"] = {}
                for d in duts:
                    mk = d.mark()
                    console_ask.ask(d, "MESH ON", mesh_came_on, first_s=10.0)
                    key_t[d.label] = (mk, time.monotonic())
                    p["provision"][d.label] = asyncio.run(provision(d))
                end = time.monotonic() + args.form_timeout
                while time.monotonic() < end and not all(
                    d.info3().get("phase") == "member" for d in duts
                ):
                    time.sleep(1.0)
                ids = {}
                for d in duts:
                    d.paths_on()
                    d.info3()
                    ids[d.label] = d.node_id
                pending = {d.label for d in duts}
                deadline = time.monotonic() + args.form_timeout
                while pending and time.monotonic() < deadline:
                    for d in duts:
                        if d.label in pending and formed(
                            d.nb(), [ids[o.label] for o in duts if o is not d]
                        ):
                            pending.discard(d.label)
                    time.sleep(0.5)
                p["formed"] = not pending
                p["synced_s"] = {}
                for d in duts:
                    try:
                        d.wait_raw(
                            r"\[mt\] state (forming|synced)", args.sync_timeout, key_t[d.label][0]
                        )
                        p["synced_s"][d.label] = round(time.monotonic() - key_t[d.label][1], 2)
                    except TimeoutError:
                        p["synced_s"][d.label] = None
                p["ids"] = ids
                time.sleep(args.settle_time)
                p["heap"] = {
                    d.label: {k: v for k, v in gw_counters(d).items() if k.startswith("heap")}
                    for d in duts
                }

            others = {int(ids[d.label], 16) for d in duts[1:]}
            n_members = len(duts) - 1
            loop_state: dict = {}

            async def gateway_phase(p: dict) -> None:
                # Desk #79: DUT b's own app sets a time base: refused (b holds no session).
                mb = duts[1].mark()
                sb = await _hello(duts[1].url)
                async with sb:
                    await _rpc(sb, {"type": "set_time_base", "epoch_ms": 123456}, ("welcome",))
                try:
                    duts[1].wait_raw(r"\[mt\] epoch refused", 6.0, mb)
                    p["epoch_refused"] = True
                except TimeoutError:
                    p["epoch_refused"] = False
                # The gateway: a's connection opens the session and lists the members.
                gw = Gw(await _hello(a.url))
                loop_state["gw"] = gw
                st = {}
                end = time.monotonic() + 30.0
                while time.monotonic() < end:
                    _, msg = await gw.request({"type": "get_mesh"})
                    st = msg.get("state") or {}
                    listed = {
                        int(m.get("node", 0)) for m in st.get("members", []) if m.get("firmware")
                    }
                    if others <= listed:
                        break
                    await asyncio.sleep(1.0)
                p["state"] = st
                p["members_listed"] = sorted(int(m.get("node", 0)) for m in st.get("members", []))
                # The admin's grant unlocks this connection: the gateway relays for it.
                loop_state["state"] = st
                mu = {d.label: d.mark() for d in duts[1:]}
                _, rep = await gw.request(admin_msg("unlock", grant=grant(st)))
                p["unlock_error"] = admin_error(rep)
                p["session_synced"] = {}
                for d in duts[1:]:
                    try:
                        d.wait_raw(r"\[mesh\] session synced", args.sync_timeout, mu[d.label])
                        p["session_synced"][d.label] = True
                    except TimeoutError:
                        p["session_synced"][d.label] = False
                # The show clock: a's set_time_base (time-synced like the app) starts it.
                ms = {d.label: d.mark() for d in duts}
                samples = []
                for _ in range(args.pings):
                    t0 = time.time() * 1000.0
                    _, pong = await gw.request({"type": "time_sync_ping", "t0": t0})
                    samples.append(sync_sample(t0, pong["t1"], pong["t2"], time.time() * 1000.0))
                best = best_sample(samples)
                dev_epoch = int(round(time.time() * 1000.0 + best.offset_ms + args.epoch_ahead_ms))
                await gw.request({"type": "set_time_base", "epoch_ms": dev_epoch})
                p["epoch_ms"] = dev_epoch
                p["timebase"] = {}
                for d in duts:
                    try:
                        p["timebase"][d.label] = d.wait_raw(r"\[mt\] timebase", 10.0, ms[d.label])
                    except TimeoutError:
                        p["timebase"][d.label] = None
                p["originated_on_a"] = any("epoch originated" in t for t in a.since(ms["a"]))
                await asyncio.sleep(args.epoch_ahead_ms / 1000 + 0.5)

            async def deploy_phase(p: dict) -> None:
                gw: Gw = loop_state["gw"]
                inner = {
                    "type": "submit_effect",
                    "effect_id": "meshHue",
                    "fxb": base64.b64encode(fxb_b).decode(),
                    "activate": True,
                    "deck": 1,
                }
                p["inner_bytes"] = len(_enc(inner))
                op = 900
                t0 = time.monotonic()
                dt, reply = await gw.request(mesh_send(inner, op, timeout_ms=4000))
                p["direct_reply"] = reply.get("type")
                p["direct_ms"] = round(dt * 1000, 1)
                if reply.get("type") == "mesh":
                    p["error"] = (reply.get("result") or {}).get("error")
                # A share: every member fetches the blob, then the switch is `lead_ms` out.
                res = await gw.result(op, 15.0)
                p["result"] = res[1] if res else None
                p["result_ms"] = round((res[0] - t0) * 1000, 1) if res else None
                p["results"] = {
                    "sent": 1,
                    "all_ok": int(all_ok(res[1] if res else None, n_members)),
                }
                if not (res and all_ok(res[1], n_members)):
                    # Too big for one mesh packet (M6): load deck B on each DUT directly, so the
                    # control rounds still change the effect.
                    # Not to a: a second client there would take over the gateway session
                    # (#444), and a loaded its own copy already.
                    p["fallback"] = "direct per-member upload"
                    for d in duts[1:]:
                        s = await _hello(d.url)
                        async with s:
                            await _rpc(s, inner, ("result_ready",), timeout=10.0)
                # Deck A's uniforms (meshTint: gain): the slider rounds move `gain`.
                _, eu = await gw.request({"type": "get_effect_uniforms", "deck": 0})
                p["uniforms_current"] = eu.get("current")
                loop_state["gain_slot"] = args.gain_slot
                # Loading deck B restarts the fps autoscaler's search (ffi.rs FPS_GEN: any
                # change to what renders, mesh or not; it climbs 30 -> 80 over ~6 s). Let it
                # finish here, so the control rounds measure the mesh, not the autoscaler.
                p["fps_exempt"] = "the autoscaler restarts after an effect load (FPS_GEN)"
                await asyncio.sleep(args.after_load_s)

            async def control_phase(p: dict, n: int) -> None:
                gw: Gw = loop_state["gw"]
                slot = loop_state["gain_slot"]
                sends = []
                for r in range(n):
                    kind = ("brightness", "crossfade", "uniforms")[r % 3]
                    hi = (r // 3) % 2 == 0
                    if kind == "brightness":
                        inner = {"type": "set_brightness", "brightness": 0.55 if hi else 0.45}
                    elif kind == "crossfade":
                        inner = {"type": "set_crossfade", "position": 1.0 if hi else 0.0}
                    else:
                        inner = {
                            "type": "set_uniforms",
                            "deck": 0,
                            "values": [{"slot": slot, "value": [0.9 if hi else 0.3]}],
                            "commit": True,
                        }
                    op = 1000 + r
                    t0 = time.monotonic()
                    dt, reply = await gw.request(
                        mesh_send(inner, op, lead_ms=args.lead_ms, timeout_ms=3000)
                    )
                    res = await gw.result(op, 6.0)
                    sends.append(
                        {
                            "op": op,
                            "kind": kind,
                            "reply": reply.get("type"),
                            "reply_ms": round(dt * 1000, 1),
                            "result_ms": round((res[0] - t0) * 1000, 1) if res else None,
                            "members": {
                                f"{k:04x}": v
                                for k, v in member_results(res[1] if res else None).items()
                            },
                            "apply_at_ms": (res[1] if res else {}).get("applyAtMs"),
                            "all_ok": all_ok(res[1] if res else None, n_members),
                        }
                    )
                    await asyncio.sleep(max(0.0, args.round_gap - (time.monotonic() - t0)))
                p["sends"] = sends
                p["results"] = {"sent": len(sends), "all_ok": sum(1 for s in sends if s["all_ok"])}
                p["e2e_result_ms"] = latency_summary(
                    [s["result_ms"] for s in sends if s["result_ms"] is not None]
                )
                p["reply_ms"] = latency_summary([s["reply_ms"] for s in sends])
                lat = [v[2] for s in sends for v in s["members"].values()]
                p["member_answer_ms"] = latency_summary(lat)

            async def live_phase(p: dict, n: int) -> None:
                gw: Gw = loop_state["gw"]
                slot = loop_state["gain_slot"]
                acks = 0
                for i in range(n):
                    v = 0.2 + 0.6 * (i % 20) / 19
                    inner = {
                        "type": "set_uniforms",
                        "deck": 0,
                        "values": [{"slot": slot, "value": [v]}],
                        "seq": i + 1,
                        "commit": False,
                    }
                    t0 = time.monotonic()
                    try:
                        _, rep = await gw.request(mesh_send(inner, 5000 + i, want_reply=False), 2.0)
                        acks += rep.get("type") == "control_ack"
                    except asyncio.TimeoutError:
                        pass
                    await asyncio.sleep(max(0.0, 0.05 - (time.monotonic() - t0)))
                p["acks"] = acks

            async def drag_phase(p: dict, seconds: float, hz: float) -> None:
                """The app's live sender (web/src/net/liveControl.ts) through the gateway: a
                set_uniforms batch (commit=false) every 1/hz, up to two in flight, each
                released by its reply or after 100 ms; a slider release (commit=true) every
                2 s. The phone's link to the gateway must never drop: every reply is counted
                by kind, refusals by code, and the socket's end (if any) is recorded."""
                gw: Gw = loop_state["gw"]
                slot = loop_state["gain_slot"]
                start = len(gw.replies)
                t_end = time.monotonic() + seconds
                inflight: list[float] = []
                seen = start
                sent = commits = 0
                rtt: list[float] = []
                kinds: dict[str, int] = {}
                codes: dict[str, int] = {}
                closed_at = None
                next_commit = time.monotonic() + 2.0
                seq = 0
                while time.monotonic() < t_end:
                    now = time.monotonic()
                    if gw.task.done():
                        closed_at = round(now - (t_end - seconds), 2)
                        break
                    while seen < len(gw.replies):
                        t, m = gw.replies[seen]
                        seen += 1
                        k = m.get("type", "?")
                        r = m.get("result") if k == "mesh" else None
                        if r is not None and r.get("error"):
                            k = "mesh_refused"
                            codes[r["error"]] = codes.get(r["error"], 0) + 1
                        if k == "error":
                            codes[m.get("code", "?")] = codes.get(m.get("code", "?"), 0) + 1
                        kinds[k] = kinds.get(k, 0) + 1
                        if inflight:
                            rtt.append((t - inflight.pop(0)) * 1000)
                    inflight = [t0 for t0 in inflight if now - t0 < 0.1]
                    if len(inflight) < 2:
                        seq += 1
                        commit = now >= next_commit
                        if commit:
                            next_commit = now + 2.0
                            commits += 1
                        v = 0.2 + 0.6 * (seq % 40) / 39
                        inner = {
                            "type": "set_uniforms",
                            "deck": 0,
                            "values": [{"slot": slot, "value": [v]}],
                            "seq": seq,
                            "commit": commit,
                        }
                        try:
                            await gw.sock.send(
                                _enc(mesh_send(inner, 20000 + seq, want_reply=False))
                            )
                        except Exception as e:  # noqa: BLE001 — the socket ended
                            closed_at = round(now - (t_end - seconds), 2)
                            p["send_error"] = repr(e)
                            break
                        sent += 1
                        inflight.append(now)
                    await asyncio.sleep(1.0 / hz)
                await asyncio.sleep(1.0)
                for t, m in gw.replies[seen:]:
                    kinds[m.get("type", "?")] = kinds.get(m.get("type", "?"), 0) + 1
                rtt.sort()
                p["drag"] = {
                    "seconds": seconds,
                    "hz": hz,
                    "sent": sent,
                    "commits": commits,
                    "replies": kinds,
                    "refusals": codes,
                    "closed_at_s": (
                        closed_at
                        if closed_at is not None
                        else (None if not gw.task.done() else "after")
                    ),
                    "rtt_ms_p50": round(rtt[len(rtt) // 2], 1) if rtt else None,
                    "rtt_ms_p99": round(rtt[int(len(rtt) * 0.99)], 1) if rtt else None,
                    "rtt_ms_max": round(rtt[-1], 1) if rtt else None,
                }

            def devlog_counters(d: TimeDut) -> dict:
                m = d.mark()
                d.send("MESH INFO")
                try:
                    return {k: int(v) for k, v in d.mesh("devlog", m, 6.0).items() if v.isdigit()}
                except TimeoutError:
                    return {}

            async def devlog_phase(p: dict, seconds: float, hz: float) -> None:
                """A member's device log through the gateway (docs/design/device-log.md L3): TEXT
                pages on a quiet mesh; the drag without reads (baseline), then the same drag with
                the app asking for the log every 250 ms (each read refused busy while controls
                flow: none may go out); TEXT again once the drag is over."""
                gw: Gw = loop_state["gw"]
                st = loop_state.get("state") or {}
                nodes = sorted(
                    int(m.get("node", 0)) for m in st.get("members", []) if m.get("firmware")
                )
                node = nodes[0]
                dl: dict = {"node": node}
                p["devlog"] = dl

                async def read_text() -> dict:
                    got: dict = {"bytes": 0, "pages": 0, "errors": {}}
                    off = 0
                    for _ in range(12):
                        r = await gw.device_log(node, off)
                        if r is None or r["error"]:
                            e = "no_answer" if r is None else r["error"]
                            got["errors"][e] = got["errors"].get(e, 0) + 1
                            if e in ("busy", "no_answer", "timeout"):
                                await asyncio.sleep(1.0)
                                continue
                            break
                        got["pages"] += 1
                        got["bytes"] += len(r["data"])
                        got["node"] = r.get("node")
                        got.setdefault("ms", []).append(r["ms"])
                        got.setdefault("first", r["data"][:120].decode("utf-8", "replace"))
                        off = r.get("next", off)
                        if got["pages"] >= 4 or off >= r.get("end", 0):
                            break
                        await asyncio.sleep(0.3)
                    return got

                await asyncio.sleep(1.0)
                dl["quiet"] = await read_text()
                pb: dict = {}
                await drag_phase(pb, seconds, hz)
                dl["drag_baseline"] = pb.get("drag")
                dl["busy_baseline"] = (
                    (pb.get("drag") or {}).get("refusals", {}).get("MESH_SEND_BUSY", 0)
                )
                await asyncio.sleep(1.0)
                c0 = devlog_counters(a)
                m0 = devlog_counters(duts[1])
                asked: dict = {"n": 0, "answers": {}}
                stop = asyncio.Event()

                async def reader() -> None:
                    await asyncio.sleep(0.2)  # the drag's first control is out
                    while not stop.is_set():
                        r = await gw.device_log(node, 0, timeout=2.5)
                        k = "no_answer" if r is None else (r["error"] or "data")
                        asked["answers"][k] = asked["answers"].get(k, 0) + 1
                        asked["n"] += 1
                        if r is not None:
                            asked.setdefault("ms", []).append(r["ms"])
                        await asyncio.sleep(0.25)

                async def stopper() -> None:
                    await asyncio.sleep(max(0.5, seconds - 0.2))
                    stop.set()

                pl: dict = {}
                rt = asyncio.create_task(reader())
                stt = asyncio.create_task(stopper())
                await drag_phase(pl, seconds, hz)
                await stt
                await rt
                c1 = devlog_counters(a)
                m1 = devlog_counters(duts[1])
                dl["drag_with_log"] = pl.get("drag")
                dl["busy_with_log"] = (
                    (pl.get("drag") or {}).get("refusals", {}).get("MESH_SEND_BUSY", 0)
                )
                dl["asked_during_drag"] = asked["n"]
                dl["answers_during_drag"] = asked["answers"]
                ms = sorted(asked.get("ms", []))
                dl["refusal_ms"] = {"p50": ms[len(ms) // 2], "max": ms[-1]} if ms else None
                dl["gw_devlog"] = {"before": c0, "after": c1}
                dl["member_devlog"] = {"before": m0, "after": m1}
                dl["sent_during_drag"] = (
                    c1.get("sent", 0) - c0.get("sent", 0) if c0 and c1 else None
                )
                # The same drag again without reads: two baselines bracket the drag with reads,
                # so a mesh that got noisier in between (the rig's shared air) is not blamed
                # on the reads.
                await asyncio.sleep(1.0)
                pb2: dict = {}
                await drag_phase(pb2, seconds, hz)
                dl["drag_baseline2"] = pb2.get("drag")
                dl["busy_baseline2"] = (
                    (pb2.get("drag") or {}).get("refusals", {}).get("MESH_SEND_BUSY", 0)
                )
                g = devlog_counters(a)
                dl["gw_devlog"]["after_baseline2"] = g
                await asyncio.sleep(1.0)
                dl["after"] = await read_text()

            async def read_uniforms(url: str | None) -> dict[int, float] | str:
                """Deck A's current uniforms of one DUT ({slot: first float}): through the
                gateway session's socket for a (url None: a second client there would take
                over the session, #444), a fresh client for a member."""
                try:
                    if url is None:
                        _, m = await loop_state["gw"].request(
                            {"type": "get_effect_uniforms", "deck": 0}, 8.0
                        )
                    else:
                        c = await _hello(url)
                        async with c:
                            m = await _rpc(
                                c,
                                {"type": "get_effect_uniforms", "deck": 0},
                                ("effect_uniforms",),
                                8.0,
                            )
                    return {
                        int(u.get("slot", 0)): float((u.get("value") or [float("nan")])[0])
                        for u in m.get("current") or []
                    }
                except Exception as e:  # noqa: BLE001 — recorded as the DUT's read failure
                    return repr(e)

            async def commits_phase(p: dict, seconds: float, hz: float, every: float) -> None:
                """ctrldrop C12 (module docs, `commits`)."""
                gw: Gw = loop_state["gw"]
                gain = loop_state["gain_slot"]
                have = await read_uniforms(None)
                slots = sorted(k for k in (have if isinstance(have, dict) else {}) if k != gain)
                p["slots"] = slots
                if not slots:
                    raise RuntimeError(
                        f"deck A has no uniform besides gain ({have!r}): run with "
                        "--fxb _main/pi/hitl/harness/meshMix.fxb"
                    )
                last: dict[int, float] = {}
                ops: dict[int, int] = {}
                t_start = time.monotonic()
                t_end = t_start + seconds
                inflight: list[float] = []
                seen = len(gw.replies)
                sent = commits = seq = 0
                kinds: dict[str, int] = {}
                codes: dict[str, int] = {}
                closed_at = None
                next_commit = t_start + every
                v = 0.0
                while time.monotonic() < t_end:
                    now = time.monotonic()
                    if gw.task.done():
                        closed_at = round(now - t_start, 2)
                        break
                    while seen < len(gw.replies):
                        _, m = gw.replies[seen]
                        seen += 1
                        k = m.get("type", "?")
                        r = m.get("result") if k == "mesh" else None
                        if r is not None and r.get("error"):
                            k = "mesh_refused"
                            codes[r["error"]] = codes.get(r["error"], 0) + 1
                        kinds[k] = kinds.get(k, 0) + 1
                        if inflight:
                            inflight.pop(0)
                    inflight = [t0 for t0 in inflight if now - t0 < 0.1]
                    try:
                        if now >= next_commit:
                            next_commit = now + every
                            slot = slots[commits % len(slots)]
                            # A value no earlier commit of this slot had.
                            cv = round(0.05 + 0.9 * ((commits * 37) % 97) / 96, 4)
                            commits += 1
                            op = 30000 + commits
                            await gw.sock.send(
                                _enc(
                                    mesh_send(
                                        {
                                            "type": "set_uniforms",
                                            "deck": 0,
                                            "values": [{"slot": slot, "value": [cv]}],
                                            "commit": True,
                                        },
                                        op,
                                        lead_ms=150,
                                        timeout_ms=3000,
                                    )
                                )
                            )
                            last[slot] = cv
                            ops[op] = slot
                            sent += 1
                        elif len(inflight) < 2:
                            seq += 1
                            v = round(0.2 + 0.6 * (seq % 40) / 39, 4)
                            await gw.sock.send(
                                _enc(
                                    mesh_send(
                                        {
                                            "type": "set_uniforms",
                                            "deck": 0,
                                            "values": [{"slot": gain, "value": [v]}],
                                            "seq": seq,
                                            "commit": False,
                                        },
                                        40000 + seq,
                                        want_reply=False,
                                    )
                                )
                            )
                            sent += 1
                            inflight.append(now)
                    except Exception as e:  # noqa: BLE001 — the socket ended
                        closed_at = round(now - t_start, 2)
                        p["send_error"] = repr(e)
                        break
                    await asyncio.sleep(1.0 / hz)
                if closed_at is None:
                    # gain's own release: a value the drag never takes.
                    v = 0.987
                    commits += 1
                    op = 30000 + commits
                    await gw.sock.send(
                        _enc(
                            mesh_send(
                                {
                                    "type": "set_uniforms",
                                    "deck": 0,
                                    "values": [{"slot": gain, "value": [v]}],
                                    "commit": True,
                                },
                                op,
                                lead_ms=150,
                                timeout_ms=3000,
                            )
                        )
                    )
                    last[gain] = v
                    ops[op] = gain
                await asyncio.sleep(4.0)
                # Every commit's MeshResult: members not OK per commit (Missing = no answer).
                not_ok: dict[str, int] = {}
                no_result = 0
                for op in ops:
                    r = gw.results.get(op)
                    if r is None:
                        no_result += 1
                        continue
                    for node, (st, _, _) in member_results(r[1]).items():
                        if st != "MESH_MEMBER_OK":
                            key = f"{node:04x}:{st}"
                            not_ok[key] = not_ok.get(key, 0) + 1
                readback = {"a": await read_uniforms(None)}
                for d in duts[1:]:
                    readback[d.label] = await read_uniforms(d.url)
                p["commits"] = {
                    "seconds": seconds,
                    "hz": hz,
                    "every_s": every,
                    "sent": commits,
                    "moves": seq,
                    "replies": kinds,
                    "refusals": codes,
                    "closed_at_s": closed_at,
                    "results_not_ok": not_ok,
                    "results_missing": no_result,
                    "last": {str(k): v for k, v in sorted(last.items())},
                    "readback": {
                        k: ({str(s): x for s, x in v.items()} if isinstance(v, dict) else v)
                        for k, v in readback.items()
                    },
                    "mismatch": commit_mismatches(last, readback),
                }

            async def telemetry_phase(p: dict) -> None:
                """Member telemetry through the gateway (#1424 M4): faults injected on member b
                each show in the record a reads for it within 5 s, with the right value: a
                loopTask stall (console STALL), a mesh-time step (MESH TIMESTEP), a local effect
                load (b's own wss) and a soft reboot (CLOCK RESTART). A mesh_send every 1.5 s
                runs throughout (but across the reboot): every one must reach every member."""
                gw: Gw = loop_state["gw"]
                b = duts[1]
                st = loop_state.get("state") or {}
                node = int(b.node_id, 16) if getattr(b, "node_id", "") else 0
                if not node:
                    nodes = sorted(
                        int(m.get("node", 0)) for m in st.get("members", []) if m.get("firmware")
                    )
                    node = nodes[0]
                tm: dict = {"node": node, "reads": 0, "errors": {}}
                p["telemetry"] = tm
                p["resets_allowed"] = 1  # the injected reboot
                p["fps_exempt"] = True

                async def read() -> dict | None:
                    r = await gw.telemetry(node)
                    tm["reads"] += 1
                    if r is None or r["tm"] is None:
                        e = "no_answer" if r is None else (r["error"] or "no_record")
                        tm["errors"][e] = tm["errors"].get(e, 0) + 1
                        return None
                    return r["tm"]

                async def until(ok, budget_s: float) -> tuple[dict | None, float | None]:
                    t0 = time.monotonic()
                    last = None
                    while time.monotonic() - t0 < budget_s:
                        r = await read()
                        if r is not None:
                            last = r
                            if ok(r):
                                return r, round(time.monotonic() - t0, 2)
                        await asyncio.sleep(0.3)
                    return last, None

                # Controls alongside (want_reply): none may be lost to the reads.
                ctl = {"sent": 0, "all_ok": 0, "failed": []}
                ctl_on = asyncio.Event()
                ctl_on.set()
                ctl_stop = asyncio.Event()

                async def controls() -> None:
                    op = 7000
                    while not ctl_stop.is_set():
                        await ctl_on.wait()
                        if ctl_stop.is_set():
                            break
                        op += 1
                        inner = {"type": "set_brightness", "brightness": 0.5 + 0.02 * (op % 3)}
                        try:
                            await gw.request(
                                mesh_send(inner, op, lead_ms=args.lead_ms, timeout_ms=3000)
                            )
                        except asyncio.TimeoutError:
                            ctl["failed"].append(op)
                            continue
                        res = await gw.result(op, 6.0)
                        ctl["sent"] += 1
                        if all_ok(res[1] if res else None, n_members):
                            ctl["all_ok"] += 1
                        else:
                            ctl["failed"].append(op)
                        await asyncio.sleep(1.5)

                before = {d.label: await asyncio.to_thread(gw_counters, d) for d in duts}
                ct = asyncio.create_task(controls())
                base, _ = await until(lambda r: True, 15.0)
                tm["baseline"] = base
                if base is None:
                    ctl_stop.set()
                    ctl_on.set()
                    await ct
                    return

                # 1. A loopTask stall on b.
                stall_ms = 800
                inj = {"ms": stall_ms, "stalls_long_before": base["stalls_long"]}
                b.send(f"STALL {stall_ms}")
                inj["record"], inj["seen_s"] = await until(
                    lambda r: r["stall_max_ms"] >= stall_ms
                    and r["stalls_long"] > inj["stalls_long_before"],
                    10.0,
                )
                tm["stall"] = inj
                await asyncio.sleep(1.0)

                # 2. A mesh-time step on b.
                cur, _ = await until(lambda r: True, 5.0)
                step_us = 3000
                inj = {"us": step_us, "steps_before": (cur or base)["steps"]}
                mk = b.mark()
                b.send(f"MESH TIMESTEP {step_us}")
                try:
                    inj["console"] = await asyncio.to_thread(
                        b.wait_raw, r"\[mesh\] .*timestep", 3.0, mk
                    )
                except TimeoutError:
                    inj["console"] = None
                inj["record"], inj["seen_s"] = await until(
                    lambda r: r["steps"] > inj["steps_before"]
                    and abs(abs(r["last_step_us"]) - step_us) <= 50,
                    10.0,
                )
                tm["step"] = inj
                await asyncio.sleep(1.0)

                # 3. An effect loaded on b by its own client (not through the mesh).
                inj = {"within_ms": 5000}
                t_load = time.monotonic()
                await _load_effect(b.url, fxb, args.leds)
                inj["load_s"] = round(time.monotonic() - t_load, 2)
                inj["record"], inj["seen_s"] = await until(
                    lambda r: r["load_source"] == "app" and (r["load_age_ms"] or 1e9) <= 5000, 10.0
                )
                tm["load"] = inj
                await asyncio.sleep(1.0)

                # Controls stop across the reboot (b misses them by design).
                ctl_on.clear()
                await asyncio.sleep(3.0)
                after = {d.label: await asyncio.to_thread(gw_counters, d) for d in duts}
                tm["control_counters"] = {"before": before, "after": after}

                # 4. A soft reboot of b: back in the mesh, its record says so.
                cur, _ = await until(lambda r: True, 5.0)
                inj = {"boot_before": (cur or base)["boot_count"]}
                mk = b.mark()
                t_cmd = time.monotonic()
                b.send("CLOCK RESTART")
                rec, seen = await until(
                    lambda r: r["boot_count"] != inj["boot_before"] and r["reset_reason"] == 3, 60.0
                )
                inj["record"] = rec
                inj["since_reboot_s"] = seen
                # The window that counts starts when b is a member again ("[mesh] member id=..."
                # on its console): before that no read can reach it (the gateway's reads time
                # out or are refused not_member), and the reboot itself is not telemetry latency.
                with b.cv:
                    joined = [t for t, line in b.lines[mk:] if "[mesh] member id=" in line]
                inj["rejoin_s"] = round(joined[0] - t_cmd, 2) if joined else None
                inj["seen_s"] = (
                    round(max(0.0, t_cmd + seen - joined[0]), 2)
                    if joined and seen is not None
                    else None
                )
                # One boot prints its banner as more than one reset line (ESP-ROM:, rst:0x):
                # the phase allows exactly this one boot, on b only.
                boots = [line for line in b.since(mk) if is_reset(line)]
                inj["boots"] = sum(1 for line in boots if "ESP-ROM:" in line) or len(boots)
                p["resets_allowed"] = len(boots) if inj["boots"] == 1 else 1
                tm["reboot"] = inj
                # A boot ramps render up from 30 fps (and the catch-up's reload ramps it again):
                # the next phase measures render, so leave b back at its baseline rate.
                _, tm["render_back_s"] = await until(
                    lambda r: r["achieved_fps"] >= base["achieved_fps"] - 2, 30.0
                )
                if not b.alive():
                    b.proc = None
                    b.start(args.bridge_seconds)

                ctl_stop.set()
                ctl_on.set()
                await ct
                tm["controls"] = ctl
                drops = {"controls_not_all_ok": len(ctl["failed"])}
                for d in duts:
                    a0, a1 = before.get(d.label) or {}, after.get(d.label) or {}
                    for k in ("ctl_failed", "send_failed", "reply_fail", "live_dropped"):
                        if k in a0 and k in a1:
                            drops[f"{d.label}.{k}"] = a1[k] - a0[k]
                tm["control_drops"] = drops

            async def refused_phase(p: dict) -> None:
                gw: Gw = loop_state["gw"]
                _, rep = await gw.request(mesh_send(DISALLOWED[27], 950))
                err = (rep.get("result") or {}).get("error") if rep.get("type") == "mesh" else None
                p["gateway_refused"] = err == "MESH_SEND_NOT_ALLOWED"
                p["gateway_error"] = err

            def gw_closed() -> bool:
                gw = loop_state.get("gw")
                return gw is not None and gw.task.done()

            async def close_gw() -> None:
                gw = loop_state.pop("gw", None)
                if gw:
                    await gw.close()

            async def absent_phase(p: dict) -> None:
                """ctrldrop C11: the drag (live moves + an awaited commit every second) runs
                throughout; member b updates over the air, then member c loses power."""
                import ota_core as oc
                from hitl_ota import WssLink

                gw: Gw = loop_state["gw"]
                slot = loop_state.get("gain_slot", args.gain_slot)
                b, c = duts[1], duts[2]
                hexid = {d.label: f"{int(ids[d.label], 16):04x}" for d in duts}
                rec: dict = {"sent": 0, "replies": {}, "refusals": {}, "closed_at_s": None}
                commits: list[dict] = []
                windows: list[dict] = []
                errors: dict[str, str] = {}
                stop = asyncio.Event()
                t0 = time.monotonic()
                ma = a.mark()
                p["gw_counters_before"] = await asyncio.to_thread(gw_counters, a)

                async def drag() -> None:
                    # The app's live sender (as drag_phase): up to two in flight, each
                    # released by its reply or after 100 ms.
                    seen = len(gw.replies)
                    inflight: list[float] = []
                    seq = 0
                    op = 40000
                    next_commit = time.monotonic() + 1.0
                    pending: dict[int, dict] = {}
                    while not stop.is_set():
                        now = time.monotonic()
                        if gw.task.done():
                            rec["closed_at_s"] = round(now - t0, 2)
                            break
                        while seen < len(gw.replies):
                            _, m = gw.replies[seen]
                            seen += 1
                            k = m.get("type", "?")
                            r = m.get("result") if k == "mesh" else None
                            if r is not None and r.get("error"):
                                k = "mesh_refused"
                                rec["refusals"][r["error"]] = rec["refusals"].get(r["error"], 0) + 1
                                rec.setdefault("refused_at_s", []).append(round(now - t0, 2))
                            if k == "error":
                                code = m.get("code", "?")
                                rec["refusals"][code] = rec["refusals"].get(code, 0) + 1
                            rec["replies"][k] = rec["replies"].get(k, 0) + 1
                            if inflight:
                                inflight.pop(0)
                        inflight = [x for x in inflight if now - x < 0.1]
                        for o, cm in list(pending.items()):
                            got = gw.results.get(o)
                            if got:
                                cm["ms"] = round((got[0] - cm["_t"]) * 1000, 1)
                                cm["complete"] = bool(got[1].get("complete"))
                                cm["members"] = {
                                    f"{n:04x}": st
                                    for n, (st, _, _) in member_results(got[1]).items()
                                }
                                del pending[o]
                            elif now - cm["_t"] > 10.0:
                                del pending[o]  # no result: ms stays None
                        if len(inflight) >= 2:
                            await asyncio.sleep(1.0 / args.drag_hz)
                            continue
                        seq += 1
                        commit = now >= next_commit
                        inner = {
                            "type": "set_uniforms",
                            "deck": 0,
                            "values": [{"slot": slot, "value": [0.2 + 0.6 * (seq % 40) / 39]}],
                            "seq": seq,
                            "commit": commit,
                        }
                        if commit:
                            # The app's slider release: awaited, scheduled lead_ms out.
                            next_commit = now + 1.0
                            op += 1
                            frame = mesh_send(
                                inner, op, lead_ms=args.lead_ms, timeout_ms=ABSENT_TIMEOUT_MS
                            )
                            cm = {"op": op, "t": round(now - t0, 3), "ms": None, "_t": now}
                            cm.update(complete=False, members={})
                            commits.append(cm)
                            pending[op] = cm
                        else:
                            frame = mesh_send(inner, 20000 + seq, want_reply=False)
                        try:
                            await gw.sock.send(_enc(frame))
                        except Exception as e:  # noqa: BLE001 — the socket ended
                            rec["closed_at_s"] = round(now - t0, 2)
                            rec["send_error"] = repr(e)
                            break
                        rec["sent"] += 1
                        inflight.append(now)
                        await asyncio.sleep(1.0 / args.drag_hz)

                def keep_bridged(d: TimeDut, until: threading.Event) -> None:
                    # A restart re-enumerates the C6's USB: the bridge ends; bring it back, so
                    # the member's console (loader included) stays in its log.
                    while not until.is_set():
                        if not d.alive():
                            try:
                                d.proc = None
                                d.start(args.bridge_seconds)
                            except Exception as e:  # noqa: BLE001 — the port is not back yet
                                d.log.write(f"#! bridge restart: {e!r}\n")
                        until.wait(1.0)

                def back(d: TimeDut, since: int) -> float | None:
                    try:
                        d.wait_raw(r"\[mesh\] session synced", 120.0, since)
                        return round(time.monotonic() - t0, 2)
                    except TimeoutError:
                        return None

                async def steps() -> None:
                    await asyncio.sleep(args.absent_lead_s)
                    # 0. The soak's second trigger: an effect change (a whole-mesh share of
                    # meshHue onto deck B: every DUT persists it to flash, then a crossfade to
                    # it) while the drag goes on and its commits write the selection.
                    try:
                        te = time.monotonic()
                        share = {
                            "type": "submit_effect",
                            "effect_id": "meshHue",
                            "fxb": base64.b64encode(fxb_b).decode(),
                            "activate": True,
                            "deck": 1,
                        }
                        await gw.sock.send(_enc(mesh_send(share, 39001, timeout_ms=4000)))
                        res = await gw.result(39001, 15.0)
                        xf = {"type": "set_crossfade", "position": 0.5}
                        await gw.sock.send(
                            _enc(mesh_send(xf, 39002, lead_ms=args.lead_ms, timeout_ms=3000))
                        )
                        res2 = await gw.result(39002, 8.0)
                        p["effect"] = {
                            "at_s": round(te - t0, 2),
                            "share_ok": bool(res and all_ok(res[1], 2)),
                            "share_ms": round((res[0] - te) * 1000, 1) if res else None,
                            "commit_ok": bool(res2 and all_ok(res2[1], 2)),
                        }
                        if not p["effect"]["share_ok"]:
                            errors["effect"] = f"share result {res and res[1]}"
                    except Exception as e:  # noqa: BLE001
                        errors["effect"] = repr(e)
                    await asyncio.sleep(args.absent_lead_s)
                    # 1. b updates (its handoff says it is leaving).
                    seen: dict[str, float] = {}

                    def progress(ph: str, _info: dict) -> None:
                        seen.setdefault(ph, time.monotonic())

                    halt = threading.Event()
                    bridger = threading.Thread(target=keep_bridged, args=(b, halt), daemon=True)
                    bridger.start()
                    mb = b.mark()
                    try:
                        with open(_runfile(args.ota_pkg), "rb") as fh:
                            pkg = fh.read()
                        port = int(b.url.rsplit(":", 1)[1].split("/")[0])
                        r = await oc.push(
                            WssLink(port), pkg, allow_downgrade=True, progress=progress
                        )
                        p["ota"] = {
                            k: getattr(r, k)
                            for k in (
                                "version",
                                "handoff_s",
                                "transfer_s",
                                "boot_s",
                                "healthy_s",
                                "outcome",
                            )
                        }
                    except Exception as e:  # noqa: BLE001 — judged: the step did not happen
                        errors["ota"] = repr(e)
                    if "handoff" in seen:
                        # It answers until it restarts (400 ms after its ota_begin reply) and
                        # cannot again before the new image is installed.
                        windows.append(
                            {
                                "kind": "ota",
                                "node": hexid["b"],
                                "from": round(seen["handoff"] - t0 + 1.0, 3),
                                "to": round(seen.get("installed", time.monotonic()) - t0, 3),
                            }
                        )
                    p["b_back_s"] = await asyncio.to_thread(back, b, mb)
                    halt.set()
                    await asyncio.sleep(args.absent_gap_s)
                    # 2. c loses power: ROM download mode (radio off), then reset.
                    esp = "esptool --chip esp32c6 -p /dev/ttyACM0 --before default_reset --after {a} {c}"
                    run_esp = lambda after: c.res.ssh_serialized(  # noqa: E731
                        " || ".join(esp.format(a=after, c=cmd) for cmd in ("chip-id", "chip_id")),
                        capture=True,
                        timeout=90,
                    )
                    try:
                        if c.proc:
                            c.proc.stdin.close()  # type: ignore[union-attr]
                            await asyncio.to_thread(c.proc.wait, 10)
                        pr = await asyncio.to_thread(run_esp, "no-reset")
                        if pr.returncode != 0:
                            pr = await asyncio.to_thread(run_esp, "no_reset")
                        p["cut_esptool"] = ((pr.stdout or "") + (pr.stderr or ""))[-600:]
                        if pr.returncode != 0:
                            raise RuntimeError(f"esptool exited {pr.returncode}")
                        cut_from = time.monotonic()
                        await asyncio.sleep(args.cut_seconds)
                        cut_to = time.monotonic()
                        pr = await asyncio.to_thread(run_esp, "hard-reset")
                        if pr.returncode != 0:
                            pr = await asyncio.to_thread(run_esp, "hard_reset")
                        windows.append(
                            {
                                "kind": "cut",
                                "node": hexid["c"],
                                "from": round(cut_from - t0, 3),
                                "to": round(cut_to - t0, 3),
                            }
                        )
                        mc = c.mark()
                        await asyncio.to_thread(c.start, args.bridge_seconds)
                        p["c_back_s"] = await asyncio.to_thread(back, c, mc)
                    except Exception as e:  # noqa: BLE001
                        errors["cut"] = repr(e)
                    await asyncio.sleep(args.absent_tail_s)

                dragger = asyncio.create_task(drag())
                try:
                    await steps()
                finally:
                    stop.set()
                    await dragger
                await asyncio.sleep(ABSENT_TIMEOUT_MS / 1000 + 1.0)
                p["gw_counters_after"] = await asyncio.to_thread(gw_counters, a)
                for cm in commits:
                    cm.pop("_t", None)
                rec["commits"] = commits
                rec["windows"] = windows
                rec["step_errors"] = errors
                rec["windows_judged"] = absent_windows(commits, windows)
                rec["gw_resets"] = sum(1 for t in a.since(ma) if is_reset(t))
                p["absent"] = rec
                # Restarts are the point here (the update, the power cut), and the members'
                # render restarts with them.
                p["resets_exempt"] = "a member updates and loses power on purpose"
                p["fps_exempt"] = "members restart"

            async def main_flow() -> None:
                with phase("gateway") as p:
                    await gateway_phase(p)
                if args.absent_member:
                    with phase("absent") as p:
                        await absent_phase(p)
                    await close_gw()
                    return
                with phase("deploy") as p:
                    await deploy_phase(p)
                with phase("control") as p:
                    t0 = time.monotonic()
                    await control_phase(p, args.rounds)
                    await asyncio.sleep(args.lead_ms / 1000 + 1.0)
                    p["skew"] = skew_since(t0, args.rounds)
                    p["heap"] = {
                        d.label: {k: v for k, v in gw_counters(d).items() if k.startswith("heap")}
                        for d in duts
                    }
                with phase("live") as p:
                    before = {d.label: gw_counters(d) for d in duts[1:]}
                    await live_phase(p, args.live_moves)
                    await asyncio.sleep(1.0)
                    after = {d.label: gw_counters(d) for d in duts[1:]}
                    p["live"] = {
                        "sent": args.live_moves,
                        "dispatched": {
                            k: after[k].get("ctl_ok", 0) - before[k].get("ctl_ok", 0) for k in after
                        },
                    }
                if args.drag_seconds > 0:
                    with phase("drag") as p:
                        before = {d.label: gw_counters(d) for d in duts}
                        await drag_phase(p, args.drag_seconds, args.drag_hz)
                        after = {d.label: gw_counters(d) for d in duts}
                        p["gw_counters"] = {"before": before, "after": after}
                        if gw_closed():
                            raise RuntimeError(
                                "the control socket to the gateway closed during the drag"
                            )
                if args.devlog_seconds > 0:
                    with phase("devlog") as p:
                        await devlog_phase(p, args.devlog_seconds, args.drag_hz)
                        if gw_closed():
                            raise RuntimeError("the control socket to the gateway closed")
                if args.commit_seconds > 0:
                    with phase("commits") as p:
                        before = {d.label: gw_counters(d) for d in duts}
                        await commits_phase(p, args.commit_seconds, args.drag_hz, args.commit_every)
                        after = {d.label: gw_counters(d) for d in duts}
                        p["gw_counters"] = {"before": before, "after": after}
                        if gw_closed():
                            raise RuntimeError(
                                "the control socket to the gateway closed during the commits"
                            )
                if args.telemetry:
                    with phase("telemetry") as p:
                        await telemetry_phase(p)
                        if gw_closed():
                            raise RuntimeError("the control socket to the gateway closed")
                with phase("refused") as p:
                    await refused_phase(p)
                    before = {d.label: gw_counters(d) for d in duts[1:]}
                    marks = {d.label: d.mark() for d in duts}
                    ops = {}
                    # The dev console relay (`MESH CTL`) needs a dev mesh's envelope trust. On
                    # this admin mesh a must refuse it outright (`fail ctl op=0`): nothing
                    # reaches a member, so the members' own refusal (gateway::relay_arm, unit
                    # tested) can't be driven from here and the gateway's refusal is the gate.
                    relay_refused: dict[int, bool] = {}
                    for arm, flat in DISALLOWED.items():
                        mk = a.mark()
                        a.send(f"MESH CTL {_enc(flat).hex()}")
                        line = a.wait_raw(r"\[mesh\] (?:ok|fail) ctl op=\d+", 5.0, mk)
                        m_op = re.search(r"op=(\d+)", line)
                        op = int(m_op.group(1)) if m_op else 0
                        relay_refused[arm] = "fail ctl" in line
                        if op:
                            ops[arm] = op
                        await asyncio.sleep(0.8)
                    await asyncio.sleep(2.5)
                    by_arm: dict[int, list[str]] = {arm: [] for arm in ops}
                    for d in duts[1:]:
                        for rf in refusals(d.since(marks[d.label])):
                            if rf["arm"] in by_arm and d.label not in by_arm[rf["arm"]]:
                                by_arm[rf["arm"]].append(d.label)
                    after = {d.label: gw_counters(d) for d in duts[1:]}
                    p["refused"] = {
                        "by_arm": {str(k): v for k, v in by_arm.items()},
                        "ops": ops,
                        "gateway_results": {
                            str(op): gw_results(a.since(marks["a"])).get(op) for op in ops.values()
                        },
                        # A MESH INFO read that timed out ({}) is unknown, not zero: it
                        # read as -5909 "dispatched" after a long drag once.
                        "dispatched": {
                            k: after[k]["ctl_ok"] - before[k]["ctl_ok"]
                            for k in after
                            if "ctl_ok" in after[k]
                            and "ctl_ok" in before.get(k, {})
                            and after[k]["ctl_ok"] != before[k]["ctl_ok"]
                        },
                        "counters_unread": sorted(
                            k
                            for k in after
                            if "ctl_ok" not in after[k] or "ctl_ok" not in before.get(k, {})
                        ),
                        "gateway_refused": p.get("gateway_refused"),
                        "console_relay_refused": relay_refused,
                    }
                await close_gw()

            asyncio.run(main_flow())

            # ---- the same through BLE (the phone's other transport) ------------------------
            if a.ble_mac and not args.skip_ble and not args.absent_member:
                with phase("ble") as p:
                    m0 = a.mark()
                    try:
                        a.wait_raw(r"gateway session closed conn=1", 8.0, start_mark["a"])
                    except TimeoutError:
                        p["wss_session_close_seen"] = False
                    frames = [
                        _enc({"type": "hello", "client": "mesh_gateway_ble", "app_version": "1"}),
                        _enc({"type": "get_mesh"}),
                        _enc(admin_msg("unlock", grant=grant(loop_state["state"]))),
                    ]
                    ops = []
                    for r in range(args.ble_rounds):
                        op = 3000 + r
                        ops.append(op)
                        frames.append(
                            _enc(
                                mesh_send(
                                    {"type": "set_brightness", "brightness": 0.6 if r % 2 else 0.4},
                                    op,
                                    lead_ms=args.lead_ms,
                                    timeout_ms=3000,
                                )
                            )
                        )
                    b64 = ",".join(base64.b64encode(f).decode() for f in frames)
                    t0 = time.monotonic()
                    # The run's own budget starts once the rig's BLE-adapter lock is held;
                    # the wait for it is bounded and reported separately (ble_lock_core).
                    budget = args.ble_rounds * args.round_gap + 180
                    cmd = (
                        f"cd {a.res.tmp} && python3 -u mesh_ble_gateway.py --address {a.ble_mac} "
                        f"--gap-ms {args.round_gap * 1000:.0f} --tail-s 5 --reconnects 2 --preamble 3 "
                        f"--run-timeout-s {budget:.0f} --lock-timeout-s {args.ble_lock_timeout:.0f} "
                        f"--frames-b64 {b64}"
                    )
                    pr = a.res.ssh(
                        cmd, capture=True, timeout=ssh_limit_s(budget, args.ble_lock_timeout)
                    )
                    out = (pr.stdout or "").strip().splitlines()
                    p["stderr_tail"] = (pr.stderr or "")[-800:]
                    res = (
                        json.loads(out[-1])
                        if out and out[-1].startswith("{")
                        else {"ok": False, "error": (pr.stdout or "")[-400:]}
                    )
                    p["ble_ok"] = res.get("ok")
                    p["lock_wait_s"] = res.get("lock_wait_s")
                    p["ble_error"] = res.get("error")
                    p["ble_reconnects"] = res.get("reconnects") or []
                    sent_t = {i: t for i, t in res.get("sent", [])}
                    decoded = []
                    for t, b in res.get("got", []):
                        try:
                            decoded.append((t, _dec(base64.b64decode(b))))
                        except Exception as e:  # noqa: BLE001
                            decoded.append((t, {"type": "undecodable", "error": repr(e)}))
                    state = next(
                        (
                            m.get("state")
                            for _, m in decoded
                            if m.get("type") == "mesh" and m.get("state")
                        ),
                        None,
                    )
                    p["state"] = state
                    results = {}
                    for t, m in decoded:
                        r = m.get("result") if m.get("type") == "mesh" else None
                        if r and int(r.get("opId", 0)) in ops and "complete" in r:
                            results[int(r["opId"])] = (t, r)
                    sends = []
                    for i, op in enumerate(ops):
                        st = sent_t.get(i + 3)  # after hello, get_mesh, unlock
                        rr = results.get(op)
                        sends.append(
                            {
                                "op": op,
                                "result_ms": (
                                    round(rr[0] - st, 1) if rr and st is not None else None
                                ),
                                "members": {
                                    f"{k:04x}": v
                                    for k, v in member_results(rr[1] if rr else None).items()
                                },
                                "all_ok": all_ok(rr[1] if rr else None, n_members),
                            }
                        )
                    p["sends"] = sends
                    p["results"] = {
                        "sent": len(sends),
                        "all_ok": sum(1 for s in sends if s["all_ok"]),
                    }
                    p["e2e_result_ms"] = latency_summary(
                        [s["result_ms"] for s in sends if s["result_ms"] is not None]
                    )
                    p["member_answer_ms"] = latency_summary(
                        [v[2] for s in sends for v in s["members"].values()]
                    )
                    p["skew"] = skew_since(t0, args.ble_rounds)
                    p["session_open"] = any("gateway session open conn=2" in t for t in a.since(m0))
                    p["ble_dropped_lines"] = [t for t in a.since(m0) if "[ble]" in t][-6:]

            with phase("off") as p:
                for d in duts:
                    m = d.mark()
                    d.send("MESH LEAVE")  # erases the persisted membership, then mesh off
                    d.wait_raw(r"\[mesh\] heap after_off", 10.0, m)
                    p.setdefault("heap", {})[d.label] = d.mesh("heap", m, 5.0)

        resets = {d.label: [t for t in d.since(start_mark[d.label]) if is_reset(t)] for d in duts}
        ok, why = verdict(phases, n_members)
        for m in metrics(phases):
            hitl_metrics.emit("mesh_gateway", m.pop("metric"), m.pop("value"), m.pop("unit"), **m)
        if record.get("errors"):
            ok, why = False, why + [f"phase {k} raised {v}" for k, v in record["errors"].items()]
        record.update({"phases": phases, "resets": resets, "verdict": {"pass": ok, "reasons": why}})
        record["elapsed_s"] = round(time.time() - t_start)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = ["# mesh_gateway", "", f"verdict: {'PASS' if ok else 'FAIL'} {why}", ""]
        for name, p in phases.items():
            s = p.get("skew") or {}
            lines.append(
                f"- {name}: skew max {s.get('skew_max_us', '-')} µs median {s.get('skew_median_us', '-')} "
                f"({s.get('measured', 0)}/{s.get('rounds', 0)} rounds); results {p.get('results')}; "
                f"e2e {p.get('e2e_result_ms')}; fps_min {p.get('fps_min')}; resets {p.get('resets')}"
            )
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        if not ok:
            for d in duts:
                _log(f"serial log ({d.label}, {d.res._unit}): {d.log.name}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_gateway"))
    ap.add_argument("--units", nargs="+", default=None, help="2-3 C6 unit names")
    ap.add_argument("--duts", type=int, default=3)
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb", default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTint.fxb")
    )
    ap.add_argument(
        "--fxb-b", default=os.environ.get("MESH_FXB_B_RUNFILE", "_main/pi/hitl/harness/meshHue.fxb")
    )
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument("--grant-ttl-s", type=int, default=12 * 3600)
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--render-seconds", type=float, default=15.0)
    ap.add_argument("--form-timeout", type=float, default=30.0)
    ap.add_argument("--sync-timeout", type=float, default=30.0)
    ap.add_argument("--settle-time", type=float, default=12.0)
    ap.add_argument("--pings", type=int, default=15)
    ap.add_argument("--epoch-ahead-ms", type=float, default=1500.0)
    ap.add_argument("--rounds", type=int, default=24)
    ap.add_argument("--ble-rounds", type=int, default=12)
    ap.add_argument("--live-moves", type=int, default=60)
    ap.add_argument(
        "--drag-seconds",
        type=float,
        default=0.0,
        help="an app-rate whole-mesh slider drag through the gateway for this long (0: off)",
    )
    ap.add_argument("--drag-hz", type=float, default=60.0)
    ap.add_argument(
        "--telemetry",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="the member-telemetry phase (#1424 M4): stall, step, load, reboot on member b",
    )
    ap.add_argument(
        "--devlog-seconds",
        type=float,
        default=0.0,
        help="read a member's device log through the gateway around two drags this long "
        "(without and with reads asked; 0: off; needs device-log firmware, L1 + L3)",
    )
    ap.add_argument(
        "--commit-seconds",
        type=float,
        default=0.0,
        help="ctrldrop C12: a gain drag with interleaved commits of the other deck-A sliders, "
        "then a read-back of every DUT, for this long (0: off; needs --fxb ..meshMix.fxb)",
    )
    ap.add_argument("--commit-every", type=float, default=0.25)
    ap.add_argument(
        "--absent-member",
        action="store_true",
        help="ctrldrop C11: drag while member b updates over the air and member c loses power "
        "(needs the OTA-layout bundle and --ota-pkg: the mesh_gateway_absent target)",
    )
    ap.add_argument(
        "--ota-pkg",
        default=os.environ.get(
            "MESH_OTA_PKG_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_testsigned.ota",
        ),
    )
    ap.add_argument("--absent-lead-s", type=float, default=8.0)
    ap.add_argument("--absent-gap-s", type=float, default=10.0)
    ap.add_argument("--cut-seconds", type=float, default=25.0)
    ap.add_argument("--absent-tail-s", type=float, default=15.0)
    ap.add_argument("--after-load-s", type=float, default=9.0)
    ap.add_argument("--gain-slot", type=int, default=0, help="meshTint's `gain` uniform slot")
    ap.add_argument("--round-gap", type=float, default=1.5)
    ap.add_argument("--lead-ms", type=int, default=300)
    ap.add_argument("--skip-ble", action="store_true")
    ap.add_argument(
        "--ble-lock-timeout",
        type=float,
        default=900.0,
        help="longest wait for the rig's BLE-adapter lock before the ble phase fails",
    )
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=2400.0)
    ap.add_argument("--no-ap-lock", action="store_true")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_gateway")
    )
    args = ap.parse_args()
    if args.units and not 2 <= len(args.units) <= 3:
        ap.error("--units takes 2 or 3 units")
    if args.units:
        args.duts = len(args.units)
    if args.absent_member and args.duts != 3:
        ap.error(
            "--absent-member needs 3 DUTs (a gateway, a member that updates, one that loses power)"
        )
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
