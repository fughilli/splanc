"""The rig's BLE-adapter lock, held with a bounded wait that is measured and reported.

Every Improv provisioning on a rig takes this host-wide flock (hitl_improv._adapter_lock)
for its whole run, so a script that drives a DUT over BLE (mesh_ble_gateway.py) can sit
behind several of them when the rig serves more than one HITL run. That wait used to be
silent and counted against the driver's ssh limit: a test could time out with the DUT
never contacted, and nothing in the log said why. Here the wait is timed and bounded on
its own (`timeout_s`), and the caller starts its run budget only once the lock is held.

Pure stdlib (no bleak), so it ships to the rig with the script and unit-tests on the host.
"""

from __future__ import annotations

import fcntl
import os
import time
from contextlib import contextmanager
from typing import Callable, Iterator

# How long an Improv provisioning may wait for the rig's BLE-adapter + AP locks before
# the wait counts as a rig failure (`rig BLE stalled`, RIG_DOWN). The AP lock is held by
# other tests' measurement bodies, and the mesh tests hold it for their whole run:
# mesh_smoke held it about 11 minutes on hitl-rig-2 (2026-12-17 21:01-21:12Z), while
# provisioning gave up after 170-230 s. Those failures were contention, not a down rig.
# The bound sits above the longest hold. Every holder heartbeats, and its flock is released
# when its process dies, so a wait this long means a stuck holder.
PROVISION_LOCK_WAIT_S = 1200.0


class LockWaitExceeded(Exception):
    """The adapter lock stayed held by others for longer than the wait bound."""

    def __init__(self, waited_s: float):
        super().__init__(f"rig BLE-adapter lock still held by another run after {waited_s:.0f} s")
        self.waited_s = waited_s


class LockHeld:
    """What `timed_adapter_lock` yields: how long the wait was (None: no lock on this rig)."""

    def __init__(self, waited_s: float | None):
        self.waited_s = waited_s


@contextmanager
def timed_adapter_lock(
    path: str,
    timeout_s: float,
    poll_s: float = 0.5,
    log: Callable[[str], None] = lambda _m: None,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
) -> Iterator[LockHeld]:
    """Hold the flock at `path` for the enclosed block. Best-effort like the provisioning
    lock: no lock dir (a rig not yet redeployed) means unserialized, `waited_s` None. Raises
    LockWaitExceeded once `timeout_s` passes without the lock."""
    d = os.path.dirname(path)
    fd = None
    if os.path.isdir(d):
        try:
            fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
        except OSError as e:
            log(f"[ble-lock] adapter lock unavailable ({e}); proceeding unserialized")
    if fd is None:
        yield LockHeld(None)
        return
    t0 = clock()
    announced = False
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                waited = clock() - t0
                if not announced:
                    log(
                        "[ble-lock] rig BLE-adapter lock busy (another run is provisioning); waiting"
                    )
                    announced = True
                if waited >= timeout_s:
                    raise LockWaitExceeded(waited)
                sleep(poll_s)
        waited = clock() - t0
        log(f"[ble-lock] adapter lock held (waited {waited:.1f} s)")
        try:
            yield LockHeld(round(waited, 1))
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def ssh_limit_s(run_budget_s: float, lock_timeout_s: float, margin_s: float = 60.0) -> float:
    """The driver's ssh limit: the script bounds the lock wait and the run itself, so the
    outer limit only has to cover both plus scan/connect slack and the ssh round trip."""
    return run_budget_s + lock_timeout_s + margin_s
