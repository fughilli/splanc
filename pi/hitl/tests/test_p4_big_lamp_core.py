"""p4_big_lamp_core: the verdict of the P4 big-lamp HITL test (hitl_p4_big_lamp)."""

from p4_big_lamp_core import Lamp, tracker_verdict, verdict

FULL = Lamp((1024, 1024), 2048)


def test_pass_with_full_or_fewer_leds():
    assert verdict(FULL, FULL, "", 1024) == []
    # Fewer LEDs than configured is fine: it answers, says so and kept the setting.
    assert verdict(FULL, Lamp((1024, 1024), 1500), "", 1024) == []


def test_unreachable_names_the_configuration():
    assert verdict(None, None, "", 1024) == ["unreachable after a restart with 1024+1024 LEDs"]
    (why,) = verdict(FULL, None, "", 1024)
    assert "Ethernet" in why


def test_lost_setting_silent_capacity_and_panic():
    assert "stored counts" in verdict(FULL, Lamp((750, 750), 1500), "", 1024)[0]
    assert "how many LEDs" in verdict(Lamp((1024, 1024), 0), FULL, "", 1024)[0]
    assert verdict(FULL, FULL, "Guru Meditation Error: Core 0", 1024) == ["the P4 panicked"]


def test_tracker_off_only_at_the_largest():
    good = {"fresh": False, "running": False, "largest": True}
    assert tracker_verdict(good) == []
    assert len(tracker_verdict({**good, "fresh": True})) == 1
    assert len(tracker_verdict({**good, "largest": False})) == 1
    assert len(tracker_verdict({})) == 3
