"""Unit guards for the per-rig AP-EXCLUSIVE bandwidth lock (airtime isolation).

Every DUT on a rig shares ONE AP on ONE 2.4 GHz channel with no airtime-fairness
lever, so under concurrent multi-DUT load a sibling's traffic starves the channel
and breaks cross-DUT isolation (provision-phase DHCP-OFFER timeouts; throughput /
TLS-latency starvation). Two flock-based holders take the air exclusively for only
the airtime-critical phase:

  * hitl_improv._ap_lock  — the in-container provision DHCP-join window.
  * hitl_client.ap_lock   — the runner-side bandwidth-heavy test bodies, held on the
    rig over ssh (the traffic is driven from the runner, so its lock must live on the
    rig, like the flash lock).

Both are best-effort (no lock dir ⇒ unserialized) and rely on flock's auto-release
on fd-close/process-exit as the unconditional guard. These run offline — no rig, no
ssh: the runner-side holder is exercised by running its real holder script LOCALLY
(the same python the container runs), and the ssh transport is stubbed out.
"""

import asyncio
import fcntl
import importlib
import os
import shlex
import subprocess
import sys
import time
import types

import pytest


def _install_bleak_stub() -> None:
    """hitl_improv imports bleak at module load; stub it so we can import offline.

    This file's tests only exercise _ap_lock (no BLE scan/connect), so a bare stub is
    enough here. test_improv_find re-points hitl_improv's bleak bindings to its own
    functional stub in its module body, so no matter which file imports hitl_improv
    first, the BLE tests there still get their stub (import order can't poison them)."""
    if "bleak" not in sys.modules:
        bleak = types.ModuleType("bleak")

        class _Stub:  # placeholder BleakClient/BleakScanner
            pass

        bleak.BleakClient = _Stub
        bleak.BleakScanner = _Stub
        exc = types.ModuleType("bleak.exc")

        class BleakError(Exception):
            pass

        exc.BleakError = BleakError
        bleak.exc = exc
        sys.modules["bleak"] = bleak
        sys.modules["bleak.exc"] = exc


_install_bleak_stub()
# importlib (not a top-level `import hitl_improv`) so isort can't reorder these ahead of
# the stub install above — hitl_improv's `from bleak import ...` needs the stub present.
hitl_improv = importlib.import_module("hitl_improv")
hitl_client = importlib.import_module("hitl_client")


def _held_elsewhere(path: str) -> bool:
    """True if `path`'s flock is currently held: an independent LOCK_NB acquire fails.

    flock treats file descriptors from separate open() calls independently and they
    DO conflict, so this reports a lock held via any other fd — including one held in
    this same process by the code under test."""
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(fd, fcntl.LOCK_UN)
        return False
    except OSError:
        return True
    finally:
        os.close(fd)


# --- hitl_improv._ap_lock (in-container provision DHCP-join window) -----------------


def test_improv_ap_lock_best_effort_when_absent(monkeypatch, tmp_path):
    # No lock dir (rig not yet redeployed) ⇒ the context yields, no error, nothing held.
    monkeypatch.setattr(hitl_improv, "_AP_LOCK_PATH", str(tmp_path / "absent" / "ap.lock"))

    async def go():
        async with hitl_improv._ap_lock("join"):
            return "ran"

    assert asyncio.run(go()) == "ran"


def test_improv_ap_lock_holds_then_releases(monkeypatch, tmp_path):
    d = tmp_path / "ap-lock"
    d.mkdir()
    lock = str(d / "ap.lock")
    monkeypatch.setattr(hitl_improv, "_AP_LOCK_PATH", lock)

    async def go():
        assert not _held_elsewhere(lock)
        async with hitl_improv._ap_lock("join"):
            assert _held_elsewhere(lock)  # exclusive while inside
        assert not _held_elsewhere(lock)  # released on exit

    asyncio.run(go())


