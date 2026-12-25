"""Gang broker policy (pi/hitl/harness/gang_broker.py): fakes and logical time, no
hardware, no threads (acquisition runs inline or when the test says so)."""

import gang_broker
import pytest
from gang_broker import Broker, NotShareable

KEY = (3, "esp32c6")
A, B, C = (
    "//pi/hitl/harness:mesh_invite",
    "//pi/hitl/harness:mesh_gateway",
    "//pi/hitl/harness:mesh_join_admin",
)


class Fake:
    def __init__(self, inline=True):
        self.t = 0.0
        self.n = 0
        self.released = []
        self.bad = set()  # gangs whose probe fails
        self.queue = False
        self.fail_acquire = False
        self.inline = inline
        self.pending = []
        self.logs = []

    def acquire(self, key, owner):
        if self.fail_acquire:
            raise RuntimeError("no reachable rig (rig http://hitl-rig-9:8087)")
        self.n += 1
        return f"g{self.n}"

    def spawn(self, fn):
        if self.inline:
            fn()
        else:
            self.pending.append(fn)

    def run_pending(self):
        while self.pending:
            self.pending.pop(0)()

    def broker(self, **kw):
        return Broker(
            {A, B, C},
            self.acquire,
            lambda g: g not in self.bad,
            self.released.append,
            lambda g: self.queue,
            now=lambda: self.t,
            spawn=self.spawn,
            log=self.logs.append,
            **kw,
        )


def grant(b, test, f=None):
    t = b.request(test, 3, "esp32c6", "ci")
    r = b.poll(t)
    assert r["state"] == "granted", r
    return r["lease"], r["handle"]


def test_back_to_back_tests_share_one_gang():
    f = Fake()
    b = f.broker()
    la, ga = grant(b, A)
    f.t += 300
    b.give_back(la, ok=True)
    lb, gb = grant(b, B)
    assert ga == gb == "g1" and f.n == 1  # one reservation for both tests
    f.t += 300
    b.give_back(lb, ok=True)
    f.t += gang_broker.LINGER_S
    b.tick()
    assert f.released == ["g1"]  # let go once nobody wants it


def test_not_on_the_share_list_is_not_served():
    with pytest.raises(NotShareable):
        Fake().broker().request("//pi/hitl/harness:mesh_gateway_absent", 3, "esp32c6", "ci")


def test_a_test_that_unwound_with_an_error_gets_its_gang_released():
    f = Fake()
    b = f.broker()
    la, _ = grant(b, A)
    b.give_back(la, ok=False)
    assert f.released == ["g1"]
    _, g = grant(b, B)
    assert g == "g2"  # the next test starts on a fresh reservation


def test_a_retry_never_gets_the_boards_it_failed_on():
    # The test returned "ok" (its verdict failed without an exception), then bazel
    # re-ran it: the broker drops that gang and gets a fresh one.
    f = Fake()
    b = f.broker()
    la, _ = grant(b, A)
    b.give_back(la, ok=True)
    _, g = grant(b, A)
    assert g == "g2" and f.released == ["g1"]


def test_a_board_failing_the_probe_releases_the_gang():
    f = Fake()
    b = f.broker()
    la, _ = grant(b, A)
    f.bad.add("g1")
    b.give_back(la, ok=True)
    assert f.released == ["g1"]


def test_hold_is_bounded():
    f = Fake()
    b = f.broker(hold_max=1200)
    la, _ = grant(b, A)
    f.t += 1250
    b.give_back(la, ok=True)
    assert f.released == ["g1"]
    _, g = grant(b, B)
    assert g == "g2"  # re-queued like any request


def test_yields_when_its_rig_has_other_work_queued():
    f = Fake()
    b = f.broker(yield_after=600, hold_max=3600)
    la, _ = grant(b, A)
    f.queue = True
    f.t += 300  # under yield_after: one more test may still run
    b.give_back(la, ok=True)
    lb, g = grant(b, B)
    assert g == "g1" and f.released == []
    f.t += 400  # held 700 s with work queued on the rig: let it go
    b.give_back(lb, ok=True)
    assert f.released == ["g1"]


def test_parallel_gangs_are_capped():
    f = Fake(inline=False)
    b = f.broker(max_gangs=2)
    ts = [b.request(t, 3, "esp32c6", "ci") for t in (A, B, C)]
    f.run_pending()
    states = [b.poll(t)["state"] for t in ts]
    assert f.n == 2 and states == ["granted", "granted", "waiting"]


def test_acquire_failure_goes_back_to_the_waiter():
    f = Fake()
    f.fail_acquire = True
    b = f.broker()
    r = b.poll(b.request(A, 3, "esp32c6", "ci"))
    assert r["state"] == "error" and "hitl-rig-9" in r["error"]  # the client then reserves itself


def test_a_waiter_that_stopped_polling_is_dropped():
    f = Fake(inline=False)
    b = f.broker()
    b.request(A, 3, "esp32c6", "ci")
    f.t += gang_broker.TICKET_IDLE_S + 1
    b.tick()
    assert b.tickets == {}


def test_a_lease_never_returned_releases_the_gang():
    f = Fake()
    b = f.broker()
    grant(b, A)
    f.t += gang_broker.LEASE_MAX_S + 1
    b.tick()
    assert f.released == ["g1"]


def test_shutdown_releases_everything():
    f = Fake()
    b = f.broker()
    grant(b, A)
    b.shutdown()
    assert f.released == ["g1"]
