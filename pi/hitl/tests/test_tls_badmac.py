"""Unit tests for tls_badmac_core: the bad-record-MAC HITL test's taxonomy + verdict."""

from tls_badmac_core import (
    ALERT,
    CLOSED,
    CONNECT_FAIL,
    FAIL,
    PASS,
    TIMEOUT,
    Tally,
    classify_alert,
    crash_lines,
    result_line,
    verdict,
)

# The serial signature of the bug (CI run 48930435325, map_upload_netstack).
CRASH_SERIAL = """04:35:21.249Z [mt] st unsynced
04:35:22.451Z CORRUPT HEAP: Bad tail at 0x4082a069. Expected 0xbaad5678 got 0xbaadbd8e
04:35:22.451Z assert failed: multi_heap_free multi_heap_poisoning.c:279 (head != NULL)
04:35:22.852Z Rebooting...
"""


def _tally(n: int, outcome: str = ALERT, recovered: bool = True) -> Tally:
    t = Tally()
    for _ in range(n):
        t.add(outcome, recovered)
    return t


def test_classify_names_the_alert():
    e = "[SSL: SSLV3_ALERT_BAD_RECORD_MAC] sslv3 alert bad record mac (_ssl.c:2570)"
    assert classify_alert(e) == ALERT
    assert classify_alert("") == CLOSED
    assert classify_alert("The read operation timed out") == TIMEOUT


def test_crash_lines_find_the_heap_panic():
    lines = crash_lines(CRASH_SERIAL)
    assert any("CORRUPT HEAP" in ln for ln in lines)
    assert crash_lines("[player-netstack] map=256 leds heap=32992\n") == []


def test_clean_run_passes():
    status, reasons = verdict(_tally(80), "[net] fine\n", 80)
    assert (status, reasons) == (PASS, [])


def test_a_crash_fails_even_if_every_attempt_answered():
    status, reasons = verdict(_tally(80), CRASH_SERIAL, 80)
    assert status == FAIL
    assert "CORRUPT HEAP" in reasons[0]


def test_dut_going_dark_fails():
    t = _tally(3)
    t.add(CONNECT_FAIL, False)
    status, reasons = verdict(t, "", 4)
    assert status == FAIL
    assert any("could not connect" in r for r in reasons)
    assert any("unable to handshake" in r for r in reasons)


def test_too_few_attempts_or_no_alert_fails():
    assert verdict(_tally(10), "", 80)[0] == FAIL
    # Closed-without-alert every time: the bad-MAC path was never exercised.
    status, reasons = verdict(_tally(80, CLOSED), "", 80)
    assert status == FAIL
    assert any("never sent" in r for r in reasons)


def test_result_line():
    line = result_line(_tally(2), PASS)
    assert line.startswith("RESULT tls_badmac verdict=PASS attempts=2 alert=2")
