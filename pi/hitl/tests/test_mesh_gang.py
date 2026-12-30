"""mesh_gang: which rig a mesh test's DUT gang queues on (choose_gang_host,
choose_quoted_host), the gang's all-or-none acquire against fake reservations, and
the shaped-reservation path (one daemon reservation for the whole gang) against a
stubbed daemon (no network)."""

import collections
import os
import random
import threading
import types
from contextlib import ExitStack

import hitl_client
import mesh_gang
import pytest
from hitl_client import HostSlot, Reservation, ReserveError, choose_quoted_host, shape_body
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
                    r.finished or r.port is not None or r.seen == self.tick for r in FakeRes.made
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
    monkeypatch.setattr(mesh_gang, "_pick", lambda n, server, sku, units: ("rig-1", False))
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


# --- shaped reservations (hitl-reserve "shape") ------------------------------


def test_shape_body_keeps_member_order_and_pins(monkeypatch):
    monkeypatch.setenv("TEST_TARGET", "//pi/hitl/harness:mesh_smoke")
    b = shape_body([None, "c6-a", None], "esp32c6", ["flash"], "rf")
    assert b == {
        "shape": {
            "members": [
                {"unit_type": "esp32c6", "require_caps": ["flash"]},
                {"unit": "c6-a"},
                {"unit_type": "esp32c6", "require_caps": ["flash"]},
            ],
            "colocation": {"within": "rf"},
        },
        "estimate_key": "//pi/hitl/harness:mesh_smoke",
    }
    monkeypatch.delenv("TEST_TARGET")
    assert "estimate_key" not in shape_body([None], "esp32c6", None, None)


def test_choose_quoted_host():
    slots = [slot("rig-1", 0, ahead=3), slot("rig-2", 0, ahead=1), slot("rig-4", 3, capacity=3)]
    # No quotes at all: the caller falls back to choose_gang_host.
    assert choose_quoted_host({}, slots, 3, random.Random(0)) is None
    # Earliest planned start wins.
    assert (
        choose_quoted_host({"rig-1": 900, "rig-2": 300}, slots[:2], 3, random.Random(0)) == "rig-2"
    )
    # A non-quoting rig with room for the whole gang now beats a later quote.
    assert choose_quoted_host({"rig-1": 900}, slots, 3, random.Random(0)) == "rig-4"
    # ...but not one that could never hold it, nor a cordoned one.
    small = [slot("rig-3", 2, capacity=2), slot("rig-5", 3, capacity=3, cordoned=True)]
    assert choose_quoted_host({"rig-1": 900}, small, 3, random.Random(0)) == "rig-1"
    # A quote of 0 (starts now) is a "now" candidate too.
    picks = {
        choose_quoted_host({"rig-1": 0, "rig-2": 0}, [], 2, random.Random(i)) for i in range(30)
    }
    assert picks == {"rig-1", "rig-2"}


def test_gang_takes_the_shaped_path(fake, monkeypatch):
    calls = []

    class Shaped:
        def __init__(
            self, server=None, owner=None, sku=None, shape=None, colocate=None, pinned=None
        ):
            calls.append((server, shape, colocate, pinned))
            self.server = server
            self.id = "g1"
            self.released = []
            self.members = [self, types.SimpleNamespace(_unit="c6-b")]
            self._unit = "c6-a"

        def acquire(self):
            pass

        def release(self, outcome=None):
            self.released.append(outcome)

    monkeypatch.setattr(mesh_gang, "_pick", lambda n, server, sku, units: ("rig-1", True))
    monkeypatch.setattr(mesh_gang, "Reservation", Shaped)
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None, None], log=lambda m: None)
        assert [m._unit for m in got] == ["c6-a", "c6-b"]
    # Picked from the pool, so not pinned: it may move to a rig that can start it.
    assert calls == [("rig-1", [None, None], "rf", False)]
    assert got[0].released == [None]  # one release for the whole gang
    # HITL_GANG_SHAPED=0 forces the legacy gather protocol even on a shaped daemon.
    monkeypatch.setenv("HITL_GANG_SHAPED", "0")
    monkeypatch.setattr(mesh_gang, "Reservation", FakeRes)
    fake.gate = lambda r: True
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None, None], log=lambda m: None)
        assert all(isinstance(r, FakeRes) for r in got)


