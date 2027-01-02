"""mesh_ble_proof's console parsing and checks (mesh_ble_proof_core): the lines below are
the formats mesh_disc.rs report_ble and mesh_topic.rs print."""

import itertools

from mesh_ble_proof_core import (
    PROVE_S,
    ble_address,
    colliding_id,
    foreign_problems,
    genuine_peers_problem,
    held_by_stranger,
    link_spans,
    member_link_problem,
    mesh_tag,
    own_durations,
    own_foreign_closes,
    parse_ble,
    peers_of,
    prove_problem,
    stranger_s,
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


C, STRANGER = "de:ad:be:00:53:12", "de:ad:be:00:53:22"


def up(t, peer, how="peripheral of"):
    return (t, f"[mesh] ble link up: {how} {peer} why=Child rssi=-70")


def down(t):
    return (t, "[mesh] ble link down (was None)")


def test_the_address_a_link_line_names():
    old = "MAC: de:ad:be:00:53:10\n"
    new = "MAC: de:ad:be:ff:fe:00:53:10\nBASE MAC: de:ad:be:00:53:10\nMAC_EXT: ff:fe\n"
    assert ble_address(old) == ble_address(new) == C
    assert ble_address("MAC: de:ad:be:00:53:20\n") == STRANGER
    assert ble_address("MAC: 00:00:5e:00:53:20\n").startswith("c0:")


def test_a_strangers_link_is_neither_timed_nor_counted():
    # Train 2626, first attempt, lamp b: a board of another rig held it for 10.5 s, and that
    # was timed as c's link, while c was linked to a.
    b = link_spans([up(469.517, STRANGER), (470.0, "[ble] on=1 link=None"), down(480.064)])
    a = link_spans([down(416.98), up(476.217, C)])
    assert own_durations(b, {C}) == own_durations(a, {C}) == []
    assert held_by_stranger(b, {C}) is False  # gone again
    assert held_by_stranger(link_spans([up(469.517, STRANGER)]), {C}) is True
    assert held_by_stranger(a, {C}) is False
    assert 10.5 < stranger_s(b, {C}, 0.0, 500.0) < 10.6 and stranger_s(a, {C}, 0.0, 500.0) == 0
    assert stranger_s(link_spans([up(469.0, STRANGER)]), {C}, 480.0, 485.0) == 5.0
    # c's own link after it is the one measured.
    later = b + link_spans([up(504.619, C), down(524.615)])
    assert own_durations(later, {C}) == [20.0]
    assert own_foreign_closes(1, link_spans([up(504.619, C), down(524.615)]), {C}) == 1


def test_only_a_strangers_long_link_may_have_closed_as_foreign():
    # Train 2732, first attempt, lamp c: a stranger held it for 9 s, then came its own foreign
    # link, closed after 20 s. The one foreign close is that one's.
    short = link_spans([up(303.687, STRANGER), down(312.639)])
    own = link_spans([up(329.941, C, "central to"), down(349.984)])
    assert own_foreign_closes(1, short + own, {C}) == 1
    assert own_foreign_closes(0, short + own, {C}) == 0
    # A stranger's link that held as long may have been the one.
    long = link_spans([up(290.0, STRANGER), down(310.1)])
    assert own_foreign_closes(1, long, {C}) == 0
    assert own_foreign_closes(1, long + own, {C}) == 0
    assert own_foreign_closes(2, long + own, {C}) == 1


def test_an_own_link_that_holds_too_short_or_too_long_still_fails():
    for t, bad in ((11.5, True), (20.1, False), (30.2, True)):
        got = [
            {"dut": "b", "s": s} for s in own_durations(link_spans([up(5.0, C), down(5 + t)]), {C})
        ]
        why = foreign_problems({"a": 1, "b": 1}, {"a": 1, "b": 1}, got, 1, 0)
        assert bool(why) is bad, why


def test_a_new_link_ends_the_one_whose_down_line_was_lost():
    s = link_spans([up(1.0, STRANGER), up(9.0, C, "central to"), (None, "[mesh] ble link down")])
    assert [(x["peer"], x["up"], x["down"]) for x in s] == [(STRANGER, 1.0, 9.0), (C, 9.0, None)]
