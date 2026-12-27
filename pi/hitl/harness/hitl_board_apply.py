"""board_apply_gate: a console BOARD change must not cost a fresh install its verify window.

Reserves a C6 and runs two phases: the real flash path (hitl-flash --erase-fs --monitor of
the loader-layout bundle with the board step forced on: board_apply_core.flash_path_verdict),
then board_apply_dut.py in the reservation (full-erase flash, `BOARD xiao-c6` on probation,
one USB port reset, watch: board_apply_core.verdict). Both must pass. Any C6 serves: the
BOARD command exists on every C6 player with its own radio, and the DUT script puts the
unit's own setting back afterwards.

Reproduces rig-4's 2026-12-24 failure: firmware that restarted to apply BOARD left the XIAO
C6s in the loader's recovery after every full-erase flash of a loader-layout bundle.

    bazel test //pi/hitl/harness:board_apply_gate
"""

from __future__ import annotations

import argparse
import os
import sys

import board_apply_core as core


def _log(s: str) -> None:
    print(s, flush=True)


def _rlocation(path: str) -> str | None:
    try:
        from python.runfiles import runfiles

        r = runfiles.Create()
        return r.Rlocation(path) if r else None
    except ImportError:
        return None


def run(args) -> int:
    from hitl_client import Reservation, ReserveError
    from provision import setup_failed

    r = Reservation(server=args.server, owner=args.owner, device=args.unit)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"[board-apply] FAIL: no DUT ({e})")
        return 1
    try:
        r.scp_to([args.bundle, args.dut_script])
        bundle = f"{r.tmp}/{os.path.basename(args.bundle)}"
        script = f"{r.tmp}/{os.path.basename(args.dut_script)}"
        # Phase 1: the real flash path, as CI flashes (hitl-flash, the harness's copy on
        # PATH), with the board step forced on whatever unit this is. The DUT script
        # below then full-erase flashes again and puts the unit's own board back.
        fp = r.ssh_serialized(
            f"HITL_FLASH_BOARD={args.board} HITL_FLASH_MONITOR=full hitl-flash {bundle} --erase-fs --monitor "
            "--monitor-seconds 15",
            capture=True,
            timeout=300,
        )
        ftext = (fp.stdout or "") + (fp.stderr or "")
        if args.out:
            with open(os.path.join(args.out, "board-apply-hitl-flash.log"), "w") as f:
                f.write(ftext)
        fstatus, fwhy = core.flash_path_verdict(ftext, fp.returncode, args.board)
        _log(f"[board-apply] hitl-flash path: {fstatus} {fwhy}")
        if fstatus != "PASS":
            _log("\n".join(ftext.splitlines()[-80:]))
        # "$HITL_TTY" in the command marks it as a port user: the background serial
        # capture steps aside while it runs.
        res = r.ssh_serialized(
            f'python3 {script} {bundle} --port "${{HITL_TTY:-/dev/ttyACM0}}" --board {args.board}',
            capture=True,
            timeout=300,
        )
        text = (res.stdout or "") + (res.stderr or "")
        if res.returncode != 0:
            return setup_failed("board-apply", f"DUT script rc={res.returncode}", text)
        if args.out:
            with open(os.path.join(args.out, "board-apply-serial.log"), "w") as f:
                f.write(text)
        status, why = core.verdict(text, args.board)
        if status == "PASS" and fstatus != "PASS":
            status, why = fstatus, fwhy
        _log(core.result_line(status, why))
        if status != "PASS":
            _log("\n".join(text.splitlines()[-80:]))
        return 0 if status == "PASS" else 1
    finally:
        r.release()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "board-apply"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument("--board", default="xiao-c6")
    ap.add_argument(
        "--bundle",
        default=_rlocation(
            os.environ.get(
                "HITL_BUNDLE_RUNFILE",
                "_main/firmware/player_app/esp32c6_ota_testkey_flashbundle.tar",
            )
        ),
    )
    ap.add_argument(
        "--dut-script",
        default=_rlocation("_main/pi/hitl/harness/board_apply_dut.py")
        or os.path.join(os.path.dirname(os.path.abspath(__file__)), "board_apply_dut.py"),
    )
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
