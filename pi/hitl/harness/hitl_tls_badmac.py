"""HITL: a TLS record that fails its MAC must not crash the C6 (tls_badmac_netstack).

mbedTLS answers a client record with a bad MAC by sending a fatal BAD_RECORD_MAC
alert from inside mbedtls_ssl_read. The dynamic-buffer port's --wrap shims never see
that call, so the alert went into the 37-byte idle TX buffer and overran it by 2 B;
the close_notify that followed freed the buffer and the heap check panicked
("CORRUPT HEAP: Bad tail", under __wrap_mbedtls_ssl_close_notify ->
esp_mbedtls_add_tx_buffer). map_upload_netstack and fx_debug_netstack hit it by
chance; this test hits it on purpose.

Each attempt: TCP-connect, complete a TLS 1.2 handshake through a MemoryBIO (so the
raw record bytes are ours), send ONE application-data record with a flipped
ciphertext byte, read the DUT's answer (expected: a bad_record_mac alert), then
prove a clean handshake still works. After `--attempts` rounds the DUT serial log
(always captured by hitl_client.Reservation) must show no crash. The verdict lives
in tls_badmac_core (unit-tested). Before the fix, the first attempt crashes the DUT.

    bazel run //pi/hitl/harness:tls_badmac_netstack
    bazel run //pi/hitl/harness:tls_badmac_netstack -- --device-tls <host>:443
"""

from __future__ import annotations

import argparse
import os
import socket
import ssl
import time

from python.runfiles import runfiles
from tls_badmac_core import (
    CLOSED,
    CONNECT_FAIL,
    PASS,
    TIMEOUT,
    Tally,
    classify_alert,
    crash_lines,
    result_line,
    verdict,
)


def _log(msg: str) -> None:
    print(msg, flush=True)


def default_flashbundle() -> str | None:
    runfile = os.environ.get(
        "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
    )
    try:
        return runfiles.Create().Rlocation(runfile)
    except Exception:
        return None


def _ctx() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    # The device speaks TLS 1.2 (AES-GCM): the record layout the bug depended on.
    ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    return ctx


def _flush(obj_out: ssl.MemoryBIO, sock: socket.socket) -> None:
    data = obj_out.read()
    if data:
        sock.sendall(data)


def _handshake(
    sock: socket.socket, deadline: float
) -> tuple[ssl.SSLObject, ssl.MemoryBIO, ssl.MemoryBIO]:
    inc, out = ssl.MemoryBIO(), ssl.MemoryBIO()
    obj = _ctx().wrap_bio(inc, out)
    while True:
        try:
            obj.do_handshake()
            _flush(out, sock)
            return obj, inc, out
        except ssl.SSLWantReadError:
            _flush(out, sock)
            sock.settimeout(max(0.1, deadline - time.monotonic()))
            data = sock.recv(4096)
            if not data:
                raise ConnectionError("EOF during handshake")
            inc.write(data)
        if time.monotonic() > deadline:
            raise TimeoutError("handshake deadline")


def tamper_once(host: str, port: int, timeout: float) -> tuple[str, str]:
    """One tampered record. Returns (outcome, detail)."""
    deadline = time.monotonic() + timeout
    try:
        sock = socket.create_connection((host, port), timeout=timeout)
    except OSError as e:
        return CONNECT_FAIL, f"connect: {e!r}"
    try:
        try:
            obj, inc, out = _handshake(sock, deadline)
        except (OSError, ssl.SSLError, TimeoutError, ConnectionError) as e:
            return CONNECT_FAIL, f"handshake: {e!r}"
        obj.write(b"GET /ws HTTP/1.1\r\nHost: dut\r\nUpgrade: websocket\r\n\r\n")
        rec = bytearray(out.read())
        if len(rec) < 5 + 17:
            return CONNECT_FAIL, f"short record {len(rec)} B"
        rec[-1] ^= 0x01  # flip one bit of the AEAD tag: the record must fail its MAC
        sock.sendall(bytes(rec))
        incoming = b""
        while True:
            sock.settimeout(max(0.1, deadline - time.monotonic()))
            try:
                data = sock.recv(4096)
            except TimeoutError:
                return TIMEOUT, "no answer before the deadline"
            except OSError as e:  # reset: the DUT dropped the TCP link
                return CLOSED, f"recv: {e!r}"
            if not data:
                return CLOSED, f"EOF after {len(incoming)} B"
            incoming += data
            # Alert record: content type 0x15. Hand it to OpenSSL to name it.
            if incoming[:1] == b"\x15" and len(incoming) >= 5:
                n = 5 + int.from_bytes(incoming[3:5], "big")
                if len(incoming) >= n:
                    return _name_alert(obj, inc, incoming[:n])
    finally:
        sock.close()


