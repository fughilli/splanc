"""Unit tests for the long-run video latency/jitter/burst analysis (video_latency_core).

The rig-side probe (wss_video_latency.py) prints raw CAL/F/P/T rows; these tests feed
synthetic rows with a known device clock offset + drift, known stalls and known TCP
counters, and pin the latency, jitter, stall attribution and verdict the HITL gate
reports."""

import pytest
from video_latency_core import (
    Policy,
    analyze,
    find_clock_steps,
    fit_clock,
    parse,
    percentile,
    result_line,
    run_status,
)

pytestmark = pytest.mark.requirements("PR-10")

OFF = 5000.0  # device clock = host clock - OFF (ms)
FPS = 30.0
PERIOD = 1000.0 / FPS


def _cal(phase, t, n=12, drift=0.0, rtt=2.0):
    rows = []
    for k in range(n):
        t0 = t + k * 20.0
        extra = 0.0 if k % 3 == 0 else 7.0  # only some pings are queue-free
        t3 = t0 + rtt + extra
        dev = (t0 + rtt / 2.0) - OFF + drift * (t0 - 1_000_000.0)
        rows.append(f"CAL {phase} {t0:.3f} {dev:.3f} {t3:.3f}")
    return rows


def _stream(
    n, t_start=1_000_500.0, lat=lambda i: 4.0, retrans=lambda i: 0, rwnd=lambda i: 0, drift=0.0
):
    rows = []
    for i in range(n):
        t = t_start + i * PERIOD
        rows.append(f"F {i} {t:.3f} {t:.3f} 0 1200 1210 0")
        dev = t + lat(i) - OFF + drift * (t - 1_000_000.0)
        rows.append(f"P {t:.3f} {dev:.3f} {t + lat(i) + 1:.3f}")
        rows.append(f"T {t:.3f} {retrans(i)} 0 1 2000 500 10 {rwnd(i)} 4096 0 200000")
    return rows


def _text(stream_rows, drift=0.0, end="done", post=True):
    rows = _cal("pre", 1_000_000.0, drift=drift)
    rows += stream_rows
    if post:
        rows += _cal("post", 1_000_500.0 + 3700 * PERIOD, drift=drift)
    rows.append(f"END {end}")
    return "\n".join(rows)


def test_clock_fit_uses_min_rtt_samples_and_drift():
    run = parse(_text(_stream(10), drift=20e-6))
    fit = fit_clock(run)
    assert fit is not None
    assert fit.rtt_ms == pytest.approx(2.0)
    assert fit.drift * 1e6 == pytest.approx(20.0, abs=0.5)
    # A device time maps back onto the host clock it came from.
    t = 1_050_000.0
    dev = t - OFF + 20e-6 * (t - 1_000_000.0)
    assert fit.to_host(dev) == pytest.approx(t, abs=0.1)


def test_steady_stream_has_tight_latency_and_no_stalls():
    stats = analyze(parse(_text(_stream(300), drift=30e-6)), FPS)
    assert stats is not None
    assert stats.frames_applied == 300
    assert stats.lat(50) == pytest.approx(4.0, abs=0.2)
    assert stats.lat(99) == pytest.approx(4.0, abs=0.2)
    assert percentile(stats.intervals_ms, 50) == pytest.approx(PERIOD, abs=0.1)
    assert stats.jitter_ms < 0.2
    assert stats.stalls == []
    assert stats.fps_applied == pytest.approx(30.0, abs=0.2)
    assert run_status(stats) == ("PASS", "ok")


def _burst_lat(i):
    # frames 100..108 queue behind a ~250 ms stall, then drain back to back
    if 100 <= i < 109:
        return 250.0 - (i - 100) * PERIOD + (i - 100) * 1.0
    return 4.0