def test_improv_ap_lock_releases_on_exception(monkeypatch, tmp_path):
    d = tmp_path / "ap-lock"
    d.mkdir()
    lock = str(d / "ap.lock")
    monkeypatch.setattr(hitl_improv, "_AP_LOCK_PATH", lock)

    async def go():
        async with hitl_improv._ap_lock("join"):
            raise RuntimeError("boom")

    try:
        asyncio.run(go())
    except RuntimeError:
        pass
    assert not _held_elsewhere(lock)  # the finally released it even on error


# --- the runner-side holder script (hitl_client._ap_holder_script) ------------------


def _run_holder(lock_dir: str, hb_timeout: float, **popen_kw) -> subprocess.Popen:
    script = hitl_client._ap_holder_script(lock_dir, hb_timeout)
    return subprocess.Popen(
        ["python3", "-c", script],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        bufsize=1,
        **popen_kw,
    )


def test_holder_unserialized_when_dir_absent(tmp_path):
    p = _run_holder(str(tmp_path / "absent"), 5.0)
    out, _ = p.communicate(input="", timeout=5)
    assert out.strip() == "UNSERIALIZED"
    assert p.returncode == 0


def test_holder_acquires_and_releases_on_eof(tmp_path):
    d = tmp_path / "ap-lock"
    d.mkdir()
    lock = str(d / "ap.lock")
    p = _run_holder(str(d), 5.0)
    assert p.stdout.readline().strip() == "WAIT"
    assert p.stdout.readline().strip() == "HELD"
    assert _held_elsewhere(lock)  # holder holds it
    p.stdin.close()  # EOF ⇒ clean release
    p.wait(timeout=5)
    assert not _held_elsewhere(lock)


def test_holder_releases_on_heartbeat_gap(tmp_path):
    # Crash-safety: with no heartbeats fed, the holder must self-release within ~hb
    # (this is what frees the lock when the driving test is killed).
    d = tmp_path / "ap-lock"
    d.mkdir()
    lock = str(d / "ap.lock")
    p = _run_holder(str(d), 1.0)
    assert p.stdout.readline().strip() == "WAIT"
    assert p.stdout.readline().strip() == "HELD"
    assert _held_elsewhere(lock)
    p.wait(timeout=5)  # no heartbeat over stdin ⇒ select() times out ⇒ exits
    assert not _held_elsewhere(lock)


def test_holder_mutual_exclusion(tmp_path):
    # Two holders on the same dir: the second blocks at WAIT until the first releases.
    d = tmp_path / "ap-lock"
    d.mkdir()
    first = _run_holder(str(d), 5.0)
    assert first.stdout.readline().strip() == "WAIT"
    assert first.stdout.readline().strip() == "HELD"
    second = _run_holder(str(d), 5.0)
    assert second.stdout.readline().strip() == "WAIT"
    # second is now blocked in flock(); it must NOT reach HELD while first holds it.
    try:
        second.wait(timeout=1.0)
        raise AssertionError("second holder should still be blocked on the flock")
    except subprocess.TimeoutExpired:
        pass
    first.stdin.close()  # release the first
    first.wait(timeout=5)
    assert second.stdout.readline().strip() == "HELD"  # second now acquires
    second.stdin.close()
    second.wait(timeout=5)


# --- Reservation.ap_lock end-to-end, with ssh stubbed to run the holder locally -----


def _local_ssh_popen(monkeypatch):
    """Make ap_lock's ssh run the holder LOCALLY: intercept the argv it builds and
    exec its last element (the remote 'python3 -c <holder>') on this host instead."""
    real_popen = subprocess.Popen

    def fake(argv, **kw):
        remote_cmd = argv[-1]  # 'python3 -c <shell-quoted holder>'
        return real_popen(shlex.split(remote_cmd), **kw)

    monkeypatch.setattr(hitl_client.subprocess, "Popen", fake)


def _mk_res() -> "hitl_client.Reservation":
    r = hitl_client.Reservation()
    r.user, r.host, r.port, r._keyfile = "u", "h", 22, "/dev/null"
    return r


def test_reservation_ap_lock_unserialized_when_absent(monkeypatch, tmp_path):
    _local_ssh_popen(monkeypatch)
    r = _mk_res()
    ran = []
    with r.ap_lock("x", lock_dir=str(tmp_path / "absent")):  # must not hang
        ran.append(True)
    assert ran == [True]


