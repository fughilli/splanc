"""PR-36 — readiness-aware HITL/CI orchestration with contention control.

The reservation client replaces timing assumptions with readiness signals and
spreads load under contention, so a flaky/contended bench doesn't erode trust:

  * ``Reservation._await_active`` advances only on the daemon's reported STATE —
    it holds while queued and returns the moment the reservation is ``active``,
    wiring the endpoint from the response; a reservation ``released`` before
    activating raises at once (never a silent timing guess); and if it never
    activates it RELEASES the slot before giving up (a stuck queue frees the rig
    instead of the heartbeat pinning it).
  * ``Reservation._pick_server`` is contention-aware: among the pool it prefers a
    host with a FREE matching unit, else one with a matching BUSY unit (to queue
    on), and fails immediately when no reachable unit can satisfy the request — so a
    burst of CI reservations fans out instead of piling onto one rig.

Pure logic: the daemon HTTP + the readiness socket probe are stubbed, no network,
no real sleeps. See hitl_client.py and DESIGN.md "Flow". Commits 7dc83fd8 /
1613f70c / 3e4a68dc built the surrounding parallel-CI orchestration.
"""

import hitl_client
import pytest
from hitl_client import Reservation, ReserveError, _host_of

pytestmark = [pytest.mark.requirements("PR-36"), pytest.mark.usefixtures("clean_hitl_env")]

CAPS = ["flash", "improv", "wss-app"]


def _unit(active=None, caps=CAPS, pin_only=False, type_="esp32c6"):
    return {"active": active, "type": type_, "capabilities": list(caps), "pin_only": pin_only}


# --- _await_active: state-driven, not time-driven ----------------------------


def _mk_res(server="http://hitl-rig-1:8087", rid="res-1"):
    r = Reservation(server=server)
    r.id = rid
    return r


def test_await_active_returns_only_once_the_daemon_reports_active(monkeypatch):
    polls = [
        {"state": "queued", "position": 2},
        {"state": "queued", "position": 0},
        {
            "state": "active",
            "endpoint": {"host": "ignored.local", "port": 2222, "user": "agent"},
            "unit": "c6-abcdef",
        },
    ]
    seen = []

    def fake_get(url, timeout=10.0):
        assert url == "http://hitl-rig-1:8087/reservation/res-1"
        seen.append(url)
        return polls.pop(0)

    sleeps = []
    monkeypatch.setattr(hitl_client, "_get", fake_get)
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: sleeps.append(s))

    r = _mk_res()
    r._await_active(timeout=100.0)

    # It consumed BOTH queued polls before activating (readiness, not a timer)...
    assert len(seen) == 3 and polls == []
    assert sleeps == [2, 2]  # one inter-poll wait per queued observation, none after active
    # ...and wired the endpoint from the ACTIVE response (so these are proof it
    # didn't return early on a queued poll, where they'd be None).
    assert r.port == 2222 and r.user == "agent" and r._unit == "c6-abcdef"
    # The ssh host is the pool address we reached the daemon at, not the endpoint's
    # (possibly-unresolvable) advertised host.
    assert r.host == _host_of("http://hitl-rig-1:8087") == "hitl-rig-1"
    assert r.endpoint == "agent@hitl-rig-1:2222"


def test_await_active_raises_when_released_before_activating(monkeypatch):
    polls = [
        {"state": "queued", "position": 1},
        {"state": "released", "message": "preempted"},
    ]
    monkeypatch.setattr(hitl_client, "_get", lambda url, timeout=10.0: polls.pop(0))
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)

    r = _mk_res()
    with pytest.raises(ReserveError) as e:
        r._await_active(timeout=100.0)
    assert "released before activating" in str(e.value)
    assert r.port is None  # never wired an endpoint


def test_await_active_releases_the_slot_if_it_never_activates(monkeypatch):
    # A reservation that never activates must be RELEASED (not left held by the
    # heartbeat) so a stuck queue frees the rig for the next waiter.
    monkeypatch.setattr(hitl_client, "_get", lambda url, timeout=10.0: {"state": "queued"})
    posts = []
    monkeypatch.setattr(hitl_client, "_post", lambda url, *a, **k: posts.append(url) or {})

    r = _mk_res()
    with pytest.raises(ReserveError) as e:
        r._await_active(timeout=0.0)  # deadline already passed -> straight to release+raise
    assert "reservation res-1 did not activate" in str(e.value)
    assert any(u.endswith("/reservation/res-1/release") for u in posts)


# --- _pick_server: contention-aware spread -----------------------------------


def _pool_get(mapping):
    """A fake _get that serves a per-host /status from {base_url: status_dict};
    an unknown host raises (unreachable)."""

    def fake(url, timeout=10.0):
        base = url[: -len("/status")] if url.endswith("/status") else url
        if base not in mapping:
            raise OSError("unreachable")
        return mapping[base]

    return fake


