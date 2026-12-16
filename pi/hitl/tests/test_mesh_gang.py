"""mesh_gang: which rig a mesh test's DUT gang queues on (choose_gang_host), and the
gang's all-or-none acquire against fake reservations (no network)."""

import random
import threading
from contextlib import ExitStack

import mesh_gang
import pytest
from hitl_client import HostSlot, ReserveError
from mesh_gang import choose_gang_host


def slot(base, admit, ahead=0, capacity=4, cordoned=False):
    return HostSlot(base, admit, ahead, capacity, cordoned)


def test_only_rigs_that_can_ever_hold_the_gang():
    # rig-3 has 2 C6s: it can never start a gang of 3, however free.
    slots = [slot("rig-3", 2, capacity=2), slot("rig-1", 0, ahead=5, capacity=4)]
    assert choose_gang_host(slots, 3, random.Random(1)) == "rig-1"
    assert choose_gang_host([slot("rig-3", 2, capacity=2)], 3, random.Random(1)) is None


def test_prefers_room_for_the_whole_gang():
    slots = [slot("rig-1", 1, capacity=4), slot("rig-2", 4, capacity=5)]
    picks = {choose_gang_host(slots, 3, random.Random(i)) for i in range(50)}
    assert picks == {"rig-2"}


def test_partial_room_beats_a_queue():
    slots = [slot("rig-1", 2, capacity=4), slot("rig-2", 0, ahead=3, capacity=5)]
    assert choose_gang_host(slots, 3, random.Random(0)) == "rig-1"


def test_full_rigs_shortest_wait_and_cordon_last():
    slots = [slot("rig-1", 0, ahead=8, capacity=4), slot("rig-2", 0, ahead=2, capacity=5)]
    assert choose_gang_host(slots, 3, random.Random(0)) == "rig-2"
    slots = [slot("rig-1", 4, cordoned=True), slot("rig-2", 0, ahead=9, capacity=5)]
    assert choose_gang_host(slots, 3, random.Random(0)) == "rig-2"
    assert choose_gang_host([slot("rig-1", 4, cordoned=True)], 3, random.Random(0)) == "rig-1"


class FakeRes:
    """Stands in for hitl_client.Reservation: activates when `gate` lets it."""

    made: list = []

    def __init__(self, server=None, owner=None, device=None, sku=None):
        self.server, self.device = server, device
        self.port = None
        self.id = f"r{len(FakeRes.made)}"
        self._unit = device or f"u{len(FakeRes.made)}"
        self._abort = threading.Event()
        self.released = []
        FakeRes.made.append(self)

    @property
    def aborted(self):
        return self._abort.is_set()

    def abort(self, why):
        self._abort.set()

    def acquire(self):
        while not self._abort.wait(0.01):
            if FakeRes.gate(self):
                self.port = 2222
                return
        self.id = None
        raise ReserveError("did not activate (aborted)")

    def release(self, outcome=None):
        self.released.append(outcome)
        self.id = None


@pytest.fixture
def fake(monkeypatch):
    FakeRes.made = []
    monkeypatch.setattr(mesh_gang, "Reservation", FakeRes)
    monkeypatch.setattr(mesh_gang, "_pick", lambda n, server, sku, units: "rig-1")
    monkeypatch.setattr(mesh_gang.time, "sleep", lambda s: threading.Event().wait(min(s, 0.01)))
    monkeypatch.setattr(mesh_gang.random, "uniform", lambda a, b: 0.0)
    return FakeRes


def test_gang_all_active(fake):
    fake.gate = lambda r: True
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None, None, None], log=lambda m: None)
        assert [r.port for r in got] == [2222] * 3
    assert all(r.released == [None] for r in got)  # released when the stack unwinds


def test_partial_gang_lets_go_then_retries(fake):
    # Round 1: only the first member ever activates; round 2: all do.
    fake.gate = lambda r: fake.made.index(r) == 0 or len(fake.made) > 3
    # gather_s is also round 2's budget: all three must activate within it of the first,
    # each from its own polling thread. 0.05 s was less than one late thread on a loaded
    # macOS CI runner, which sent the gang to a third round (got == made[6:9]).
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None] * 3, gather_s=1.0, log=lambda m: None)
    first = fake.made[:3]
    assert first[0].released == ["cancelled"]  # the held unit was let go
    assert all(r.aborted for r in first[1:])  # the queued ones gave up their slots
    assert got == fake.made[3:6]


def test_deadline_fails_with_the_rig(fake, monkeypatch):
    fake.gate = lambda r: False
    monkeypatch.setenv("HITL_DEADLINE", "1")  # already past
    with ExitStack() as st, pytest.raises(ReserveError, match=r"\(rig rig-1\)"):
        mesh_gang.acquire_gang(st, [None, None], log=lambda m: None)


def test_hard_error_is_raised(fake):
    def gate(r):
        if fake.made.index(r) == 1:
            raise ReserveError("pinned unit is gone: 404")
        return False

    fake.gate = gate
    with ExitStack() as st, pytest.raises(ReserveError, match="gone"):
        mesh_gang.acquire_gang(st, [None, "c6-x"], log=lambda m: None)
