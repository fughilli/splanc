"""Pure analysis for `mesh_gateway` (mesh M5, docs/design/mesh.md §8): a client on one DUT (the
gateway) changes effect, sliders and brightness on every DUT through the mesh.

- **Apply skew** uses M4's reference (mesh_apply_at_skew_core): every member logs, once per
  AP-TSF second, the AP beacon's TSF against its own clock, and `[mt] apply us=` at the
  start of the frame that applied a scheduled change. Each apply maps onto the AP's TSF
  through that member's own (rx, tsf) pairs. Rounds are found by clustering those AP
  instants (a round's applies land within milliseconds; rounds are >= 1 s apart), so the
  same analysis serves the wss phase and the BLE phase, whose sends are timed in the rig
  container, not here.
- **Per-member results**: the gateway's pushed `MeshResult` (decoded by the driver) and its
  `[mesh] gw result` log lines.
- **Refusals**: `[mesh] ctl refused op=.. arm=..` on every member for each disallowed arm.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass, field

from mesh_apply_at_skew_core import ApPair, Apply, _pct, to_ap_time

GATE_MS = 10.0
CONFIRMED_MIN = 0.9  # of the changes sent: applied and confirmed by every member (PR-53)
# A round counts if every member applied it (a DUT that misses one is a failure to report,
# not a skew to average away).
_REFUSED = re.compile(r"\[mesh\] ctl refused op=(\d+) arm=(\d+) from=([0-9a-f]+)")
_GW_RESULT = re.compile(r"\[mesh\] gw result op=(\d+) n=(\d+) ok=(\d+) complete=(\d)")
_KV = re.compile(r"(\w+)=(-?\d+)")


def kv(text: str) -> dict[str, int]:
    return {k: int(v) for k, v in _KV.findall(text)}


@dataclass
class Cluster:
    """One round: each member's apply instant on the AP's TSF (µs), and its frame index."""

    ap_us: dict[str, float] = field(default_factory=dict)
    k: dict[str, int] = field(default_factory=dict)

    def complete(self, labels: list[str]) -> bool:
        return all(x in self.ap_us for x in labels)

    def skew_us(self) -> float:
        v = list(self.ap_us.values())
        return max(v) - min(v) if len(v) > 1 else 0.0

    def same_frame(self) -> bool:
        return len(set(self.k.values())) == 1


def cluster_rounds(
    apps: dict[str, list[Apply]],
    pairs: dict[str, list[ApPair]],
    gap_us: float = 400_000.0,
) -> list[Cluster]:
    """Group every member's applies into rounds by their AP time (a new round starts after
    `gap_us` without an apply). A member with two applies in one round keeps the first."""
    pts = []
    for label, v in apps.items():
        for a in v:
            t = to_ap_time(pairs.get(label, []), a.us, a.host_us)
            if t is not None:
                pts.append((t, label, a.k))
    pts.sort()
    out: list[Cluster] = []
    last = None
    for t, label, k in pts:
        if last is None or t - last > gap_us:
            out.append(Cluster())
        c = out[-1]
        if label not in c.ap_us:
            c.ap_us[label] = t
            c.k[label] = k
        last = t
    return out


def skew_stats(cs: list[Cluster], labels: list[str], expected: int) -> dict:
    full = [c for c in cs if c.complete(labels)]
    sk = [c.skew_us() for c in full]
    out: dict = {
        "rounds": expected,
        "clusters": len(cs),
        "measured": len(full),
        "partial": len(cs) - len(full),
        "same_frame": sum(1 for c in full if c.same_frame()),
    }
    if sk:
        out.update(
            {
                "skew_median_us": statistics.median(sk),
                "skew_p95_us": _pct(sk, 95),
                "skew_max_us": max(sk),
            }
        )
    return out


def mesh_came_on(lines: list[str]) -> str | None:
    """The line that proves `MESH ON` turned the mesh on just now, None while there is none.

    Usually `heap after_on`, the end of the answer. If that got lost, the second `MESH ON` gets
    `ok on (already)`, which counts only next to `heap before_on`: a lamp that was on all along
    prints no `before_on`, and its baseline wasn't one without a mesh."""
    if not any("[mesh] heap before_on" in t for t in lines):
        return None
    ends = ("[mesh] heap after_on", "[mesh] ok on (already)")
    return next((t for t in lines if any(e in t for e in ends)), None)


