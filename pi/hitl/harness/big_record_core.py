"""Pure logic for the 16 KB TLS record phase of the loaded_tls gate (desk D-889).

A peer may send TLS records up to 16 KB: a browser or Node socket that backs up
merges queued WebSocket messages into one record. Firmware that says `tls_rx16k`
in its welcome takes them (@embedded's MBEDTLS_SSL_IN_CONTENT_LEN 16384); before
it, any record over 6 KB closed the connection.

The driver (hitl_loaded_tls.py) re-uploads the resident map over one wss session,
packing several upload_chunk frames into each TLS record, and fills every full
record to exactly MAX_RECORD bytes of plaintext with a WebSocket ping. One
SSL_write of at most 16 KB is one TLS record, so the sizes are deterministic, not
left to a socket's coalescing. Everything here is pure (no rig, no network) and
unit-tested in //pi/hitl/tests:test_big_record_core.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Callable

# The TLS maximum record plaintext (RFC 8446 / 5246): what the device must take.
MAX_RECORD = 16384
# The device's WebSocket receive buffer (netstack_transport.cpp ws_rx): one frame
# must fit it whole.
WS_RX = 6144
# Upload frames per record: three ~5.4 KB windows (+ a ping) fill 16 KB.
FRAMES_PER_RECORD = 3
# A masked client ping with an empty payload: 2 B header + 4 B mask.
PING_MIN = 6
PING_MAX_PAYLOAD = 125  # RFC 6455: control frames carry at most 125 B

OP_BINARY = 0x2
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA


def ws_client_frame(payload: bytes, opcode: int = OP_BINARY, mask: bytes | None = None) -> bytes:
    """A masked, final WebSocket frame (RFC 6455 client side)."""
    n = len(payload)
    if n < 126:
        head = bytes([0x80 | opcode, 0x80 | n])
    elif n < 65536:
        head = bytes([0x80 | opcode, 0x80 | 126]) + n.to_bytes(2, "big")
    else:
        head = bytes([0x80 | opcode, 0x80 | 127]) + n.to_bytes(8, "big")
    mask = os.urandom(4) if mask is None else mask
    return head + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(payload))


def ws_frame_len(payload_len: int) -> int:
    """Bytes a masked client frame of `payload_len` takes on the wire."""
    ext = 0 if payload_len < 126 else 2 if payload_len < 65536 else 8
    return 2 + ext + 4 + payload_len


def parse_server_frames(buf: bytes) -> tuple[list[tuple[int, bytes]], bytes]:
    """Split unmasked server frames off the front of `buf`: ([(opcode, payload)], rest)."""
    out: list[tuple[int, bytes]] = []
    i = 0
    while len(buf) - i >= 2:
        op = buf[i] & 0x0F
        n = buf[i + 1] & 0x7F
        hdr = 2
        if n == 126:
            if len(buf) - i < 4:
                break
            n = int.from_bytes(buf[i + 2 : i + 4], "big")
            hdr = 4
        elif n == 127:
            if len(buf) - i < 10:
                break
            n = int.from_bytes(buf[i + 2 : i + 10], "big")
            hdr = 10
        if len(buf) - i < hdr + n:
            break
        out.append((op, buf[i + hdr : i + hdr + n]))
        i += hdr + n
    return out, buf[i:]


@dataclass
class Record:
    """One TLS record's plaintext and what the device should answer to it."""

    data: bytes
    chunks: int  # upload_chunk frames inside (each answered chunk_ack / result_ready)
    pings: int  # pings inside (each answered with a pong)
    last: bool  # carries the upload's last window (answered result_ready)


# encode_chunk(seq, window bytes, last) -> the encoded ClientMessage (proto bytes).
EncodeChunk = Callable[[int, bytes, bool], bytes]


def window_size(encode_chunk: EncodeChunk, per_record: int = FRAMES_PER_RECORD) -> int:
    """The biggest upload window whose frames, `per_record` of them plus an empty
    ping, still fit one MAX_RECORD record, and each fit the device's WS_RX. Sized
    with a large seq + last=True, the longest a chunk message gets."""

    def frame(w: int) -> int:
        return ws_frame_len(len(encode_chunk(99999, b"\x00" * w, True)))

    lo, hi = 1, MAX_RECORD
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if per_record * frame(mid) + PING_MIN <= MAX_RECORD and frame(mid) <= WS_RX:
            lo = mid
        else:
            hi = mid - 1
    return lo


