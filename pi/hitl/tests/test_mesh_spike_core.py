"""The mesh spike's console parsing and verdicts (mesh_spike_core): the lines below are
the exact formats mesh_spike_impl.h prints."""

import re

from mesh_spike_core import (
    DISCOVERY_ANSWER,
    IDLE_CHANNEL_FALLBACK,
    RxStat,
    Scenario,
    TxStat,
    discovery_state,
    full_power_short,
    parse_line,
    pick_idle_channel,
    rate_hist,
    retries_proven,
    timestamp_found,
    verdict,
)

RX = (
    "[mesh] rx tag=7 src=0a:5c:4d:00:00:01 frames=120 uniq=30 retry_bit=90 env_dup=90 env_old=0 "
    "env_badmic=0 env_other=0 rssi=-41/-38/-35 nf=-96 rates=120,0,0,0|0,0,0,0,0,0,0,0|0 ch_ok=120 "
    "ch_bad=0 len_ok=120 len_bad=0 rxst_bad=0 ts_lag=180/4200 ia_n=29 ia_err_avg=35 ia_err_max=410"
)
TX = (
    "[mesh] tx tag=7 type=1 rate=0 ack=1 tries=4 len=200 frames=30 attempts=120 confirmed=0 failed=30 "
    "nocompl=0 compl_us=2950/3010/3300 pongs=0 hist=0,0,0,0,0,0,0,0 st0=0 st5=120 stx=0 acks_seen=0"
)


def test_parse_lines():
    kind, kv = parse_line("12345 " + RX)
    assert kind == "rx" and kv["tag"] == "7" and kv["src"] == "0a:5c:4d:00:00:01"
    assert parse_line("[fx] t=1.0 frame=3") is None
    kind, kv = parse_line("[mesh] rxv len=262 reap_us=99 seq=4 retry=0 " + "ab" * 92)
    assert kind == "rxv" and kv["hex"] == "ab" * 92 and kv["len"] == "262"


def test_rx_and_tx_stats():
    r = RxStat.from_kv(parse_line(RX)[1])
    assert (r.frames, r.uniq, r.retry_bit, r.env_dup) == (120, 30, 90, 90)
    assert (r.rssi_min, r.rssi_avg, r.rssi_max, r.ts_lag_min, r.ts_lag_max) == (
        -41,
        -38,
        -35,
        180,
        4200,
    )
    assert r.rates == {"1": 120}
    t = TxStat.from_kv(parse_line(TX)[1])
    assert (t.frames, t.attempts, t.confirmed, t.st_ack_timeout, t.retried) == (30, 120, 0, 120, 0)
    assert t.compl_us == (2950, 3010, 3300)
    assert rate_hist("1,0,0,2|0,0,0,0,5,0,0,0|1") == {"1": 1, "11": 2, "24": 5, "?": 1}


def test_ghost_retry_proof():
    rx = RxStat.from_kv(parse_line(RX)[1])
    tx = TxStat.from_kv(parse_line(TX)[1])
    assert retries_proven(Scenario("ghost", 30, tx, rx))
    # A MAC that never retries: one copy per frame on air.
    once = RxStat.from_kv(
        parse_line(RX.replace("frames=120", "frames=30").replace("retry_bit=90", "retry_bit=0"))[1]
    )
    assert not retries_proven(Scenario("ghost", 30, tx, once))


def test_timestamp_and_verdict():
    rx = RxStat.from_kv(parse_line(RX)[1])
    assert timestamp_found(rx)
    busy = RxStat.from_kv(parse_line(RX.replace("ia_err_avg=35", "ia_err_avg=3776"))[1])
    assert timestamp_found(busy)  # a shared channel's CSMA backoff (rig-2 under CI load)
    bad = RxStat.from_kv(parse_line(RX.replace("ia_err_avg=35", "ia_err_avg=90000"))[1])
    assert not timestamp_found(bad)
    good = Scenario("idle.bcast_1M.a_to_b", 30, None, rx)  # 30 of 30 accepted
    lossy = Scenario("idle.bcast_1M.b_to_a", 40, None, rx)  # 30 of 40
    ok, why = verdict({good.name: good, lossy.name: lossy}, [good.name, lossy.name, "assoc.x"])
    assert (
        not ok
        and any("b_to_a" in w for w in why)
        and any("assoc.x: not measured" in w for w in why)
    )
    ping = Scenario("p", 4, None, None, rtts_us=[3000, 4000, 5000, 9000], turns_us=[1000] * 4)
    lat = ping.latency_ms()
    assert ping.delivery == 1.0 and lat["rtt_p50"] == 4.5 and lat["air_p50"] == 1.75


