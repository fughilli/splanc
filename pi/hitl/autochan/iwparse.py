"""Parsers for the `iw` text output hitl-autochan reads.

`iw` has no stable machine-readable output, so these parse the human format of
iw 6.x (the version on the rigs). Each parser is tolerant: unknown lines are
ignored and missing fields stay None, because the fields differ by driver
(brcmfmac on the Pi 5 rigs reports no tx retries or signal per station; the
out-of-tree rtw89_8851bu on rig-4/5 reports no survey data at all).
"""

from __future__ import annotations

import dataclasses
import re
from typing import Optional


def freq_to_channel(freq_mhz: float) -> Optional[int]:
    """2.4 GHz frequency in MHz to channel number (1..14); None for other bands."""
    f = int(round(freq_mhz))
    if f == 2484:
        return 14
    if 2412 <= f <= 2472 and (f - 2407) % 5 == 0:
        return (f - 2407) // 5
    return None


def channel_to_freq(channel: int) -> int:
    if channel == 14:
        return 2484
    return 2407 + 5 * channel


@dataclasses.dataclass
class SurveyEntry:
    freq: int
    in_use: bool = False
    noise_dbm: Optional[int] = None
    active_ms: Optional[int] = None
    busy_ms: Optional[int] = None
    rx_ms: Optional[int] = None
    tx_ms: Optional[int] = None

    @property
    def channel(self) -> Optional[int]:
        return freq_to_channel(self.freq)


_SURVEY_FIELDS = {
    "noise": "noise_dbm",
    "channel active time": "active_ms",
    "channel busy time": "busy_ms",
    "channel receive time": "rx_ms",
    "channel transmit time": "tx_ms",
}


def parse_survey(text: str) -> list[SurveyEntry]:
    """Parse `iw dev <if> survey dump`."""
    out: list[SurveyEntry] = []
    cur: Optional[SurveyEntry] = None
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("Survey data from"):
            cur = None
            continue
        if line.startswith("frequency:"):
            m = re.match(r"frequency:\s+(\d+(?:\.\d+)?)\s*MHz(.*)", line)
            if not m:
                continue
            cur = SurveyEntry(freq=int(float(m.group(1))), in_use="in use" in m.group(2))
            out.append(cur)
            continue
        if cur is None or ":" not in line:
            continue
        key, _, val = line.partition(":")
        attr = _SURVEY_FIELDS.get(key.strip())
        if attr is None:
            continue
        m = re.match(r"\s*(-?\d+)", val)
        if m:
            setattr(cur, attr, int(m.group(1)))
    return out


@dataclasses.dataclass
class Bss:
    bssid: str
    freq: Optional[int] = None
    signal_dbm: Optional[float] = None
    ssid: str = ""
    primary_channel: Optional[int] = None
    station_count: Optional[int] = None
    utilization: Optional[int] = None  # QBSS load channel utilisation, 0..255

    @property
    def channel(self) -> Optional[int]:
        if self.primary_channel is not None and 1 <= self.primary_channel <= 14:
            return self.primary_channel
        if self.freq is not None:
            return freq_to_channel(self.freq)
        return None


def parse_scan(text: str) -> list[Bss]:
    """Parse `iw dev <if> scan [ap-force]` or `scan dump`."""
    out: list[Bss] = []
    cur: Optional[Bss] = None
    for raw in text.splitlines():
        m = re.match(r"^BSS ([0-9a-fA-F:]{17})", raw)
        if m:
            cur = Bss(bssid=m.group(1).lower())
            out.append(cur)
            continue
        if cur is None:
            continue
        line = raw.strip()
        if line.startswith("freq:"):
            m = re.match(r"freq:\s*(\d+(?:\.\d+)?)", line)
            if m:
                cur.freq = int(float(m.group(1)))
        elif line.startswith("signal:"):
            m = re.match(r"signal:\s*(-?\d+(?:\.\d+)?)", line)
            if m:
                cur.signal_dbm = float(m.group(1))
        elif line.startswith("SSID:") and raw.startswith("\tSSID:"):
            cur.ssid = line[len("SSID:") :].strip()
        elif line.startswith("DS Parameter set: channel"):
            m = re.search(r"channel\s+(\d+)", line)
            if m and cur.primary_channel is None:
                cur.primary_channel = int(m.group(1))
        elif line.startswith("* primary channel:"):
            m = re.search(r"(\d+)", line)
            if m:
                cur.primary_channel = int(m.group(1))
        elif line.startswith("* station count:"):
            m = re.search(r"(\d+)", line)
            if m:
                cur.station_count = int(m.group(1))
        elif line.startswith("* channel utilisation:"):
            m = re.search(r"(\d+)/255", line)
            if m:
                cur.utilization = int(m.group(1))
    return out


@dataclasses.dataclass
class Station:
    mac: str
    inactive_ms: Optional[int] = None
    rx_packets: Optional[int] = None
    tx_packets: Optional[int] = None
    tx_retries: Optional[int] = None
    tx_failed: Optional[int] = None
    signal_dbm: Optional[int] = None
    tx_bitrate_mbps: Optional[float] = None
    rx_bitrate_mbps: Optional[float] = None
    connected_s: Optional[int] = None


_STA_INT = {
    "inactive time": "inactive_ms",
    "rx packets": "rx_packets",
    "tx packets": "tx_packets",
    "tx retries": "tx_retries",
    "tx failed": "tx_failed",
    "signal": "signal_dbm",
    "connected time": "connected_s",
}
_STA_RATE = {"tx bitrate": "tx_bitrate_mbps", "rx bitrate": "rx_bitrate_mbps"}


def parse_stations(text: str) -> list[Station]:
    """Parse `iw dev <if> station dump`."""
    out: list[Station] = []
    cur: Optional[Station] = None
    for raw in text.splitlines():
        m = re.match(r"^Station ([0-9a-fA-F:]{17})", raw)
        if m:
            cur = Station(mac=m.group(1).lower())
            out.append(cur)
            continue
        if cur is None or ":" not in raw:
            continue
        key, _, val = raw.strip().partition(":")
        key = key.strip()
        if key in _STA_INT:
            m = re.match(r"\s*(-?\d+)", val)
            if m:
                setattr(cur, _STA_INT[key], int(m.group(1)))
        elif key in _STA_RATE:
            m = re.match(r"\s*(\d+(?:\.\d+)?)\s*MBit/s", val)
            if m:
                setattr(cur, _STA_RATE[key], float(m.group(1)))
    return out


def parse_iface_channel(text: str) -> Optional[int]:
    """The operating channel from `iw dev <if> info`."""
    m = re.search(r"channel\s+(\d+)\s+\((\d+)\s*MHz\)", text)
    return int(m.group(1)) if m else None
