"""Unit tests for mesh_invite_core (docs/design/mesh-discovery-invite.md §13)."""

import base64

from mesh_invite_core import (
    forge_parts,
    inv_stats,
    invitable,
    mesh_info,
    nearby_entry,
    rtt_summary,
    stat_delta,
    t3_summary,
    verdict,
)

INV = (
    "12345 [inv] window_ms={w} held=0 heard=3 not_mine=1 stale=0 foreign={f} held_n={h} "
    "confirmed=0 bad_sig=0 accepted={a} carried=1 delivered={d}"
)
INFO = "999 [mesh] info id=3170 phase=member mesh_id=5e1f00d1 ch=11 rule_ch=11 moves=0 pwr=20"


def test_lines():
    before = inv_stats(["x", INV.format(w=1000, f=0, h=0, a=0, d=0)])
    after = inv_stats([INV.format(w=900, f=1, h=0, a=1, d=2), "noise"])
    assert after["window_ms"] == 900 and stat_delta(before, after, "accepted") == 1
    assert stat_delta(before, after, "delivered") == 2 and stat_delta({}, {}, "held_n") == 0
    i = mesh_info(["noise", INFO])
    assert (i["id"], i["mesh_id"], i["phase"]) == (0x3170, 0x5E1F00D1, "member")
    assert inv_stats([]) == {} and mesh_info([]) == {}


def test_nearby_entry():
    kh = base64.b64encode(bytes([0xAB] * 8)).decode()
    s = {
        "nearby": [
            {
                "node": 0x2222,
                "keyHash": kh,
                "nonce": 7,
                "heardBy": 0x3A41,
                "via": 1,
                "invitable": True,
            }
        ]
    }
    e = nearby_entry(s, 0x2222)
    assert e and e["key_hash"] == "ab" * 8 and e["heard_by"] == 0x3A41 and invitable(e)
    assert nearby_entry(s, 0x1111) is None and not invitable(None)
    assert not invitable(nearby_entry({"nearby": [{"node": 5}]}, 5))


def _phases(**over):
    p = {
        "form": {"formed": True},
        "nearby": {"listed": True, "invitable": True},
        "invite": {
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "c_mesh_id": 5,
            "mesh_id": 5,
            "accepted": 1,
            "delivered": 2,
        },
        "control": {"sent": 8, "ok": 8},
        "foreign": {"foreign": 1, "stayed": True},
        "held": {"held": 1, "joined_unconfirmed": False, "joined_confirmed": True},
        "t3": {"quiet": _t3([[10.0] * 50] * 3), "busy": _t3([[11.0] * 49 + [18.0]] * 3)},
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def _t3(blocks: list[list[float]]) -> dict:
    return t3_summary([{**rtt_summary(b, 0, 0), "samples": b} for b in blocks])


def test_verdict():
    ok, why = verdict(_phases(), {"a": []}, {})
    assert ok, why
    ok, why = verdict(_phases(foreign={"stayed": False}), {}, {})
    assert not ok and any("foreign" in w for w in why)
    ok, why = verdict(_phases(t3={"busy": _t3([[15.0] * 50] * 3)}), {}, {})
    assert not ok and any("p50" in w for w in why)
    # One retransmission timeout on the AP (one block's tail) does not fail T3; a busy
    # condition that slows every block does.
    rto = [10.0] * 44 + [300.0, 250.0, 200.0, 150.0, 100.0, 50.0]
    ok, why = verdict(_phases(t3={"busy": _t3([[11.0] * 50, rto, [11.0] * 50])}), {}, {})
    assert ok, why
    slow = [10.0] * 47 + [40.0] * 3
    ok, why = verdict(_phases(t3={"busy": _t3([slow] * 3)}), {}, {})
    assert not ok and any("p99" in w for w in why)
    ok, why = verdict(_phases(held={"joined_unconfirmed": True}), {"c": ["boot"]}, {"x": "E"})
    assert not ok and len(why) == 3
    s = rtt_summary([], 3, 0)
    assert s["p50_ms"] is None and s["drops"] == 3


def test_forge_parts_fit_the_console_line():
    frame = "ab" * 154
    lines = forge_parts(frame)
    assert all(len(x) <= 127 for x in lines), [len(x) for x in lines]
    assert lines[-1].startswith("MESH FORGE INV ") and all(
        x.startswith("MESH FORGE INV+ ") for x in lines[:-1]
    )
    assert "".join(x.split(" ")[-1] for x in lines) == frame
    assert forge_parts("ab" * 10) == ["MESH FORGE INV " + "ab" * 10]
