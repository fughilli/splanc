"""Reservation.wifi_stations / wifi_station: the client side of the daemon's
per-reservation AP station stats (GET/POST /reservation/<id>/wifi, hitl-reserve
package wifi). Pure logic: the daemon HTTP is stubbed."""

import io
import json
import subprocess
import urllib.error

import hitl_client
import pytest
from hitl_client import Reservation, ReserveError

pytestmark = [pytest.mark.requirements("PR-36"), pytest.mark.usefixtures("clean_hitl_env")]

REPORT = {
    "reservation": "res-1",
    "unit": "c6-abcdef",
    "iface": "wlan0",
    "stations": [
        {"mac": "02:0c:6a:00:00:01", "ip": "10.42.0.11", "rx_bitrate_mbps": 39.0, "tx_failed": 2},
    ],
}


def _res():
    r = Reservation(server="http://hitl-rig-1:8087")
    r.id = "res-1"
    return r


def test_claims_the_dut_ip_then_reads_its_station(monkeypatch):
    calls = []

    def fake_post(url, body=None, timeout=15.0):
        calls.append((url, body))
        return REPORT

    monkeypatch.setattr(hitl_client, "_post", fake_post)
    st = _res().wifi_station("10.42.0.11")
    assert calls == [("http://hitl-rig-1:8087/reservation/res-1/wifi", {"ip": "10.42.0.11"})]
    assert st["rx_bitrate_mbps"] == 39.0 and st["mac"] == "02:0c:6a:00:00:01"


def test_station_absent_is_none(monkeypatch):
    monkeypatch.setattr(
        hitl_client, "_post", lambda *a, **k: {"stations": [], "missing": ["10.42.0.11"]}
    )
    assert _res().wifi_station("10.42.0.11") is None


def test_plain_read_uses_get(monkeypatch):
    seen = []
    monkeypatch.setattr(hitl_client, "_get", lambda url, timeout=10.0: seen.append(url) or REPORT)
    assert _res().wifi_stations()["unit"] == "c6-abcdef"
    assert seen == ["http://hitl-rig-1:8087/reservation/res-1/wifi"]


def test_old_daemon_or_no_ap_raises_reserve_error(monkeypatch):
    def fake_get(url, timeout=10.0):
        raise urllib.error.HTTPError(url, 501, "nope", {}, io.BytesIO(b'{"error":"disabled"}'))

    monkeypatch.setattr(hitl_client, "_get", fake_get)
    with pytest.raises(ReserveError, match="501"):
        _res().wifi_stations()


def test_requires_a_reservation():
    with pytest.raises(ReserveError):
        Reservation(server="http://hitl-rig-1:8087").wifi_stations()


def _wifi(monkeypatch, provisioning, out="", rc=0):
    """wifi() against a /status and a container whose `cat` answers (out, rc)."""
    cmds = []
    r = _res()
    r.host = "hitl-rig-1"
    monkeypatch.setattr(hitl_client, "_get", lambda *a, **k: {"provisioning": provisioning})

    def ssh(cmd, capture=False, timeout=None):
        cmds.append((cmd, capture))
        return subprocess.CompletedProcess(cmd, rc, out, "")

    monkeypatch.setattr(r, "ssh", ssh)
    return r, cmds


def test_wifi_reads_the_containers_file(monkeypatch):
    r, cmds = _wifi(monkeypatch, {"ssid": "n"}, json.dumps({"ssid": "n", "psk": "p w<&"}))
    assert r.wifi() == ("n", "p w<&")
    assert cmds == [("cat /run/hitl/wifi.json", True)]


def test_wifi_from_status_needs_no_login(monkeypatch):
    r, cmds = _wifi(monkeypatch, {"ssid": "n", "psk": "p"})
    assert r.wifi() == ("n", "p") and cmds == []


def test_no_rig_network_is_none(monkeypatch):
    r, cmds = _wifi(monkeypatch, None)
    assert r.wifi() is None and cmds == []


@pytest.mark.parametrize("out,rc", [("", 1), ("half a pass", 0), ('{"ssid": "n"}', 0), ("[]", 0)])
def test_an_unusable_file_is_an_error(monkeypatch, out, rc):
    r, _ = _wifi(monkeypatch, {"ssid": "n"}, out, rc)
    with pytest.raises(ReserveError, match="no usable") as e:
        r.wifi()
    assert "half a pass" not in str(e.value)


def _slow_status(monkeypatch, good_after):
    """wifi() against a rig that leaves the first `good_after` queries unanswered (None =
    all). Each runs into its timeout, on a fake clock. Returns (reservation, clock, tries)."""
    r, _ = _wifi(monkeypatch, None)
    clock, tries = [1000.0], []

    def get(url, timeout=10.0):
        tries.append(url)
        if good_after is None or len(tries) <= good_after:
            clock[0] += timeout
            raise TimeoutError("timed out")
        return {"provisioning": {"ssid": "n", "psk": "p"}}

    monkeypatch.setattr(hitl_client, "_get", get)
    monkeypatch.setattr(hitl_client.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s))
    return r, clock, tries


def test_a_slow_status_is_asked_again(monkeypatch):
    r, _, tries = _slow_status(monkeypatch, good_after=1)
    assert r.wifi() == ("n", "p")
    assert tries == ["http://hitl-rig-1:8087/status"] * 2


def test_a_status_that_keeps_failing_is_the_error_not_a_missing_network(monkeypatch):
    r, clock, tries = _slow_status(monkeypatch, good_after=None)
    with pytest.raises(ReserveError, match="hitl-rig-1: GET /status failed .*timed out"):
        r.wifi()
    assert len(tries) > 1
    assert clock[0] - 1000.0 <= hitl_client.STATUS_PATIENCE_S + 2
