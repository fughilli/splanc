"""The kiosk v2 visitor HITL gate's pure helpers (harness/kiosk_visitor_core.py)."""

import kiosk_visitor_core as core


def test_kiosk_adv_reads_the_marker():
    # bleak gives {company id: bytes}; over the rig's JSON the keys are str, values hex.
    assert core.kiosk_adv({0xFFFF: b"K\x0b"}) == 0x0B
    assert core.kiosk_adv({"65535": "4b03"}) == 3
    assert core.kiosk_adv({"76": "0215"}) is None  # someone else's data
    assert core.kiosk_adv({"65535": "5a01"}) is None  # not ours ('Z')
    assert core.kiosk_adv({}) is None


# The two 0xFFFF records a kiosk lamp in a mesh puts on the air (firmware/blehost/ble_ffi.rs
# adv_data, firmware/netstack/src/hci.rs scan_rsp): the advert's mesh presence beacon and the
# scan response's kiosk marker, as the rig's JSON carries them (str keys, hex values).
BEACON = {"65535": "50" + "1400010203"}  # 'P' + 5 beacon bytes
MARKER = {"65535": "4b03"}  # 'K', flags ADV_ON | ADV_PASS


def test_kiosk_adv_reports_finds_the_marker_in_either_order():
    # Marker then beacon: a snapshot of the last report (the old harness) sees only 'P'.
    assert core.kiosk_adv(BEACON) is None
    assert core.kiosk_adv_reports([MARKER, BEACON]) == 3
    # Beacon then marker.
    assert core.kiosk_adv_reports([BEACON, MARKER]) == 3
    # Alternating, as BlueZ reports a lamp whose scan responses are sometimes lost.
    assert core.kiosk_adv_reports([BEACON, MARKER, BEACON, MARKER, BEACON]) == 3


def test_kiosk_adv_reports_takes_the_latest_marker():
    busy = {"65535": "4b07"}  # a visitor connected (ADV_BUSY)
    assert core.kiosk_adv_reports([MARKER, BEACON, busy, BEACON]) == 7
    assert core.kiosk_adv_reports([busy, BEACON, MARKER]) == 3


def test_kiosk_adv_reports_without_the_marker():
    assert core.kiosk_adv_reports([BEACON, BEACON]) is None  # kiosk off: beacon only
    assert core.kiosk_adv_reports([{"76": "0215"}]) is None
    assert core.kiosk_adv_reports([]) is None
    # bleak objects (int keys, bytes) as well as the rig's JSON.
    assert core.kiosk_adv_reports([{0xFFFF: b"K\x0b"}, {0xFFFF: b"P\x14\x00\x01\x02\x03"}]) == 0x0B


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
