"""Pure logic for the XIAO ESP32-C6 RF-switch / antenna measurement (hitl_rf_antenna.py).

The Seeed XIAO ESP32-C6 routes its radio through an RF switch (GPIO3 powers it,
GPIO14 picks the on-board ceramic antenna or the U.FL connector;
docs/design/xiao-esp32c6.md). The tool sets each state from the DUT console and
samples the rig AP's view of the DUT (`iw station dump`: signal, tx/rx bitrate)
while a traffic loop (get_hardware_config RPCs over the DUT's wss) runs. This
module parses and summarises those samples and picks the antenna to leave the
board on. No hardware, no network; unit-tested in //pi/hitl/tests.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass, field
from typing import Iterable, Optional

# The console command for each phase ("asis" sends nothing: the firmware as flashed).
# Each phase is self-contained (console lines in order): an antenna phase powers the
# switch first, so a preceding rfsw-off phase can't leave it measured unpowered.
PHASES: dict[str, tuple[str, ...]] = {
    "asis": (),
    "rfsw-off": ("BOARD RFSW OFF",),
    "onboard": ("BOARD RFSW ON", "BOARD ANTENNA ONBOARD"),
    "external": ("BOARD RFSW ON", "BOARD ANTENNA EXTERNAL"),
}

# A phase whose median AP-side signal is below this, or that lost the station,
# has no usable link on that antenna (an open U.FL reads ~-80 dBm or drops off).
DEAD_LINK_DBM = -75.0
# The other antenna must beat on-board by this much (median AP-side signal) to be kept.
PREFER_MARGIN_DB = 3.0


@dataclass
class Phase:
    name: str
    signal: list[float] = field(default_factory=list)
    tx_mbps: list[float] = field(default_factory=list)
    rx_mbps: list[float] = field(default_factory=list)
    missing: int = 0  # samples where the station was not associated
    goodput_kbps: Optional[float] = None  # DUT -> rig wss goodput during the phase
    traffic_errors: int = 0


def _med(xs: Iterable[float]) -> Optional[float]:
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def add_station_sample(ph: Phase, st: Optional[dict]) -> None:
    """Fold one wifi_station() report (or None: not associated) into a phase."""
    if not st:
        ph.missing += 1
        return
    for key, dst in (
        ("signal_dbm", ph.signal),
        ("tx_bitrate_mbps", ph.tx_mbps),
        ("rx_bitrate_mbps", ph.rx_mbps),
    ):
        v = st.get(key)
        if isinstance(v, (int, float)):
            dst.append(float(v))


_BOARD = re.compile(r"\[board\] (\S+) \(([^)]*)\) rf_switch=(\S+) antenna=(\S+)")


def parse_board_line(text: str) -> Optional[dict]:
    """The last `[board] <name> (<how>) rf_switch=<s> antenna=<a>` line, as a dict."""
    m = _BOARD.findall(text or "")
    if not m:
        return None
    name, how, rf, ant = m[-1]
    return {"board": name, "how": how, "rf_switch": rf, "antenna": ant}


def summary(ph: Phase) -> dict:
    return {
        "phase": ph.name,
        "signal_dbm": _med(ph.signal),
        "tx_mbps": _med(ph.tx_mbps),
        "rx_mbps": _med(ph.rx_mbps),
        "samples": len(ph.signal),
        "missing": ph.missing,
        "signal_all": list(ph.signal),
        "tx_all": list(ph.tx_mbps),
        "goodput_kbps": ph.goodput_kbps,
        "traffic_errors": ph.traffic_errors,
    }


def link_ok(s: dict) -> bool:
    """A phase kept a usable link: associated for most samples, signal above the floor."""
    if s["samples"] == 0 or s["missing"] > s["samples"]:
        return False
    return s["signal_dbm"] is not None and s["signal_dbm"] >= DEAD_LINK_DBM


def pick_antenna(summaries: list[dict], prefer: Optional[str] = None) -> str:
    """The antenna to leave the board on: `prefer` if its link was usable, else the
    measured antenna with the stronger median AP-side signal, else on-board."""
    by = {s["phase"]: s for s in summaries if s["phase"] in ("onboard", "external")}
    if prefer in by and link_ok(by[prefer]):
        return prefer
    usable = [s for s in by.values() if link_ok(s)]
    if not usable:
        return "onboard"
    best = max(usable, key=lambda s: s["signal_dbm"])
    # The board's own default unless the other antenna is clearly better (a tie, or a
    # dB or two of noise, keeps on-board).
    on = by.get("onboard")
    if on and link_ok(on) and best["signal_dbm"] - on["signal_dbm"] < PREFER_MARGIN_DB:
        return "onboard"
    return best["phase"]


def fmt(v: Optional[float], unit: str = "") -> str:
    return "-" if v is None else f"{v:.1f}{unit}"


def result_line(s: dict) -> str:
    return (
        f"RESULT rf_antenna phase={s['phase']} signal={fmt(s['signal_dbm'], 'dBm')} "
        f"tx={fmt(s['tx_mbps'], 'Mb/s')} rx={fmt(s['rx_mbps'], 'Mb/s')} "
        f"goodput={fmt(s['goodput_kbps'], 'kB/s')} "
        f"samples={s['samples']} missing={s['missing']} traffic_errors={s['traffic_errors']}"
    )