def test_reservation_ap_lock_holds_and_releases(monkeypatch, tmp_path):
    _local_ssh_popen(monkeypatch)
    d = tmp_path / "ap-lock"
    d.mkdir()
    lock = str(d / "ap.lock")
    r = _mk_res()
    with r.ap_lock("bench", heartbeat=1.0, lock_dir=str(d)):
        assert _held_elsewhere(lock)  # airtime held across the body
    assert not _held_elsewhere(lock)  # released on context exit


# --- bounded waits and no hold-and-wait (kiosk_netstack's 200 s rig-1 stall) --------


def _locks(monkeypatch, tmp_path):
    for sub in ("provision-lock", "ap-lock"):
        (tmp_path / sub).mkdir()
    adapter = str(tmp_path / "provision-lock" / "adapter.lock")
    ap = str(tmp_path / "ap-lock" / "ap.lock")
    monkeypatch.setattr(hitl_improv, "_ADAPTER_LOCK_PATH", adapter)
    monkeypatch.setattr(hitl_improv, "_AP_LOCK_PATH", ap)
    monkeypatch.setattr(hitl_improv, "_LOCK_POLL_S", 0.02)
    monkeypatch.setattr(hitl_improv, "_BACKOFF_S", (0.02, 0.05))
    return adapter, ap


def _hold(path: str) -> int:
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def test_adapter_lock_wait_is_bounded_and_leaves_nothing_held(monkeypatch, tmp_path):
    adapter, _ = _locks(monkeypatch, tmp_path)
    other = _hold(adapter)
    try:
        with pytest.raises(hitl_improv.RigBusy, match="adapter lock busy"):
            with hitl_improv._adapter_lock(timeout=0.1):
                pass
    finally:
        os.close(other)
    assert not _held_elsewhere(adapter)


def test_ap_lock_wait_is_bounded_and_never_takes_the_lock_late(monkeypatch, tmp_path):
    # A blocking flock in an executor thread would take the lock after its waiter gave
    # up and hold it until the process exited. The polled wait leaves nothing behind.
    _, ap = _locks(monkeypatch, tmp_path)
    other = _hold(ap)

    async def go():
        async with hitl_improv._ap_lock("join", timeout=0.1):
            pass

    with pytest.raises(hitl_improv.RigBusy, match="AP lock busy"):
        asyncio.run(go())
    os.close(other)
    time.sleep(0.1)
    assert not _held_elsewhere(ap)


def test_provision_locks_let_the_adapter_go_while_the_air_is_taken(monkeypatch, tmp_path):
    # A bench / mesh test holds the AP lock (and may next want the adapter, as the mesh
    # BLE phases do): the provisioner must not sit on the adapter while it waits.
    adapter, ap = _locks(monkeypatch, tmp_path)
    bench = _hold(ap)
    seen_free = []

    async def watch():
        for _ in range(40):
            seen_free.append(not _held_elsewhere(adapter))
            await asyncio.sleep(0.01)

    async def go():
        w = asyncio.create_task(watch())
        with pytest.raises(hitl_improv.RigBusy, match="AP lock busy"):
            async with hitl_improv._provision_locks(time.monotonic() + 0.4):
                pass
        await w

    try:
        asyncio.run(go())
    finally:
        os.close(bench)
    assert any(seen_free), "the adapter lock was never released while waiting for the AP"
    assert not _held_elsewhere(adapter) and not _held_elsewhere(ap)


def test_provision_locks_take_both_once_the_air_frees(monkeypatch, tmp_path):
    adapter, ap = _locks(monkeypatch, tmp_path)
    bench = _hold(ap)

    async def go():
        loop = asyncio.get_running_loop()
        loop.call_later(0.15, os.close, bench)  # the bench lets go
        async with hitl_improv._provision_locks(time.monotonic() + 5.0):
            assert _held_elsewhere(adapter) and _held_elsewhere(ap)

    asyncio.run(go())
    assert not _held_elsewhere(adapter) and not _held_elsewhere(ap)


