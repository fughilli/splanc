"""bridge_recovery's precheck: the decision every bridge HITL test starts with (healthy ->
go; unreachable -> the ladder; unhealthy -> reboot, then the ladder; still down -> a
rig-down failure), which rung recovered it, and the CI verdict naming it RIG_DOWN."""

from __future__ import annotations

import bridge_recovery as br
import pytest
import verdict_core

ALL_UP = {u: "active" for u in br.REQUIRED_UNITS}


def test_health() -> None:
    assert br.health(True, ALL_UP) == ("healthy", [])
    assert br.health(False, None)[0] == "unreachable"
    assert br.health(False, ALL_UP)[0] == "unreachable", "no SSH wins over unit states"
    assert br.health(True, None)[0] == "unhealthy", "SSH but no unit states"
    state, why = br.health(True, {**ALL_UP, "splanc-mesh.service": "failed"})
    assert state == "unhealthy" and why == ["splanc-mesh.service failed"]
    state, why = br.health(True, {"sshd.service": "active"})
    assert state == "unhealthy" and len(why) == len(br.REQUIRED_UNITS) - 1


def test_precheck_plan() -> None:
    assert br.precheck_plan("healthy") == []
    assert br.precheck_plan("unreachable") == ["ladder"]
    assert br.precheck_plan("unhealthy") == ["reboot", "ladder"]


def test_parse_units() -> None:
    out = "\n".join(["active"] * len(br.REQUIRED_UNITS)) + "\n"
    assert br.parse_units(out) == ALL_UP
    assert br.parse_units("active\n") is None, "a short answer is not a healthy one"
    assert br.parse_units("") is None


def test_recovered_by() -> None:
    up = lambda s: {"step": s, "ssh": True}  # noqa: E731
    down = lambda s: {"step": s, "ssh": False}  # noqa: E731
    assert br.recovered_by("reboot", []) == "reboot"
    assert br.recovered_by("ladder", [up("rollback")]) == "rollback"
    assert br.recovered_by("ladder", [down("rollback"), up("netboot")]) == "netboot"
    assert br.recovered_by("ladder", [down("rollback"), down("netboot"), up("poe")]) == "poe"
    assert br.recovered_by("ladder", []) == "transient"


class FakeRes:
    """A reservation whose bridge answers per a script of (ssh banner, units) states."""

    def __init__(self, states):
        self.states = list(states)
        self.cmds: list[str] = []

    def now(self):
        return self.states[0] if len(self.states) == 1 else self.states.pop(0)


@pytest.fixture
def key(tmp_path):
    k = tmp_path / "deploy_key"
    k.write_text("not a real key\n")
    return str(k)


@pytest.fixture
def fake(monkeypatch):
    def install(states, ladder_steps=()):
        res = FakeRes(states)
        cur = {}

        def probe(_res, _addr):
            cur["s"] = res.now()
            return br.Probe(ping=False, ssh=cur["s"][0])

        def bridge_ssh(_res, _addr, cmd, _key, timeout=60.0):
            res.cmds.append(cmd)
            units = cur["s"][1]
            if len(cur["s"]) > 2 and cur["s"][2] == "refused":
                return None
            if cmd.startswith("systemctl is-active"):
                return None if units is None else "\n".join(units[u] for u in br.REQUIRED_UNITS)
            return ""

        def key_refused(_res, _addr, _key):
            return len(cur["s"]) > 2 and cur["s"][2] == "refused"

        def recover(_res, _addr, *a, **k):
            res.cmds.append("LADDER")
            return {"up": True, "steps": list(ladder_steps)}

        monkeypatch.setattr(br, "probe", probe)
        monkeypatch.setattr(br, "bridge_ssh", bridge_ssh)
        monkeypatch.setattr(br, "recover", recover)
        monkeypatch.setattr(br, "key_refused", key_refused)
        monkeypatch.setattr(br, "wait_ssh", lambda *a, **k: None)
        monkeypatch.setattr(br, "REBOOT_SETTLE_S", 0.0)
        return res

    return install


def test_healthy_bridge_goes_straight_to_the_test(fake, key) -> None:
    res = fake([(True, ALL_UP)])
    rec = br.ensure_healthy(res, "a", key)
    assert rec["initial"] == "healthy" and rec["recovered_by"] is None
    assert "LADDER" not in res.cmds and "systemctl reboot" not in res.cmds


