"""The reserved C6's default BLE name, derived from the board actually attached.

Catalogs key a DUT by its USB port, and the daemon fills HITL_ADAPTER_SERIAL from the
board attached there ({usb_serial}). The player firmware names itself "Led Widget
<6-hex>" from an FNV-1a hash of its Bluetooth MAC, which on an ESP32-C6 is the base MAC
(its USB-JTAG serial) + 2 (firmware/player_app/main.cpp). So the name follows a board
swap with no catalog change. A catalog can still pin HITL_DUT_BLE_NAME literally.
"""

from __future__ import annotations

import os
import re

_MAC = re.compile(r"^[0-9A-Fa-f]{2}([:-]?[0-9A-Fa-f]{2}){5}$")
BT_MAC_OFFSET = 2  # ESP32-C6: Bluetooth MAC = base MAC + 2


def name_from_serial(serial: str) -> str:
    """'Led Widget XXXXXX' for a C6 whose USB-JTAG serial (base MAC) is `serial`, or ''
    when it is not a MAC."""
    s = (serial or "").strip()
    if not _MAC.match(s):
        return ""
    base = int(re.sub(r"[^0-9A-Fa-f]", "", s), 16)
    bt = (base + BT_MAC_OFFSET) & 0xFFFFFFFFFFFF
    h = 2166136261
    for b in bt.to_bytes(6, "big"):
        h = ((h ^ b) * 16777619) & 0xFFFFFFFF
    return f"Led Widget {h & 0xFFFFFF:06X}"


def dut_ble_name(env=None) -> str:
    """HITL_DUT_BLE_NAME when the catalog pins one, else the name derived from
    HITL_ADAPTER_SERIAL; '' when neither is known."""
    env = os.environ if env is None else env
    pinned = (env.get("HITL_DUT_BLE_NAME") or "").strip()
    if pinned and "{" not in pinned:
        return pinned
    return name_from_serial(env.get("HITL_ADAPTER_SERIAL", ""))
