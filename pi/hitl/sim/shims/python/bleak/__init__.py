"""bleak on pyrite: the subset of bleak's API the rig-side scripts use (hitl_improv, hitl_ble_player, ble_name_watch,
ble_identify), served by the simulated C6 over simantic-dev/examples' peers/ble/host_central.py (HOST_CENTRAL_PORT).

The backend runs those scripts locally with this directory on PYTHONPATH. One TCP client at a time
reaches the peer; the scripts
already hold the rig's adapter lock (HITL_BLE_ADAPTER_LOCK) while they scan or connect, which serialises them.
Not served: pairing, scan-response data (the peer sees only the primary advertisement), writes longer than MTU-3.
"""

import asyncio
import importlib.util
import os

from bleak.exc import BleakError

__all__ = ["BleakClient", "BleakScanner", "BLEDevice", "AdvertisementData", "BleakError"]
_PORT = int(os.environ.get("HOST_CENTRAL_PORT", 9531))
_CENTRAL = None


def _central():
    """One HostCentral socket per process: the peer takes the newest connection."""
    global _CENTRAL
    if _CENTRAL is None:
        path = os.path.join(os.environ["PYRITE_PEERS"], "peers/ble/host_central_client.py")
        spec = importlib.util.spec_from_file_location("host_central_client", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _CENTRAL = mod.HostCentral(
            port=_PORT,
            timeout=float(os.environ.get("HITL_PYRITE_BLE_TIMEOUT", 900)),
            connect_timeout=180,
        )
    return _CENTRAL


async def _call(fn, *a, **kw):
    try:
        return await asyncio.get_running_loop().run_in_executor(None, lambda: fn(*a, **kw))
    except TimeoutError as e:
        raise BleakError(str(e)) from e
    except Exception as e:  # HostCentralError (att / connect timeout / disconnected)
        if type(e).__name__ == "HostCentralError":
            if "connect timeout" in str(e):
                raise asyncio.TimeoutError() from e  # as bleak: a message-less connect timeout
            raise BleakError(str(e)) from e
        raise


class BLEDevice:
    def __init__(self, address, name):
        self.address, self.name, self.details = address, name or None, None


class AdvertisementData:
    def __init__(self, local_name, service_uuids):
        self.local_name, self.service_uuids = local_name or None, list(service_uuids)
        self.rssi, self.manufacturer_data, self.service_data, self.tx_power, self.platform_data = (
            -50,
            {},
            {},
            None,
            (),
        )


# KNOWN SIM GAP (pyrite issue "ESP32-C6: advertiser AdvA is the public address, the firmware
# advertises its static random one"):
# the firmware advertises as e4:.. (static random, top two bits set) and a BlueZ scan on silicon
# shows e4:.., but the sim's
# air PDU carries 24:.. . Show the static-random form the tests pin, and connect with what the air really carried.
_AIR = {}


def _sighting(d):
    shown = "%02X%s" % (int(d["addr"][:2], 16) | 0xC0, d["addr"][2:])
    _AIR[shown] = d["addr"]
    return BLEDevice(shown, d["name"]), AdvertisementData(d["name"], d["uuids"])


class BleakScanner:
    def __init__(self, detection_callback=None, **kw):
        self._cb, self._task = detection_callback, None

    @classmethod
    async def discover(cls, timeout=5.0, *, return_adv=False, **kw):
        devs = await _call(_central().scan, int(timeout * 1000))
        pairs = {p[0].address: p for p in map(_sighting, devs)}
        return pairs if return_adv else [p[0] for p in pairs.values()]

    @classmethod
    async def find_device_by_address(cls, address, timeout=10.0, **kw):
        end = asyncio.get_running_loop().time() + timeout
        while True:
            found = await cls.discover(min(1.0, timeout))
            for d in found:
                if d.address.lower() == address.lower():
                    return d
            if asyncio.get_running_loop().time() >= end:
                return None

    async def start(self):
        async def loop():
            while True:
                for dev, adv in (await self.discover(0.5, return_adv=True)).values():
                    self._cb(dev, adv)

        self._task = asyncio.ensure_future(loop())

    async def stop(self):
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (
                BaseException
            ):  # noqa: BLE001 — cancelled (a scan reply in flight is dropped by the peer's next request)
                pass
            self._task = None

    async def __aenter__(self):
        await self.start()
        return self

    async def __aexit__(self, *exc):
        await self.stop()


class BleakClient:
    def __init__(self, address_or_device, disconnected_callback=None, timeout=10.0, **kw):
        self.address = getattr(address_or_device, "address", address_or_device)
        self._cb, self._timeout, self._up = disconnected_callback, timeout, False

    @property
    def is_connected(self):
        return self._up and not _central().disconnected.is_set()

    @property
    def services(self):
        return _central().services

    async def connect(self, **kw):
        c = _central()
        await _call(
            c.connect,
            addr=_AIR.get(self.address.upper(), self.address),
            timeout_ms=int(self._timeout * 1000),
        )
        self._up = True
        if self._cb:
            loop = asyncio.get_running_loop()
            import threading

            def watch():
                c.disconnected.wait()
                loop.call_soon_threadsafe(self._cb, self)

            threading.Thread(target=watch, daemon=True).start()
        return True

    async def disconnect(self):
        if self._up and not _central().disconnected.is_set():
            await _call(_central().disconnect)
        self._up = False

    async def read_gatt_char(self, char):
        return bytearray(await _call(_central().read_gatt_char, _spec(char)))

    async def write_gatt_char(self, char, data, response=None):
        await _call(_central().write_gatt_char, _spec(char), bytes(data), response is not False)

    async def start_notify(self, char, callback):
        loop = asyncio.get_running_loop()

        def on(
            handle, data
        ):  # bleak passes (characteristic, bytearray); the scripts ignore the sender
            loop.call_soon_threadsafe(callback, handle, bytearray(data))

        await _call(_central().start_notify, _spec(char), on)

    async def stop_notify(self, char):
        await _call(_central().stop_notify, _spec(char))

    async def __aenter__(self):
        await self.connect()
        return self

    async def __aexit__(self, *exc):
        await self.disconnect()


def _spec(char):
    return getattr(char, "uuid", char)
