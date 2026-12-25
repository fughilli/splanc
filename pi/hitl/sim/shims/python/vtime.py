"""Virtual time for the pyrite backend (HITL_PYRITE_VTIME=1): the test code's clock is the simulator's.

A 24-byte file shared by the sim, the harness and its rig-side scripts, as three native u64 microsecond counts:
  [0] Unix time at the running sim's virtual time 0
  [1] the sim's virtual time, written by its BLE peer every virtual millisecond (sim/phone.py.tmpl)
  [2] while no sim runs, the host monotonic time it stopped at (the clock then advances with the host); else 0
The clock is never ahead of the sim and at most one virtual millisecond behind it.

install() replaces time.time/time_ns/monotonic/monotonic_ns/sleep, asyncio.sleep and the timeouts of Thread.join
and asyncio.wait_for for calls made from the given files only; the standard library and third-party code (event loop
timers, socket and websocket timeouts) stay on host time.
"""

import asyncio
import mmap
import sys
import threading
import time

_time, _mono, _sleep, _asleep = time.time, time.monotonic, time.sleep, asyncio.sleep
_join, _wait_for = threading.Thread.join, asyncio.wait_for
_POLL_S = 0.01


class Clock:
    def __init__(self, path: str, create: bool = False) -> None:
        if create:
            with open(path, "wb") as f:
                f.write(bytes(24))
        with open(path, "r+b") as f:
            self._q = memoryview(mmap.mmap(f.fileno(), 24)).cast("Q")
        self._last = 0.0
        if create:
            self._q[0], self._q[2] = int(_time() * 1e6), int(_mono() * 1e6)

    def now(self) -> float:
        """Unix seconds. Never steps back."""
        epoch, vt, stopped = self._q[0], self._q[1], self._q[2]
        us = epoch + vt + (int(_mono() * 1e6) - stopped if stopped else 0)
        self._last = max(self._last, us / 1e6)
        return self._last

    def sim_started(self) -> float:
        """A sim is about to boot: returns the Unix time of its virtual time 0, which is the clock's present."""
        epoch = int(self.now() * 1e6)
        self._q[0], self._q[1], self._q[2] = epoch, 0, 0
        return epoch / 1e6

    def sim_stopped(self) -> None:
        if not self._q[2]:
            self._q[0], self._q[1], self._q[2] = self._q[0] + self._q[1], 0, int(_mono() * 1e6)

    def sleep(self, delay: float) -> None:
        if delay <= 0:
            return _sleep(delay)
        end = self.now() + delay
        while (left := end - self.now()) > 0:
            _sleep(min(max(left, 0.0005), _POLL_S))

    async def asleep(self, delay: float, result=None):
        if delay <= 0:
            return await _asleep(delay, result)
        end = self.now() + delay
        while (left := end - self.now()) > 0:
            await _asleep(min(max(left, 0.0005), _POLL_S))
        return result

    def join(self, thread: threading.Thread, timeout: float | None = None) -> None:
        """Thread.join, its timeout in sim seconds: a test runs a console window of N sim seconds on a thread and
        joins it for N plus a margin, which in host seconds is over long before a slow sim's window is.
        """
        if timeout is None:
            return _join(thread)
        end = self.now() + timeout
        while thread.is_alive() and self.now() < end:
            _join(thread, _POLL_S)

    async def wait_for(self, fut, timeout: float | None):
        """asyncio.wait_for, its timeout in sim seconds: on a slow sim, 30 host seconds of waiting for a push can be
        less than the 15 device seconds the device waits before it sends it."""
        if timeout is None or timeout <= 0:
            return await _wait_for(fut, timeout)
        task, end = asyncio.ensure_future(fut), self.now() + timeout
        try:
            while self.now() < end:
                if (await asyncio.wait({task}, timeout=_POLL_S))[0]:
                    return task.result()
        except asyncio.CancelledError:
            task.cancel()
            raise
        return await _wait_for(
            task, 0
        )  # cancels it and raises TimeoutError, or returns a result just in


def install(clock: Clock, files: tuple[str, ...], exclude: tuple[str, ...] = ()) -> None:
    """Calls from code whose file name starts with one of `files` (and is not in `exclude`) see `clock`."""
    offset = _time() - _mono()  # virtual monotonic() keeps the host's origin

    def patch(module, name, virtual):
        real = getattr(module, name)

        def f(*a, **kw):
            caller = sys._getframe(1).f_code.co_filename
            return (virtual if caller.startswith(files) and caller not in exclude else real)(
                *a, **kw
            )

        setattr(module, name, f)

    patch(time, "time", clock.now)
    patch(time, "time_ns", lambda: int(clock.now() * 1e9))
    patch(time, "monotonic", lambda: clock.now() - offset)
    patch(time, "monotonic_ns", lambda: int((clock.now() - offset) * 1e9))
    patch(time, "sleep", clock.sleep)
    patch(asyncio, "sleep", clock.asleep)
    patch(threading.Thread, "join", clock.join)
    patch(asyncio, "wait_for", clock.wait_for)
