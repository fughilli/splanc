"""The "an Improv join is always fresh" HITL gate's pure logic
(harness/improv_fresh_join_core.py): the serial-log parse and the run grading."""

import improv_fresh_join_core as core

BOOT = "rst:0x15 (USB_UART_HPSYS),boot:0xc (SPI_FAST_FLASH_BOOT)\n"
LEASE = "[t=6012] *** DHCP LEASE ACQUIRED — IP 10.42.0.221 over heapless WiFi ***\n"
REDIRECT = (
    "[t=6100] [ble] PROVISIONED -> redirect http://10.42.0.221/ (retrying until central acks)\n"
)
SETUP = (
    BOOT + "[t=3000] [ble] wifi-settings received (ssid=hitl-rig-1) -> fresh join: scan now, "
    "associating + PROVISIONING\n" + LEASE + REDIRECT
)
FRESH_SAME = (
    "[t=9000] [ble] wifi-settings received (ssid=hitl-rig-1, same as committed) -> fresh "
    "join: link dropped, scan now, associating + PROVISIONING\n" + LEASE + REDIRECT
)
RIDE = (
    "[t=9900] [ble] wifi-settings re-received (ssid=hitl-rig-1) — riding the fresh join "
    "started 900 ms ago (leased: re-answering redirect)\n" + REDIRECT
)
# The pre-fix firmware's short-circuits.
OLD_JOINING = (
    "[t=4000] [ble] wifi-settings received (ssid=hitl-rig-1) — already joining that "
    "network, PROVISIONING\n"
)
OLD_JOINED = (
    "[t=9000] [ble] wifi-settings re-received (ssid=hitl-rig-1) — already associated, "
    "re-answering redirect (link kept)\n"
)

OK = {"ok": True, "url": "http://10.42.0.221/"}
TIMEOUT = {"ok": False, "error": "ImprovBLE provisioning failed: " + core.JOIN_TIMEOUT}
UNABLE = {"ok": False, "error": "ImprovBLE provisioning failed: unable_to_connect"}
NOT_FOUND = (
    '[t=20000] [ble] "hitl-absent-1" not found in 3 sweeps (directed probe incl.) — Improv '
    "error UNABLE_TO_CONNECT; creds kept, background rescan continues\n"
)
NO_DEVICE = {"ok": False, "error": "ImprovBLE provisioning failed: no Improv device found in scan"}

SWEEP_MISS = (
    '[t=23164] [wifi] background scan: "hitl-rig-1" not found; next in 5 s (BLE Improv '
    "stays up to re-provision)\n"
)
BLIND_ACK = "[t=22000] [wifi] console: the next 40 sweep(s) hear nothing\n"
# A fixed run's same-creds fresh joins: stored, joined, blind, stored_blind (the resend
# rides), with the blind phases' deafened sweeps missing the AP.
FIXED_SAME = FRESH_SAME * 4 + RIDE + BLIND_ACK + SWEEP_MISS


def _all(r, absent=UNABLE):
    return {**{n: r for n in core.PHASES + (core.RECOVER,)}, core.ABSENT: absent}


def test_parse_counts_fresh_ride_and_old_lines():
    s = core.parse_serial(SETUP + FRESH_SAME + FRESH_SAME + RIDE)
    assert s["fresh"] == 3 and s["fresh_same"] == 2 and s["ride"] == 1
    assert s["old_keep"] == 0 and s["redirects"] == 4 and not s["crashed"]
    old = core.parse_serial(SETUP + OLD_JOINING + OLD_JOINED)
    assert old["old_keep"] == 2 and old["fresh_same"] == 0


def test_fixed_firmware_passes():
    s = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND)
    g = core.grade(OK, _all(OK), s, 20.0)
    assert g["verdict"] == "PASS", g


def test_old_short_circuit_fails_even_when_the_join_was_quick():
    # On the rig the AP is always there, so the stored join usually finishes in time
    # anyway: the serial decision is what catches the old firmware.
    s = core.parse_serial(SETUP + OLD_JOINING + OLD_JOINED + OLD_JOINED)
    g = core.grade(OK, _all(OK), s, 20.0)
    assert g["verdict"] == "FAIL"
    assert any("short-circuit" in p for p in g["problems"])
    assert any("fresh join(s)" in p for p in g["problems"])


def test_join_timeout_fails():
    s = core.parse_serial(SETUP + FRESH_SAME + FRESH_SAME)
    g = core.grade(OK, {"stored": TIMEOUT, "joined": OK, "resend": OK}, s, 20.0)
    assert g["verdict"] == "FAIL"
    assert g["problems"][0] == "stored: no PROVISIONED/redirect within the 20s budget"
    # The phases this run didn't drive are listed too (D-648: an incomplete proof FAILS).
    assert all(p.endswith("phase did not run") for p in g["problems"][1:])


