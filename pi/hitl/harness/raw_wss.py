"""A blocking wss client on a raw TLS socket, for tests that must control TLS records.

`websockets` (asyncio) lets the SSL layer decide how frames map onto TLS records. Here
every `send_record` is ONE SSL_write, so a payload of at most 16 KB is exactly one TLS
record (desk D-889's 16 KB record tests: hitl_loaded_tls, hitl_relay_churn).
"""

from __future__ import annotations

import base64
import os
import socket
import ssl
from typing import Any

from big_record_core import OP_BINARY, OP_CLOSE, OP_PONG, parse_server_frames, ws_client_frame


class RawWss:
    def __init__(self, host: str, port: int, insecure: bool = True, timeout: float = 20.0) -> None:
        ctx = ssl.create_default_context()
        if insecure:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        raw = socket.create_connection((host, port), timeout=timeout)
        self.ss = ctx.wrap_socket(raw, server_hostname=None if insecure else host)
        self.ss.settimeout(timeout)
        self.frames: list[tuple[int, bytes]] = []
        key = base64.b64encode(os.urandom(16)).decode()
        self.ss.sendall(
            (
                f"GET /ws HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            ).encode()
        )
        buf = b""
        while b"\r\n\r\n" not in buf:
            data = self.ss.recv(4096)
            if not data:
                raise ConnectionError("closed before the WebSocket upgrade")
            buf += data
        head, self.buf = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n", 1)[0] + b" ":
            raise ConnectionError(f"no WebSocket upgrade: {head[:80]!r}")

    def send_record(self, data: bytes) -> None:
        """One SSL_write: at most 16 KB is exactly one TLS record."""
        n = self.ss.send(data)
        if n != len(data):
            raise RuntimeError(f"SSL_write took {n} of {len(data)} B")

    def next_frame(self) -> tuple[int, bytes]:
        while not self.frames:
            data = self.ss.recv(65536)
            if not data:
                raise ConnectionError("device closed the TCP connection")
            frames, self.buf = parse_server_frames(self.buf + data)
            self.frames.extend(frames)
        return self.frames.pop(0)

    def message(self) -> dict[str, Any]:
        """The next server message; a pong is {"type": "_pong"}."""
        from server import proto_wire

        while True:
            op, body = self.next_frame()
            if op == OP_PONG:
                return {"type": "_pong"}
            if op == OP_CLOSE:
                code = int.from_bytes(body[:2], "big") if len(body) >= 2 else None
                raise ConnectionError(f"device sent a WebSocket close ({code})")
            if op == OP_BINARY:
                return proto_wire.decode_server(body)

    def rpc(self, flat: dict[str, Any], expect: str) -> dict[str, Any]:
        from server import proto_wire

        self.ss.sendall(ws_client_frame(proto_wire.encode_client(flat)))
        while True:
            msg = self.message()
            if msg.get("type") == expect:
                return msg
            if msg.get("type") == "error":
                raise RuntimeError(f"device error to {flat.get('type')}: {msg}")

    def close(self) -> None:
        try:
            self.ss.sendall(ws_client_frame((1000).to_bytes(2, "big"), OP_CLOSE))
        except OSError:
            pass
        try:
            self.ss.close()
        except OSError:
            pass
