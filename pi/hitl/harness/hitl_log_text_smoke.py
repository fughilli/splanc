"""HITL: the firmware's on-device text formatting doesn't regress (speed or output).

Every other HITL test leaves the board in its default console mode; the rig's readers
(serial_capture, dut_console, hitl-monitor) take text and deferred-log records (binary
frames) alike. This is the single gate for the device-side text path (`LOG TEXT`,
get_device_log TEXT), on this tree's netstack image:

  flash     flash the image, check it booted;
  bench     console `LOG BENCH 500`: the per-line cost of a deferred record vs newlib
            vsnprintf vs the device's renderer, and renderer == vsnprintf on the bench
            lines (bounds and why: log_text_smoke_core);
  text      console `LOG TEXT`, then a quiet window: plain-text status lines, no frames;
  bin       console `LOG BIN`, then a window: frames, decoded on the rig;
            then back to the mode the image boots in.

    bazel run //pi/hitl/harness:log_text_smoke -- --server http://hitl-rig-1:8087

Prints `RESULT ... verdict=PASS|FAIL`; exit 0 on PASS, 1 on FAIL (never a SKIP: D-648).
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import dut_console
import log_text_smoke_core as core

TAG = "log_text_smoke"
# A window long enough for at least one 5 s status report (main.cpp) plus the attach.
WINDOW_S = 8.0


def _log(msg: str) -> None:
    print(msg, flush=True)


def default_flashbundle() -> str | None:
    rel = os.environ.get("HITL_BUNDLE_RUNFILE")
    if not rel:
        return None
    try:
        from python.runfiles import runfiles

        return runfiles.Create().Rlocation(rel)
    except Exception:
        return None


def _console(res, line: str | None, seconds: float, lead: float = 0.5) -> str:
    """One decoded console exchange (dut_console); its output, logged."""
    cmd = dut_console.exchange_cmd(line, seconds, lead=lead, cache_dir=f"{res.tmp}/deflog")
    proc = res.ssh_serialized(cmd, capture=True, timeout=seconds + 60)
    out = (proc.stdout or "") + (proc.stderr or "")
    _log(f"[{TAG}] console {line or '(listen)'!r}:\n" + out[-3000:])
    return out


def run(args) -> int:
    from hitl_client import Reservation
    from provision import check_flash, ensure_booted, setup_failed

    res = Reservation(server=args.server, owner=args.owner, device=args.device, sku="esp32c6")
    res.acquire()
    try:
        remote = res.put(args.bundle)
        proc = res.ssh_serialized(
            f"hitl-flash {remote} --monitor --monitor-seconds 10", capture=True, timeout=320
        )
        check_flash(proc)
        flash_log = (proc.stdout or "") + (proc.stderr or "")
        try:
            ensure_booted(res, flash_log, 10.0)
        except Exception as e:  # noqa: BLE001 — a board that won't boot is a FAIL
            return setup_failed(TAG, f"board did not boot: {e}", flash_log)

        # LOG BENCH blocks the loop ~0.3 s at 500 iterations; 5 s is plenty for the line.
        bench = _console(res, f"LOG BENCH {args.iters}", 5.0)
        text_switch = _console(res, "LOG TEXT", 2.0)
        text_window = _console(res, None, WINDOW_S)
        bin_switch = _console(res, "LOG BIN", 2.0)
        bin_window = _console(res, None, WINDOW_S)
        g = core.grade(bench, text_switch, text_window, bin_switch, bin_window)
        # Leave the console as the image boots it.
        _console(res, "LOG BIN" if core.mode_ack(flash_log) == "records" else "LOG TEXT", 2.0)
    finally:
        res.release()

    _log("LOG_TEXT_SMOKE_JSON " + json.dumps(g, sort_keys=True))
    b = g["bench"] or {}
    _log(
        f"RESULT unit={res._unit} encode={b.get('encode')}ns vsnprintf={b.get('vsnprintf')}ns "
        f"render={b.get('render')}ns mismatches={b.get('mismatches')} verdict={g['verdict']}"
    )
    for p in g["problems"]:
        _log(f"  PROBLEM: {p}")
    if g["verdict"] != "PASS":
        _log(f"[{TAG}] FAIL: " + "; ".join(g["problems"]))
        return 1
    return 0


def main() -> None:
    ap = argparse.ArgumentParser(description="HITL: on-device text formatting smoke test")
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", help="pin a unit (e.g. c6-123170)")
    ap.add_argument("--bundle", default=None, help="flash bundle (default: this tree's netstack)")
    ap.add_argument("--iters", type=int, default=500, help="LOG BENCH iterations")
    args = ap.parse_args()
    args.bundle = args.bundle or default_flashbundle()
    if not args.bundle:
        raise SystemExit("no flash bundle (run via bazel run, or pass --bundle)")
    raise SystemExit(run(args))


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
