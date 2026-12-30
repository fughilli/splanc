"""Cross-rig routing: capacity-aware host pick + work stealing (no hardware).

Regression for 2026-11-23: rig-2 had 5 C6s under a concurrency cap of 4, so one
unit always looked free; every reservation picked rig-2 whenever rig-1 was full,
and stayed queued there (103 deep) while 3 of rig-1's C6s idled. The pick must
count only units the daemon would ADMIT (host + per-class caps), weigh the queue
already waiting there, spread a burst in proportion to free room, and a queued
waiter must move when another rig can start it at once."""

import collections

import hitl_client
import pytest
from hitl_client import Reservation, host_slot

CAPS = ["flash", "improv", "wss-app"]


def _unit(name, active=False, type_="esp32c6", pin_only=False):
    return {
        "name": name,
        "type": type_,
        "capabilities": CAPS,
        "pin_only": pin_only,
        "active": {"id": "x", "unit_type": type_} if active else None,
    }


def _status(n_units, n_active, host_cap=0, class_cap=None, queued=0, extra=None):
    st = {
        "units": [_unit(f"c6-{i}", active=i < n_active) for i in range(n_units)] + (extra or []),
        "queue_length": queued,
        "queue_by_class": {"pr-ci": queued},
        "max_concurrent": host_cap,
        "max_concurrent_per_class": class_cap or {},
    }
    return st


def _queue(queued, cls="pr-ci", type_="esp32c6"):
    return {
        "classes": [
            {"class": c, "queued": queued if c == cls else 0}
            for c in ("merge-queue", "pr-ci", "dev")
        ],
        "types": [{"type": type_, "queued": queued}],
    }


def _matches(u):
    return u.get("type") == "esp32c6"


# --- host_slot: the pure rating -------------------------------------------------


def test_free_unit_behind_the_class_cap_is_not_admittable():
    # rig-2 on 2026-11-23: 5 C6s, 4 active, cap 4 -> nothing can start there.
    s = host_slot("r2", _status(5, 4, host_cap=4, class_cap={"esp32c6": 4}), None, _matches)
    assert s.admit == 0
    assert s.capacity == 4


def test_host_cap_bounds_admission_across_classes():
    pi = [_unit("pi-1", active=True, type_="led-mapper-pi", pin_only=True)]
    st = _status(4, 2, host_cap=3, class_cap={"esp32c6": 4}, extra=pi)
    assert host_slot("r1", st, None, _matches).admit == 0  # 2 C6 + 1 Pi = host cap 3


def test_uncapped_host_counts_every_free_unit():
    s = host_slot("r1", _status(4, 1), None, _matches)
    assert (s.admit, s.capacity) == (3, 4)


def test_queue_ahead_eats_the_room():
    s = host_slot("r1", _status(4, 1, queued=5), _queue(5), _matches)
    assert s.room == 3 - 5


def test_a_higher_class_does_not_count_lower_class_waiters_as_ahead():
    q = _queue(40, cls="pr-ci")
    s = host_slot("r2", _status(5, 5, queued=40), q, _matches, priority="merge-queue")
    assert s.ahead == 0
    assert host_slot("r2", _status(5, 5, queued=40), q, _matches, priority="pr-ci").ahead == 40


def test_without_queue_summary_falls_back_to_queue_length():
    assert host_slot("r1", _status(4, 4, queued=7), None, _matches).ahead == 7


# --- _pick_server ---------------------------------------------------------------


def _fake_pool(monkeypatch, statuses, queues=None):
    queues = queues or {}
    monkeypatch.setenv("HITL_HOSTS", " ".join(h for h in statuses))

    def fake_get(url, timeout=10.0):
        for h, st in statuses.items():
            base = f"http://{h}:8087"
            if url == base + "/status":
                return st
            if url == base + "/queue":
                if h not in queues:
                    raise OSError("no /queue")
                return queues[h]
        raise OSError(f"unreachable {url}")

    monkeypatch.setattr(hitl_client, "_get", fake_get)


def test_capped_phantom_free_unit_no_longer_attracts_reservations(monkeypatch):
    # rig-1 full with 2 queued; rig-2 at its cap with ONE idle-but-capped C6 and 100
    # queued. Old code: rig-2 "has a free unit" -> always rig-2. Now: rig-1 (shorter wait).
    _fake_pool(
        monkeypatch,
        {
            "hitl-rig-1": _status(4, 4, host_cap=6, class_cap={"esp32c6": 4}, queued=2),
            "hitl-rig-2": _status(5, 4, host_cap=4, class_cap={"esp32c6": 4}, queued=100),
        },
        {"hitl-rig-1": _queue(2), "hitl-rig-2": _queue(100)},
    )
    picks = collections.Counter(Reservation(sku="esp32c6")._pick_server() for _ in range(50))
    assert picks == {"http://hitl-rig-1:8087": 50}


