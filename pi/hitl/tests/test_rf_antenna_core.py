"""Unit tests for the XIAO ESP32-C6 antenna measurement's pure logic
(pi/hitl/harness/rf_antenna_core.py)."""

import rf_antenna_core as core


def _phase(name, sig, tx, rx, missing=0):
    ph = core.Phase(name)
    for s, t, r in zip(sig, tx, rx):
        core.add_station_sample(ph, {"signal_dbm": s, "tx_bitrate_mbps": t, "rx_bitrate_mbps": r})
    for _ in range(missing):
        core.add_station_sample(ph, None)
    return core.summary(ph)


def test_summary_is_the_median_and_counts_missing():
    s = _phase("onboard", [-40, -42, -60], [65, 72.2, 1], [54, 58.5, 6], missing=1)
    assert s["signal_dbm"] == -42 and s["tx_mbps"] == 65 and s["rx_mbps"] == 54
    assert s["samples"] == 3 and s["missing"] == 1
    assert "signal=-42.0dBm" in core.result_line(s)


def test_non_numeric_fields_are_skipped():
    ph = core.Phase("asis")
    core.add_station_sample(ph, {"signal_dbm": None, "tx_bitrate_mbps": "x"})
    s = core.summary(ph)
    assert s["signal_dbm"] is None and s["samples"] == 0
    assert not core.link_ok(s)


def test_pick_prefers_the_stronger_usable_link():
    on = _phase("onboard", [-45] * 3, [65] * 3, [54] * 3)
    ext_open = _phase("external", [-82] * 3, [1] * 3, [1] * 3)  # nothing on the U.FL
    ext_cabled = _phase("external", [-35] * 3, [72] * 3, [65] * 3)
    assert core.pick_antenna([on, ext_open]) == "onboard"
    assert core.pick_antenna([on, ext_cabled]) == "external"
    # An explicit preference wins only when its link worked.
    assert core.pick_antenna([on, ext_cabled], prefer="onboard") == "onboard"
    assert core.pick_antenna([on, ext_open], prefer="external") == "onboard"
    # The station fell off on the external port: never leave it there.
    lost = _phase("external", [-30], [72], [65], missing=5)
    assert core.pick_antenna([on, lost]) == "onboard"
    # A tie or a small edge keeps the board's own default.
    near = _phase("external", [-43] * 3, [65] * 3, [54] * 3)
    assert core.pick_antenna([on, near]) == "onboard"
    # Nothing measured: the board's own default.
    assert core.pick_antenna([]) == "onboard"


def test_parse_board_line():
    text = "junk\n[board] xiao-c6 (auto-detected) rf_switch=on antenna=onboard gpio3=0 gpio14=0\n"
    assert core.parse_board_line(text) == {
        "board": "xiao-c6",
        "how": "auto-detected",
        "rf_switch": "on",
        "antenna": "onboard",
    }
    assert (
        core.parse_board_line("[board] generic (set) rf_switch=n/a antenna=none")["board"]
        == "generic"
    )
    assert core.parse_board_line("nothing here") is None


def test_antenna_phases_power_the_switch_first():
    # rfsw-off before an antenna phase must not leave that phase measured unpowered.
    for name in ("onboard", "external"):
        assert core.PHASES[name][0] == "BOARD RFSW ON"
    assert core.PHASES["asis"] == ()
