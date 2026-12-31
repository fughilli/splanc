"""relock_force's verdict on the cache lock's real rule and on broken copies of it.

Each binary is relock_force_sim.cc built with one version of cache_lock.h (BUILD.bazel). It prints
the log lines of whole runs, and the test asks relock_force's own judge() about each run. No late
frames here: only a board can show those.
"""

from __future__ import annotations

import os
import subprocess

import pytest
import relock_force_core as core

RUNS = 200


def red(rule: str, bad_pct: int, wrong_pct: int = 0) -> float:
    """The share of simulated runs that fail."""
    sim = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"relock_force_sim_{rule}")
    out = subprocess.run(
        [sim, str(RUNS), str(bad_pct), str(wrong_pct)],
        check=True,
        capture_output=True,
        text=True,
        timeout=60,
    ).stdout
    runs = out.split("=== run ")[1:]
    assert len(runs) == RUNS
    return sum(core.judge(core.verdicts(t))[0] == "FAIL" for t in runs) / RUNS


# On the images on record 4 to 27 % of the relocks were bad.
@pytest.mark.parametrize("bad_pct", [8, 15, 22])
def test_the_real_rule_passes(bad_pct):
    assert red("real", bad_pct) <= 0.02


@pytest.mark.parametrize("rule", ["keeps_first", "two_agree", "ignores_best", "loose", "never"])
def test_a_broken_rule_fails(rule):
    assert red(rule, 22) >= 0.95


@pytest.mark.parametrize("rule", ["keeps_first", "loose", "never"])
def test_these_fail_on_an_image_with_few_bad_relocks_too(rule):
    assert red(rule, 8) >= 0.9


def test_a_rule_that_keeps_locks_slower_than_unlocked_fails():
    # It takes a load that locks wrong lines: without one this rule keeps the same locks as the real one.
    assert red("keeps_slower", 22, wrong_pct=3) >= 0.9
    assert red("real", 22, wrong_pct=3) <= 0.02


def test_known_gap_a_weaker_rule_on_a_good_image():
    # With few bad relocks one run often misses these two; the share of bad locks in the result
    # line and cache_lock_test have to show them. If this fails the gap is closed: move them up.
    for rule in ("two_agree", "ignores_best"):
        assert 0.05 < red(rule, 8) < 0.9


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