def test_burst_spreads_in_proportion_to_free_room(monkeypatch):
    _fake_pool(
        monkeypatch,
        {"hitl-rig-1": _status(4, 0), "hitl-rig-2": _status(5, 1)},  # room 4 vs 4
    )
    hitl_client.random.seed(1)
    picks = collections.Counter(Reservation(sku="esp32c6")._pick_server() for _ in range(400))
    assert 140 < picks["http://hitl-rig-1:8087"] < 260  # ~50/50, never all on one rig


def test_full_fleet_queues_where_the_wait_per_unit_is_shortest(monkeypatch):
    _fake_pool(
        monkeypatch,
        {
            "hitl-rig-1": _status(4, 4, queued=8),  # 9/4 per unit
            "hitl-rig-2": _status(5, 5, queued=8),  # 9/5 per unit -> shorter
        },
        {"hitl-rig-1": _queue(8), "hitl-rig-2": _queue(8)},
    )
    assert Reservation(sku="esp32c6")._pick_server() == "http://hitl-rig-2:8087"


def _flaky_pool(monkeypatch, statuses, drops):
    """Like _fake_pool, but `drops[host]` /status reads time out first (#770's CI run:
    the only rig with a led-mapper-pi unit didn't answer the runner's first survey)."""
    _fake_pool(monkeypatch, statuses)
    inner = hitl_client._get
    left = dict(drops)

    def get(url, timeout=10.0):
        for h in left:
            if url == f"http://{h}:8087/status" and left[h] > 0:
                left[h] -= 1
                raise TimeoutError("timed out")
        return inner(url, timeout)

    sleeps = []
    monkeypatch.setattr(hitl_client, "_get", get)
    monkeypatch.setattr(hitl_client.time, "sleep", sleeps.append)
    return sleeps


def test_an_unanswered_status_is_surveyed_again_before_no_matching_unit(monkeypatch):
    # Only rig-1 has a matching unit; its first /status times out.
    sleeps = _flaky_pool(
        monkeypatch,
        {"hitl-rig-1": _status(4, 0), "hitl-rig-2": _status(0, 0)},
        {"hitl-rig-1": 1},
    )
    assert Reservation(sku="esp32c6")._pick_server() == "http://hitl-rig-1:8087"
    assert sleeps == [hitl_client.SURVEY_RETRY_S]


def test_a_rig_that_stays_unreachable_still_fails_after_the_restart_window(monkeypatch):
    sleeps = _flaky_pool(
        monkeypatch,
        {"hitl-rig-1": _status(4, 0), "hitl-rig-2": _status(0, 0)},
        {"hitl-rig-1": 999},
    )
    r = Reservation(sku="esp32c6")
    with pytest.raises(hitl_client.ReserveError, match="hitl-rig-1:8087: timed out"):
        r._pick_server()
    # Rode out a restart window (bounded), not just the old 3 quick retries.
    assert len(sleeps) > hitl_client.SURVEY_RETRIES
    assert hitl_client.RESTART_WINDOW_S - 30 < sum(sleeps) <= hitl_client.RESTART_WINDOW_S


def test_a_host_that_answered_with_a_match_is_picked_without_waiting(monkeypatch):
    sleeps = _flaky_pool(
        monkeypatch,
        {"hitl-rig-1": _status(4, 0), "hitl-rig-2": _status(5, 0)},
        {"hitl-rig-1": 99},
    )
    assert Reservation(sku="esp32c6")._pick_server() == "http://hitl-rig-2:8087"
    assert sleeps == []


# --- work stealing while queued -------------------------------------------------


class _Daemons:
    """Two fake daemons: rig-2 keeps us queued; rig-1 can (or can't) start us."""

    def __init__(self, rig1_starts=True):
        self.rig1_starts = rig1_starts
        self.posts = []
        self.statuses = {
            "hitl-rig-1": _status(4, 2, host_cap=6, class_cap={"esp32c6": 4}),
            "hitl-rig-2": _status(5, 4, host_cap=4, class_cap={"esp32c6": 4}, queued=100),
        }

    def get(self, url, timeout=10.0):
        for h, st in self.statuses.items():
            if url == f"http://{h}:8087/status":
                return st
            if url == f"http://{h}:8087/queue":
                return _queue(st["queue_length"])
        if url == "http://hitl-rig-2:8087/reservation/old":
            return {"state": "queued", "position": 50, "priority": "pr-ci"}
        if url == "http://hitl-rig-1:8087/reservation/new":
            if self.rig1_starts:
                return {
                    "state": "active",
                    "unit": "c6-2",
                    "endpoint": {"port": 2224, "user": "agent"},
                }
            return {"state": "queued", "position": 0, "priority": "pr-ci"}
        raise AssertionError(url)

    def post(self, url, body=None, timeout=15.0):
        self.posts.append(url)
        if url == "http://hitl-rig-1:8087/reserve":
            return {"id": "new", "state": "active" if self.rig1_starts else "queued"}
        return {}


