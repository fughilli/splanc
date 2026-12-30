from mesh_ble_relay_core import problems


def test_every_change_arrived():
    assert problems(60, {"b": 60, "d": 60}, 60) == []
    # Other packets are repeated too.
    assert problems(60, {"b": 60, "d": 60}, 143) == []


def test_a_change_the_parent_missed_on_the_air_is_not_the_links_fault():
    assert problems(60, {"b": 59, "d": 59}, 59) == []


def test_the_fault_a_cancelled_repeat_costs_the_link_its_copy():
    why = problems(60, {"b": 60, "d": 14}, 60)
    assert why == ["the Bluetooth-only lamp got 14 of 60 changes, its parent 60"]


def test_a_run_whose_parent_heard_no_repeats_proves_nothing():
    assert "nothing proven" in problems(60, {"b": 60, "d": 60}, 12)[0]


def test_a_bench_that_lost_too_much_and_a_counter_not_read():
    assert "the parent got only 40" in problems(60, {"b": 40, "d": 40}, 60)[0]
    assert problems(60, {"b": 60, "d": None}, 60) == ["no counter from d"]
    assert problems(60, {"b": 60, "d": 60}, None) == ["no counter from b's repeats"]
    assert "applied 61 of 60" in problems(60, {"b": 60, "d": 61}, 60)[0]
