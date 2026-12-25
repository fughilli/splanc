"""Unit tests for mesh_reform_core (the mesh_reform_heap HITL gate's cycle verdicts).

The serial lines are the firmware's, as logged on rig-5 (c6-70c6bc) in #1650's A/B."""

from mesh_reform_core import (
    BARE_PAUSED,
    FLOOR,
    LINK_END_MISSING,
    NOT_RESUMED,
    events,
    grade_cycle,
    heap_floor_check,
    link_ended,
    needed_bytes,
)

PAUSE = "338012 [mesh] discovery: paused while a BLE central is connected (free 88704)"
CONNECTED = "338012 [t=351008] [ble] link state=7 connected=1 leased=1 disc=0x16"
LAMP_DROP = "341057 [t=353840] [ble] link state=6 connected=0 leased=1 disc=0x16"
PHONE_LEFT = "408212 [t=421241] [ble] link state=6 connected=0 leased=1 disc=0x13"
DECLINE = (
    "341056 [mesh] discovery: off (central gone; largest free block 56308, free 99140; "
    "needs 56800 and 97760); retry 1 in 2 s"
)
ROOM = "463296 [mesh] discovery: room again after 6 retries"
ON = "463296 [mesh] discovery: in no mesh (retry); listening for an open mesh to join"
ON_GONE = "19525 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join"
# A kiosk hold's end, as logged: "central gone" 405 ms before the link line.
KIOSK_PAUSE = "362847 [mesh] discovery: paused while a BLE central is connected (free 86576)"
KIOSK_ON = "396441 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join"
KIOSK_LEFT = "396846 [t=409610] [ble] link state=6 connected=0 leased=1 disc=0x13"
KIOSK_EARLY_ON = (
    "370000 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join"
)


def test_needed_bytes():
    assert needed_bytes(42448) == 56800  # (42,448 + 8) rounded to 16, + 14 KiB


def test_events_parse_link_and_retries():
    ev = events([PAUSE, LAMP_DROP, DECLINE, ROOM, ON])
    assert ev[0] == {"paused_free": 88704, "ms": 338012}
    assert ev[1] == {"ble_connected": False, "disc": 0x16, "ms": 341057}
    assert ev[2]["discovery_off"] == "central gone" and ev[2]["largest"] == 56308
    assert ev[3] == {"room_again_after": 6, "ms": 463296}
    assert ev[4] == {"discovery_on": "retry", "ms": 463296}


def test_field_cycle_declined_then_retried_passes():
    g = grade_cycle("field", events([PAUSE, CONNECTED, LAMP_DROP, DECLINE, ROOM, ON]), True, "")
    assert g["dropped_by_lamp"] and g["resumed"] and g["retries"] == 6
    assert g["declined"]["free"] == 99140
    assert g["problems"] == []


def test_field_cycle_never_retried_fails():  # released 1.19.4 / main before #1650
    g = grade_cycle("field", events([PAUSE, LAMP_DROP, DECLINE]), True, "")
    assert NOT_RESUMED in g["problems"]


def test_field_cycle_needs_the_lamp_to_end_the_bare_link():
    # The central left by itself (0x13): the set-up flow (#192's drop) was not exercised.
    g = grade_cycle("field", events([PAUSE, PHONE_LEFT, ON_GONE]), True, "")
    assert "the lamp did not end the bare BLE link at the wss handshake" in g["problems"]


def test_field_cycle_with_the_rigs_instant_reconnect_passes():
    # follow-up HITL, cycle 1: the lamp ends the link at the handshake (0x16), the rig's
    # BlueZ connects again in the same millisecond (pause), the hold ends (0x13), resume.
    lines = [
        "19905 [mesh] discovery: paused while a BLE central is connected (free 86584)",
        "20510 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join",
        "20711 [t=33510] [ble] link state=6 connected=0 leased=1 disc=0x16",
        "20712 [mesh] discovery: paused while a BLE central is connected (free 89480)",
        "20712 [t=33726] [ble] link state=7 connected=1 leased=1 disc=0x16",
        "116394 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join",
        "116797 [t=129640] [ble] link state=6 connected=0 leased=1 disc=0x13",
    ]
    g = grade_cycle("field", events(lines), True, "")
    assert g["dropped_by_lamp"] and g["resumed"] and g["problems"] == []


def test_judged_pause_is_the_last():
    # bleak's connect retries: pause, resume, pause. Only the last pause counts.
    lines = [PAUSE, ON_GONE, PAUSE, LAMP_DROP, DECLINE]
    g = grade_cycle("field", events(lines), True, "")
    assert not g["resumed"] and NOT_RESUMED in g["problems"]


def test_no_link_is_infra_not_a_verdict():
    g = grade_cycle("field", events([]), False, "", linked=False)
    assert "infra" in g and "problems" not in g


def test_kiosk_no_pause_is_infra_not_a_verdict():
    g = grade_cycle("kiosk", events([ON_GONE]), False, "")
    assert "infra" in g and "problems" not in g


