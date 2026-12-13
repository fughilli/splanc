"""Unit tests for the mesh_host_member HITL's pure logic (mesh_host_member_core)."""

from __future__ import annotations

import copy

import mesh_host_member_core as core

IP = (
    "[mesh] ip on=1 peers=1 rx=812 taken=790 off=0 not_splanc=0 other_mesh=0 bad_src=0 "
    "no_slot=0 limited=3 full=19 tx=655 tx_full=0 tx_err=0"
)
PEER = "[mesh] ip peer id=20f3 addr=10.42.0.1:40211 member=1 age_ms=12 rx=790 tx_ok=655 tx_fail=0"


def good() -> dict:
    return {
        "form": {"formed": True},
        "found": {"asked": True, "member_early": False, "listed": True},
        "admit": {"error": "MESH_ADMIN_OK", "member": True, "synced": True},
        "control": {"rounds": {"sent": 8, "ok": 8}, "applied": 8},
        "effect": {"host_status": "MESH_MEMBER_OK", "applied": 1},
        "epoch": {"time_base": 1},
        "ip": core.ip_leg([IP]),
        "leave": {"left": True},
    }


def test_parses_the_gateway_and_host_lines() -> None:
    assert core.ip_leg(["x", IP, PEER])["taken"] == 790
    assert core.ip_leg([]) == {}
    assert core.ip_peers([IP, PEER]) == [
        {
            "id": "20f3",
            "addr": "10.42.0.1:40211",
            "member": "1",
            "age_ms": "12",
            "rx": "790",
            "tx_ok": "655",
            "tx_fail": "0",
        }
    ]
    assert core.host_status('noise\n{"phase":"joining","member":false}\n')["phase"] == "joining"
    assert core.host_status("") == {}


def test_the_gate() -> None:
    assert core.verdict(good()) == (True, [])
    for path, value, word in (
        (("found", "listed"), False, "pending"),
        (("found", "member_early"), True, "without the admin"),
        (("admit", "member"), False, "never became a member"),
        (("control", "applied"), 7, "applied 7"),
        (("control", "refused"), 1, "refused 1"),
        (("effect", "host_status"), None, "effect: host answered"),
        (("epoch", "time_base"), 0, "show epoch"),
        (("ip", "bad_src"), 2, "bad source"),
        (("ip", "peers"), 2, "IP peers"),
    ):
        p = copy.deepcopy(good())
        p[path[0]][path[1]] = value
        ok, why = core.verdict(p)
        assert not ok and any(word in w for w in why), (path, why)
    p = good()
    p["control"]["rounds"] = {"sent": 8, "ok": 7}
    assert not core.verdict(p)[0]
    p = good()
    p["leave"]["resets"] = 1
    assert not core.verdict(p)[0]
    p = good()
    del p["epoch"]
    assert not core.verdict(p)[0]


def test_reads_the_host_players_log() -> None:
    log = (
        "player_host: mesh member node 20f3 via 10.42.0.226:47811 (unprovisioned); state in /x\n"
        "player_host: mesh 19720d69 found through 10.42.0.226:47811: asked to join. Admit ...\n"
    )
    s = core.host_log_status(log)
    assert (s["node"], s["phase"], s["mesh_id"], s["member"]) == (
        0x20F3,
        "joining",
        0x19720D69,
        False,
    )
    s = core.host_log_status(log + "[mesh] member id=20f3\n[mesh] time base: show epoch gen=1\n")
    assert (s["phase"], s["member"], s["stats"]["time_base"]) == ("member", True, 1)
    assert core.host_log_status("") == {"member": False, "stats": {"time_base": 0}}
