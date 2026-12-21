"""fpga_ws281x verdict: judge only the frames the analyzer window saw whole.

Regression for the "port N ws2812: got [shifted pixels] x2-5" flake (main since
2026-11-20): a capture that opens inside a frame decodes its tail as bit-shifted
pixels. The frames below mirror hitl-reserve's timing op (TimingFrame JSON); the
partial one is the real 2026-12-21 repro (D0, 136 of 192 pulses, 5 pixels).
"""

import fpga_ws281x_core as core

RED = (255, 0, 0)
WANT = [RED] * 8


def frame(index, px, gap_before=16842.0, truncated=False, bits=192):
    f = {
        "index": index,
        "start_us": 91.0 + index * 17079.25,
        "gap_before_us": gap_before,
        "bits": bits,
        "leds": bits // 24,
        "pixels": [{"r": r, "g": g, "b": b} for r, g, b in px],
    }
    if truncated:
        f["truncated"] = True
    return f


# The repro: the acquisition opened 56 bits into a frame.
OPENED_MID_FRAME = frame(0, [(0, 254, 1)] * 5, gap_before=None, truncated=True, bits=136)


def block(ch, frames):
    return {"channel": ch, "capture": {"channel": ch}, "frames": frames}


def test_a_frame_the_capture_opened_inside_is_never_judged():
    b = block(
        "D0",
        [
            OPENED_MID_FRAME,
            frame(1, WANT),
            frame(2, WANT),
            frame(3, WANT[:3], truncated=True, bits=72),
        ],
    )
    assert core.complete_frames(b) == [WANT, WANT]
    assert core.check_port(b, WANT, min_frames=2) == []


def test_the_old_first_frame_verdict_would_have_failed_this_capture():
    # What the per-port triggered snapshot compared: the first decoded pixels.
    first = [(p["r"], p["g"], p["b"]) for p in OPENED_MID_FRAME["pixels"]]
    assert first[:8] != WANT


def test_a_corrupt_complete_frame_fails_even_after_a_good_one():
    bad = list(WANT)
    bad[5] = (254, 1, 0)
    errs = core.check_port(block("D0", [frame(0, WANT), frame(1, bad), frame(2, WANT)]), WANT)
    assert len(errs) == 1 and "complete frame 1" in errs[0]


def test_too_few_complete_frames_fails_instead_of_passing_vacuously():
    errs = core.check_port(
        block("D0", [OPENED_MID_FRAME, frame(1, WANT[:2], truncated=True, bits=48)]), WANT
    )
    assert errs and "0 complete frame(s) of 2 listed" in errs[0]
    errs = core.check_port(block("D0", [frame(0, WANT)]), WANT, min_frames=2)
    assert errs and "1 complete frame(s)" in errs[0]


def test_an_unmeasured_gap_before_is_not_complete_even_if_untruncated():
    # An older broker that doesn't flag the opening frame truncated: the null
    # gap still excludes it.
    b = block("D0", [frame(0, [(0, 254, 1)] * 5, gap_before=None, bits=136), frame(1, WANT)])
    assert core.complete_frames(b) == [WANT]


def test_trailing_dark_leds_of_a_longer_strip_are_ignored():
    assert core.check_port(block("D0", [frame(0, WANT + [(0, 0, 0)] * 4, bits=288)]), WANT) == []


def test_ports_map_to_their_own_channels():
    blue = [(0, 0, 255)] * 8
    res = {
        "channels": [
            block("D0", [frame(0, WANT), frame(1, WANT)]),
            block("D2", [frame(0, blue), frame(1, blue)]),
        ]
    }
    assert core.check_ports(res, ["D0", "D2"], [WANT, blue], min_frames=2) == []
    swapped = core.check_ports(res, ["D0", "D2"], [blue, WANT], min_frames=2)
    assert len(swapped) == 4 and swapped[0].startswith("port 0 (D0) ws2812: complete frame 0")
    missing = core.check_ports(res, ["D0", "D4"], [WANT, WANT])
    assert missing == ["port 1 (D4): channel missing from the capture"]


def test_single_channel_response_keys_by_capture_channel():
    res = {"capture": {"channel": "D6"}, "frames": [frame(0, WANT)]}
    assert core.check_ports(res, ["D6"], [WANT]) == []


def test_default_window_holds_two_whole_frames_at_20_fps():
    # Up to one period cut at each end + two whole: 3 periods (+ slack).
    assert core.window_ms(20.0) >= 3 * 50
    assert core.window_ms(60.0) >= 3 * 1000 / 60