def test_field_bare_link_kept_the_block_passes():
    # #1719: the bare link only connects (no pause); the lamp ends it at the handshake and
    # never stopped listening.
    g = grade_cycle("field", events([CONNECTED, LAMP_DROP]), True, "")
    assert not g["paused"] and g["resumed"] and g["dropped_by_lamp"] and g["problems"] == []


def test_field_bare_link_must_not_pause():
    g = grade_cycle("field", events([CONNECTED, PAUSE, LAMP_DROP, ON]), True, "", bare_paused=True)
    assert BARE_PAUSED in g["problems"]


def test_field_never_paused_but_went_off_fails():
    g = grade_cycle("field", events([CONNECTED, LAMP_DROP, DECLINE]), True, "")
    assert NOT_RESUMED in g["problems"]


def test_kiosk_cycle_kept_and_resumed_after_passes():
    hold = "ble-hold: connected Led Widget\nble-hold: player used\nble-hold: done connected_s=30.1 dropped=0"
    g = grade_cycle("kiosk", events([KIOSK_PAUSE, KIOSK_ON, KIOSK_LEFT]), True, hold)
    assert g["player_used"] and g["link_kept"] and not g["resumed_while_held"]
    assert g["problems"] == []


def test_kiosk_cycle_dropped_by_lamp_fails():
    hold = "ble-hold: player used\nble-hold: done connected_s=0.6 dropped=1"
    lines = [KIOSK_PAUSE, KIOSK_ON, KIOSK_LEFT.replace("disc=0x13", "disc=0x16")]
    g = grade_cycle("kiosk", events(lines), True, hold)
    assert "the lamp ended a live player session" in g["problems"]


def test_kiosk_cycle_resumed_while_held_fails():
    hold = "ble-hold: player used\nble-hold: done connected_s=30.1 dropped=0"
    g = grade_cycle("kiosk", events([KIOSK_PAUSE, KIOSK_EARLY_ON, KIOSK_LEFT]), True, hold)
    assert "discovery resumed while the central was connected" in g["problems"]


def test_session_must_be_open():
    g = grade_cycle("field", events([PAUSE, LAMP_DROP, ON_GONE]), False, "")
    assert "the app's wss session did not open" in g["problems"]


# Train 1226-437, rig-4 (c6-877188) cycle 5: the lamp resumed at 173,954 and logged the link's
# end at 174,156 (202 ms later). Graded at the resume line, before the link-end line arrived,
# the cycle read as "resumed while held". The harness now waits for that line; a missing one is
# its own problem, never a held link.
R4_ON = "173954 [mesh] discovery: in no mesh (central gone); listening for an open mesh to join"
R4_END = "174156 [t=190180] [ble] link state=6 connected=0 leased=1 disc=0x13"
R4_PAUSE = "142391 [mesh] discovery: paused while a BLE central is connected (free 88500)"
R4_HOLD = "ble-hold: player used\nble-hold: done connected_s=30.1 dropped=0"


def test_kiosk_graded_before_the_link_end_line_is_not_held():
    g = grade_cycle("kiosk", events([R4_PAUSE, R4_ON]), True, R4_HOLD)
    assert not g["resumed_while_held"]
    assert g["problems"] == [LINK_END_MISSING]
    assert not link_ended(events([R4_PAUSE, R4_ON]))


def test_kiosk_437_rig4_cycle5_passes_with_the_link_end():
    ev = events([R4_PAUSE, R4_ON, R4_END])
    assert link_ended(ev)
    g = grade_cycle("kiosk", ev, True, R4_HOLD)
    assert g["link_end_seen"] and not g["resumed_while_held"] and g["problems"] == []


PN = "{ms} [player-netstack] map=300 leds heap={h} max=83956 min={m} rekeys=0 tls=1/2 slots=0/1"


def test_heap_floor_check_reads_the_lamps_minimum():
    setup = [PN.format(ms=1000, h=99000, m=28680)]
    cycles = [
        PN.format(ms=2000, h=89000, m=27000),
        "3000 [mesh] heap after_on free=42388 min=27000",
    ]
    r = heap_floor_check(setup, cycles)
    assert r["min_ever_start"] == 28680 and r["min_ever_end"] == 27000
    assert r["lowest_free_seen"] == 42388 and not r["floor_breached"]


def test_heap_floor_breached_only_by_a_dip_during_the_cycles():
    # A dip under the floor in setup (an upload's borrow) is not the cycles'.
    setup = [PN.format(ms=1000, h=99000, m=21000)]
    assert not heap_floor_check(setup, [PN.format(ms=2000, h=90000, m=21000)])["floor_breached"]
    r = heap_floor_check(
        [PN.format(ms=1000, h=99000, m=28000)], [PN.format(ms=2000, h=90000, m=FLOOR - 1)]
    )
    assert r["floor_breached"]