def _name_alert(obj: ssl.SSLObject, inc: ssl.MemoryBIO, record: bytes) -> tuple[str, str]:
    """Let OpenSSL decrypt the (protected) alert record and name it."""
    inc.write(record)
    try:
        obj.read(1024)
    except ssl.SSLError as e:
        return classify_alert(str(e)), str(e)
    return CLOSED, f"alert record {record[:5].hex()} did not raise"


def clean_handshake(host: str, port: int, window: float) -> bool:
    """A normal TLS handshake within `window` s (the server re-listens after a close)."""
    end = time.monotonic() + window
    while time.monotonic() < end:
        try:
            with socket.create_connection((host, port), timeout=5) as raw:
                with _ctx().wrap_socket(raw) as s:
                    s.settimeout(5)
                    return True
        except (OSError, ssl.SSLError):
            time.sleep(0.5)
    return False


def drive(host: str, port: int, attempts: int, timeout: float, window: float, t: Tally) -> None:
    if not clean_handshake(host, port, 60):
        _log("[baseline] no clean TLS handshake within 60 s")
        return
    for i in range(attempts):
        outcome, detail = tamper_once(host, port, timeout)
        ok = clean_handshake(host, port, window)
        t.add(outcome, ok)
        _log(f"[{i + 1}/{attempts}] {outcome} ({detail}) recovered={ok}")
        if outcome == CONNECT_FAIL and not ok:
            _log("[stop] the DUT stopped answering")
            return


def run_on_hardware(args) -> int:
    t = Tally()
    if args.device_tls:
        host, _, port = args.device_tls.rpartition(":")
        drive(host, int(port), args.attempts, args.timeout, args.recover_window, t)
        status, reasons = verdict(t, "", args.attempts)
        for r in reasons:
            _log(f"[FAIL] {r}")
        _log(result_line(t, status))
        return 0 if status == PASS else 1

    from hitl_client import Reservation
    from provision import check_flash, dut_target, provision_dut

    res = Reservation(server=args.server, owner=args.owner)
    res.acquire()
    try:
        creds = res.wifi()
        if not creds:
            raise SystemExit("rig serves no AP; pass --device-tls")
        ssid, password = creds
        if args.bundle:
            _log(f"[flash] {os.path.basename(args.bundle)} -> {res.host}")
            res.scp_to([args.bundle])
            check_flash(
                res.ssh(
                    f"hitl-flash {res.tmp}/{os.path.basename(args.bundle)} --erase-fs "
                    f"--monitor --monitor-seconds 6",
                    capture=True,
                    timeout=200,
                )
            )
        redirect = provision_dut(res, ssid, password, args.improv_timeout, args.improv_attempts)
        host, port = dut_target(redirect, "wss")
        _log(f"[dut] {host}:{port}")
        with res.forward(host, port) as local_port:
            drive("localhost", local_port, args.attempts, args.timeout, args.recover_window, t)
    finally:
        res.release()  # fetches the DUT serial log into res.serial_logs
    serial = "\n".join(res.serial_logs.values())
    status, reasons = verdict(t, serial, args.attempts)
    for ln in crash_lines(serial)[:20]:
        _log(f"[serial] {ln}")
    for r in reasons:
        _log(f"[FAIL] {r}")
    if status != PASS:
        _log(res.serial_tail())
    _log(result_line(t, status))
    return 0 if status == PASS else 1


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--bundle", default=default_flashbundle())
    ap.add_argument("--device-tls", help="host:port of an already-provisioned DUT")
    ap.add_argument("--attempts", type=int, default=int(os.environ.get("HITL_ATTEMPTS", "20")))
    ap.add_argument("--timeout", type=float, default=15.0, help="per-attempt deadline, s")
    ap.add_argument("--recover-window", type=float, default=20.0)
    ap.add_argument("--improv-timeout", type=float, default=90.0)
    ap.add_argument("--improv-attempts", type=int, default=3)
    args = ap.parse_args()
    raise SystemExit(run_on_hardware(args))


if __name__ == "__main__":
    main()
