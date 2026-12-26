"""netstack_c5_sta_core: host re-check of the C5 M3 (WPA2 station) firmware verdict and
the ACK-against-signal report."""

import netstack_c5_sta_core as core

_RES = (
    "M3 RESULT aes={aes} auth={auth} assoc=0 keys={keys} gtk_len={gtk} leased={leased} "
    "pings={pings}/5 decrypt_ok=64 decrypt_fail=0 rekeys=0 join_ms=541 tx_attempts=301 "
    "tx_acked=216 tx_other=0 ap_rssi_avg=-70 ap_rssi_min=-71 ap_rssi_max=-66\n"
)
_STUDY = (
    "  9.6 ACKRATE rate=1M gap_ms=15 pwr=20 sent=40 acked=26 timeout=14 other=0 "
    "ap_rssi_avg=-69 ap_frames=8\n"
    " 27.5 ACKRATE rate=24M gap_ms=15 pwr=20 sent=40 acked=24 timeout=16 other=0 "
    "ap_rssi_avg=-69 ap_frames=8\n"
    " 29.8 ACKBIN rssi=-72 sent=2 acked=2\n"
    " 29.8 ACKBIN rssi=-100 sent=3 acked=3\n"
    " 29.8 ACKBIN rssi=-70 sent=294 acked=209\n"
)


def _log(verdict="PASS", aes=7, auth=0, keys=1, gtk=16, leased=1, pings=5):
    res = _RES.format(aes=aes, auth=auth, keys=keys, gtk=gtk, leased=leased, pings=pings)
    return _STUDY + res + f"M3 VERDICT {verdict}\n"


def test_parse_result_fields():
    r = core.parse_result(_log())
    assert r["aes"] == 7 and r["gtk_len"] == 16
    assert (r["pings"], r["pings_of"]) == (5, 5)
    assert r["ap_rssi_avg"] == -70


def test_pass():
    status, why = core.verdict(_log())
    assert status == "PASS", why
    assert "5/5 pings" in why and "216/301" in why


def test_no_verdict_line_fails():
    assert core.verdict("boot...\n")[0] == "FAIL"


def test_device_fail_is_reported():
    status, why = core.verdict(_log(verdict="FAIL open auth"))
    assert status == "FAIL" and "open auth" in why


def test_pass_without_result_fails():
    assert core.verdict("M3 VERDICT PASS\n")[0] == "FAIL"


def test_host_recheck_catches_bad_numbers():
    assert core.verdict(_log(aes=3))[0] == "FAIL"  # software AES only
    assert core.verdict(_log(auth=1))[0] == "FAIL"
    assert core.verdict(_log(gtk=0))[0] == "FAIL"
    assert core.verdict(_log(leased=0))[0] == "FAIL"
    status, why = core.verdict(_log(pings=2))
    assert status == "FAIL" and "2/5" in why


def test_ackrate_and_bins():
    rows = core.parse_ackrate(_log())
    assert [r["rate"] for r in rows] == ["1M", "24M"]
    assert rows[0]["acked"] == 26 and rows[0]["gap_ms"] == 15 and rows[0]["pwr"] == 20
    assert core.parse_ackbins(_log()) == [(-100, 3, 3), (-72, 2, 2), (-70, 294, 209)]


def test_sync_ip():
    assert core.sync_ip("SYNC r3 ip=10.42.0.106") == ("r3", "10.42.0.106")
    assert core.sync_ip("SYNC r3: no GO in 60 s") is None


def test_station_picks_our_one():
    rep = {"stations": [{"mac": "D0:CF:13:F9:31:7C", "signal_dbm": -59, "rx_packets": 17}]}
    st = core.station(rep)
    assert st["signal_dbm"] == -59 and st["rx_packets"] == 17
    assert core.station(rep, mac="d0:cf:13:f9:31:7c")["rx_packets"] == 17
    assert core.station({"stations": []}) is None
    assert core.station({"stations": [{"mac": "a"}, {"mac": "b"}]}) is None


def test_ap_rows_join_deltas_between_sync_points():
    ack = core.parse_ackrate(_log())
    snaps = {
        "r0": {"rx_packets": 17, "signal_dbm": -59, "signal_avg_dbm": -58},
        "r1": {"rx_packets": 43, "signal_dbm": -60, "signal_avg_dbm": -59},
        "r2": None,  # the AP read failed: no AP numbers for the 24M block
    }
    rows = core.ap_rows(ack, snaps)
    assert rows[0]["ap_rx"] == 26 and rows[0]["our_signal_at_ap"] == -60
    assert rows[0]["our_signal_avg_at_ap"] == -59
    assert rows[1]["ap_rx"] is None and rows[1]["our_signal_at_ap"] is None


# ---- M5 (5 GHz) ---------------------------------------------------------------------------

_AP = (
    "AP UP ch=36 mac=aa:bb:cc:00:11:22 rekey_s=60\n"
    "APRX port=9000 n=37\nAPRX port=9002 n=40\n"
    "APSTA mac=D0:CF:13:F9:31:7C rssi=-41\nAPDUMP joins=1 leaves=0 END\n"
)


def _log5(band=5, ch=36, rekeys=1, grp_after=3):
    return (
        _log()
        .replace("ap_rssi_max=-66", f"ap_rssi_max=-66 band={band} ch={ch} grp_after={grp_after}")
        .replace("rekeys=0", f"rekeys={rekeys}")
    )


def test_ap_up_and_dump():
    assert core.parse_ap_up(_AP) == (36, "aa:bb:cc:00:11:22")
    rx, sta = core.parse_ap_dump(_AP)
    assert rx == {0: 37, 2: 40}
    assert sta == {"d0:cf:13:f9:31:7c": -41}


def test_ap_rows_5g_fills_missing_ports_with_zero():
    rows = core.ap_rows_5g(core.parse_ackrate(_log()), {0: 37})
    assert [r["ap_rx"] for r in rows] == [37, 0]


def test_verdict_5g():
    assert core.verdict_5g(_log5(), 36)[0] == "PASS"
    assert core.verdict_5g(_log5(band=2, ch=1), 36)[0] == "FAIL"
    assert core.verdict_5g(_log5(ch=40), 36)[0] == "FAIL"
    status, why = core.verdict_5g(_log5(rekeys=0), 36)
    assert status == "FAIL" and "rekey" in why
    status, why = core.verdict_5g(_log5(grp_after=0), 36)
    assert status == "FAIL" and "new group key" in why
