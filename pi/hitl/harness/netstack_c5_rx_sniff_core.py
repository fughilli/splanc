"""Pure verdict logic for the netstack ESP32-C5 M1 test (hitl_netstack_c5_rx_sniff.py).

The firmware (//firmware/netstack:c5_rx_sniff) runs the checks on the device and prints
one ``M1 VERDICT PASS|FAIL ...`` line plus a ``RESULT key=value ...`` summary. This module
parses them and re-checks the summary on the host, so a firmware that printed PASS with
numbers that don't support it still fails. See docs/design/netstack-c5-port.md, M1.
"""

from __future__ import annotations

import re

VERDICT = re.compile(r"M1 VERDICT (PASS|FAIL)\b(.*)")
_RESULT = re.compile(r"\bRESULT\b(.*)")
_KV = re.compile(r"(\w+)=(-?\d+)(?:\s*\((\d+)/(\d+)\))?(?:/(\d+))?")

# The RX vector header the C5 MAC (version 3) puts in front of each frame:
# sizeof(esp_wifi_rxctrl_t) for CONFIG_SOC_WIFI_MAC_VERSION_NUM == 3. The C6 (v2) has 92.
EXPECTED_HDR_OFF = 64
MIN_BEACONS = 10


def parse_result(log: str) -> dict[str, int] | None:
    """The last ``RESULT`` line as ints. ``hdr_off=64 (n/m)`` adds hdr_n/hdr_of;
    ``bss_matched=a/b`` adds bss_ref."""
    lines = [m.group(1) for m in map(_RESULT.search, log.splitlines()) if m]
    if not lines:
        return None
    out: dict[str, int] = {}
    for m in _KV.finditer(lines[-1]):
        key, val = m.group(1), int(m.group(2))
        out[key] = val
        if m.group(3) is not None:
            out[key + "_n"], out[key + "_of"] = int(m.group(3)), int(m.group(4))
        if m.group(5) is not None:
            out[key + "_ref"] = int(m.group(5))
    return out


def verdict(log: str) -> tuple[str, str]:
    """("PASS"|"FAIL", reason) from the device log."""
    v = [m for m in map(VERDICT.search, log.splitlines()) if m]
    if not v:
        return "FAIL", "no 'M1 VERDICT' line in the serial log (did the app boot?)"
    if v[-1].group(1) != "PASS":
        return "FAIL", "device: " + v[-1].group(2).strip()
    r = parse_result(log)
    if r is None:
        return "FAIL", "device said PASS but printed no RESULT line"
    beacons = r.get("beacons", 0)
    if beacons < MIN_BEACONS:
        return "FAIL", f"only {beacons} beacons in our ring (< {MIN_BEACONS})"
    if r.get("hdr_off") != EXPECTED_HDR_OFF:
        return "FAIL", f"RX vector header {r.get('hdr_off')} B, expected {EXPECTED_HDR_OFF}"
    if r.get("hdr_off_n", 0) * 10 < beacons * 9:
        return "FAIL", "header offset not stable across beacons"
    ok, n = r.get("integ_ok", 0), r.get("integ_n", 0)
    if n == 0 or ok * 10 < n * 9:
        return "FAIL", f"well-formed beacons {ok}/{n} (< 90%)"
    if r.get("bss_matched_ref", 0) > 0 and r.get("bss_matched", 0) == 0:
        return "FAIL", "no reference BSSID in our ring"
    if r.get("vendor_during", 0) != 0:
        return "FAIL", f"vendor received {r['vendor_during']} frames after the hijack"
    return "PASS", (
        f"{beacons} beacons in our ring, header {r['hdr_off']} B, well-formed {ok}/{n}, "
        f"BSSIDs {r.get('bss_matched', 0)}/{r.get('bss_matched_ref', 0)}"
    )