def test_unreachable_bridge_runs_the_ladder_and_logs_the_rung(fake, key) -> None:
    res = fake(
        [(False, None), (True, ALL_UP)],
        [{"step": "rollback", "ssh": False}, {"step": "poe", "ssh": True}],
    )
    rec = br.ensure_healthy(res, "a", key)
    assert res.cmds.count("LADDER") == 1 and "systemctl reboot" not in res.cmds
    assert (rec["initial"], rec["final"], rec["recovered_by"]) == ("unreachable", "healthy", "poe")


def test_unhealthy_bridge_is_rebooted_then_laddered(fake, key) -> None:
    sick = {**ALL_UP, "splanc-mesh.service": "failed"}
    # Healthy after the reboot: the ladder never runs, and the reboot gets the credit.
    res = fake([(True, sick), (True, ALL_UP)])
    rec = br.ensure_healthy(res, "a", key)
    assert "systemctl reboot" in res.cmds and "LADDER" not in res.cmds
    assert (rec["initial"], rec["recovered_by"]) == ("unhealthy", "reboot")


def test_unhealthy_after_the_reboot_goes_on_to_the_ladder(fake, key) -> None:
    sick = {**ALL_UP, "splanc-mesh.service": "failed"}
    res = fake([(True, sick), (True, sick), (True, ALL_UP)], [{"step": "netboot", "ssh": True}])
    rec = br.ensure_healthy(res, "a", key)
    assert res.cmds.index("systemctl reboot") < res.cmds.index("LADDER")
    assert rec["recovered_by"] == "netboot"


def test_still_down_after_the_ladder_is_rig_down(fake, key) -> None:
    res = fake([(False, None)], [{"step": "rollback", "ssh": False}, {"step": "poe", "ssh": False}])
    with pytest.raises(br.BridgeDown) as e:
        br.ensure_healthy(res, "a", key, unit="pi-bridge-1")
    msg = str(e.value.code)
    assert "bridge DUT pi-bridge-1 is down after its recovery ladder" in msg
    # The CI verdict reads it as a rig-availability failure, not a test failure.
    log = "reserved: id=abc on http://hitl-rig-1:8087 unit=pi-bridge-1 class=ci\n" + msg + "\n"
    assert verdict_core.classify_attempt(log)[0] == "rig"


def test_still_unhealthy_after_the_ladder_is_rig_down(fake, key) -> None:
    sick = {**ALL_UP, "splanc-bridge.service": "failed"}
    res = fake([(True, sick)])
    with pytest.raises(br.BridgeDown):
        br.ensure_healthy(res, "a", key)


def test_missing_key_fails_fast_without_recovery(fake, tmp_path) -> None:
    # A run without the (gitignored) deploy key can't read the units or reboot the bridge;
    # it must say so, not reboot, ladder and report a healthy bridge RIG DOWN.
    res = fake([(True, ALL_UP)])
    missing = str(tmp_path / "nope")
    with pytest.raises(br.BridgeKeyMissing) as e:
        br.ensure_healthy(res, "a", missing)
    msg = str(e.value.code)
    assert missing in msg and "BRIDGE_DEPLOY_KEY" in msg and "RIG DOWN" not in msg
    assert res.cmds == [], "no ssh, no reboot, no ladder"
    log = "reserved: id=abc on http://hitl-rig-1:8087 unit=pi-bridge-1 class=ci\n" + msg + "\n"
    assert verdict_core.classify_attempt(log)[0] != "rig"


def test_key_problem() -> None:
    assert "not at" in br.key_problem("")
    assert "not at" in br.key_problem("/nonexistent/deploy_key")


def test_refused_key_fails_clearly_without_recovery(fake, key) -> None:
    # sshd answers but turns the key down: no reboot, no ladder (a netboot would put back a
    # card without the key), and the message says how to put the key back.
    res = fake([(True, None, "refused")])
    with pytest.raises(br.BridgeKeyRefused) as e:
        br.ensure_healthy(res, "a", key, unit="pi-bridge-1")
    msg = str(e.value.code)
    assert "refuses the key" in msg and "bridge_test_key.pub" in msg and "RIG DOWN" not in msg
    assert "LADDER" not in res.cmds and "systemctl reboot" not in res.cmds
    log = "reserved: id=abc on http://hitl-rig-1:8087 unit=pi-bridge-1 class=ci\n" + msg + "\n"
    assert verdict_core.classify_attempt(log)[0] != "rig"


def test_recovered_bridge_that_refuses_the_key_names_the_rung(fake, key) -> None:
    res = fake([(False, None), (True, None, "refused")], [{"step": "netboot", "ssh": True}])
    with pytest.raises(br.BridgeKeyRefused) as e:
        br.ensure_healthy(res, "a", key)
    msg = str(e.value.code)
    assert "after its recovery (netboot)" in msg and "seed-bridge-recovery.sh" in msg
