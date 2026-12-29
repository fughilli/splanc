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
  - during the MESH OFF/ON cycles, with the original driver back, the lamp reports no driver
    memory in the main heap (`[drv] main heap:`): the driver belongs in low-power RAM, which
    the radios can't use. (The padded replacement before them is meant to outgrow it, and the
    lamp reports it while it runs: 2,752 B on rig-4, gone once the original is back.)
"""

from __future__ import annotations

import re

ALLOC_FAILED = re.compile(r"\[heap\] alloc FAILED: (\d+) B caps=(0x[0-9a-f]+)")
DRV_MAIN = "[drv] main heap:"
RESET = re.compile(r"rst:0x|Guru Meditation|abort\(\) was called|\[safe\] fault")
FPS = re.compile(r"\[ft\].*\bfps=(\d+)")


def alloc_failures(lines: list[str]) -> list[str]:
    return [x.strip() for x in lines if ALLOC_FAILED.search(x)]


def fps_values(lines: list[str]) -> list[int]:
    return [int(m.group(1)) for x in lines for m in [FPS.search(x)] if m]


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
        if c["reset"]:
            out.append(f"cycle {c['i']}: the lamp restarted")
        if not c["fps_min"]:
            out.append(f"cycle {c['i']}: no frames (fps {c['fps_min']})")
    fails = run.get("alloc_failed", [])
    if fails:
        out.append(f"{len(fails)} failed allocations, first: {fails[0][-110:]}")
    if run.get("drv_main"):
        out.append(f"driver memory in the main heap: {run['drv_main'][0][-110:]}")
    return out


def verdict(run: dict) -> str:
    return "PASS" if not problems(run) else "FAIL"


def summary(run: dict) -> str:
    cycles = run.get("cycles", [])
    parts = [
        f"cycles={sum(c['on'] for c in cycles)}/{len(cycles)}",
        f"ble={sum(1 for c in cycles if c.get('ble') and c['ble'].get('ok'))}/"
        f"{sum(1 for c in cycles if c.get('ble') is not None)}",
        f"alloc_failed={len(run.get('alloc_failed', []))}",
        f"drv_main={'yes' if run.get('drv_main') else 'no'}",
        f"replace={sum(1 for r in run.get('replace', {}).values() if r.get('ok') and r.get('running_after'))}/"
        f"{len(run.get('replace', {}))}",
        f"heap_min={run.get('heap_min')}",
    ]
    return f"RESULT mesh_driver_ram verdict={verdict(run)} " + " ".join(parts)
