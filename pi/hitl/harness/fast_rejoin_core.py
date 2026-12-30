"""Pure logic for the fast-rejoin HITL gate (hitl_fast_rejoin.py): parse a rejoin
probe's output (rejoin_probe.py, run on the rig) and grade the rounds.

The field outage this guards: after a lamp resets, the AP still holds the old
association for its (stable, factory) MAC for 30-80 s and ignores the new boot's
authentication until its inactivity timer reaps the stale station; the control link
was down for all of that. Two kinds of reset, two budgets:

  soft  a firmware-initiated restart (OTA handoff, resize, settings): the firmware
        says goodbye (disassoc + deauth while still associated) before resetting, so
        the AP drops the station at once and the next boot's auth is answered;
  hard  a reset the firmware never sees coming (crash, watchdog; the bench uses the
        rig's chip reset): no goodbye, but RTC memory survives, so the next boot carries
        its 802.11 sequence numbers on past the old association's;
  cold  the same with nothing carried (a power cut): the next boot must get past the
        stale station on its own (sequence jumps), or detect the unanswered auth quickly
        and rejoin on its alternate MAC.

Every round must be back on wss (TLS + upgrade + hello -> welcome) within its mode's
bound. Times are host-side seconds from the reset trigger (rejoin_probe.py).
"""

from __future__ import annotations

import json
import math
import re

PROBE_PREFIX = "PROBE_JSON "
SERIAL_BEGIN = "----- serial -----"
SERIAL_END = "----- end serial -----"

# Bounds (s from the reset trigger to a wss welcome), from the fix's measurements on
# hitl-rig-2 (brcmfmac AP) and hitl-rig-4 (USB dongle AP), every mode: p50 ~10 s, max
# 12.5 s. The join itself (first auth -> 4-way) takes under 50 ms; the rest is the boot
# path (vendor scan 2.5 s, boot RX check 1.2 s, PMK 1.5 s, DHCP 1.2 s, TLS listen +
# handshake ~2 s), and the slow rounds were lost DHCP DISCOVERs (1.2 s apart) on rig-4.
# 15 s allows two more of those; the outage this guards is >= 30 s (the AP's stale
# station). A gap round runs a whole first-boot path (no clock carry): +3 s; a deaf round
# adds the fallback's kFallbackMs (3 s) and a first DHCP exchange for the alternate MAC.
DEFAULT_BOUNDS = {
    "soft": 15.0,
    "hard": 15.0,
    "cold": 15.0,
    "gap": 18.0,
    "improv": 30.0,
    "deaf": 18.0,
    "m4loss": 15.0,
}

_MAC_RE = re.compile(r"MAC ([0-9a-f]{2}(?::[0-9a-f]{2}){5}) \((factory|random per boot)\)")
_ALT_RE = re.compile(
    r"\[join\] no auth response for (\d+) ms(?: \([^)]*\))? — (?:falling back to|switching to) (\S+) MAC "
    r"([0-9a-f:]{17})"
)
_AUTH_STALL_RE = re.compile(r"\[join\] no auth response after")
_ASSOC_STALL_RE = re.compile(r"join stalled in assoc")
_ASSOC_RETRY_RE = re.compile(r"\[join\] no association response")
_AP_DEAUTH_RE = re.compile(
    r"\[join\] AP (deauth|disassoc) \(reason=(\d+)\)|\*\*\* WiFi (DEAUTH|DISASSOC) \(reason=(\d+)\)"
)
_M4_AGAIN_RE = re.compile(r"\[join\] the AP repeated message 3")
_HANDSHAKE_TIMEOUT_RE = re.compile(r"\*\*\* WiFi DEAUTH \(reason=15\)")
_GOODBYE_RE = re.compile(r"\[wifi\] goodbye to the AP before restart")
_RESET_RE = re.compile(r"\[boot\] reset_reason=(\w+)")


def parse_probe(out: str) -> dict:
    """The probe's PROBE_JSON fields + a join summary from its serial capture."""
    out = out or ""
    r: dict = {}
    for line in out.splitlines():
        if line.startswith(PROBE_PREFIX):
            try:
                r = json.loads(line[len(PROBE_PREFIX) :])
            except ValueError:
                r = {"parse_error": line[:200]}
    serial = ""
    if SERIAL_BEGIN in out:
        serial = out.split(SERIAL_BEGIN, 1)[1].split(SERIAL_END, 1)[0]
    r["serial"] = serial
    r.update(summarize_serial(serial))
    return r


