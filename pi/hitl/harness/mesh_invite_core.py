"""Pure logic for the `mesh_invite` HITL (docs/design/mesh-discovery-invite.md §13): parsing
the firmware's `[inv]` and `[mesh] info` lines, the Nearby list, control-RTT statistics and
the gate. No hardware here; unit-tested in //pi/hitl/tests:hitl_test
(test_mesh_invite_core.py).
"""

from __future__ import annotations

import base64
import re
from dataclasses import dataclass, field

_KV = re.compile(r"(\w+)=(\S+)")

# T3 (design §8, §13): the gateway's control link with discovery quiet vs. busy.
GATE_P50_DELTA_MS = 2.0
GATE_P99_DELTA_MS = 10.0


def _kv(line: str) -> dict[str, str]:
    return dict(_KV.findall(line))


def _ints(d: dict[str, str], hex_keys: tuple[str, ...] = ()) -> dict[str, int | str]:
    out: dict[str, int | str] = {}
    for k, v in d.items():
        if k in hex_keys:
            try:
                out[k] = int(v, 16)
            except ValueError:
                out[k] = v
        elif re.fullmatch(r"-?\d+", v):
            out[k] = int(v)
        else:
            out[k] = v
    return out


def inv_stats(lines: list[str]) -> dict[str, int | str]:
    """The newest `[inv] window_ms=... accepted=...` line (MESH INFO), numbers as ints."""
    for t in reversed(lines):
        i = t.find("[inv] window_ms=")
        if i >= 0:
            return _ints(_kv(t[i:]))
    return {}


def mesh_info(lines: list[str]) -> dict[str, int | str]:
    """The newest `[mesh] info id=.. phase=.. mesh_id=..` line: id and mesh_id as ints."""
    for t in reversed(lines):
        i = t.find("[mesh] info id=")
        if i >= 0:
            return _ints(_kv(t[i:]), ("id", "mesh_id"))
    return {}


def stat_delta(before: dict, after: dict, key: str) -> int:
    a, b = after.get(key, 0), before.get(key, 0)
    return (a if isinstance(a, int) else 0) - (b if isinstance(b, int) else 0)


def _b(v) -> bytes:
    if isinstance(v, (bytes, bytearray)):
        return bytes(v)
    if isinstance(v, str) and v:
        return base64.b64decode(v)
    return b""


def nearby_entry(state: dict, node: int) -> dict | None:
    """MeshState.nearby's entry for `node` (flat JSON from proto_wire), with `key_hash` as
    hex and ints filled; None when not listed."""
    for e in state.get("nearby", []) or []:
        if int(e.get("node", 0)) == node:
            kh = _b(e.get("keyHash") or e.get("key_hash"))
            return {
                "node": node,
                "key_hash": kh.hex(),
                "nonce": int(e.get("nonce", 0)),
                "heard_by": int(e.get("heardBy", e.get("heard_by", 0))),
                "rssi": int(e.get("rssi", 0)),
                "via": int(e.get("via", 0)),
                "kind": int(e.get("kind", 0)),
                "invitable": bool(e.get("invitable", False)),
                "busy": bool(e.get("busy", False)),
            }
    return None


def invitable(e: dict | None) -> bool:
    return bool(e) and len(e["key_hash"]) == 16 and e["nonce"] != 0