@pytest.fixture
def clock(monkeypatch):
    t = [1000.0]
    monkeypatch.setattr(hitl_client.time, "time", lambda: t[0])
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: t.__setitem__(0, t[0] + s))
    monkeypatch.setattr(hitl_client, "_wait_port", lambda *a, **k: True)
    return t


def _queued_on_rig2(monkeypatch, d):
    monkeypatch.setenv("HITL_HOSTS", "hitl-rig-1 hitl-rig-2")
    monkeypatch.setattr(hitl_client, "_get", d.get)
    monkeypatch.setattr(hitl_client, "_post", d.post)
    r = Reservation(sku="esp32c6")
    r.server, r.id = "http://hitl-rig-2:8087", "old"
    r._reserve_body = {"owner": "t", "unit_type": "esp32c6"}
    return r


def test_queued_waiter_moves_to_a_rig_that_can_start_it(monkeypatch, clock):
    d = _Daemons(rig1_starts=True)
    r = _queued_on_rig2(monkeypatch, d)
    r._await_active(timeout=600)
    assert (r.server, r.id, r._unit) == ("http://hitl-rig-1:8087", "new", "c6-2")
    assert "http://hitl-rig-2:8087/reservation/old/release" in d.posts  # gave up the old slot
    assert clock[0] - 1000.0 < 60  # within ~one rebalance interval


def test_lost_race_keeps_the_original_place(monkeypatch, clock):
    d = _Daemons(rig1_starts=False)
    r = _queued_on_rig2(monkeypatch, d)
    with pytest.raises(hitl_client.ReserveError):
        r._await_active(timeout=100)
    assert "http://hitl-rig-1:8087/reservation/new/release" in d.posts  # dropped the probe
    # ...and only released the original slot at the very end (the hard-cap give-up).
    assert d.posts.index("http://hitl-rig-1:8087/reservation/new/release") < d.posts.index(
        "http://hitl-rig-2:8087/reservation/old/release"
    )


def test_pinned_server_never_rebalances(monkeypatch, clock):
    d = _Daemons(rig1_starts=True)
    monkeypatch.setenv("HITL_SERVER", "http://hitl-rig-2:8087")
    r = _queued_on_rig2(monkeypatch, d)
    with pytest.raises(hitl_client.ReserveError):
        r._await_active(timeout=100)
    assert "http://hitl-rig-1:8087/reserve" not in d.posts


def test_rebalance_can_be_disabled(monkeypatch, clock):
    monkeypatch.setenv("HITL_REBALANCE_EVERY", "0")
    d = _Daemons(rig1_starts=True)
    r = _queued_on_rig2(monkeypatch, d)
    with pytest.raises(hitl_client.ReserveError):
        r._await_active(timeout=100)
    assert "http://hitl-rig-1:8087/reserve" not in d.posts


# --- shaped (mesh gang) work stealing --------------------------------------------
# 2026-12-24: seven 3-board gangs queued on rig-2 (2 of 5 C6s free) for 45+ min
# while rig-4 and rig-5 had all 4 C6s idle: a shaped gang was pinned to the rig it
# first queued on, and the steal rule only asked for room for ONE unit.


def test_rebalance_targets_need_room_for_every_member():
    r1 = hitl_client.HostSlot("rig-1", admit=2, ahead=0, capacity=4, cordoned=False)
    r4 = hitl_client.HostSlot("rig-4", admit=4, ahead=0, capacity=4, cordoned=False)
    r9 = hitl_client.HostSlot("rig-9", admit=4, ahead=0, capacity=4, cordoned=True)
    small = hitl_client.HostSlot("rig-x", admit=2, ahead=0, capacity=2, cordoned=False)
    assert [s.base for s in hitl_client.rebalance_targets([r1, r4, r9, small], 3)] == ["rig-4"]
    assert [s.base for s in hitl_client.rebalance_targets([r1, r4, r9, small], 1)] == [
        "rig-1",
        "rig-4",
        "rig-x",
    ]