def summarize_serial(serial: str) -> dict:
    macs = _MAC_RE.findall(serial)
    alt = _ALT_RE.search(serial)
    reset = _RESET_RE.findall(serial)
    return {
        "mac": macs[-1][0] if macs else None,
        "mac_kind": macs[-1][1] if macs else None,
        "alt_mac": alt.group(3) if alt else None,
        "alt_after_ms": int(alt.group(1)) if alt else None,
        "auth_stalls": len(_AUTH_STALL_RE.findall(serial)),
        "assoc_stalls": len(_ASSOC_STALL_RE.findall(serial)) + len(_ASSOC_RETRY_RE.findall(serial)),
        "ap_deauths": len(_AP_DEAUTH_RE.findall(serial)),
        "m4_again": len(_M4_AGAIN_RE.findall(serial)),
        "handshake_timeouts": len(_HANDSHAKE_TIMEOUT_RE.findall(serial)),
        "goodbye": _GOODBYE_RE.search(serial) is not None,
        "reset_reason": reset[-1] if reset else None,
    }


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    v = sorted(values)
    return v[max(0, min(len(v) - 1, math.ceil(p / 100.0 * len(v)) - 1))]


def grade(rounds: list[dict], bounds: dict[str, float], min_rounds: int) -> dict:
    """PASS iff every mode ran at least `min_rounds` rounds with a wss baseline, and in
    every such round the DUT was back on wss within that mode's bound.

    A round whose pre-reset baseline failed proves nothing about the rejoin: it is not
    graded, but too few graded rounds FAIL (a DUT the bench can't reach is a bench
    fault to fix, never a SKIP; pi/hitl/ci/README.md)."""
    problems: list[str] = []
    bench: list[str] = []
    stats: dict[str, dict] = {}
    for mode, bound in bounds.items():
        mine = [r for r in rounds if r.get("mode") == mode]
        # A round whose fault injection the console never acknowledged (even after the
        # probe's re-send) timed something else: not graded, and a bench fault.
        lost = [r for r in mine if r.get("injection_lost")]
        graded = [r for r in mine if r.get("baseline") == "ok" and not r.get("injection_lost")]
        wss = [r["wss_s"] for r in graded if r.get("wss_s") is not None]
        lease = [r["lease_s"] for r in graded if r.get("lease_s") is not None]
        late = [i for i, r in enumerate(graded) if r.get("wss_s") is None or r["wss_s"] > bound]
        stats[mode] = {
            "rounds": len(mine),
            "graded": len(graded),
            "back": len(wss),
            "wss_p50_s": percentile(wss, 50),
            "wss_max_s": max(wss) if wss else None,
            "lease_p50_s": percentile(lease, 50),
            "lease_max_s": max(lease) if lease else None,
            "alt_mac_rounds": sum(1 for r in graded if r.get("alt_mac")),
            "bound_s": bound,
            "console_resends": sum(int(r.get("resends") or 0) for r in mine),
            "injections_lost": len(lost),
        }
        if lost:
            bench.append(
                f"{mode}: the DUT console lost {', '.join(str(r.get('injection_lost')) for r in lost)}"
                f" even after a re-send (rounds {[r.get('i') for r in lost]})"
            )
        if len(graded) < min_rounds and len(graded) + len(lost) < min_rounds:
            problems.append(
                f"{mode}: only {len(graded)}/{len(mine)} rounds had a wss baseline (need {min_rounds})"
            )
        if mode == "deaf":
            stuck = [
                i
                for i, r in enumerate(graded)
                if r.get("wss_s") is not None and not r.get("alt_mac")
            ]
            if stuck:
                # Back on wss without the ladder means the injection never took: the gate
                # would be timing an ordinary cold boot.
                problems.append(
                    f"deaf: {len(stuck)}/{len(graded)} rounds never left the factory MAC"
                )
        if mode == "m4loss":
            for what, bad in (
                (
                    "lost no message 4 (the injection never took)",
                    lambda r: not (r.get("m4_again") or r.get("handshake_timeouts")),
                ),
                (
                    "were thrown out by the AP (deauth reason 15)",
                    lambda r: r.get("handshake_timeouts"),
                ),
            ):
                n = sum(1 for r in graded if r.get("wss_s") is not None and bad(r))
                if n:
                    problems.append(f"m4loss: {n}/{len(graded)} rounds {what}")
        if late:
            worst = [graded[i].get("wss_s") for i in late]
            problems.append(
                f"{mode}: {len(late)}/{len(graded)} rounds not back on wss within {bound:g} s "
                f"(rounds {late[:10]}, wss_s {worst[:10]})"
            )
    return {
        "verdict": "FAIL" if problems or bench else "PASS",
        "problems": problems,
        "bench": bench,
        "stats": stats,
    }


# How the harness names a lost console command: pi/hitl/ci/verdict_core.py classifies it as
# the bench's failure, not the firmware's (unless a real PROBLEM came first).
BENCH_PREFIX = "DUT console lost a command: "


def result_line(unit: str, g: dict) -> str:
    parts = [f"RESULT unit={unit}"]
    for mode, s in g["stats"].items():
        part = (
            f"{mode}={s['back']}/{s['graded']} p50={s['wss_p50_s']} max={s['wss_max_s']} "
            f"bound={s['bound_s']:g} alt={s['alt_mac_rounds']}"
        )
        if s.get("console_resends"):
            part += f" resends={s['console_resends']}"
        parts.append(part)
    parts.append(f"verdict={g['verdict']}")
    return " ".join(parts)
