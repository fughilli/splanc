"""Pure logic of hitl_c3_boot.py: what a good ESP32-C3 boot looks like on the console."""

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


def verdict(console: str, heard: bool | None) -> list[str]:
    """Why the boot fails; empty = pass. `heard`: the rig's Bluetooth saw the board (None: the
    firmware never said it advertises, so nobody listened)."""
    why = []
    panics = [a or b for a, b in _PANIC.findall(console or "")]
    if panics:
        why.append(f"{len(panics)} panic(s), first: {panics[0]}")
    resets = [
        name for code, name in _RESET.findall(console or "") if int(code, 16) not in _OWN_RESETS
    ]
    if resets:
        why.append(f"{len(resets)} unexpected reset(s), first: {resets[0]}")
    if _BOOTED not in (console or ""):
        why.append("setup() never finished")
    if heard is None:
        why.append("Bluetooth never started")
    elif not heard:
        why.append("not heard over Bluetooth")
    return why
