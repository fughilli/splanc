"""Unit tests for mesh_invite_core (docs/design/mesh-discovery-invite.md §13)."""

import base64

from mesh_invite_core import (
    VIA_BLE,
    ble_drops,
    ble_links,
    camp_channel,
    camp_home,
    drops_delta,
    forge_parts,
    inv_stats,
    invitable,
    joined_ap,
    mesh_info,
    near_rtts,
    nearby_entry,
    rtt_summary,
    stat_delta,
    t3_summary,
    verdict,
    verdict_ble,
    verdict_camp,
    verdict_member_ota,
    verdict_member_ota_multihop,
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


def _ble_phases(**over) -> dict:
    p = {
        "form": {"formed": True},
        "nearby": {
            "listed": True,
            "entry": {"key_hash": "ab" * 8, "nonce": 5, "via": VIA_BLE, "heard_by": 0x0B0B},
        },
        "invite": {
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "mesh_id": 7,
            "c_mesh_id": 7,
            "delivered_by": {"a": 0, "b": 1},
            "heard_by": "0b0b",
            "b_id": "0b0b",
            "a_id": "0a0a",
        },
        "control": {"sent": 8, "ok": 8},
        "topology": {"c_ble_links": [0x0B0B]},
        "effect": {
            "c_applied_s": 1.4,
            "ctl_sent": 8,
            "ctl_ok": 8,
            "drops": {"b": (0, 0, 2), "c": (0, 0, 0)},
        },
        "time": {"agree": {"beacons": 40, "c": {"p95_abs_us": 900}}},
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_verdict_ble():
    ok, why = verdict_ble(_ble_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    # Listed over Wi-Fi: not the BLE leg.
    e = dict(_ble_phases()["nearby"]["entry"], via=1)
    ok, why = verdict_ble(_ble_phases(nearby={"entry": e}), {}, {})
    assert not ok and any("T1" in w for w in why)
    # The gateway delivered it, b did not (T6).
    ok, why = verdict_ble(_ble_phases(invite={"delivered_by": {"a": 1, "b": 0}}), {}, {})
    assert not ok and sum("T6" in w for w in why) == 2
    # The gateway lists c (it hears c's beacon itself): fine; a stranger listing it is not.
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0a0a"}), {}, {})
    assert ok, why
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0c0c"}), {}, {})
    assert not ok and "T6" in why[0]
    # T4: one control lost; T5: the BLE member drifts past 5 ms.
    ok, why = verdict_ble(_ble_phases(control={"ok": 7}), {}, {})
    assert not ok and "T4" in why[0]
    ok, why = verdict_ble(
        _ble_phases(time={"agree": {"beacons": 40, "c": {"p95_abs_us": 9000}}}), {}, {}
    )
    assert not ok and "T5" in why[0]
    ok, why = verdict_ble(_ble_phases(time={"agree": {}}), {}, {})
    assert not ok and "T5" in why[0]
    # The effect: too slow, never applied, a control lost, a control frame dropped.
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": 2.6}), {}, {})
    assert not ok and "2.6 s" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": None}), {}, {})
    assert not ok and "never applied" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"ctl_ok": 7}), {}, {})
    assert not ok and "7/8" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 1, 0), "c": (0, 0, 0)}}), {}, {})
    assert not ok and "b dropped" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 0, 0), "c": None}}), {}, {})
    assert not ok and "from c" in why[0]


def test_ble_drops():
    line = "[ble] on=1 air=0 tx=40 tx_err=0 dropped=3 drops=0/1/2 once=5 connects=1"
    assert ble_drops(line) == (0, 1, 2) and ble_drops("[ble] on=1") is None
    later = line.replace("drops=0/1/2", "drops=0/1/7")
    assert drops_delta(line, later) == (0, 0, 5) and drops_delta("", later) is None


def test_ble_links():
    s = {
        "members": [
            {"node": 1, "neighbours": [{"node": 2, "ble": False}]},
            {"node": 2, "neighbours": [{"node": 3, "ble": True}, {"node": 1}]},
            {"node": 3, "neighbours": [{"node": 2, "ble": True}]},
        ]
    }
    assert ble_links(s, 3) == [2] and ble_links(s, 1) == [] and ble_links({}, 3) == []


def test_forge_parts_fit_the_console_line():
    frame = "ab" * 154
    lines = forge_parts(frame)
    assert all(len(x) <= 127 for x in lines), [len(x) for x in lines]
    assert lines[-1].startswith("MESH FORGE INV ") and all(
        x.startswith("MESH FORGE INV+ ") for x in lines[:-1]
    )
    assert "".join(x.split(" ")[-1] for x in lines) == frame
    assert forge_parts("ab" * 10) == ["MESH FORGE INV " + "ab" * 10]


def test_near_rtts():
    # Pings (u, 40 B) every 50 ms answered by pongs (d, 58 B) 12 ms later; a push (d, 200 B)
    # and a websockets keepalive (u, 23 B) in between are not pings or pongs; the last ping's
    # pong never came (a drop).
    recs = []
    for i in range(5):
        t = 1_000_000 + i * 50_000
        recs.append((t, "u", 40))
        if i < 4:
            recs.append((t + 12_000 + i * 1000, "d", 58))
        if i == 1:
            recs += [(t + 3_000, "d", 200), (t + 20_000, "u", 23)]
    recs.sort()
    r = near_rtts(recs)
    assert r["samples_ms"] == [12.0, 13.0, 14.0, 15.0] and r["unpaired"] == 1
    assert (r["up_len"], r["down_len"]) == (40, 58)
    # A pong that arrives after the next ping belongs to no ping (the harness waited no
    # longer): unpaired, not a late sample.
    r = near_rtts([(0, "u", 40), (60_000, "u", 40), (70_000, "d", 58)])
    assert r["samples_ms"] == [10.0] and r["unpaired"] == 1


