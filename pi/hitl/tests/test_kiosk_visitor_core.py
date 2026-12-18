"""The kiosk v2 visitor HITL gate's pure helpers (harness/kiosk_visitor_core.py)."""

import kiosk_visitor_core as core


def test_kiosk_adv_reads_the_marker():
    # bleak gives {company id: bytes}; over the rig's JSON the keys are str, values hex.
    assert core.kiosk_adv({0xFFFF: b"K\x0b"}) == 0x0B
    assert core.kiosk_adv({"65535": "4b03"}) == 3
    assert core.kiosk_adv({"76": "0215"}) is None  # someone else's data
    assert core.kiosk_adv({"65535": "5a01"}) is None  # not ours ('Z')
    assert core.kiosk_adv({}) is None


def test_faded_needs_an_in_between_sample():
    assert core.faded([1.0, 0.7, 0.3, 0.0], 0.0)
    assert not core.faded([1.0, 1.0, 0.0, 0.0], 0.0)  # a cut
    assert not core.faded([0.6, 0.5], 0.0)  # never got there
    assert not core.faded([], 0.0)


def test_takeover_window():
    assert core.takeover_ok(61.0)
    assert not core.takeover_ok(20.0)  # dropped early
    assert not core.takeover_ok(None)  # never released
    assert not core.takeover_ok(140.0)
    assert core.EARLY_DROP_S < core.TAKEOVER_MIN_S  # an early drop is retried, never passed


def test_error_code_and_result_line():
    assert core.error_code({"type": "error", "code": "kiosk_bad_pass"}) == "kiosk_bad_pass"
    assert core.error_code({"type": "kiosk_status"}) is None
    run = core.Run()
    run.reached = True
    run.check("pass", "visitor_ok", True)
    run.check("return", "crossfade_glides", False, "cut")
    assert core.verdict(run) == core.FAIL
    assert core.result_line(run, "1.0").startswith(
        "RESULT kiosk_visitor verdict=FAIL fw=1.0 pass=1/1 return=0/1"
    )