def refusals(lines: list[str]) -> list[dict]:
    out = []
    for t in lines:
        m = _REFUSED.search(t)
        if m:
            out.append({"op": int(m.group(1)), "arm": int(m.group(2)), "from": m.group(3)})
    return out


def gw_results(lines: list[str]) -> dict[int, dict]:
    """`[mesh] gw result` lines by op id."""
    out = {}
    for t in lines:
        m = _GW_RESULT.search(t)
        if m:
            op = int(m.group(1))
            out[op] = {
                "n": int(m.group(2)),
                "ok": int(m.group(3)),
                "complete": m.group(4) == "1",
                "line": t[t.index("[mesh]") :],
            }
    return out


def member_results(result: dict | None) -> dict:
    """A decoded `MeshResult` (proto JSON names): {node: (status, code, latency_ms)}."""
    out = {}
    for m in (result or {}).get("members", []) or []:
        out[m.get("node", 0)] = (
            m.get("status", "MESH_MEMBER_OK"),
            m.get("code", 0),
            m.get("latency_ms", m.get("latencyMs", 0)),
        )
    return out


def all_ok(result: dict | None, expect: int) -> bool:
    r = member_results(result)
    return len(r) >= expect and all(s == "MESH_MEMBER_OK" for s, _, _ in r.values())


def latency_summary(xs: list[float]) -> dict:
    if not xs:
        return {"n": 0}
    return {
        "n": len(xs),
        "median_ms": round(statistics.median(xs), 1),
        "p95_ms": round(_pct(xs, 95), 1),
        "max_ms": round(max(xs), 1),
    }


def metrics(phases: dict[str, dict]) -> list[dict]:
    """hitl_metrics.emit() kwargs: the share of changes every member confirmed and the
    slowest whole-mesh answer, over wss (`control`, no phase name: the series the older logs
    fill) and over BLE."""
    out = []
    for name, tag in (("control", None), ("ble", "ble")):
        p = phases.get(name) or {}
        res, e2e = p.get("results") or {}, p.get("e2e_result_ms") or {}
        if res.get("sent"):
            share = res.get("all_ok", 0) / res["sent"]
            out.append(
                {"metric": "control_confirmed", "value": share, "unit": "pct", "phase": tag}
                | {"limit": CONFIRMED_MIN, "cmp": ">=", "n": res["sent"]}
            )
        if e2e.get("n"):
            out.append(
                {"metric": "control_answer_latency", "value": e2e["max_ms"], "unit": "ms"}
                | {"phase": tag, "stat": "max", "n": e2e["n"]}
            )
    return out


def commit_mismatches(
    expected: dict[int, float], readback: dict[str, dict[int, float] | str], tol: float = 1e-3
) -> dict[str, list[str]]:
    """ctrldrop C12: every DUT's deck-A uniforms, read back after the commits phase, against
    the gateway's last commit of each slot. {label: [what differs]} for each DUT that holds
    another value, lacks a slot, or could not be read (a str: the read's error)."""
    out: dict[str, list[str]] = {}
    for label, got in readback.items():
        if isinstance(got, str):
            out[label] = [f"read failed: {got}"]
            continue
        bad = []
        for slot, v in sorted(expected.items()):
            g = got.get(slot)
            if g is None:
                bad.append(f"slot {slot}: missing (want {v:g})")
            elif abs(g - v) > tol:
                bad.append(f"slot {slot}: {g:g} != last commit {v:g}")
        if bad:
            out[label] = bad
    return out


# The drag phase (an app-rate whole-mesh slider drag): the gateway acks each batch, and may
# refuse one when the mesh's control queue is full (MESH_SEND_BUSY, the app drops that batch
# and the next one carries the newer value). Measured 7/5895 (0.12 %) at 60 Hz on 3 C6s.
DRAG_REPLY_OK = ("control_ack", "mesh_refused")
DRAG_BUSY_MAX = 0.02


