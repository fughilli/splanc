"""Offline tests for the text-formatting smoke test's grading (log_text_smoke_core)."""

from __future__ import annotations

import log_text_smoke_core as core

# 2026-12 splanc.mini C6 @160 MHz, from a real LOG BENCH (the HITL gate's baseline).
TODAY = (
    "[logbench] lines=5 iters=500 encode=28924ns vsnprintf=90200ns render=125488ns "
    "bytes=158/370 mismatches=0\n"
)
STATUS = (
    "[player-netstack] map=200 leds heap=35592 max=20468\n"
    "[net] t=5010 segs=0 ooo=0 dup=0 rto=0 ring_hwm=5\n"
)
TEXT_ACK = "[log] build=421f0020:252740:4dea8d8c (text) ring hwm=1622/4096 drops=0\n"
BIN_ACK = "[log] build=421f0020:252740:4dea8d8c (records) ring hwm=1622/4096 drops=0\n"


def stats(records: int, undecoded: int = 0) -> str:
    return f"[dut_console] records={records} bad_frames=0 undecoded={undecoded}\n"


def bench(encode=28924, vsn=90200, render=125488, rec=158, txt=370, mism=0) -> str:
    return (
        f"[logbench] lines=5 iters=500 encode={encode}ns vsnprintf={vsn}ns render={render}ns "
        f"bytes={rec}/{txt} mismatches={mism}\n"
    )


def test_parse_bench_reads_the_line():
    b = core.parse_bench("noise\n" + TODAY + "more\n")
    assert b == {
        "lines": 5,
        "iters": 500,
        "encode": 28924,
        "vsnprintf": 90200,
        "render": 125488,
        "rec_bytes": 158,
        "text_bytes": 370,
        "mismatches": 0,
    }
    assert core.parse_bench("no bench here") is None


def test_todays_numbers_pass_with_headroom():
    assert core.grade_bench(core.parse_bench(TODAY)) == []
    # The worst run seen (render 130 us) passes too.
    assert core.grade_bench(core.parse_bench(bench(encode=29156, vsn=90376, render=130376))) == []


def test_render_regression_fails():
    p = core.grade_bench(core.parse_bench(bench(render=170000)))  # 1.88x vsnprintf
    assert any("renderer regressed" in x for x in p)


def test_encode_not_cheaper_fails():
    p = core.grade_bench(core.parse_bench(bench(encode=60000)))  # 0.67x vsnprintf
    assert any("no longer clearly cheaper" in x for x in p)


def test_everything_slower_hits_the_ceilings():
    p = core.grade_bench(core.parse_bench(bench(encode=58000, vsn=200000, render=300000)))
    assert any("vsnprintf 200000" in x for x in p)
    assert any("render 300000" in x for x in p)


def test_mismatch_fails_and_quotes_the_line():
    out = "[logbench] line 2 differs:\n  vsnprintf a  render    b\n" + bench(mism=1)
    p = core.grade_bench(core.parse_bench(out), out)
    assert any("differs from vsnprintf on 1" in x for x in p)


def test_no_bench_line_fails():
    assert core.grade_bench(None) == ["no [logbench] line in the console answer to LOG BENCH"]


def test_text_and_bin_windows():
    assert core.grade_text_window(TEXT_ACK, STATUS + stats(0)) == []
    assert core.grade_bin_window(BIN_ACK, STATUS + stats(14)) == []
    p = core.grade_text_window(TEXT_ACK, STATUS + stats(3))
    assert any("record frame(s) on a LOG TEXT console" in x for x in p)
    p = core.grade_text_window(BIN_ACK, "nothing\n" + stats(0))
    assert any("LOG TEXT not acknowledged" in x for x in p)
    assert any("no plain-text status line" in x for x in p)
    p = core.grade_bin_window(BIN_ACK, STATUS + stats(0))
    assert any("no record frames after LOG BIN" in x for x in p)
    p = core.grade_bin_window(BIN_ACK, STATUS + stats(5, undecoded=2))
    assert any("could not decode" in x for x in p)
    p = core.grade_bin_window(BIN_ACK, STATUS)
    assert any("no [dut_console] stats line" in x for x in p)


def test_grade_verdict():
    g = core.grade(TODAY, TEXT_ACK, STATUS + stats(0), BIN_ACK, STATUS + stats(9))
    assert g["verdict"] == "PASS" and g["bench"]["render"] == 125488
    g = core.grade("", TEXT_ACK, STATUS + stats(0), BIN_ACK, STATUS + stats(9))
    assert g["verdict"] == "FAIL"