def test_stall_with_catchup_is_attributed_to_tcp_retransmit():
    stats = analyze(
        parse(_text(_stream(300, lat=_burst_lat, retrans=lambda i: 1 if i >= 105 else 0))), FPS
    )
    assert len(stats.stalls) == 1
    st = stats.stalls[0]
    assert st.at_seq == 100
    assert st.gap_ms == pytest.approx(250.0 + PERIOD - 4.0, abs=1.0)
    assert st.catchup == 8
    assert st.cause == "tcp_retransmit"
    assert stats.lat(100) == pytest.approx(250.0, abs=1.0)
    line = result_line(stats, run_status(stats))
    assert "stalls=1" in line and "stall_causes=tcp_retransmit:1" in line


def test_stall_while_window_limited_is_attributed_to_device():
    stats = analyze(
        parse(_text(_stream(300, lat=_burst_lat, rwnd=lambda i: 400_000 if i >= 103 else 0))), FPS
    )
    assert [s.cause for s in stats.stalls] == ["device_window_full"]
    stats = analyze(parse(_text(_stream(300, lat=_burst_lat))), FPS)
    assert [s.cause for s in stats.stalls] == ["device_busy"]


def test_verdict_fails_without_calibration_and_on_drop_or_loss():
    # D-648: a device that never answered the calibration FAILS, never a SKIP.
    assert run_status(analyze(parse("END error:x"), FPS)) == (
        "FAIL",
        "no calibration pongs (the device never answered)",
    )
    rows = _stream(100)
    # drop every other pong -> half the frames never confirmed applied
    rows = [r for k, r in enumerate(rows) if not (r.startswith("P") and (k // 3) % 2)]
    stats = analyze(parse(_text(rows)), FPS)
    assert run_status(stats)[0] == "FAIL"
    stats = analyze(parse(_text(_stream(100), end="error:ConnectionError:closed")), FPS)
    assert run_status(stats) == ("FAIL", "stream ended early: error:ConnectionError:closed")
    stats = analyze(parse(_text(_stream(300, lat=_burst_lat))), FPS)
    assert run_status(stats, Policy(max_p99_ms=100.0))[0] == "FAIL"
    assert run_status(stats, Policy(max_stalls_per_min=0.1))[0] == "FAIL"


def test_parse_ignores_garbage_and_counts_unmatched_pongs():
    run = parse("noise\nF x y\nP 1.000 2.0 3.0\nE 1.0 device-error b'x'\nEND done\n")
    assert run.unmatched_pongs == 1
    assert run.errors and run.end == "done"


def test_present_at_runs_report_shown_frame_latency_and_lateness():
    # --present-delay-ms 100: each frame is shown ~100 ms after capture, 1 ms late.
    rows = _stream(60)
    epoch = int(1_000_400.0 - OFF)
    rows.insert(0, f"TB {epoch} {-OFF:.3f} 100.0")
    for i in range(60):
        t = 1_000_500.0 + i * PERIOD
        shown_at = int(round(t + 101.0 - OFF - epoch))
        rows.append(f"A {i + 1} {t + 5:.3f} {i + 1} 1 {shown_at} 2 1")
    stats = analyze(parse(_text(rows)), FPS)
    assert stats.shown == 60
    assert stats.dev_dropped == 2
    assert percentile(stats.disp_lat_ms, 50) == pytest.approx(101.0, abs=1.0)
    assert percentile(stats.shown_late_ms, 99) == pytest.approx(1.0)
    assert percentile(stats.disp_intervals_ms, 50) == pytest.approx(PERIOD, abs=1.0)
    assert "shown=60" in result_line(stats, run_status(stats))


def _clock_back(text, from_host_ms, back_ms):
    """The device clock (millis()) steps back by back_ms at host time from_host_ms: every
    device time answered after it (P rows, CAL rows) reads back_ms lower."""
    out = []
    for line in text.splitlines():
        p = line.split()
        if p and p[0] == "P" and float(p[1]) >= from_host_ms:
            p[2] = f"{float(p[2]) - back_ms:.3f}"
        elif p and p[0] == "CAL" and float(p[2]) >= from_host_ms:
            p[3] = f"{float(p[3]) - back_ms:.3f}"
        out.append(" ".join(p))
    return "\n".join(out)


# A real c6 step (#815): systimer bits 28-30 lost = 7168 x 2^18 ticks at 16 MHz.
STEP_MS = 7168 * 16.384


def test_a_device_clock_step_back_fails_naming_the_step_not_fake_latencies():
    t_step = 1_000_500.0 + 1999.5 * PERIOD  # between frames 1999 and 2000
    text = _clock_back(_text(_stream(3600)), t_step, STEP_MS)
    stats = analyze(parse(text), FPS)
    # Unguarded, the clock fit spreads the step over the run as a ~-1e6 ppm "drift"
    # and reports seconds of latency on a device that kept up with every frame.
    assert stats.frames_applied == 3600
    assert stats.drift_ppm < -100_000
    assert [(c.at_seq, round(c.back_ms)) for c in stats.clock_steps] == [
        (2000, round(STEP_MS - PERIOD))
    ]
    verdict, reason = run_status(stats)
    assert verdict == "FAIL"
    assert reason == (
        f"device clock stepped back >= {STEP_MS - PERIOD:.0f} ms at frame 2000: "
        "latencies invalid (millis() discontinuity)"
    )
    line = result_line(stats, (verdict, reason))
    assert "lat_p50_ms=" not in line and "ivl_p50_ms=" not in line and "stalls=" not in line
    assert f"clock_steps=1 clock_step_back_ms={STEP_MS - PERIOD:.0f} " in line
    assert "applied=3600 " in line and line.startswith("RESULT verdict=FAIL ")


def test_a_step_outside_the_stream_or_a_small_one_is_still_named():
    # After the last frame, before the post burst: only the post burst sees it.
    t_post = 1_000_500.0 + 3700 * PERIOD
    stats = analyze(parse(_clock_back(_text(_stream(300)), t_post, 2736.0)), FPS)
    assert [(c.at_seq, c.where) for c in stats.clock_steps] == [(None, "after the last frame")]
    assert run_status(stats)[1].startswith("device clock stepped back >= 2")
    # Two steps (a small one, then a big one) are both counted; the reason names the big one.
    text = _clock_back(_text(_stream(600)), 1_000_500.0 + 99.5 * PERIOD, 1638.4)
    text = _clock_back(text, 1_000_500.0 + 399.5 * PERIOD, STEP_MS)
    stats = analyze(parse(text), FPS)
    assert [c.at_seq for c in stats.clock_steps] == [100, 400]
    assert run_status(stats)[1].endswith(
        "at frame 400 (+1 more): latencies invalid (millis() discontinuity)"
    )


def test_queueing_never_reads_as_a_clock_step():
    # A 250 ms stall then a back-to-back catch-up: device times stay in order.
    assert find_clock_steps(parse(_text(_stream(300, lat=_burst_lat)))) == []
    # A long backlog that drains (latency 5 s falling to 4 ms) is not a step either.
    stats = analyze(parse(_text(_stream(600, lat=lambda i: max(4.0, 5000.0 - i * 40.0)))), FPS)
    assert stats.clock_steps == [] and not stats.clock_invalid


def test_an_impossible_fitted_drift_fails_as_an_inconsistent_clock():
    # A step that only the calibration bursts straddle, too small to see between two
    # frames but still a broken fit: the drift guard catches it.
    stats = analyze(parse(_text(_stream(300), drift=-2000e-6)), FPS)
    assert stats.clock_steps == []
    verdict, reason = run_status(stats)
    assert verdict == "FAIL" and reason.startswith(
        "device clock inconsistent: fitted drift -2000 ppm"
    )
    assert "lat_p50_ms=" not in result_line(stats, (verdict, reason))
