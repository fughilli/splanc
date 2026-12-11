"""Route netstack reservations only to rigs that serve a provisioning AP (no hardware).

Regression for 2026-12-03/04: hitl-rig-mac-2 (a Mac phone bench) joined the tailnet
pool with four standalone esp32c6 units but no provisioning AP in its /status. CI
picked it for 54 of 66 reservations of PR #719's hitl_tests run, because every test
there SKIPped ("the rig serves no AP") or failed within seconds, which freed the unit
for the next pick. The skips passed with no coverage; e2e_netstack & co. failed."""

import hitl_client
import pytest
from hitl_client import Reservation, ReserveError, needs_rig_ap, serves_ap

AP = {"ssid": "hitl-rig-1", "psk": "hitl-rig-1-provision"}


def _c6(name):
    return {
        "name": name,
        "type": "esp32c6",
        "capabilities": ["flash", "improv", "wss-app"],
        "active": None,
    }


def _status(units, provisioning=None):
    st = {"units": units, "queue_length": 0}
    if provisioning:
        st["provisioning"] = provisioning
    return st


@pytest.fixture
def ap_routing(clean_hitl_env):
    for name in ("HITL_NEEDS_AP", "HITL_WIFI_SSID", "HITL_DEVICE"):
        clean_hitl_env.delenv(name, raising=False)
    return clean_hitl_env


def _fake_pool(monkeypatch, statuses):
    monkeypatch.setenv("HITL_HOSTS", " ".join(statuses))

    def fake_get(url, timeout=10.0):
        for base, st in statuses.items():
            if url == f"http://{base}:8087/status":
                return st
        raise OSError(f"unexpected GET {url}")

    monkeypatch.setattr(hitl_client, "_get", fake_get)


def test_serves_ap():
    assert serves_ap(_status([], AP))
    assert not serves_ap(_status([]))
    assert not serves_ap({"provisioning": {"ssid": ""}})


@pytest.mark.parametrize(
    "env,pinned,device,want",
    [
        ({}, False, None, True),  # the CI default: pool pick, rig AP needed
        ({}, True, None, False),  # a pinned rig is the caller's choice
        ({}, False, "ios-16e", False),  # a pinned unit, likewise
        ({"HITL_WIFI_SSID": "lab"}, False, None, False),  # brings its own network
        ({"HITL_WIFI_SSID": ""}, False, None, True),  # CI forwards it empty
        ({"HITL_NEEDS_AP": "0"}, False, None, False),
        ({"HITL_NEEDS_AP": "1"}, True, "c6-red", True),
    ],
)
def test_needs_rig_ap(ap_routing, env, pinned, device, want):
    for k, v in env.items():
        ap_routing.setenv(k, v)
    assert needs_rig_ap(pinned, device) is want


def test_pool_pick_never_lands_on_a_rig_without_an_ap(ap_routing):
    # mac-2 had 4 free C6s and rig-1 a single one: without the AP filter the
    # weighted pick sent ~80% of the burst to mac-2.
    _fake_pool(
        ap_routing,
        {
            "hitl-rig-mac-2": _status([_c6(f"c6-{c}") for c in ("red", "green", "blue", "yellow")]),
            "hitl-rig-1": _status([_c6("c6-107950")], AP),
        },
    )
    picks = {Reservation(sku="esp32c6")._pick_server() for _ in range(50)}
    assert picks == {"http://hitl-rig-1:8087"}


def test_no_rig_with_an_ap_is_a_no_matching_unit_error(ap_routing):
    _fake_pool(ap_routing, {"hitl-rig-mac-2": _status([_c6("c6-red")])})
    with pytest.raises(ReserveError, match="no reachable host with a matching unit") as e:
        Reservation(sku="esp32c6")._pick_server()
    assert "skipped (serves no provisioning AP)" in str(e.value)


def test_a_pinned_unit_still_reaches_a_rig_without_an_ap(ap_routing):
    # The phone benches are reached by unit name (and the iOS lane by server).
    _fake_pool(ap_routing, {"hitl-rig-mac-2": _status([_c6("c6-red")])})
    r = Reservation(device="c6-red")
    assert r._pick_server() == "http://hitl-rig-mac-2:8087"
