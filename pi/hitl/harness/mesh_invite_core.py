"""Pure logic for the `mesh_invite` HITL (docs/design/mesh-discovery-invite.md §13): parsing
the firmware's `[inv]` and `[mesh] info` lines, the Nearby list, control-RTT statistics and
the gate. No hardware here; unit-tested in //pi/hitl/tests:hitl_test
(test_mesh_invite_core.py).
"""

from __future__ import annotations

import asyncio
import base64
import re
import time
from dataclasses import dataclass, field

_KV = re.compile(r"(\w+)=(\S+)")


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


# The gateway fills its Nearby list for 60 s after an ask (nearby.rs ASK_TTL_US); the app asks
# again every 30 s (meshSection.ts WATCH_MS).
WATCH_EVERY_S = 30.0


async def listed(
    state, watch, node: int, timeout: float, via: int | None = None, now=time.monotonic, sleep=None
) -> tuple[dict | None, float | None, dict]:
    """Wait until the gateway lists `node` with its key (`via`: heard that way). Keeps the list
    open as the app does, and the last entry that had the key: a list that ran empty says
    nothing about the lamp. Returns (entry, seconds if it was listed as asked, last state)."""
    sleep = sleep or asyncio.sleep
    t0 = asked = now()
    await watch()
    best, e, s = None, None, {}
    while now() - t0 < timeout:
        if now() - asked >= WATCH_EVERY_S:
            asked = now()
            await watch()
        s = await state()
        e = nearby_entry(s, node)
        if invitable(e):
            best = e
            if via is None or e["via"] == via:
                return e, round(now() - t0, 1), s
        await sleep(2.0)
    return best or e, None, s


# A lamp heard on Wi-Fi this recently is invited over Wi-Fi (invite.rs WIFI_REACH_US, 15 s).
WIFI_REACH_S = 15.0
# Three links to deliver an invite, 20 s apart (ble_leg.rs DELIVER_LINKS, DELIVER_RETRY_US).
HELD_WAIT_S = 65.0
# How long c, back on the air with the invite held, must stay out before the touch.
UNTOUCHED_S = 8.0


async def touch_phase(p: dict, c, now=time.monotonic, sleep=None) -> None:
    """The invite outside the pairing window, over a Bluetooth link, held until the touch.
    `c`: the lamp and what the test does to it (hitl_mesh_invite.py TouchLamp; the unit test's
    stand-in). Everything the verdict needs goes into `p`."""
    sleep = sleep or asyncio.sleep
    c.leave()
    # Out of the mesh the lamp's mesh is off, and there `MESH AIR off` is refused: on first.
    p["air_off"] = c.bluetooth_only()
    c.close_window()
    # A hello may have gone out before the air was off: until that is forgotten, a member would
    # still invite over Wi-Fi.
    await sleep(WIFI_REACH_S + 5.0)
    await c.invite(p)
    t0 = now()
    while now() - t0 < HELD_WAIT_S:
        p.update(c.look())  # held, member, air, ble_taken
        if p["held"]:
            break
        await sleep(1.0)
    p["air_at_held"] = p["air"]
    p["links"] = c.links()
    c.air_on()  # it joins on the mesh's channel
    t0, p["joined_untouched"] = now(), False
    while now() - t0 < UNTOUCHED_S:
        p["joined_untouched"] = p["joined_untouched"] or c.look()["member"]
        await sleep(1.0)
    c.confirm()
    t0, p["joined"] = now(), False
    while not p["joined"] and now() - t0 < c.join_timeout:
        p["joined"] = c.look()["member"]
        await sleep(0.5)
    p["join_s"] = round(now() - t0, 1)


def put_back(cmd) -> list[str]:
    """Undo what a try switched on a lamp, wherever it broke off: each command on its own, for one
    is refused while the mesh is off. Leaving ends the mesh, and its next start begins with the air,
    the IP leg and the pairing window as shipped. Returns what was not taken."""
    bad = []
    for line, secs in (
        ("MESH AIR on", 5.0),
        ("MESH IP on", 5.0),
        ("MESH SCAN auto", 5.0),
        ("MESH LEAVE", 6.0),
    ):
        try:
            cmd(line, "ok", secs)
        except Exception as e:  # noqa: BLE001
            bad.append(f"{line}: {e!r}")
    return bad


