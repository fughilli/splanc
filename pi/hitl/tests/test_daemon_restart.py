"""Clients ride out a restarting hitl-reserved (no hardware).

Regression for train 1221-145 (2026-12-21): a redeploy of hitl-rig-2 refused
connections for ~75 s and then listed no units for ~4 s. mesh_lone_gateway's gang
pick failed in 7 s (3/3 attempts) and led_capture/wifi_cadence found "no matching
unit"; the train went RED and was bisected as if a PR had broken it. Every client
path now waits a restart out (bounded by RESTART_WINDOW_S of sleeping), and what is
left after the window is graded a rig failure (re-run), never a test FAIL."""

import io
import urllib.error

import hitl_client
import mesh_gang
import pytest
from hitl_client import Reservation, ReserveError, daemon_call, daemon_restarting

REFUSED = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))


def _unit(name):
    return {
        "name": name,
        "type": "esp32c6",
        "capabilities": ["flash", "improv", "wss-app", "ap"],
        "active": None,
    }


def _status(*names):
    return {"units": [_unit(n) for n in names], "queue_length": 0, "wifi": {"ap": True}}


class Rig:
    """A fake daemon: refuses `down` requests, then answers `empty` times with no
    units (discovery not run yet), then answers with its units."""

    def __init__(self, names, down=0, empty=0):
        self.names, self.down, self.empty = names, down, empty

    def status(self):
        if self.down > 0:
            self.down -= 1
            raise REFUSED
        if self.empty > 0:
            self.empty -= 1
            return _status()
        return _status(*self.names)


@pytest.fixture
def pool(monkeypatch):
    rigs = {}
    sleeps = []

    def install(**kw):
        rigs.update(kw)
        monkeypatch.setenv("HITL_HOSTS", " ".join(kw))

    def fake_get(url, timeout=10.0):
        for h, rig in rigs.items():
            if url == f"http://{h}:8087/status":
                return rig.status()
        raise OSError(f"unreachable {url}")

    monkeypatch.setattr(hitl_client, "_get", fake_get)
    monkeypatch.setattr(mesh_gang, "_get", fake_get)
    monkeypatch.setattr(hitl_client.time, "sleep", sleeps.append)
    install.sleeps = sleeps
    return install


# --- daemon_call -----------------------------------------------------------------


def test_daemon_call_rides_out_refused_connections(monkeypatch):
    sleeps = []
    monkeypatch.setattr(hitl_client.time, "sleep", sleeps.append)
    calls = iter([REFUSED, REFUSED, ConnectionResetError(), {"ok": 1}])

    def fn():
        r = next(calls)
        if isinstance(r, BaseException):
            raise r
        return r

    assert daemon_call(fn) == {"ok": 1}
    assert sleeps == [2.0, 4.0, 8.0]


def test_daemon_call_gives_up_after_the_window(monkeypatch):
    sleeps = []
    monkeypatch.setattr(hitl_client.time, "sleep", sleeps.append)

    def fn():
        raise REFUSED

    with pytest.raises(urllib.error.URLError):
        daemon_call(fn, window=60)
    assert sum(sleeps) <= 60 and sum(sleeps) > 30


def test_a_real_answer_is_not_retried(monkeypatch):
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: pytest.fail("slept"))
    bad = urllib.error.HTTPError("u", 400, "bad", {}, io.BytesIO(b""))
    with pytest.raises(urllib.error.HTTPError):
        daemon_call(lambda: (_ for _ in ()).throw(bad))


def test_restart_classification():
    assert daemon_restarting(REFUSED)
    assert daemon_restarting(ConnectionResetError())
    assert daemon_restarting(urllib.error.HTTPError("u", 502, "bad gateway", {}, None))
    assert daemon_restarting(ReserveError("http://r:8087/reserve: 503 starting"))
    assert not daemon_restarting(ReserveError("http://r:8087/reserve: 400 unknown unit"))
    assert not daemon_restarting(urllib.error.URLError(TimeoutError("timed out")))
    assert not daemon_restarting(ValueError("x"))


# --- host pick --------------------------------------------------------------------


