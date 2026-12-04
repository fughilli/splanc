"""Pure logic for the AP-outage HITL gate (hitl_ap_outage.py): a playing, leased netstack
player whose AP goes away for minutes (a router power cycle) must notice, keep looking for
it in the background for as long as it is gone, and rejoin by itself once it is back,
with the effect playing on undisturbed throughout (desk D-646).

The outage is simulated on the DUT (console `WIFI APOUT <s> [moved]`): every frame from
the AP's BSSID is dropped on receipt and nothing is transmitted, so the rig's shared AP
and the other DUTs on it are untouched. `moved` also moves the board's idea of the AP's
channel off it, as a router that picks a new channel at boot does.

Timeline (the firmware's own `[t=<ms since boot>]` stamps):

  start   `[wifi] console: simulated AP outage for N s`
  lost    `[wifi] AP silent for N ms — link lost`
  sweeps  `— background scan N (effect keeps running)` (each sweep's start)
  over    `[wifi] simulated AP outage over`
  found   `[wifi] background scan found "<ssid>"`
  lease   `*** DHCP LEASE ACQUIRED — IP a.b.c.d`

Asserting-gate convention: infra (no console capture, the outage command never echoed,
provisioning that never leased) is SKIP; FAIL only on measured behaviour.
"""

from __future__ import annotations

import re

_T = r"\[t=(\d+)\]"
START_RE = re.compile(_T + r" \[wifi\] console: simulated AP outage for (\d+) s")
LOST_RE = re.compile(_T + r" \[wifi\] AP silent for (\d+) ms")
SWEEP_RE = re.compile(
    _T + r" \[wifi\] \"[^\"]*\" [^\n]*— background scan (\d+) \(effect keeps running\)"
)
OVER_RE = re.compile(_T + r" \[wifi\] simulated AP outage over")
FOUND_RE = re.compile(_T + r" \[wifi\] background scan found")
LEASE_RE = re.compile(_T + r" \*\*\* DHCP LEASE ACQUIRED — IP (\d{1,3}(?:\.\d{1,3}){3})")
DEAUTH_RE = re.compile(_T + r" \*\*\* WiFi (DEAUTH|DISASSOC) \(reason=(\d+)\)")
# A reboot inside the window (the ROM banner / the app's boot line): never allowed.
REBOOT_RE = re.compile(r"ESP-ROM:|SPI_FAST_FLASH_BOOT|rst:0x")

# The firmware's link-loss threshold (join_guard.h kApSilentMs) + slack for a busy loop.
LOSS_LIMIT_MS = 15000 + 5000
# The auto policy's backoff cap (wifi_scan.h Policy cap_s default) + one sweep (~1.6 s)
# + the join (auth, assoc, 4-way, DHCP: a few seconds) + slack. The AP is seen by the
# first sweep after it is back, at most one cap later.
REJOIN_LIMIT_MS = 60000 + 30000
# While the AP is gone the sweeps must go on (the old belief: they stop after ~90 s): the
# last sweep before the outage ends must start within one cap (+ a sweep + slack) of it.
SWEEP_GAP_LIMIT_MS = 60000 + 10000


def _all(rx: re.Pattern, log: str) -> list[re.Match]:
    return list(rx.finditer(log or ""))


def parse(log: str) -> dict:
    """The outage timeline from one console capture (None where a step never happened)."""
    log = log or ""

    def first_after(rx: re.Pattern, after: int | None) -> int | None:
        for m in rx.finditer(log):
            t = int(m.group(1))
            if after is None or t >= after:
                return t
        return None

    st = START_RE.search(log)
    start = int(st.group(1)) if st else None
    outage_s = int(st.group(2)) if st else None
    lost = first_after(LOST_RE, start)
    over = first_after(OVER_RE, start)
    sweeps = [
        int(m.group(1))
        for m in _all(SWEEP_RE, log)
        if start is not None and int(m.group(1)) >= start
    ]
    found = first_after(FOUND_RE, over)
    lease_m = None
    for m in LEASE_RE.finditer(log):
        if over is not None and int(m.group(1)) >= over:
            lease_m = m
            break
    out = {
        "start_ms": start,
        "outage_s": outage_s,
        "lost_ms": lost,
        "over_ms": over,
        "found_ms": found,
        "lease_ms": int(lease_m.group(1)) if lease_m else None,
        "lease_ip": lease_m.group(2) if lease_m else None,
        "sweeps": len(sweeps),
        "sweeps_during_outage": len([t for t in sweeps if over is None or t < over]),
        "last_sweep_before_over_ms": max(
            [t for t in sweeps if over is None or t < over], default=None
        ),
        "max_sweep_gap_ms": max([b - a for a, b in zip(sweeps, sweeps[1:])], default=None),
        "ap_deauths": len(_all(DEAUTH_RE, log)),
        "rebooted": bool(REBOOT_RE.search(log)),
    }
    if start is not None:
        for k in ("lost_ms", "over_ms", "found_ms", "lease_ms", "last_sweep_before_over_ms"):
            if out[k] is not None:
                out[k.replace("_ms", "_after_start_ms")] = out[k] - start
        if out["lease_ms"] is not None and over is not None:
            out["rejoin_after_over_ms"] = out["lease_ms"] - over
    return out


def grade(tl: dict, reachable: bool | None) -> dict:
    """PASS iff the loss was noticed promptly, the sweeps went on to the end of the outage,
    the board rejoined by itself within REJOIN_LIMIT_MS of the AP's return, never
    rebooted, and (when checked) answered a new wss client afterwards."""
    problems: list[str] = []
    if tl.get("start_ms") is None:
        return {
            "verdict": "SKIP",
            "skip": "the outage command never echoed (console)",
            "problems": [],
        }
    if tl.get("rebooted"):
        problems.append("the DUT rebooted during the outage window")
    lost = tl.get("lost_after_start_ms")
    if lost is None:
        problems.append("the link loss was never detected (still 'associated' to a silent AP)")
    elif lost > LOSS_LIMIT_MS:
        problems.append(f"link loss detected only {lost / 1000:.1f} s into the outage")
    if tl.get("over_ms") is None:
        problems.append("the outage-over line never came (console capture too short?)")
    outage_ms = (tl.get("outage_s") or 0) * 1000
    if tl.get("sweeps_during_outage", 0) == 0:
        problems.append("no background sweep ran while the AP was gone")
    else:
        last = tl.get("last_sweep_before_over_ms")
        start = tl.get("start_ms")
        if last is not None and start is not None and outage_ms:
            quiet_tail = start + outage_ms - last
            if quiet_tail > SWEEP_GAP_LIMIT_MS:
                problems.append(
                    f"sweeps stopped {quiet_tail / 1000:.0f} s before the AP came back "
                    f"(gave up looking)"
                )
        gap = tl.get("max_sweep_gap_ms")
        if gap is not None and gap > SWEEP_GAP_LIMIT_MS:
            problems.append(f"a {gap / 1000:.0f} s gap between sweeps (cap 60 s)")
    rj = tl.get("rejoin_after_over_ms")
    if tl.get("over_ms") is not None:
        if rj is None:
            problems.append("never rejoined after the AP came back")
        elif rj > REJOIN_LIMIT_MS:
            problems.append(f"rejoined only {rj / 1000:.0f} s after the AP came back")
    if reachable is False:
        problems.append("rejoined but no wss client could connect afterwards")
    return {"verdict": "FAIL" if problems else "PASS", "skip": None, "problems": problems}
