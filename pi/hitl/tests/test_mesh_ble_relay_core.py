from mesh_ble_relay_core import leg_problems


def test_every_change_arrived():
    assert leg_problems("b", 60, {"b": 60, "c": 60, "d": 60}) == []


def test_a_change_the_parent_missed_on_the_air_is_not_the_links_fault():
    assert leg_problems("c", 60, {"b": 60, "c": 59, "d": 59}) == []
    # It may even have come another way (the parent got it from the other member's repeat).
    assert leg_problems("c", 60, {"b": 58, "c": 59, "d": 60}) == []


def test_the_fault_a_cancelled_repeat_costs_the_link_its_copy():
    why = leg_problems("b", 60, {"b": 60, "c": 60, "d": 14})
    assert why == ["parent b: the Bluetooth-only lamp got 14 of 60 changes, its parent 60"]


def test_a_bench_that_lost_too_much_and_a_counter_not_read():
    assert "member c got only 40" in leg_problems("b", 60, {"b": 60, "c": 40, "d": 60})[0]
    assert leg_problems("b", 60, {"b": 60, "c": 60, "d": None}) == ["parent b: no counter from d"]
    assert "applied 61 of 60" in leg_problems("b", 60, {"b": 60, "c": 60, "d": 61})[0]
