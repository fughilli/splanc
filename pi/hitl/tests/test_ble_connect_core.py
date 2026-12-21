"""The BLE connect-loop gate's pure logic (harness/ble_connect_core.py)."""

import calendar

import ble_connect_core as core

DAY = calendar.timegm((2026, 12, 20, 0, 0, 0))


def at(h, m, s):
    return DAY + h * 3600 + m * 60 + s


LOG = "\n".join(
    [
        "16:00:01.000Z [t=1000] [ble] link state=7 connected=1 leased=1 disc=0x00",
        "16:00:03.100Z [t=3100] [ble] link state=6 connected=0 leased=1 disc=0x13",
        "16:00:10.400Z [t=10400] [ble] link state=7 connected=1 leased=1 disc=0x13",
        "16:00:10.800Z [t=10800] [ble] link state=6 connected=0 leased=1 disc=0x3e",
    ]
)


def attempt(i, t0, t1, ok, err=None):
    return {"i": i, "t0": t0, "t1": t1, "ok": ok, "error": err}


def test_link_events_parse_utc_seconds_and_state():
    ev = core.link_events(LOG)
    assert ev[0] == (16 * 3600 + 1.0, 7)
    assert [s for _, s in ev] == [7, 6, 7, 6]


def test_classify_ok_unheard_dropped_other():
    atts = [
        attempt(1, at(16, 0, 0.8), at(16, 0, 1.1), True),
        attempt(
            2, at(16, 0, 5.0), at(16, 0, 7.0), False, "BleakError: le-connection-abort-by-local"
        ),
        attempt(3, at(16, 0, 10.0), at(16, 0, 11.0), False, "TimeoutError (no message)"),
        attempt(4, at(16, 0, 20.0), at(16, 0, 20.0), False, "not found"),
    ]
    got = [a["cls"] for a in core.classify(atts, LOG)]
    assert got == ["ok", "air", "dropped", "other"]


def test_classify_rejected_when_the_ll_saw_a_connect_ind_that_started_nothing():
    log = LOG + (
        "\n16:00:30.200Z [t=30200] [ble] connect_ind rx=3 started=2 last: init=58:d2:03:57:76:6b "
        "win=2 off=9 itvl=39 lat=0 to=500 chm=00f8ffff1f hop=7 ok=0"
    )
    atts = [
        attempt(1, at(16, 0, 30.0), at(16, 0, 31.0), False, "x"),
        attempt(2, at(16, 0, 40.0), at(16, 0, 41.0), False, "x"),
    ]
    assert [a["cls"] for a in core.classify(atts, log)] == ["rejected", "air"]


def test_connect_ind_lines_parse():
    line = (
        "16:00:30.200Z [t=30200] [ble] connect_ind rx=3 started=3 last: init=58:d2:03:57:76:6b "
        "win=2 off=9 itvl=39 lat=0 to=500 chm=00f8ffff1f hop=7 ok=1"
    )
    assert core.connect_inds(line) == [(16 * 3600 + 30.2, True)]


def test_tod_matches_the_capture_clock():
    assert core.tod(at(16, 0, 1.25)) == 16 * 3600 + 1.25


def test_window_straddling_midnight():
    log = "00:00:00.300Z [t=1] [ble] link state=7 connected=1 leased=1 disc=0x00"
    a = attempt(1, DAY - 0.2, DAY + 0.1, False, "x")
    assert core.classify([a], log)[0]["cls"] == "dropped"


def test_grade_air_under_ceiling_passes():
    cl = [{"cls": "ok"}] * 4 + [{"cls": "air"}]
    g = core.grade(cl, air_ceiling=0.2)
    assert g["verdict"] == "PASS" and g["air"] == 1 and g["air_rate"] == 0.2
    assert core.grade(cl, air_ceiling=0.1)["verdict"] == "FAIL"
    assert core.grade([{"cls": "ok"}] * 5)["verdict"] == "PASS"
    assert core.grade([])["verdict"] == "FAIL"


def test_grade_rejected_dropped_other_always_fail():
    for k in ("rejected", "dropped", "other"):
        g = core.grade([{"cls": "ok"}] * 99 + [{"cls": k}], air_ceiling=1.0)
        assert g["verdict"] == "FAIL", k


def test_air_ceiling_per_bench():
    assert core.air_ceiling_for("amd-rig") == 0.2
    assert core.air_ceiling_for("amd-rig.local") == 0.2
    assert core.air_ceiling_for("rig-1") == core.AIR_CEILING_DEFAULT
    assert core.air_ceiling_for("amd-rig", 0.05) == 0.05


def test_classify_phone_nosync_vs_dropped():
    # The DUT logged the link at 16:00:10.4 in every case; what the central saw differs.
    nosync = "Connection Error: Connection attempt failed."
    atts = [
        dict(attempt(1, at(16, 0, 10.0), at(16, 0, 11.0), False, nosync), connected=False),
        # connect() resolved, then the link died in discovery: the same phone miss, nosync.
        dict(
            attempt(2, at(16, 0, 10.0), at(16, 0, 11.0), False, "GATT Server is disconnected."),
            connected=True,
            setup_lost=True,
        ),
        # Lost with setup finished (or not known to be in setup): a real drop.
        dict(
            attempt(5, at(16, 0, 10.0), at(16, 0, 11.0), False, "GATT Server is disconnected."),
            connected=True,
            setup_lost=False,
        ),
        # connect() rejected for another reason: still dropped.
        dict(attempt(3, at(16, 0, 10.0), at(16, 0, 11.0), False, "Unknown error"), connected=False),
        # connect() state not recorded (an older loop page): conservative, dropped.
        attempt(4, at(16, 0, 10.0), at(16, 0, 11.0), False, nosync),
    ]
    got = [a["cls"] for a in core.classify(atts, LOG)]
    assert got == ["phone_nosync", "phone_nosync", "dropped", "dropped", "dropped"]


def test_grade_phone_nosync_counted_apart_under_its_ceiling():
    one = core.grade([{"cls": "ok"}] * 199 + [{"cls": "phone_nosync"}])
    assert one["verdict"] == "PASS"
    assert one["phone_nosync"] == 1 and one["dropped"] == 0
    many = core.grade([{"cls": "ok"}] * 95 + [{"cls": "phone_nosync"}] * 5)
    assert many["verdict"] == "FAIL"
    assert any("failed to establish" in p for p in many["problems"])
