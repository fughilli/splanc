"""hitl_improv.provision survives a BLE link that dies mid-join.

On rig-2 the link sometimes goes silent during the absent-SSID wait (and the wrong-password
4-way): both ends time it out together and the board's report has no link to go out on. The
board keeps that report for the next central (ble_ffi.rs UNDELIVERED_FAIL), and the
provisioner reconnects on a drop before the answer, resubscribes, reads ERROR/STATE and keeps
waiting. These tests drive provision() with a fake link (no bleak, no radio).
"""

import asyncio
import contextlib
import importlib
import sys
import types

if "bleak" not in sys.modules:  # another test module may have installed a richer stub
    _bleak = types.ModuleType("bleak")
    _bleak.BleakClient = object
    _bleak.BleakScanner = object
    _exc = types.ModuleType("bleak.exc")

    class _BleakError(Exception):
        pass

    _exc.BleakError = _BleakError
    _bleak.exc = _exc
    sys.modules["bleak"] = _bleak
    sys.modules["bleak.exc"] = _exc

hitl_improv = importlib.import_module("hitl_improv")
improv = importlib.import_module("improv")

ADDR = "8c:fd:49:12:31:72"
UNABLE_NOT_FOUND = bytes([0x03, 0x01])  # Improv UnableToConnect + Splanc's "not on the air"


class _Dev:
    address = ADDR
    name = "Led Widget 9C9E07"


class _Link:
    """One fake BLE connection. `script` says what happens on it."""

    def __init__(self, script, on_disconnect):
        self.script = script
        self.on_disconnect = on_disconnect
        self.subs = {}
        self.is_connected = True

    async def start_notify(self, char, cb):
        self.subs[char] = cb
        if char == improv.CH_STATE and "notify_error_after" in self.script:
            delay = self.script["notify_error_after"]
            asyncio.get_running_loop().call_later(
                delay, lambda: self.subs[improv.CH_ERROR](None, bytearray(UNABLE_NOT_FOUND))
            )

    async def write_gatt_char(self, char, data, response=True):
        if self.script.get("drop_after_write"):
            asyncio.get_running_loop().call_later(0.01, self._drop)

    async def read_gatt_char(self, char):
        if char == improv.CH_ERROR:
            return bytearray(self.script.get("error_read", b"\x00"))
        return bytearray([improv.STATE_AUTHORIZED])

    def _drop(self):
        self.is_connected = False
        self.on_disconnect(self)

    async def disconnect(self):
        self.is_connected = False


def _provision(monkeypatch, scripts, timeout=2.0):
    links = []

    async def fake_find(*_a, **_k):
        return _Dev(), _Dev.name

    async def fake_connect(dev, tries, connect_timeout, **kw):
        link = _Link(scripts[len(links)], kw["disconnected_callback"])
        links.append(link)
        return link

    @contextlib.asynccontextmanager
    async def no_ap_lock(_reason=""):
        yield

    monkeypatch.setattr(hitl_improv, "find", fake_find)
    monkeypatch.setattr(hitl_improv, "_connect", fake_connect)
    monkeypatch.setattr(hitl_improv, "_adapter_lock", contextlib.nullcontext)
    monkeypatch.setattr(hitl_improv, "_ap_lock", no_ap_lock)
    out = asyncio.run(hitl_improv.provision("hitl-absent", "password1", ADDR, "", 1.0, timeout))
    return out, links


def test_report_on_the_same_link_needs_no_relink(monkeypatch):
    out, links = _provision(monkeypatch, [{"notify_error_after": 0.05}])
    assert not out["ok"] and "unable_to_connect" in out["error"]
    assert out["relinks"] == 0 and len(links) == 1


def test_drop_then_report_read_back_on_reconnect(monkeypatch):
    # The report went out while no central was there: the board serves it to the new
    # link's read of the error-state characteristic.
    out, links = _provision(
        monkeypatch, [{"drop_after_write": True}, {"error_read": UNABLE_NOT_FOUND}]
    )
    assert not out["ok"] and "unable_to_connect" in out["error"]
    assert out["relinks"] == 1 and len(links) == 2


def test_drop_then_report_notified_on_the_new_link(monkeypatch):
    # The report fires after the reconnect: it arrives as a notification on the new link.
    out, links = _provision(monkeypatch, [{"drop_after_write": True}, {"notify_error_after": 0.05}])
    assert not out["ok"] and "unable_to_connect" in out["error"]
    assert out["relinks"] == 1


def test_drop_with_no_report_still_times_out(monkeypatch):
    out, links = _provision(monkeypatch, [{"drop_after_write": True}, {}], timeout=0.3)
    assert not out["ok"] and out["error"] == "timed out waiting for the player to join"
    assert out["relinks"] == 1
