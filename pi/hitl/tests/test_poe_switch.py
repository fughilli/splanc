"""poe_switch / bridge_recovery pure logic: the switch tool can only ever write the bridge's
PoE port, and the recovery ladder's order."""

from __future__ import annotations

import bridge_recovery as br
import poe_switch as ps
import pytest

PAGE = (
    "<script>var poe_port_num = 24;var portConfig ={state:[1,1,1,1,1,1,1,1,1,1],"
    "priority:[2,2,2,2,2,2,2,2,2,2],powerlimit:[300,300,300,300,300,300,300,300,300,300],"
    "power:[0,0,55,0,0,83,0,0,37,99],current:[0,0,102,0,0,150,0,0,69,180],"
    "voltage:[0,0,546,0,0,546,0,0,546,546],pdclass:[331,331,300,331,331,300,331,331,300,300],"
    'powerstatus:[0,0,2,0,0,2,0,0,2,2]};var tip = "";'
)


def test_form_selects_only_the_bridge_port_and_only_its_state() -> None:
    for enable, want in ((False, "1"), (True, "2")):
        f = ps.port_state_form(enable)
        sel = [k for k in f if k.startswith("sel_")]
        assert sel == [f"sel_{ps.BRIDGE_PORT}"]
        assert f["name_pstate"] == want
        # "7" is the form's blank "no change" entry: priority and power limit stay as they are.
        assert f["name_ppriority"] == "7" and f["name_ppowerlimit"] == "7"
        assert f["name_ppowerlimit2"] == ""


def test_form_refuses_any_other_port() -> None:
    for port in (0, 1, 2, 8, 10, 13, 24, 25):
        with pytest.raises(ps.SwitchError):
            ps.port_state_form(False, port)


def test_bridge_port_is_port_9() -> None:
    # Moved from port 1 on 2026-12-27 (found from the port counters; see poe_switch).
    assert ps.BRIDGE_PORT == 9


def test_parses_the_poe_page() -> None:
    assert ps.poe_port(PAGE) == {
        "state": 1,
        "power": 37,
        "powerstatus": 2,
        "priority": 2,
        "powerlimit": 300,
    }
    with pytest.raises(ps.SwitchError):
        ps.poe_port("<html>no</html>")


def test_logon_err() -> None:
    assert ps.logon_err("<script>var logonInfo = new Array(\n1,\n0,0);") == 1
    assert ps.logon_err("<script>var logonInfo = new Array(\n0,\n0,0);") == 0
    assert ps.logon_err("<frameset></frameset>") is None


class FakeSwitch:
    def __init__(self, port: dict, stick_off: bool = False) -> None:
        self.port, self.writes, self.stick_off = dict(port), [], stick_off

    def bridge_port(self) -> dict:
        return dict(self.port)

    def set_bridge_poe(self, enable: bool) -> dict:
        self.writes.append(enable)
        if not (self.stick_off and enable):
            self.port["state"] = 1 if enable else 0
        return dict(self.port)


def test_cycle_turns_off_then_on() -> None:
    sw = FakeSwitch({"state": 1, "powerstatus": 2, "power": 37})
    rec = ps.cycle(sw, off_s=0, log=lambda *_: None)
    assert sw.writes == [False, True]
    assert rec["off"]["state"] == 0 and rec["on"]["state"] == 1


def test_cycle_refuses_a_port_that_powers_nothing() -> None:
    sw = FakeSwitch({"state": 1, "powerstatus": 0, "power": 0})
    with pytest.raises(ps.SwitchError):
        ps.cycle(sw, off_s=0, log=lambda *_: None)
    assert sw.writes == []


def test_cycle_refuses_a_port_that_draws_like_something_else() -> None:
    # A rig's Pi 5 (~10 W) on the bridge's port after a recabling: never cycle it.
    sw = FakeSwitch({"state": 1, "powerstatus": 2, "power": 99})
    with pytest.raises(ps.SwitchError):
        ps.cycle(sw, off_s=0, log=lambda *_: None)
    assert sw.writes == []


def test_cycle_turns_a_disabled_port_back_on() -> None:
    sw = FakeSwitch({"state": 0, "powerstatus": 0, "power": 0})
    ps.cycle(sw, off_s=0, log=lambda *_: None)
    assert sw.writes == [False, True]


def test_ladder_order() -> None:
    down, pinging, up = br.Probe(False, False), br.Probe(True, False), br.Probe(True, True)
    assert br.next_step([], up) == "up"
    assert br.next_step([], down) == "rollback"
    assert br.next_step(["rollback"], pinging) == "netboot"
    assert br.next_step(["rollback"], down) == "poe"
    assert br.next_step(["rollback", "netboot"], pinging) == "poe"
    assert br.next_step(["rollback", "netboot", "poe"], down) == "hands"
    assert br.next_step(["rollback", "netboot", "poe"], up) == "up"
    # A PoE cycle is never repeated: after one, the ladder ends in hands.
    assert br.next_step(["poe", "rollback"], pinging) == "hands"
