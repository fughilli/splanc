"""hitl_map_upload._open_ws on a P4 lamp whose P4 is still booting.

A P4 lamp's C6 front end answers `hello` with error{player_unavailable} until its P4 is up
(relay_main.cpp); the app takes that as "alive, retry". The harness raised it as a device
error instead, so a gate that opened its session a moment too early failed outright (the
P4 front-end area gate's chain on 4a28c0a21a, right after provisioning the 1.19.5 image).
It now retries until the settle deadline, like a connection that isn't up yet; any other
device error still fails at once.
"""

from __future__ import annotations

import asyncio
import importlib.util
import sys
import types
from pathlib import Path

import pytest


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001
        pass
    for base in Path(__file__).absolute().parents:
        if (base / relpath).is_file():
            return base / relpath
    raise FileNotFoundError(relpath)


class _Sock:
    def __init__(self, replies):
        self.replies = list(replies)
        self.sent = []
        self.closed = False

    async def send(self, frame):
        self.sent.append(frame)

    async def recv(self):
        return self.replies.pop(0)

    async def close(self):
        self.closed = True


@pytest.fixture
def harness(monkeypatch):
    """hitl_map_upload with fake websockets + server.proto_wire (frames pass as dicts)."""
    socks: list[_Sock] = []
    script: list[list[dict]] = []

    async def connect(url, **_kw):
        s = _Sock(script.pop(0))
        socks.append(s)
        return s

    ws = types.ModuleType("websockets")
    ws.connect = connect
    ws.exceptions = types.SimpleNamespace(
        WebSocketException=type("WebSocketException", (Exception,), {})
    )
    server = types.ModuleType("server")
    wire = types.ModuleType("server.proto_wire")
    wire.encode_client = lambda flat: flat
    wire.decode_server = lambda raw: raw
    server.proto_wire = wire
    monkeypatch.setitem(sys.modules, "websockets", ws)
    monkeypatch.setitem(sys.modules, "server", server)
    monkeypatch.setitem(sys.modules, "server.proto_wire", wire)
    spec = importlib.util.spec_from_file_location(
        "hitl_map_upload_under_test", _repo_file("pi/hitl/harness/hitl_map_upload.py")
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(mod.asyncio, "sleep", no_sleep)
    return mod, script, socks


UNAVAILABLE = {
    "type": "error",
    "code": "player_unavailable",
    "message": "the player (P4) is not up yet",
}
WELCOME = {"type": "welcome", "session_id": "s"}


def test_retries_while_the_p4_is_not_up(harness):
    mod, script, socks = harness
    script += [[UNAVAILABLE], [UNAVAILABLE], [WELCOME]]
    sock = asyncio.run(mod._open_ws("ws://lamp/ws", True, float("inf")))
    assert sock is socks[2]
    assert [s.closed for s in socks] == [True, True, False]


def test_other_device_errors_still_fail_at_once(harness):
    mod, script, socks = harness
    script += [[{"type": "error", "code": "bad_request", "message": "no"}], [WELCOME]]
    with pytest.raises(RuntimeError, match="bad_request"):
        asyncio.run(mod._open_ws("ws://lamp/ws", True, float("inf")))
    assert len(socks) == 1 and socks[0].closed


def test_gives_up_at_the_settle_deadline(harness):
    mod, script, socks = harness
    script += [[UNAVAILABLE]]
    with pytest.raises(SystemExit, match="PlayerNotUp"):
        asyncio.run(mod._open_ws("ws://lamp/ws", True, 0.0))
