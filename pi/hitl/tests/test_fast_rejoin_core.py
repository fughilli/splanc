"""The fast-rejoin HITL gate's pure logic (harness/fast_rejoin_core.py): the probe
output parse and the per-mode wss-time verdict."""

import json

import fast_rejoin_core as core


def _probe(mode, wss_s, baseline="ok", serial="", lease_s=None, **extra):
    d = {"mode": mode, "baseline": baseline, "wss_s": wss_s, "lease_s": lease_s}
    d.update(extra)
    return (
        "noise\n"
        + core.PROBE_PREFIX
        + json.dumps(d)
        + "\n"
        + core.SERIAL_BEGIN
        + "\n"
        + serial
        + "\n"
        + core.SERIAL_END
        + "\n"
    )


SERIAL_ALT = (
    " +1.200 MAC 98:88:e0:71:22:6c (factory)\n"
    " +3.100 [t=1900] deauth sent to clear any stale association for our MAC\n"
    " +4.100 [t=2905] [join] no auth response after 5 tries (1005 ms, 5 ACKed by the AP)"
    " — re-sending disassoc+deauth, seq -> 3870 (2/2 ACKed)\n"
    " +5.600 [t=4400] [join] no auth response for 2500 ms (12 tries, 12 ACKed by the AP)"
    " — switching to alternate MAC 9a:88:e0:71:22:6c for this boot\n"
    " +5.700 [t=4500] auth ok -> assoc\n"
    " +5.800 [t=4600] [join] no association response in 1000 ms — re-sending (2/3)\n"
    " +6.900 [t=5700] *** DHCP LEASE ACQUIRED — IP 10.42.0.77 over heapless WiFi ***\n"
)


def test_parse_probe_reads_json_and_serial_summary():
    r = core.parse_probe(_probe("hard", 8.2, serial=SERIAL_ALT, lease_s=6.9))
    assert r["mode"] == "hard" and r["wss_s"] == 8.2 and r["lease_s"] == 6.9
    assert r["mac"] == "98:88:e0:71:22:6c" and r["mac_kind"] == "factory"
    assert r["alt_mac"] == "9a:88:e0:71:22:6c" and r["alt_after_ms"] == 2500
    assert r["auth_stalls"] == 1 and r["assoc_stalls"] == 1
    assert "DHCP LEASE" in r["serial"]


def test_parse_probe_reads_the_old_random_fallback_line():
    s = (
        " +60 [t=78947] [join] no auth response for 60000 ms — falling back to random MAC"
        " 02:0c:6a:a8:9c:f8 for this boot\n"
    )
    r = core.parse_probe(_probe("hard", 70.0, serial=s))
    assert r["alt_mac"] == "02:0c:6a:a8:9c:f8" and r["alt_after_ms"] == 60000


def test_parse_probe_without_output():
    r = core.parse_probe("")
    assert r["serial"] == "" and r["mac"] is None and r.get("wss_s") is None


def test_parse_probe_goodbye_and_ap_deauth():
    s = (
        " -0.010 [t=99] [wifi] goodbye to the AP before restart (disassoc+deauth, 3 ACKed)\n"
        " +5.0 [t=24773] [join] AP deauth (reason=6) while authenticating\n"
        " +5.1 [t=24800] *** WiFi DEAUTH (reason=2) — re-joining ***\n"
        " +1.0 [boot] reset_reason=SW (3)\n"
    )
    r = core.parse_probe(_probe("soft", 3.0, serial=s))
    assert r["goodbye"] and r["ap_deauths"] == 2 and r["reset_reason"] == "SW"


def _rounds(mode, values, baseline="ok"):
    return [core.parse_probe(_probe(mode, v, baseline=baseline)) for v in values]


def test_grade_passes_within_bounds():
    rs = _rounds("soft", [2.9, 3.1, 3.4]) + _rounds("hard", [6.0, 7.5, 9.9])
    g = core.grade(rs, {"soft": 8.0, "hard": 12.0}, 3)
    assert g["verdict"] == "PASS", g["problems"]
    assert g["stats"]["soft"]["wss_max_s"] == 3.4
    assert g["stats"]["hard"]["wss_p50_s"] == 7.5


def test_grade_fails_a_slow_round_the_stale_association_outage():
    # main before the fix on rig-2: a hard reset sat out the AP's stale station (~60 s).
    rs = _rounds("soft", [3.0, 3.2, 3.1]) + _rounds("hard", [6.0, 64.0, 7.0])
    g = core.grade(rs, {"soft": 8.0, "hard": 12.0}, 3)
    assert g["verdict"] == "FAIL"
    assert any("hard: 1/3" in p for p in g["problems"])


def test_grade_fails_a_round_that_never_came_back():
    rs = _rounds("soft", [3.0, None, 3.1])
    g = core.grade(rs, {"soft": 8.0}, 3)
    assert g["verdict"] == "FAIL" and g["stats"]["soft"]["back"] == 2


def test_grade_rounds_without_baseline_are_not_graded_but_too_few_fail():
    rs = _rounds("soft", [3.0, 3.0]) + _rounds("soft", [None], baseline="connect:timeout")
    g = core.grade(rs, {"soft": 8.0}, 3)
    assert g["verdict"] == "FAIL"
    assert g["stats"]["soft"]["graded"] == 2
    assert any("baseline" in p for p in g["problems"])


def test_result_line():
    rs = _rounds("soft", [3.0, 3.2, 3.1])
    g = core.grade(rs, {"soft": 8.0}, 3)
    line = core.result_line("c6-71226c", g)
    assert line.startswith("RESULT unit=c6-71226c soft=3/3") and line.endswith("verdict=PASS")


def test_default_bounds_catch_the_stale_station_outage():
    # The outage is >= 30 s (the AP's stale station); a healthy boot is ~10 s.
    assert {"soft", "hard", "cold", "gap"} <= set(core.DEFAULT_BOUNDS)
    assert all(10.0 < core.DEFAULT_BOUNDS[m] < 30.0 for m in ("soft", "hard", "cold", "gap"))
    # improv adds the BLE scan + connect + Improv exchange (~10 s) to the same path
    assert core.DEFAULT_BOUNDS["improv"] <= 30.0


def test_grade_deaf_needs_the_mac_ladder():
    # The injected stale-station AP: back fast on the alternate MAC passes ...
    ok = [core.parse_probe(_probe("deaf", 13.0, serial=SERIAL_ALT)) for _ in range(3)]
    assert core.grade(ok, {"deaf": 18.0}, 3)["verdict"] == "PASS"
    # ... but back on the factory MAC means the injection never took: not a pass.
    plain = _rounds("deaf", [10.0, 10.0, 10.0])
    g = core.grade(plain, {"deaf": 18.0}, 3)
    assert g["verdict"] == "FAIL" and "never left the factory MAC" in g["problems"][0]
