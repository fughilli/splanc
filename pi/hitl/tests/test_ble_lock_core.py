"""ble_lock_core: the rig BLE-adapter lock is waited for with a bound, the wait is measured,
and the driver's ssh limit leaves room for both the wait and the run."""

import fcntl
import os

import pytest
from ble_lock_core import LockWaitExceeded, ssh_limit_s, timed_adapter_lock


class FakeClock:
    def __init__(self):
        self.t = 100.0

    def __call__(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


def test_free_lock_is_taken_at_once(tmp_path):
    clock = FakeClock()
    with timed_adapter_lock(str(tmp_path / "a.lock"), 60, clock=clock, sleep=clock.sleep) as held:
        assert held.waited_s == 0.0


def test_busy_lock_wait_is_measured_and_logged(tmp_path):
    path = str(tmp_path / "a.lock")
    other = os.open(path, os.O_CREAT | os.O_RDWR)
    fcntl.flock(other, fcntl.LOCK_EX)
    clock = FakeClock()
    logs: list[str] = []

    def sleep(s: float) -> None:
        clock.sleep(s)
        if clock.t >= 130.0:  # the other run finishes provisioning after 30 s
            fcntl.flock(other, fcntl.LOCK_UN)

    with timed_adapter_lock(path, 600, poll_s=1.0, log=logs.append, clock=clock, sleep=sleep) as h:
        assert h.waited_s == 30.0
    os.close(other)
    assert any("busy" in m for m in logs)
    assert any("waited 30.0 s" in m for m in logs)


def test_wait_past_the_bound_raises_with_the_wait(tmp_path):
    path = str(tmp_path / "a.lock")
    other = os.open(path, os.O_CREAT | os.O_RDWR)
    fcntl.flock(other, fcntl.LOCK_EX)
    clock = FakeClock()
    with pytest.raises(LockWaitExceeded) as e:
        with timed_adapter_lock(path, 45, poll_s=5.0, clock=clock, sleep=clock.sleep):
            pytest.fail("ran without the lock")
    os.close(other)
    assert e.value.waited_s >= 45
    assert "still held by another run" in str(e.value)


def test_lock_is_released_after_the_block(tmp_path):
    path = str(tmp_path / "a.lock")
    clock = FakeClock()
    with timed_adapter_lock(path, 60, clock=clock, sleep=clock.sleep):
        pass
    fd = os.open(path, os.O_RDWR)
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)  # would raise if still held
    os.close(fd)


def test_no_lock_dir_runs_unserialized(tmp_path):
    with timed_adapter_lock(str(tmp_path / "missing" / "a.lock"), 60) as held:
        assert held.waited_s is None


def test_ssh_limit_covers_wait_and_run():
    # mesh_gateway's ble phase: 12 rounds x 1.5 s + 180 s, lock wait bound 900 s.
    assert ssh_limit_s(198, 900) == 198 + 900 + 60
    assert ssh_limit_s(198, 900) > 198 + 900