def test_verdict_rig_stamps():
    # The gate compares the rig-timed conditions; the tunnel's are context, but a rig count
    # short of the pings the runner got answers to means the stamps are not the same pings.
    tun = {"quiet": {"n": 150}, "busy": {"n": 150}}
    ok, why = verdict(_phases(t3={"tunnel": tun}), {}, {})
    assert ok, why
    tun = {"quiet": {"n": 150}, "busy": {"n": 160}}
    ok, why = verdict(_phases(t3={"tunnel": tun}), {}, {})
    assert not ok and any("rig stamps" in w for w in why)


def _camp_phases(**over) -> dict:
    ctl = {"sent": 8, "ok": 8}
    p = {
        "form": {"formed": True},
        "invite": {"joined": True},
        "camp": {
            "camp_lines": [
                "[wifi] mesh-only: camping on ch 1, left the AP (no AP; credentials kept)"
            ],
            "camp_ch": 1,
            "mesh_ch": 1,
            "joins_after": [],
        },
        "control": dict(ctl),
        "reboot": {"rebooted": True, "back_member": True, "joins_after": []},
        "control_reboot": dict(ctl),
        "sweep": {"found_ch": 1, "mesh_ch": 1, "joins_after": []},
        "control_sweep": dict(ctl),
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_camp_lines():
    assert camp_channel(["x", "[mesh] camp: on ch 6 (mesh-only: no AP)"]) == 6
    assert camp_channel(["[wifi] mesh-only: camping on ch 11 (no AP; credentials kept)"]) == 11
    assert camp_channel(["[mesh] camp: off"]) is None
    assert camp_home("[mesh] camp: home ch 1 (found by sweep; sweeps=1 found=1 followed=0)") == 1
    assert camp_home(None) is None
    assert joined_ap("[t=1234] auth ok -> assoc")
    assert joined_ap("DHCP LEASE ACQUIRED  IP 10.0.0.5")
    assert not joined_ap("[mesh] camp: on ch 1 (mesh-only: no AP)")


def test_verdict_camp():
    ok, why = verdict_camp(_camp_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    ok, why = verdict_camp(_camp_phases(camp={"joins_after": ["auth ok -> assoc"]}), {}, {})
    assert not ok and "joined the AP" in why[0]
    ok, why = verdict_camp(_camp_phases(camp={"camp_ch": 6}), {}, {})
    assert not ok and "camped on ch 6" in why[0]
    ok, why = verdict_camp(_camp_phases(reboot={"back_member": False}), {}, {})
    assert not ok and "after a reboot" in why[0]
    ok, why = verdict_camp(_camp_phases(control_sweep={"ok": 7}), {}, {})
    assert not ok and "control_sweep" in why[0]
    ok, why = verdict_camp(_camp_phases(sweep={"found_ch": None}), {}, {})
    assert not ok and "sweep" in why[0]


def _ota_phases(**over) -> dict:
    p = {
        "form": {"formed": True},
        "invite": {"joined": True},
        "camp": {"camp_lines": ["[mesh] camp: on ch 1 (mesh-only: no AP)"]},
        "control": {"sent": 8, "ok": 8},
        "member_ota": {
            "handoff_error": "MESH_ADMIN_OK",
            "finish": "STATE_INSTALLED",
            "healthy": True,
            "back_member": True,
            "camped_after": True,
            "joins_after": [],
            "control": {"drops": 0, "busy": 0, "relayed_sent": 90, "relayed_ok": 90},
        },
        "control_after": {"sent": 8, "ok": 8},
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_verdict_member_ota():
    ok, why = verdict_member_ota(_ota_phases(), {"a": [], "b": [], "c": ["boot"]}, {})
    assert ok, why
    ok, why = verdict_member_ota(_ota_phases(), {"a": ["rst:0x3"]}, {})
    assert not ok and "a reset" in why[0]
    bad = {"control": {"drops": 2, "busy": 0, "relayed_sent": 90, "relayed_ok": 90}}
    ok, why = verdict_member_ota(_ota_phases(member_ota=bad), {}, {})
    assert not ok and "drops" in why[0]
    ok, why = verdict_member_ota(_ota_phases(member_ota={"finish": "STATE_FAILED"}), {}, {})
    assert not ok and "install" in why[0]


def test_verdict_member_ota_multihop():
    relayed = {"relay_line": "[mesh] ota relay: 1f48 through 1130 ch 1", "relay_ready": True}
    p = _ota_phases(member_ota=relayed)
    p["deaf"] = {"deaf": True}
    ok, why = verdict_member_ota_multihop(p, {"c": ["boot"]}, {})
    assert ok, why
    # A direct proxy (a still heard c) is not the multi-hop path.
    p = _ota_phases(member_ota={"relay_line": None, "relay_ready": False})
    p["deaf"] = {"deaf": True}
    ok, why = verdict_member_ota_multihop(p, {}, {})
    assert not ok and any("relay" in w for w in why)
    # The single-hop gates still hold.
    p = _ota_phases(member_ota={**relayed, "finish": "STATE_FAILED"})
    ok, why = verdict_member_ota_multihop(p, {}, {})
    assert not ok and "install" in why[0] and any("deaf" in w for w in why)
