"""Pure logic of hitl_c3_boot.py: a good ESP32-C3 boot on the console, and effects that play."""

from __future__ import annotations

import re

# Resets the harness itself causes: power-on, and esptool / the monitor over USB.
_OWN_RESETS = {0x1, 0x15}
_RESET = re.compile(r"rst:0x([0-9a-f]+) \((\w+)\)")
_PANIC = re.compile(r"Guru Meditation Error: Core +\d+ panic'ed \(([^)]*)\)|(abort)\(\) was called")
_ADVERTISING = re.compile(r'\[ble\] advertising "([^"]*)" as ((?:[0-9a-f]{2}:){5}[0-9a-f]{2})')
_BOOTED = "[heap] boot done"


def advert(console: str) -> tuple[str, str] | None:
    """(name, address) the firmware says it advertises, or None."""
    m = _ADVERTISING.findall(console or "")
    return m[-1] if m else None


def crashes(console: str) -> list[str]:
    """Panics, and resets the harness didn't cause."""
    why = []
    panics = [a or b for a, b in _PANIC.findall(console or "")]
    if panics:
        why.append(f"{len(panics)} panic(s), first: {panics[0]}")
    resets = [
        name for code, name in _RESET.findall(console or "") if int(code, 16) not in _OWN_RESETS
    ]
    if resets:
        why.append(f"{len(resets)} unexpected reset(s), first: {resets[0]}")
    return why


def effects_verdict(
    steps: list[tuple[str, dict]], replies: list[dict], error: str | None, console: str
) -> list[str]:
    """Why playing the effects fails; empty = pass. `steps`: (effect it belongs to, message
    sent), `replies`: one per message that got one, `error`: why the exchange ended early."""
    why = crashes(console)
    for (effect, msg), reply in zip(steps, replies):
        if reply.get("type") == "error":
            why.append(f"{effect}: {msg['type']} refused: {reply.get('message')}")
    if error or len(replies) < len(steps):
        at = steps[min(len(replies), len(steps) - 1)]
        why.append(f"{at[0]}: no answer to {at[1]['type']}: {error or 'fewer answers than asked'}")
        return why
    for effect in dict.fromkeys(e for e, m in steps if m["type"] == "get_perf_report"):
        reports = [
            r for (e, m), r in zip(steps, replies) if e == effect and m["type"] == "get_perf_report"
        ]
        if not any(r.get("frameCyclesMean") for r in reports):
            why.append(f"{effect}: no frame was drawn")
    return why


def verdict(console: str, heard: bool | None) -> list[str]:
    """Why the boot fails; empty = pass. `heard`: the rig's Bluetooth saw the board (None: the
    firmware never said it advertises, so nobody listened)."""
    why = crashes(console)
    if _BOOTED not in (console or ""):
        why.append("setup() never finished")
    if heard is None:
        why.append("Bluetooth never started")
    elif not heard:
        why.append("not heard over Bluetooth")
    return why
