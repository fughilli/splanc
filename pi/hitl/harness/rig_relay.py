"""Harness side of rig_record_relay.py: run the relay in a reservation container and collect
its TLS-record stamps (rig CLOCK_MONOTONIC µs) as they arrive.

    rl = RigRelay(res, f"{ip}:443", seconds)        # res.scp_to() shipped the relay first
    port = stack.enter_context(res.forward("127.0.0.1", rl.port))
    k = rl.mark(); ...exchange over wss://localhost:<port>...; recs = rl.since(k)
"""

from __future__ import annotations

import re
import shlex
import subprocess
import threading
import time

_UP = re.compile(r"#relay up (\d+)")


class RigRelay:
    def __init__(self, res, target: str, seconds: float, timeout: float = 30.0) -> None:
        self.records: list[tuple[int, str, int]] = []  # (t_us, "u"|"d", len)
        self.notes: list[str] = []
        self.port = 0
        self._cv = threading.Condition()
        cmd = f"python3 -u {res.tmp}/rig_record_relay.py --target {target} --seconds {seconds:.0f}"
        argv = res._ssh_base() + [f"{res.user}@{res.host}", "sh", "-c", shlex.quote(cmd)]
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        threading.Thread(target=self._read, daemon=True).start()
        end = time.monotonic() + timeout
        with self._cv:
            while not self.port and self.proc.poll() is None and time.monotonic() < end:
                self._cv.wait(0.5)
        if not self.port:
            self.close()
            raise RuntimeError(f"rig record relay did not come up: {self.notes[-3:]}")

    def _read(self) -> None:
        assert self.proc.stdout
        for raw in self.proc.stdout:
            parts = raw.split()
            with self._cv:
                if len(parts) == 5 and parts[0] == "R":
                    self.records.append((int(parts[1]), parts[3], int(parts[4])))
                else:
                    self.notes.append(raw.rstrip("\n"))
                    if m := _UP.search(raw):
                        self.port = int(m.group(1))
                self._cv.notify_all()

    def mark(self) -> int:
        with self._cv:
            return len(self.records)

    def since(self, k: int) -> list[tuple[int, str, int]]:
        with self._cv:
            return list(self.records[k:])

    def close(self) -> None:
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
            self.proc.wait(timeout=5)
        except Exception:  # noqa: BLE001
            self.proc.kill()
