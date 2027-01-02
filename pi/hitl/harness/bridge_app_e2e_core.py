"""Pure logic for the bridge_app_e2e HITL (hitl_bridge_app_e2e.py): the app's "Add bridge
to mesh" flow on the bridge DUT, judged from what the app showed and what the bridge says."""

from __future__ import annotations

import json
import time
from contextlib import ExitStack

# The join's stages, in order (web/src/net/bridgeMeshJoin.ts JOIN_STAGES / TITLES).
STAGES = ("ask", "heard", "admit", "member", "delegate")
STAGE_TITLES = (
    "Bridge asks to join",
    "A fixture hears it",
    "Admitted",
    "In the mesh",
    "Can send to the whole mesh",
)
MEMBER_OK = {"MESH_MEMBER_OK", "OK", 0, "0"}


def hold_together(
    stack: ExitStack,
    lamps,
    bridge,
    busy,
    log=print,
    rounds: int = 20,
    pause_s=60.0,
    sleep=time.sleep,
):
    """Hold the lamps and the bridge only while all of them are there. The lamps come first (a
    set takes long to get); `bridge(held)` then waits briefly. While it raises `busy`, the
    lamps go back for others to use and it all starts over after `pause_s`. Returns (lamps,
    bridge), released when `stack` unwinds."""
    for i in range(1, rounds + 1):
        with ExitStack() as held:
            got = lamps(held)
            try:
                rb = bridge(held)
            except busy as e:
                why = e
            else:
                stack.push(held.pop_all())
                return got, rb
        log(f"the bridge is busy (round {i} of {rounds}): the lamps are released ({why})")
        if i < rounds:
            sleep(pause_s)
    raise busy(f"the bridge stayed busy for {rounds} rounds")


def mesh_id_int(v) -> int:
    """A mesh id as pimesh gives it (int, or hex string)."""
    if isinstance(v, bool) or v is None:
        return 0
    if isinstance(v, int):
        return v
    s = str(v).strip().lower()
    if not s:
        return 0
    try:
        return int(s, 16)
    except ValueError:
        return 0


def route_mesh_id(hash_: str) -> int:
    """The mesh id in `#/mesh/bridge/<id, decimal>[?from=...]` (0 if the route isn't that)."""
    h = hash_.lstrip("#")
    pre = "/mesh/bridge/"
    if not h.startswith(pre):
        return 0
    v = h[len(pre) :].split("?", 1)[0].split("/", 1)[0]
    return int(v) if v.isdecimal() else 0


def stages_ok(rows: list[dict]) -> tuple[bool, list[str]]:
    """The five stage rows (name, state) the done screen shows: all there, all ok."""
    why: list[str] = []
    if len(rows) != len(STAGES):
        why.append(f"{len(rows)} stage rows, want {len(STAGES)}")
    names = [r.get("name") for r in rows]
    if len(rows) == len(STAGES) and names != list(STAGE_TITLES):
        why.append(f"stages {names}, want {list(STAGE_TITLES)}")
    for r in rows:
        if r.get("state") != "ok":
            why.append(f"stage {r.get('name')!r}: {r.get('state')} ({r.get('text', '')!r})")
    return not why, why


def mcp_result(payload) -> dict:
    """The JSON a tool call returned (MCP `result.content[0].text`), {} if none."""
    if not isinstance(payload, dict):
        return {}
    res = payload.get("result") or {}
    if res.get("isError"):
        text = "".join(c.get("text", "") for c in res.get("content") or [])
        return {"error": text or "tool error"}
    for c in res.get("content") or []:
        if c.get("type") == "text":
            try:
                v = json.loads(c.get("text", ""))
            except ValueError:
                return {"text": c.get("text", "")}
            return v if isinstance(v, dict) else {"value": v}
    return {}


def sse_json(body: str) -> list[dict]:
    """JSON-RPC messages in a streamable-HTTP reply: plain JSON, or SSE `data:` lines."""
    body = body.strip()
    if not body:
        return []
    if body[0] in "{[":
        v = json.loads(body)
        return v if isinstance(v, list) else [v]
    out = []
    for line in body.splitlines():
        if line.startswith("data:"):
            d = line[5:].strip()
            if d:
                try:
                    out.append(json.loads(d))
                except ValueError:
                    pass
    return out


SEND_OK = (None, "", 0, "MESH_SEND_OK")


def send_ok(r: dict, want_members: int) -> tuple[bool, str]:
    """A mesh_send result: no error (none, or the wire's own MESH_SEND_OK), applied by the
    gateway, complete, at least `want_members` member answers, all OK (an answer without a
    status is OK, as the agent reads it: agent/src/meshDeploy.ts)."""
    if r.get("error") not in SEND_OK:
        return False, f"error {r['error']!r}"
    if r.get("gatewayStatus") or r.get("complete") is False:
        return False, f"gateway {r.get('gatewayStatus')}, complete {r.get('complete')}"
    members = r.get("members") or []
    bad = [m for m in members if m.get("status", "MESH_MEMBER_OK") not in MEMBER_OK]
    if len(members) < want_members:
        return False, f"{len(members)} member answers, want {want_members}: {members}"
    if bad:
        return False, f"members not OK: {bad}"
    return True, ""


