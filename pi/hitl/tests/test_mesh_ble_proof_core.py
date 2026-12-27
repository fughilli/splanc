"""mesh_ble_proof's console parsing and checks (mesh_ble_proof_core): the lines below are
the formats mesh_disc.rs report_ble and mesh_topic.rs print."""

import itertools

from mesh_ble_proof_core import (
    PROVE_S,
    clock_problem,
    colliding_id,
    foreign_problems,
    genuine_peers_problem,
    member_link_problem,
    mesh_tag,
    parse_ble,
    peers_of,
    prove_problem,
)

LINKED = (
    "866956498605 [ble] on=1 air=0 orphan=0 link=Some((Central, Parent, 63764, -70, 1826, 3, 8))"
    " pending=0 rx=3 taken=3 no_link=0 not_splanc=0 bad_src=0 other_mesh=0 limited=0 full=0"
    " tx=8 tx_err=0 dropped=0 drops=0/0/0 once=0 connects=1 timeouts=0 up=1 down=0 closed=0"
    " foreign=0 silent=0 prove_ms=411/5199 link_beacons=0"
)
UNLINKED = (
    "[ble] on=1 air=1 orphan=0 link=None pending=0 rx=0 taken=0 no_link=0 not_splanc=0"
    " bad_src=0 other_mesh=2 limited=0 full=0 tx=0 tx_err=0 dropped=0 drops=0/0/0 once=0"
    " connects=0 timeouts=0 up=0 down=0 closed=0 foreign=3 silent=1 prove_ms=0/0 link_beacons=0"
)


def test_a_linked_ble_line():
    b = parse_ble(LINKED)
    assert b["link"] == {
        "role": "Central",
        "why": "Parent",
        "node": 63764,
        "rssi": -70,
        "up_ms": 1826,
        "rx": 3,
        "tx": 8,
    }
    assert (b["prove_ms"], b["prove_ms_max"], b["foreign"], b["silent"], b["air"]) == (
        411,
        5199,
        0,
        0,
        0,
    )
    assert b["drops"] == "0/0/0"


def test_an_unlinked_ble_line_and_other_lines():
    b = parse_ble(UNLINKED)
    assert b["link"] is None
    assert (b["other_mesh"], b["foreign"], b["silent"]) == (2, 3, 1)
    assert parse_ble("[mesh] info id=0324 phase=member") is None


def test_peers_from_a_topics_reply():
    lines = [
        "[mesh] topic tx hz=20 scope=local fake=0 tx=0 refused=0 bytes=0 records=0 seq=0"
        " peers=2 nearest_milli=0,0,0,-1000 mb_posted=1 mb_full=0 post_busy=0",
        "[mesh] topic rx k=0 n=0 from=0000 seq=0",
    ]
    assert peers_of(lines) == 2
    assert peers_of(["[mesh] topic state=none peers=0 nearest_milli=0,0,0,0"]) == 0
    assert peers_of(["[mt] st unsynced peers=4"]) is None


def test_a_colliding_mesh_id_has_the_same_tag_and_is_another_mesh():
    seq = itertools.cycle([0x1234, 0x0042, 0x7FFF])
    for a in (0x6731FE55, 0x5EF38259, 0x00000001, 0x7FFF0000):
        f = colliding_id(a, rand=lambda bits: next(seq))
        assert f != a and mesh_tag(f) == mesh_tag(a) and f < 1 << 31


def test_the_zero_fold_says_one():
    assert mesh_tag(0x12341234) == 1


def test_foreign_checks():
    ok = foreign_problems(
        {"a": 1, "b": 1},
        {"a": 1, "b": 1},
        [{"dut": "a", "s": PROVE_S + 0.7, "foreign": 1}],
        1,
        0,
    )
    assert ok == []
    bad = foreign_problems(
        {"a": 1, "b": 1}, {"a": 1, "b": 2}, [{"dut": "b", "s": 61.0, "foreign": 0}], 0, 0
    )
    assert any("no link closed as foreign" in w for w in bad)
    assert any("counted c" in w for w in bad)
    assert any("held 61.0 s" in w for w in bad)
    assert foreign_problems({"a": 1, "b": 1}, {"a": 1, "b": 1}, [], 2, 1) == [
        "foreign: c counted a member of A (peers 1)"
    ]


def test_genuine_peer_counts():
    assert genuine_peers_problem({"a": 1, "b": 2, "c": 1}, "b") is None
    assert genuine_peers_problem({"a": 2, "b": 1, "c": 1}, "a") is None
    assert "want b 2" in genuine_peers_problem({"a": 1, "b": 1, "c": 1}, "b")
    assert genuine_peers_problem({"a": 1, "b": 2, "c": 0}, "b") is not None


def test_prove_margin():
    assert prove_problem([399, 1453, 1752, 5199]) is None
    assert "10500" in prove_problem([400, 10_500])
    assert prove_problem([0, 400]) is not None
    assert prove_problem([]) == "genuine: no link proved"


def test_members_on_wifi_ask_for_no_link_as_they_join():
    before = {"a": {"connects": 0}, "b": {"connects": 2}}
    assert member_link_problem(before, {"a": {"connects": 0}, "b": {"connects": 2}}) is None
    # Trains 1226-455 and -456: a asked b 0.1 s after joining.
    assert "{'a': 1, 'b': 0}" in member_link_problem(
        before, {"a": {"connects": 1}, "b": {"connects": 2}}
    )


def test_the_clock_of_a_bluetooth_only_lamp():
    ok = {"beacons": 60, "c": {"p95_abs_us": 4_900}}
    assert clock_problem(ok) is None
    assert "limit 5 ms" in clock_problem({"beacons": 60, "c": {"p95_abs_us": 5_100}})
    # Nothing to compare by is a failure, not a pass.
    assert "not measured" in clock_problem({"beacons": 3, "c": {"p95_abs_us": 10}})
    assert "not measured" in clock_problem({"beacons": 0})
