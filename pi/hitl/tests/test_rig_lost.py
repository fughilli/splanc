"""A rig that goes away under a running test reports a clear ``RigLost``
("rig-lost: ..."), which the CI verdict re-runs without counting it against the
test (pi/hitl/ci/verdict_core.py). A daemon that is only restarting (it re-adopts
running reservations) is NOT a loss. Pure logic: ssh and HTTP are stubbed.
"""

import io
import urllib.error

import hitl_client
import pytest
from hitl_client import Reservation, RigLost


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


def test_a_failing_command_is_never_checked(monkeypatch):
    def boom(url, timeout=10.0):
        raise AssertionError("must not query the daemon for a plain non-zero exit")

    assert _res(monkeypatch, 1, boom).ssh("false").returncode == 1
