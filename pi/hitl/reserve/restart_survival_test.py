"""PR-45 / MIT-16 acceptance test: a rig deploy does not stop validation (D-938 T5).

A closure switch on a rig (deploy_live) restarts hitl-reserved. RISK-16 is that the
restart drops every running and queued reservation, and the CI attempts holding them
fail. PR-45's acceptance criterion: reservations running when the closure switches
keep running and the new daemon re-adopts them, and queued reservations survive the
switch with their place.

This runs the real daemon binary (@hitl_reserve//cmd/hitl-reserved, the one the
rigs deploy) on a fake one-unit catalog, with a fake `podman`
(testdata/fake_podman.sh) standing in for the container runtime. Nothing touches a
rig or a container. It holds one running and one queued reservation, stops the
daemon with SIGTERM (what systemd sends on a switch), starts a new one on the same
state dir, and asserts:

  * the running reservation is still active, same id, unit and endpoint, and its
    environment was inspected (re-adopted), never removed;
  * the queued reservation is still queued at position 1, and it is the next to
    start when the running one releases.

It passes against the pinned hitl-reserve, which writes its queue and active
reservations through to <state-dir>/queue.json and re-adopts live environments on
start (engine/persist.go). It is the guard that keeps it that way.

Level `sil`: the shipped daemon in the loop, the host faked. PR-45 also demands the
hardware run (a live deploy under load), so this alone reads UNDER-VERIFIED.

Every wait is bounded (the daemon's own log line, or a poll of its API for the
state it is driving towards, failing after WAIT_S); nothing asserts on timing.
"""

from __future__ import annotations

import json
import os
import re
import signal
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request

import pytest

pytestmark = pytest.mark.requirements("PR-45", level="sil")

UNIT = "dut-a"
WAIT_S = 60.0  # every bounded wait; generous, as a slow CI host only slows it down


def _runfile(env_key: str) -> str:
    rel = os.environ[env_key]
    try:
        from python.runfiles import runfiles

        p = runfiles.Create().Rlocation(rel)
        if p and os.path.exists(p):
            return p
    except ImportError:
        pass
    return os.path.abspath(rel)


class Daemon:
    """One hitl-reserved process; its log is read on a thread and waited on by regex."""

    def __init__(self, binary, catalog, state, podman, port, env):
        self.lines: list[str] = []
        self._cv = threading.Condition()
        self.base = f"http://127.0.0.1:{port}"
        self.proc = subprocess.Popen(
            [
                binary,
                "--catalog",
                str(catalog),
                "--addr",
                f"127.0.0.1:{port}",
                "--host",
                "127.0.0.1",
                "--state-dir",
                str(state),
                "--runner",
                "podman",
                "--podman",
                podman,
                "--raw-usb=false",
                "--iptables",
                "none",
                "--admin-token-file",
                "none",
                "--autocap",
                "off",
                "--lease",
                "1h",
            ],  # fmt: skip
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
        )
        threading.Thread(target=self._read, daemon=True).start()
        self.wait_log(r"hitl-reserved: .* listening on ")
        self._await_http()

    def _read(self):
        for line in self.proc.stdout:
            with self._cv:
                self.lines.append(line.rstrip("\n"))
                self._cv.notify_all()
        with self._cv:
            self.lines.append("<exited>")
            self._cv.notify_all()

    def wait_log(self, pattern: str, start: int = 0) -> str:
        """Block until a log line from `start` on matches `pattern` (or fail)."""
        rx = re.compile(pattern)

        def found():
            return next((ln for ln in self.lines[start:] if rx.search(ln)), None)

        with self._cv:
            ok = self._cv.wait_for(lambda: found() or "<exited>" in self.lines, WAIT_S)
            hit = found()
        assert ok and hit, f"daemon never logged /{pattern}/; log:\n" + "\n".join(self.lines)
        return hit

    def _await_http(self):
        # ListenAndServe follows the "listening" line: a refused connect is that gap.
        def up():
            try:
                self.get("/healthz")
                return True
            except urllib.error.URLError as e:
                if not isinstance(e.reason, ConnectionRefusedError):
                    raise
                return False

        until(up, "the daemon to accept connections")

    def _call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base + path, data=data, method=method, headers={"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=WAIT_S) as r:
            raw = r.read()
        return json.loads(raw) if raw else None

    def get(self, path):
        return self._call("GET", path)

    def post(self, path, body=None):
        return self._call("POST", path, body)

    def stop(self):
        """SIGTERM, as systemd stops the old daemon on a closure switch."""
        self.proc.send_signal(signal.SIGTERM)
        self.proc.wait(timeout=WAIT_S)

    def kill(self):
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=WAIT_S)


