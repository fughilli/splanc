"""Pure logic for the netstack ESP32-C5 M3 test (hitl_netstack_c5_sta.py).

The firmware (//firmware/netstack:c5_sta_probe) joins the rig's WPA2-PSK AP as a station
on our own MAC rings and prints ``M3 VERDICT PASS|FAIL ...`` plus an ``M3 RESULT
key=value ...`` summary, which this module re-checks on the host. It also builds the
ACK-against-signal report: the board's ``ACKRATE`` (per TX rate) and ``ACKBIN`` (per
2 dB of the AP's signal at our receiver) lines, joined with the AP's own counters for
our station read at each ``SYNC`` point. A frame the AP counted but whose ACK we missed
is then told apart from a frame the AP never received. See
docs/design/netstack-c5-port.md, milestone M3.
"""

from __future__ import annotations

import re

VERDICT = re.compile(r"M3 VERDICT (PASS|FAIL)\b(.*)")
_RESULT = re.compile(r"\bM3 RESULT\b(.*)")
_ACKRATE = re.compile(r"\bACKRATE\b(.*)")
_ACKBIN = re.compile(r"\bACKBIN rssi=(-?\d+) sent=(\d+) acked=(\d+)")
_SYNC = re.compile(r"\bSYNC (r\d+) ip=(\d+\.\d+\.\d+\.\d+)")
_KV = re.compile(r"(\w+)=(-?\d+)(?:/(\d+))?")

MIN_PINGS = 3  # of 5: the pairwise CCMP round trip
AP_FIELDS = ("signal_dbm", "signal_avg_dbm", "rx_packets", "tx_packets", "tx_retries", "tx_failed")


def _kv(text: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for m in _KV.finditer(text):
        out[m.group(1)] = int(m.group(2))
        if m.group(3) is not None:
            out[m.group(1) + "_of"] = int(m.group(3))
    return out


def parse_result(log: str) -> dict[str, int] | None:
    """The last ``M3 RESULT`` line as ints; ``a=x/y`` adds ``a_of=y``."""
    lines = [m.group(1) for m in map(_RESULT.search, log.splitlines()) if m]
    return _kv(lines[-1]) if lines else None


def parse_ackrate(log: str) -> list[dict]:
    """``ACKRATE`` lines in order: rate (str) plus sent/acked/timeout/other/ap_rssi_avg."""
    out = []
    for m in map(_ACKRATE.search, log.splitlines()):
        if not m:
            continue
        rate = re.search(r"\brate=(\S+)", m.group(1))
        row = _kv(m.group(1))
        row["rate"] = rate.group(1) if rate else "?"
        out.append(row)
    return out


def parse_ackbins(log: str) -> list[tuple[int, int, int]]:
    """``ACKBIN`` lines as (rssi_dbm, sent, acked), lowest signal first."""
    rows = [tuple(int(g) for g in m.groups()) for m in map(_ACKBIN.search, log.splitlines()) if m]
    return sorted(rows)


def sync_ip(line: str) -> tuple[str, str] | None:
    """(tag, ip) from a board ``SYNC <tag> ip=a.b.c.d`` line, else None."""
    m = _SYNC.search(line)
    return (m.group(1), m.group(2)) if m else None


def station(report: dict, mac: str | None = None) -> dict | None:
    """Our station's counters (AP_FIELDS) from a wifi_stations() report: the one
    station the reservation owns, or the one with `mac`."""
    sts = report.get("stations") or []
    if mac:
        sts = [s for s in sts if str(s.get("mac", "")).lower() == mac.lower()]
    if len(sts) != 1:
        return None
    return {k: sts[0].get(k) for k in AP_FIELDS}


def ap_rows(ackrate: list[dict], snaps: dict[str, dict | None]) -> list[dict]:
    """Per block (TX rate, gap, power): the board's sent/acked joined with the AP's counters between the
    SYNC point before that rate (r<k>) and the one after (r<k+1>): how many frames the AP
    received (rx_packets delta) and its signal for us. None where a snapshot is missing."""
    rows = []
    for k, r in enumerate(ackrate):
        a, b = snaps.get(f"r{k}"), snaps.get(f"r{k + 1}")
        row = {
            "rate": r.get("rate"),
            "gap_ms": r.get("gap_ms"),
            "pwr": r.get("pwr"),
            "sent": r.get("sent"),
            "acked": r.get("acked"),
            "ap_rssi_at_us": r.get("ap_rssi_avg"),
            "ap_rx": None,
            "our_signal_at_ap": None,
            "our_signal_avg_at_ap": None,
        }
        if a and b and a.get("rx_packets") is not None and b.get("rx_packets") is not None:
            row["ap_rx"] = b["rx_packets"] - a["rx_packets"]
            # The signal of our last frame (the block's own power); the AP's average lags
            # across blocks.
            row["our_signal_at_ap"] = b.get("signal_dbm")
            row["our_signal_avg_at_ap"] = b.get("signal_avg_dbm")
        rows.append(row)
    return rows


def verdict(log: str) -> tuple[str, str]:
    """("PASS"|"FAIL", reason) from the device log."""
    v = [m for m in map(VERDICT.search, log.splitlines()) if m]
    if not v:
        return "FAIL", "no 'M3 VERDICT' line in the serial log (did the app boot?)"
    if v[-1].group(1) != "PASS":
        return "FAIL", "device: " + v[-1].group(2).strip()
    r = parse_result(log)
    if r is None:
        return "FAIL", "device said PASS but printed no M3 RESULT line"
    if r.get("aes") != 7:
        return "FAIL", f"AES self-test {r.get('aes')} (want 7: encrypt, decrypt, hardware)"
    if r.get("auth") != 0 or r.get("assoc") != 0:
        return "FAIL", f"auth status {r.get('auth')}, assoc status {r.get('assoc')}"
    if r.get("keys") != 1 or r.get("gtk_len") != 16:
        return "FAIL", f"4-way handshake: keys={r.get('keys')} gtk_len={r.get('gtk_len')}"
    if r.get("leased") != 1:
        return "FAIL", "no DHCP lease"
    pings, n = r.get("pings", 0), r.get("pings_of", 0)
    if pings < MIN_PINGS:
        return "FAIL", f"{pings}/{n} pings answered (< {MIN_PINGS})"
    att, acked = r.get("tx_attempts", 0), r.get("tx_acked", 0)
    return "PASS", (
        f"joined in {r.get('join_ms')} ms (WPA2, CCMP group key), DHCP lease, "
        f"{pings}/{n} pings, hardware AES; {acked}/{att} transmit attempts ACKed "
        f"(measured), AP at {r.get('ap_rssi_avg')} dBm"
    )