def test_gang_pinned(monkeypatch):
    monkeypatch.delenv("HITL_SERVER", raising=False)
    assert not mesh_gang.gang_pinned(None, [None, None, None])  # any rig may serve it
    assert mesh_gang.gang_pinned("http://hitl-rig-2:8087", [None, None])  # caller's pin
    assert mesh_gang.gang_pinned(None, ["c6-la", None])  # named units live on one rig
    monkeypatch.setenv("HITL_SERVER", "http://hitl-rig-2:8087")
    assert mesh_gang.gang_pinned(None, [None, None])


class FakeDaemon:
    """POST /reserve + GET /reservation/<id> + release, for a shaped request."""

    def __init__(self, ignore_shape=False):
        self.ignore_shape = ignore_shape
        self.posts = []

    def post(self, url, body=None, timeout=15.0):
        self.posts.append((url, body))
        if url.endswith("/reserve"):
            if self.ignore_shape:
                return {"id": "x1", "state": "active"}
            return {"id": "g1", "state": "queued", "size": len(body["shape"]["members"])}
        return {}

    def get(self, url, timeout=10.0):
        if url.endswith("/status"):
            units = [{"name": n, "type": "esp32c6", "active": None} for n in ("c6-a", "c6-b")]
            return {"units": units, "features": ["shape"]}
        return {
            "state": "active",
            "unit": "c6-a",
            "endpoint": {"host": "h", "port": 2001, "user": "agent"},
            "units": ["c6-a", "c6-b"],
            "endpoints": [
                {"host": "h", "port": 2001, "user": "agent"},
                {"host": "h", "port": 2002, "user": "agent"},
            ],
            "size": 2,
        }


@pytest.fixture
def daemon(monkeypatch, tmp_path):
    d = FakeDaemon()
    monkeypatch.setattr(hitl_client, "_post", d.post)
    monkeypatch.setattr(hitl_client, "_get", d.get)
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)
    monkeypatch.setattr(Reservation, "_start_heartbeat", lambda self: None)
    monkeypatch.setattr(Reservation, "_esptool_setup", lambda self: None)
    monkeypatch.setenv("HITL_SERIAL_CAPTURE", "0")
    monkeypatch.setenv("HITL_PRIORITY", "pr-ci")
    return d


def test_shaped_reservation_members(daemon):
    r = Reservation(server="http://hitl-rig-4:8087", sku="esp32c6", shape=[None, None])
    r.acquire()
    url, body = daemon.posts[0]
    assert url.endswith("/reserve") and "unit_type" not in body and "unit" not in body
    assert body["shape"]["colocation"] == {"within": "rf"}
    assert [m._unit for m in r.members] == ["c6-a", "c6-b"]
    assert [m.port for m in r.members] == [2001, 2002]
    assert r.members[1].host == "hitl-rig-4"  # reached over the pool address
    assert r.members[1]._keyfile == r._keyfile  # one key for the whole gang
    assert r.members[1].id == "g1-1"  # its own rig-side scratch/serial dir
    keydir = r._keydir
    r.release()
    releases = [u for u, _ in daemon.posts if "/release" in u]
    assert releases == ["http://hitl-rig-4:8087/reservation/g1/release"]  # one release
    assert r.members[1].id is None and keydir and not os.path.exists(keydir)


def test_daemon_that_ignores_shapes_is_let_go(daemon):
    daemon.ignore_shape = True
    r = Reservation(server="http://hitl-rig-4:8087", sku="esp32c6", shape=[None, None])
    with pytest.raises(ReserveError, match="does not support shaped"):
        r.acquire()
    assert any(u.endswith("/reservation/x1/release?outcome=cancelled") for u, _ in daemon.posts)


def _rig(features, free, n=3):
    units = [
        {"name": f"c6-{i}", "type": "esp32c6", "active": None if i < free else {"id": "x"}}
        for i in range(n)
    ]
    return {"units": units, "features": features, "provisioning": {"ssid": "ap"}}


