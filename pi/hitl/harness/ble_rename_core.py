"""Pure policy for the BLE live-rename HITL gate (hitl_ble_rename.py).

A rename (set_device_name) must change the board's ADVERTISED name — the scan-response
Local Name a phone's Bluetooth list and the app's picker show — within a couple of
seconds, without a reboot, with the effect still rendering, and Improv onboarding must
still work afterwards. Phases:

  adv     rename over wss with no BLE central: the new name is on the air within
          --budget seconds of the rename's reply;
  conn    rename over the BLE player transport (a central connected): the link
          survives (a request after the rename is still answered) and the new name is
          on the air within --budget seconds of the central disconnecting;
  long    a 32-byte name: the board keeps advertising the Improv service (the name is
          sent Shortened, 29 bytes). BlueZ never lets a Shortened name replace a known
          one, so the rig's scanner may keep showing the previous name — informational;
  final   rename again over wss (a normal name): on the air within --budget;
  improv  Improv provisioning still works after the renames;
  running the serial log from the first rename on: no reset, the [fx] frame counter
          keeps advancing.

A phase whose BLE scan or connect never got going (the scanner never saw the board, the
rig's BLE stack failed), a phase that didn't run, or a missing serial capture FAILS, like
a phase whose assertion did not hold (owner decision D-648: a DUT, firmware or rig
problem fails CI, never a SKIP). So does a failed flash or provisioning (the setup, or
the improv phase, even with the rig's provisioner hanging: owner rule, 2026-12-04;
pi/hitl/ci/README.md).

The one grade that is neither: INCONCLUSIVE, a latency the scan could only bound from
above (it started after the firmware applied the name, or the harness clock includes the
link teardown) while the new name did reach the air. It doesn't fail on its own, but the
run PASSes only when the core claim (adv: a live rename on air within the budget, and
the board kept running) was measured; an inconclusive adv phase FAILS the run.
"""

from __future__ import annotations

import re

import no_reboot_no_park_core as nrnp

ALL_PHASES = ("adv", "conn", "long", "final", "improv")
# Errors that mean the rig's BLE/central side never got going. They FAIL like any other
# (D-648); the reason names them as the rig's so the fix is plain.
INFRA_MARKERS = (
    "no player device found",
    "no Improv device found",
    "BLE transport failed",
    "provisioner hung",
    "BleakError",
    "adapter",
    "org.bluez",
    "ssh timeout",
)
RENAME_MARKER = '[player] renamed to "'
# The reservation's serial capture stamps each line with the container's UTC clock —
# the clock ble_name_watch.py stamps its sightings with — so the two line up.
_STAMP = r"^(\d\d):(\d\d):(\d\d\.\d+)Z "
BLE_RENAMED_RE = re.compile(_STAMP + r'.*\[ble\] renamed advertisement to "(.*?)"', re.M)
BLE_DISCONNECTED_RE = re.compile(_STAMP + r".*\[ble\] link state=\d+ connected=0", re.M)
MIN_FX_SAMPLES = 5  # [fx] lines are 1 Hz while an effect renders


INCONCLUSIVE = "INCONCLUSIVE"


def is_infra(error: str | None) -> bool:
    e = error or ""
    return any(m in e for m in INFRA_MARKERS)


def _err(error: str) -> str:
    """A phase error, flagged as the rig's BLE side when it is (it FAILS either way)."""
    return f"{error} (the rig's BLE side)" if is_infra(error) else error


def on_air_s(watch: dict | None, lead_s: float) -> float | None:
    """Seconds from the trigger (rename reply / central disconnect) to the first
    sighting of the new name: the scanner's own time plus the lead before it started."""
    if not watch or not watch.get("ok") or watch.get("seen_s") is None:
        return None
    return round(lead_s + float(watch["seen_s"]), 2)


def _sod(m: re.Match) -> float:
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def _since(later: float, earlier: float) -> float:
    """later - earlier in seconds of day, across a midnight wrap."""
    return round((later - earlier + 43200) % 86400 - 43200, 3)