class _GangDaemons:
    """rig-2 keeps a 3-board gang queued; rig-1 has 2 C6s free (too few); rig-4 has 4."""

    def __init__(self):
        self.posts = []
        ap = {"provisioning": {"ssid": "ap"}}
        self.statuses = {
            "hitl-rig-1": dict(_status(4, 2, class_cap={"esp32c6": 4}), **ap),
            "hitl-rig-2": dict(_status(5, 3, class_cap={"esp32c6": 5}, queued=6), **ap),
            "hitl-rig-4": dict(_status(4, 0, class_cap={"esp32c6": 4}), **ap),
        }

    def get(self, url, timeout=10.0):
        for h, st in self.statuses.items():
            if url == f"http://{h}:8087/status":
                return st
            if url == f"http://{h}:8087/queue":
                return _queue(st["queue_length"])
        if url == "http://hitl-rig-2:8087/reservation/old":
            return {"state": "queued", "position": 1, "priority": "pr-ci"}
        if url == "http://hitl-rig-4:8087/reservation/new":
            return {
                "state": "active",
                "unit": "c6-0",
                "units": ["c6-0", "c6-1", "c6-2"],
                "endpoint": {"port": 2222, "user": "agent"},
                "endpoints": [{"port": 2222 + i, "user": "agent"} for i in range(3)],
                "size": 3,
            }
        raise AssertionError(url)

    def post(self, url, body=None, timeout=15.0):
        self.posts.append(url)
        if url == "http://hitl-rig-4:8087/reserve":
            assert len(body["shape"]["members"]) == 3
            return {"id": "new", "state": "queued", "size": 3}
        if url == "http://hitl-rig-1:8087/reserve":
            raise AssertionError("rig-1 has room for 2 of the gang's 3 boards")
        return {}


def _gang_queued_on_rig2(monkeypatch, d, pinned):
    monkeypatch.setenv("HITL_HOSTS", "hitl-rig-1 hitl-rig-2 hitl-rig-4")
    monkeypatch.delenv("HITL_SERVER", raising=False)
    monkeypatch.setattr(hitl_client, "_get", d.get)
    monkeypatch.setattr(hitl_client, "_post", d.post)
    r = Reservation(server="http://hitl-rig-2:8087", sku="esp32c6", shape=[None] * 3, pinned=pinned)
    r.id = "old"
    r._reserve_body = {"owner": "t"}
    r._reserve_body.update(hitl_client.shape_body([None] * 3, "esp32c6", None, "rf"))
    return r


def test_queued_gang_moves_to_a_rig_with_room_for_all_of_it(monkeypatch, clock):
    d = _GangDaemons()
    r = _gang_queued_on_rig2(monkeypatch, d, pinned=False)
    r._await_active(timeout=600)
    assert (r.server, r.id) == ("http://hitl-rig-4:8087", "new")
    assert [m._unit for m in r.members] == ["c6-0", "c6-1", "c6-2"]
    assert [m.host for m in r.members] == ["hitl-rig-4"] * 3
    assert "http://hitl-rig-2:8087/reservation/old/release" in d.posts
    assert clock[0] - 1000.0 < 60  # within ~one rebalance interval


def test_gang_waits_when_no_rig_has_room_for_all_of_it(monkeypatch, clock):
    d = _GangDaemons()
    d.statuses["hitl-rig-4"] = dict(d.statuses["hitl-rig-4"], **_status(4, 2))
    r = _gang_queued_on_rig2(monkeypatch, d, pinned=False)
    with pytest.raises(hitl_client.ReserveError):
        r._await_active(timeout=100)
    assert not any(u.endswith("/reserve") for u in d.posts)  # never probed rig-1 or rig-4


def test_pinned_gang_never_moves(monkeypatch, clock):
    d = _GangDaemons()
    r = _gang_queued_on_rig2(monkeypatch, d, pinned=True)
    with pytest.raises(hitl_client.ReserveError):
        r._await_active(timeout=100)
    assert "http://hitl-rig-4:8087/reserve" not in d.posts


# --- unit health (hitl-reserve health checks) ------------------------------------


def _phone(name, state="ok", active=False):
    u = _unit(name, active=active, type_="android-phone")
    if state != "ok":
        u["health"] = {
            "state": state,
            "component": "moto-" + name[-2:],
            "reason": "adb -s X get-state: no devices/emulators found",
            "since": "2026-12-22T06:44:10Z",
        }
    else:
        u["health"] = {"state": "ok"}
    return u


