"""netstack_c5_rx_sniff_core: host re-check of the C5 M1 firmware verdict."""

import netstack_c5_rx_sniff_core as core

_OK = (
    "RESULT frames=812 beacons=240 hdr_off=64 (240/240) integ_ok=230 integ_n=236 rx_bad=4 "
    "bss_matched=5/6 max_len=412 hwm=3 vendor_during=0 next_in_ring=40\n"
    "M1 VERDICT PASS hdr_off=64 beacons=240 integ_ok=230/236 bss_matched=5/6\n"
)


def test_parse_result_fields():
    r = core.parse_result(_OK)
    assert r["beacons"] == 240
    assert r["hdr_off"] == 64 and r["hdr_off_n"] == 240 and r["hdr_off_of"] == 240
    assert r["bss_matched"] == 5 and r["bss_matched_ref"] == 6
    assert r["vendor_during"] == 0


def test_pass():
    status, why = core.verdict(_OK)
    assert status == "PASS", why
    assert "240 beacons" in why


def test_no_verdict_line_fails():
    assert core.verdict("boot...\n")[0] == "FAIL"


def test_device_fail_is_reported():
    status, why = core.verdict("M1 VERDICT FAIL fewer than 10 beacons in our ring\n")
    assert status == "FAIL" and "fewer than 10" in why


def test_device_pass_with_c6_header_fails_on_host():
    log = _OK.replace("hdr_off=64 (240/240)", "hdr_off=92 (240/240)")
    status, why = core.verdict(log)
    assert status == "FAIL" and "92" in why


def test_device_pass_with_malformed_beacons_fails_on_host():
    log = _OK.replace("integ_ok=230 integ_n=236", "integ_ok=100 integ_n=236")
    assert core.verdict(log)[0] == "FAIL"


def test_vendor_still_receiving_fails():
    log = _OK.replace("vendor_during=0", "vendor_during=17")
    status, why = core.verdict(log)
    assert status == "FAIL" and "vendor" in why