# The device-log phase (docs/design/device-log.md L3): get_device_log / device_log by hand, so
# the harness reads a member's log through the gateway whatever the server's proto knows.
DEVLOG_ARM = 161  # ClientMessage.get_device_log
DEVLOG_REPLY = 77  # ServerMessage.device_log
# Extra drag batches refused busy, with reads asked during the drag, over the baseline drag
# without them, that the gate allows: the drag's own refusals are a Poisson count (7/5895 on
# 3 C6s at 60 Hz), so two drags differ by a few for no reason. The cause is gated exactly
# instead: not one read may go out while controls flow (`sent_during_drag`).
DEVLOG_BUSY_NOISE = 3


def _varint(v: int) -> bytes:
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        out.append(b | (0x80 if v else 0))
        if not v:
            return bytes(out)


def get_device_log_frame(node: int, part: int = 0, offset: int = 0, max_bytes: int = 1024) -> bytes:
    """`ClientMessage{get_device_log{part, offset, max_bytes, node}}` (proto3: zeros left out)."""
    body = b""
    for f, v in ((1, part), (2, offset), (3, max_bytes), (5, node)):
        if v:
            body += _varint(f << 3) + _varint(v)
    return _varint(DEVLOG_ARM << 3 | 2) + _varint(len(body)) + body


def _read_varint(b: bytes, i: int) -> tuple[int, int]:
    v = shift = 0
    while True:
        x = b[i]
        i += 1
        v |= (x & 0x7F) << shift
        shift += 7
        if not x & 0x80:
            return v, i


def parse_device_log(raw: bytes) -> dict | None:
    """A `ServerMessage{device_log}` frame as a dict (ints, `data` / `counters` bytes, `error`
    str); None for any other frame. Repeated scalars: the last wins (the gateway appends node)."""
    try:
        key, i = _read_varint(raw, 0)
        if key != (DEVLOG_REPLY << 3 | 2):
            return None
        n, i = _read_varint(raw, i)
        if i + n != len(raw):
            return None
        names = {1: "part", 2: "source", 3: "node", 4: "start", 5: "end", 6: "offset", 7: "next"}
        names.update({9: "layout", 10: "record_size", 11: "boot_count", 12: "boot_start"})
        out: dict = {"data": b"", "error": ""}
        while i < len(raw):
            key, i = _read_varint(raw, i)
            f, wt = key >> 3, key & 7
            if wt == 0:
                v, i = _read_varint(raw, i)
                if f in names:
                    out[names[f]] = v
            elif wt == 2:
                ln, i = _read_varint(raw, i)
                v = raw[i : i + ln]
                i += ln
                if f == 8:
                    out["data"] = bytes(v)
                elif f == 13:
                    out["counters"] = bytes(v)
                elif f == 14:
                    out["error"] = v.decode("utf-8", "replace")
            else:
                return None
        return out
    except IndexError:
        return None


# -- member telemetry (#1424 M4) -------------------------------------------------------------

TELEMETRY_PART = 3
TELEMETRY_SIZE = 116
# Each injected fault must show in the gateway-relayed telemetry this soon.
TELEMETRY_WITHIN_S = 5.0
# A mesh-time step reads back within this of what was injected.
STEP_TOLERANCE_US = 50
LOAD_SOURCES = [
    "unknown",
    "app",
    "mesh_control",
    "mesh_share",
    "catch_up",
    "loop",
    "schedule",
    "boot",
]
ESP_RST_SW = 3


