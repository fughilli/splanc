"""hitl_improv._connect: the disconnect callback is for the link it returns.

BlueZ reports a connection whose first packet is lost on the air as connected, then
disconnected. bleak runs the disconnect callback for that and retries inside connect(), so a
caller that takes any callback for a dropped link hangs up on a good one (ble_rename,
kiosk_visitor). Driven with a fake BleakClient: no bleak, no radio, no clock.
"""

import asyncio
import importlib
import sys
import types

if "bleak" not in sys.modules:  # another test module may have installed a richer stub
    _bleak = types.ModuleType("bleak")
    _bleak.BleakClient = object
    _bleak.BleakScanner = object
    _exc = types.ModuleType("bleak.exc")
    _exc.BleakError = type("BleakError", (Exception,), {})
    _bleak.exc = _exc
    sys.modules["bleak"] = _bleak
    sys.modules["bleak.exc"] = _exc

hitl_improv = importlib.import_module("hitl_improv")


class _Dev:
    address = "02:00:00:00:00:01"


def _clients(monkeypatch, scripts):
    """Each BleakClient built takes the next script: what connect() does."""
    built = []

    class Client:
        def __init__(self, dev, timeout=None, disconnected_callback=None, **kw):
            self.cb, self.is_connected, self.script = (
                disconnected_callback,
                False,
                scripts[len(built)],
            )
            built.append(self)

        def drop(self):
            self.is_connected = False
            if self.cb:
                self.cb(self)

        async def connect(self):
            for step in self.script:
                if step == "aborted":  # connected, disconnected; bleak tries again
                    self.drop()
                elif step == "fail":
                    self.drop()
                    raise hitl_improv.BleakError("connect failed")
                else:
                    self.is_connected = True

        async def disconnect(self):
            self.is_connected = False

    async def rescan(*_a, **_k):
        return _Dev()

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(hitl_improv, "BleakClient", Client)
    monkeypatch.setattr(
        hitl_improv, "BleakScanner", types.SimpleNamespace(find_device_by_address=rescan)
    )
    monkeypatch.setattr(hitl_improv, "_adapter_kwargs", dict)
    monkeypatch.setattr(hitl_improv.asyncio, "sleep", no_sleep)
    return built


def _connect(drops):
    return asyncio.run(
        hitl_improv._connect(_Dev(), 3, 1.0, disconnected_callback=lambda c: drops.append(c))
    )


def test_an_attempt_aborted_inside_connect_is_not_a_dropped_link(monkeypatch):
    _clients(monkeypatch, [["aborted", "up"]])
    drops = []
    client = _connect(drops)
    assert client.is_connected
    assert drops == []


def test_a_failed_try_is_not_a_dropped_link(monkeypatch):
    built = _clients(monkeypatch, [["fail"], ["up"]])
    drops = []
    client = _connect(drops)
    built[0].drop()  # BlueZ may still report the first try's end after the second is up
    assert client is built[1] and client.is_connected
    assert drops == []


def test_a_drop_after_connect_is_reported(monkeypatch):
    _clients(monkeypatch, [["aborted", "up"]])
    drops = []
    client = _connect(drops)
    client.drop()
    assert drops == [client]