def test_pick_waits_for_the_only_matching_rig_to_come_back(pool):
    # rig-2 holds the only C6s; it refuses 6 surveys (105 s of backoff, past the old
    # 3 retries / 30 s; the real redeploy gap was 74 s).
    pool(**{"hitl-rig-2": Rig(["c6-a"], down=6)})
    assert Reservation(sku="esp32c6")._pick_server() == "http://hitl-rig-2:8087"
    assert len(pool.sleeps) == 6 and sum(pool.sleeps) == 105


def test_pick_waits_out_a_daemon_that_lists_no_units_yet(pool):
    pool(**{"hitl-rig-2": Rig(["c6-a"], empty=2)})
    assert Reservation(sku="esp32c6")._pick_server() == "http://hitl-rig-2:8087"
    assert len(pool.sleeps) == 2


def test_reserve_retries_unknown_unit_while_the_daemon_discovers(pool, monkeypatch):
    pool(**{"hitl-rig-2": Rig(["c6-a"])})
    answers = iter(
        [
            ReserveError('http://hitl-rig-2:8087/reserve: 400 unknown unit "c6-a"; host has []'),
            {"id": "r1"},
        ]
    )

    def post(url, body=None, timeout=15.0):
        a = next(answers)
        if isinstance(a, BaseException):
            raise a
        return a

    monkeypatch.setattr(hitl_client, "_post", post)
    r = Reservation(device="c6-a")
    assert r._post_reserve("http://hitl-rig-2:8087", {}) == {"id": "r1"}
    assert r._reserve_base == "http://hitl-rig-2:8087"


def test_reserve_unknown_unit_that_never_appears_still_fails(pool, monkeypatch):
    pool(**{"hitl-rig-2": Rig(["c6-a"])})

    def post(url, body=None, timeout=15.0):
        raise ReserveError("http://hitl-rig-2:8087/reserve: 400 unknown unit")

    monkeypatch.setattr(hitl_client, "_post", post)
    # After one wait it re-picks; the rig answers without that unit: a rig failure.
    with pytest.raises(ReserveError, match="unknown unit|no reachable host with a matching unit"):
        Reservation(device="c6-zz")._post_reserve("http://hitl-rig-2:8087", {})
    assert sum(pool.sleeps) <= hitl_client.RESTART_WINDOW_S


# --- mesh gang pick (mesh_lone_gateway's path) ----------------------------------


def test_gang_pick_of_named_units_rides_out_a_restart(pool, monkeypatch):
    monkeypatch.setattr(mesh_gang.time, "sleep", pool.sleeps.append)
    pool(
        **{
            "hitl-rig-1": Rig(["c6-x"]),
            "hitl-rig-2": Rig(["c6-003f08", "c6-fa0324"], down=3, empty=1),
        }
    )
    assert mesh_gang._pick(2, None, "esp32c6", ["c6-003f08", "c6-fa0324"]) == (
        "http://hitl-rig-2:8087",
        False,  # this daemon lists no "shape" feature: the gather protocol
    )
    assert len(pool.sleeps) == 4


def test_gang_pick_gives_up_as_a_rig_failure(pool, monkeypatch):
    monkeypatch.setattr(mesh_gang.time, "sleep", pool.sleeps.append)
    pool(**{"hitl-rig-2": Rig(["c6-003f08"], down=10**6)})
    with pytest.raises(ReserveError, match="no reachable rig holds all of") as e:
        mesh_gang._pick(1, None, "esp32c6", ["c6-003f08"])
    assert sum(pool.sleeps) <= hitl_client.RESTART_WINDOW_S
    from verdict_core import classify_attempt

    assert classify_attempt(f"Traceback ...\nhitl_client.ReserveError: {e.value}\n")[0] == "rig"


def test_gang_pick_of_an_absent_unit_on_healthy_rigs_fails_at_once(pool, monkeypatch):
    monkeypatch.setattr(mesh_gang.time, "sleep", lambda s: pytest.fail("slept"))
    pool(**{"hitl-rig-1": Rig(["c6-x"])})
    with pytest.raises(ReserveError, match="no reachable rig holds all of"):
        mesh_gang._pick(1, None, "esp32c6", ["c6-gone"])