def plan_records(
    frame: bytes, encode_chunk: EncodeChunk, per_record: int = FRAMES_PER_RECORD
) -> list[Record]:
    """Cut `frame` (an encoded ClientMessage, e.g. a submit_map) into upload windows
    and pack them `per_record` frames to a record. Every record that carries
    `per_record` frames is filled to exactly MAX_RECORD with a ping; the tail record
    may be shorter."""
    w = window_size(encode_chunk, per_record)
    windows = [frame[off : off + w] for off in range(0, len(frame), w)] or [b""]
    records: list[Record] = []
    for first in range(0, len(windows), per_record):
        group = windows[first : first + per_record]
        frames = [
            ws_client_frame(encode_chunk(first + k, win, first + k == len(windows) - 1))
            for k, win in enumerate(group)
        ]
        data = b"".join(frames)
        pings = 0
        gap = MAX_RECORD - len(data) - PING_MIN
        if len(group) == per_record and 0 <= gap <= PING_MAX_PAYLOAD:
            data += ws_client_frame(b"\x5a" * gap, OP_PING)
            pings = 1
        assert len(data) <= MAX_RECORD, len(data)
        records.append(
            Record(
                data=data,
                chunks=len(group),
                pings=pings,
                last=first + len(group) == len(windows),
            )
        )
    return records


# One TLS record of exactly MAX_RECORD bytes made only of masked client pings: 125 with
# a 125 B payload (131 B each) and one with a 3 B payload, 16375 + 9 = 16384 B. Any
# player or front end pongs pings itself, so this needs nothing behind the device.
PING_RECORD_PINGS = 126


def ping_record() -> tuple[bytes, int]:
    """(record bytes, pings in it): MAX_RECORD bytes of client ping frames."""
    frames = [ws_client_frame(bytes([i]) * 125, OP_PING) for i in range(PING_RECORD_PINGS - 1)]
    frames.append(ws_client_frame(b"end", OP_PING))
    rec = b"".join(frames)
    assert len(rec) == MAX_RECORD, len(rec)
    return rec, len(frames)


@dataclass
class BigResult:
    """What the 16 KB record phase saw.

    strict: the device says `tls_rx16k` (or the run forces it): every record must be
    answered and the session must survive. Otherwise (a C6 player, whose heap has no
    block for a 16 KB record's buffer today) the records may be refused; what gates is
    that the device stays well (the driver's prompt fresh handshake + crash scan): no
    worse than before, when every record over 6 KB closed the connection."""

    ran: bool = False
    strict: bool = False
    skipped: str = ""  # why it didn't run (--big-records off, no rounds)
    records_sent: int = 0
    records_answered: int = 0
    max_record: int = 0
    full_records: int = 0  # records of exactly MAX_RECORD
    session_alive: bool = False  # an RPC on the same session after the last record
    error: str = ""
    notes: list[str] = field(default_factory=list)

    @property
    def accepted(self) -> bool:
        """Every record answered and the session alive afterwards."""
        return (
            self.ran
            and not self.error
            and self.session_alive
            and (self.records_answered == self.records_sent > 0)
        )

    @property
    def ok(self) -> bool:
        return self.ran and (self.accepted or not self.strict)

    def line(self) -> str:
        if not self.ran:
            return f"BIG skipped ({self.skipped})"
        return (
            f"BIG mode={'strict' if self.strict else 'graceful'} "
            f"accepted={'yes' if self.accepted else 'no'} "
            f"records={self.records_answered}/{self.records_sent} "
            f"full16k={self.full_records} max_record={self.max_record} "
            f"session_alive={'yes' if self.session_alive else 'no'} "
            f"verdict={'PASS' if self.ok else 'FAIL'}"
            + (f" error={self.error!r}" if self.error else "")
        )


# The netstack player's 5 s status line (main.cpp) and the front end's (relay_main.cpp).
_STATUS = re.compile(r"\[(?:player-netstack|relay)\] .*?heap=(\d+) max=(\d+) min=(\d+)")
_RX16 = re.compile(r"rx16=(\d+)/(\d+) rx16_low=(\d+)")


