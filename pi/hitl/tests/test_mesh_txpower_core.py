"""Unit tests for mesh_txpower_core (HITL T7, D-906)."""

from mesh_txpower_core import (
    TX_FAIL_ALPHA,
    Pair,
    Phase,
    Result,
    attempt_rate,
    gave_up_more,
    link,
    markdown,
    metrics,
    notes,
    paired_gap,
    verdict,
)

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


def _pairs(held: list[int], ref: list[int], n: int = 100) -> list[Pair]:
    return [Pair(h, n, r, n) for h, r in zip(held, ref)]


def _ok() -> Result:
    return Result(
        fixed=Phase("fixed", 0.86, 580, 0x14),
        converge=Phase("converge", 0.93, 900, 0x11, 4),
        held=Phase("held", 0.995, 800, 0x0F, 1),
        ref=Phase("ref", 0.86, 800, 0x14),
        pairs=_pairs([99, 100, 99, 100, 99, 100, 99, 100], [86, 85, 87, 86, 86, 85, 87, 86]),
        render_fixed={"fps_median": 60},
        render_adaptive={"fps_median": 60},
        resets={"a": [], "b": []},
    )


def test_verdict_passes_a_lossy_board_that_settles_clean():
    ok, why = verdict(_ok())
    assert ok, why


def _clean() -> Result:
    """A strong, clean link: 0x14 delivers 0.96 and the loop settles at the floor."""
    return Result(
        fixed=Phase("fixed", 0.96, 560, 0x14),
        converge=Phase("converge", 0.96, 450, 0x08, 12),
        held=Phase("held", 0.962, 850, 0x08, 0),
        ref=Phase("ref", 0.96, 840, 0x14),
        pairs=_pairs([96, 97, 96, 96, 95, 97, 96, 96], [96, 96, 95, 97, 96, 96, 96, 96]),
        render_fixed={"fps_median": 80},
        render_adaptive={"fps_median": 80},
        resets={"a": [], "b": []},
        rssi=-40,
    )


def _hold(r: Result, blocks: list[tuple[int, int]]) -> None:
    """Give the held blocks their (frames given up, level changes)."""
    for p, (lost, changes) in zip(r.pairs, blocks, strict=True):
        p.held_lost, p.held_changes = lost, changes
    r.held.tx_fail = sum(b[0] for b in blocks)
    r.held.changes = sum(b[1] for b in blocks)


def test_level_changes_are_judged_per_disturbance():
    """#1408: a lost frame is a disturbance the loop must answer, with a bounded recovery."""

    def flap(blocks, converge_lost=0):
        r = _clean()
        r.converge.tx_fail = converge_lost
        _hold(r, blocks)
        return [w for w in verdict(r)[1] if "flapping" in w]

    quiet = [(0, 0)]
    # The recorded runs of the one-unit walk (52205038405, 52272102849, 52347717874) fail.
    assert flap(quiet * 6 + [(1, 4), (0, 7)])
    assert flap(quiet * 3 + [(1, 5), (0, 7), (0, 0), (2, 1), (0, 0)])
    assert flap(quiet * 3 + [(2, 0), (1, 3), (0, 6), (0, 3), (0, 0)])
    # Up, back, the failed level retried, up again: 4. A fifth is one too many.
    assert not flap(quiet * 3 + [(1, 1), (0, 1), (0, 2), (0, 0), (0, 0)])
    assert flap(quiet * 3 + [(1, 1), (0, 1), (0, 2), (0, 1), (0, 0)])
    # Several real disturbances in one run: each has its own bound, whatever the total.
    assert not flap([(1, 3), (0, 1), (1, 2), (0, 2), (0, 0), (1, 1), (0, 3), (0, 0)])
    # A disturbance over two blocks is one: 4 for its first frame, 2 for each further one.
    assert not flap(quiet * 3 + [(2, 1), (1, 7)] + quiet * 3)
    assert flap(quiet * 3 + [(2, 1), (1, 8)] + quiet * 3)
    # A recovery that starts at the end of the converge phase may end in the hold.
    assert not flap([(0, 4), (0, 4)] + quiet * 6, converge_lost=1)
    assert flap([(0, 4), (0, 5)] + quiet * 6, converge_lost=1)


