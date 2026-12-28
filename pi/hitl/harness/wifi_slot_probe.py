"""ON the rig, straight to the lamp (stdlib only; hitl_heavy_effect_reachability.py ships
it over): how long does a client that went quiet keep the next one out of a C6's one Wi-Fi
session?

    wifi_slot_probe.py IP CASE CAP_S     -> one JSON line

goodbye  A sends the WebSocket Close and never hangs up (its kernel keeps ACKing)
frozen   A lights a mapping pattern and is stopped (SIGSTOP): a phone locked mid-capture
silent   A lights a mapping pattern and stays there without sending anything: its
         WebSocket layer only answers the lamp's pings

B then dials over and over for up to CAP_S. in_s = seconds from A going quiet to B's
welcome (null: never let in). pattern = the pattern was still lit when B asked for it.
a_alive (silent) = A's session still answered at the end.
"""

import base64
import json
import os
import select
import signal
import socket
import ssl
import struct
import sys
import time

# ClientMessage (ledmapper.proto), as bytes: no protobuf on the rig.
HELLO = b"\x0a\x07\x0a\x05probe"  # hello {client: "probe"}
START_MAPPING = b"\x1a\x04\x0a\x02\x08\x08"  # start_mapping {options {led_count: 8}}
STOP_MAPPING = b"\x2a\x02\x08\x00"  # stop_mapping {solve_on_host: false}
GET_STATUS = b"\x4a\x00"
GET_PATTERN = b"\x52\x00"
CLOSE = struct.pack(">H", 1000)
OP_BINARY, OP_CLOSE, OP_PING, OP_PONG = 2, 8, 9, 10


def frame(op: int, payload: bytes) -> bytes:
    """One masked client frame (payloads here are short)."""
    if len(payload) > 125:
        raise ValueError("short frames only")
    mask = os.urandom(4)
    body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return bytes([0x80 | op, 0x80 | len(payload)]) + mask + body


def parse(buf: bytes):
    """(op, payload, rest) of the first whole server frame in buf, or None."""
    if len(buf) < 2:
        return None
    n, at = buf[1] & 127, 2
    if n == 126:
        if len(buf) < 4:
            return None
        n, at = struct.unpack(">H", buf[2:4])[0], 4
    elif n == 127:
        raise ValueError("frame too long")
    if len(buf) < at + n:
        return None
    return buf[0] & 15, buf[at : at + n], buf[at + n :]


def pattern_active(reply: bytes):
    """pattern_state.active of a ServerMessage (False when unset); None: another reply."""
    if len(reply) < 2 or reply[0] != 0x2A:
        return None
    return reply[2:4] == b"\x08\x01"


class Ws:
    def __init__(self, ip: str, timeout: float) -> None:
        self.end = time.monotonic() + timeout
        self.buf = b""
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE  # the lamp's own certificate
        raw = socket.create_connection((ip, 443), timeout=timeout)
        try:
            raw.settimeout(max(0.1, self.end - time.monotonic()))
            self.sock = ctx.wrap_socket(raw)
            key = base64.b64encode(os.urandom(16)).decode()
            self.sock.sendall(
                f"GET /ws HTTP/1.1\r\nHost: {ip}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode()
            )
            while b"\r\n\r\n" not in self.buf:
                self._more()
            head, self.buf = self.buf.split(b"\r\n\r\n", 1)
            if b" 101 " not in head:
                raise ConnectionError(head[:60].decode(errors="replace"))
        except BaseException:
            getattr(self, "sock", raw).close()
            raise

    def _more(self) -> None:
        left = self.end - time.monotonic()
        if left <= 0:
            raise TimeoutError("deadline")
        self.sock.settimeout(left)
        got = self.sock.recv(4096)
        if not got:
            raise EOFError("closed")
        self.buf += got

    def recv(self):
        """The next frame; pings are answered, as every WebSocket library does."""
        while True:
            got = parse(self.buf)
            if got is None:
                self._more()
                continue
            op, payload, self.buf = got
            if op == OP_PING:
                self.sock.sendall(frame(OP_PONG, payload))
                continue
            return op, payload

    def ask(self, message: bytes) -> bytes:
        self.sock.sendall(frame(OP_BINARY, message))
        while True:
            op, payload = self.recv()
            if op == OP_BINARY:
                return payload
            if op == OP_CLOSE:
                raise EOFError(f"close {struct.unpack('>H', payload[:2])[0]}")

    def goodbye(self) -> None:
        self.sock.sendall(frame(OP_CLOSE, CLOSE))
        self.sock.close()


def client_a(ip: str, case: str, out: int, stop: int) -> None:
    """The client that goes quiet. Writes "ready", then (silent) how it ended."""
    a = Ws(ip, 30)
    a.ask(HELLO)
    if case == "goodbye":
        a.sock.sendall(frame(OP_CLOSE, CLOSE))
    else:
        a.ask(START_MAPPING)
    os.write(out, b"ready\n")
    if case != "silent":
        time.sleep(3600)  # the socket stays open
    while True:  # answer pings, nothing else, until told to stop
        if select.select([stop], [], [], 0)[0]:
            break
        a.end = time.monotonic() + 0.5
        try:
            op, payload = a.recv()
        except TimeoutError:
            continue
        if op == OP_CLOSE:
            os.write(out, b"closed by the lamp: %d\n" % struct.unpack(">H", payload[:2])[0])
            return
    a.end = time.monotonic() + 20
    a.ask(GET_STATUS)
    a.ask(STOP_MAPPING)
    a.goodbye()
    os.write(out, b"alive\n")


def run(ip: str, case: str, cap_s: float, every_s: float = 1.0) -> dict:
    out = {"case": case, "in_s": None, "tries": 0, "pattern": None, "a_alive": None}
    r, w = os.pipe()
    stop_r, stop_w = os.pipe()
    pid = os.fork()
    if pid == 0:
        try:
            client_a(ip, case, w, stop_r)
        except BaseException as e:  # noqa: BLE001 - reported to the parent
            os.write(w, f"error {type(e).__name__}: {e}\n".encode())
        os._exit(0)
    os.close(w)
    lines = os.fdopen(r)
    try:
        first = lines.readline().strip()
        if first != "ready":
            return {**out, "setup": first or "client A died"}
        if case == "frozen":
            os.kill(pid, signal.SIGSTOP)
        t0 = time.monotonic()
        last = ""
        while time.monotonic() - t0 < cap_s:
            t = time.monotonic()
            out["tries"] += 1
            try:
                b = Ws(ip, 8)
                b.ask(HELLO)
                out["in_s"] = round(time.monotonic() - t0, 1)
                out["pattern"] = pattern_active(b.ask(GET_PATTERN))
                b.goodbye()
                break
            except Exception as e:  # noqa: BLE001 - refused: that is what we measure
                last = f"{type(e).__name__}: {e}"[:80]
            time.sleep(max(0.0, every_s - (time.monotonic() - t)))
        out["last_refusal"] = last
        out["asked_s"] = round(time.monotonic() - t0, 1)
        if case == "silent":
            os.write(stop_w, b"x")
            ended = (
                lines.readline().strip() if select.select([lines], [], [], 25)[0] else "no answer"
            )
            out["a_alive"] = ended == "alive"
            out["a_end"] = ended
        return out
    finally:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)


if __name__ == "__main__":
    ip_, case_, cap_ = sys.argv[1:4]
    print(json.dumps(run(ip_, case_, float(cap_), 5.0 if case_ == "silent" else 1.0)), flush=True)
