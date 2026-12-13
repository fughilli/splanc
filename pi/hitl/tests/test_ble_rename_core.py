"""The BLE live-rename HITL gate's pure logic (harness/ble_rename_core.py)."""

import ble_rename_core as core

BOOT = "ESP-ROM:esp32c6-20220919\nrst:0x15 (USB_UART_HPSYS),boot:0xc (SPI_FAST_FLASH_BOOT)\n"


def fx(n, t0=10.0, f0=600):
    return "".join(
        f"[fx] t={t0 + i:.2f} frame={f0 + 60 * i} update=ok shade_cancelled=0/120\n"
        for i in range(n)
    )


RUNNING = BOOT + fx(3, 0.0, 0) + '[player] renamed to "hitl-rn-ab12-adv"\n' + fx(20)


def name_phase(want, names, seen_s, lead=0.8):
    w = {"ok": seen_s is not None, "seen_s": seen_s, "names": names, "startup_s": 0.5}
    return {"want": want, "watch": w, "lead_s": lead, "on_air_s": core.on_air_s(w, lead)}


ADV_OK = name_phase("new", [[0.1, "old", True], [0.9, "new", True]], 0.9)


def test_on_air_adds_the_lead():
    assert core.on_air_s({"ok": True, "seen_s": 1.2}, 0.75) == 1.95
    assert core.on_air_s({"ok": False, "seen_s": None}, 0.75) is None
    assert core.on_air_s(None, 1.0) is None


def test_name_phase_pass_and_slow_fail():
    assert core.grade_name_phase(ADV_OK, 5.0)[0] == "PASS"
    slow = name_phase("new", [[0.1, "old", True], [6.0, "new", True]], 6.0)
    v, why = core.grade_name_phase(slow, 5.0)
    assert v == "FAIL" and "took" in why


def test_name_never_changes_is_a_fail():
    stuck = name_phase("new", [[0.1, "old", True]], None)
    v, why = core.grade_name_phase(stuck, 5.0)
    assert v == "FAIL" and "never advertised" in why and "'old'" in why


def test_scanner_saw_nothing_fails():
    # D-648: a BLE scan that never sees the board FAILS (DUT or rig), never a SKIP.
    blind = name_phase("new", [], None)
    assert core.grade_name_phase(blind, 5.0) == ("FAIL", "the scanner never saw the board")
    assert core.grade_name_phase({"want": "x", "error": "ssh timeout (scanner hung)"}, 5) == (
        "FAIL",
        "ssh timeout (scanner hung) (the rig's BLE side)",
    )
    assert core.grade_name_phase({"want": "x", "error": "wss rename failed: Boom"}, 5) == (
        "FAIL",
        "wss rename failed: Boom",
    )
    assert core.grade_name_phase(None, 5.0) == ("FAIL", "not run")


def test_already_on_air_past_the_bound_is_inconclusive():
    # The adapter lock held the scan off for 7 s; the first sighting was already new.
    late = name_phase("new", [[0.1, "new", True]], 0.1, lead=7.0)
    assert core.grade_name_phase(late, 5.0)[0] == core.INCONCLUSIVE


def test_missing_improv_uuid_fails():
    bad = name_phase("new", [[0.1, "old", True], [0.9, "new", False]], 0.9)
    bad["watch"]["ok"] = False  # the watcher only matches Improv-carrying sightings
    bad["on_air_s"] = None
    assert core.grade_name_phase(bad, 5.0)[0] == "FAIL"


def test_conn_needs_the_link_to_survive():
    p = dict(ADV_OK, exchange={"ok": True}, reply_names=["old", "new", "new"])
    assert core.grade_conn(p, 5.0)[0] == "PASS"
    dropped = dict(ADV_OK, exchange={"ok": True}, reply_names=["old", "new"])
    assert core.grade_conn(dropped, 5.0)[0] == "FAIL"
    infra = {"want": "new", "exchange": {"ok": False, "error": "no player device found in scan"}}
    assert core.grade_conn(infra, 5.0)[0] == "FAIL"  # D-648


def test_long_name_keeps_the_improv_advert():
    shown = name_phase("hitl-rn-ab12-LLLLLLLLLLLLLLLLL", [[0.4, "x" * 29, True]], 0.4)
    assert core.grade_long(shown)[0] == "PASS"
    masked = name_phase("hitl-rn-ab12-L", [[0.2, "hitl-rn-ab12-conn", True]], None)
    v, why = core.grade_long(masked)
    assert v == "PASS" and "cached" in why
    broken = name_phase("hitl-rn-ab12-L", [[0.2, "", False]], None)
    assert core.grade_long(broken)[0] == "FAIL"