def until(pred, what: str):
    """Poll `pred` until it is truthy; fail after WAIT_S. A bounded wait for the
    daemon's asynchronous work (environment start, accept), never a timing check."""
    deadline = time.monotonic() + WAIT_S
    pause = threading.Event()
    while True:
        got = pred()
        if got:
            return got
        if time.monotonic() > deadline:
            pytest.fail(f"timed out after {WAIT_S:.0f}s waiting for {what}")
        pause.wait(0.01)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def rig(tmp_path):
    """A fake one-unit rig: catalog, state dir, fake podman, and a listener standing
    in for the environment's sshd (the runner dials it before reporting ready)."""
    sshd = socket.socket()
    sshd.bind(("127.0.0.1", 0))
    sshd.listen(16)
    catalog = tmp_path / "catalog.json"
    catalog.write_text(
        json.dumps(
            {
                "host": "fake-rig",
                "workspace": "splanc-test",
                "lease_seconds": 3600,
                "resource_types": {"fake-dut": {"kind": "network", "capabilities": ["flash"]}},
                "components": [{"name": UNIT, "type": "fake-dut", "address": "127.0.0.1"}],
                "units": [
                    {
                        "name": UNIT,
                        "type": "fake-dut",
                        "components": [UNIT],
                        "ssh_port": sshd.getsockname()[1],
                    }
                ],
            }
        )
    )
    podman_state = tmp_path / "podman"
    podman_state.mkdir()
    env = dict(os.environ, FAKE_PODMAN_STATE=str(podman_state))
    daemons: list[Daemon] = []

    def start() -> Daemon:
        d = Daemon(
            _runfile("HITL_RESERVED"),
            catalog,
            tmp_path / "state",
            _runfile("FAKE_PODMAN"),
            _free_port(),
            env,
        )
        daemons.append(d)
        return d

    yield start, podman_state
    for d in daemons:
        d.kill()
    sshd.close()


def _reserve(d: Daemon, owner: str) -> dict:
    return d.post(
        "/reserve",
        {
            "owner": owner,
            "ssh_public_key": f"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake {owner}",
            "unit": UNIT,
        },
    )


def _reservation(d: Daemon, rid: str) -> dict:
    """GET /reservation/{rid}; a reservation the daemon no longer knows reads as
    state "unknown to the daemon (404)"."""
    try:
        return d.get(f"/reservation/{rid}")
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        return {"id": rid, "state": "unknown to the daemon (404)"}


def _active(d: Daemon, rid: str):
    r = _reservation(d, rid)
    return r if r.get("state") == "active" else None


def test_a_daemon_restart_keeps_the_running_and_the_queued_reservation(rig):
    start, podman_state = rig
    calls = podman_state / "calls.log"

    old = start()
    running = _reserve(old, "ci-running")["id"]
    before = until(lambda: _active(old, running), f"{running} to start")
    assert before["unit"] == UNIT
    queued = _reserve(old, "ci-queued")
    assert queued["state"] == "queued" and queued["position"] == 1, queued

    old.stop()  # the closure switch
    n_calls = len(calls.read_text().splitlines())

    new = start()
    after = _reservation(new, running)
    assert after["state"] == "active", f"the running reservation was dropped: {after}"
    assert (after["id"], after["unit"], after["endpoint"]) == (
        running,
        UNIT,
        before["endpoint"],
    )
    q = _reservation(new, queued["id"])
    assert q["state"] == "queued" and q["position"] == 1, f"the queued one lost its place: {q}"

    restart_calls = calls.read_text().splitlines()[n_calls:]
    assert any(c.startswith("inspect") and f"hitl-{running}" in c for c in restart_calls)
    assert not any(
        c.startswith("rm") and f"hitl-{running}" in c for c in restart_calls
    ), "the new daemon tore down the running environment: " + "\n".join(restart_calls)
    assert (podman_state / f"c.hitl-{running}").exists()

    # The queued reservation is the next to start when the re-adopted one releases.
    new.post(f"/reservation/{running}/release")
    until(lambda: _active(new, queued["id"]), f"{queued['id']} to start after the release")