def test_a_link_sent_up_by_a_lost_frame_is_not_judged_as_settled():
    r = _clean()
    _hold(r, [(0, 0)] * 7 + [(1, 1)])
    r.held.pwr_end = 0x14
    ok, why = verdict(r)
    assert ok, why
    assert any("1 frame(s) given up with the loop on" in n for n in notes(r))
    _hold(r, [(0, 0)] * 7 + [(0, 1)])
    assert "settled above" in " ".join(verdict(r)[1])


def test_verdict_fails_each_way():
    assert verdict(_clean())[0], verdict(_clean())[1]
    r = _clean()
    r.converge.pwr_end = 0x14
    assert "never left the top" in " ".join(verdict(r)[1])
    r = _clean()
    r.held.pwr_end = 0x13
    assert not verdict(r)[0]
    r = _clean()
    r.held.rate, r.ref.rate = 0.90, 0.96
    r.pairs = _pairs([90, 91, 89, 90, 90, 91, 89, 90], [96, 95, 97, 96, 96, 95, 97, 96])
    assert "worse than fixed" in " ".join(verdict(r)[1])
    r = _clean()
    r.ref, r.pairs = None, []
    assert "no interleaved" in " ".join(verdict(r)[1])
    r = _clean()
    _hold(r, [(0, 1)] * 5 + [(0, 0)] * 3)
    assert "5 level changes with no frame lost, at most 4 (flapping)" in " ".join(verdict(r)[1])
    r = _clean()
    r.render_adaptive = {"fps_median": 40}
    assert "render" in " ".join(verdict(r)[1])
    r = _clean()
    r.resets["a"] = ["rst:0xc (SW_CPU_RESET)"]
    assert not verdict(r)[0]
    r = _clean()
    r.held = None
    assert not verdict(r)[0]
    # A lossy board whose loss the loop escapes: held is judged against the reference only.
    r = _ok()
    r.held.rate = 0.85
    assert not verdict(r)[0]


def test_a_lossy_link_fails_ungraded_never_skips():
    """Train 1224-336 (rig-5): 0x14 itself delivered 0.72-0.76 per block, held the same, the
    loop searched (13 changes). The run can't grade the loop: it FAILS as ungraded with the
    channel evidence (D-648), and the flapping is a note, not a failure of the loop."""
    r = _clean()
    r.fixed.rate = 0.733
    r.converge = Phase("converge", 0.695, 599, 0x0E, 14)
    r.held = Phase("held", 0.735, 1121, 0x12, 13)
    r.ref = Phase("ref", 0.723, 1146, 0x14)
    r.pairs = _pairs([73, 75, 72, 74, 73, 74, 72, 75], [72, 73, 71, 74, 72, 73, 72, 72])
    r.rssi = -43
    ok, why = verdict(r)
    assert not ok and len(why) == 1 and why[0].startswith("ungraded:"), why
    assert "0.723" in why[0] and "rssi -43 dBm" in why[0] and "ref blocks 0.710..0.740" in why[0]
    assert "SKIP" not in markdown(r, ok, why)
    assert any("13 level changes" in n for n in notes(r))
    # The loop doing worse than fixed on that channel is still the loop's failure.
    r.pairs = _pairs([60, 62, 61, 60, 61, 62, 60, 61], [72, 73, 71, 74, 72, 73, 72, 72])
    r.held.rate = 0.61
    why = verdict(r)[1]
    assert any("worse than fixed" in w for w in why) and any(w.startswith("ungraded:") for w in why)


