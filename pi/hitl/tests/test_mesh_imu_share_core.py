"""mesh_imu_share_core: parsing the firmware's lines and uniform bytes, and the verdict."""

import struct

import mesh_imu_share_core as core

TX = "[mesh] imu tx hz=20 fake=1 tx=612 refused=3 seq=612"
RX = (
    "[mesh] imu rx n=598 from=3170 seq=611 lost=11 stale=0 bad=0 rate_x10=199 age_ms=12 "
    "lat_n=598 lat_min_us=2100 lat_avg_us=6400 lat_max_us=41000 lat_p50_ms=6 lat_p95_ms=14 "
    "lat_p99_ms=31"
)


def raw(seq: int, age: float, sig: float = 1.0, tap: float | None = None) -> bytes:
    t = float(seq // 20) if tap is None else tap
    return struct.pack("<5f", float(seq), float(seq % 1000), sig, t, age) + b"\0" * 64


def poll(t: float, seq: int, age: float = 0.05, **kw) -> core.Poll:
    return core.Poll.of(t, core.uniforms(raw(seq, age, **kw)))


def good() -> core.Report:
    r = core.Report()
    r.baseline = poll(0.0, 0, age=core.AGE_NONE, sig=0.0, tap=0.0)
    r.polls = [poll(1.0 + 0.3 * i, 20 + 6 * i) for i in range(20)]
    r.tx = core.imu_line([TX], "tx")
    r.rx = core.imu_line(["noise", RX], "rx")
    r.after = poll(9.0, 140, age=2.4)
    r.resets = {"a": [], "b": []}
    return r


def test_lines_parse():
    rx = core.imu_line([RX], "rx")
    assert rx["from"] == 0x3170 and rx["rate_x10"] == 199 and rx["lat_p95_ms"] == 14
    assert core.imu_line([TX], "tx")["refused"] == 3
    assert core.imu_line(["[mesh] ok imu fake on"], "rx") == {}
    # A line the bridge prefixed (rig clock) still parses; the last one wins.
    assert core.imu_line(["123 " + RX, RX.replace("n=598", "n=600")], "rx")["n"] == 600


def test_uniform_window():
    u = core.uniforms(raw(1234, 0.25))
    assert u == [1234.0, 234.0, 1.0, 61.0, 0.25]
    try:
        core.uniforms(b"\0" * 8)
    except ValueError:
        pass
    else:
        raise AssertionError("short window accepted")


def test_live_poll_rules():
    assert poll(0, 1234).live()
    assert not poll(0, 1234, age=0.6).live(), "stale"
    assert not poll(0, 1234, sig=0.0).live(), "not the synthetic signature (UI value)"
    assert not poll(0, 1234, tap=7.0).live(), "fields from two samples"


def test_pass_and_summary():
    r = good()
    v, why = core.verdict(r)
    assert (v, why) == ("PASS", [])
    s = r.summary()
    assert s["live_polls"] == 20 and s["rate_hz"] == 19.9
    line = core.result_line(v, r)
    assert line.startswith("RESULT mesh_imu_share verdict=PASS rate_hz=19.9 n=598")


def test_failures():
    r = good()
    r.polls = [poll(1.0 + 0.3 * i, 20, age=0.9) for i in range(20)]
    v, why = core.verdict(r)
    assert v == "FAIL" and any("fresh samples in 0/20" in w for w in why)

    r = good()
    r.polls = [poll(1.0, 50), poll(1.3, 40), poll(1.6, 60), poll(1.9, 70)]
    assert any("not advancing" in w for w in core.verdict(r)[1])

    r = good()
    r.rx = core.imu_line([RX.replace("rate_x10=199", "rate_x10=30")], "rx")
    assert any("rate 3.0 Hz" in w for w in core.verdict(r)[1])

    r = good()
    r.rx = core.imu_line([RX.replace("lat_p50_ms=6", "lat_p50_ms=-1")], "rx")
    assert any("unstamped" in w for w in core.verdict(r)[1])

    r = good()
    r.after = poll(9.0, 140, age=0.1)
    assert any("after the sender stopped" in w for w in core.verdict(r)[1])

    r = good()
    r.baseline = poll(0.0, 5, age=0.2)
    assert any("before the sender started" in w for w in core.verdict(r)[1])

    r = good()
    r.resets = {"b": ["rst:0xc (SW_CPU)"]}
    assert any("b reset" in w for w in core.verdict(r)[1])

    assert core.verdict(core.Report()) == ("FAIL", ["no uniform reads from the receiver"])