def parse_telemetry(rec: bytes) -> dict | None:
    """telemetry_record.h layout 1 (little-endian) as a dict; None if short."""
    import struct

    if len(rec) < TELEMETRY_SIZE:
        return None
    (flags, sync, boot_count, uptime_s, firmware) = struct.unpack_from("<BBHII", rec, 0)
    (q_offset_us, q_err_us, spread_us) = struct.unpack_from("<iII", rec, 12)
    (sources, agree, quorum_age_ds, steps, slews) = struct.unpack_from("<BBHHH", rec, 24)
    (last_step_us, last_step_age_ms, drift_ppb) = struct.unpack_from("<iIi", rec, 32)
    (clock_jumps, link_rtt_us, link_off_us) = struct.unpack_from("<HHi", rec, 44)
    (effect_hash, fx_gen, load_source, epoch_flags, epoch_gen) = struct.unpack_from(
        "<IIBBH", rec, 52
    )
    (load_age_ms, apply_at_ms, sample_mesh_ms, sample_fx_ms) = struct.unpack_from("<IIII", rec, 64)
    (iv_min, iv_mean, iv_max, frames, late, late_total) = struct.unpack_from("<HHHHHH", rec, 80)
    (rung, achieved, loop_max_ms, stalls, stalls_long, reloads, window_age_ms) = struct.unpack_from(
        "<BBHHHHH", rec, 92
    )
    (reset_reason, incident_kind, incident_boots_ago, incident_code, incident_pc, stall_max_ms) = (
        struct.unpack_from("<BBBBII", rec, 104)
    )
    return {
        "flags": flags,
        "sync": sync,
        "boot_count": boot_count,
        "uptime_s": uptime_s,
        "firmware": firmware,
        "q_offset_us": q_offset_us,
        "q_err_us": q_err_us,
        "spread_us": spread_us,
        "sources": sources,
        "agree": agree,
        "steps": steps,
        "slews": slews,
        "last_step_us": last_step_us,
        "last_step_age_ms": None if last_step_age_ms == 0xFFFFFFFF else last_step_age_ms,
        "drift_ppb": drift_ppb,
        "effect_hash": effect_hash,
        "local_look": bool(flags & 0x80),
        "fx_gen": fx_gen,
        "load_source": (
            LOAD_SOURCES[load_source] if load_source < len(LOAD_SOURCES) else str(load_source)
        ),
        "load_age_ms": None if load_age_ms == 0xFFFFFFFF else load_age_ms,
        "apply_at_ms": apply_at_ms,
        "iv_us": [iv_min * 10, iv_mean * 10, iv_max * 10],
        "frames": frames,
        "late": late,
        "late_total": late_total,
        "rung_fps": rung,
        "achieved_fps": achieved,
        "loop_max_ms": loop_max_ms,
        "stalls": stalls,
        "stalls_long": stalls_long,
        "reloads": reloads,
        "reset_reason": reset_reason,
        "incident_kind": incident_kind,
        "stall_max_ms": stall_max_ms,
    }


def telemetry_verdict(name: str, tm: dict) -> list[str]:
    """The telemetry phase (#1424 M4): every injected fault shows in the gateway-relayed
    record within TELEMETRY_WITHIN_S with the right value, and no control was dropped."""
    why: list[str] = []
    if not tm.get("baseline"):
        return [f"{name}: no telemetry from member {tm.get('node')} through the gateway"]
    checks = {
        "stall": lambda r, i: r["stall_max_ms"] >= i["ms"]
        and r["stalls_long"] > i["stalls_long_before"],
        "step": lambda r, i: r["steps"] > i["steps_before"]
        and abs(abs(r["last_step_us"]) - abs(i["us"])) <= STEP_TOLERANCE_US,
        "load": lambda r, i: r["load_source"] == "app"
        and (r["load_age_ms"] or 0) <= i["within_ms"],
        "reboot": lambda r, i: r["boot_count"] != i["boot_before"]
        and r["reset_reason"] == ESP_RST_SW,
    }
    for k, ok in checks.items():
        inj = tm.get(k)
        if inj is None:
            why.append(f"{name}: {k} was not injected")
            continue
        rec, at = inj.get("record"), inj.get("seen_s")
        if rec is None or not ok(rec, inj):
            why.append(f"{name}: {k} never showed right in the telemetry: {inj}")
        elif at is None or at > TELEMETRY_WITHIN_S:
            why.append(f"{name}: {k} showed after {at} s (> {TELEMETRY_WITHIN_S} s)")
    for k, v in (tm.get("control_drops") or {}).items():
        if v:
            why.append(f"{name}: control drops {k} = {v}")
    return why


