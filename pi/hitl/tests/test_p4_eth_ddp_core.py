"""p4_eth_ddp_core: the verdict of the P4 Ethernet + LED shapes HITL test (hitl_p4_eth_ddp)."""

from p4_eth_ddp_core import SHAPES, Seen, Shape, verdict, wire_fps

FIELD = Shape(343, 0, 1277)
GOOD = Seen(capacity=1620, link_up=True, ddp_fps=88.0, wire_fps=88.0)


def test_field_shape_is_tested_and_passes():
    assert FIELD in SHAPES
    assert max(s.total for s in SHAPES) == 2048
    assert verdict(FIELD, GOOD) == []


def test_answering_without_ethernet_fails():
    # What #1638 did to this lamp: reachable, but Ethernet refused and no frames sent.
    why = verdict(FIELD, Seen(capacity=1620, error="no_memory", wire_fps=88.0))
    assert any("no_memory" in w for w in why)
    assert any("DDP frames/s" in w for w in why)


def test_link_up_but_nothing_sent_fails():
    (why,) = verdict(FIELD, Seen(capacity=1620, link_up=True, ddp_fps=0.0, wire_fps=88.0))
    assert "0.0 DDP" in why


def test_failed_sends_fail():
    seen = Seen(capacity=1620, link_up=True, ddp_fps=83.0, ddp_errors=415, wire_fps=83.0)
    assert verdict(FIELD, seen) == [f"{FIELD}: 415 DDP sends failed"]


def test_unreachable_short_capacity_and_panic():
    assert verdict(FIELD, Seen(answered=False)) == [f"{FIELD}: unreachable with Ethernet on"]
    short = Seen(capacity=1500, link_up=True, ddp_fps=88.0, wire_fps=88.0)
    assert "1500 of 1620" in verdict(FIELD, short)[0]
    assert "panicked" in verdict(FIELD, GOOD, "Guru Meditation Error: Core 0")[0]


def test_strips_only_needs_no_ddp():
    seen = Seen(capacity=2048, link_up=True, wire_fps=31.0)
    assert verdict(Shape(1024, 1024, 0), seen) == []


def test_wire_fps_reads_the_last_window():
    log = "[ft] r80:1/2/3 w79:1/2/3 dt=1\nx\n[ft] r31:1/2/3 w30:1/2/3 dt=1\n"
    assert wire_fps(log) == 30.0
    assert wire_fps("") == 0.0
