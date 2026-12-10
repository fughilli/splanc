"""The deploy-in-step verdict (deploy_sync_core): one switch frame per fixture, no
dark or flicker frame, and the two switches within one frame + the skew budget."""

from deploy_sync_core import SKEW_BUDGET_MS, colour, find_switch, verdict

RED = [(200, 0, 0)] * 12
GREEN = [(0, 200, 0)] * 12
DARK = [(0, 0, 0)] * 12


def strip(switch_s, fps=60.0, seconds=3.0, start=0.003, old=RED, new=GREEN, patch=None):
    out = []
    t = start
    while t < seconds:
        out.append((t, new if t >= switch_s else old))
        t += 1.0 / fps
    for i, px in (patch or {}).items():
        out[i] = (out[i][0], px)
    return out


def test_colour():
    assert colour(RED) == "r"
    assert colour(GREEN) == "g"
    assert colour(DARK) == ""
    assert colour([(200, 200, 0)] * 12) == "rg"
    assert colour([(0, 5, 255)] * 12) == "b", "a dim channel doesn't count as lit"


def test_in_step_passes():
    v = verdict(strip(1.500), strip(1.505, start=0.011), "r", "g")
    assert v.ok, v.problems
    assert abs(v.skew_ms) < 20


def test_apart_fails():
    v = verdict(strip(1.0), strip(1.3), "r", "g")
    assert not v.ok
    assert v.skew_ms > 250
    assert any("apart" in p for p in v.problems)


def test_limit_is_a_frame_plus_budget():
    v = verdict(strip(1.0, fps=30.0), strip(1.0, fps=30.0), "r", "g")
    assert abs(v.limit_ms - (1000 / 30 + SKEW_BUDGET_MS)) < 0.5


def test_dark_frame_fails():
    a = strip(1.5)
    i = next(k for k, (t, _) in enumerate(a) if t >= 1.5)
    v = verdict(strip(1.5, patch={i - 1: DARK}), strip(1.5), "r", "g")
    assert not v.ok
    assert any("dark frame" in p for p in v.problems)


def test_flicker_back_fails():
    a = strip(1.5)
    i = next(k for k, (t, _) in enumerate(a) if t >= 1.5)
    v = verdict(strip(1.5, patch={i + 2: RED}), strip(1.5), "r", "g")
    assert not v.ok
    assert any("expected 'g'" in p for p in v.problems)


def test_switch_not_captured():
    assert find_switch(strip(-1.0), "r", "g").problems
    assert "never showed" in find_switch(strip(99.0), "r", "g").problems[0]
    assert find_switch([], "r", "g").problems == ["no frames captured"]