def fw_latency(p: dict | None, log: str, after_disconnect: bool = False) -> dict | None:
    """Firmware-clocked latency for a name phase: from the firmware's `[ble] renamed
    advertisement to "<want>"` line (or, with a central connected, the first
    `connected=0` link line after it — advertising resumes on the disconnect) to the
    scanner's first sighting of the new name, both on the rig container's clock.
    `bracketed` = the scan was already running at that trigger, so fw_s is the latency
    itself; otherwise it is only an upper bound. None when the log/sighting is missing.
    The `connected=0` line is the loop's link-state report, printed up to a pass after
    the real disconnect, so a conn-phase fw_s can come out slightly negative (seen on
    rig-2: -0.17 s): the name was already on the air by the time the drop was logged."""
    if not p or not log:
        return None
    w = p.get("watch") or {}
    want = p.get("want")
    trig = None
    for m in BLE_RENAMED_RE.finditer(log):
        if m.group(4) == want:
            trig = m
            break
    if trig is None:
        return None
    t_trig = _sod(trig)
    if after_disconnect:
        d = BLE_DISCONNECTED_RE.search(log, trig.end())
        if d is None:
            return None
        t_trig = _sod(d)
    seen = next((n for n in w.get("names") or [] if n[1] == want and len(n) > 3), None)
    if seen is None:
        return None
    start = w.get("scan_start_wall")
    bracketed = start is not None and _since(t_trig, float(start) % 86400) >= 0
    return {"fw_s": _since(float(seen[3]) % 86400, t_trig), "bracketed": bracketed}


def grade_name_phase(p: dict | None, budget: float) -> tuple[str, str]:
    """(verdict, why) for a phase that must put a new name on the air:
    PASS/FAIL/INCONCLUSIVE."""
    if p is None:
        return "FAIL", "not run"
    if p.get("error"):
        return "FAIL", _err(p["error"])
    w = p.get("watch") or {}
    if not w.get("names"):
        # Not one sighting of the board, under any name: the board stopped advertising,
        # or the rig's scan never got going (the btusb wedge returns empty scans —
        # hitl-bt-wedge). Either FAILS (D-648).
        return "FAIL", w.get("error") or "the scanner never saw the board"
    fw = p.get("fw")
    if fw and p.get("on_air_s") is not None:
        t = fw["fw_s"]
        if not all(n[2] for n in w["names"] if n[1]):
            return "FAIL", "a named sighting lacked the Improv service UUID"
        if t <= budget:
            how = "" if fw["bracketed"] else " (upper bound: the scan started after it)"
            return "PASS", f"on air {t:.2f}s after the firmware applied it{how}"
        if fw["bracketed"]:
            return "FAIL", f"new name took {t:.1f}s > {budget:g}s (firmware clock)"
        return INCONCLUSIVE, f"scan started late; bound {t:.1f}s > {budget:g}s"
    t = p.get("on_air_s")
    if t is None:
        last = w["names"][-1][1]
        return "FAIL", f"new name {p.get('want')!r} never advertised (last seen {last!r})"
    if t > budget:
        if w["names"][0][1] == p.get("want"):
            # The very first sighting already carried the new name: it was on the air
            # before the scan could start (ssh + adapter-lock wait), so the latency is
            # only bounded by t: inconclusive, not a firmware failure.
            return (
                INCONCLUSIVE,
                f"already on air at the first sighting; bound {t:.1f}s > {budget:g}s",
            )
        return "FAIL", f"new name took {t:.1f}s > {budget:g}s"
    if not all(n[2] for n in w["names"] if n[1]):
        return "FAIL", "a named sighting lacked the Improv service UUID"
    return "PASS", f"on air after {t:.2f}s"


