"""board_apply_core: the full-erase -> BOARD -> port-reset verdict (rig-4 XIAO, 2026-12-24)."""

from board_apply_core import flash_path_verdict, result_line, verdict

FLASH = "Wrote 2259888 bytes at 0x001c0000\nHard resetting via RTS pin...\n=== FLASHED rc=0\n"
BOOT1 = (
    "rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    "E (24) boot: ota data partition invalid, falling back to factory\n"
    "[t=677] [loader] booting the app (set_boot_partition=0)\n"
    "rst:0xc (SW_CPU),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    "[ota] trial: start from the loader marked valid at 34 ms (err=0) retry=0\n"
    "[ota] layout=loader+app slot=app pending=0 net_required=0 last=\n"
    "[sched] boot: 0 rules, location none\n"
)
OLD_BOOT1 = BOOT1.replace("pending=0", "pending=1").replace(
    "[ota] trial: start from the loader marked valid at 34 ms (err=0) retry=0\n", ""
)
BOARD_KEPT = "[board] xiao-c6: RF switch on (GPIO3 low), ceramic antenna (GPIO14 low), LED ch1 default GPIO1\n"
UPTIME = "".join(f"[net] t={t} segs=0 ooo=0\n" for t in (5002, 10003, 15004, 20004))
# The port reset now: the app is valid, so it starts again without the loader.
SECOND_BOOT = (
    "rst:0x15 (USB_UART_HPSYS),boot:0x1e (SPI_FAST_FLASH_BOOT)\n"
    "[ota] layout=loader+app slot=app pending=0 net_required=0 last=\n" + BOARD_KEPT + UPTIME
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

# The firmware now: BOARD applies live; the port reset costs nothing; it keeps running.
GOOD = (
    FLASH
    + BOOT1
    + "=== BOARD SENT\n[board] xiao-c6 applied (saved for the next boot)\n"
    + "=== PORT RESET\n"
    + SECOND_BOOT
    + "=== WATCH END\n"
)

# rig-4, train 1224-321 mesh_gateway_absent attempt 1 (flash-b.log), in this test's phases:
# BOARD restarted the probation boot, the port reset spent the retry, the next one rolled
# the install back.
OLD = (
    FLASH
    + OLD_BOOT1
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
    status, why = verdict(OLD.replace("pending=1", "pending=0"))
    assert status == "FAIL"
    assert "restarted" in why


def test_rollback_after_the_reset_fails_even_without_a_restart_line():
    text = OLD.replace("[board] xiao-c6 saved, restarting to apply", "[board] xiao-c6 applied")
    text = text.replace("pending=1", "pending=0")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "rolled back" in why


def test_flash_failure_is_a_failure_not_a_skip():
    assert verdict("=== FLASHED rc=2\n") == ("FAIL", "flash failed rc=2")
    assert verdict("")[0] == "FAIL"


def test_a_legacy_layout_bundle_is_not_what_this_gate_is_for():
    text = GOOD.replace("layout=loader+app slot=app pending=0", "layout=legacy slot=app0 pending=0")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "valid app" in why


def test_an_install_still_on_probation_fails():
    # Marking itself valid failed: every reset can cost the install again.
    status, why = verdict(GOOD.replace("pending=0", "pending=1", 1))
    assert status == "FAIL" and "valid app" in why
    i = GOOD.rindex("pending=0")
    status, why = verdict(GOOD[:i] + "pending=1" + GOOD[i + 9 :])
    assert status == "FAIL" and "after the port reset" in why


def test_no_answer_to_board_fails():
    text = GOOD.replace("[board] xiao-c6 applied (saved for the next boot)\n", "")
    assert verdict(text)[0] == "FAIL"


def test_not_running_for_20_s_fails():
    text = GOOD.replace("[net] t=20004 segs=0 ooo=0\n", "")
    status, why = verdict(text)
    assert status == "FAIL"
    assert "20 s" in why
    # an earlier boot's time doesn't count for the last one
    text = GOOD.replace(
        "=== WATCH END", "[ota] layout=loader+app slot=app pending=0 last=\n=== WATCH END"
    )
    assert verdict(text)[0] == "FAIL"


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
    died = RETRY_BOOT.replace("pc_from=rom", "pc_from=panic").replace("exc=0", "exc=4")
    text = GOOD.replace("=== PORT RESET\n", "=== PORT RESET\n" + died)
    status, why = verdict(text)
    assert status == "FAIL"
    assert "crashed" in why


def test_the_port_reset_record_is_not_a_crash():
    # train 1224-345: the loader reported the interrupted verify boot, retried, and the
    # app came up healthy with the board kept; the gate called that a crash.
    assert "pc_from=rom" in RETRY_BOOT
    text = GOOD.replace("=== PORT RESET\n", "=== PORT RESET\n" + RETRY_BOOT)
    assert verdict(text)[0] == "PASS"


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
[ota] layout=loader+app slot=app pending=0 net_required=0 last=
[board] xiao-c6 applied (saved for the next boot)
[wifi] TXATTEN 20 dB (power byte 0x04)
hitl-flash: DUT board xiao-c6 applied
hitl-flash: DUT TX attenuation 20 dB applied
"""


def test_the_real_flash_path_that_rolled_back_fails():
    status, why = flash_path_verdict(OLD_HITL_FLASH, 0)
    assert status == "FAIL" and "update loader" in why
    rig = (
        "hitl-flash: RIG: DUT c6-86ff9c (/dev/ttyACM0) came up in its update loader after the flash"
    )
    assert flash_path_verdict(rig, 4)[0] == "FAIL"


def test_the_real_flash_path_with_a_valid_install_passes():
    assert flash_path_verdict(NEW_HITL_FLASH, 0)[0] == "PASS"
    # returned with the install still on probation, or without its boot line
    for early in (
        NEW_HITL_FLASH.replace("pending=0", "pending=1"),
        NEW_HITL_FLASH.split("\n", 1)[1],
    ):
        status, why = flash_path_verdict(early, 0)
        assert status == "FAIL" and "valid app" in why
    assert flash_path_verdict(NEW_HITL_FLASH.replace("[board] xiao-c6 applied", ""), 0)[0] == "FAIL"
