"""Echo probes from INSIDE a rig reservation container (which has no `ping`): loss and
round-trip times to a DUT, as the ping a user runs against a lamp.

    python3 rig_ping.py --host 10.42.0.226 --count 300 --interval 0.2

Prints one `seq=<n> rtt=<ms>` line per answered probe and a final JSON summary line
(`ping: {...}`: how, sent, recv, loss_pct, rtt p50/p90/max). Uses an unprivileged ICMP
socket (net.ipv4.ping_group_range), else a raw one (root), else a legacy unicast mDNS
query (a lamp answers one from any source port straight back to it: a UDP echo that
opens no session). --mode tcp times TCP handshakes to --tcp-port instead; note that a
lamp drops its BLE central when a TCP client appears on :443.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import socket
import struct
import time


def _csum(b: bytes) -> int:
    if len(b) % 2:
        b += b"\0"
    s = sum(struct.unpack(f"!{len(b) // 2}H", b))
    s = (s >> 16) + (s & 0xFFFF)
    s += s >> 16
    return ~s & 0xFFFF


def _summary(sent: int, rtts: list[float], how: str) -> int:
    rtts.sort()
    n = len(rtts)
    summary = {
        "how": how,
        "sent": sent,
        "recv": n,
        "loss_pct": round(100.0 * (sent - n) / sent, 1) if sent else None,
        "rtt_p50": round(rtts[n // 2], 1) if n else None,
        "rtt_p90": round(rtts[int(n * 0.9)], 1) if n else None,
        "rtt_max": round(rtts[-1], 1) if n else None,
    }
    print("ping: " + json.dumps(summary), flush=True)
    return 0


def tcp_ping(a: argparse.Namespace) -> int:
    """No ICMP socket at all: time TCP handshakes to --tcp-port (SYN -> SYN-ACK), each
    closed with an RST (SO_LINGER 0), as a stand-in for an echo."""
    rtts: list[float] = []
    sent = 0
    t_next = time.monotonic()
    for _ in range(a.count):
        time.sleep(max(0.0, t_next - time.monotonic()))
        t_next += a.interval
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        s.settimeout(a.timeout)
        sent += 1
        t0 = time.monotonic()
        try:
            s.connect((a.host, a.tcp_port))
            rtts.append((time.monotonic() - t0) * 1000)
        except OSError:
            pass
        finally:
            s.close()
    return _summary(sent, rtts, "tcp")


def _mdns_query(qid: int) -> bytes:
    """A one-question legacy mDNS query: PTR _splanc._tcp.local, the id echoed back."""
    name = b"".join(bytes([len(p)]) + p for p in (b"_splanc", b"_tcp", b"local")) + b"\0"
    return struct.pack("!HHHHHH", qid, 0, 1, 0, 0, 0) + name + struct.pack("!HH", 12, 1)


def mdns_ping(a: argparse.Namespace) -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("", 0))
    sent: dict[int, float] = {}
    rtts: list[float] = []
    t_next = time.monotonic()
    seq = 0
    end = None
    while True:
        now = time.monotonic()
        if seq < a.count and now >= t_next:
            sock.sendto(_mdns_query(seq & 0xFFFF), (a.host, 5353))
            sent[seq & 0xFFFF] = now
            seq += 1
            t_next += a.interval
            if seq == a.count:
                end = now + a.timeout
        if end is not None and now >= end:
            break
        wait = max(0.0, min(t_next - now if seq < a.count else end - now, 0.05))
        r, _, _ = select.select([sock], [], [], wait)
        if not r:
            continue
        data, src = sock.recvfrom(2048)
        if src[0] != a.host or len(data) < 2:
            continue
        qid = struct.unpack("!H", data[:2])[0]
        if qid not in sent:
            continue
        rtt = (time.monotonic() - sent.pop(qid)) * 1000
        if rtt <= a.timeout * 1000:
            rtts.append(rtt)
            print(f"seq={qid} rtt={rtt:.1f}", flush=True)
    return _summary(seq, rtts, "mdns")


def icmp_ping(a: argparse.Namespace, sock: socket.socket, dgram: bool) -> int:
    ident = os.getpid() & 0xFFFF
    sent: dict[int, float] = {}
    rtts: list[float] = []
    t_next = time.monotonic()
    seq = 0
    end = None
    while True:
        now = time.monotonic()
        if seq < a.count and now >= t_next:
            body = struct.pack("!d", now) + b"splanc-rig-ping" * 3
            hdr = struct.pack("!BBHHH", 8, 0, 0, ident, seq)
            pkt = struct.pack("!BBHHH", 8, 0, _csum(hdr + body), ident, seq) + body
            sock.sendto(pkt, (a.host, 0))
            sent[seq] = now
            seq += 1
            t_next += a.interval
            if seq == a.count:
                end = now + a.timeout
        if end is not None and now >= end:
            break
        wait = max(0.0, min(t_next - now if seq < a.count else end - now, 0.05))
        r, _, _ = select.select([sock], [], [], wait)
        if not r:
            continue
        data, src = sock.recvfrom(2048)
        if src[0] != a.host:
            continue
        ihl = 0 if dgram else (data[0] & 0x0F) * 4  # a datagram ICMP socket strips the IP header
        typ, _, _, rid, rseq = struct.unpack("!BBHHH", data[ihl : ihl + 8])
        # The kernel rewrites a datagram ICMP socket's echo id to its own port.
        if typ != 0 or (rid != ident and not dgram) or rseq not in sent:
            continue
        rtt = (time.monotonic() - sent.pop(rseq)) * 1000
        if rtt <= a.timeout * 1000:
            rtts.append(rtt)
            print(f"seq={rseq} rtt={rtt:.1f}", flush=True)
    return _summary(seq, rtts, "icmp")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--count", type=int, default=300)
    ap.add_argument("--interval", type=float, default=0.2)
    ap.add_argument("--timeout", type=float, default=1.0)
    ap.add_argument("--mode", choices=["auto", "mdns", "tcp"], default="auto")
    ap.add_argument("--tcp-port", type=int, default=443)
    a = ap.parse_args()
    if a.mode == "tcp":
        return tcp_ping(a)
    if a.mode == "mdns":
        return mdns_ping(a)
    for kind, dgram in ((socket.SOCK_DGRAM, True), (socket.SOCK_RAW, False)):
        try:
            sock = socket.socket(socket.AF_INET, kind, socket.IPPROTO_ICMP)
        except OSError:
            continue
        return icmp_ping(a, sock, dgram)
    return mdns_ping(a)


if __name__ == "__main__":
    raise SystemExit(main())
