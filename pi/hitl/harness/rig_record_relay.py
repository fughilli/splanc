"""TCP relay that stamps TLS records on the rig's clock — runs INSIDE a rig reservation container.

The harness reaches a DUT's wss over an ssh tunnel from the CI runner, so a round trip timed on
the runner carries the tunnel's own jitter (tens to hundreds of ms on a hosted runner) on top
of what the lamp does. Pointing the tunnel at this relay instead of the DUT keeps the same
session and the same bytes, and adds a stamp the tunnel cannot touch: every TLS record that
crosses the relay, either way, is printed on stdout when its last byte arrives, as

    R <t_us> <conn> <u|d> <len>

t_us is the host's CLOCK_MONOTONIC in µs (the clock mesh_serial_bridge.py --abs stamps console
lines with, shared by every reservation container on a rig); u = harness -> DUT, d = DUT ->
harness; len = the record's payload length (its 5-byte header excluded). The record framing is
cleartext even though the payload is not, so a request/response exchange (one record each way)
times rig -> AP -> lamp -> AP -> rig to within the relay's own scheduling.

    python3 rig_record_relay.py --target 10.42.0.17:443 [--seconds 3000]

Prints `#relay up <port>` once listening on 127.0.0.1:<port> (an ephemeral port); exits on
stdin EOF or after --seconds. Pure stdlib (python3 is in every reservation container).
"""

from __future__ import annotations

import argparse
import select
import socket
import sys
import threading
import time

_out = threading.Lock()


def now_us() -> int:
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC) // 1000


def emit(line: str) -> None:
    with _out:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


class Records:
    """TLS record boundaries in one direction of a byte stream (header: type, version 2, len 2)."""

    def __init__(self) -> None:
        self.hdr = b""
        self.left = 0  # payload bytes still to come in the current record
        self.cur = 0  # the current record's payload length

    def feed(self, data: bytes) -> list[int]:
        """The lengths of the records this chunk completed."""
        done = []
        i, n = 0, len(data)
        while i < n:
            if self.left == 0:
                need = 5 - len(self.hdr)
                self.hdr += data[i : i + need]
                i += need
                if len(self.hdr) < 5:
                    break
                self.cur = self.left = (self.hdr[3] << 8) | self.hdr[4]
                self.hdr = b""
                if self.left == 0:
                    done.append(0)
                continue
            take = min(self.left, n - i)
            self.left -= take
            i += take
            if self.left == 0:
                done.append(self.cur)
        return done


def pump(conn_id: int, client: socket.socket, target: tuple[str, int]) -> None:
    try:
        dut = socket.create_connection(target, timeout=10)
    except OSError as e:
        emit(f"#relay {conn_id} connect failed: {e}")
        client.close()
        return
    for s in (client, dut):
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        s.settimeout(None)
    emit(f"#relay {conn_id} open")
    peer = {client: dut, dut: client}
    tag = {client: "u", dut: "d"}
    recs = {client: Records(), dut: Records()}
    try:
        while True:
            r, _, _ = select.select([client, dut], [], [])
            for s in r:
                data = s.recv(65536)
                t = now_us()
                if not data:
                    return
                peer[s].sendall(data)
                for ln in recs[s].feed(data):
                    emit(f"R {t} {conn_id} {tag[s]} {ln}")
    except OSError:
        return
    finally:
        emit(f"#relay {conn_id} closed")
        client.close()
        dut.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True, help="DUT host:port")
    ap.add_argument("--seconds", type=float, default=3000.0)
    a = ap.parse_args()
    host, _, port = a.target.rpartition(":")
    target = (host, int(port))
    ls = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    ls.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    ls.bind(("127.0.0.1", 0))
    ls.listen(4)
    emit(f"#relay up {ls.getsockname()[1]}")

    def accept() -> None:
        n = 0
        while True:
            c, _ = ls.accept()
            n += 1
            threading.Thread(target=pump, args=(n, c, target), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    # Lives as long as the harness's ssh session: stdin EOF (or --seconds) ends it.
    end = time.monotonic() + a.seconds
    while time.monotonic() < end:
        r, _, _ = select.select([sys.stdin], [], [], 1.0)
        if r and not sys.stdin.readline():
            break
    return 0


if __name__ == "__main__":
    sys.exit(main())
