"""Unit tests for mesh_txpower_core (HITL T7, D-906)."""

from mesh_txpower_core import Phase, Result, attempt_rate, link, verdict

NB = (
    "[mesh] nb id=1130 mac=02:00:00:00:11:30 rssi=-41 rssi_avg=-42 age_ms=12 first_ms=900 "
    "rx=88 tx_ok={ok} tx_fail={fail} retries={rt} ch=6 advert=1 advert_age_ms=300 adv_ch=6 "
    "pwr={pwr} pwr_est=100 pwr_windows=12 pwr_changes={ch}"
)


def test_link_and_attempt_rate():
    a = link([NB.format(ok=100, fail=0, rt=10, pwr=20, ch=0), "noise"], "1130")
    b = link([NB.format(ok=600, fail=2, rt=50, pwr=17, ch=3)], "1130")
    assert a and b and (a.pwr, b.pwr, b.pwr_changes) == (20, 17, 3)
    rate, n = attempt_rate(a, b)
    assert n == 500 + 40 + 8 and abs(rate - 500 / 548) < 1e-9
    assert link([NB.format(ok=1, fail=0, rt=0, pwr=18, ch=0)], "beef") is None
    # An old image's nb line (no pwr fields) still parses.
    old = "[mesh] nb id=1130 rssi=-40 rssi_avg=-40 tx_ok=3 tx_fail=0 retries=0"
    assert link([old], "1130").pwr == -1


def _ok() -> Result:
    return Result(
        fixed=Phase("fixed", 0.86, 580, 0x14),
        converge=Phase("converge", 0.93, 900, 0x11, 4),
        held=Phase("held", 0.995, 510, 0x0F, 1),
        render_fixed={"fps_median": 60},
        render_adaptive={"fps_median": 60},
        resets={"a": [], "b": []},
    )


def test_verdict_passes_a_lossy_board_that_settles_clean():
    ok, why = verdict(_ok())
    assert ok, why


def test_verdict_fails_each_way():
    r = _ok()
    r.converge.pwr_end = 0x14
    assert "never left the top" in " ".join(verdict(r)[1])
    r = _ok()
    r.held.rate = 0.85
    assert not verdict(r)[0]
    r = _ok()
    r.held.pwr_end = 0x13
    assert not verdict(r)[0]
    r = _ok()
    r.fixed.rate, r.held.rate = 0.999, 0.97
    assert "worse than fixed" in " ".join(verdict(r)[1])
    r = _ok()
    r.held.changes = 9
    assert "flapping" in " ".join(verdict(r)[1])
    r = _ok()
    r.render_adaptive = {"fps_median": 40}
    assert "render" in " ".join(verdict(r)[1])
    r = _ok()
    r.resets["a"] = ["rst:0xc (SW_CPU_RESET)"]
    assert not verdict(r)[0]
    r = _ok()
    r.held = None
    assert not verdict(r)[0]
