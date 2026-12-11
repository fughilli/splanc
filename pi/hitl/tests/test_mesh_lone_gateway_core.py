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
