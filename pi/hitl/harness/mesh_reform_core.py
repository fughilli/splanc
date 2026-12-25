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


def events(lines: list[str]) -> list[dict]:
    """The heap/on/off/discovery lines in order, parsed."""
    out: list[dict] = []
    for t in lines:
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
    return out


DISC_LOCAL_HOST = 0x16  # HCI: connection terminated by the local host (the lamp ended it)
NOT_RESUMED = "not listening again in time after the central went"
BARE_PAUSED = "a bare BLE link paused discovery (only a central's setup may, #1719)"


def grade_cycle(
    kind: str,
    ev: list[dict],
    session_open: bool,
    hold_out: str,
    linked: bool = True,
    bare_paused: bool = False,
) -> dict:
    """What one cycle showed, from its serial events (in order) and the hold's output.

    `ev` runs from the cycle's start to the end of its resume wait. The judged pause is the
    last one (bleak's connect retries can pause, resume and pause again first); everything
    after it is the cycle proper.

    Field (#1719: a central pauses discovery on its first setup use, not on connecting):
    `linked` = the bare link came up, `bare_paused` = discovery paused before the app's
    session arrived (it must not). The session may pause it while the link is still up (a TLS
    client with a central connected); then the lamp must listen again by itself. With no
    pause at all the block was never freed: the lamp must simply have stayed listening."""
    last = max((i for i, e in enumerate(ev) if "paused_free" in e), default=None)
    g: dict = {"kind": kind, "paused": last is not None, "session_open": session_open}
    if kind == "field" and not linked:
        g["infra"] = "the bare BLE link never connected"
        return g
    if last is None and kind != "field":
        g["infra"] = "the BLE link never paused discovery (no central connected)"
        return g
    after = ev[last + 1 :] if last is not None else ev
    drop = next((i for i, e in enumerate(after) if e.get("ble_connected") is False), None)
    on = next((i for i, e in enumerate(after) if "discovery_on" in e), None)
    g["dropped_by_lamp"] = drop is not None and after[drop]["disc"] == DISC_LOCAL_HOST
    g["declined"] = next((e for e in after if "discovery_off" in e), None)
    g["retries"] = next((e["room_again_after"] for e in after if "room_again_after" in e), 0)
    g["resumed"] = on is not None
    if last is None:  # field, never paused: the lamp stayed listening unless it went off
        g["resumed"] = not any("discovery_off" in e or "fail_on" in e for e in ev)
    if kind == "kiosk":
        g["player_used"] = "ble-hold: player used" in hold_out
        g["link_kept"] = "dropped=0" in hold_out and not g["dropped_by_lamp"]
        g["resumed_while_held"] = on is not None and (drop is None or on < drop)
    problems = []
    if not session_open:
        problems.append("the app's wss session did not open")
    if kind == "field" and not g["dropped_by_lamp"]:
        problems.append("the lamp did not end the bare BLE link at the wss handshake")
    if kind == "field" and bare_paused:
        problems.append(BARE_PAUSED)
    if kind == "kiosk":
        if not g["player_used"]:
            problems.append("the player session got no reply over BLE")
        if not g["link_kept"]:
            problems.append("the lamp ended a live player session")
        if g["resumed_while_held"]:
            problems.append("discovery resumed while the central was connected")
    if not g["resumed"]:
        problems.append(NOT_RESUMED)
    g["problems"] = problems
    return g
