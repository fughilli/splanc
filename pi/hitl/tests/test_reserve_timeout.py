"""POST /reserve waits long enough for a slow rig, and never books twice.

A rig with a free unit starts the containers before it answers /reserve (one after
another for a gang). On a rig whose CPU is held back that took up to ~20 s, past the
client's old 15 s limit: the client gave up and the booking ran with nobody holding it
until its lease ran out (rig-5, 12-30). The answer now gets RESERVE_READ_TIMEOUT_S
(60 s); reaching the rig keeps CONNECT_TIMEOUT_S (15 s), so a rig that is down still
fails fast.

The rig is faked at the socket: it counts the bookings it takes and "answers" after a
delay in logical seconds, timing out whenever that delay is longer than the limit the
client set on the socket. No network, no real waiting.
"""

import io
import socket
import urllib.error

import hitl_client
import pytest
from hitl_client import Reservation, ReserveError, ReserveTimeout

pytestmark = [pytest.mark.requirements("PR-36"), pytest.mark.usefixtures("clean_hitl_env")]

SERVER = "http://hitl-rig-5:8087"
NEVER = float("inf")


class FakeRig:
    """The rig as seen through a socket. `delay` is how long (logical s) it takes to
    answer a POST /reserve; `connect` is None (reachable), "refused" or "unreachable"."""

    def __init__(self, delay=0.0, connect=None):
        self.delay, self.connect = delay, connect
        self.bookings = 0  # POST /reserve requests the rig received (each one books)
        self.connect_timeouts = []  # the limit the client gave for reaching the rig
        self.read_timeouts = []  # the limit the client set for the answer

    def create_connection(self, address, timeout=None, *args, **kw):
        self.connect_timeouts.append(timeout)
        if self.connect == "refused":
            raise ConnectionRefusedError(111, "Connection refused")
        if self.connect == "unreachable":
            raise TimeoutError("timed out")  # after `timeout` s, logically
        return _FakeSock(self)


class _FakeSock:
    def __init__(self, rig):
        self.rig, self.timeout, self.sent = rig, None, b""

    def settimeout(self, t):
        self.timeout = t
        self.rig.read_timeouts.append(t)

    def gettimeout(self):
        return self.timeout

    def setsockopt(self, *a):
        pass

    def sendall(self, data):
        if not self.sent and data.startswith(b"POST /reserve "):
            self.rig.bookings += 1
        self.sent += data

    def makefile(self, mode="rb", *a, **kw):
        body = b'{"id":"r-1","state":"active","size":3}'
        head = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
        raw = head + b"Content-Length: %d\r\n\r\n" % len(body) + body
        return _FakeAnswer(self, raw)

    def close(self):
        pass


class _FakeAnswer(io.BytesIO):
    """The answer stream: its first read takes the rig's delay (logical s)."""

    def __init__(self, sock, raw):
        super().__init__(raw)
        self.sock, self.waited = sock, False

    def _wait(self):
        if not self.waited:
            self.waited = True
            if self.sock.rig.delay > (self.sock.timeout or NEVER):
                raise socket.timeout("timed out")

    def readline(self, *a):
        self._wait()
        return super().readline(*a)

    def read(self, *a):
        self._wait()
        return super().read(*a)

    def readinto(self, b):
        self._wait()
        return super().readinto(b)


@pytest.fixture
def rig(monkeypatch):
    r = FakeRig()
    monkeypatch.setattr(hitl_client, "_create_connection", r.create_connection)

    def no_network(*a, **k):
        raise AssertionError("the test reached for the real network")

    monkeypatch.setattr(socket, "create_connection", no_network)
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)
    return r


def _reserve(rig):
    return hitl_client._post(f"{SERVER}/reserve", {"owner": "t"})


def test_limits_are_60s_for_the_answer_and_15s_to_reach_the_rig(rig):
    _reserve(rig)
    assert rig.connect_timeouts == [15.0]
    assert rig.read_timeouts == [60.0]


@pytest.mark.parametrize("delay", [20.0, 45.0])
def test_a_slow_answer_succeeds_with_one_booking(rig, delay):
    rig.delay = delay
    assert _reserve(rig)["id"] == "r-1"
    assert rig.bookings == 1


@pytest.mark.parametrize("delay", [60.5, NEVER])
def test_no_answer_in_time_raises_without_a_second_booking(rig, delay):
    rig.delay = delay
    with pytest.raises(ReserveTimeout, match="no answer within 60s"):
        _reserve(rig)
    assert rig.bookings == 1


def test_the_booking_step_does_not_book_again_after_a_timeout(rig):
    """acquire's booking step (daemon_call + the unknown-unit retry) must not take a
    lost answer for a restarting rig and book a second time."""
    rig.delay = NEVER
    r = Reservation(server=SERVER)
    with pytest.raises(ReserveTimeout):
        r._post_reserve(SERVER, {"owner": "t"})
    assert rig.bookings == 1


def test_an_unreachable_rig_fails_at_the_short_limit_without_booking(rig):
    rig.connect = "unreachable"
    with pytest.raises(urllib.error.URLError) as e:
        _reserve(rig)
    assert not isinstance(e.value, ReserveError)  # not taken for a lost answer
    assert rig.connect_timeouts == [15.0]
    assert rig.bookings == 0
    assert not hitl_client.daemon_restarting(e.value)  # so acquire fails at once


def test_a_refused_rig_is_unchanged(rig):
    rig.connect = "refused"
    with pytest.raises(urllib.error.URLError) as e:
        _reserve(rig)
    assert rig.bookings == 0
    assert hitl_client.daemon_restarting(e.value)  # ridden out as a restart, as before


def test_other_requests_keep_one_short_limit(monkeypatch):
    seen = {}

    def fake_urlopen(req, timeout=None):
        seen["timeout"] = timeout
        raise urllib.error.URLError(socket.timeout("timed out"))

    monkeypatch.setattr(hitl_client.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(urllib.error.URLError):
        hitl_client._post(f"{SERVER}/reservation/r-1/heartbeat")
    assert seen["timeout"] == 15.0
