"""A rig that goes away under a running test reports a clear ``RigLost``
("rig-lost: ..."), which the CI verdict re-runs without counting it against the
test (pi/hitl/ci/verdict_core.py). A daemon that is only restarting (it re-adopts
running reservations) is NOT a loss. Pure logic: ssh and HTTP are stubbed.
"""

import io
import subprocess
import urllib.error

import hitl_client
import pytest
from hitl_client import GangMember, Reservation, RigLost


class _Proc:
    def __init__(self, returncode):
        self.returncode = returncode


def _res(monkeypatch, ssh_rc, daemon):
    r = Reservation.__new__(Reservation)
    r.id, r.server, r.host, r.user, r.port = (
        "ab12",
        "http://hitl-rig-4:8087",
        "hitl-rig-4",
        "agent",
        2222,
    )
    r._keyfile, r._serial_on = "/dev/null", False
    monkeypatch.setattr(hitl_client.subprocess, "run", lambda *a, **k: _Proc(ssh_rc))
    monkeypatch.setattr(hitl_client, "_get", daemon)
    return r


def _http(code):
    def get(url, timeout=10.0):
        raise urllib.error.HTTPError(url, code, "x", {}, io.BytesIO(b""))

    return get


def test_ssh_failure_with_the_reservation_gone_is_rig_lost(monkeypatch):
    r = _res(monkeypatch, 255, _http(404))
    with pytest.raises(RigLost, match=r"^rig-lost: reservation ab12 on http://hitl-rig-4:8087"):
        r.ssh("true")


def test_ssh_timeout_names_the_host_not_the_script(monkeypatch):
    r = _res(monkeypatch, 0, _http(404))

    def hang(argv, **kw):
        raise subprocess.TimeoutExpired(argv, kw["timeout"])

    monkeypatch.setattr(hitl_client.subprocess, "run", hang)
    for call in (r.ssh, r.ssh_serialized):
        with pytest.raises(subprocess.TimeoutExpired) as e:
            call("echo a long script", timeout=5)
        assert str(e.value) == "Command 'ssh agent@hitl-rig-4' timed out after 5 seconds"


def test_ssh_failure_with_the_reservation_no_longer_active_is_rig_lost(monkeypatch):
    r = _res(monkeypatch, 255, lambda url, timeout=10.0: {"state": "released"})
    with pytest.raises(RigLost):
        r.ssh("true")


@pytest.mark.parametrize(
    "daemon",
    [
        lambda url, timeout=10.0: {"state": "active"},  # re-adopted: a transient ssh error
        _http(503),
        lambda url, timeout=10.0: (_ for _ in ()).throw(urllib.error.URLError("refused")),
    ],
)
def test_a_restarting_or_healthy_daemon_is_not_a_loss(monkeypatch, daemon):
    assert _res(monkeypatch, 255, daemon).ssh("true").returncode == 255


def _member(monkeypatch, state):
    """Board 1 of a gang whose ssh fails, over a daemon that, like the real one, knows
    the reservation by the parent's id only."""

    def daemon(url, timeout=10.0):
        if state and url.endswith("/reservation/ab12"):
            return {"state": state}
        return _http(404)(url)

    parent = _res(monkeypatch, 255, daemon)
    m = GangMember.__new__(GangMember)
    vars(m).update(vars(parent), parent=parent, id="ab12-1", port=2223)
    return m


def test_a_dropped_connection_to_a_gang_member_is_not_a_loss(monkeypatch):
    assert _member(monkeypatch, "active").ssh("true").returncode == 255


@pytest.mark.parametrize("state", [None, "released"])
def test_a_gang_member_whose_reservation_ended_is_rig_lost(monkeypatch, state):
    with pytest.raises(RigLost, match=r"^rig-lost: reservation ab12 on "):
        _member(monkeypatch, state).ssh("true")


def test_a_failing_command_is_never_checked(monkeypatch):
    def boom(url, timeout=10.0):
        raise AssertionError("must not query the daemon for a plain non-zero exit")

    assert _res(monkeypatch, 1, boom).ssh("false").returncode == 1


# The heartbeat notices a held reservation the rig ended (a dev hold released for waiting
# CI by --dev-hold-limit, or a lapsed lease): main's runs and the periodic runs reserve as
# dev (D-787), and the test must read as rig-lost, not fail on the stopped container.
def _held(monkeypatch, daemon, held=True, stopping=False):
    import threading

    r = _res(monkeypatch, 0, daemon)
    r.priority = "dev"
    r._held_id = "ab12" if held else None
    r._hb_stop = threading.Event()
    if stopping:
        r._hb_stop.set()
    return r


def test_heartbeat_reports_a_held_reservation_the_rig_ended(monkeypatch, capsys):
    assert _held(monkeypatch, _http(404))._gone_while_held()
    out = capsys.readouterr().out
    assert out.startswith("rig-lost: reservation ab12 on http://hitl-rig-4:8087")
    assert "class dev" in out


@pytest.mark.parametrize(
    "daemon, held, stopping",
    [
        (lambda url, timeout=10.0: {"state": "active"}, True, False),  # still ours
        (_http(503), True, False),  # restarting: it re-adopts
        (
            lambda url, timeout=10.0: (_ for _ in ()).throw(urllib.error.URLError("refused")),
            True,
            False,
        ),
        (_http(404), False, False),  # still queued: a lost queued slot re-queues itself
        (_http(404), True, True),  # our own release() is under way
    ],
)
def test_heartbeat_says_nothing_otherwise(monkeypatch, capsys, daemon, held, stopping):
    assert not _held(monkeypatch, daemon, held, stopping)._gone_while_held()
    assert "rig-lost" not in capsys.readouterr().out


def test_heartbeat_ignores_a_reservation_that_moved(monkeypatch):
    r = _held(monkeypatch, _http(404))
    r.id = "cd34"  # rebalanced or re-queued under a new id
    assert not r._gone_while_held()