def test_loop_checks_are_notes_on_a_marginal_channel():
    """Between TARGET and CLEAN_REF the loop may rightly keep searching: reported, not gated."""
    r = _clean()
    r.ref.rate, r.held.rate = 0.915, 0.912
    r.pairs = _pairs([91, 92, 91, 91, 90, 92, 91, 92], [91, 92, 92, 91, 91, 92, 91, 92])
    r.held.changes, r.held.pwr_end, r.converge.pwr_end = 9, 0x14, 0x14
    ok, why = verdict(r)
    assert ok, why
    assert len(notes(r)) == 4 and notes(r)[0].startswith("busy channel")


def test_no_rssi_room_holds_the_top_level():
    """Train 1225-409 (rig-4): the pair heard each other at -66 dBm, below txpower's RSSI room
    (-65), so the loop held 0x14 with no changes while 0x14 delivered 0.96. That is the loop's
    rule, not a fault: not gated, reported as a note. At -65 dBm the checks apply again."""
    r = _clean()
    r.converge = Phase("converge", 0.964, 419, 0x14, 0)
    r.held = Phase("held", 0.957, 852, 0x14, 0)
    r.ref = Phase("ref", 0.954, 852, 0x14)
    r.pairs = _pairs([96, 95, 96, 95, 96, 96, 95, 96], [95, 96, 95, 96, 95, 95, 96, 95])
    r.rssi = -66
    ok, why = verdict(r)
    assert ok, why
    assert any("no RSSI room" in n for n in notes(r))
    _hold(r, [(0, 2)] * 8)
    assert "flapping" in " ".join(verdict(r)[1])
    _hold(r, [(0, 0)] * 8)
    r.rssi = -65
    why = " ".join(verdict(r)[1])
    assert "never left the top" in why and "settled above" in why


def test_paired_gap():
    gap, se, t = paired_gap(_pairs([90, 92, 94], [96, 96, 96]))
    assert abs(gap - 0.04) < 1e-9 and abs(se - 0.02 / 3**0.5) < 1e-9 and abs(t - 0.04 / se) < 1e-9
    assert paired_gap([]) == (0.0, 0.0, 0.0)
    assert paired_gap(_pairs([95], [96]))[2] == 0.0
    assert paired_gap(_pairs([95, 95], [96, 96]))[2] == float("inf")
    # A side without attempts is left out.
    assert paired_gap([Pair(0, 0, 50, 50), Pair(95, 100, 96, 100)])[0] == 0.96 - 0.95


def test_the_gate_judges_the_same_channel_not_a_drifting_one():
    """main 5b661cbf (2026-12-24): the held phase read 0.910-0.940 against a baseline of
    0.958-0.964 measured a minute earlier, 3 of 3 attempts, and the same pair interleaved
    0x08 against 0x14 differed by 0.6 +- 0.8 points. Noisy blocks around one rate pass..."""
    r = _ok()
    r.held.rate, r.ref.rate = 0.955, 0.962
    r.pairs = _pairs([95, 98, 93, 96, 97, 94, 95, 96], [97, 95, 96, 98, 94, 97, 96, 97])
    ok, why = verdict(r)
    assert ok, why
    # ...a 3-point gap that is mostly one bad block is noise, not a verdict...
    r.pairs = _pairs([96, 96, 96, 72, 96, 96, 96, 96], [96, 96, 96, 96, 96, 96, 96, 96])
    ok, why = verdict(r)
    assert ok, why
    # ...and a consistent 3-point gap fails.
    r.pairs = _pairs([93, 94, 93, 92, 93, 94, 93, 92], [96, 97, 96, 95, 96, 97, 96, 95])
    assert "worse than fixed" in " ".join(verdict(r)[1])
    # Within SLACK is never a failure, however consistent.
    r.pairs = _pairs([95, 95, 95, 95, 95, 95, 95, 95], [96, 96, 96, 96, 96, 96, 96, 96])
    assert verdict(r)[0]


