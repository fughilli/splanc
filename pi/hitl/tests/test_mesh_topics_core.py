"""mesh_topics_core: parsing the firmware's `MESH TOPICS` lines and uniform bytes, airtime,
and the three verdicts (mesh_imu_share, mesh_topic_pub, mesh_neighbour)."""

import struct

import mesh_topics_core as core

TX = (
    "[mesh] topic tx hz=20 scope=local fake=1 tx=612 refused=3 bytes=96696 records=4284 "
    "seq=612 peers=1 nearest_milli=0,0,0,-1000 mb_posted=0 mb_full=0 post_busy=0"
)
RX = (
    "[mesh] topic rx k=0 n=598 from=3170 seq=611 lost=11 stale=0 bad=0 self=0 rate_x10=199 "
    "age_ms=12 lat_n=598 lat_min_us=2100 lat_avg_us=6400 lat_max_us=41000 lat_p50_ms=6 "
    "lat_p95_ms=14 lat_p99_ms=31"
)
MESHST = "[mesh] meshst originated=10 delivered=20 relayed=7 cancelled=0"


def imu_raw(seq: int, age: float, sig: float = 1.0, tap: float | None = None) -> bytes:
    t = float(seq // 20) if tap is None else tap
    return struct.pack("<5f", float(seq), float(seq % 1000), sig, t, age) + b"\0" * 64


def imu_poll(t: float, seq: int, age: float = 0.05, **kw) -> core.ImuPoll:
    return core.ImuPoll.of(t, core.floats(imu_raw(seq, age, **kw), core.IMU_SLOTS))


def good_imu() -> core.Stream:
    r = core.Stream()
    r.baseline = imu_poll(0.0, 0, age=core.AGE_NONE, sig=0.0, tap=0.0)
    r.polls = [imu_poll(1.0 + 0.3 * i, 20 + 6 * i) for i in range(20)]
    r.tx = core.report_line([TX], "[mesh] topic tx ")
    r.rx = core.rx_from(["noise", RX], 0x3170)
    r.after = imu_poll(9.0, 140, age=2.4)
    r.seconds = 30.6
    return r


def test_lines_parse():
    tx = core.report_line([TX], "[mesh] topic tx ")
    assert tx["tx"] == 612 and tx["bytes"] == 96696 and tx["scope"] == "local"
    assert tx["nearest_milli"] == "0,0,0,-1000"
    rx = core.rx_from([RX], 0x3170)
    assert rx["from"] == 0x3170 and rx["n"] == 598 and rx["lat_p50_ms"] == 6
    assert core.rx_from([RX], 0x1234) == {}
    assert core.meshst(["x", MESHST])["relayed"] == 7


def test_uniform_window():
    u = core.floats(imu_raw(41, 0.02), core.IMU_SLOTS)
    p = core.ImuPoll.of(1.0, u)
    assert (p.seq, p.seq_mod, p.sig, p.tap) == (41.0, 41.0, 1.0, 2.0)
    try:
        core.floats(b"\0" * 8, core.IMU_SLOTS)
    except ValueError:
        pass
    else:
        raise AssertionError("short window accepted")


def test_live_rules():
    assert imu_poll(0, 41).live()
    assert not imu_poll(0, 41, age=0.7).live()
    assert not imu_poll(0, 41, sig=0.0).live()
    assert not imu_poll(0, 41, tap=5.0).live()
    assert core.CountPoll(0, 12.0, 0.1).live()
    assert not core.CountPoll(0, 0.0, 0.1).live()
    assert not core.CountPoll(0, 12.5, 0.1).live()
    assert not core.CountPoll(0, 12.0, 0.9).live()


def test_airtime():
    # 612 packets of 158 B over 30.6 s, one copy: 20 Hz x ~0.57 ms = ~1.1 %.
    a = core.airtime_pct(612, 612 * 158, 30.6, 1)
    assert 0.9 < a < 1.4, a
    assert abs(core.airtime_pct(612, 612 * 158, 30.6, 6) - 6 * a) < 1e-9
    assert core.airtime_pct(0, 0, 30.0, 1) == 0.0


def test_stream_pass_and_summary():
    r = good_imu()
    v, why = core.verdict(r)
    assert v == "PASS", why
    s = r.summary()
    assert s["live_polls"] == 20 and s["rate_hz"] == 19.9 and s["airtime_pct"] > 0
    line = core.result_line("mesh_imu_share", v, r)
    assert "verdict=PASS" in line and "lat_p50_ms=6" in line and "airtime_pct=" in line


def test_stream_failures():
    r = good_imu()
    r.baseline = imu_poll(0, 3, age=0.1)
    assert any("before the publisher" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.polls = [imu_poll(1.0 + i, 20, age=0.9) for i in range(10)]
    assert any("fresh" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.polls = [imu_poll(1.0 + i, 20) for i in range(10)]
    assert any("advancing" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.rx = dict(r.rx, rate_x10=30)
    assert any("rate" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.rx = dict(r.rx, lat_p50_ms=-1)
    assert any("unstamped" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.after = imu_poll(9.0, 140, age=0.1)
    assert any("stopped" in w for w in core.verdict(r)[1])
    r = good_imu()
    r.resets = {"b": ["rst:0xc (SW_CPU)"]}
    assert any("b reset" in w for w in core.verdict(r)[1])
    assert core.verdict(core.Stream())[0] == "FAIL"


def test_count_stream():
    r = core.Stream()
    r.baseline = core.CountPoll(0, 0.0, core.AGE_NONE)
    r.polls = [core.CountPoll(1.0 + 0.3 * i, 20.0 + 6 * i, 0.04) for i in range(20)]
    r.rx = core.rx_from([RX], 0x3170)
    r.after = core.CountPoll(9.0, 140.0, 2.6)
    assert core.verdict(r, "topic values")[0] == "PASS"


def nb_good() -> core.Neighbour:
    r = core.Neighbour(members=["b", "c"], n_nodes=3)
    r.quiet = core.NbPhase("quiet", 0, 0, 20.0, {"b": 10, "c": 12}, {"b": 0, "c": 0})
    r.local = core.NbPhase("local", 400, 400 * 158, 20.0, {"b": 14, "c": 15}, {"b": 398, "c": 395})
    r.mesh = core.NbPhase("mesh", 400, 400 * 158, 20.0, {"b": 390, "c": 401}, {"b": 399, "c": 400})
    r.peers = 2.0
    r.nearest = [0.0, 0.0, 0.0, -1.0]
    r.value_live = True
    return r


def test_neighbour_pass():
    r = nb_good()
    v, why = core.neighbour_verdict(r)
    assert v == "PASS", why
    assert abs(r.airtime(r.mesh) - 3 * r.airtime(r.local)) < 1e-9
    line = core.neighbour_result_line(v, r)
    assert "peers=2.0" in line and "mesh_airtime_pct=" in line


def test_neighbour_failures():
    r = nb_good()
    r.local.relayed = {"b": 300, "c": 15}
    assert any("b relayed 290" in w for w in core.neighbour_verdict(r)[1])
    r = nb_good()
    r.mesh.relayed = {"b": 20, "c": 401}
    assert any("b relayed only" in w for w in core.neighbour_verdict(r)[1])
    r = nb_good()
    r.local.received = {"b": 100, "c": 395}
    assert any("one-hop" in w for w in core.neighbour_verdict(r)[1])
    r = nb_good()
    r.peers = 1.0
    assert any("mesh/peers" in w for w in core.neighbour_verdict(r)[1])
    r = nb_good()
    r.value_live = False
    r.nearest = []
    why = core.neighbour_verdict(r)[1]
    assert any("nearest" in w for w in why) and any("never saw" in w for w in why)


# -- mesh_agent_tools ---------------------------------------------------------------------

# member_record.rs `the_web_decoder_golden` (and web/tests/meshMember.test.ts): six records.
GOLDEN = bytes.fromhex(
    "00092c01efbeadde526f636b00000000000000000000000000000000000000000000000000000000"
    "01000000312e32302e302d6465760000000000000000000000000000000000000000000000000000"
    "0201018004030201666f6c6c6f770000000000000000000000000000000000000000000000000000"
    "030104012b1ac1000c0000000200ffff08696d752f71756174000000000000000000000000000000"
    "03020130ffff0000f40100000000ffff0a73686f772f6c6576656c00000000000000000000000000"
    "04021400070000000100000005726f636b2f00000000000000000000000000000000000000000000"
)


def test_member_records_decode():
    m = core.decode_member(GOLDEN)
    assert (m["name"], m["version"], m["leds"], m["firmware"]) == (
        "Rock",
        "1.20.0-dev",
        300,
        0xDEADBEEF,
    )
    assert m["caps"] == ["imu", "topics"]
    assert m["programs"] == [
        {"slot": "deck_b", "renders": True, "mix": 128, "hash": 0x01020304, "id": "follow"}
    ]
    heard = core.topic_row(m, "heard", "imu/quat")
    assert heard and (
        heard["origin"],
        heard["rate_hz"],
        heard["age_ms"],
        heard["lost"],
        heard["p50_ms"],
    ) == (0x1A2B, 19.3, 12, 2, None)
    sub = core.topic_row(m, "subscribed", "show/level")
    assert sub and sub["origin"] == core.ORIGIN_CONTROL and sub["age_ms"] == 500
    assert m["publisher"] == {
        "mesh": False,
        "fake": True,
        "hz": 20,
        "sent": 7,
        "refused": 1,
        "prefix": "rock/",
    }
    assert core.fnv1a(b"abc") == 0x1A47E90B
    try:
        core.decode_member(GOLDEN[:50])
    except ValueError:
        pass
    else:
        raise AssertionError("a torn record was accepted")


def _rec(kind: int, *fields: bytes) -> bytes:
    r = bytes([kind]) + b"".join(fields)
    return r + b"\0" * (core.REC_SIZE - len(r))


def _topic(role: int, origin: int, rate_x10: int, age: int, name: bytes = b"test/count") -> bytes:
    return _rec(
        3,
        bytes([role, 1, 0]),
        struct.pack("<HHIHH", origin, rate_x10, age, 0, 4),
        bytes([len(name)]),
        name,
    )


def good_agent() -> core.AgentTools:
    r = core.AgentTools(p_node=0x3170, driver_hash=0xCAFE, driver_answer="MESH_MEMBER_OK")
    ident = _rec(0, bytes([4 | 8 | 16]), struct.pack("<HI", 60, 1), b"gw")
    r.gateway = core.decode_member(ident)
    r.cue = core.decode_member(_topic(2, core.ORIGIN_CONTROL, 0, 30))
    drv = _rec(2, bytes([2, 1, 0]), struct.pack("<I", 0xCAFE), core.DRIVER_NAME.encode())
    pub = _rec(4, bytes([1]), struct.pack("<HII", 20, 300, 0), b"\0")
    r.p = core.decode_member(drv + pub + _topic(0, 0, 200, 40))
    r.s = core.decode_member(_topic(2, 0x3170, 0, 60) + _topic(1, 0x3170, 196, 60))
    r.reads_s = [1.2, 0.8]
    return r


def test_agent_tools_verdict():
    assert core.agent_tools_verdict(good_agent()) == ("PASS", [])
    assert "verdict=PASS" in core.agent_tools_result_line("PASS", good_agent())
    r = good_agent()
    r.cue = core.decode_member(_topic(2, 0x3170, 0, 30))
    assert "set_topic values did not reach s" in core.agent_tools_verdict(r)[1][0]
    r = good_agent()
    r.gateway["programs"] = [{"slot": "driver", "id": "x", "hash": 1}]
    assert any("gateway loaded the driver" in w for w in core.agent_tools_verdict(r)[1])
    r = good_agent()
    r.p["programs"][0]["hash"] = 1
    assert any("p's driver is" in w for w in core.agent_tools_verdict(r)[1])
    r = good_agent()
    r.s = core.decode_member(_topic(2, 0x3170, 0, 5000) + _topic(1, 0x3170, 196, 5000))
    assert any("does not follow p" in w for w in core.agent_tools_verdict(r)[1])
    r = good_agent()
    r.p["publisher"]["hz"] = 0
    assert any("publish settings" in w for w in core.agent_tools_verdict(r)[1])