TAKEN = "taken over by a new client"  # firmware/player_app


def lost_and_back(lines: list[tuple[float | None, str]]) -> dict | None:
    """From a lamp's log (seconds, text): how long the client that took its session held it
    (`held_s`, None: not seen to let go), and when the next one was served (`back_s`)."""
    t0 = held = None
    for t, text in lines:
        if t is None:
            continue
        if t0 is None:
            t0 = t if TAKEN in text else None
        elif held is None and "[wss] closed: tcp fin" in text:
            held = round(t - t0, 3)
        elif "WS UPGRADED" in text:
            return {"held_s": held, "back_s": round(t - t0, 3)}
    return None


def sent_to(frames: list[tuple], url: str, since: float, now: float) -> list[dict]:
    """What the app sent a lamp after `since` (App.frames): how long ago, and the message's
    number in ClientMessage. Anything but a time_sync_ping (2) keeps a newcomer out of the
    lamp for 15 s (firmware/player_app/session_takeover.h)."""
    out = []
    for t, to, kind, _n, head in frames:
        if kind != "tx" or t < since or not to.startswith(url):
            continue
        key = 0
        for i, b in enumerate(bytes.fromhex(head)[:5]):
            key |= (b & 0x7F) << (7 * i)
            if not b & 0x80:
                break
        out.append({"ago_s": round(now - t, 1), "message": key >> 3})
    return out


KEPT_MS = 300  # a command kept for late members goes out after 400 ms (RESEND_US)


def early_answer(msgs: list[dict], op: int) -> dict | None:
    """The mesh's answer to command `op` among the messages (None: none yet). OK only when
    every member took it, and late enough that the lamp had to keep it: one sent at once
    means the other lamp was in the session already, which proves nothing (`late`: worth
    another try; any other failure is the lamp's)."""
    for m in msgs:
        r = m.get("result") if m.get("type") == "mesh" else None
        if not r or int(r.get("opId") or 0) != op:
            continue
        mem = [
            {
                "node": int(x.get("node", 0)),
                "status": x.get("status", "MESH_MEMBER_OK"),
                "ms": int(x.get("latencyMs", 0)),
            }
            for x in r.get("members", [])
        ]
        why, late = "", False
        if r.get("error", "MESH_SEND_OK") != "MESH_SEND_OK":
            why = str(r["error"])
        elif not mem or any(x["status"] != "MESH_MEMBER_OK" for x in mem):
            why = "not every lamp took it"
        elif max(x["ms"] for x in mem) < KEPT_MS:
            why = "sent at once: the other lamp was in the session already"
            late = True
        return {"ok": not why, "why": why, "late": late, "members": mem}
    return None


def verdict(steps: dict[str, dict], c6s: int) -> tuple[bool, list[str]]:
    """The gate (missing evidence fails):

    connect   the app connected to the C6s
    pair      the app paired with the bridge (credentials saved) through its own screen
    idle      the app kept its own unused connection to a lamp with the bridge connected
    bridge_search  a search by the bridge took that lamp; the app came back by itself, each time
    create    the app made a mesh of the C6s (all set up, all joined)
    early     a schedule, a loop and a scene saved right after connecting were answered and kept
    offer     the C6's Mesh section offered "Add bridge to mesh"
    add       the flow ended on its done screen, all five stages ok
    bridge    the bridge says it is a member of that mesh (pimesh)
    map       the mesh map lists the bridge
    ai_send   the bridge's own tools (MCP through the relay, the pairing token) sent one
              change to the whole mesh with the app's delegation: every member answered OK
    restore   the bridge left the mesh and runs as found (relay and players restored)
    """
    why: list[str] = []
    for name in ("connect", "pair", "idle", "bridge_search", "create", "early", "offer"):
        if not steps.get(name, {}).get("ok"):
            why.append(f"{name}: {steps.get(name, {}).get('fail') or 'not ok'}")
    add = steps.get("add", {})
    if not add.get("done"):
        why.append(f"add: no done screen ({add.get('title')!r})")
    ok, w = stages_ok(add.get("stages") or [])
    if not ok:
        why += [f"add: {x}" for x in w]
    b = steps.get("bridge", {})
    if b.get("phase") != "member" or not b.get("mesh_match"):
        why.append(f"bridge: phase {b.get('phase')!r}, mesh match {b.get('mesh_match')!r}")
    if not steps.get("map", {}).get("listed"):
        why.append("map: the bridge isn't on the mesh map")
    a = steps.get("ai_send", {})
    # Every C6 but the gateway answers as a member, and so does the bridge.
    ok, w = send_ok(a.get("result") or {"error": a.get("fail") or "not run"}, c6s)
    if not ok:
        why.append(f"ai_send: {w}")
    r = steps.get("restore", {})
    if not (r.get("left") and r.get("agent_active") and r.get("relay_restored")):
        why.append(f"restore: {r}")
    return not why, why