def test_pick_routes_by_quote_and_reports_shape_support(monkeypatch):
    rigs = {
        "http://rig-1:8087": _rig(["shape", "quote"], 0),
        "http://rig-2:8087": _rig(["shape"], 0),
        "http://rig-3:8087": _rig([], 0),
    }
    quotes = {"http://rig-1:8087": {"feasible": True, "start_seconds": 120}}
    asked = []

    def get(url, timeout=10.0):
        base, path = url.rsplit("/", 1)
        if path == "queue":
            raise OSError("no /queue")
        return rigs[base]

    def post(url, body=None, timeout=15.0):
        base = url.rsplit("/", 1)[0]
        asked.append(base)
        assert body["shape"]["colocation"] == {"within": "rf"}
        if base in quotes:
            return quotes[base]
        raise ReserveError(f"{url}: 404 planner is off")

    monkeypatch.setattr(hitl_client, "_get", get)
    monkeypatch.setattr(hitl_client, "_post", post)
    monkeypatch.setattr(mesh_gang, "_pool", lambda: list(rigs))
    monkeypatch.delenv("HITL_SERVER", raising=False)
    assert mesh_gang._pick(3, None, "esp32c6", [None] * 3) == ("http://rig-1:8087", True)
    assert asked == ["http://rig-1:8087"]  # only daemons advertising "quote" are asked
    # No planner anywhere: free-room routing as before, shape support per rig.
    quotes.clear()
    rigs["http://rig-1:8087"]["features"] = ["shape"]
    rigs["http://rig-3:8087"] = _rig([], 3)
    assert mesh_gang._pick(3, None, "esp32c6", [None] * 3) == ("http://rig-3:8087", False)


def test_member_wifi_stations_use_the_gang_reservation(daemon, monkeypatch):
    r = Reservation(server="http://hitl-rig-4:8087", sku="esp32c6", shape=[None, None])
    r.acquire()
    seen = []
    monkeypatch.setattr(
        hitl_client, "_post", lambda url, body=None, timeout=15.0: seen.append(url) or {}
    )
    r.members[1].wifi_stations("192.168.4.7")
    assert seen == ["http://hitl-rig-4:8087/reservation/g1/wifi"]


def _schedule(slots, n=4):
    units = [{"name": f"c6-{i}", "type": "esp32c6"} for i in range(n)]
    units.append({"name": "p4-a", "type": "esp32p4-c6"})
    return {"units": units, "slots": slots}


def _slot(priority, units, est, running=False, shape="3x[type=esp32c6] within=rf"):
    return {
        "priority": priority,
        "units": units,
        "estimate_seconds": est,
        "running": running,
        "shape": shape,
    }


def test_schedule_backlog_counts_queued_board_seconds_ahead():
    gang = ["c6-0", "c6-1", "c6-2"]
    sched = _schedule(
        [
            _slot("merge-queue", gang, 400, running=True),  # running: the quote covers it
            _slot("merge-queue", gang, 400),
            _slot("pr-ci", gang, 400),
            _slot("pr-ci", ["c6-3"], 200, shape="1x[type=esp32c6]"),
            _slot("dev", gang, 400),
            _slot("merge-queue", ["p4-a"], 999, shape="1x[type=esp32p4-c6]"),  # other type
            _slot("pr-ci", [], 100),  # not placeable in the plan: members from the shape
        ]
    )
    assert hitl_client.schedule_backlog(sched, "merge-queue", "esp32c6") == 3 * 400 / 4
    assert (
        hitl_client.schedule_backlog(sched, "pr-ci", "esp32c6")
        == (3 * 400 + 3 * 400 + 200 + 3 * 100) / 4
    )
    assert (
        hitl_client.schedule_backlog(sched, "dev", "esp32c6")
        == (3 * 400 + 3 * 400 + 200 + 3 * 100 + 3 * 400) / 4
    )
    assert hitl_client.schedule_backlog({}, "pr-ci", "esp32c6") == 0.0


