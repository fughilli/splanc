"""Pure logic for the `board_apply_gate` HITL: a console "BOARD" change on a fresh install
must not cost the install its verify window. No hardware here; unit-tested in
//pi/hitl/tests:test_board_apply_core.

The sequence (rig-4's XIAO C6s, 2026-12-24): hitl-flash erases the chip and writes a
loader-layout bundle, so the app boots on probation (`[ota] ... pending=1`) until it has
run healthy for 20 s. hitl-flash then sends `BOARD xiao-c6`, and the next console step
(the TX-attenuation write) opens the port, which resets the chip over USB. Firmware that
restarted to apply the board aborted the first probation boot; the loader spent its one
power-loss retry on the port reset, the next interruption rolled the install back, and the
DUT sat in recovery ("the device is in its update loader"). Firmware that applies the board
live survives: one interruption, one retry, then healthy.

The DUT side (board_apply_dut.py) prints the serial log with `=== <PHASE>` markers:
FLASHED rc=<n>, BOARD SENT, PORT RESET, WATCH END. `verdict(text)` reads it.
"""

from __future__ import annotations

import re

_FLASHED = re.compile(r"^=== FLASHED rc=(-?\d+)", re.M)
_PENDING_BOOT = re.compile(r"\[ota\] layout=loader\+app\b.*\bpending=1\b")
_HEALTHY = re.compile(r"\[ota\] healthy after \d+ ms: marked valid")
_ROLLED_BACK = re.compile(r"\[loader\] (recovery: reason=rolled_back|status reason=rolled_back)")
# A crash. The loader's "[loader] app boot died at step N ... pc_from=<src>" is its
# record of the previous boot ending early; only pc_from=panic is a crash. The port
# reset this gate sends shows up as "reset=11 ... exc=0 pc_from=rom" followed by the
# one retry ("rolled back by a power cut ... retrying it once"), which is the expected
# path (train 1224-345, c6-107950 and two other C6s).
_CRASH = re.compile(
    r"Guru Meditation|abort\(\) was called|\[loader\] app boot died\b[^\n]*\bpc_from=panic\b"
)
_RESTART = "restarting to apply"


def _phase(text: str, start: str, end: str | None) -> str:
    """The text between the `=== start` marker and the `=== end` one (or the end)."""
    i = text.find(f"=== {start}")
    if i < 0:
        return ""
    j = text.find(f"=== {end}", i) if end else -1
    return text[i : j if j >= 0 else len(text)]


def verdict(text: str, board: str = "xiao-c6") -> tuple[str, str]:
    """("PASS" | "FAIL", why) for one run's marked serial log."""
    m = _FLASHED.search(text)
    if not m:
        return "FAIL", "the DUT script never reported the flash"
    if int(m.group(1)) != 0:
        return "FAIL", f"flash failed rc={m.group(1)}"
    boot = _phase(text, "FLASHED", "BOARD SENT")
    if not _PENDING_BOOT.search(boot):
        return (
            "FAIL",
            "the fresh install never booted on probation (no `[ota] layout=loader+app ... pending=1`)",
        )
    sent = _phase(text, "BOARD SENT", "PORT RESET")
    if f"[board] {board}" not in sent:
        return "FAIL", f"the app never answered BOARD {board}"
    if _RESTART in sent:
        return "FAIL", "BOARD restarted the app inside its verify window"
    if _CRASH.search(sent):
        return "FAIL", "the app crashed applying BOARD"
    watch = _phase(text, "PORT RESET", "WATCH END")
    if _ROLLED_BACK.search(watch):
        return "FAIL", "the install was rolled back into recovery after the port reset"
    if _CRASH.search(watch):
        return "FAIL", "the app crashed after the port reset"
    if not _HEALTHY.search(watch):
        return "FAIL", "the app never proved healthy after the port reset (no `marked valid`)"
    if f"[board] {board}: " not in watch:
        return (
            "FAIL",
            f"the board setting did not survive the reset (no `[board] {board}:` at boot)",
        )
    return "PASS", "BOARD applied live; the install survived the port reset and was marked valid"


def flash_path_verdict(text: str, rc: int, board: str = "xiao-c6") -> tuple[str, str]:
    """("PASS" | "FAIL", why) for the real flash path: `hitl-flash --erase-fs --monitor`
    of the loader-layout bundle with the board step forced on (HITL_FLASH_BOARD). The
    first phase replayed BOARD plus ONE port reset and passed while hitl-flash itself
    opened the port twice more (board, TX attenuation, monitor) and rolled every rig-4
    XIAO back (trains 1226-455/457); this one runs what CI runs."""
    if _ROLLED_BACK.search(text) or "came up in its update loader" in text:
        return "FAIL", "hitl-flash left the install in the update loader (rolled back)"
    if rc != 0:
        return "FAIL", f"hitl-flash rc={rc}"
    if f"[board] {board}" not in text:
        return "FAIL", f"the app never answered BOARD {board} during hitl-flash"
    if _CRASH.search(text):
        return "FAIL", "the app crashed during hitl-flash"
    if not _HEALTHY.search(text):
        return "FAIL", "hitl-flash returned before the install was marked valid"
    return "PASS", "hitl-flash applied the board and held the port until the install was valid"


def result_line(status: str, why: str) -> str:
    return f"[board-apply] RESULT verdict={status} {why}"
