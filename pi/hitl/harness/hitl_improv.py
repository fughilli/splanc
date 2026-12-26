"""ImprovBLE provisioning driver — runs *inside* the rig container.

The e2e harness ships this file (plus improv.py) into the reservation and runs
it with the container's python3, which has bleak and the D-Bus env pointing at
the host bluetoothd (pi/hitl/nix/container.nix). Doing it this way — rather than
baking a `hitl-improv` tool into the image — means the test never depends on the
rig image being redeployed in lockstep with the harness: the transport lives
here, the wire codec is the shared, unit-pinned improv.py, and only bleak needs
to be present in the container (it has been since the MVP).

    python3 hitl_improv.py provision --ssid S [--pass P] [--timeout N]

Scans for the Improv service, writes the WiFi-settings RPC, waits for the board
to join, and prints one JSON line — {ok, urls, error, device} — on stdout (logs
go to stderr) so the harness can parse the last line. Mirrors the flow in
tools/ble_onboard_server.py's provision().
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import fcntl
import json
import os
import random
import sys
import time

# The container has no /var/run/dbus; point dbus-fast at the mounted host socket
# (matches container.nix's env for the other BLE tools) before importing bleak.
os.environ.setdefault("DBUS_SYSTEM_BUS_ADDRESS", "unix:path=/run/dbus/system_bus_socket")

from bleak import BleakClient, BleakScanner  # noqa: E402 — after the D-Bus env is set
from bleak.exc import BleakError  # noqa: E402
from improv import (  # noqa: E402
    CH_ERROR,
    CH_RPC_CMD,
    CH_RPC_RESULT,
    CH_STATE,
    STATE_PROVISIONED,
    SVC,
    build_wifi_rpc,
    error_name,
    parse_result,
)

# Errors that mean "the BLE link/GATT didn't come up" — as opposed to a clean
# result or the join wait timing out. asyncio.TimeoutError from BleakClient's
# own connect has an EMPTY message, which is exactly the useless "TimeoutError: "
# the harness used to surface; we catch it here and retry / report it precisely.
_TRANSPORT_ERRORS = (BleakError, asyncio.TimeoutError, OSError, EOFError)

# Bounds on the GATT steps after the link is up. BlueZ can leave a D-Bus call
# (StartNotify before the services resolved, a write, a disconnect) without a reply
# for good: CI saw the board connected and then nothing for 4+ minutes until the bazel
# test timeout killed the whole test, while the same race on another run raised "Service
# Discovery has not been performed yet" at once and the retry provisioned it. Bounded,
# a hang becomes that same transport error and the caller's provisioning retry runs.
GATT_OP_TIMEOUT_S = 15.0
DISCONNECT_TIMEOUT_S = 10.0


def _resolve_usb_hci() -> str:
    """The first Bluetooth controller on the USB bus (a dongle), or "" if none.

    Reads /sys/class/bluetooth/hci*/device (mounted read-only in the reservation
    container): a USB controller's device path resolves under .../usbN/..., while a
    Pi's onboard controller sits on a serial/platform path. Mirrors the old daemon's
    runner.resolveUSBHCI, done here now that the generalized daemon no longer selects
    the BLE central for us.
    """
    root = "/sys/class/bluetooth"
    try:
        names = sorted(n for n in os.listdir(root) if n.startswith("hci"))
    except OSError:
        return ""
    for n in names:
        try:
            dev = os.path.realpath(os.path.join(root, n, "device"))
        except OSError:
            continue
        if "/usb" in dev:
            return n
    return ""


def _adapter_kwargs() -> dict:
    """bleak `adapter=` kwargs: an explicit $HITL_BLE_ADAPTER wins; otherwise (or for
    the sentinel "usb") prefer a USB dongle over the flaky onboard controller.

    The Pi 5 Cypress onboard controller flakes on connect (0x3E), which a USB BT
    dongle fixes — so route BLE at the dongle when one is present, falling back to
    the system default (onboard) when there isn't (e.g. a Pi 3 rig). The generalized
    daemon no longer injects HITL_BLE_ADAPTER (the old daemon resolved this host-side
    via --ble-adapter usb); we resolve it here from sysfs in the container instead.
    """
    adp = os.environ.get("HITL_BLE_ADAPTER", "").strip()
    if not adp or adp == "usb":
        adp = _resolve_usb_hci()  # "" -> bleak's system default (onboard)
    return {"adapter": adp} if adp else {}


async def _reset_adapter() -> bool:
    """Power-cycle the BLE adapter over BlueZ dbus to clear a wedged controller.

    A stale BLE connection handle can leave LE scanning silently returning nothing
    (kernel logs "ACL packet for unknown connection handle N") — seen fleet-wide as a
    persistent "no Improv device found in scan" that left the whole netstack HITL lane
    red until a manual `systemctl restart bluetooth`. The reservation container is
    unprivileged (no CAP_NET_ADMIN for `hciconfig`/hci down-up), but it drives the host
    bluetoothd over dbus, and toggling Adapter1.Powered off->on makes BlueZ issue an HCI
    reset + re-init on the controller, which clears the stale handles.

    Best-effort: returns True if the off->on cycle completed, False on any error (the
    caller then reports the empty scan exactly as before). Uses a hand-built
    Properties.Set message (no Introspect call) to stay inside the container's org.bluez
    dbus policy (Properties + ObjectManager only — see nix/hitl-app.nix).
    """
    adp = _adapter_kwargs().get("adapter") or "hci0"
    path = f"/org/bluez/{adp}"
    try:
        from dbus_fast import BusType, Message, MessageType, Variant
        from dbus_fast.aio import MessageBus
    except ImportError:  # older bleak shipped dbus_next under a different name
        try:
            from dbus_next import BusType, Message, MessageType, Variant
            from dbus_next.aio import MessageBus
        except ImportError as e:
            log(f"[improv] adapter reset unavailable (no dbus lib: {e})")
            return False
    bus = None
    try:
        bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
        for val in (False, True):
            reply = await bus.call(
                Message(
                    destination="org.bluez",
                    path=path,
                    interface="org.freedesktop.DBus.Properties",
                    member="Set",
                    signature="ssv",
                    body=["org.bluez.Adapter1", "Powered", Variant("b", val)],
                )
            )
            if reply.message_type != MessageType.METHOD_RETURN:
                log(f"[improv] adapter {path} Powered={val} rejected: {reply.body}")
                return False
            await asyncio.sleep(1.5)
        return True
    except Exception as e:  # noqa: BLE001 — recovery is best-effort; never mask the scan result
        log(f"[improv] adapter power-cycle failed ({type(e).__name__}: {e})")
        return False
    finally:
        if bus is not None:
            try:
                bus.disconnect()
            except Exception:  # noqa: BLE001
                pass


def looks_like_player(name: str) -> bool:
    n = (name or "").lower()
    return "led widget" in n or "ledmapper" in n or "widget" in n


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


# Per-rig BLE-adapter mutex. A rig has ONE Bluetooth controller shared by every
# reservation container over the host system D-Bus (bluetoothd). BLE provisioning
# is adapter-exclusive end to end: discovery (Start/StopDiscovery, refcounted
# per-sender by BlueZ) and connection setup collide when two containers run at
# once, AND — more subtly — a second container's discovery/link drops the Improv
# join-confirmation notification off the first container's still-open link at the
# moment its DUT brings up Wi-Fi (radio coex at its weakest), so the DUT joins yet
# its provisioner times out. So the whole provision is held under this flock. The
# lock dir is a host-shared bind mount (hitl-app.nix --mount /run/hitl-provision),
# making the flock a host-wide mutex across the rig's containers; only provisioning
# is serialized, while the test's network traffic to already-joined DUTs stays
# concurrent. Best-effort: no lock dir (rig not yet redeployed) ⇒ unserialized.
_ADAPTER_LOCK_PATH = os.environ.get(
    "HITL_BLE_ADAPTER_LOCK", "/run/hitl/provision-lock/adapter.lock"
)


class RigBusy(RuntimeError):
    """A rig-side BLE/AP lock stayed busy past its budget: the rig, not the DUT."""


_LOCK_POLL_S = 0.25


def _open_lock(path: str, what: str) -> int | None:
    """An fd on `path` for flock, or None (no lock dir ⇒ best-effort, unserialized)."""
    if not os.path.isdir(os.path.dirname(path)):
        return None
    try:
        return os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
    except OSError as e:
        log(f"[improv] {what} lock unavailable ({e}); proceeding unserialized")
        return None


def _try_flock(fd: int) -> bool:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def _unlock(fd: int) -> None:
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


@contextlib.contextmanager
def _adapter_lock(timeout: float | None = None):
    """Hold the per-rig BLE-adapter mutex for the enclosed provisioning.

    `timeout` (s) bounds the wait: past it, RigBusy (the fd is closed, nothing held).
    None waits as long as it takes, as before."""
    fd = _open_lock(_ADAPTER_LOCK_PATH, "adapter")
    if fd is None:
        yield
        return
    t0 = time.monotonic()
    log("[improv] acquiring rig BLE-adapter lock (serialize provisioning)…")
    if timeout is None:
        fcntl.flock(fd, fcntl.LOCK_EX)
    else:
        while not _try_flock(fd):
            if time.monotonic() - t0 >= timeout:
                os.close(fd)
                raise RigBusy(f"rig BLE adapter lock busy for {time.monotonic() - t0:.0f}s")
            time.sleep(_LOCK_POLL_S)
    log(f"[improv] adapter lock held (waited {time.monotonic() - t0:.1f}s)")
    try:
        yield
    finally:
        _unlock(fd)


# Per-rig AP-EXCLUSIVE bandwidth mutex. Every DUT on a rig associates to ONE AP on ONE
# 2.4 GHz radio/channel (the C6 is 2.4-only; rig-1/rig-2 host the AP on the onboard
# brcmfmac FullMAC radio, which has NO airtime-fairness lever). Under concurrent
# multi-DUT load a sibling DUT's traffic starves the channel, breaking cross-DUT
# isolation. The DHCP-join at the tail of provisioning is one casualty: the DUT
# completes the WPA 4-way then sends DHCP DISCOVERs, but the AP's DHCP OFFER goes out
# as a broadcast/group frame that is never 802.11-ACKed, so it is dropped FIRST under a
# sibling's airtime and the join times out. This lock lets a DUT claim the AP's airtime
# exclusively across ONLY that window; everything else stays concurrent.
#
# NO HOLD-AND-WAIT (deadlock-freedom): provisioning never WAITS for one of the two
# locks while holding the other (_provision_locks). It waits for the adapter lock
# holding nothing, then only TRIES the AP lock; if a bench holds the air it lets the
# adapter go and backs off. The mesh tests do take the adapter lock while holding the
# AP lock (their BLE phases: mesh_ble_gateway, mesh_ble_hold), so a provisioner that
# held the adapter while waiting for the AP closed a cycle with them, and it also kept
# every other BLE user on the rig waiting behind a lock it wasn't using (kiosk's
# improv check sat 200 s on an idle link behind mesh_smoke's AP hold). Same
# best-effort contract as the adapter lock: no lock dir (rig not yet redeployed) ⇒
# unserialized. flock
# auto-releases on fd-close/process-exit, so a crashed/killed provisioner can't strand
# it. The lock dir is a host-shared bind mount (hitl-app.nix), making the flock a
# host-wide mutex across the rig's reservation containers.
_AP_LOCK_PATH = os.environ.get("HITL_AP_LOCK", "/run/hitl/ap-lock/ap.lock")


@contextlib.asynccontextmanager
async def _ap_lock(reason: str = "", timeout: float | None = None):
    """Hold the per-rig AP-exclusive bandwidth mutex for the enclosed block.

    Polled with asyncio.sleep, so the event loop keeps running while a sibling holds
    the air, and a cancelled or timed-out wait leaves nothing behind (a blocking flock
    in an executor thread would go on to take the lock after its waiter gave up).
    `timeout` (s) bounds the wait: past it, RigBusy. Best-effort: no lock dir ⇒ yields
    immediately, unserialized.
    """
    fd = _open_lock(_AP_LOCK_PATH, "AP")
    if fd is None:
        yield
        return
    t0 = time.monotonic()
    log(f"[improv] acquiring rig AP-exclusive lock ({reason})…")
    try:
        while not _try_flock(fd):
            if timeout is not None and time.monotonic() - t0 >= timeout:
                raise RigBusy(f"rig AP lock busy for {time.monotonic() - t0:.0f}s")
            await asyncio.sleep(_LOCK_POLL_S)
    except BaseException:
        os.close(fd)
        raise
    log(f"[improv] AP lock held (waited {time.monotonic() - t0:.1f}s)")
    try:
        yield
    finally:
        _unlock(fd)


_BACKOFF_S = (1.0, 3.0)  # jittered pause after finding the air taken


@contextlib.asynccontextmanager
async def _provision_locks(deadline: float | None = None):
    """Hold BOTH the adapter and the AP lock, never waiting for one while holding the
    other (see NO HOLD-AND-WAIT above). `deadline` is a time.monotonic() instant;
    past it, RigBusy names the lock that kept us out. None waits indefinitely."""

    def left() -> float | None:
        return None if deadline is None else max(0.0, deadline - time.monotonic())

    t0 = time.monotonic()
    last_note = 0.0
    while True:
        with _adapter_lock(timeout=left()):
            ap = _open_lock(_AP_LOCK_PATH, "AP")
            if ap is None:
                yield
                return
            if _try_flock(ap):
                log(f"[improv] AP lock held too (waited {time.monotonic() - t0:.1f}s in all)")
                try:
                    yield
                finally:
                    _unlock(ap)
                return
            os.close(ap)
        # The air is taken (a bench or a mesh test holds the AP lock): the adapter is
        # released above, so the rig's other BLE users go on while we back off.
        waited = time.monotonic() - t0
        if deadline is not None and time.monotonic() >= deadline:
            raise RigBusy(f"rig AP lock busy for {waited:.0f}s (adapter released meanwhile)")
        if waited - last_note >= 15.0 or last_note == 0.0:
            log(f"[improv] AP lock busy; released the adapter lock, retrying ({waited:.0f}s)")
            last_note = waited or 0.001
        pause = random.uniform(*_BACKOFF_S)
        if deadline is not None:
            pause = min(pause, max(0.0, deadline - time.monotonic()))
        await asyncio.sleep(pause)


async def find(address: str | None, name_filter: str, scan_seconds: float, name_wait: float = 8.0):
    """Scan for the Improv DUT, preferring a fully-advertised (named) device.

    The firmware puts the device NAME in the BLE scan response, while only the
    flags + 128-bit Improv service UUID ride in the primary advertising packet
    (firmware/player_app/improv_ble.cpp). So a device we match by service UUID
    but whose `name` is still empty is one we caught mid-advertise — its scan
    response hasn't landed yet, i.e. we pounced before it settled. Re-scan for up
    to `name_wait` seconds to let the name resolve before falling back to a
    nameless hit, so we connect to a board that is actually up and advertising.

    NOTE (FUG-94): this name-wait gate is defence-in-depth, NOT the deflaker. The
    connect flake is independent of whether the name had resolved (it fails at the
    same ~50% rate on a fully-named, settled advertisement), and in practice the
    scan-response name resolves within ~200 ms so a name-less match is rare. The
    `_connect` rapid-retry loop is what actually deflaked provisioning. Keep this
    gate anyway — it's cheap and still avoids pouncing on a half-advertised board.
    """
    waited = 0.0
    nameless = None
    while True:
        found = await BleakScanner.discover(
            timeout=scan_seconds, return_adv=True, **_adapter_kwargs()
        )
        for addr, (dev, adv) in found.items():
            nm = dev.name or ""
            if address:
                if addr.lower() != address.lower():
                    continue
            else:
                if name_filter and name_filter.lower() not in nm.lower():
                    continue
                is_improv = SVC.lower() in [u.lower() for u in (adv.service_uuids or [])]
                if not (is_improv or looks_like_player(nm)):
                    continue
            if nm:
                return dev, nm
            nameless = (dev, nm)  # remember, but keep looking for a named sighting
        waited += scan_seconds
        if nameless is None or waited >= name_wait:
            break
        log("[improv] device seen without a name yet (scan-response race); re-scanning…")
    return nameless if nameless else (None, None)


async def _connect(
    dev,
    tries: int,
    connect_timeout: float,
    rescan_timeout: float = 8.0,
    disconnected_callback=None,
    **client_kwargs,
):
    """Open a BLE link to the DUT, retrying transient connect failures.

    `client_kwargs` go to every BleakClient built. `disconnected_callback` tells a caller
    holding the link open that it dropped: only the link this returns, never one that
    failed on the way here. BlueZ reports a connection that fails to establish (its first
    packet lost on the air) as connected, then disconnected; bleak runs the callback for
    that, retries inside connect() (le-connection-abort-by-local) and returns a good link.
    ble_rename took that for a dropped link and hung up on a lamp that was answering.

    The FIRST connect to a freshly-(re)booted C6 fails ~half the time with a
    message-less connect timeout (bleak gives up after `connect_timeout` and the
    link never reaches connected=True). This is a TRANSIENT, PER-ATTEMPT BLE
    connection-establishment failure — NOT a WiFi/BLE-coexistence effect. Measured
    on the erase-fs first-provision boot (FUG-94), where there is NO WiFi
    association to contend with (`WiFi.begin` is gated off with no stored creds —
    only an idle soft-AP beacons): the failure rate is ~50% AND is independent of
    how long the board has been advertising — a fully-settled, name-resolved board
    at ~8 s post-advertising still fails at the same rate. So retrying RAPIDLY
    within one boot rides it out, while reboot-gated single tries do not (a reboot
    just re-rolls the same per-attempt coin; observed originally: 3 reboot-gated
    retries all lost). THIS RETRY LOOP is the load-bearing half of the FUG-61 fix —
    find()'s name-wait gate is cheap defence-in-depth, not the deflaker, so don't
    "simplify" this loop away. Returns a connected BleakClient or raises the last
    transport error after `tries` attempts. The link-level mechanism (peripheral
    CONNECT_IND unanswered vs a central/BlueZ stall on the shared host adapter) is
    unconfirmed pending HCI capture — see the FUG-94 entry in pi/hitl/WORKLOG.md.

    Each retry RE-DISCOVERS the device by address: after a failed connect BlueZ
    drops the device object from its cache, so reusing the same handle raises
    "device '…' not found". Re-scanning gets a fresh handle and confirms the
    board is still advertising before we try again.
    """
    address = dev.address
    last: Exception | None = None
    for i in range(1, tries + 1):
        if dev is None:
            dev = await BleakScanner.find_device_by_address(
                address, timeout=rescan_timeout, **_adapter_kwargs()
            )
            if dev is None:
                last = BleakError(f"device {address} not advertising on rescan")
                log(f"[improv] connect {i}/{tries}: {last}")
                if i < tries:
                    await asyncio.sleep(1.0)
                continue
        up: list[bool] = []  # set once this try's link is the one we return
        kwargs = dict(client_kwargs)
        if disconnected_callback is not None:
            kwargs["disconnected_callback"] = lambda c, up=up: up and disconnected_callback(c)
        client = BleakClient(dev, timeout=connect_timeout, **_adapter_kwargs(), **kwargs)
        try:
            # bleak's own timeout covers the connect; the outer bound also covers the
            # service resolution it waits for (BlueZ can leave that without a reply).
            await asyncio.wait_for(client.connect(), connect_timeout + GATT_OP_TIMEOUT_S)
            up.append(True)  # before the check: a drop from here on is the caller's
            if client.is_connected:
                return client
            up.clear()
            raise BleakError("connect returned but link is not up")
        except _TRANSPORT_ERRORS as e:
            last = e
            msg = str(e) or "(no message — likely a connect timeout)"
            log(f"[improv] connect {i}/{tries} failed: {type(e).__name__}: {msg}")
            try:
                # tear down any half-open link before retrying
                await asyncio.wait_for(client.disconnect(), DISCONNECT_TIMEOUT_S)
            except Exception:
                pass
            dev = None  # BlueZ has dropped it; force a fresh rediscover next try
            if i < tries:
                await asyncio.sleep(1.5)
    raise last if last is not None else BleakError("connect failed")


async def provision(
    ssid,
    password,
    address,
    name_filter,
    scan_seconds,
    timeout,
    connect_tries: int = 5,
    connect_timeout: float = 12.0,
    lock_deadline: float | None = None,
    progress: dict | None = None,
):
    """`lock_deadline` (a time.monotonic() instant) bounds the wait for the rig's BLE
    adapter + AP locks; past it the result is a rig-side failure (rig_side=True).
    `progress["phase"]` reads "locks" until both are held, then "provision"."""
    progress = progress if progress is not None else {}
    progress["phase"] = "locks"
    done = asyncio.Event()
    got_result = asyncio.Event()
    # ack_t/answer_t: the RPC write's ack -> the device's answer (result, PROVISIONED or
    # error), the latency the Improv budgets are defined on (join_s in the JSON).
    state = {"urls": None, "error": None, "state": None, "ack_t": None, "answer_t": None}
    # The link can die silently mid-join: both ends stop hearing each other and time it
    # out together, the board's supervision timeout (20 s during a join) later, with
    # nothing on either side's HCI first (seen on rig-2 in the absent-SSID wait, ~1 in
    # 10 there). The board keeps the report of a failed join nobody heard and serves it
    # to the next central (ble_ffi.rs UNDELIVERED_FAIL), so on a drop before the answer
    # we reconnect and keep waiting, as an app should. `relinks` counts those.
    lost = asyncio.Event()
    relinks = 0

    def on_disconnect(_client):
        lost.set()

    def answered():
        state["answer_t"] = state["answer_t"] or time.monotonic()

    def join_s():
        if state["ack_t"] is None:
            return None
        end = state["answer_t"] if state["answer_t"] is not None else time.monotonic()
        return round(end - state["ack_t"], 2)

    def on_result(_sender, data):
        log(f"[improv] <- RPC_RESULT {bytes(data).hex()}")
        state["urls"] = parse_result(bytes(data))
        answered()
        got_result.set()
        done.set()

    def on_error(_sender, data):
        code = data[0] if data else 0
        log(f"[improv] <- ERROR {bytes(data).hex()} (code={code})")
        if code != 0:
            state["error"] = error_name(code, data[1] if len(data) > 1 else 0)
            answered()
            done.set()

    def on_state(_sender, data):
        state["state"] = data[0] if data else None
        log(f"[improv] <- STATE {bytes(data).hex()}")
        # PROVISIONED is the spec success signal; the firmware sends it (right
        # after the RPC result) and then immediately drops BLE to go STA-only, so
        # completing here — not only on RPC_RESULT — is what makes the join
        # deterministic instead of racing the disconnect.
        if state["state"] == STATE_PROVISIONED:
            answered()
            done.set()

    client = None
    device = None
    try:
        # Hold the per-rig BLE-adapter lock across the ENTIRE provisioning, not just
        # discover+connect. The Improv join-confirmation (the RPC_RESULT carrying the
        # DUT's redirect URL + the PROVISIONED state) is a load-bearing check — it
        # proves the firmware's ImprovBLE path actually reported the join, so the test
        # must keep waiting for it, not infer the join out-of-band. But that reply
        # arrives over the still-open BLE link at the exact moment the C6 brings up
        # Wi-Fi (radio coex at its weakest), and a SECOND container discovering /
        # holding a link on the shared controller reliably drops it — the DUT joins
        # (DHCP lease appears) yet its notification never lands, so the provisioner
        # times out. Only ONE genuinely-exclusive thing is happening here (BLE
        # provisioning on the one adapter), so serialize the whole of it per rig; the
        # AP stays up throughout and every OTHER container step — the test's WSS/HTTP
        # traffic to already-joined DUTs over the network — still runs concurrently.
        # Best-effort: no lock dir (rig not redeployed) ⇒ unserialized, as before.
        # Both rig locks for the whole provision (adapter: one BLE controller; AP: the
        # DHCP-join airtime), taken without hold-and-wait (_provision_locks). Holding
        # the AP lock from before the scan, rather than only around the join, is what
        # keeps a connected link from sitting idle while a bench holds the air.
        async with _provision_locks(lock_deadline):
            progress["phase"] = "provision"
            dev, nm = await find(address, name_filter, scan_seconds)
            if dev is None:
                # An empty scan can mean the controller wedged (a stale connection
                # handle blocks LE scanning). We hold the rig's adapter lock here, so
                # it's safe to reset: power-cycle the adapter and re-scan ONCE before
                # giving up — self-heals the wedge that otherwise reds the whole netstack
                # lane until a manual `systemctl restart bluetooth`.
                if await _reset_adapter():
                    log("[improv] scan empty — power-cycled the BLE adapter, re-scanning…")
                    dev, nm = await find(address, name_filter, scan_seconds)
                if dev is None:
                    return {"ok": False, "error": "no Improv device found in scan"}
            device = {"name": nm, "address": dev.address}
            log(f"[improv] provisioning {nm} ({dev.address}) ssid={ssid!r}")
            client = await _connect(
                dev, connect_tries, connect_timeout, disconnected_callback=on_disconnect
            )
            log(f"[improv] connected={client.is_connected}")

            async def subscribe(c):
                # Subscribe BEFORE writing so the reply is never missed.
                await asyncio.wait_for(c.start_notify(CH_RPC_RESULT, on_result), GATT_OP_TIMEOUT_S)
                await asyncio.wait_for(c.start_notify(CH_ERROR, on_error), GATT_OP_TIMEOUT_S)
                try:
                    await asyncio.wait_for(c.start_notify(CH_STATE, on_state), GATT_OP_TIMEOUT_S)
                    log("[improv] subscribed STATE/ERROR/RESULT")
                except Exception as e:
                    log(f"[improv] STATE subscribe failed: {type(e).__name__}: {e}")

            await subscribe(client)
            rpc = build_wifi_rpc(ssid, password)
            # Never the bytes: the packet carries the Wi-Fi password in clear.
            log(f"[improv] -> RPC_CMD wifi-settings ({len(rpc)} bytes)")
            # The AP lock is already held (above): the RPC write makes the DUT bring up
            # Wi-Fi and DHCP-DISCOVER, and its AP's DHCP OFFER (a broadcast, never
            # 802.11-ACKed) is the frame a sibling DUT's airtime starves first.
            await asyncio.wait_for(
                client.write_gatt_char(CH_RPC_CMD, rpc, response=True), GATT_OP_TIMEOUT_S
            )
            state["ack_t"] = time.monotonic()
            log("[improv] write ack; awaiting join…")
            deadline = time.monotonic() + timeout
            while not done.is_set():
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                waiters = [
                    asyncio.ensure_future(done.wait()),
                    asyncio.ensure_future(lost.wait()),
                ]
                try:
                    await asyncio.wait(waiters, timeout=left, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for w in waiters:
                        w.cancel()
                if done.is_set() or not lost.is_set():
                    continue
                # The link dropped before the answer: reconnect and keep waiting.
                lost.clear()
                relinks += 1
                log(f"[improv] link lost {join_s()} s into the join; reconnecting ({relinks})")
                if relinks > 3:
                    break
                try:
                    client = await _connect(
                        dev, 2, connect_timeout, disconnected_callback=on_disconnect
                    )
                    await subscribe(client)
                    # A report sent while no central was there: the board serves it to
                    # the new link's reads (a notification only comes for a later one).
                    on_error(
                        None,
                        await asyncio.wait_for(client.read_gatt_char(CH_ERROR), GATT_OP_TIMEOUT_S),
                    )
                    on_state(
                        None,
                        await asyncio.wait_for(client.read_gatt_char(CH_STATE), GATT_OP_TIMEOUT_S),
                    )
                except _TRANSPORT_ERRORS as e:
                    log(f"[improv] reconnect failed: {type(e).__name__}: {e}")
                    lost.set()  # try again while the budget lasts
                    await asyncio.sleep(1.0)
            if not done.is_set():
                if state["state"] != STATE_PROVISIONED:
                    return {
                        "ok": False,
                        "error": "timed out waiting for the player to join",
                        "device": device,
                        "join_s": join_s(),  # the elapsed budget at give-up
                        "relinks": relinks,
                    }
            if state["state"] == STATE_PROVISIONED and state["urls"] is None:
                # PROVISIONED and the RPC result (the redirect URL) are separate
                # notifications, state first, and the result can land a connection
                # event or more later (the firmware re-sends both every 400 ms).
                # Returning on the state alone raced it: "no redirect URL" with the
                # board joined. The app completes on the result (web/src/net/improv.ts).
                try:
                    await asyncio.wait_for(got_result.wait(), 3.0)
                except asyncio.TimeoutError:
                    pass
    except RigBusy as e:
        return {"ok": False, "rig_side": True, "error": f"rig BLE stalled: {e}", "device": device}
    except _TRANSPORT_ERRORS as e:
        # The board tears BLE down the instant it joins (soft-AP off, STA-only),
        # so a disconnect *after* we've seen PROVISIONED (or the redirect URL) is
        # the normal end of a successful provision — not a failure. Anything else
        # (notably a connect/GATT timeout, which arrives here as a message-less
        # TimeoutError) is a real transport error; report it precisely rather
        # than as a bare "TimeoutError: ".
        if state["state"] != STATE_PROVISIONED and state["urls"] is None:
            msg = str(e) or "(no message — likely a connect/GATT timeout)"
            return {
                "ok": False,
                "error": f"BLE transport failed: {type(e).__name__}: {msg}",
                "device": device,
            }
    finally:
        if client is not None:
            try:
                await asyncio.wait_for(client.disconnect(), DISCONNECT_TIMEOUT_S)
            except Exception:
                pass
    if state["error"]:
        return {
            "ok": False,
            "error": state["error"],
            "device": device,
            "join_s": join_s(),
            "relinks": relinks,
        }
    return {
        "ok": True,
        "urls": state["urls"],
        "state": state["state"],
        "device": device,
        "join_s": join_s(),
        "relinks": relinks,
    }


def deadline_result(progress: dict, deadline: float) -> dict:
    """The JSON for a provision cut off by --deadline: rig-side if it never got the
    rig's BLE adapter + AP locks (the DUT was never contacted), else a plain failure."""
    if progress.get("phase", "locks") == "locks":
        return {
            "ok": False,
            "rig_side": True,
            "error": f"rig BLE stalled: still waiting for the rig's BLE adapter/AP locks "
            f"after {deadline:.0f}s",
        }
    return {"ok": False, "error": f"provision overran its {deadline:.0f}s deadline"}


