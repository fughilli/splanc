"""mesh_lone_gateway_core (the #708 lone-gateway HITL's pure logic): reading the LED wire,
refusals, and the gate."""

from mesh_lone_gateway_core import (
    admin_refusal,
    check_effect,
    check_scaled,
    level,
    lit,
    reply_error,
    uniform_strip,
    verdict,
    whole_frame,
)

# GRB wire order: red lights byte 1, green byte 0, blue byte 2.
RED = [(0, 250, 0)] * 16
GREEN = [(251, 0, 0)] * 16
BLUE = [(0, 0, 252)] * 16


def test_lit_and_level():
    assert lit(RED) == (1,)
    assert lit(GREEN) == (0,)
    assert lit([(0, 3, 200)] * 8) == (2,), "a byte at the noise floor is off"
    assert lit([]) == ()
    assert level(BLUE, 2) == 252.0
    assert level([], 2) == 0.0
    # The median, so one torn LED doesn't move it.
    assert level(BLUE[:-1] + [(0, 0, 0)], 2) == 252.0


def test_check_effect():
    assert check_effect(RED, (1,)) is None
    assert check_effect(GREEN, (1,)) == "lit (0,), want (1,)"
    assert check_effect([], (1,)) == "no pixels captured"
    torn = RED[:8] + [(0, 120, 0)] * 8
    assert not uniform_strip(torn)
    assert check_effect(torn, (1,)) == "the strip is not one solid colour"


def test_check_scaled():
    dim = [(0, 0, 76)] * 16
    assert check_scaled(BLUE, dim, 2, 0.3) is None
    # Gamma bends it further down: still a pass.
    assert check_scaled(BLUE, [(0, 0, 20)] * 16, 2, 0.3) is None
    # Didn't move (the change never reached the wire): fail.
    assert "want about x0.30" in check_scaled(BLUE, BLUE, 2, 0.3)
    # Blanked: fail too.
    assert check_scaled(BLUE, [(0, 0, 0)] * 16, 2, 0.3) is not None
    # Up again.
    assert check_scaled(dim, BLUE, 2, 1 / 0.3) is None
    assert check_scaled(dim, dim, 2, 1 / 0.3) is not None
    assert check_scaled([(0, 0, 0)] * 16, BLUE, 2, 2.0) == "nothing lit before (0)"


def test_reply_error():
    assert reply_error([{"type": "result_ready"}]) is None
    assert reply_error([]) is None
    assert reply_error([{"type": "mesh", "result": {"error": "MESH_SEND_OK"}}]) is None
    # What the lone gateway answered before #708.
    assert (
        reply_error([{"type": "mesh", "result": {"opId": 7, "error": "MESH_SEND_NO_MEMBERS"}}])
        == "MESH_SEND_NO_MEMBERS"
    )
    assert reply_error([{"type": "error", "code": "LOCKED"}]) == "error LOCKED"


def test_verdict():
    assert verdict([{"name": "x", "fail": None}]) == (True, [])
    assert verdict([{"name": "x", "fail": None}, {"name": "y", "fail": "boom"}]) == (
        False,
        ["y: boom"],
    )
    assert verdict([]) == (False, ["no steps ran"])


def test_admin_refusal_ok_is_not_a_refusal():
    # run1 on rig-2 failed "provision refused: MESH_ADMIN_OK": the OK status is success.
    assert admin_refusal({"type": "mesh", "admin": {"error": "MESH_ADMIN_OK"}}) is None
    assert admin_refusal({"type": "mesh", "admin": {}}) is None  # proto3 default = OK
    assert admin_refusal({"type": "mesh", "admin": {"error": "MESH_ADMIN_BAD_GRANT"}}) == (
        "MESH_ADMIN_BAD_GRANT"
    )
    assert admin_refusal(None) == "no reply"
    assert admin_refusal({"type": "error", "code": "BAD"}) == "error BAD"
    assert admin_refusal({"type": "mesh", "state": {}}).startswith("not an admin reply")


def test_whole_frame_skips_a_capture_armed_mid_frame():
    # The CI capture (main, mesh_lone_gateway brightness_up): armed mid-frame, the tail of
    # one frame decoded 5 bits late (8 LEDs of 0,248,7), then whole frames of 0,0,255.
    shifted = [(0, 248, 7)] * 8
    frames = BLUE * 5 + BLUE[:3]  # whole frames, and the window cuts the last one short
    capture = shifted + frames
    assert level(capture[:16], 2) == 129.5  # the old [:16] read: half the true level
    got = whole_frame(capture, 16)
    assert got == BLUE
    assert level(got, 2) == 252.0


def test_whole_frame_aligned_capture_and_no_repeat():
    assert whole_frame(RED * 3, 16) == RED
    # Too short for two frames, or a strip that changes every frame: no whole frame.
    assert whole_frame(RED + RED[:8], 16) is None
    assert whole_frame(RED + GREEN + BLUE, 16) is None
    assert whole_frame([], 16) is None


def _decode_from(frame: list, start_bit: int, frames: int, tail_px: int) -> list:
    """What the analyzer decodes when it arms `start_bit` bits into a frame: the rest of
    that frame in 24-bit groups (left-over bits dropped at the reset gap), then whole
    frames, then the first `tail_px` LEDs of a frame the window cuts short."""
    # The analyzer reports (r, g, b) decoded from GRB on the wire.
    bits = "".join(f"{g:08b}{r:08b}{b:08b}" for r, g, b in frame)[start_bit:]
    head = []
    for i in range(0, len(bits) - 23, 24):
        g, r, b = (int(bits[i + 8 * k : i + 8 * k + 8], 2) for k in range(3))
        head.append((r, g, b))
    return head + frame * frames + frame[:tail_px]


def test_the_ci_capture_is_a_capture_armed_mid_frame():
    # Armed at bit 187 (LED 7, bit 19) of a solid (0,0,255) frame, the decoder reads
    # exactly the CI capture: 8 LEDs of (0,248,7), then the true frames.
    full = [(0, 0, 255)] * 16
    assert _decode_from(full, 187, frames=15, tail_px=0)[:16] == [(0, 248, 7)] * 8 + full[:8]


def test_whole_frame_for_every_arming_phase():
    # Every bit a capture can arm on, for each probe colour and a dimmed one: the graded
    # frame always reads the true lit positions and level.
    for frame in (RED, GREEN, BLUE, [(0, 0, 88)] * 16, [(0, 0, 9)] * 16):
        for start in range(16 * 24):
            got = whole_frame(_decode_from(frame, start, frames=15, tail_px=start % 16), 16)
            assert got is not None, (frame[0], start)
            assert lit(got) == lit(frame) and level(got, 2) == level(frame, 2), (frame[0], start)