def grade_conn(p: dict | None, budget: float) -> tuple[str, str]:
    if p is None:
        return "FAIL", "not run"
    ex = p.get("exchange") or {}
    if not ex.get("ok"):
        return "FAIL", _err(ex.get("error") or "BLE exchange failed")
    names = p.get("reply_names") or []
    if len(names) < 3 or names[-1] != p.get("want"):
        return "FAIL", f"link did not carry the rename + a follow-up request: {names}"
    v, why = grade_name_phase({k: v for k, v in p.items() if k != "exchange"}, budget)
    if v == "FAIL" and not p.get("fw") and "took" in why:
        # Harness-clock fallback only: it counts from the central's disconnect REQUEST,
        # which BlueZ may not turn into a terminate (the board then waits out the
        # supervision timeout before advertising resumes) — inconclusive.
        return INCONCLUSIVE, why + " (harness clock; includes the link teardown)"
    return v, why


def grade_long(p: dict | None) -> tuple[str, str]:
    """The long name must not break the advertisement: the board is still seen with
    the Improv service. Seeing the Shortened name itself is a bonus (BlueZ may mask it)."""
    if p is None:
        return "FAIL", "not run"
    if p.get("error"):
        return "FAIL", _err(p["error"])
    w = p.get("watch") or {}
    names = w.get("names") or []
    if not names:
        return "FAIL", w.get("error") or "the scanner never saw the board"
    if not any(n[2] for n in names):
        return "FAIL", "board advertised without the Improv service after a 32-byte rename"
    if w.get("ok"):
        return "PASS", f"Shortened name on air after {p.get('on_air_s')}s"
    return "PASS", f"Improv advert intact; scanner kept the cached name {names[-1][1]!r}"


def grade_improv(p: dict | None) -> tuple[str, str]:
    """A failed Improv provisioning is a FAIL even when the rig's BLE side never got
    going (owner rule, 2026-12-04: a failed provisioning never SKIPs)."""
    if p is None:
        return "FAIL", "not run"
    if p.get("ok"):
        return "PASS", "provisioned"
    return "FAIL", p.get("error") or "provisioning failed"


def after_first_rename(log: str) -> str:
    i = (log or "").find(RENAME_MARKER)
    return log[i:] if i >= 0 else ""


def grade_running(log: str) -> tuple[str, str]:
    """No reset and the effect kept rendering from the first rename to the end."""
    tail = after_first_rename(log)
    if not tail:
        return "FAIL", "no rename in the serial log (the rename never applied, or no capture)"
    r = nrnp.resets(tail)
    if r:
        return "FAIL", f"the board reset after the rename: {r}"
    s = nrnp.fx_samples(tail)
    if len(s) < MIN_FX_SAMPLES:
        return "FAIL", f"only {len(s)} [fx] samples after the rename (effect stopped?)"
    ok, why = nrnp.frames_advance(s)
    if not ok:
        return "FAIL", why
    return "PASS", f"{len(s)} [fx] samples, frames {s[0][1]} -> {s[-1][1]}"


def grade(phases: dict, log: str, budget: float) -> dict:
    for k in ("adv", "conn", "long", "final"):
        if phases.get(k) is not None:
            phases[k]["fw"] = fw_latency(phases[k], log, after_disconnect=(k == "conn"))
    checks = {
        "adv": grade_name_phase(phases.get("adv"), budget),
        "conn": grade_conn(phases.get("conn"), budget),
        "long": grade_long(phases.get("long")),
        "final": grade_name_phase(phases.get("final"), budget),
        "improv": grade_improv(phases.get("improv")),
        "running": grade_running(log),
    }
    problems = [f"{k}: {why}" for k, (v, why) in checks.items() if v == "FAIL"]
    inconclusive = [f"{k}: {why}" for k, (v, why) in checks.items() if v == INCONCLUSIVE]
    if not problems and checks["adv"][0] != "PASS":
        # The core claim (a live rename reaches the air within the budget) was never
        # measured: a run that proves nothing FAILS (D-648).
        problems.append(f"adv: the live rename's latency was not measured ({checks['adv'][1]})")
    return {
        # PASS = the core claim (a live rename reaches the air, nothing restarts) proven
        # and nothing failed.
        "verdict": "FAIL" if problems else "PASS",
        "checks": {k: {"verdict": v, "why": why} for k, (v, why) in checks.items()},
        "problems": problems,
        "inconclusive": inconclusive,
    }
