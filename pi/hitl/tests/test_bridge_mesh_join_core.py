"""Unit tests for the bridge_mesh_join HITL's pure logic (bridge_mesh_join_core)."""

from __future__ import annotations

import copy

import bridge_mesh_join_core as core

GW = 0x20F3


def good() -> dict:
    return {
        "form": {"formed": True},
        "wifi": {"associated": True},
        "found": {"asked": True, "member_early": False, "listed": True},
        "admit": {"error": "MESH_ADMIN_OK", "member": True, "synced": True},
        "control": {"rounds": {"sent": 8, "ok": 8}, "refused": 0},
        "radio": {"neighbour": {"node": GW, "rssi": -40}, "channel_ok": True, "channel": 1},
        "leave": {"left": True},
    }


def test_good_run_passes() -> None:
    assert core.verdict(good()) == (True, [])


def test_missing_evidence_fails() -> None:
    ok, why = core.verdict({})
    assert not ok and len(why) >= 8


def test_each_failure_is_named() -> None:
    cases = [
        (("found", "member_early", True), "without the admin"),
        (("found", "listed", False), "pending"),
        (("admit", "error", "MESH_ADMIN_DENIED"), "admin reply"),
        (("admit", "synced", False), "synced"),
        (("control", "rounds", {"sent": 8, "ok": 7}), "7/8"),
        (("control", "refused", 1), "refused 1"),
        (("radio", "channel_ok", False), "channel_ok=False"),
        (("radio", "neighbour", {}), "neighbour"),
        (("wifi", "associated", False), "rig AP"),
        (("leave", "left", False), "leave"),
        (("form", "resets", 1), "gateway reset"),
    ]
    for (phase, key, val), text in cases:
        p = copy.deepcopy(good())
        p[phase][key] = val
        ok, why = core.verdict(p)
        assert not ok, (phase, key)
        assert any(text in w for w in why), (phase, key, why)


def test_bridge_neighbour() -> None:
    st = {"neighbours": [{"node": 7, "rssi": -60}, {"node": GW, "rssi": -41}]}
    assert core.bridge_neighbour(st, GW)["rssi"] == -41
    assert core.bridge_neighbour(st, 99) == {}
    assert core.bridge_neighbour({}, GW) == {}


def test_reservation_plan_holds_both_together_when_the_daemon_can() -> None:
    plan = core.reservation_plan(["shape", "quote"], None, "pi-bridge-1")
    # One request, all or none: the C6 (any free one) is member 0, the bridge member 1.
    assert plan == {"mode": "shape", "shape": [None, "pi-bridge-1"]}
    named = core.reservation_plan(["shape"], "c6-123170", "pi-bridge-1")
    assert named["shape"] == ["c6-123170", "pi-bridge-1"]


def test_reservation_plan_takes_the_c6_first_otherwise() -> None:
    # Never the bridge first: it would sit held while the C6 queue drains.
    for features in (None, [], ["quote"]):
        plan = core.reservation_plan(features, None, "pi-bridge-1")
        assert plan["mode"] == "c6_first" and plan["order"] == ["c6", "bridge"]
