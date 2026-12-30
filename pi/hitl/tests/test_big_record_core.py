"""Unit tests for the 16 KB TLS record phase of the loaded_tls gate (desk D-889).

No rig, no network: the record packing (every full record exactly 16 KB, every frame
within the device's WS buffer), the server-frame parser and the status-line heap
summary. The on-hardware run is //pi/hitl/harness:loaded_tls_netstack.
"""

from __future__ import annotations

import base64

from big_record_core import (
    HEAP_FLOOR,
    MAX_RECORD,
    OP_BINARY,
    OP_PING,
    PING_RECORD_PINGS,
    WS_RX,
    BigResult,
    heap_summary,
    parse_server_frames,
    ping_record,
    plan_records,
    provision_heap,
    window_size,
    ws_client_frame,
    ws_frame_len,
)


def fake_chunk(seq: int, window: bytes, last: bool) -> bytes:
    """A stand-in for proto_wire's upload_chunk encoding: a header + the base64'd window."""
    return b"C" + seq.to_bytes(4, "big") + (b"L" if last else b"-") + base64.b64encode(window)


def unmask(frame: bytes) -> tuple[int, bytes]:
    op = frame[0] & 0x0F
    n = frame[1] & 0x7F
    i = 2
    if n == 126:
        n = int.from_bytes(frame[2:4], "big")
        i = 4
    mask = frame[i : i + 4]
    body = frame[i + 4 : i + 4 + n]
    return op, bytes(b ^ mask[k & 3] for k, b in enumerate(body))


def split_client_frames(data: bytes) -> list[tuple[int, bytes]]:
    out = []
    while data:
        n = data[1] & 0x7F
        hdr = 2 + (2 if n == 126 else 0) + 4
        if n == 126:
            n = int.from_bytes(data[2:4], "big")
        out.append(unmask(data[: hdr + n]))
        data = data[hdr + n :]
    return out


def test_frame_len_matches_the_encoder():
    for n in (0, 5, 125, 126, 6000, 65535):
        assert len(ws_client_frame(b"x" * n)) == ws_frame_len(n)


def test_window_fills_a_record_and_fits_the_device_ws_buffer():
    w = window_size(fake_chunk)
    frame = ws_frame_len(len(fake_chunk(99999, b"\0" * w, True)))
    assert frame <= WS_RX
    assert 3 * frame + 6 <= MAX_RECORD
    bigger = ws_frame_len(len(fake_chunk(99999, b"\0" * (w + 3), True)))
    assert 3 * bigger + 6 > MAX_RECORD, "the window is the biggest that fits"


def test_full_records_are_exactly_16k_and_carry_the_whole_frame():
    payload = bytes(range(256)) * 400  # ~100 KB, like a 2048-LED map
    records = plan_records(payload, fake_chunk)
    assert len(records) > 3
    full = [r for r in records if r.chunks == 3]
    assert full and all(len(r.data) == MAX_RECORD and r.pings == 1 for r in full)
    assert all(len(r.data) <= MAX_RECORD for r in records)
    assert [r.last for r in records] == [False] * (len(records) - 1) + [True]
    # Reassemble: every window, in order, once.
    seqs, got = [], b""
    for r in records:
        frames = split_client_frames(r.data)
        assert sum(op == OP_PING for op, _ in frames) == r.pings
        chunks = [body for op, body in frames if op == OP_BINARY]
        assert len(chunks) == r.chunks
        for c in chunks:
            seqs.append(int.from_bytes(c[1:5], "big"))
            got += base64.b64decode(c[6:])
    assert seqs == list(range(len(seqs)))
    assert got == payload


def test_a_small_upload_is_one_short_record():
    records = plan_records(b"m" * 900, fake_chunk)
    assert len(records) == 1 and records[0].chunks == 1 and records[0].pings == 0
    assert records[0].last


def test_server_frames_parse_across_reads():
    a = bytes([0x82, 3]) + b"abc"
    b = bytes([0x82, 126]) + (300).to_bytes(2, "big") + b"y" * 300
    pong = bytes([0x8A, 0])
    buf = a + b + pong
    frames, rest = parse_server_frames(buf[:10])
    assert frames == [(0x2, b"abc")] and rest == buf[5:10]
    frames, rest = parse_server_frames(rest + buf[10:])
    assert frames == [(0x2, b"y" * 300), (0xA, b"")] and rest == b""


def test_strict_needs_every_record_answered_and_the_session_alive():
    r = BigResult(ran=True, strict=True, records_sent=4, records_answered=4, session_alive=True)
    assert r.ok and r.accepted and "verdict=PASS" in r.line() and "mode=strict" in r.line()
    for bad in (
        dict(records_sent=4, records_answered=3, session_alive=True),
        dict(records_sent=4, records_answered=4, session_alive=False),
        dict(records_sent=0, records_answered=0, session_alive=True),
        dict(records_sent=4, records_answered=4, session_alive=True, error="ConnectionError: x"),
    ):
        assert not BigResult(ran=True, strict=True, **bad).ok, bad
    assert not BigResult(skipped="--big-records off").ok


