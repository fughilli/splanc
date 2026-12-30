"""Pure half of hitl_safe_start.py (safe_start_gate): what the lamp says and how it is judged.
Unit-tested in //pi/hitl/tests:hitl_test (test_safe_start_gate_core.py)."""

from __future__ import annotations

import re
from typing import Any

BUNDLE = "_main/firmware/player_app/esp32c6_ota_testkey_meshdev_flashbundle.tar"

# main.cpp SafeFault.
FAULTS = {
    1: "a crash before anything is up",
    2: "a crash 8 s after boot",
    3: "a hang until the watchdog",
    4: "neither Bluetooth nor the network stack",
}
NO_WAY_OUT, CRASH = 1, 2  # SafeStart.Reason
REASON = {1: CRASH, 2: CRASH, 3: CRASH, 4: NO_WAY_OUT}
# Three starts of 90 s without a way out, their boots, and some room.
LIMIT_S = 360.0

LEASE = re.compile(r"(?:DHCP LEASE ACQUIRED.*?IP\s+|TCP LISTEN on\s+)(\d{1,3}(?:\.\d{1,3}){3})")
_START = re.compile(r"\[boot\] reset_reason=")


_BLE = re.compile(r"advertising\b.*?\bas\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")


def flash_cmd(image: str, monitor_s: int) -> str:
    """The rig command that wipes the board, flashes `image` and reads its console for a while."""
    return (
        f"HITL_FLASH_MONITOR=full hitl-flash {image} "
        f"--erase-fs --monitor --monitor-seconds {monitor_s}"
    )


def flash_output(stdout: str | bytes | None, stderr: str | bytes | None) -> str:
    """The tails of what a flash printed. Its own errors (a missing bundle, the port) are on stderr."""

    def tail(x: str | bytes | None) -> str:
        text = x.decode(errors="replace") if isinstance(x, bytes) else (x or "")
        return text.strip()[-3000:]

    out, err = tail(stdout), tail(stderr)
    return "\n".join(x for x in (out, err and f"[stderr] {err}") if x) or "(it printed nothing)"


def ble_address(log: str) -> str:
    m = _BLE.search(log)
    return m.group(1).lower() if m else ""


def last_lease(lines: list[str]) -> str:
    for x in reversed(lines):
        if m := LEASE.search(x):
            return m.group(1)
    return ""


def starts(lines: list[str]) -> int:
    """Boots of the player in these console lines."""
    return sum(1 for x in lines if _START.search(x))


def welcome_dict(w: Any, hw: Any, loader: bool) -> dict:
    s = w.safe_start if w.HasField("safe_start") else None
    return {
        "loader": loader,
        "name": w.device_name,
        "safe": (
            {"reason": int(s.reason), "off": list(s.off), "failed": s.failed_starts} if s else None
        ),
        "led_count": hw.channels[0].led_count if hw is not None and hw.channels else None,
        "led_capacity": hw.led_capacity if hw is not None else None,
    }


def judge_safe(w: dict, fault: int, name: str, leds: int) -> list[str]:
    """What is wrong with the welcome of a safe start after `fault`; [] = nothing."""
    s, why = w["safe"], []
    if not s:
        return ["the app isn't told about the safe start"]
    if s["reason"] != REASON[fault]:
        why.append(f"reason {s['reason']}, not {REASON[fault]}")
    if s["failed"] != 3:
        why.append(f"{s['failed']} failed starts, not 3")
    for what in ("leds", "effect"):
        if what not in s["off"]:
            why.append(f"'{what}' isn't in what is off: {s['off']}")
    if w["name"] != name:
        why.append(f"the name is lost: {w['name']!r}")
    if w["led_count"] != leds:
        why.append(f"the saved LED count is lost: {w['led_count']}")
    if not w["led_capacity"] or w["led_capacity"] >= leds:
        why.append(f"LED buffers not small: {w['led_capacity']}")
    return why


async def rename(link: Any, name: str) -> None:
    import time

    import ota_core as oc

    await link.open(time.monotonic() + 60)
    try:
        await oc.rpc(link, oc.client(set_device_name=oc.pb.SetDeviceName(name=name)), "welcome")
    finally:
        await link.close()