def _set_pool(monkeypatch, hosts):
    # The other selection knobs (HITL_SKU, HITL_EXCLUDE_HOSTS, HITL_TAG, ...) are
    # already cleared by the module's clean_hitl_env fixture (conftest.py).
    monkeypatch.setenv("HITL_HOSTS", hosts)


def test_pick_prefers_a_host_with_a_free_matching_unit(monkeypatch):
    _set_pool(monkeypatch, "h1 h2 h3")
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {
                    "units": [_unit(active="busy")]
                },  # matching but BUSY -> queueable
                "http://h2:8087": {"units": [_unit()]},  # FREE matching -> wins
                "http://h3:8087": {"units": [_unit(caps=["led-strip"])]},  # reachable, non-matching
            }
        ),
    )
    r = Reservation(require_caps=CAPS)
    assert r._pick_server() == "http://h2:8087"


def test_pick_queues_on_a_matching_busy_host_over_a_blind_fallback(monkeypatch):
    _set_pool(monkeypatch, "h1 h2")
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {"units": [_unit(caps=["led-strip"])]},  # reachable, non-matching
                "http://h2:8087": {
                    "units": [_unit(active="busy")]
                },  # matching but busy -> queue here
            }
        ),
    )
    r = Reservation(require_caps=CAPS)
    assert r._pick_server() == "http://h2:8087"


def test_pick_errors_when_no_host_is_reachable(monkeypatch):
    _set_pool(monkeypatch, "h1 h2")
    monkeypatch.setattr(hitl_client, "_get", _pool_get({}))  # every /status raises
    sleeps = []
    monkeypatch.setattr(hitl_client.time, "sleep", sleeps.append)
    r = Reservation(require_caps=CAPS)
    with pytest.raises(ReserveError) as e:
        r._pick_server()
    assert "no reachable host" in str(e.value)
    # ...after riding out a possible restart for the bounded window, not at once.
    assert 0 < sum(sleeps) <= hitl_client.RESTART_WINDOW_S


def test_pick_rejects_c6_analyzer_request_when_only_pi_has_tap(monkeypatch):
    _set_pool(monkeypatch, "h1")
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {
                    "units": [
                        _unit(caps=CAPS),
                        _unit(
                            type_="led-mapper-pi", caps=["logic-analyzer-led-strip"], pin_only=True
                        ),
                    ]
                }
            }
        ),
    )
    with pytest.raises(ReserveError, match="logic-analyzer-led-strip"):
        Reservation(sku="esp32c6", require="analyzer")._pick_server()


def test_explicit_server_cannot_queue_an_impossible_request(monkeypatch):
    monkeypatch.setattr(hitl_client, "_get", _pool_get({"http://h1:8087": {"units": [_unit()]}}))
    with pytest.raises(ReserveError, match="no reachable host with a matching unit"):
        Reservation(server="http://h1:8087", require="analyzer")._pick_server()


def test_pick_honors_device_pin_even_when_another_host_has_more_free_units(monkeypatch):
    _set_pool(monkeypatch, "h1 h2")
    pinned = {**_unit(pin_only=True), "name": "my-device"}
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {"units": [_unit(), _unit()]},
                "http://h2:8087": {"units": [pinned]},
            }
        ),
    )
    assert Reservation(device="my-device")._pick_server() == "http://h2:8087"


def test_serial_noise_does_not_destroy_captured_diagnostics(monkeypatch):
    import subprocess
    import sys

    real_run = subprocess.run
    monkeypatch.setattr(
        hitl_client.subprocess,
        "run",
        lambda argv, **kw: real_run(
            [
                sys.executable,
                "-c",
                "import sys;sys.stdout.buffer.write(b'noise\\xc0\\n[ble] advertising')",
            ],
            **kw,
        ),
    )
    r = _mk_res()
    r.host, r.port, r.user, r._keyfile = "h1", 2222, "agent", "unused"
    result = r.ssh("hitl-monitor", capture=True)
    assert "[ble] advertising" in result.stdout
    assert "\ufffd" in result.stdout


# --- cordoned hosts + daemon-restart re-queue --------------------------------


def test_pick_skips_a_cordoned_host_even_though_its_units_look_free(monkeypatch):
    # A cordoned (draining) host reports every unit idle; it must not attract new
    # reservations over a host that can actually activate them.
    _set_pool(monkeypatch, "h1 h2")
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {"cordoned": True, "units": [_unit(), _unit()]},
                "http://h2:8087": {"units": [_unit(active="busy")]},  # busy, but live
            }
        ),
    )
    assert Reservation(require_caps=CAPS)._pick_server() == "http://h2:8087"


def test_pick_falls_back_to_a_cordoned_host_when_it_is_the_only_match(monkeypatch):
    _set_pool(monkeypatch, "h1 h2")
    monkeypatch.setattr(
        hitl_client,
        "_get",
        _pool_get(
            {
                "http://h1:8087": {"cordoned": True, "units": [_unit()]},
                "http://h2:8087": {"units": [_unit(caps=["led-strip"])]},  # non-matching
            }
        ),
    )
    assert Reservation(require_caps=CAPS)._pick_server() == "http://h1:8087"