def devlog_verdict(name: str, dl: dict) -> list[str]:
    """The device-log phase: a member's TEXT log arrives through the gateway when the mesh is
    quiet (before and after the drag), no read goes out while the drag's controls flow, and
    the drag with reads asked is refused busy no more than the drags without them (one
    before, one after: the rig's air changes)."""
    why: list[str] = []
    for k in ("quiet", "after"):
        r = dl.get(k) or {}
        if not r.get("bytes"):
            why.append(f"{name}: no device log from member {dl.get('node')} ({k}): {r}")
        elif r.get("node") != dl.get("node"):
            why.append(f"{name}: the {k} read answered for node {r.get('node')}")
    if dl.get("sent_during_drag", 1) != 0:
        why.append(f"{name}: {dl.get('sent_during_drag')} log read(s) went out during the drag")
    if dl.get("asked_during_drag", 0) < 5:
        why.append(f"{name}: only {dl.get('asked_during_drag', 0)} reads asked during the drag")
    bases = [b for b in (dl.get("busy_baseline"), dl.get("busy_baseline2")) if b is not None]
    with_log = dl.get("busy_with_log")
    if not bases or with_log is None:
        why.append(f"{name}: the drags did not run")
    elif with_log > max(bases) + DEVLOG_BUSY_NOISE:
        why.append(f"{name}: drag refused busy {with_log} times with reads vs {bases} without")
    return why


# ctrldrop C11 (the absent-member phase): one member updates over the air, another loses
# power, while the app drags at 60 Hz through the gateway and commits every second. A commit
# (awaited, `ABSENT_TIMEOUT_MS`) that has an away member finishes on the others' answers.
ABSENT_TIMEOUT_MS = 3000
ABSENT_SETTLE_MS = 1500.0
# Commits per window that may wait out their timeout: an update says it is leaving (the one
# in flight at the handoff); a power cut is detected after SILENT_MISSES (2) timeouts, plus
# the one in flight when it is.
ABSENT_SLOW_MAX = {"ota": 1, "cut": 3}


# The effect change's own direct replies: the gateway applies the share itself
# (result_ready) and the crossfade (welcome), besides the drag's acks and refusals.
ABSENT_REPLY_OK = DRAG_REPLY_OK + ("result_ready", "welcome")


def absent_windows(commits: list[dict], windows: list[dict]) -> list[dict]:
    """Per away window: the commits sent while the member could not have applied them.

    `commits`: {"op", "t" (sent, s), "ms" (result after, ms; None: no result), "complete",
    "members": {node hex: status}}. `windows`: {"kind": "ota"|"cut", "node", "from", "to"}
    (s, the same clock: from the moment it left to the moment it could answer again).
    -> per window: n, lied (ops that claim the member OK or complete), slow (ops that waited
    their timeout), unanswered (no result), back (ops after `to` complete with it OK)."""
    out = []
    for w in windows:
        node = w["node"]
        inside = [c for c in commits if w["from"] <= c["t"] <= w["to"]]
        after = [c for c in commits if c["t"] > w["to"]]
        out.append(
            {
                "kind": w["kind"],
                "node": node,
                "n": len(inside),
                "lied": [
                    c["op"]
                    for c in inside
                    if c.get("ms") is not None
                    and (c.get("complete") or c["members"].get(node) == "MESH_MEMBER_OK")
                ],
                "slow": sum(
                    1 for c in inside if c.get("ms") is not None and c["ms"] >= ABSENT_SETTLE_MS
                ),
                "unanswered": [c["op"] for c in inside if c.get("ms") is None],
                "back": sum(
                    1
                    for c in after
                    if c.get("complete") and c["members"].get(node) == "MESH_MEMBER_OK"
                ),
            }
        )
    return out


