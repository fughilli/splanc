"""Pure logic of the `mesh_busy_app` HITL visit (PR #1931: a whole-mesh change the gateway
refuses as busy is sent again by the app, no toast).

What the harness reads to decide a run:
  - the gateway's serial: `[mesh] gw send op=N refused err=4` (MESH_SEND_BUSY): the scenario
    triggered at all (none: "not triggered", never a pass);
  - each lamp's deck-A uniforms, read over its own wss once the app has let go of it
    (get_effect_uniforms: manifest + current values), against the app's final slider values;
  - the toasts the page showed during the scenario (the .k-toast DOM, recorded by an observer)
    and the lamp's Events entries (IndexedDB `splanc-device-events`).
"""

from __future__ import annotations

import base64
import json
import re

BUSY = 4
REFUSED_RE = re.compile(r"\[mesh\] gw (send|share) op=(\d+)(?: module=\d+)? refused err=(\d+)")


def refusals(lines: list[str]) -> list[dict]:
    """The gateway's refused sends/shares, with their error code (4 = busy)."""
    out = []
    for t in lines:
        m = REFUSED_RE.search(t)
        if m:
            out.append({"kind": m.group(1), "op": int(m.group(2)), "err": int(m.group(3))})
    return out


def busy_count(lines: list[str]) -> int:
    return sum(1 for r in refusals(lines) if r["kind"] == "send" and r["err"] == BUSY)


def manifest_of(raw) -> list[dict]:
    """EffectUniforms.manifest (JSON array) from what the wire decoder gave: bytes, a JSON
    string, or base64 of either."""
    if raw is None:
        return []
    if isinstance(raw, (bytes, bytearray)):
        text = bytes(raw).decode("utf-8", "replace")
    else:
        text = str(raw)
    for cand in (text,):
        try:
            v = json.loads(cand)
            return v if isinstance(v, list) else []
        except ValueError:
            pass
    try:
        v = json.loads(base64.b64decode(text).decode("utf-8", "replace"))
        return v if isinstance(v, list) else []
    except (ValueError, TypeError):
        return []


def lamp_uniforms(reply: dict) -> dict[str, list[float]]:
    """name -> current value (floats) from an effect_uniforms reply; slot-keyed (`#<slot>`)
    when the manifest can't be read. A wide uniform's chunks ({slot, v[0..4]}, {slot+4, ...})
    are joined."""
    by_slot: dict[int, list[float]] = {}
    for c in reply.get("current") or []:
        by_slot[int(c.get("slot", 0) or 0)] = [float(x) for x in (c.get("value") or [])]
    man = manifest_of(reply.get("manifest"))
    if not man:
        return {f"#{s}": v for s, v in sorted(by_slot.items())}
    out: dict[str, list[float]] = {}
    for u in man:
        slot = int(u.get("slot", 0) or 0)
        width = int(u.get("width", 1) or 1)
        vals: list[float] = []
        s = slot
        while len(vals) < width and s in by_slot:
            vals += by_slot[s]
            s += len(by_slot[s]) or 1
        out[str(u.get("name", f"#{slot}"))] = vals[:width]
    return out


def compare(
    app: dict[str, float], lamps: dict[str, dict[str, list[float]]], tol: float = 1e-3
) -> dict:
    """Every slider the app shows (name -> its final value) against each lamp's value of that
    uniform. `rows`: one per (uniform, lamp); ok iff every row matches within `tol`."""
    rows = []
    for name, want in sorted(app.items()):
        for lamp, vals in sorted(lamps.items()):
            got = vals.get(name)
            v = got[0] if got else None
            ok = v is not None and abs(v - want) <= tol
            rows.append({"uniform": name, "lamp": lamp, "app": want, "lamp_value": v, "ok": ok})
    return {"ok": bool(rows) and all(r["ok"] for r in rows), "rows": rows}


def verdict(run: dict) -> tuple[str, list[str]]:
    """PASS / FAIL / NOT_TRIGGERED / ERROR for one run, with the reasons.

    PASS: the gateway refused at least one send as busy, every uniform's last value is on
    both lamps, and the page showed no toast during the scenario."""
    why: list[str] = []
    if run.get("error"):
        return "ERROR", [str(run["error"])]
    if run.get("busy_refusals", 0) < 1:
        return "NOT_TRIGGERED", ["the gateway refused no send as busy (err=4): no BUSY happened"]
    cmp = run.get("compare") or {}
    if not cmp.get("ok"):
        bad = [r for r in cmp.get("rows", []) if not r["ok"]]
        why.append(f"values differ from the app's: {bad or 'nothing read'}")
    if run.get("toasts"):
        why.append(f"toasts shown: {[t.get('text') for t in run['toasts']]}")
    return ("FAIL" if why else "PASS"), why


def plan_values(sliders: list[dict], changes: int) -> list[tuple[int, float]]:
    """The committed changes to make: (slider index, value), round-robin over the sliders,
    each value a distinct fraction of the slider's range (none equal to the baseline 0.5), so
    an older value arriving last is told apart from the newest."""
    fracs = [0.15, 0.85, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.1, 0.9]
    n = len(sliders)
    out = []
    for k in range(changes if n else 0):
        i = k % n
        f = fracs[(k // n * 3 + i) % len(fracs)]
        lo, hi = float(sliders[i]["min"]), float(sliders[i]["max"])
        out.append((i, lo + (hi - lo) * f))
    return out


def markdown(record: dict) -> str:
    lines = ["# mesh_busy_app (PR #1931 busy re-send visit)", ""]
    for r in record.get("runs", []):
        lines.append(f"## {r['label']}: {r.get('verdict')}  (web: {r.get('web')})")
        for w in r.get("why", []):
            lines.append(f"- {w}")
        lines.append(f"- busy refusals on the gateway (err=4): {r.get('busy_refusals')}")
        lines.append(f"- gateway counters before/after: {r.get('gw_before')} / {r.get('gw_after')}")
        lines.append(f"- committed changes made: {len(r.get('changes', []))}")
        lines.append(f"- member back: {r.get('member_back')}")
        cmp = r.get("compare") or {}
        if cmp.get("rows"):
            lines += ["", "| uniform | lamp | app | lamp value | ok |", "|---|---|---|---|---|"]
            for x in cmp["rows"]:
                lines.append(
                    f"| {x['uniform']} | {x['lamp']} | {x['app']:.4f} | "
                    f"{'-' if x['lamp_value'] is None else format(x['lamp_value'], '.4f')} | "
                    f"{'yes' if x['ok'] else 'NO'} |"
                )
            lines.append("")
        lines.append(f"- toasts: {[t.get('text') for t in r.get('toasts', [])]}")
        lines.append(f"- Events entries (new): {r.get('events_new')}")
        lines.append("")
    return "\n".join(lines) + "\n"
