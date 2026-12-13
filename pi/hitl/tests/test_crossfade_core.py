"""The agent crossfade gate's pure logic (harness/crossfade_core.py)."""

import crossfade_core as core


def _frame(t_s, r, g, n=12, truncated=False):
    return {
        "start_us": t_s * 1e6,
        "truncated": truncated,
        "pixels": [{"r": r, "g": g, "b": 0} for _ in range(n)],
    }


def _fade(seconds, fps=40, lead=1.0, tail=1.0, gamma=2.2, cut=False):
    """Red -> green over `seconds` (linear position, gamma-corrected bytes)."""
    frames, t = [], 0.0
    total = lead + seconds + tail
    while t < total:
        p = 0.0 if t < lead else 1.0 if t >= lead + seconds else (t - lead) / seconds
        if cut:
            p = 0.0 if t < lead else 1.0
        frames.append(_frame(t, round(255 * (1 - p) ** gamma), round(255 * p**gamma)))
        t += 1.0 / fps
    return frames


def test_share_series_skips_dark_and_truncated():
    s = core.share_series([_frame(0, 0, 0), _frame(0.1, 200, 0, truncated=True), _frame(0.2, 100, 100)], 12)
    assert s == [(0.2, 0.5)]


def test_a_real_fade_passes():
    fd = core.read_fade(core.share_series(_fade(3.0), 12), 0.0, 1.0)
    ok, why = core.grade_fade(fd, 3.0)
    assert ok, why
    assert 1.8 <= fd.seconds <= 3.5
    assert abs(fd.mid_s - 2.5) < 0.1  # midpoint of a linear fade 1 s in


def test_a_cut_fails():
    fd = core.read_fade(core.share_series(_fade(3.0, cut=True), 12), 0.0, 1.0)
    ok, why = core.grade_fade(fd, 3.0)
    assert not ok, why


def test_too_slow_or_never_landing_fails():
    fd = core.read_fade(core.share_series(_fade(6.0), 12), 0.0, 1.0)
    assert not core.grade_fade(fd, 3.0)[0]
    half = [f for f in _fade(3.0) if f["start_us"] < 2.5e6]
    fd = core.read_fade(core.share_series(half, 12), 0.0, 1.0)
    assert not fd.moved and "never reached" in fd.note


def test_green_to_red_direction():
    frames = _fade(2.0)
    for f in frames:
        for p in f["pixels"]:
            p["r"], p["g"] = p["g"], p["r"]
    fd = core.read_fade(core.share_series(frames, 12), 1.0, 0.0)
    assert core.grade_fade(fd, 2.0)[0]


def test_reversal_fails():
    frames = _fade(3.0)
    # A glitch back to red mid-fade.
    frames[len(frames) // 2]["pixels"] = [{"r": 255, "g": 0, "b": 0}] * 12
    fd = core.read_fade(core.share_series(frames, 12), 0.0, 1.0)
    assert fd.reversal > core.MAX_REVERSAL
    assert not core.grade_fade(fd, 3.0)[0]


def test_still_and_skew():
    s = core.share_series(_fade(3.0), 12)
    assert not core.still(s, 0.0)[0]
    assert core.still([(0, 0.0), (1, 0.003)], 0.0)[0]
    assert not core.still([(0, 0.0), (1, 0.05)], 0.0)[0]
    a = core.read_fade(s, 0.0, 1.0)
    b = core.read_fade(core.share_series(_fade(3.0, lead=1.05), 12), 0.0, 1.0)
    assert 30 <= core.skew_ms(a, b) <= 80


def test_split_channels():
    assert core.split_channels({"capture": {"channel": "D7"}, "frames": [1]}) == {"D7": [1]}
    multi = {"channels": [{"channel": "D7", "frames": [1]}, {"channel": "D6", "frames": [2]}]}
    assert core.split_channels(multi) == {"D7": [1], "D6": [2]}


def test_wide_effect_is_show_sized():
    src = core.WIDE_GREEN
    assert src.count("uniform float") == 12
    # The reply the player must fit in its 2048-byte buffer, for a manifest the size
    # of the show's ball (1921 B, 12 uniforms) and for the small test effects.
    assert core.uniforms_reply_bytes(1921, 12, "show_ball", 1) > 2048 - 4
    assert core.uniforms_reply_bytes(151, 1, "green") < 400


def test_verdict():
    good = core.Scenario("a", ["u"], None, 3.0, checks=[(True, "x")], call_s=4.0)
    bad = core.Scenario("b", ["u"], 0, 3.0, hung=True)
    assert core.verdict([good], True)[0] == core.PASS
    assert core.verdict([good, bad], True) == (core.FAIL, "b: hung")
    assert core.verdict([bad], False)[0] == core.SKIP
    line = core.result_line([good, bad], core.FAIL)
    assert line.startswith("RESULT crossfade status=fail") and "b=FAIL(hung)" in line