def absent_reasons(name: str, ab: dict) -> list[str]:
    """The absent-member gate: the control socket never closes, no batch or commit is refused
    BUSY, every commit gets a result that tells the truth about the away member, commits stop
    waiting for it (at most ABSENT_SLOW_MAX per window waited out the timeout), and once it is
    back it is waited for again (a later commit complete with it OK)."""
    why: list[str] = []
    if ab.get("closed_at_s") is not None:
        why.append(f"{name}: the control socket to the gateway closed ({ab['closed_at_s']} s)")
    busy = ab.get("refusals", {}).get("MESH_SEND_BUSY", 0)
    if busy:
        why.append(f"{name}: {busy}/{ab.get('sent', 0)} batches or commits refused busy")
    other = {k: n for k, n in ab.get("replies", {}).items() if k not in ABSENT_REPLY_OK}
    if other:
        why.append(f"{name}: unexpected replies: {other}")
    if ab.get("gw_resets"):
        why.append(f"{name}: the gateway reset {ab['gw_resets']} time(s)")
    for step, err in (ab.get("step_errors") or {}).items():
        why.append(f"{name}: {step} did not happen: {err}")
    wins = ab.get("windows_judged") or []
    if not wins:
        why.append(f"{name}: no member was away")
    for w in wins:
        tag = f"{name}: {w['kind']} of {w['node']}"
        if w["n"] == 0:
            why.append(f"{tag}: no commit sent while it was away")
        if w["lied"]:
            why.append(f"{tag}: commits {w['lied'][:5]} claimed it applied them")
        if w["unanswered"]:
            why.append(f"{tag}: commits {w['unanswered'][:5]} got no result")
        if w["slow"] > ABSENT_SLOW_MAX.get(w["kind"], 1):
            why.append(f"{tag}: {w['slow']}/{w['n']} commits waited their full timeout")
        if not w["back"]:
            why.append(f"{tag}: never waited for again after it came back")
    return why


# How well each lamp's time agrees with the others', by its own `[mt] st` line: `qerr`, with two or
# more neighbours to compare with. Measured with three and four C6 on Wi-Fi: median 72 to 76 us per
# lamp, 1,000 to 1,700 us with the fault of #2221 (every neighbour distrusted, the clocks run free).
CLOCK_ERR_MAX_US = 400
CLOCK_READINGS_MIN = 20
_CLOCK = re.compile(r"\[mt\] st synced .* qerr=(\d+) spread=\d+ src=\d+/(\d+)")


def clock_errors(lines: list[str]) -> list[int]:
    """`qerr` (us) of every reading of a synced lamp that compared itself with two or more."""
    return [int(m[1]) for ln in lines if (m := _CLOCK.search(ln)) and int(m[2]) >= 2]