@dataclass
class HeapSummary:
    lines: int = 0
    min_free: int | None = None  # esp_get_minimum_free_heap_size at the last line (since boot)
    lowest_free: int | None = None  # lowest heap= sampled
    lowest_largest: int | None = None  # lowest max= (largest free block) sampled
    rx16_borrows: int | None = None
    rx16_refused: int | None = None
    rx16_low: int | None = None  # lowest free heap right after a borrow (0: none)

    def line(self) -> str:
        def v(x: int | None) -> str:
            return "?" if x is None else str(x)

        return (
            f"HEAP lines={self.lines} min_free={v(self.min_free)} lowest_free={v(self.lowest_free)} "
            f"lowest_largest_block={v(self.lowest_largest)} rx16={v(self.rx16_borrows)}/"
            f"{v(self.rx16_refused)} rx16_low={v(self.rx16_low)}"
        )


def heap_summary(serial: str, after: str | None = None) -> HeapSummary:
    """Heap numbers from the DUT's status lines, over the device's last boot only: the
    capture starts before the flash (lines from the image the board had) and min= (the
    since-boot minimum) never rises within a boot, so a rise starts the numbers over.
    `after`: only lines after the last line containing it."""
    lines = serial.splitlines()
    if after is not None:
        idx = max((i for i, ln in enumerate(lines) if after in ln), default=-1)
        lines = lines[idx + 1 :]
    s = HeapSummary()
    for ln in lines:
        m = _STATUS.search(ln)
        if not m:
            continue
        free, largest, mn = (int(g) for g in m.groups())
        if s.min_free is not None and mn > s.min_free:
            s = HeapSummary()  # a reboot (the flash): this boot's numbers only
        s.lines += 1
        s.min_free = mn
        s.lowest_free = free if s.lowest_free is None else min(s.lowest_free, free)
        s.lowest_largest = largest if s.lowest_largest is None else min(s.lowest_largest, largest)
        r = _RX16.search(ln)
        if r:
            s.rx16_borrows, s.rx16_refused, s.rx16_low = (int(g) for g in r.groups())
    return s


# The player's heap floor (main.cpp kHeapFloor): the LED buffers are sized so the running
# board keeps this much free. The first provisioning of a fresh lamp must stay above it too
# (#1360: mesh discovery once took it to 20,200 B).
HEAP_FLOOR = 24 * 1024
_IMPROV_CREDS = "[ble] wifi-settings received"


@dataclass
class ProvisionHeap:
    found: bool = False  # a boot that took Improv credentials was in the log
    min_free: int | None = None  # its since-boot minimum at its last status line
    lines: int = 0

    def line(self) -> str:
        if not self.found:
            return "PROVISION_HEAP not found (no Improv provisioning boot in the log)"
        return (
            f"PROVISION_HEAP min_free={self.min_free} floor={HEAP_FLOOR} lines={self.lines} "
            f"verdict={'PASS' if self.ok else 'FAIL'}"
        )

    @property
    def ok(self) -> bool:
        return not self.found or (self.min_free is not None and self.min_free >= HEAP_FLOOR)


def provision_heap(serial: str) -> ProvisionHeap:
    """The heap minimum of the boot that was provisioned over Improv (the first boot after
    the harness's erase-fs flash takes the credentials). Boots are split as heap_summary
    splits them (min= never rises within a boot); the provisioning boot is the one whose
    lines include the firmware's Improv wifi-settings line. If several boots took Improv
    credentials, the lowest of their minimums counts."""
    out = ProvisionHeap()
    seg_min: int | None = None
    seg_lines = 0
    seg_creds = False

    def close() -> None:
        nonlocal out
        if seg_creds and seg_min is not None:
            if not out.found or seg_min < (out.min_free or 0):
                out = ProvisionHeap(found=True, min_free=seg_min, lines=seg_lines)

    for ln in serial.splitlines():
        if _IMPROV_CREDS in ln:
            seg_creds = True
            continue
        m = _STATUS.search(ln)
        if not m:
            continue
        mn = int(m.group(3))
        if seg_min is not None and mn > seg_min:
            close()  # a reboot: the next boot starts
            seg_min, seg_lines, seg_creds = None, 0, False
        seg_min = mn
        seg_lines += 1
    close()
    return out