def _http_404(url):
    import io
    import urllib.error

    return urllib.error.HTTPError(url, 404, "nf", {}, io.BytesIO(b'{"error":"not found"}'))


def test_await_active_requeues_when_the_daemon_forgets_a_queued_reservation(monkeypatch):
    # A daemon restart (redeploy) drops its in-memory queue: the waiter's GET 404s.
    # It must re-reserve on the same host and keep waiting, not fail the attempt.
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    state = {"res-1": ["queued", "gone"], "res-2": ["queued", "active"]}

    def fake_get(url, timeout=10.0):
        rid = url.rsplit("/", 1)[1]
        s = state[rid].pop(0) if len(state[rid]) > 1 else state[rid][0]
        if s == "gone":
            raise _http_404(url)
        if s == "active":
            return {"state": "active", "endpoint": {"port": 2222, "user": "agent"}, "unit": "c6-a"}
        return {"state": "queued", "position": 3}

    posts = []

    def fake_post(url, body=None, timeout=15.0):
        posts.append((url, body))
        return {"id": "res-2", "state": "queued"}

    monkeypatch.setattr(hitl_client, "_get", fake_get)
    monkeypatch.setattr(hitl_client, "_post", fake_post)
    r = _mk_res()
    r._reserve_body = {"owner": "o", "ssh_public_key": "k", "unit_type": "esp32c6"}
    r._await_active(timeout=100.0)
    assert r.id == "res-2" and r._unit == "c6-a"
    assert posts == [("http://hitl-rig-1:8087/reserve", r._reserve_body)]


def test_await_active_requeue_is_bounded(monkeypatch):
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)

    def always_404(url, timeout=10.0):
        raise _http_404(url)

    n = iter(range(100))
    monkeypatch.setattr(hitl_client, "_get", always_404)
    monkeypatch.setattr(hitl_client, "_post", lambda *a, **k: {"id": f"res-x{next(n)}"})
    r = _mk_res()
    r._reserve_body = {"owner": "o", "ssh_public_key": "k"}
    import urllib.error

    with pytest.raises(urllib.error.HTTPError):
        r._await_active(timeout=100.0)
    assert r.id == f"res-x{hitl_client._MAX_REQUEUES - 1}"


# --- a booking released on purpose is not booked again ---------------------------

METRICS = """# HELP hitl_reservations_total Reservations enqueued since start.
# TYPE hitl_reservations_total counter
hitl_reservations_total{host="r",workspace="w"} %d
hitl_reservation_abandoned_total{caps_class="c6",prio_class="dev"} %d
hitl_reservation_abandoned_total{caps_class="c6",prio_class="pr-ci"} 8
hitl_releases_total{host="r",workspace="w"} 80
"""


def test_queue_counters_sum_all_classes():
    assert hitl_client.queue_counters(METRICS % (115, 3)) == (115, 11)
    assert hitl_client.queue_counters('hitl_reservations_total{host="r"} 2\n') == (2, 0)
    assert hitl_client.queue_counters("up 1\n") is None


@pytest.mark.parametrize(
    "before, now, beat, released",
    [
        ((115, 11), (120, 12), 20, True),  # same daemon, one more left the queue
        ((115, 11), (120, 11), 20, False),  # nobody was released: it lost ours
        ((115, 11), (3, 0), 20, False),  # restarted
        ((2, 0), (40, 0), 20, False),  # restarted, and busy again already
        ((115, 11), (120, 12), 700, False),  # our lease ran out
        (None, (120, 12), 20, False),  # a daemon without the counters
        ((115, 11), None, 20, False),
    ],
)
def test_was_released(before, now, beat, released):
    assert hitl_client.was_released(before, now, beat) is released


@pytest.mark.parametrize("released", [True, False])
def test_await_active_stops_when_its_booking_was_released(monkeypatch, released):
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    counters = iter([(115, 11), (120, 12) if released else (1, 0), (2, 0)])
    monkeypatch.setattr(hitl_client, "_read_counters", lambda server: next(counters))
    active = {"state": "active", "endpoint": {"port": 2222, "user": "agent"}, "unit": "c6-a"}
    polls = iter([{"state": "queued", "position": 3}, None, active])

    def fake_get(url, timeout=10.0):
        view = next(polls)
        if view is None:
            raise _http_404(url)
        return view

    posts = []
    monkeypatch.setattr(hitl_client, "_get", fake_get)
    monkeypatch.setattr(
        hitl_client, "_post", lambda url, body=None, timeout=15.0: posts.append(url) or {"id": "n"}
    )
    r = _mk_res()
    r._reserve_body = {"owner": "o", "ssh_public_key": "k"}
    if released:
        with pytest.raises(ReserveError, match="released before activating: res-1 was withdrawn"):
            r._await_active(timeout=100.0)
        assert posts == []  # not booked again
    else:
        r._await_active(timeout=100.0)
        assert r.id == "n" and posts == ["http://hitl-rig-1:8087/reserve"]
