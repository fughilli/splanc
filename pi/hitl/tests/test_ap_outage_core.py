"""The AP-outage HITL gate's pure logic (harness/ap_outage_core.py): the outage timeline
parse and the verdict (desk D-646)."""

import ap_outage_core as core

SSID = '"hitl-rig-1"'
START = "[t=60000] [wifi] console: simulated AP outage for 240 s (the AP comes back on another channel)\n"
LOST = "[t=75020] [wifi] AP silent for 15000 ms — link lost, rejoining in the background (effect keeps running)\n"


def sweep(t: int, n: int) -> str:
    return (
        f"[t={t}] [wifi] {SSID} not in the last scan — background scan {n} (effect keeps running)\n"
    )


def sweeps_until(end: int) -> str:
    """Sweeps on the auto backoff (5, 10, 20, 40, then 60 s) from the loss to `end`."""
    out, t, n, gap = [], 75020 + 5000, 1, 5000
    while t < end:
        out.append(sweep(t, n))
        n += 1
        gap = min(gap * 2, 60000)
        t += 1600 + gap
    return "".join(out)


OVER = "[t=300000] [wifi] simulated AP outage over\n"
FOUND = (
    '[t=341000] [wifi] background scan found "hitl-rig-1" bssid=98:fe:54:0a:00:8e ch=11 — joining\n'
)
LEASE = "[t=343500] *** DHCP LEASE ACQUIRED — IP 10.42.0.117 over heapless WiFi ***\n"
GOOD = START + LOST + sweeps_until(300000) + OVER + sweep(339400, 9) + FOUND + LEASE


def test_parse_good_timeline():
    tl = core.parse(GOOD)
    assert tl["start_ms"] == 60000 and tl["outage_s"] == 240
    assert tl["lost_after_start_ms"] == 15020
    assert tl["over_after_start_ms"] == 240000
    assert tl["rejoin_after_over_ms"] == 43500
    assert tl["lease_ip"] == "10.42.0.117"
    assert tl["sweeps_during_outage"] >= 6
    assert tl["max_sweep_gap_ms"] <= 61600
    assert not tl["rebooted"]


def test_grade_good_passes():
    g = core.grade(core.parse(GOOD), True)
    assert g["verdict"] == "PASS", g["problems"]


def test_field_bug_never_noticed_fails():
    # Before the fix: the board stays "associated" to the silent AP, never sweeps and
    # never rejoins (the D-646 report).
    g = core.grade(core.parse(START + OVER), None)
    assert g["verdict"] == "FAIL"
    text = " ".join(g["problems"])
    assert "never detected" in text and "no background sweep" in text and "never rejoined" in text


def test_sweeps_that_give_up_fail():
    # Sweeps stop ~90 s in and never resume: "gave up looking".
    log = START + LOST + sweep(80020, 1) + sweep(91620, 2) + sweep(113220, 3) + sweep(154820, 4)
    log += OVER + FOUND + LEASE
    g = core.grade(core.parse(log), True)
    assert g["verdict"] == "FAIL"
    assert any("gave up looking" in p for p in g["problems"])


def test_slow_rejoin_and_unreachable_fail():
    late = "[t=420000] *** DHCP LEASE ACQUIRED — IP 10.42.0.117 over heapless WiFi ***\n"
    g = core.grade(core.parse(START + LOST + sweeps_until(300000) + OVER + late), False)
    assert g["verdict"] == "FAIL"
    text = " ".join(g["problems"])
    assert "120 s after" in text and "no wss client" in text


def test_reboot_fails_and_lease_before_over_does_not_count():
    early = "[t=50000] *** DHCP LEASE ACQUIRED — IP 10.42.0.117 over heapless WiFi ***\n"
    log = early + START + LOST + "ESP-ROM:esp32c6-20220919\n" + OVER
    tl = core.parse(log)
    assert tl["lease_ms"] is None and tl["rebooted"]
    g = core.grade(tl, None)
    assert g["verdict"] == "FAIL"
    assert any("rebooted" in p for p in g["problems"])


def test_no_console_is_skip():
    g = core.grade(core.parse(""), None)
    assert g["verdict"] == "SKIP"