def test_over_budget_join_fails():
    s = core.parse_serial(SETUP + FRESH_SAME + FRESH_SAME)
    slow = {**OK, "join_s": 31.0}
    g = core.grade(OK, {"stored": OK, "joined": slow, "resend": OK}, s, 20.0)
    assert g["verdict"] == "FAIL"


def test_failed_setup_or_provisioning_fails_never_skips():
    # Owner rule (2026-12-04): a failed flash or provisioning FAILS, even when the BLE
    # link never reached the DUT.
    g = core.grade(None, _all(None), None, 20.0)
    assert g["verdict"] == "FAIL" and g["problems"][0].startswith("setup:")
    g = core.grade(NO_DEVICE, _all(None), None, 20.0)
    assert g["verdict"] == "FAIL" and NO_DEVICE["error"] in g["problems"][0]
    s = core.parse_serial(SETUP + FRESH_SAME)
    g = core.grade(OK, {"stored": OK, "joined": NO_DEVICE, "resend": NO_DEVICE}, s, 20.0)
    assert g["verdict"] == "FAIL"
    assert any(p.startswith("joined: provisioning never reached the DUT") for p in g["problems"])


def test_a_phase_that_did_not_run_fails():
    # D-648: an incomplete proof is never a SKIP.
    s = core.parse_serial(SETUP + FRESH_SAME)
    g = core.grade(OK, {"stored": OK}, s, 20.0)
    assert g["verdict"] == "FAIL" and "joined: phase did not run" in g["problems"]


def test_no_serial_capture_grades_on_the_provisioner_alone():
    assert core.grade(OK, _all(OK), None, 20.0)["verdict"] == "PASS"


def test_crash_fails():
    s = core.parse_serial(SETUP + FRESH_SAME + FRESH_SAME + "Guru Meditation Error\n")
    assert core.grade(OK, _all(OK), s, 20.0)["verdict"] == "FAIL"


def test_absent_ssid_must_report_not_hang():
    s = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND)
    assert s["not_found"] == 1
    assert core.grade(OK, _all(OK), s, 20.0)["verdict"] == "PASS"
    # The pre-fix firmware: the app waits until its own timeout.
    hang = core.grade(OK, _all(OK, absent=TIMEOUT), core.parse_serial(SETUP + FRESH_SAME * 2), 20.0)
    assert hang["verdict"] == "FAIL"
    assert any("the app hangs" in p for p in hang["problems"])
    assert any("not-found report" in p for p in hang["problems"])
    # A board that claims to have joined an SSID that isn't there is wrong too.
    assert core.grade(OK, _all(OK, absent=OK), None, 20.0)["verdict"] == "FAIL"


def test_absent_ble_infra_fails_and_recover_failure_fails():
    s = core.parse_serial(SETUP + FIXED_SAME)
    g = core.grade(OK, _all(OK, absent=NO_DEVICE), s, 20.0)
    assert g["verdict"] == "FAIL"
    assert g["problems"] == [f"absent: provisioning never reached the DUT: {NO_DEVICE['error']}"]
    ph = _all(OK)
    ph[core.RECOVER] = TIMEOUT
    g = core.grade(OK, ph, core.parse_serial(SETUP + FRESH_SAME * 2 + NOT_FOUND), 20.0)
    assert g["verdict"] == "FAIL" and g["problems"][0].startswith("recover:")


def test_parse_counts_sweep_misses_and_blind_acks():
    s = core.parse_serial(BLIND_ACK + SWEEP_MISS * 2 + "[wifi] console: the next 0 sweep(s)")
    assert s["sweep_miss"] == 2 and s["blind_ack"] == 1


def test_blind_phase_unable_to_connect_fails():
    # The iOS-bench regression: sweeps that can't hear a present AP ended the fresh join
    # in UNABLE_TO_CONNECT (the join never authenticated toward the latched BSSID).
    s = core.parse_serial(SETUP + FRESH_SAME * 4 + BLIND_ACK + SWEEP_MISS + NOT_FOUND * 2)
    ph = _all(OK)
    ph["blind"] = UNABLE
    g = core.grade(OK, ph, s, 20.0, 45.0)
    assert g["verdict"] == "FAIL"
    assert g["problems"] == ["blind: provisioning failed: " + UNABLE["error"]]


def test_blind_phases_pass_when_the_join_rides_the_latch():
    s = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND)
    assert core.grade(OK, _all(OK), s, 20.0, 45.0)["verdict"] == "PASS"


def test_blind_phase_that_never_missed_a_sweep_fails():
    # SCANMISS acknowledged but no sweep ever missed: the case wasn't exercised.
    s = core.parse_serial(SETUP + FRESH_SAME * 4 + BLIND_ACK + NOT_FOUND)
    g = core.grade(OK, _all(OK), s, 20.0, 45.0)
    assert g["verdict"] == "FAIL"
    assert any("WIFI SCANMISS had no effect" in p for p in g["problems"])