def touch_problems(t: dict, own: set[str]) -> list[str]:
    """What is missing for: c got the invite over a Bluetooth link from one of the test's lamps,
    held it until it was touched, and joined only then."""
    out = []
    if not t.get("air_off"):
        out.append("touch: c's Wi-Fi was not off after it left")
    if not [x for x in t.get("links") or [] if x["peer"] in own]:
        out.append("touch: c had no Bluetooth link with the test's lamps after it left")
    if not t.get("held"):
        out.append("touch: c did not hold the invite")
    elif t.get("air_at_held") != 0 or not t.get("ble_taken"):
        out.append("touch: the invite did not come over the Bluetooth link")
    if "joined_untouched" not in t:
        out.append("touch: the wait before the touch was not reached")
    elif t["joined_untouched"]:
        out.append("touch: c joined before it was touched")
    if not t.get("joined"):
        out.append("touch: c did not join once touched")
    return out


def ble_stats(lines: list[str]) -> dict[str, int | str]:
    """The newest `[ble] on=.. air=.. taken=..` line (MESH INFO)."""
    for t in reversed(lines):
        i = t.find("[ble] on=")
        if i >= 0:
            return _ints(_kv(t[i:]))
    return {}


def percentile(xs: list[float], q: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    k = min(len(s) - 1, max(0, int(round(q / 100.0 * (len(s) - 1)))))
    return s[k]


# ---- T3 gate v2: paired windows ---------------------------------------------------------
# The control link (time_sync_ping, rig-timed) in alternating quiet/busy windows of W pings,
# window i of quiet paired with window i of busy (adjacent in time, so slow drift of the
# shared AP cancels). Approved desk 2026-12-27; limits section in the PR / design §13.
V2_PINGS = 3000  # per condition
V2_W = 100  # pings per window: 30 pairs
V2_CAP = 2  # late pings counted per window (a burst counts at most this)
V2_ALPHA = 0.01  # one-sided, for the late and shift tests
V2_LATE_MS = 20.0  # late: over the run's quiet median + this
V2_SHIFT_MS = 1.5  # shift: median over pairs of (busy - quiet window median) above this
V2_STALL_MS = 250.0  # a stall: a ping over the quiet median + this
V2_STALL_MIN = 3  # stall: >= this many busy windows with one, and >= quiet's + this
V2_EXCL_S = 0.3  # pings within this of a gateway uplink write (>= 20 ms) are left out
V2_EXCL_WRITE_MS = 20
_SLOW_WS = re.compile(r"\[loop\] slow ws \d+ ms: .* write (\d+)")


def signflip_p(d: list[int]) -> float:
    """One-sided exact sign-flip p: P(sum >= observed) with each nonzero |d| signed at random."""
    obs = sum(d)
    if obs <= 0:
        return 1.0
    dist = {0: 1}
    nz = [abs(x) for x in d if x]
    for v in nz:
        nd: dict[int, int] = {}
        for s, c in dist.items():
            nd[s + v] = nd.get(s + v, 0) + c
            nd[s - v] = nd.get(s - v, 0) + c
        dist = nd
    return sum(c for s, c in dist.items() if s >= obs) / 2 ** len(nz)


def sign_p(pos: int, n: int) -> float:
    """One-sided sign test: P(>= pos of n positive) at p = 1/2."""
    from math import comb

    return sum(comb(n, k) for k in range(pos, n + 1)) / 2**n if n else 1.0


def uplink_writes(stamped: list[tuple[int, str]]) -> list[int]:
    """Rig-clock µs of the gateway's uplink writes of >= V2_EXCL_WRITE_MS (`[loop] slow ws ...
    write <ms>`): the AP's other traffic, not discovery's. Sorted."""
    return sorted(
        us for us, t in stamped if (m := _SLOW_WS.search(t)) and int(m.group(1)) >= V2_EXCL_WRITE_MS
    )


def near_write(at_us: int, writes: list[int]) -> bool:
    import bisect

    i = bisect.bisect_left(writes, at_us - int(V2_EXCL_S * 1e6))
    return i < len(writes) and writes[i] <= at_us + int(V2_EXCL_S * 1e6)


def _median(xs: list[float]) -> float:
    s = sorted(xs)
    n = len(s)
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2


def t3_v2(quiet: list[list[float]], busy: list[list[float]]) -> dict:
    """The paired-window gate over quiet[i] / busy[i] (each a window's rig RTTs, ms, uplink
    pings already left out). Returns the figures and `fail`: None, "late", "shift" or "stall"
    (the first that trips, in that order)."""
    pairs = [(q, b) for q, b in zip(quiet, busy) if q and b]
    out: dict = {"pairs": len(pairs), "fail": None}
    if not pairs:
        out["fail"] = "no pairs"
        return out
    qmed = _median([x for q, _ in pairs for x in q])
    thr, sthr = qmed + V2_LATE_MS, qmed + V2_STALL_MS
    d = [
        min(sum(x > thr for x in b), V2_CAP) - min(sum(x > thr for x in q), V2_CAP)
        for q, b in pairs
    ]
    md = [_median(b) - _median(q) for q, b in pairs]
    pos, nz = sum(x > 0 for x in md), sum(x != 0 for x in md)
    sb = sum(any(x > sthr for x in b) for _, b in pairs)
    sq = sum(any(x > sthr for x in q) for q, _ in pairs)
    out.update(
        {
            "quiet_median_ms": round(qmed, 2),
            "late_quiet": sum(min(sum(x > thr for x in q), V2_CAP) for q, _ in pairs),
            "late_busy": sum(min(sum(x > thr for x in b), V2_CAP) for _, b in pairs),
            "p_late": round(signflip_p(d), 5),
            "shift_ms": round(_median(md), 2),
            "p_shift": round(sign_p(pos, nz), 5),
            "stall_windows": [sq, sb],
        }
    )
    if out["p_late"] < V2_ALPHA:
        out["fail"] = "late"
    elif out["shift_ms"] > V2_SHIFT_MS and out["p_shift"] < V2_ALPHA:
        out["fail"] = "shift"
    elif sb >= V2_STALL_MIN and sb >= sq + V2_STALL_MIN:
        out["fail"] = "stall"
    return out


# ---- the daily pooled check ---------------------------------------------------------------
# One run's T3 cannot see a small worsening ("nothing large; up to about 0.75 points not ruled
# out"). The daily check pools every main and merge-train mesh_invite attempt of the day per
# rig: late pings (over each run's own quiet median + V2_LATE_MS) busy vs quiet, one-sided
# Fisher exact test at POOL_ALPHA. It alerts on the dashboard; it blocks no merge.
POOL_ALPHA = 0.001


def run_late_counts(quiet: list[list[float]], busy: list[list[float]]) -> tuple[int, int, int, int]:
    """(late quiet, pings quiet, late busy, pings busy) of one run, by its own quiet median."""
    pairs = [(q, b) for q, b in zip(quiet, busy) if q and b]
    if not pairs:
        return (0, 0, 0, 0)
    thr = _median([x for q, _ in pairs for x in q]) + V2_LATE_MS
    qs = [x for q, _ in pairs for x in q]
    bs = [x for _, b in pairs for x in b]
    return (sum(x > thr for x in qs), len(qs), sum(x > thr for x in bs), len(bs))


def fisher_greater(a: int, n1: int, c: int, n2: int) -> float:
    """One-sided Fisher exact p that busy's late share (c of n2) exceeds quiet's (a of n1):
    P(X >= c) for X hypergeometric(total n1+n2, successes a+c, draws n2). Log-space."""
    from math import exp, lgamma

    def lc(n: int, k: int) -> float:
        return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1)

    tot, k = n1 + n2, a + c
    den = lc(tot, n2)
    return min(
        1.0,
        sum(exp(lc(k, x) + lc(tot - k, n2 - x) - den) for x in range(c, min(k, n2) + 1)),
    )


