"""Pure logic for the mesh_reform_heap HITL gate (hitl_mesh_reform_heap.py): its serial
events and the verdict of one field / kiosk cycle. Host-tested (pi/hitl/tests)."""

from __future__ import annotations

import re

_HEAP = re.compile(r"\[mesh\] heap (\w+) free=(\d+) min=(\d+) largest=(\d+)")
_FAIL = re.compile(r"\[mesh\] fail on: no (\d+)-byte block")
_OK_ON = re.compile(r"\[mesh\] ok on block=(\d+)( \(kept\))?")
_DOFF = re.compile(
    r"\[mesh\] discovery: off \(([^;]*); largest free block (\d+), free (\d+); needs (\d+)"
)
_DON = re.compile(r"\[mesh\] discovery: in no mesh \(([^)]*)\)")
_PAUSE = re.compile(r"\[mesh\] discovery: paused while a BLE central is connected \(free (\d+)\)")
_LINK = re.compile(r"\[ble\] link state=\d+ connected=(\d) leased=\d disc=0x([0-9a-fA-F]{2})")
_RETRY_OK = re.compile(r"\[mesh\] discovery: room again after (\d+) retries")
TICK_STACK = 14 * 1024


def needed_bytes(state_bytes: int) -> int:
    """The one allocation MESH ON makes: (ns_mesh_size rounded to 16) + the tick stack.
    ns_mesh_size = size_of Mesh (`state_bytes`) + its 8 B alignment on the C6."""
    return ((state_bytes + 8 + 15) & ~15) + TICK_STACK


_MS = re.compile(r"^\s*(\d+) ")


def events(lines: list[str]) -> list[dict]:
    """The heap/on/off/discovery/BLE-link lines in order, parsed; `ms` is the lamp's own
    timestamp (the log line's leading milliseconds) when the line has one."""
    out: list[dict] = []
    for t in lines:
        n = len(out)
        _event(t, out)
        if len(out) > n and (m := _MS.match(t)):
            out[-1]["ms"] = int(m.group(1))
    return out


def _event(t: str, out: list[dict]) -> None:
    if m := _HEAP.search(t):
        out.append({"heap": m.group(1), "free": int(m.group(2)), "largest": int(m.group(4))})
    elif m := _FAIL.search(t):
        out.append({"fail_on": int(m.group(1))})
    elif m := _OK_ON.search(t):
        out.append({"ok_on": int(m.group(1)), "kept": bool(m.group(2))})
    elif m := _DOFF.search(t):
        out.append(
            {
                "discovery_off": m.group(1),
                "largest": int(m.group(2)),
                "free": int(m.group(3)),
                "needs": int(m.group(4)),
            }
        )
    elif m := _DON.search(t):
        out.append({"discovery_on": m.group(1)})
    elif m := _PAUSE.search(t):
        out.append({"paused_free": int(m.group(1))})
    elif m := _LINK.search(t):
        out.append({"ble_connected": m.group(1) == "1", "disc": int(m.group(2), 16)})
    elif m := _RETRY_OK.search(t):
        out.append({"room_again_after": int(m.group(1))})


DISC_LOCAL_HOST = 0x16  # HCI: connection terminated by the local host (the lamp ended it)
NOT_RESUMED = "not listening again in time after the central went"
BARE_PAUSED = "a bare BLE link paused discovery (only a central's setup may, #1719)"
LINK_END_MISSING = "the lamp logged no end of the BLE link after the hold"
# How long the harness waits, after the resume, for the lamp's own line saying the link ended
# (it follows "central gone" by up to ~0.6 s, and the serial bridge adds its own delay).
LINK_END_WAIT_S = 10.0


def link_ended(ev: list[dict]) -> bool:
    """Whether the lamp logged a BLE link's end after the last pause in `ev`."""
    last = max((i for i, e in enumerate(ev) if "paused_free" in e), default=-1)
    return any(e.get("ble_connected") is False for e in ev[last + 1 :])


def lamp_ended_link(ev: list[dict]) -> bool:
    """Whether the lamp itself ended a BLE link (disc 0x16) in `ev`: what a field cycle's
    grade needs, and its line can trail the resume as a kiosk link's end does (#1753)."""
    return any(e.get("ble_connected") is False and e.get("disc") == DISC_LOCAL_HOST for e in ev)