def test_no_scanmiss_ack_fails_as_the_console_not_a_provisioning_failure():
    s = core.parse_serial(SETUP + FRESH_SAME * 2 + NOT_FOUND)
    ph = _all(OK)
    for n in core.BLIND_PHASES:
        ph[n] = {"ok": False, "error": "console: no SCANMISS ack"}
    g = core.grade(OK, ph, s, 20.0, 45.0)
    assert g["verdict"] == "FAIL"  # D-648: a DUT console that doesn't answer FAILS
    assert "blind: console: no SCANMISS ack" in g["problems"]
    assert not any("provisioning never reached" in p for p in g["problems"])


def test_absent_budget_is_reported_in_the_hang_problem():
    hang = core.grade(OK, _all(OK, absent=TIMEOUT), None, 20.0, 45.0)
    assert any("45s budget (the app hangs)" in p for p in hang["problems"])


def test_parse_counts_mid_join_ble_drops_and_names_them():
    # 0x08 with no lease = the central lost mid-join; after a lease it is the central
    # closing while the DUT missed LL_TERMINATE (benign) and does not count.
    drop = "[t=72327] [ble] link state=6 connected=0 leased=0 disc=0x08\n"
    benign = "[t=27441] [ble] link state=6 connected=0 leased=1 disc=0x08\n"
    closed = "[t=70646] [ble] link state=6 connected=0 leased=0 disc=0x13\n"
    s = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND + drop + benign + closed)
    assert s["ble_drops"] == 1
    g = core.grade(OK, _all(OK, absent=TIMEOUT), s, 20.0)
    assert g["verdict"] == "FAIL"
    assert any("BLE link was lost" in p for p in g["problems"])
    quiet = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND + benign)
    assert quiet["ble_drops"] == 0
    g = core.grade(OK, _all(OK, absent=TIMEOUT), quiet, 20.0)
    assert not any("BLE link was lost" in p for p in g["problems"])


def test_metrics_notify_acks_report_time_and_absent_drops():
    log = (
        "[t=9000] [ble] wifi-settings received (ssid=hitl-rig-1) -> fresh join: scan now\n"
        "[t=9100] [ble] improv notify acked in 40 ms\n"
        "[t=12000] [ble] link state=6 connected=0 leased=1 disc=0x08\n"  # post-lease: no
        "[t=20000] [ble] wifi-settings received (ssid=hitl-absent-7) -> fresh join: scan now\n"
        "[t=20100] [ble] improv notify acked in 2100 ms\n"
        '[t=50760] [ble] "hitl-absent-7" not found in 3 sweeps over 30 s (directed probe '
        "incl.) — Improv error UNABLE_TO_CONNECT; creds kept\n"
        "[t=52000] [ble] link state=6 connected=0 leased=0 disc=0x08\n"  # dead before it
        "[t=60000] [ble] improv notify acked in 60 ms\n"
    )
    m = core.metrics(log)
    assert m["ble_notify_ack_ms"] == [40, 2100, 60]
    assert m["ble_notify_ack_ms_max"] == 2100 and m["ble_notify_ack_ms_p50"] == 60
    assert m["absent_report_ms"] == [30760]
    assert m["absent_ble_drops"] == 1
    # A central that closed after getting the report (the DUT missed LL_TERMINATE): the
    # 0x08 fires > 6 s after the report, so the report was delivered — not a drop.
    late = log.replace("[t=52000]", "[t=58000]")
    assert core.metrics(late)["absent_ble_drops"] == 0
    assert core.metrics("")["ble_notify_ack_ms_max"] is None


def test_join_s_budget_is_graded_and_metric_records():
    s = core.parse_serial(SETUP + FIXED_SAME + NOT_FOUND)
    slow = dict(OK, join_s=21.5)
    ph = _all(dict(OK, join_s=2.1), absent=dict(UNABLE, join_s=30.9))
    ph["joined"] = slow
    g = core.grade(OK, ph, s, 20.0, 45.0)
    assert g["verdict"] == "FAIL" and any("joined: joined in 21.5s" in p for p in g["problems"])
    mx = core.metrics(
        "[t=1] [ble] improv notify acked in 40 ms\n[t=2] [ble] improv notify acked in 900 ms\n"
    )
    recs = core.metric_records(ph, mx, 20.0, 45.0)
    by = {(r["metric"], r.get("phase"), r.get("stat")): r for r in recs}
    assert by[("join_latency", "joined", None)]["ok"] is False
    assert by[("join_latency", "stored", None)] == {
        "v": 1,
        "gate": "improv_fresh_join",
        "metric": "join_latency",
        "unit": "s",
        "value": 2.1,
        "phase": "stored",
        "limit": 20.0,
        "cmp": "<=",
        "ok": True,
    }
    assert by[("not_found_report_latency", "absent", None)]["value"] == 30.9
    assert by[("ble_notify_latency", "improv", "max")]["value"] == 900
    assert by[("ble_notify_latency", "improv", "p50")]["n"] == 2
    assert by[("ble_drops", "absent", None)]["value"] == 0
