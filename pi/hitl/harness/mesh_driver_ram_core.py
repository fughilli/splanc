"""Pure verdict for the full-map + mesh + driver memory gate (hitl_mesh_driver_ram.py, #2225).

One C6 at 580+580 LEDs with a full map, an effect, the mesh on and a touch driver: the
combination that, with the driver in the main heap, starved the BLE controller (292/132 B
DMA-capable requests refused after every MESH ON) and refused a driver replacement that
1.19.5 accepted. No other board test combined them, which is how it reached main.

The run passes iff:
  - every driver replacement is accepted and the driver is still running after it;
  - every MESH ON succeeds and every Bluetooth request made while the mesh starts is answered;
  - no allocation fails anywhere in the run (`[heap] alloc FAILED`) and nothing restarts;
  - frames keep coming (fps > 0 in every cycle);
  - the lamp reports driver memory in the main heap (`[drv] main heap:`) only while the padded
    replacement is loaded: that driver is meant to outgrow low-power RAM (2,752 B on rig-4).
    Before it, and from the moment the original is confirmed running again (the time before
    the first MESH OFF included), any such line fails: the driver belongs in low-power RAM,
    which the radios can't use. And the first periodic report after the original is back must
    show it there (a `[stack]` report with no main-heap line after it);
  - every Bluetooth request is answered within BLE_LIMIT_S, not counting the wait for the
    rig's shared Bluetooth adapter (another run's turn, not the lamp).
"""

from __future__ import annotations

import re

ALLOC_FAILED = re.compile(r"\[heap\] alloc FAILED: (\d+) B caps=(0x[0-9a-f]+)")
DRV_MAIN = "[drv] main heap:"
RESET = re.compile(r"rst:0x|Guru Meditation|abort\(\) was called|\[safe\] fault")
FPS = re.compile(r"\[ft\].*\bfps=(\d+)")
STACK_REPORT = "[stack] free"
# A phone's request while the mesh starts: 1.19.5 and #2180 answered in 15-18 s end to end on
# rig-4 (ssh, scan, connect, GATT setup, the reply). Past this a user would give up.
BLE_LIMIT_S = 30.0


def alloc_failures(lines: list[str]) -> list[str]:
    return [x.strip() for x in lines if ALLOC_FAILED.search(x)]


def restarts(lines: list[str]) -> list[str]:
    return [x.strip() for x in lines if RESET.search(x)]


def fps_values(lines: list[str]) -> list[int]:
    return [int(m.group(1)) for x in lines for m in [FPS.search(x)] if m]


def drv_main_lines(lines: list[str]) -> list[str]:
    return [x.strip() for x in lines if DRV_MAIN in x][:3]


def first_report_clean(lines: list[str]) -> bool | None:
    """Whether the first periodic report in `lines` shows no driver memory in the main heap
    (the lamp prints `[drv] main heap:` right after `[stack]` while any is held); None if no
    report came."""
    for i, x in enumerate(lines):
        if STACK_REPORT in x:
            return not (i + 1 < len(lines) and DRV_MAIN in lines[i + 1])
    return None


def driver_placement(setup: list[str], padded: list[str], after: list[str]) -> dict:
    """Main-heap reports by phase: before the replacements, while the padded driver is loaded
    (allowed), and from the original's confirmed return to the end of the run."""
    return {
        "setup": drv_main_lines(setup),
        "padded": drv_main_lines(padded),
        "after": drv_main_lines(after),
        "back_in_lp": first_report_clean(after),
    }


def ble_lamp_s(b: dict) -> float | None:
    """A request's time minus the wait for the rig's adapter lock."""
    if b.get("s") is None:
        return None
    return round(b["s"] - (b.get("lock_s") or 0.0), 1)


def cycle_row(i: int, lines: list[str], on_line: str | None, ble: dict | None) -> dict:
    """One MESH OFF/ON cycle from its serial lines."""
    fps = fps_values(lines)
    return {
        "i": i,
        "on": bool(on_line and "[mesh] ok on" in on_line),
        "on_line": (on_line or "")[:160],
        "ble": ble,
        "fails": alloc_failures(lines)[:4],
        "fails_n": len(alloc_failures(lines)),
        "fps_min": min(fps) if fps else None,
        "reset": any(RESET.search(x) for x in lines),
    }


def problems(run: dict) -> list[str]:
    """Everything wrong with the run, in words; empty when it passes."""
    out: list[str] = []
    for name, r in run.get("replace", {}).items():
        if not r.get("ok"):
            out.append(f"driver {name} refused: {r.get('error', '')[:120]}")
        elif not r.get("running_after"):
            out.append(f"driver {name} accepted but not running afterwards")
    cycles = run.get("cycles", [])
    if len(cycles) < run.get("want_cycles", 1):
        out.append(f"{len(cycles)} of {run.get('want_cycles')} mesh cycles ran")
    for c in cycles:
        if not c["on"]:
            out.append(f"cycle {c['i']}: MESH ON failed: {c['on_line'] or 'no answer'}")
        b = c.get("ble")
        if b is not None and not b.get("ok"):
            out.append(
                f"cycle {c['i']}: Bluetooth request during MESH ON failed: {b.get('error', '')[:120]}"
            )
        elif b is not None and (ble_lamp_s(b) or 0) > BLE_LIMIT_S:
            out.append(
                f"cycle {c['i']}: Bluetooth request took {ble_lamp_s(b)} s (limit {BLE_LIMIT_S:g} s, "
                f"adapter wait {b.get('lock_s') or 0} s not counted)"
            )
        if c["reset"]:
            out.append(f"cycle {c['i']}: the lamp restarted")
        if not c["fps_min"]:
            out.append(f"cycle {c['i']}: no frames (fps {c['fps_min']})")
    resets = run.get("restarts", [])
    if resets and not any(c["reset"] for c in cycles):
        out.append(f"the lamp restarted outside the mesh cycles: {resets[0][-110:]}")
    fails = run.get("alloc_failed", [])
    if fails:
        out.append(f"{len(fails)} failed allocations, first: {fails[0][-110:]}")
    pl = run.get("placement") or {}
    if pl.get("setup"):
        out.append(
            f"driver memory in the main heap before the replacements: {pl['setup'][0][-90:]}"
        )
    if pl.get("after"):
        out.append(
            f"driver memory in the main heap after the original came back: {pl['after'][0][-90:]}"
        )
    if pl.get("back_in_lp") is None:
        out.append("no periodic report after the original came back: its place is unconfirmed")
    return out


def verdict(run: dict) -> str:
    return "PASS" if not problems(run) else "FAIL"


def summary(run: dict) -> str:
    cycles = run.get("cycles", [])
    pl = run.get("placement") or {}
    parts = [
        f"cycles={sum(c['on'] for c in cycles)}/{len(cycles)}",
        f"ble={sum(1 for c in cycles if c.get('ble') and c['ble'].get('ok'))}/"
        f"{sum(1 for c in cycles if c.get('ble') is not None)}",
        f"alloc_failed={len(run.get('alloc_failed', []))}",
        f"drv_main={'yes' if pl.get('after') or pl.get('setup') else 'no'}",
        f"drv_main_padded={'yes' if pl.get('padded') else 'no'}",
        "ble_s=" + "/".join(str(ble_lamp_s(c["ble"])) for c in cycles if c.get("ble")),
        f"replace={sum(1 for r in run.get('replace', {}).values() if r.get('ok') and r.get('running_after'))}/"
        f"{len(run.get('replace', {}))}",
        f"heap_min={run.get('heap_min')}",
    ]
    return f"RESULT mesh_driver_ram verdict={verdict(run)} " + " ".join(parts)