def test_pick_does_not_herd_onto_a_rig_whose_quote_hides_its_queue(monkeypatch):
    # 2026-12-25: rig-5 quoted a short start with 20+ young gangs queued (the daemon
    # plans waiters younger than reserve-after as non-binding), so every gang of a CI
    # burst picked it. Its /schedule still lists them.
    busy = [_slot("pr-ci", ["c6-0", "c6-1", "c6-2"], 360) for _ in range(10)]
    rigs = {
        "http://rig-1:8087": (_rig(["shape", "quote"], 0, 4), 300, _schedule(busy)),
        "http://rig-2:8087": (_rig(["shape", "quote"], 0, 4), 600, _schedule([])),
    }

    def get(url, timeout=10.0):
        base, path = url.rsplit("/", 1)
        if path == "queue":
            raise OSError("no /queue")
        return rigs[base][2] if path == "schedule" else rigs[base][0]

    def post(url, body=None, timeout=15.0):
        return {"feasible": True, "start_seconds": rigs[url.rsplit("/", 1)[0]][1]}

    monkeypatch.setattr(hitl_client, "_get", get)
    monkeypatch.setattr(hitl_client, "_post", post)
    monkeypatch.setattr(mesh_gang, "_pool", lambda: list(rigs))
    monkeypatch.delenv("HITL_SERVER", raising=False)
    monkeypatch.setenv("HITL_PRIORITY", "pr-ci")
    assert mesh_gang._pick(3, None, "esp32c6", [None] * 3) == ("http://rig-2:8087", True)
    # With an honest quote (no hidden queue) the earlier quote still wins.
    rigs["http://rig-1:8087"] = (rigs["http://rig-1:8087"][0], 300, _schedule([]))
    assert mesh_gang._pick(3, None, "esp32c6", [None] * 3) == ("http://rig-1:8087", True)


# --- a suite's burst of gangs spreads over the rigs -------------------------------------


def _burst_slots():
    # Four rigs whose quotes differ by seconds (the same snapshot for every gang).
    return [
        HostSlot("rig-1", 0, 0, 4, False),
        HostSlot("rig-2", 0, 0, 3, False),
        HostSlot("rig-4", 0, 0, 4, False),
        HostSlot("rig-5", 0, 0, 4, False),
    ], {"rig-1": 300.0, "rig-2": 290.0, "rig-4": 320.0, "rig-5": 310.0}


def _burst(monkeypatch, tmp_path, n_gangs, ledger, seed=0):
    slots, quotes = _burst_slots()
    if ledger:
        monkeypatch.setenv("HITL_PICK_LEDGER", str(tmp_path / "picks"))
    else:
        monkeypatch.delenv("HITL_PICK_LEDGER", raising=False)
    # A fractional clock: the ledger writes whole seconds (rounded up half the time).
    monkeypatch.setattr(mesh_gang.time, "time", lambda: 10_000.6)
    rng = random.Random(seed)
    return collections.Counter(
        mesh_gang._choose_with_ledger(dict(quotes), slots, 3, rng) for _ in range(n_gangs)
    )


def test_a_burst_of_19_gangs_spreads_with_the_pick_ledger(monkeypatch, tmp_path):
    spread = _burst(monkeypatch, tmp_path, 19, ledger=True)
    assert sum(spread.values()) == 19 and set(spread) == {"rig-1", "rig-2", "rig-4", "rig-5"}
    # In proportion to the rigs' boards (rig-2 has 3 of 15): no rig gets more than its
    # share plus one gang.
    assert spread["rig-2"] <= 19 * 3 / 15 + 1
    assert max(spread.values()) - min(spread.values()) <= 1, spread


def test_without_the_ledger_near_equal_quotes_are_picked_at_random(monkeypatch, tmp_path):
    spread = _burst(monkeypatch, tmp_path, 19, ledger=False)
    assert len(spread) == 4, spread  # all four quotes are within NEAR_QUOTE_S of the best
    # Before: the single earliest quote took the whole burst.
    slots, quotes = _burst_slots()
    old = collections.Counter(
        choose_quoted_host(dict(quotes), slots, 3, random.Random(i), near=0) for i in range(19)
    )
    assert old == {"rig-2": 19}


def test_ledger_backlog_counts_recent_board_seconds_only():
    lines = [
        "9950 rig-1 3 300",
        "9990 rig-1 2 300",
        "9000 rig-2 3 300",
        "junk",
        "10100 rig-4 3 300",
    ]
    assert mesh_gang.ledger_backlog(lines, 10_000.0) == {"rig-1": 1500.0}


def test_far_apart_quotes_still_pick_the_earliest():
    slots, _ = _burst_slots()
    q = {"rig-1": 900.0, "rig-2": 300.0}
    assert {choose_quoted_host(q, slots, 3, random.Random(i)) for i in range(20)} == {"rig-2"}
