"""Pure verdict + helpers for the kiosk v2 visitor HITL gate (hitl_kiosk_visitor.py,
docs/design/kiosk-mode.md "Visitors").

The run is graded like kiosk_core: PASS only when the DUT was reached, every check ran and
held, and no phase was cut short (D-648: never a SKIP).
"""

from __future__ import annotations

import kiosk_core
from kiosk_core import (  # noqa: F401
    FAIL,
    PASS,
    Check,
    Run,
    failures,
    near,
    refused,
    uniform,
    verdict,
)

PHASES = (
    "setup",
    "enable",
    "pass",
    "effects",
    "scratch",
    "return",
    "back",
    "rotate",
    "ai_off",
    "adv",
    "takeover",
    "driver",
)

# The scan response's kiosk marker: Manufacturer Specific Data, company id 0xFFFF, then 'K'
# and the flags byte (firmware/netstack/src/hci.rs scan_rsp).
KIOSK_COMPANY = 0xFFFF
ADV_ON, ADV_PASS, ADV_BUSY, ADV_MESH = 1, 2, 4, 8

# D-719: an idle BLE visitor is released after 60 s (kiosk_ffi.rs VISITOR_IDLE_MS); the tick
# runs every loop pass, the link supervision adds a little.
TAKEOVER_MIN_S, TAKEOVER_MAX_S = 55.0, 90.0


def kiosk_adv(manufacturer_data: dict) -> int | None:
    """The kiosk flags from bleak's AdvertisementData.manufacturer_data ({company: bytes},
    keys may arrive as str over JSON), or None without the marker."""
    for k, v in (manufacturer_data or {}).items():
        if int(k) != KIOSK_COMPANY:
            continue
        b = bytes.fromhex(v) if isinstance(v, str) else bytes(v)
        if len(b) >= 2 and b[0] == ord("K"):
            return b[1]
    return None


def kiosk_adv_reports(reports: list) -> int | None:
    """The kiosk flags from EVERY report a scan delivered for the DUT (each a
    manufacturer_data dict, oldest first): the latest report that carries the marker.

    One report is not enough. Since #1142 (firmware-v1.19.4) the advert carries the mesh
    presence beacon under the same company id 0xFFFF ('P', mesh-discovery-invite.md §5.1)
    and the scan response carries the kiosk marker ('K'). BlueZ keeps one ManufacturerData
    entry per company id, so a device's data is whichever of the two arrived last: an
    advert whose scan response was lost leaves 'P' there. A snapshot after the scan
    (bleak's discover()) then misses a marker that was on the air the whole time."""
    flags = None
    for md in reports or []:
        f = kiosk_adv(md)
        if f is not None:
            flags = f
    return flags


def faded(samples: list[float], to: float) -> bool:
    """A crossfade, not a cut: some sample in between, and the last one at `to`."""
    if not samples or not near(samples[-1], to, 0.05):
        return False
    return any(0.05 < s < 0.95 for s in samples)


# A visitor link that drops sooner than this was lost (radio), not released (D-719).
EARLY_DROP_S = 45.0


def takeover_ok(dt_s: float | None) -> bool:
    return dt_s is not None and TAKEOVER_MIN_S <= dt_s <= TAKEOVER_MAX_S


def error_code(reply: dict | None) -> str | None:
    if reply and reply.get("type") == "error":
        return reply.get("code")
    return None


def result_line(run: Run, fw: str | None = None) -> str:
    by_phase: dict[str, list[bool]] = {}
    for c in run.checks:
        by_phase.setdefault(c.phase, []).append(c.ok)
    parts = [f"{p}={sum(v)}/{len(v)}" for p in PHASES if (v := by_phase.get(p)) is not None]
    if run.skipped:
        parts.append("skipped=" + ",".join(run.skipped))
    return f"RESULT kiosk_visitor verdict={kiosk_core.verdict(run)} fw={fw} " + " ".join(parts)