def pooled_check(runs: list[tuple[int, int, int, int]]) -> dict:
    """The day's pool of run_late_counts for one rig."""
    a = sum(r[0] for r in runs)
    n1 = sum(r[1] for r in runs)
    c = sum(r[2] for r in runs)
    n2 = sum(r[3] for r in runs)
    out = {"runs": len(runs), "late_quiet": [a, n1], "late_busy": [c, n2], "fail": None}
    if not n1 or not n2:
        out["fail"] = "no pings"
        return out
    out["late_pct"] = [round(100 * a / n1, 3), round(100 * c / n2, 3)]
    out["p"] = fisher_greater(a, n1, c, n2)
    if out["p"] < POOL_ALPHA:
        out["fail"] = "late"
    return out


def split_windows(
    samples: list[float],
    at_us: list[int],
    idx: list[int],
    sent: list[tuple[str, int]],
    writes: list[int],
) -> tuple[list[list[float]], list[list[float]], int]:
    """Assign each rig-timed sample (its ping's index `idx` in send order) to its window:
    `sent` is [(cond, pings sent in that window)] in order. Pings near an uplink write are
    left out. Returns (quiet windows, busy windows, how many left out)."""
    bounds, k = [], 0
    for cond, n in sent:
        bounds.append((cond, k, k + n))
        k += n
    win: list[list[float]] = [[] for _ in bounds]
    left = 0
    j = 0
    for x, t, i in sorted(zip(samples, at_us, idx), key=lambda z: z[2]):
        while j < len(bounds) and i >= bounds[j][2]:
            j += 1
        if j >= len(bounds):
            break
        if near_write(t, writes):
            left += 1
            continue
        win[j].append(x)
    q = [w for (c, _, _), w in zip(bounds, win) if c == "quiet"]
    b = [w for (c, _, _), w in zip(bounds, win) if c == "busy"]
    return q, b, left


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
    out, at, idx, j, unpaired = [], [], [], 0, 0
    for k, t in enumerate(pings):
        nxt = pings[k + 1] if k + 1 < len(pings) else None
        while j < len(pongs) and pongs[j] <= t:
            j += 1
        # The answer must come before the next ping: the harness sends one only after the
        # previous pong (or its 2 s timeout, a drop: no sample).
        if j < len(pongs) and (nxt is None or pongs[j] < nxt):
            out.append((pongs[j] - t) / 1000.0)
            at.append(t)
            idx.append(k)
            j += 1
        else:
            unpaired += 1
    return {
        "samples_ms": out,
        "at_us": at,
        "idx": idx,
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
    g.need(
        i.get("stale_error") == "MESH_ADMIN_STALE_NONCE",
        f"an invite with an old nonce was not refused as one: {i.get('stale_error')}",
    )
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
    q, b, v2 = t3.get("quiet", {}), t3.get("busy", {}), t3.get("v2") or {}
    if not v2 or not v2.get("pairs"):
        g.reasons.append("T3 measured nothing")
    else:
        # Gate v2 (t3_v2): paired windows; late / shift / stall, in that order.
        g.need(
            v2.get("fail") is None,
            f"T3 {v2.get('fail')}: late {v2.get('late_quiet')} -> {v2.get('late_busy')} "
            f"(p={v2.get('p_late')}), shift {v2.get('shift_ms')} ms (p={v2.get('p_shift')}), "
            f"stall windows {v2.get('stall_windows')} over {v2.get('pairs')} pairs, "
            f"quiet median {v2.get('quiet_median_ms')} ms, gateway RTOs {v2.get('rto')}",
        )
        g.need(
            b.get("drops", 0) == 0 and q.get("drops", 0) == 0,
            f"T3 drops quiet={q.get('drops')} busy={b.get('drops')}",
        )
        g.need(b.get("busy", 0) == 0, f"T3 BUSY replies: {b.get('busy')}")
        # Every ping the runner got an answer to must have its rig stamps too, or the rig
        # numbers are not the same pings.
        want = v2.get("pings_sent", 0) - q.get("drops", 0) - b.get("drops", 0)
        g.need(
            v2.get("rig_samples", 0) >= want - 4,
            f"T3: rig stamps for {v2.get('rig_samples')} of the {want} answered pings",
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


# splanc_mesh::ble_leg::SHORT_LINK_US, and what the console and the disconnect may add.
SHORT_LINK_S = 20.0
SHORT_SLACK_S = 2.5


def verdict_short(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """The links as shipped: c listed and invited over Bluetooth, joined, every link between
    lamps down within SHORT_LINK_S, none later, then control 8/8 (over Wi-Fi: there is no link).
    A link to a lamp that is not part of the test (`own`: the test's boards) has the same time
    limit, but it is no proof of the invite's link and may come later: lamps of other tests are
    in Bluetooth range, and a look at one that has just started is normal. Then the touch
    phase (touch_problems)."""
    g = Gate()
    for k, v in errors.items():
        g.reasons.append(f"phase {k} raised {v}")
    for d, r in resets.items():
        g.need(not r, f"{d} reset: {r[:2]}")
    g.need(bool(phases.get("form", {}).get("formed")), "a and b did not form the mesh")
    e = phases.get("nearby", {}).get("entry") or {}
    g.need(e.get("via") == VIA_BLE, f"c listed via {e.get('via')}, not Bluetooth")
    g.need(invitable(e), "c's entry has no key hash / nonce (the link that reads them)")
    i = phases.get("invite", {})
    g.need(i.get("error") == "MESH_ADMIN_OK", f"invite refused by the gateway: {i.get('error')}")
    g.need(bool(i.get("joined")), "c did not join after the invite")
    g.need(i.get("c_mesh_id") == i.get("mesh_id"), "c joined another mesh")
    s = phases.get("short", {})
    links = s.get("links") or {}
    own = set(s.get("own") or [])
    now = s.get("now") or {}
    g.need(
        any(x["peer"] in own for spans in links.values() for x in spans),
        "no link between the test's lamps seen: the invite went another way",
    )
    for d, spans in links.items():
        for x in spans:
            if x["down"] is None and x["peer"] in own:
                g.reasons.append(f"{d}: a link to {x['peer']} is still up")
                continue
            held = (now.get(d, float("inf")) if x["down"] is None else x["down"]) - x["up"]
            if held > SHORT_LINK_S + SHORT_SLACK_S:
                g.reasons.append(f"{d}: a link to {x['peer']} lasted {held:.1f} s")
    later = {d: n for d, v in (s.get("later") or {}).items() if (n := [x for x in v if x in own])}
    g.need(not later, f"links made after the invite: {later}")
    c = phases.get("control", {})
    g.need(
        c.get("ok", 0) == c.get("sent", -1) and c.get("sent", 0) > 0,
        f"control to c: {c.get('ok')}/{c.get('sent')}",
    )
    g.reasons += touch_problems(phases.get("touch", {}), own)
    return not g.reasons, g.reasons


def verdict_ble(
    phases: dict, resets: dict[str, list[str]], errors: dict[str, str]
) -> tuple[bool, list[str]]:
    """The BLE run's gate: T1 (listed and invited over BLE, joined), T6 (delivered over the
    link by the member that hears it, b, not the gateway), T4 (control 8/8, topology shows the BLE leg), the effect (the
    BLE member applies a shared effect within GATE_BLE_EFFECT_S; control sent meanwhile
    all reaches it; no time or control frame dropped on the link), T5 (mesh-time agreement
    c vs a within GATE_BLE_SKEW_US; a c that camps has no AP beacons to compare: synced)."""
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
    g.need(
        i.get("stale_error") == "MESH_ADMIN_STALE_NONCE",
        f"an invite with an old nonce was not refused as one: {i.get('stale_error')}",
    )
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
    tm = phases.get("time", {})
    ts = tm.get("agree", {})
    c_ag = ts.get("c") or {}
    if not ts.get("beacons") and tm.get("c_camps"):
        # Nothing to measure against: an invited lamp has left the AP (design §18), so it logs
        # no beacon of it. Here: c is on mesh time, and with b, its only path. That says
        # nothing about how accurate it is; no test measures that yet (comparing both lamps'
        # `[mt] st` lines on the rig's clock would).
        rep = tm.get("c_time") or {}
        g.need(
            (rep.get("time") or {}).get("st") == "synced"
            and any(p.get("st") == "synced" for p in rep.get("peers") or []),
            "T5: c is not on b's mesh time",
        )
    elif not ts.get("beacons"):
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
