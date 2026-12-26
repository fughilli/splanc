"""Pure verdict logic for the netstack ESP32-C5 M2 test (hitl_netstack_c5_txrx.py).

The firmware (//firmware/netstack:c5_txrx_probe) transmits from our TX ring through the
C5's per-queue TX block and prints one ``M2 VERDICT PASS|FAIL ...`` line plus an
``M2 RESULT key=value ...`` summary. This module parses them and re-checks the summary
on the host, so a firmware that printed PASS with numbers that don't support it still
fails. It also collects the RX hand-over study (``STUDY_SUM`` lines) for the report.
See docs/design/netstack-c5-port.md, milestone M2.
"""

from __future__ import annotations

import re

VERDICT = re.compile(r"M2 VERDICT (PASS|FAIL)\b(.*)")
_RESULT = re.compile(r"\bM2 RESULT\b(.*)")
_STUDY = re.compile(r"\bSTUDY_SUM\b(.*)")
_KV = re.compile(r"(\w+)=(-?\d+)(?:/(\d+))?")

MIN_RESPONSES = 5  # probe responses to our MAC over both probe phases


def _kv(text: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for m in _KV.finditer(text):
        out[m.group(1)] = int(m.group(2))
        if m.group(3) is not None:
            out[m.group(1) + "_of"] = int(m.group(3))
    return out


def parse_result(log: str) -> dict[str, int] | None:
    """The last ``M2 RESULT`` line as ints; ``a=x/y`` adds ``a_of=y``."""
    lines = [m.group(1) for m in map(_RESULT.search, log.splitlines()) if m]
    return _kv(lines[-1]) if lines else None


def parse_study(log: str) -> dict[str, dict[str, int]]:
    """``STUDY_SUM`` lines by variant name (trials, took_at_once, took_later, never...)."""
    out: dict[str, dict[str, int]] = {}
    for m in map(_STUDY.search, log.splitlines()):
        if not m:
            continue
        name = re.search(r"\bname=(\S+)", m.group(1))
        if name:
            out[name.group(1)] = _kv(m.group(1))
    return out


def verdict(log: str) -> tuple[str, str]:
    """("PASS"|"FAIL", reason) from the device log."""
    v = [m for m in map(VERDICT.search, log.splitlines()) if m]
    if not v:
        return "FAIL", "no 'M2 VERDICT' line in the serial log (did the app boot?)"
    if v[-1].group(1) != "PASS":
        return "FAIL", "device: " + v[-1].group(2).strip()
    r = parse_result(log)
    if r is None:
        return "FAIL", "device said PASS but printed no M2 RESULT line"
    if r.get("map_ok") != 1:
        return "FAIL", "TX config words not where the C5 map puts them"
    done, of = r.get("tx_done", 0), r.get("tx_done_of", 0)
    if of == 0 or done != of:
        return "FAIL", f"{done}/{of} transmits completed"
    resp, retry = r.get("resp", 0), r.get("retry", 0)
    if resp < MIN_RESPONSES:
        return "FAIL", f"{resp} probe responses to our MAC (< {MIN_RESPONSES})"
    # Measured, not gated (radio-bound on this rig): the AP ACK rate and retried share.
    acked, n = r.get("ucast_acked", 0), r.get("ucast_acked_of", 0)
    ghost, gn = r.get("ghost_timeout", 0), r.get("ghost_timeout_of", 0)
    if gn == 0 or ghost != gn:
        return "FAIL", f"{ghost}/{gn} frames to a non-existent station timed out (want all)"
    missed, trials = r.get("handover_missed", 0), r.get("handover_missed_of", 0)
    if trials == 0 or missed:
        return "FAIL", f"the verified RX hand-over missed {missed}/{trials} times"
    if r.get("vendor_during", 0) != 0:
        return "FAIL", f"vendor received {r['vendor_during']} frames after the hijack"
    return "PASS", (
        f"{done} transmits completed, {resp} probe responses to us ({retry} retries), "
        f"ghost ACK timeouts {ghost}/{gn}, AP ACKed {acked}/{n} (measured), "
        f"RX hand-over took {trials}/{trials}"
    )