def heap_trace(ev: list[dict]) -> dict:
    """The heap at one cycle's milestones, each (free, largest): `before` the visit (MESH
    INFO's `heap now` at the cycle's start), `after_visit` (the central gone: what discovery
    found when it came back, its `before_on` or its decline) and `resumed` (`after_on`);
    plus `paused_free` (free once the block went back for the central) and `block`, the
    allocation the lamp then made (`ok on block=`). From the last pause, as grade_cycle
    judges; a field cycle that never paused has only `before`."""
    out: dict = {}
    for e in ev:
        if e.get("heap") == "now":
            out["before"] = (e["free"], e["largest"])
            break
    pauses = [i for i, e in enumerate(ev) if "paused_free" in e]
    if not pauses:
        return out
    last = pauses[-1]
    out["paused_free"] = ev[last]["paused_free"]  # the pause line's, once the block is freed
    for e in ev[last + 1 :]:
        if "after_visit" not in out and (e.get("heap") == "before_on" or "discovery_off" in e):
            out["after_visit"] = (e["free"], e["largest"])
        elif e.get("heap") == "after_on" and "resumed" not in out:
            out["resumed"] = (e["free"], e["largest"])
        elif "ok_on" in e and "block" not in out:
            out["block"] = e["ok_on"]
    return out


HEAP_POISON_OVERHEAD = 12  # the C6 heap's poisoning head + tail on every allocation
_TLSF_SL_LOG2 = 5  # IDF's TLSF: 32 second-level classes per power of two


def tlsf_need(block: int) -> int:
    """The smallest free block that can serve a `block`-byte malloc on the C6 (IDF TLSF):
    the request plus poisoning, rounded up to a class start, since malloc searches from the
    class at or above the request (a free block is filed under its class floor). A request
    that isn't a class start can't reuse a hole of its own size: the hole is filed one class
    lower (the stuck lamp #1741 fixed)."""
    size = block + HEAP_POISON_OVERHEAD
    step = 1 << max(size.bit_length() - 1 - _TLSF_SL_LOG2, 0)
    return (size + step - 1) // step * step


def heap_margin(cycles: list[dict], needed: int) -> dict:
    """The run's tightest cycle: the smallest largest-free-block found after a visit, and
    what it left over what the lamp's allocation needs (`ok on block=`, else `needed`).
    `largest` is what IDF reports, a block's class floor less the poisoning (what one
    malloc is sure to get), so the need is put in the same terms: tlsf_need(block) less the
    poisoning. 0 = exactly enough (#1741's block back in its own hole)."""
    seen = [
        (c["heap"]["after_visit"][1], c["heap"].get("block", needed), c["cycle"])
        for c in cycles
        if c.get("heap", {}).get("after_visit")
    ]
    if not seen:
        return {}
    largest, block, cycle = min(seen)
    need = tlsf_need(block) - HEAP_POISON_OVERHEAD
    return {
        "after_visit_largest_min": largest,
        "block": block,
        "needs_largest": need,
        "margin": largest - need,
        "cycle": cycle,
    }


# The lamp logs "central gone" (discovery resuming) up to ~0.6 s before its `[ble] link
# state` line for the same disconnect: a resume counts as "while held" only this much
# earlier than the link's end.
LOG_SKEW_MS = 1500