def main() -> int:
    ap = argparse.ArgumentParser(prog="hitl_improv")
    sub = ap.add_subparsers(dest="cmd", required=True)
    pr = sub.add_parser("provision")
    pr.add_argument("--ssid", required=True)
    pr.add_argument("--pass", dest="password", default="")
    pr.add_argument("--address", help="target this BLE address (else scan for the Improv service)")
    pr.add_argument("--name", default="", help="only match devices whose name contains this")
    pr.add_argument("--scan-seconds", type=float, default=8.0)
    pr.add_argument("--timeout", type=float, default=60.0)
    pr.add_argument(
        "--connect-tries", type=int, default=5, help="rapid BLE connect retries within one attempt"
    )
    pr.add_argument("--connect-timeout", type=float, default=12.0, help="per-connect timeout (s)")
    pr.add_argument(
        "--deadline",
        type=float,
        default=None,
        help="wall-clock budget (s) for the whole provision, kept under the caller's ssh "
        "limit so this always answers with JSON instead of being killed mid-run (the "
        "remote process would outlive the killed ssh, still holding the rig's locks). "
        "Running out while still waiting for the rig's locks is reported rig-side.",
    )
    pr.add_argument(
        "--lock-wait",
        type=float,
        default=0.0,
        help="seconds to wait for the rig's BLE-adapter + AP locks, on top of --deadline "
        "(which then starts counting once both are held). Past it the result is rig-side "
        "(rig BLE stalled). 0: the lock wait shares --deadline, as before.",
    )
    a = ap.parse_args()
    progress: dict = {}

    async def bounded() -> dict:
        coro = provision(
            a.ssid,
            a.password,
            a.address,
            a.name,
            a.scan_seconds,
            a.timeout,
            a.connect_tries,
            a.connect_timeout,
            lock_deadline=time.monotonic() + a.lock_wait if a.lock_wait > 0 else None,
            progress=progress,
        )
        if a.deadline is None:
            return await coro
        total = a.deadline + max(0.0, a.lock_wait)
        try:
            return await asyncio.wait_for(coro, total)
        except asyncio.TimeoutError:
            return deadline_result(progress, total)

    try:
        result = asyncio.run(bounded())
    except Exception as e:  # noqa: BLE001 — report to the harness as a failed result
        result = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    print(json.dumps(result), flush=True)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
