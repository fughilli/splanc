"""relock_force_core: which kept cache locks count, which are bad, and the loads without one."""

from __future__ import annotations

import relock_force_core as core


def line(gen, verdict, lock, u=198000):
    return (
        f"10:00:00.000Z [cachelock] gen={gen} {verdict} u={u} l={lock} best=140000 r=203700 try=7\n"
    )


def log(kept, extra=""):
    """The setup effect's two verdicts, then `kept` loads that relock once and keep a good lock."""
    out = line(1, "retry", 90000) + line(1, "keep", 90000)
    for g in range(10, 10 + kept):
        out += line(g, "retry", 153000) + line(g, "keep", 141000 + g)
    return out + extra


def judge(text, **kw):
    return core.judge(core.verdicts(text), core.late_lines(text), **kw)


def test_good_locks_pass_and_loads_without_one_are_counted():
    verdict, why, stats = judge(log(80, line(200, "retry", 141000) + line(201, "cut", 300000)))
    assert (verdict, why) == ("PASS", "")
    assert (stats["kept"], stats["bad"], stats["cut_off"]) == (80, 0, 2)


def test_too_few_kept_locks_fail_with_the_count():
    cut = "".join(line(g, "retry", 141000) for g in range(200, 221))
    verdict, why, stats = judge(log(79, cut))
    assert verdict == "FAIL" and "only 79 kept locks" in why
    assert stats["cut_off"] == 21


def test_a_bad_lock_counts_when_it_is_kept_even_if_a_recheck_repairs_it():
    repaired = "10:00:05.000Z [cachelock] gen=200 recheck-repaired u=153000 l=141000 r=203700 rechecks=1 repaired=1\n"
    for kind in ("keep", "keep-last"):
        verdict, why, stats = judge(log(99, line(200, kind, 153000) + repaired))
        assert verdict == "FAIL" and "1 of 100 kept locks bad" in why
        assert stats["bad"] == 1 and stats["cut_off"] == 0


def test_one_bad_lock_fails_and_the_other_bar_does_not_count():
    text = log(98, line(200, "keep", 153000) + line(201, "keep", 153000))
    verdict, why, stats = judge(text)
    assert verdict == "FAIL" and "2 of 100 kept locks bad" in why
    assert (stats["bad_pct"], stats["bad_relocks_pct"]) == (2.0, 50.5)
    assert judge(text, bad_max=core.BAD_KEPT_INFO)[0] == "PASS"
    more = text + line(202, "keep", 153000)
    assert judge(more, bad_max=core.BAD_KEPT_INFO)[0] == "FAIL"


def test_a_very_bad_or_slower_lock_and_a_late_frame_fail_under_either_bar():
    late = "10:00:06.000Z [late] n=1 max=28073 ago_ms=955 why: tail_us=22197 lock_us=0\n"
    for extra, want in (
        (line(200, "keep", 170000), "more than 15 %"),
        (line(200, "keep", 145000, u=144000), "slower than their unlocked frame"),
        (late, "late frames in 1 s"),
    ):
        for bad_max in (core.BAD_KEPT_MAX, core.BAD_KEPT_INFO):
            verdict, why, _ = judge(log(99, extra), bad_max=bad_max)
            assert verdict == "FAIL" and want in why


def test_the_ceilings_hold():
    assert judge(log(90).replace("l=141", "l=155"))[0] == "FAIL"
    assert judge(log(90).replace("u=198000", "u=226000"))[0] == "FAIL"


def test_the_next_load_comes_before_the_first_recheck():
    # A lock is kept 5 relocks (9 frames each) after 8 unlocked frames at the earliest, and is rechecked
    # 240 frames later (cache_lock.h kConfirm, kProbe, kRecheckFrames). The longest load is a
    # flooded one: 1.6 s and the pause. Deck B renders at up to 55 fps in that time.
    assert 1.6 + core.PAUSE_S < (8 + 5 * 9 + 240) / 55