def test_provision_locks_best_effort_without_lock_dirs(monkeypatch, tmp_path):
    monkeypatch.setattr(hitl_improv, "_ADAPTER_LOCK_PATH", str(tmp_path / "x" / "a.lock"))
    monkeypatch.setattr(hitl_improv, "_AP_LOCK_PATH", str(tmp_path / "y" / "ap.lock"))

    async def go():
        async with hitl_improv._provision_locks(time.monotonic() + 0.1):
            return "ran"

    assert asyncio.run(go()) == "ran"


def test_a_deadline_hit_while_waiting_for_the_rig_locks_is_rig_side():
    r = hitl_improv.deadline_result({"phase": "locks"}, 170)
    assert r["rig_side"] and "rig BLE stalled" in r["error"] and not r["ok"]
    r = hitl_improv.deadline_result({"phase": "provision"}, 170)
    assert not r.get("rig_side") and "overran" in r["error"]


def _run_main(monkeypatch, argv: list[str], capsys) -> tuple[dict, float]:
    import json

    monkeypatch.setattr(sys, "argv", ["hitl_improv", "provision", "--ssid", "s", *argv])
    t0 = time.monotonic()
    hitl_improv.main()
    out = capsys.readouterr().out.strip().splitlines()[-1]
    return json.loads(out), time.monotonic() - t0


def test_the_lock_wait_does_not_eat_the_provision_deadline(monkeypatch, tmp_path, capsys):
    # A mesh test holds the rig's AP lock for its whole run (mesh_smoke: ~11 min on rig-2,
    # 2026-12-17). With --lock-wait the provisioner waits that out on its own budget: the
    # holder lets go after the --deadline would have run out, and it still provisions.
    adapter, ap = _locks(monkeypatch, tmp_path)
    bench = _hold(ap)
    ran = {}

    async def fake_find(address, name_filter, scan_seconds, name_wait=8.0):
        ran["provision"] = _held_elsewhere(adapter) and _held_elsewhere(ap)
        return None, ""

    monkeypatch.setattr(hitl_improv, "find", fake_find)

    async def no_reset():
        return False

    monkeypatch.setattr(hitl_improv, "_reset_adapter", no_reset)
    threading_timer = __import__("threading").Timer(0.6, os.close, args=(bench,))
    threading_timer.start()
    try:
        r, _ = _run_main(monkeypatch, ["--deadline", "0.4", "--lock-wait", "3"], capsys)
    finally:
        threading_timer.join()
    assert ran.get("provision"), "never got both locks after the holder let go"
    assert not r.get("rig_side"), r


def test_a_lock_wait_past_its_bound_is_rig_side(monkeypatch, tmp_path, capsys):
    adapter, ap = _locks(monkeypatch, tmp_path)
    bench = _hold(ap)
    try:
        r, took = _run_main(monkeypatch, ["--deadline", "5", "--lock-wait", "0.5"], capsys)
    finally:
        os.close(bench)
    assert r["rig_side"] and "rig BLE stalled" in r["error"] and not r["ok"], r
    assert took < 3.0, f"the lock wait ran past its bound ({took:.1f}s)"


def test_callers_give_the_provisioner_the_lock_wait_and_the_ssh_room_for_it():
    import provision
    from ble_lock_core import PROVISION_LOCK_WAIT_S

    seen = {}

    class Res:
        tmp = "/tmp/x"

        def ssh(self, cmd, capture=True, timeout=None):
            seen["cmd"], seen["timeout"] = cmd, timeout
            return types.SimpleNamespace(
                returncode=0, stdout='{"ok": true, "urls": ["wss://1.2.3.4/ws"]}', stderr=""
            )

    assert provision._run_provisioner(Res(), "s", "p", 60.0) == "wss://1.2.3.4/ws"
    assert f"--lock-wait {PROVISION_LOCK_WAIT_S:g}" in seen["cmd"]
    assert "--deadline 230" in seen["cmd"]
    assert seen["timeout"] >= 230 + PROVISION_LOCK_WAIT_S
    assert PROVISION_LOCK_WAIT_S >= 15 * 60, "below the mesh tests' AP-lock holds"