def test_graceful_reports_a_refusal_without_failing():
    r = BigResult(ran=True, records_sent=1, error="ConnectionError: device closed")
    assert r.ok and not r.accepted
    assert "mode=graceful accepted=no" in r.line() and "verdict=PASS" in r.line()


_TAIL = "rekeys=0 tls=7000/10240 slots=0/2 slots_peak=2 big=16717 fb=0"
SERIAL = "\n".join(
    [
        "[player-netstack] map=0 leds heap=90000 max=60000 min=70000 rekeys=0 tls=0/10240 "
        "slots=0/2 slots_peak=0 big=0 fb=0 rx16=0/0 rx16_low=0 mode=0x01/0/0/0",
        "[load] marker",
        f"[player-netstack] map=2048 leds heap=31000 max=18400 min=29100 {_TAIL} "
        "rx16=0/0 rx16_low=0 mode=0x01/0/0/0",
        f"[t=5] [player-netstack] map=2048 leds heap=30500 max=18000 min=12600 {_TAIL} "
        "rx16=9/0 rx16_low=12650 mode=0x01/0/0/0",
    ]
)


def test_heap_summary_reads_the_status_lines():
    s = heap_summary(SERIAL)
    assert (s.lines, s.min_free, s.lowest_free, s.lowest_largest) == (3, 12600, 30500, 18000)
    assert (s.rx16_borrows, s.rx16_refused, s.rx16_low) == (9, 0, 12650)
    assert "min_free=12600" in s.line() and "rx16=9/0" in s.line()


def test_heap_summary_after_a_marker_and_on_old_firmware():
    s = heap_summary(SERIAL, after="[load] marker")
    assert s.lines == 2 and s.lowest_largest == 18000
    old = "[relay] heap=91234 max=60000 min=88000 win=1 ws=0 rekeys=0 tls=0/14336 slots=0/3 fb=0"
    s = heap_summary(old)
    assert s.min_free == 88000 and s.rx16_borrows is None and "rx16=?/?" in s.line()


def test_heap_summary_starts_over_at_a_reboot():
    before_flash = (
        "[player-netstack] map=2048 leds heap=34476 max=15092 min=20000 tls=1/2 fb=0 "
        "rx16=3/1 rx16_low=9000 mode=0"
    )
    booted = "[player-netstack] map=0 leds heap=32464 max=14324 min=31636 tls=1/2 fb=0 mode=0"
    loaded = "[player-netstack] map=512 leds heap=24964 max=13000 min=23984 tls=1/2 fb=0 mode=0"
    s = heap_summary("\n".join([before_flash, booted, loaded]))
    assert (s.lines, s.min_free, s.lowest_largest) == (2, 23984, 13000)
    assert s.rx16_borrows is None  # the new image doesn't print rx16=


def test_ping_record_is_exactly_one_full_record_of_pings():
    rec, pings = ping_record()
    assert len(rec) == MAX_RECORD and pings == PING_RECORD_PINGS
    # Unmask-free check of the framing: walk the frame headers.
    i = n = 0
    while i < len(rec):
        assert rec[i] == 0x80 | OP_PING and rec[i + 1] & 0x80
        i += 2 + 4 + (rec[i + 1] & 0x7F)
        n += 1
    assert i == len(rec) and n == pings


def _st(free: int, mn: int) -> str:
    return f"[player-netstack] map=0 leds heap={free} max=16000 min={mn} tls=0/9216 fb=0 mode=0"


def test_provision_heap_reads_the_improv_boot():
    log = "\n".join(
        [
            _st(40000, 30000),  # the old image, before the flash
            _st(47000, 46000),  # the fresh boot (min rose: a new boot)
            "[t=18125] [ble] wifi-settings received (ssid=hitl-rig-5) -> fresh join",
            _st(30000, 26000),
            _st(41000, 25500),
            _st(60000, 59000),  # the resize reboot
            _st(55000, 21000),  # a later boot, no Improv: not the provisioning boot
        ]
    )
    p = provision_heap(log)
    assert p.found and p.min_free == 25500 and p.lines == 3 and p.ok
    assert "min_free=25500" in p.line() and "verdict=PASS" in p.line()


def test_provision_heap_fails_under_the_floor():
    log = "\n".join([_st(47000, 46000), "[ble] wifi-settings received (ssid=x)", _st(30000, 20200)])
    p = provision_heap(log)
    assert p.found and p.min_free == 20200 and not p.ok
    assert HEAP_FLOOR == 24576 and "verdict=FAIL" in p.line()


def test_provision_heap_absent_is_not_a_failure():
    p = provision_heap(_st(47000, 46000))
    assert not p.found and p.ok and "not found" in p.line()
