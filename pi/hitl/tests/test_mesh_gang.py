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


class Clock:
    """A logical clock for acquire_gang: mesh_gang's time.time() reads `now`, and its
    time.sleep(s) advances `now` by s only once every live FakeRes has looked at its gate
    at the current tick (a barrier). Thread scheduling (a slow CI runner parking a thread
    for 100 ms) can no longer decide whether a member "activated within gather_s": the
    outcome depends only on the gates."""

    def __init__(self):
        self.now = 1_000_000.0
        self.tick = 0
        self.cond = threading.Condition()

    def time(self):
        with self.cond:
            return self.now

    def sleep(self, s):
        with self.cond:
            settled = self.cond.wait_for(
                lambda: all(
                    r.finished or r.port is not None or r.seen == self.tick or not r.asking
                    for r in FakeRes.made
                ),
                timeout=30,
            )
            assert settled, "a FakeRes never polled its gate"
            self.now += max(0.0, s)
            self.tick += 1
            self.cond.notify_all()


class FakeRes:
    """Stands in for hitl_client.Reservation: activates when `gate` lets it, polling the
    gate once per Clock tick."""

    made: list = []
    clock: Clock

    def __init__(self, server=None, owner=None, device=None, sku=None):
        self.server, self.device = server, device
        self.port = None
        self.id = f"r{len(FakeRes.made)}"
        self._unit = device or f"u{len(FakeRes.made)}"
        self._abort = threading.Event()
        self.released = []
        self.seen = -1  # the clock tick at which the gate last said no
        self.finished = False
        self.asking = False  # acquire() has started (a gang's `last` member starts late)
        FakeRes.made.append(self)

    @property
    def aborted(self):
        return self._abort.is_set()

    def abort(self, why):
        with FakeRes.clock.cond:
            self._abort.set()
            FakeRes.clock.cond.notify_all()

    def acquire(self):
        c = FakeRes.clock
        try:
            with c.cond:
                self.asking = True
                while not self._abort.is_set():
                    if FakeRes.gate(self):
                        self.port = 2222
                        return
                    self.seen = c.tick
                    c.cond.notify_all()
                    assert c.cond.wait_for(
                        lambda: self._abort.is_set() or c.tick > self.seen, timeout=30
                    ), "the gang loop stopped ticking"
            self.id = None
            raise ReserveError("did not activate (aborted)")
        finally:
            with c.cond:
                self.finished = True
                c.cond.notify_all()

    def release(self, outcome=None):
        self.released.append(outcome)
        self.id = None


@pytest.fixture
def fake(monkeypatch):
    FakeRes.made = []
    FakeRes.clock = clock = Clock()
    monkeypatch.setattr(mesh_gang, "Reservation", FakeRes)
    monkeypatch.setattr(mesh_gang, "_pick", lambda n, server, sku, units: "rig-1")
    monkeypatch.setattr(mesh_gang.time, "time", clock.time)
    monkeypatch.setattr(mesh_gang.time, "sleep", clock.sleep)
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
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None] * 3, gather_s=5.0, log=lambda m: None)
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


def test_last_members_queue_only_once_the_rest_are_active(fake):
    # The P4 (last) must not be held while the C6s wait in the queue.
    first_ask: dict = {}

    def gate(r):
        first_ask.setdefault(fake.made.index(r), fake.clock.tick)
        return fake.made.index(r) == 2 or fake.clock.tick >= 3

    fake.gate = gate
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(
            st, [None, None, "p4-c"], last=[False, False, True], log=lambda m: None
        )
    assert [r.port for r in got] == [2222] * 3
    assert first_ask[0] == first_ask[1] == 0
    assert first_ask[2] >= 3  # asked only after both C6s were active


def test_a_last_member_never_queued_is_not_waited_for(fake):
    # Round 1: one C6 never activates, so the P4 never queues; the gang lets go and retries.
    fake.gate = lambda r: fake.made.index(r) != 1 or len(fake.made) > 3
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(
            st, [None, None, "p4-c"], last=[False, False, True], gather_s=5.0, log=lambda m: None
        )
    first = fake.made[:3]
    assert first[0].released == ["cancelled"]
    assert first[2].port is None and first[2].aborted
    assert got == fake.made[3:6]