def _busy() -> Result:
    """Train 1225-415 (rig-2, a crowded channel): 0x14 delivered 0.930 interleaved, the loop
    settled at 0x08 with 0.901 and no frame given up."""
    r = _clean()
    r.fixed.rate = 0.93
    r.converge = Phase("converge", 0.91, 470, 0x08, 6)
    r.held = Phase("held", 0.901, 1040, 0x08, 1)
    r.ref = Phase("ref", 0.930, 1050, 0x14)
    r.pairs = _pairs([90, 91, 89, 90, 91, 90, 89, 91], [93, 92, 94, 93, 93, 92, 94, 93])
    return r


def test_a_busy_channel_holds_the_loop_to_its_target_not_to_fixed_power():
    """Below the healthy floor the loop is judged by what it promises: TARGET per attempt
    within its own error, no frame given up. The 3-point gap to 0x14 is reported, not gated."""
    r = _busy()
    ok, why = verdict(r)
    assert ok, why
    n = notes(r)
    assert (
        n
        and "busy channel (ref 0.930" in n[0]
        and "gap +0.029" in n[0]
        and "retry airtime 0.110 vs 0.075" in n[0]
    ), n
    # A loop stuck at a level its own sequential test calls lossy fails on a busy channel.
    r = _busy()
    r.held.rate = 0.80
    r.pairs = _pairs([80, 81, 79, 80, 81, 80, 79, 80], [93, 92, 94, 93, 93, 92, 94, 93])
    ok, why = verdict(r)
    assert not ok and any("below the loop's 0.85 lossy rate" in w for w in why), why
    # So does one that gives up frames 0x14 did not, beyond chance.
    r = _busy()
    r.held.tx_fail = 7
    ok, why = verdict(r)
    assert not ok and any("gave up 7 frames on a busy channel against 0" in w for w in why), why
    # Just under the target but within its own error: held, not failed.
    r = _busy()
    r.held.rate = 0.89
    assert verdict(r)[0], verdict(r)[1]
    # The same numbers on a clean channel (reference at the healthy floor) fail the gap rule.
    r = _busy()
    r.ref.rate = 0.962
    r.pairs = _pairs([93, 94, 93, 92, 93, 94, 93, 92], [96, 97, 96, 95, 96, 97, 96, 95])
    r.held.rate = 0.93
    assert "worse than fixed" in " ".join(verdict(r)[1])


# Train 1226-464 attempt 1 (rig-2, channel 11): the sender's own per-block counters, held
# (loop on) and ref (0x14) blocks interleaved ABBA. Held settled at 0x08, stepped to 0x09 and
# 0x0a as blocks missed, and held 0x0a at 86-94 %: the band the loop keeps on purpose.
T464_HELD = [
    (102, 114),
    (101, 113),
    (102, 128),
    (100, 115),
    (103, 120),
    (104, 119),
    (104, 111),
    (101, 117),
]
T464_REF = [
    (102, 111),
    (103, 117),
    (103, 112),
    (102, 111),
    (103, 107),
    (101, 103),
    (102, 105),
    (101, 113),
]


def _t464() -> Result:
    r = _busy()
    r.fixed = Phase("fixed", 0.9256, 551, 0x14)
    r.converge = Phase("converge", 0.9332, 434, 0x08, 12)
    r.held = Phase("held", 817 / 937, 937, 0x0A, 2)
    r.ref = Phase("ref", 817 / 879, 879, 0x14)
    r.pairs = [Pair(h, ha, f, fa) for (h, ha), (f, fa) in zip(T464_HELD, T464_REF)]
    r.rssi = -23
    return r