def grade_cycle(
    kind: str,
    ev: list[dict],
    session_open: bool,
    hold_out: str,
    linked: bool = True,
    bare_paused: bool = False,
) -> dict:
    """What one cycle showed, from its serial events (in order) and the hold's output.

    `ev` runs from the cycle's start to the end of its resume wait.
    field: a central pauses discovery on its first setup use, not on connecting (#1719,
      mesh_disc_pause.h). `linked` = the bare link came up; `bare_paused` = discovery paused
      before the app's session arrived (it must not). The lamp must end the bare link
      (disc 0x16) when the app's wss session starts. The session may pause discovery while
      the link is up (a TLS client with a central connected), and the rig's BlueZ may connect
      again at once (a pending connect; a phone does not), which with the session open pauses
      it until the hold ends; so after the LAST pause the lamp must listen again by itself.
      With no pause at all the block was never freed: the lamp must simply have stayed
      listening.
    kiosk: from the last pause (bleak's connect retries can pause, resume and pause
      first). The lamp keeps the link; discovery resumes only when it ends."""
    pauses = [i for i, e in enumerate(ev) if "paused_free" in e]
    g: dict = {"kind": kind, "paused": bool(pauses), "session_open": session_open}
    if kind == "field" and not linked:
        g["infra"] = "the bare BLE link never connected"
        return g
    if not pauses and kind != "field":
        g["infra"] = "the BLE link never paused discovery (no central connected)"
        return g
    last = pauses[-1] if pauses else None
    seg = ev if kind == "field" else ev[last + 1 :]
    drops = [e for e in seg if e.get("ble_connected") is False]
    g["declined"] = next((e for e in seg if "discovery_off" in e), None)
    g["retries"] = next((e["room_again_after"] for e in seg if "room_again_after" in e), 0)
    if last is None:  # field, never paused: listening unless discovery went off
        g["resumed"] = not any("discovery_off" in e or "fail_on" in e for e in ev)
    else:
        g["resumed"] = any("discovery_on" in e for e in ev[last + 1 :])
    problems = []
    if not session_open:
        problems.append("the app's wss session did not open")
    if kind == "field":
        g["dropped_by_lamp"] = any(e["disc"] == DISC_LOCAL_HOST for e in drops)
        if not g["dropped_by_lamp"]:
            problems.append("the lamp did not end the bare BLE link at the wss handshake")
        if bare_paused:
            problems.append(BARE_PAUSED)
    else:
        drop = drops[0] if drops else None
        on = next((e for e in seg if "discovery_on" in e), None)
        g["dropped_by_lamp"] = drop is not None and drop["disc"] == DISC_LOCAL_HOST
        g["player_used"] = "ble-hold: player used" in hold_out
        g["link_kept"] = "dropped=0" in hold_out and not g["dropped_by_lamp"]
        # Judged only against the lamp's own link-end line: graded before that line arrived
        # (train 1226-437, rig-4: 202 ms after the resume), a missing line is not a held link.
        g["link_end_seen"] = drop is not None
        g["resumed_while_held"] = (
            on is not None
            and drop is not None
            and on.get("ms", 0) < drop.get("ms", 0) - LOG_SKEW_MS
        )
        if not g["player_used"]:
            problems.append("the player session got no reply over BLE")
        if not g["link_kept"]:
            problems.append("the lamp ended a live player session")
        if g["resumed_while_held"]:
            problems.append("discovery resumed while the central was connected")
        if not g["link_end_seen"]:
            problems.append(LINK_END_MISSING)
    if not g["resumed"]:
        problems.append(NOT_RESUMED)
    g["problems"] = problems
    return g


FLOOR = 24 * 1024  # the player's heap floor (main.cpp kHeapFloor)
_PN = re.compile(r"\[player-netstack\] map=\d+ leds heap=(\d+) max=\d+ min=(\d+)")
_FREE = re.compile(r"(?:\bheap=|\bfree=|internal=)(\d+)")


def heap_floor_check(setup_lines: list[str], cycle_lines: list[str]) -> dict:
    """The lamp's minimum free heap before and after the cycles (its periodic
    `[player-netstack] ... min=` line) and the lowest free heap any line showed during
    them. The minimum is since boot, so a dip in setup (an upload's borrow) shows before
    the cycles too: the floor is breached in the cycles only if it fell during them."""
    before = [int(m.group(2)) for t in setup_lines if (m := _PN.search(t))]
    cyc = [t for t in cycle_lines]
    after = [int(m.group(2)) for t in cyc if (m := _PN.search(t))]
    start = before[-1] if before else None
    end = after[-1] if after else start
    seen = [int(m.group(1)) for t in cyc for m in _FREE.finditer(t)]
    breached = end is not None and end < FLOOR and (start is None or end < start)
    return {
        "min_ever_start": start,
        "min_ever_end": end,
        "lowest_free_seen": min(seen, default=None),
        "floor_breached": breached,
    }
