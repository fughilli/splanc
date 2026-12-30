"""Rig-side scripts run under the pyrite backend. Stretches asyncio timeouts by
HITL_PYRITE_TIME_SCALE. Scripts that talk to the DUT's LAN address (stable_identity's mDNS + wss
probe) run on the host under the pyrite backend:
HITL_PYRITE_NETMAP="udp:5353=15353,tcp:443=51234,..." sends connections to <any ip>:<port> to
127.0.0.1:<mapped port> (the sim gateway).
"""

import asyncio
import os
import socket

_scale = (
    float(os.environ.get("HITL_PYRITE_TIME_SCALE", "1"))
    if os.environ.get("HITL_PYRITE_RIGSIDE")
    else 1.0
)
if (
    _scale != 1
):  # the sim is _scale x slower than silicon; the scripts' asyncio timeouts are silicon numbers
    _wait_for, _wait = asyncio.wait_for, asyncio.wait

    def _wf(fut, timeout, **kw):
        return _wait_for(fut, timeout * _scale if timeout else timeout, **kw)

    def _w(fs, *, timeout=None, **kw):
        return _wait(fs, timeout=timeout * _scale if timeout else timeout, **kw)

    asyncio.wait_for, asyncio.wait = _wf, _w

    import socket as _socket

    _create, _settimeout = _socket.create_connection, _socket.socket.settimeout

    def _cc(
        address, timeout=_socket._GLOBAL_DEFAULT_TIMEOUT, *a, **kw
    ):  # the connect + TLS handshake limits are silicon numbers too
        return _create(
            address, timeout * _scale if isinstance(timeout, (int, float)) else timeout, *a, **kw
        )

    def _st(self, value):
        return _settimeout(
            self, value * _scale if isinstance(value, (int, float)) and value > 0 else value
        )

    _socket.create_connection, _socket.socket.settimeout = _cc, _st

_vtime_file = os.environ.get("HITL_PYRITE_VTIME_FILE")
if (
    _vtime_file
):  # HITL_PYRITE_VTIME=1: the shipped scripts (in the reservation's dir, or `-c`) run on the sim's clock too
    import vtime

    vtime.install(vtime.Clock(_vtime_file), (os.path.dirname(_vtime_file) + os.sep, "<string>"))

_spec = os.environ.get("HITL_PYRITE_NETMAP")
if _spec:
    _map = {tuple(k.split(":")): int(v) for k, v in (e.split("=") for e in _spec.split(","))}

    def _remap(sock, addr):
        if isinstance(addr, tuple) and len(addr) == 2 and sock.family == socket.AF_INET:
            kind = "udp" if sock.type == socket.SOCK_DGRAM else "tcp"
            port = _map.get((kind, str(addr[1])))
            if port:
                return ("127.0.0.1", port)
        return addr

    def _patch(name, at):
        orig = getattr(socket.socket, name)

        def f(self, *a):
            a = list(a)
            a[at] = _remap(self, a[at])
            return orig(self, *a)

        setattr(socket.socket, name, f)

    _patch("connect", 0)
    _patch("connect_ex", 0)
    _patch("sendto", -1)

    _sent_to = (
        {}
    )  # socket -> the LAN address a datagram was really addressed to, for the replies' source address

    _sendto = socket.socket.sendto

    def _sendto_remember(self, data, *a):
        if (
            self.family == socket.AF_INET
            and self.type == socket.SOCK_DGRAM
            and isinstance(a[-1], tuple)
            and a[-1][1] == 5353
        ):
            _sent_to[id(self)] = a[-1]
        return _sendto(self, data, *a)

    socket.socket.sendto = _sendto_remember

    _recvfrom = socket.socket.recvfrom

    def _recvfrom_lan(self, *a):
        data, addr = _recvfrom(self, *a)
        if (
            addr
            and addr[0] == "127.0.0.1"
            and ("udp", "5353") in _map
            and addr[1] == _map[("udp", "5353")]
            and id(self) in _sent_to
        ):
            addr = _sent_to[
                id(self)
            ]  # the gateway answers from loopback; on the LAN it is the device
        return data, addr

    socket.socket.recvfrom = _recvfrom_lan
