"""board_apply_core: the full-erase -> BOARD -> port-reset verdict (rig-4 XIAO, 2026-12-24)."""

from board_apply_core import flash_path_verdict, result_line, verdict

FLASH = "Wrote 2259888 bytes at 0x001c0000\nHard resetting via RTS pin...\n=== FLASHED rc=0\n"
BOOT1 = (
    "rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    "E (24) boot: ota data partition invalid, falling back to factory\n"
    "[t=677] [loader] booting the app (set_boot_partition=0)\n"
    "rst:0xc (SW_CPU),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
    "[sched] boot: 0 rules, location none\n"
)
RETRY_BOOT = (
    "rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    # The loader's record of the boot the port reset cut short (not a crash: pc_from=rom).
    "[t=343] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0 boots=102 "
    "fw=5298231e pc_from=rom\n"
    "[t=356] [loader] app rolled back by a power cut during its verify window: retrying it once\n"
    "[t=641] [loader] booting the app (set_boot_partition=0)\n"
    "[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=\n"
    "[board] xiao-c6: RF switch on (GPIO3 low), ceramic antenna (GPIO14 low), LED ch1 default GPIO1\n"
)

# The fixed firmware: BOARD applies live; the port reset costs the one retry; healthy.
GOOD = (
    FLASH
    + BOOT1
    + "=== BOARD SENT\n[board] xiao-c6 applied (saved for the next boot)\n"
    + "=== PORT RESET\n"
    + RETRY_BOOT
    + "[ota] healthy after 20000 ms: marked valid\n=== WATCH END\n"
)

# rig-4, train 1224-321 mesh_gateway_absent attempt 1 (flash-b.log), in this test's phases:
# BOARD restarted the probation boot, the port reset spent the retry, the next one rolled
# the install back.
OLD = (
    FLASH
    + BOOT1
    + "=== BOARD SENT\n[board] xiao-c6 saved, restarting to apply\n"
    + "rst:0xc (SW_CPU),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    + "=== PORT RESET\n"
    + RETRY_BOOT
    + "rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    + "[t=353] [loader] app boot died at step 18 (loop) reset=11 pc=0x4080bee4 exc=0\n"
    + "[t=353] [loader] recovery: reason=rolled_back last=\n"
    + "[t=5001] [loader] status reason=rolled_back session=0 offset=0/0 leased=0 ws=0\n"
    + "=== WATCH END\n"
)


def test_live_apply_passes():
    assert verdict(GOOD)[0] == "PASS"


def test_restart_to_apply_fails():
    status, why = verdict(OLD)
    assert status == "FAIL"
    assert "restarted" in why


def test_rollback_after_the_reset_fails_even_without_a_restart_line():
    text = OLD.replace("[board] xiao-c6 saved, restarting to apply", "[board] xiao-c6 applied")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "rolled back" in why


def test_flash_failure_is_a_failure_not_a_skip():
    assert verdict("=== FLASHED rc=2\n") == ("FAIL", "flash failed rc=2")
    assert verdict("")[0] == "FAIL"


def test_a_legacy_layout_bundle_does_not_exercise_the_window():
    text = GOOD.replace("layout=loader+app slot=app pending=1", "layout=legacy slot=app0 pending=0")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "probation" in why


def test_no_answer_to_board_fails():
    text = GOOD.replace("[board] xiao-c6 applied (saved for the next boot)\n", "")
    assert verdict(text)[0] == "FAIL"


def test_never_healthy_fails():
    text = GOOD.replace("[ota] healthy after 20000 ms: marked valid\n", "")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "healthy" in why


def test_board_not_kept_across_the_reset_fails():
    text = GOOD.replace(
        "[board] xiao-c6: RF switch on (GPIO3 low), ceramic antenna (GPIO14 low), LED ch1 default GPIO1\n",
        "",
    )
    status, why = verdict(text)
    assert status == "FAIL"
    assert "survive" in why


def test_crash_applying_board_fails():
    text = GOOD.replace(
        "applied (saved for the next boot)\n",
        "applied (saved for the next boot)\nGuru Meditation Error\n",
    )
    assert verdict(text)[0] == "FAIL"


def test_a_panic_recorded_by_the_loader_after_the_reset_fails():
    text = GOOD.replace("pc_from=rom", "pc_from=panic").replace("exc=0", "exc=4")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "crashed" in why


def test_the_port_reset_record_is_not_a_crash():
    # train 1224-345: the loader reported the interrupted verify boot, retried, and the
    # app came up healthy with the board kept; the gate called that a crash.
    assert "pc_from=rom" in GOOD
    assert verdict(GOOD) == ("PASS", verdict(GOOD)[1])


def test_result_line():
    assert result_line("PASS", "ok") == "[board-apply] RESULT verdict=PASS ok"


# --- phase 1: the real hitl-flash path ------------------------------------------------

# The 1226-457 XIAO flash (c6-86ff9c), trimmed: one open per step rolled it back.
OLD_HITL_FLASH = """\
[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=
[board] xiao-c6 applied (saved for the next boot)
rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)
[t=358] [loader] app rolled back by a power cut during its verify window: retrying it once
[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=
[wifi] TXATTEN 20 dB (power byte 0x04)
rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)
[t=356] [loader] recovery: reason=rolled_back last=
hitl-flash: DUT board xiao-c6 applied
"""

NEW_HITL_FLASH = """\
[ota] layout=loader+app slot=app pending=1 net_required=0 crash_count=0 last=
[board] xiao-c6 applied (saved for the next boot)
[wifi] TXATTEN 20 dB (power byte 0x04)
[ota] healthy after 20000 ms: marked valid
hitl-flash: DUT board xiao-c6 applied
hitl-flash: DUT TX attenuation 20 dB applied
[ota] layout=loader+app slot=app pending=0 net_required=0 crash_count=0 last=
"""


def test_the_real_flash_path_that_rolled_back_fails():
    status, why = flash_path_verdict(OLD_HITL_FLASH, 0)
    assert status == "FAIL" and "update loader" in why
    rig = (
        "hitl-flash: RIG: DUT c6-86ff9c (/dev/ttyACM0) came up in its update loader after the flash"
    )
    assert flash_path_verdict(rig, 4)[0] == "FAIL"


def test_the_real_flash_path_held_until_valid_passes():
    assert flash_path_verdict(NEW_HITL_FLASH, 0)[0] == "PASS"
    # returned before the install was confirmed
    early = NEW_HITL_FLASH.replace("[ota] healthy after 20000 ms: marked valid\n", "")
    status, why = flash_path_verdict(early, 0)
    assert status == "FAIL" and "marked valid" in why
    assert flash_path_verdict(NEW_HITL_FLASH.replace("[board] xiao-c6 applied", ""), 0)[0] == "FAIL"