def test_lost_seqs():
    from mesh_spike_core import lost_seqs

    assert lost_seqs("ff" * 32, 100) == []
    assert lost_seqs("fe" + "ff" * 31, 20) == [0]
    assert lost_seqs("ff7f" + "00" * 30, 18) == [15, 16, 17]


def test_discovery_state():
    # MESH DISCOVER's answers (mesh_glue.h); the boot line is not one.
    assert discovery_state("123 [mesh] discovery on (listening)") == {"on": True, "listening": True}
    assert discovery_state("[mesh] discovery on") == {"on": True, "listening": False}
    assert discovery_state("[mesh] discovery off") == {"on": False, "listening": False}
    assert discovery_state("[mesh] discovery off (listening)") == {"on": False, "listening": True}
    assert (
        discovery_state("[mesh] discovery: in no mesh (boot); listening for an open mesh to join")
        is None
    )
    assert re.search(DISCOVERY_ANSWER, "9 [mesh] discovery on (listening)")
    assert not re.search(DISCOVERY_ANSWER, "[mesh] discovery: in no mesh (boot); listening")
    assert (
        discovery_state("[mesh] discovery: off (boot; largest free block 1, free 2; needs 3 and 4)")
        is None
    )


def test_full_power_short_any_rssi():
    hot = RxStat.from_kv(parse_line(RX.replace("rssi=-41/-38/-35", "rssi=1/2/4"))[1])
    cool = RxStat.from_kv(parse_line(RX)[1])
    # rig-2 c6-71226c -> c6-11f914 at +1..+4 dBm: 30 of 60 heard -> measured again.
    assert full_power_short(Scenario("idle.bcast_1M_noadv.b_to_a", 60, None, hot))
    # #1036: c6-71226c -> c6-003f08 at -19 dBm, 84 %: the board, not the receiver ->
    # measured again too (the old RSSI gate never fired on it).
    assert full_power_short(Scenario("idle.bcast_1M_noadv.b_to_a", 36, None, cool))
    # Delivered: nothing to re-measure.
    assert not full_power_short(Scenario("x", 30, None, hot))
    # Nothing heard at all: not a power problem, judged as is.
    assert not full_power_short(Scenario("x", 60, None, None))


def _ac(**interference):
    return {
        "channel": 11,
        "estimates": {k[2:]: {"interference": {"mean": v}} for k, v in interference.items()},
    }


def test_pick_idle_channel_least_interfered():
    # rig-5's 2026-12-21 estimates: ch6 is the worst, ch1 the best.
    ch, why = pick_idle_channel(_ac(ch1=1.37, ch6=5.44, ch11=1.67))
    assert ch == 1
    assert "ch6=5.44" in why


def test_pick_idle_channel_ties_and_partial_estimates():
    assert pick_idle_channel(_ac(ch11=0.5, ch1=0.5))[0] == 1
    st = {"estimates": {"6": {"interference": {"mean": 3.0}}, "11": {"busy": {"mean": 0.2}}}}
    assert pick_idle_channel(st)[0] == 6  # ch11 has no interference estimate


def test_pick_idle_channel_falls_back():
    for st in (None, {}, {"estimates": {}}, {"estimates": {"x": {"interference": {"mean": 1}}}}):
        ch, why = pick_idle_channel(st)
        assert ch == IDLE_CHANNEL_FALLBACK
        assert "fallback" in why
    assert pick_idle_channel(None, fallback=1)[0] == 1