def clock_reasons(phases: dict[str, dict]) -> list[str]:
    """Each lamp's median over the whole run (`clock_err_us` of the phases, where recorded)."""
    all_us: dict[str, list[int]] = {}
    for p in phases.values():
        for label, xs in (p.get("clock_err_us") or {}).items():
            all_us.setdefault(label, []).extend(xs)
    why = []
    for label, xs in sorted(all_us.items()):
        if len(xs) < CLOCK_READINGS_MIN:
            why.append(f"clock: {label} compared itself with two others only {len(xs)} times")
        elif (mid := sorted(xs)[len(xs) // 2]) > CLOCK_ERR_MAX_US:
            why.append(f"clock: {label} is off by a median of {mid} us (> {CLOCK_ERR_MAX_US} us)")
    return why


def verdict(phases: dict[str, dict], members: int) -> tuple[bool, list[str]]:
    """The gate:
    - every phase with scheduled rounds: >= 90 % of rounds applied on every DUT, worst skew
      < 10 ms;
    - control results: every member answered OK in >= 90 % of the want_reply sends;
    - refusals: every disallowed arm refused by every member (and none dispatched), and the
      gateway refused one itself;
    - live moves: every member dispatched >= 90 % of them;
    - commits (when run): every DUT reads back the gateway's last commit of every slot
      (ctrldrop C12: a commit overtaken on the air by a newer control is not lost);
    - drag (when run): the control socket never closes, no reply other than an ack or a
      mesh refusal, <= 2 % of the batches refused busy;
    - device log (when run, `devlog_verdict`): a member's log arrives through the gateway, and
      no read goes out while a drag's controls flow;
    - absent member (when run, ctrldrop C11): see `absent_reasons`;
    - the show clock: a member's own set_time_base was refused (desk #79);
    - mesh time, with two or more members: see `clock_reasons`;
    - render fps with the mesh on not below the baseline - 2 (except a phase that loads an
      effect: the autoscaler restarts its search, `fps_exempt`), no resets.
    """
    why: list[str] = clock_reasons(phases) if members >= 2 else []
    base_fps = phases.get("baseline", {}).get("fps_min")
    for name, p in phases.items():
        s = p.get("skew") or {}
        if s.get("rounds"):
            if s.get("measured", 0) < 0.9 * s["rounds"]:
                why.append(
                    f"{name}: {s.get('measured', 0)}/{s['rounds']} rounds applied on every DUT"
                )
            if s.get("skew_max_us", 0) >= GATE_MS * 1000:
                why.append(f"{name}: skew {s['skew_max_us'] / 1000:.2f} ms >= {GATE_MS} ms")
        res = p.get("results")
        if res is not None and res.get("sent"):
            if res.get("all_ok", 0) < CONFIRMED_MIN * res["sent"]:
                why.append(f"{name}: every member OK in {res.get('all_ok', 0)}/{res['sent']} sends")
        ref = p.get("refused")
        if ref is not None:
            for arm, by in ref.get("by_arm", {}).items():
                if len(by) < members:
                    why.append(f"{name}: arm {arm} refused by {len(by)}/{members} members")
            if ref.get("dispatched"):
                why.append(f"{name}: a disallowed arm was dispatched: {ref['dispatched']}")
            if not ref.get("gateway_refused"):
                why.append(f"{name}: the gateway did not refuse a disallowed mesh_send")
            if ref.get("counters_unread"):
                why.append(f"{name}: could not read the counters of {ref['counters_unread']}")
        drag = p.get("drag")
        if drag is not None:
            if drag.get("closed_at_s") is not None:
                why.append(
                    f"{name}: the control socket to the gateway closed ({drag['closed_at_s']} s)"
                )
            other = {k: n for k, n in drag.get("replies", {}).items() if k not in DRAG_REPLY_OK}
            if other:
                why.append(f"{name}: unexpected replies to the drag: {other}")
            busy = drag.get("refusals", {}).get("MESH_SEND_BUSY", 0)
            if drag.get("sent") and busy > DRAG_BUSY_MAX * drag["sent"]:
                why.append(f"{name}: {busy}/{drag['sent']} drag batches refused busy")
        dl = p.get("devlog")
        if dl is not None:
            why.extend(devlog_verdict(name, dl))
        cm = p.get("commits")
        if cm is not None:
            if not cm.get("sent"):
                why.append(f"{name}: no commit was sent")
            if cm.get("closed_at_s") is not None:
                why.append(f"{name}: the control socket closed ({cm['closed_at_s']} s)")
            for label, bad in (cm.get("mismatch") or {}).items():
                why.append(f"{name}: {label} lost a commit: {'; '.join(bad)}")
        ab = p.get("absent")
        if ab is not None:
            why.extend(absent_reasons(name, ab))
        tm = p.get("telemetry")
        if tm is not None:
            why.extend(telemetry_verdict(name, tm))
        live = p.get("live")
        if live is not None:
            for k, d in live.get("dispatched", {}).items():
                if d < 0.9 * live["sent"]:
                    why.append(f"{name}: member {k} dispatched {d}/{live['sent']} live moves")
        if "epoch_refused" in p and not p["epoch_refused"]:
            why.append(f"{name}: a member started a show epoch (desk #79 says only the gateway)")
        if (
            base_fps is not None
            and p.get("fps_min") is not None
            and name != "baseline"
            and not p.get("fps_exempt")
        ):
            if p["fps_min"] < base_fps - 2:
                why.append(f"{name}: render {p['fps_min']} fps < baseline {base_fps} - 2")
        if p.get("resets", 0) > p.get("resets_allowed", 0) and not p.get("resets_exempt"):
            why.append(f"{name}: {p['resets']} reset(s)")
    return (not why, why)