def percentile(xs: list[float], q: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    k = min(len(s) - 1, max(0, int(round(q / 100.0 * (len(s) - 1)))))
    return s[k]


def t3_summary(blocks: list[dict]) -> dict:
    """One condition of T3 from its interleaved blocks (each `rtt_summary` plus its samples):
    pooled p50/p99, and the median of the blocks' p99. A single TCP retransmission timeout on
    the shared AP (~300 ms, queueing the pings behind it) fills the tail of the block it
    lands in; the median over blocks does not follow one such event, the pooled p99 does."""
    samples = [x for b in blocks for x in b.get("samples", [])]
    s = rtt_summary(samples, sum(b["drops"] for b in blocks), sum(b["busy"] for b in blocks))
    p99s = sorted(b["p99_ms"] for b in blocks if b.get("p99_ms") is not None)
    s["p99_block_median_ms"] = p99s[len(p99s) // 2] if p99s else None
    s["blocks_p99_ms"] = [b.get("p99_ms") for b in blocks]
    s["rto"] = sum(b.get("rto", 0) for b in blocks)
    return s


def _mode(xs: list[int]) -> int | None:
    return max(set(xs), key=xs.count) if xs else None


def near_rtts(records: list[tuple[int, str, int]]) -> dict:
    """A T3 block's round trips timed at the rig (rig_record_relay.py's `R` lines: (t_us,
    dir, len) for the gateway's wss, in arrival order).

    In a block the harness sends nothing but time_sync_pings, one at a time, so the upstream
    records are the pings (all one length; a websockets keepalive, if one lands, has another)
    and each is answered by one pong record (also one length). A ping's rig RTT is from its
    record to the first pong-length record after it: rig -> AP -> lamp -> AP -> rig, with the
    runner's tunnel left out. Returns {samples_ms, at_us (each sample's ping, rig clock: lines
    up with the gateway's console stamps), up_len, down_len, unpaired}."""
    ups = [r for r in records if r[1] == "u"]
    downs = [r for r in records if r[1] == "d"]
    up_len, down_len = _mode([r[2] for r in ups]), _mode([r[2] for r in downs])
    pings = [r[0] for r in ups if r[2] == up_len]
    pongs = [r[0] for r in downs if r[2] == down_len]
    out, at, j, unpaired = [], [], 0, 0
    for k, t in enumerate(pings):
        nxt = pings[k + 1] if k + 1 < len(pings) else None
        while j < len(pongs) and pongs[j] <= t:
            j += 1
        # The answer must come before the next ping: the harness sends one only after the
        # previous pong (or its 2 s timeout, a drop: no sample).
        if j < len(pongs) and (nxt is None or pongs[j] < nxt):
            out.append((pongs[j] - t) / 1000.0)
            at.append(t)
            j += 1
        else:
            unpaired += 1
    return {
        "samples_ms": out,
        "at_us": at,
        "up_len": up_len,
        "down_len": down_len,
        "unpaired": unpaired,
    }


def rtt_summary(samples_ms: list[float], drops: int, busy: int) -> dict:
    return {
        "n": len(samples_ms),
        "p50_ms": round(percentile(samples_ms, 50), 2) if samples_ms else None,
        "p99_ms": round(percentile(samples_ms, 99), 2) if samples_ms else None,
        "max_ms": round(max(samples_ms), 2) if samples_ms else None,
        "drops": drops,
        "busy": busy,
    }


@dataclass
class Gate:
    reasons: list[str] = field(default_factory=list)

    def need(self, cond: bool, why: str) -> None:
        if not cond:
            self.reasons.append(why)


def verdict(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """The gate (design §13: T1b, T2, T3; T1/T4/T5/T6 need the BLE link leg)."""
    g = Gate()
    for k, v in errors.items():
        g.reasons.append(f"phase {k} raised {v}")
    for d, r in resets.items():
        g.need(not r, f"{d} reset: {r[:2]}")
    f = phases.get("form", {})
    g.need(bool(f.get("formed")), "a and b did not form the mesh")
    n = phases.get("nearby", {})
    g.need(bool(n.get("listed")), "c never appeared in the gateway's Nearby list")
    g.need(bool(n.get("invitable")), "c's Nearby entry has no key hash / nonce / invitable flag")
    i = phases.get("invite", {})
    g.need(i.get("error") == "MESH_ADMIN_OK", f"invite refused by the gateway: {i.get('error')}")
    g.need(bool(i.get("joined")), "c did not join after the invite")
    g.need(i.get("c_mesh_id") == i.get("mesh_id"), "c joined another mesh")
    g.need(int(i.get("accepted", 0)) >= 1, "c's [inv] accepted did not count the invite")
    g.need(int(i.get("delivered", 0)) >= 1, "no member counted a delivery")
    c = phases.get("control", {})
    g.need(
        c.get("ok", 0) == c.get("sent", -1) and c.get("sent", 0) > 0,
        f"control to c: {c.get('ok')}/{c.get('sent')}",
    )
    t2 = phases.get("foreign", {})
    g.need(int(t2.get("foreign", 0)) >= 1, "c did not count the foreign mesh's invite as foreign")
    g.need(bool(t2.get("stayed")), "a foreign mesh's invite moved c")
    h = phases.get("held", {})
    g.need(
        int(h.get("held", 0)) >= 1,
        "outside its pairing window c did not hold the invite for confirmation",
    )
    g.need(not h.get("joined_unconfirmed"), "c joined without confirmation outside its window")
    g.need(bool(h.get("joined_confirmed")), "the confirmation did not let the held invite in")
    if "touch_toggled" in h:
        g.need(not h["touch_toggled"], "the confirming touch also toggled the lamp")
    t3 = phases.get("t3", {})
    q, b = t3.get("quiet", {}), t3.get("busy", {})
    if q.get("p50_ms") is None or b.get("p50_ms") is None:
        g.reasons.append("T3 measured nothing")
    else:
        g.need(
            b["p50_ms"] - q["p50_ms"] <= GATE_P50_DELTA_MS,
            f"T3 p50 {q['p50_ms']} -> {b['p50_ms']} ms",
        )
        qm, bm = q.get("p99_block_median_ms"), b.get("p99_block_median_ms")
        g.need(
            qm is not None and bm is not None and bm - qm <= GATE_P99_DELTA_MS,
            f"T3 p99 (median of blocks) {qm} -> {bm} ms (blocks {q.get('blocks_p99_ms')} -> "
            f"{b.get('blocks_p99_ms')}, gateway RTOs {q.get('rto')} -> {b.get('rto')})",
        )
        g.need(
            b["drops"] == 0 and q["drops"] == 0, f"T3 drops quiet={q['drops']} busy={b['drops']}"
        )
        g.need(b["busy"] == 0, f"T3 BUSY replies: {b['busy']}")
        # The conditions are timed at the rig (rig_record_relay.py); every ping the runner
        # got an answer to must have its rig stamps too, or the rig numbers are not the same
        # pings.
        tun = t3.get("tunnel") or {}
        for cond, s in (("quiet", q), ("busy", b)):
            want = (tun.get(cond) or {}).get("n")
            if want is not None:
                g.need(
                    s.get("n", 0) >= want - 2,
                    f"T3 {cond}: rig stamps for {s.get('n', 0)} of the {want} answered pings",
                )
    return not g.reasons, g.reasons


# The BLE leg (design §13 T1/T4/T5/T6): c hears the mesh only over Bluetooth (`MESH AIR off`).
VIA_BLE = 2
GATE_BLE_SKEW_US = 5_000
# Owner: effect sends are fast, and control never loses to mesh traffic. An effect shared
# through the gateway reaches the Bluetooth-only member within this (s after the share).
GATE_BLE_EFFECT_S = 2.0
_DROPS = re.compile(r"drops=(\d+)/(\d+)/(\d+)")


def ble_drops(line: str) -> tuple[int, int, int] | None:
    """A `[ble]` MESH INFO line's frames dropped per class: (time, control, bulk)."""
    m = _DROPS.search(line or "")
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None


def drops_delta(before: str, after: str) -> tuple[int, int, int] | None:
    """Drops per class between two `[ble]` lines of one boot (None if either lacks them)."""
    b, a = ble_drops(before), ble_drops(after)
    if b is None or a is None:
        return None
    return tuple(max(0, x - y) for x, y in zip(a, b))  # type: ignore[return-value]


def ble_links(state: dict, node: int) -> list[int]:
    """The members whose topology reports a Bluetooth link to `node` (MeshState.members[]
    .neighbours[].ble), and `node`'s own Bluetooth neighbours."""
    out = []
    for m in state.get("members", []) or []:
        me = int(m.get("node", 0))
        for n in m.get("neighbours", []) or []:
            if not n.get("ble"):
                continue
            peer = int(n.get("node", 0))
            if peer == node:
                out.append(me)
            elif me == node:
                out.append(peer)
    return sorted(set(out))


def verdict_ble(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """The BLE run's gate: T1 (listed and invited over BLE, joined), T6 (delivered over the
    link by the member that hears it, b, not the gateway), T4 (control 8/8, topology shows the BLE leg), the effect (the
    BLE member applies a shared effect within GATE_BLE_EFFECT_S; control sent meanwhile
    all reaches it; no time or control frame dropped on the link), T5 (mesh-time agreement
    c vs a within GATE_BLE_SKEW_US)."""
    g = Gate()
    for k, v in errors.items():
        g.reasons.append(f"phase {k} raised {v}")
    for d, r in resets.items():
        g.need(not r, f"{d} reset: {r[:2]}")
    g.need(bool(phases.get("form", {}).get("formed")), "a and b did not form the mesh")
    n = phases.get("nearby", {})
    g.need(bool(n.get("listed")), "T1: c never appeared in the gateway's Nearby list")
    e = n.get("entry") or {}
    g.need(e.get("via") == VIA_BLE, f"T1: c listed via {e.get('via')}, not Bluetooth")
    g.need(invitable(e), "T1: c's entry has no key hash / nonce (the discovery link)")
    i = phases.get("invite", {})
    g.need(i.get("error") == "MESH_ADMIN_OK", f"invite refused by the gateway: {i.get('error')}")
    g.need(bool(i.get("joined")), "T1: c did not join after the invite")
    g.need(i.get("c_mesh_id") == i.get("mesh_id"), "c joined another mesh")
    by = i.get("delivered_by", {})
    g.need(int(by.get("b", 0)) >= 1, f"T6: b did not deliver the invite (delivered_by {by})")
    g.need(int(by.get("a", 0)) == 0, "T6: the gateway delivered it (it cannot hear c)")
    # Who lists c: the strongest reporter (b, or the gateway when it hears c's beacon
    # itself, as on a one-rack bench); never a lamp outside the mesh.
    g.need(
        i.get("heard_by") in (i.get("a_id"), i.get("b_id")),
        f"T6: heard_by {i.get('heard_by')}, not a or b",
    )
    c = phases.get("control", {})
    g.need(
        c.get("ok", 0) == c.get("sent", -1) and c.get("sent", 0) > 0,
        f"T4: control to c: {c.get('ok')}/{c.get('sent')}",
    )
    t = phases.get("topology", {})
    g.need(bool(t.get("c_ble_links")), "T4: the topology shows no Bluetooth link to c")
    fx = phases.get("effect", {})
    g.need(
        fx.get("c_applied_s") is not None, "effect: the BLE member never applied the shared effect"
    )
    if fx.get("c_applied_s") is not None:
        g.need(
            fx["c_applied_s"] <= GATE_BLE_EFFECT_S,
            f"effect: the BLE member applied it {fx['c_applied_s']} s after the share > {GATE_BLE_EFFECT_S}",
        )
    g.need(
        fx.get("ctl_ok", 0) == fx.get("ctl_sent", -1) and fx.get("ctl_sent", 0) > 0,
        f"effect: control during the effect reached c {fx.get('ctl_ok')}/{fx.get('ctl_sent')}",
    )
    for x in ("b", "c"):
        d = (fx.get("drops") or {}).get(x)
        g.need(d is not None, f"effect: no [ble] drop counters from {x}")
        if d is not None:
            g.need(
                d[0] == 0 and d[1] == 0, f"effect: {x} dropped time/control frames on the link {d}"
            )
    ts = phases.get("time", {}).get("agree", {})
    c_ag = ts.get("c") or {}
    if not ts.get("beacons"):
        g.reasons.append("T5: no common AP beacons to compare c's mesh time against a's")
    else:
        g.need(
            c_ag.get("p95_abs_us", 1e9) <= GATE_BLE_SKEW_US,
            f"T5: c vs a mesh time p95 {c_ag.get('p95_abs_us')} us > {GATE_BLE_SKEW_US}",
        )
    return not g.reasons, g.reasons


# The firmware console takes lines of at most 127 characters; an invite frame is ~150
# bytes, so `MESH FORGE INV+` parts go first and `MESH FORGE INV` with the last one forges it.
FORGE_PART_HEX = 96


def forge_parts(frame_hex: str) -> list[str]:
    """The console lines that forge invite `frame_hex` on a dev image."""
    parts = [frame_hex[i : i + FORGE_PART_HEX] for i in range(0, len(frame_hex), FORGE_PART_HEX)]
    return [f"MESH FORGE INV+ {p}" for p in parts[:-1]] + [f"MESH FORGE INV {parts[-1]}"]


# ---- mesh-only members (design §18, `--camp`) ------------------------------------------
# The firmware's camp lines: the transport's (`[wifi] mesh-only: camping on ch 6 ...`) and
# the mesh's (`[mesh] camp: on ch 6`, `[mesh] camp: home ch 6 (found by sweep; ...)`).
CAMP_RE = re.compile(r"\[wifi\] mesh-only: camping on ch (\d+)|\[mesh\] camp: (?:on|home) ch (\d+)")
# An association or a lease: a camped member never has either.
_JOINED_AP = re.compile(r"auth ok -> assoc|assoc status=|DHCP LEASE ACQUIRED|DHCP reply: type=5")


def camp_channel(lines: list[str]) -> int | None:
    """The channel the first camp line names."""
    for t in lines:
        if m := CAMP_RE.search(t):
            return int(m.group(1) or m.group(2))
    return None


def camp_home(line: str | None) -> int | None:
    """`[mesh] camp: home ch 6 (...)` -> 6."""
    m = re.search(r"\[mesh\] camp: home ch (\d+)", line or "")
    return int(m.group(1)) if m else None


def joined_ap(line: str) -> bool:
    return bool(_JOINED_AP.search(line))


def verdict_camp(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """Mesh-only members (design §18): c, invited, camps on the mesh channel with no AP,
    takes relayed control, comes back camped after a reboot, and sweeps back to the mesh."""
    g = Gate()
    for k, v in errors.items():
        g.reasons.append(f"phase {k} raised {v}")
    for d, r in resets.items():
        g.need(not r, f"{d} reset: {r[:2]}")
    g.need(bool(phases.get("form", {}).get("formed")), "a and b did not form the mesh")
    i = phases.get("invite", {})
    g.need(bool(i.get("joined")), "c did not join after the invite")
    cp = phases.get("camp", {})
    g.need(bool(cp.get("camp_lines")), "c never camped after its invite")
    g.need(
        cp.get("camp_ch") == cp.get("mesh_ch"),
        f"c camped on ch {cp.get('camp_ch')}, the mesh is on {cp.get('mesh_ch')}",
    )
    g.need(not cp.get("joins_after"), f"camped c joined the AP: {cp.get('joins_after')}")
    for name in ("control", "control_reboot", "control_sweep"):
        c = phases.get(name, {})
        g.need(
            c.get("ok", 0) == c.get("sent", -1) and c.get("sent", 0) > 0,
            f"{name} to camped c: {c.get('ok')}/{c.get('sent')}",
        )
    r = phases.get("reboot", {})
    g.need(bool(r.get("rebooted")), "c did not reboot")
    g.need(bool(r.get("back_member")), "c did not come back camped in its mesh after a reboot")
    g.need(
        not r.get("joins_after"), f"c joined the saved AP after its reboot: {r.get('joins_after')}"
    )
    s = phases.get("sweep", {})
    g.need(s.get("found_ch") == s.get("mesh_ch"), f"the sweep found ch {s.get('found_ch')}")
    g.need(not s.get("joins_after"), f"c joined the AP while sweeping: {s.get('joins_after')}")
    return not g.reasons, g.reasons


def verdict_member_ota(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """A camped member updated over the mesh (design §19.5): it installs and comes back a
    camped member, while the phone's link to the gateway held 60 Hz with no drop or BUSY.
    c's own restarts (into the loader, into the new app) are part of the update."""
    g = Gate()
    for k, v in errors.items():
        g.reasons.append(f"phase {k} raised {v}")
    for d in ("a", "b"):
        r = resets.get(d, [])
        g.need(not r, f"{d} reset: {r[:2]}")
    g.need(bool(phases.get("form", {}).get("formed")), "a and b did not form the mesh")
    g.need(bool(phases.get("invite", {}).get("joined")), "c did not join after the invite")
    cp = phases.get("camp", {})
    g.need(bool(cp.get("camp_lines")), "c never camped after its invite")
    o = phases.get("member_ota", {})
    g.need(o.get("handoff_error") == "MESH_ADMIN_OK", f"handoff refused: {o.get('handoff_error')}")
    g.need(o.get("finish") == "STATE_INSTALLED", f"the loader did not install: {o.get('finish')}")
    g.need(bool(o.get("healthy")), "the new app never marked itself healthy")
    g.need(bool(o.get("back_member")), "c did not come back a member")
    g.need(bool(o.get("camped_after")), "c did not camp after the update")
    g.need(
        not o.get("joins_after"),
        f"c joined the AP during or after the update: {o.get('joins_after')}",
    )
    ctl = o.get("control", {})
    g.need(ctl.get("drops", 1) == 0, f"control drops during the update: {ctl.get('drops')}")
    g.need(ctl.get("busy", 1) == 0, f"BUSY replies during the update: {ctl.get('busy')}")
    g.need(
        ctl.get("relayed_ok", 0) == ctl.get("relayed_sent", -1) and ctl.get("relayed_sent", 0) > 0,
        f"relayed control to b during the update: {ctl.get('relayed_ok')}/{ctl.get('relayed_sent')}",
    )
    for name in ("control", "control_after"):
        c = phases.get(name, {})
        g.need(
            c.get("ok", 0) == c.get("sent", -1) and c.get("sent", 0) > 0,
            f"{name} to c: {c.get('ok')}/{c.get('sent')}",
        )
    return not g.reasons, g.reasons


def verdict_member_ota_multihop(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """A member the gateway can't hear, updated through a relay member (design §19.7, D-921):
    everything [`verdict_member_ota`] asks, and the update went through b, not a direct
    proxy (a and c deaf to each other)."""
    _, why = verdict_member_ota(phases, resets, errors)
    g = Gate()
    g.reasons = list(why)
    g.need(bool(phases.get("deaf", {}).get("deaf")), "a and c were never made deaf to each other")
    o = phases.get("member_ota", {})
    g.need(bool(o.get("relay_line")), "the gateway did not pick a relay (direct proxy or none)")
    g.need(bool(o.get("relay_ready")), "the relay never armed for c")
    return not g.reasons, g.reasons
