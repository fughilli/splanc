"""The fast-rejoin HITL gate's pure logic (harness/fast_rejoin_core.py): the probe
output parse and the per-mode wss-time verdict."""

import json

import fast_rejoin_core as core
import rejoin_probe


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


# -- the probe's lease lookup (harness/rejoin_probe.py find_lease) --

LEASE = "[t=10225] *** DHCP LEASE ACQUIRED — IP 10.42.0.229 over heapless WiFi ***"


def test_find_lease_follows_the_boot_markers():
    lines = [(99.0, LEASE.replace("229", "52")), (101.0, "[boot] reset_reason=USB"), (111.1, LEASE)]
    assert rejoin_probe.find_lease(lines, 100.0, 101.0, 112.0) == (111.1, "10.42.0.229", 10225)


def test_find_lease_without_boot_markers():
    # The USB port came back after the boot lines: the board was on its alternate MAC and IP
    # by +11 s, and the probe polled the old IP for 90 s.
    lines = [
        (99.0, LEASE.replace("229", "52")),
        (102.5, "[netstack] AES self-test"),
        (111.1, LEASE),
    ]
    assert rejoin_probe.find_lease(lines, 100.0, None, 101.0) is None  # may still be the old boot
    assert rejoin_probe.find_lease(lines, 100.0, None, 112.0) == (111.1, "10.42.0.229", 10225)


# -- m4loss: the AP repeats message 3 --

M4_AGAIN = " +7.1 [t=6100] [join] the AP repeated message 3: message 4 sent again\n"
THROWN_OUT = " +10.3 [t=9300] *** WiFi DEAUTH (reason=15) — re-joining ***\n"


def _m4loss(serial, wss=10.1):
    r = core.parse_probe(_probe("m4loss", wss, serial=serial))
    return core.grade([r] * 3, {"m4loss": 15.0}, 3)


def test_m4loss_answered():
    assert _m4loss(M4_AGAIN)["verdict"] == "PASS"


def test_m4loss_thrown_out_by_the_ap_fails_even_within_the_bound():
    g = _m4loss(THROWN_OUT, wss=13.9)
    assert g["verdict"] == "FAIL"
    assert "reason 15" in g["problems"][0]


def test_m4loss_that_never_took_fails():
    assert "injection never took" in _m4loss("")["problems"][0]


# -- console fault injections: acknowledged, re-sent once, else a bench fault (train 1227-501) --


class _Console:
    """A fake probe console: answers each write with `acks` lines (None = lost)."""

    def __init__(self, acks):
        self.acks = list(acks)
        self.lines = []
        self.writes = []

    def write(self, data):
        self.writes.append(data)
        ack = self.acks.pop(0) if self.acks else None
        if ack:
            self.lines.append((rejoin_probe.time.monotonic(), ack))
        return True

    def snapshot(self, since=0.0):
        return [x for x in self.lines if x[0] >= since]


DEAF_ACK = "[t=11223] [wifi] console: the next boot ignores auth answers to the factory MAC"


def test_inject_acknowledged_first_time():
    con = _Console([DEAF_ACK])
    assert rejoin_probe.inject(con, "deaf", wait_s=0.05) == (True, 0)
    assert con.writes == [b"WIFI DEAF\n"]


def test_inject_lost_once_is_re_sent_and_counted():
    con = _Console([None, DEAF_ACK])
    assert rejoin_probe.inject(con, "deaf", wait_s=0.05) == (True, 1)
    assert con.writes == [b"WIFI DEAF\n", b"WIFI DEAF\n"]


def test_inject_lost_twice_is_reported():
    con = _Console([None, None])
    assert rejoin_probe.inject(con, "deaf", wait_s=0.05) == (False, 1)
    # Another command's ack does not count.
    con = _Console(["[t=1] [wifi] console: no sequence carry into the next boot", None])
    assert rejoin_probe.inject(con, "deaf", wait_s=0.05)[0] is False


def test_every_injecting_mode_has_a_command_and_an_ack():
    for mode, names in rejoin_probe.INJECTIONS.items():
        for n in names:
            assert rejoin_probe.INJECTION_CMD[n].endswith(b"\n") and rejoin_probe.INJECTION_ACK[n]
    assert rejoin_probe.INJECTIONS["deaf"] == ["deaf", "cold"]


def test_grade_a_lost_injection_is_a_bench_fault_not_a_firmware_problem():
    ok = [core.parse_probe(_probe("deaf", 13.0, serial=SERIAL_ALT, resends=0)) for _ in range(2)]
    lost = core.parse_probe(_probe("deaf", 10.98, serial="", injection_lost="deaf", resends=1, i=2))
    g = core.grade(ok + [lost], {"deaf": 18.0}, 3)
    assert g["verdict"] == "FAIL"
    assert (
        g["problems"] == []
    ), "not the firmware's: neither 'never left the factory MAC' nor too few"
    assert g["bench"] == ["deaf: the DUT console lost deaf even after a re-send (rounds [2])"]
    s = g["stats"]["deaf"]
    assert (s["graded"], s["injections_lost"], s["console_resends"]) == (2, 1, 1)
    assert "resends=1" in core.result_line("c6-11f914", g)


def test_grade_a_re_sent_injection_that_took_passes_and_stays_visible():
    rs = [core.parse_probe(_probe("deaf", 13.0, serial=SERIAL_ALT, resends=n)) for n in (0, 1, 0)]
    g = core.grade(rs, {"deaf": 18.0}, 3)
    assert g["verdict"] == "PASS" and g["bench"] == []
    assert g["stats"]["deaf"]["console_resends"] == 1