def test_464_busy_channel_hold_band_passes_with_its_cost_recorded():
    r = _t464()
    ok, why = verdict(r)
    assert ok, why
    n = " ".join(notes(r))
    assert "hold band (0.85-0.9): 0.872, 2.8 points under the target" in n, n
    assert "retry airtime 0.147 vs 0.076" in n, n
    m = {x["metric"]: x for x in metrics(r)}
    assert all(x["phase"] == "busy" for x in m.values())
    assert round(m["held_ack_rate"]["value"], 1) == 87.2 and m["held_ack_rate"]["limit"] == 85
    assert round(m["held_target_shortfall"]["value"], 1) == 2.8
    assert round(m["held_retry_airtime"]["value"], 1) == 14.7
    assert round(m["ref_retry_airtime"]["value"], 1) == 7.6
    assert round(m["retry_airtime_ratio"]["value"]) == 194
    assert m["held_tx_fail"]["value"] == 0 and m["ref_tx_fail"]["value"] == 0


def test_464_numbers_with_a_stuck_loop_fail():
    # The same channel, but the loop stays on a level delivering 80 % (its sequential test
    # fails such a level within ~53 attempts): over 937 attempts that is a loop that didn't act.
    r = _t464()
    r.held = Phase("held", 0.80, 937, 0x08, 0)
    ok, why = verdict(r)
    assert not ok and any("a level it should have left" in w for w in why), why
    # Frames given up beyond what 0x14 gave up still fail inside the band.
    r = _t464()
    r.held.tx_fail = 7
    assert not verdict(r)[0]


def test_484_busy_channel_loop_that_gave_up_six_frames_fails():
    """Train 1226-484, rig-1: held 0.876 at 0x0a (2 level changes) gave up 6 frames over 929
    attempts, 0x14 none over 862; the loop climbed one unit at a time after a channel dip."""
    r = _t464()
    r.held = Phase("held", 0.8762, 929, 0x0A, 2, tx_fail=6)
    r.ref = Phase("ref", 0.9443, 862, 0x14, 0, tx_fail=0)
    ok, why = verdict(r)
    assert not ok and any("gave up 6 frames on a busy channel against 0" in w for w in why), why
    # 484's other run: 2 vs 0 at 0.948 vs 0.955 is the channel (p = 0.25).
    r = _t464()
    r.held = Phase("held", 0.9477, 860, 0x08, 2, tx_fail=2)
    r.ref = Phase("ref", 0.9553, 850, 0x14, 0, tx_fail=0)
    assert verdict(r)[0], verdict(r)[1]


def test_475_busy_channel_frame_given_up_at_both_powers_passes():
    """Train 1226-475, rig-4: 0.95 per attempt at both powers, and 0x14 gave up a frame too.
    One frame each is the channel, not the loop."""
    r = _t464()
    r.held = Phase("held", 0.9499, 859, 0x08, 0, tx_fail=1)
    r.ref = Phase("ref", 0.9487, 858, 0x14, 0, tx_fail=1)
    ok, why = verdict(r)
    assert ok, why
    m = {x["metric"]: x for x in metrics(r)}
    assert m["held_tx_fail"]["value"] == 1 and m["ref_tx_fail"]["value"] == 1
    assert "limit" not in m["held_tx_fail"]


def test_gave_up_more_is_an_exact_one_sided_test():
    held, ref = Phase("held", 0.95, 900, 0x08, 0), Phase("ref", 0.95, 900, 0x14, 0)
    assert gave_up_more(held, ref) is None
    held.tx_fail, ref.tx_fail = 1, 1
    assert gave_up_more(held, ref) is None
    held.tx_fail, ref.tx_fail = 1, 0
    assert abs(gave_up_more(held, ref) - 0.5) < 1e-9
    held.tx_fail = 4  # 0.5**4 = 0.0625: not beyond chance at 5 %
    assert gave_up_more(held, ref) > TX_FAIL_ALPHA
    held.tx_fail = 5  # 0.031
    assert gave_up_more(held, ref) < TX_FAIL_ALPHA


def test_quiet_channel_keeps_the_gap_rule_and_no_busy_limit():
    r = _clean()
    assert verdict(r)[0]
    m = {x["metric"]: x for x in metrics(r)}
    assert m["held_ack_rate"]["phase"] == "clean" and "limit" not in m["held_ack_rate"]