def test_running_needs_no_reset_and_advancing_frames():
    assert core.grade_running(RUNNING)[0] == "PASS"
    rebooted = RUNNING + BOOT + fx(6, 0.0, 0)
    v, why = core.grade_running(rebooted)
    assert v == "FAIL" and "reset" in why
    stopped = BOOT + '[player] renamed to "x"\n' + fx(2)
    assert core.grade_running(stopped)[0] == "FAIL"
    assert core.grade_running(BOOT + fx(10))[0] == "FAIL"  # no rename captured (D-648)


def test_grade_overall():
    conn = dict(ADV_OK, exchange={"ok": True}, reply_names=["a", "new", "new"])
    phases = {
        "adv": ADV_OK,
        "conn": conn,
        "long": ADV_OK,
        "final": ADV_OK,
        "improv": {"ok": True, "url": "http://10.42.0.5/"},
    }
    g = core.grade(phases, RUNNING, 5.0)
    assert g["verdict"] == "PASS", g
    g = core.grade(dict(phases, improv={"ok": False, "error": "improv error 3"}), RUNNING, 5.0)
    assert g["verdict"] == "FAIL" and g["problems"][0].startswith("improv")
    # The scanner never saw the board on the core phase: FAIL (D-648), not SKIP.
    g = core.grade(dict(phases, adv=name_phase("new", [], None)), RUNNING, 5.0)
    assert g["verdict"] == "FAIL" and g["problems"] == ["adv: the scanner never saw the board"]
    # An inconclusive latency on a side phase doesn't fail the run...
    late = name_phase("new", [[0.1, "new", True]], 0.1, lead=7.0)
    g = core.grade(dict(phases, final=late), RUNNING, 5.0)
    assert g["verdict"] == "PASS" and g["inconclusive"][0].startswith("final:")
    # ...but on the core claim (adv) the run proved nothing: FAIL.
    g = core.grade(dict(phases, adv=late), RUNNING, 5.0)
    assert g["verdict"] == "FAIL" and "latency was not measured" in g["problems"][0]
    # A failed Improv provisioning is a FAIL even when the rig's BLE side never got
    # going (owner rule: a failed provisioning never SKIPs).
    hung = {"ok": False, "error": "BLE transport failed: provisioner hung"}
    g = core.grade(dict(phases, improv=hung), RUNNING, 5.0)
    assert g["verdict"] == "FAIL" and g["problems"][0].startswith("improv")


# Serial capture lines are stamped with the container's UTC clock (seconds of day here:
# 04:53:16.896Z = 17596.896), the same clock ble_name_watch stamps sightings with.
DAY = 1_700_000_000 - (1_700_000_000 % 86400)  # a UTC midnight
SERIAL = (
    '04:53:16.896Z [ble] renamed advertisement to "new"\n'
    '04:53:35.921Z [ble] renamed advertisement to "c" (applies when the central disconnects)\n'
    "04:53:44.332Z [t=131471] [ble] link state=6 connected=0 leased=1 disc=0x08\n"
)


def watched(want, seen_sod, start_sod):
    names = [[0.1, "old", True, DAY + start_sod + 0.1], [1.0, want, True, DAY + seen_sod]]
    w = {"ok": True, "seen_s": 1.0, "names": names, "scan_start_wall": DAY + start_sod}
    return {"want": want, "watch": w, "lead_s": 0.0, "on_air_s": 1.0}


def test_fw_latency_from_the_firmware_rename_line():
    p = watched("new", 17597.4, 17590.0)
    fw = core.fw_latency(p, SERIAL)
    assert fw == {"fw_s": 0.504, "bracketed": True}
    late = watched("new", 17597.4, 17597.0)  # scan started after the firmware applied it
    assert core.fw_latency(late, SERIAL)["bracketed"] is False
    assert core.fw_latency(p, "") is None
    assert core.fw_latency(watched("zzz", 1.0, 0.0), SERIAL) is None


def test_fw_latency_after_disconnect_counts_from_the_link_drop():
    p = watched("c", 17625.1, 17620.0)
    assert core.fw_latency(p, SERIAL, after_disconnect=True) == {"fw_s": 0.768, "bracketed": True}


def test_grade_prefers_the_firmware_clock():
    # Harness clock says 7 s (scanner lead), firmware clock 0.5 s with the scan running.
    p = dict(watched("new", 17597.4, 17590.0), on_air_s=7.0)
    p["fw"] = core.fw_latency(p, SERIAL)
    v, why = core.grade_name_phase(p, 5.0)
    assert v == "PASS" and "0.50s" in why
    slow = dict(watched("new", 17606.0, 17590.0), on_air_s=9.0)
    slow["fw"] = core.fw_latency(slow, SERIAL)
    assert core.grade_name_phase(slow, 5.0)[0] == "FAIL"
    unbracketed = dict(watched("new", 17606.0, 17600.0), on_air_s=9.0)
    unbracketed["fw"] = core.fw_latency(unbracketed, SERIAL)
    assert core.grade_name_phase(unbracketed, 5.0)[0] == core.INCONCLUSIVE