def test_a_suspended_unit_is_routed_around(monkeypatch):
    # The motivating incident (#1438): mac-2's android-2m fell off adb and the pool
    # kept granting it. With android-2m suspended, every pick goes to the rig whose
    # phone works, even though the bad rig's unit is idle.
    _fake_pool(
        monkeypatch,
        {
            "mac-2": {"units": [_phone("android-2m", "suspended")], "queue_length": 0},
            "amd-rig": {"units": [_phone("android-xx")], "queue_length": 0},
        },
    )
    picks = collections.Counter(Reservation(sku="android-phone")._pick_server() for _ in range(40))
    assert picks == {"http://amd-rig:8087": 40}


def test_a_suspect_unit_is_not_free():
    st = {"units": [_phone("android-qr", "suspect")], "queue_length": 0}
    s = host_slot("mac-2", st, None, lambda u: u["type"] == "android-phone")
    assert (s.admit, s.capacity) == (0, 1)


def test_only_suspended_units_is_rig_down_naming_them(monkeypatch):
    # Every matching unit suspended: fail at once (no skip, no wait), with a message
    # the verdict grades RIG_DOWN that names the unit, its rig, why and since when.
    _fake_pool(
        monkeypatch,
        {"mac-2": {"units": [_phone("android-2m", "suspended")], "queue_length": 0}},
    )
    with pytest.raises(hitl_client.ReserveError) as e:
        Reservation(sku="android-phone")._pick_server(retries=0)
    msg = str(e.value)
    assert msg.startswith("no reachable host with a matching unit")
    for want in (
        "suspended",
        "android-2m on mac-2",
        "moto-2m",
        "no devices",
        "2026-12-22T06:44:10Z",
    ):
        assert want in msg, want


# --- the rig's provisioning AP (hitl-reserve /status `ap`) -----------------------

AP_DOWN = {
    "state": "suspended",
    "component": "ap0",
    "probe": "ap",
    "reason": "AP ap0: none of the DUTs of 3 reservations of units that need the AP has joined",
    "since": "2026-12-23T20:50:00Z",
}


def _ap_rig(ap=None, n=2):
    st = _status(n, 0)
    for u in st["units"]:
        u["health"] = {"state": "ok"}
    st["units"].append(
        {"name": "c5-a", "type": "esp32c5", "capabilities": ["flash"], "active": None}
    )
    if ap is not None:
        st["ap"] = ap
    return st


def test_a_rig_whose_ap_is_down_is_routed_around(monkeypatch):
    # Train 1223-302: rig-5's AP ignored every DUT while USB was fine. Its C6s are
    # idle but cannot join Wi-Fi: every pick goes to the rig whose AP works.
    _fake_pool(monkeypatch, {"rig-5": _ap_rig(AP_DOWN), "rig-1": _ap_rig({"state": "ok"})})
    picks = collections.Counter(Reservation(sku="esp32c6")._pick_server() for _ in range(40))
    assert picks == {"http://rig-1:8087": 40}


def test_a_down_ap_leaves_units_that_do_not_need_it(monkeypatch):
    _fake_pool(monkeypatch, {"rig-5": _ap_rig(AP_DOWN)})
    assert Reservation(sku="esp32c5")._pick_server(retries=0) == "http://rig-5:8087"


def test_only_ap_down_rigs_is_rig_down_naming_the_ap(monkeypatch):
    _fake_pool(monkeypatch, {"rig-5": _ap_rig(AP_DOWN)})
    with pytest.raises(hitl_client.ReserveError) as e:
        Reservation(sku="esp32c6")._pick_server(retries=0)
    msg = str(e.value)
    for want in (
        "suspended",
        "c6-0 on rig-5",
        "ap:ap0",
        "Wi-Fi AP ap0 is down",
        "2026-12-23T20:50:00Z",
    ):
        assert want in msg, want


def test_with_ap_health_leaves_a_healthy_rig_alone():
    st = _ap_rig({"state": "ok"})
    assert hitl_client.with_ap_health(st) is st
    down = _ap_rig(AP_DOWN)
    marked = hitl_client.with_ap_health(down)
    assert [hitl_client.unit_health(u) for u in marked["units"]] == ["suspended", "suspended", "ok"]
    assert all(hitl_client.unit_health(u) == "ok" for u in down["units"])  # input untouched


def test_fleet_health_reports_a_down_ap(monkeypatch):
    st = _ap_rig(AP_DOWN)
    monkeypatch.setattr(
        hitl_client,
        "_get",
        lambda url, timeout=10.0: (
            st if url.endswith("/status") else {"host": "rig-5", "events": []}
        ),
    )
    (h,) = hitl_client.fleet_health(["http://rig-5:8087"])
    assert h["suspended"] == []  # no unit is suspended for it
    assert h["ap_down"]["component"] == "ap0"
    assert h["ap_down"]["units"] == ["c6-0", "c6-1"]
