"""HITL tool: measure a Seeed XIAO ESP32-C6's RF switch states on a rig.

The XIAO routes its radio through an RF switch: GPIO3 powers it, GPIO14 picks the
on-board ceramic antenna (LOW) or the U.FL connector (HIGH)
(docs/design/xiao-esp32c6.md). Firmware before the board profile never drove
GPIO3, so the switch ran unpowered. This tool measures each state on one DUT:

1. reserve (pin the unit with HITL_DEVICE / --device), flash (unless --no-flash),
   provision onto the rig's AP;
2. for each --phases entry: set the state from the DUT console ("asis" sends
   nothing; "rfsw-off" unpowers the switch like the old firmware; "onboard" /
   "external" select the antenna), then for --seconds run a wss RPC loop
   (get_hardware_config, ~1 KB replies: DUT -> rig goodput) while sampling the
   rig AP's station dump for the DUT (signal, tx/rx bitrate);
3. leave the board on the antenna whose link worked best (--restore), persisted.

Not a gate (never in the hitl CI lane): a manual measurement, e.g.

    HITL_SERVER=http://hitl-rig-4:8087 HITL_DEVICE=c6-86ff9c HITL_OWNER=me \\
      bazel run //pi/hitl/harness:rf_antenna -- --phases rfsw-off,onboard,external

DUT serial is captured with the reservation and written next to the results.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shlex
import sys
import threading
import time

import rf_antenna_core as core

# Runs in the reservation container next to wss_video_latency.py (its stdlib ws
# helpers): one wss session to the DUT, hello, then get_hardware_config requests
# pipelined 4 deep for N s (each reply carries the board descriptor, ~1 KB: DUT -> AP
# traffic). Prints {"bytes", "replies", "seconds", "errors"} as one JSON line.
_TRAFFIC = r"""
import json, os, socket, ssl, sys, time, base64
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[3])))
import wss_video_latency as w
host, secs = sys.argv[1], float(sys.argv[2])
REQ = bytes([0x92, 0x02, 0x00])  # ClientMessage.get_hardware_config = 34, empty
t0 = time.time(); n = 0; rep = 0; err = 0
while time.time() - t0 < secs:
    try:
        raw = socket.create_connection((host, 443), timeout=10)
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
        s = ctx.wrap_socket(raw, server_hostname=host); s.settimeout(10)
        key = base64.b64encode(os.urandom(16)).decode()
        s.sendall(("GET /ws HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % (host, key)).encode())
        resp = b""
        while b"\r\n\r\n" not in resp:
            c = s.recv(1)
            if not c: raise ConnectionError("upgrade closed")
            resp += c
        rd = w.WsReader()
        s.sendall(w.ws_frame(w.client_hello()))
        out = 0
        while time.time() - t0 < secs:
            while out < 4:
                s.sendall(w.ws_frame(REQ)); out += 1
            data = s.recv(65536)
            if not data: raise ConnectionError("closed")
            n += len(data)
            for op, p in rd.feed(data):
                if op == 2:
                    rep += 1; out = max(0, out - 1)
        s.close()
    except (OSError, ConnectionError, ValueError):
        err += 1
        time.sleep(0.5)
print(json.dumps({"bytes": n, "replies": rep, "seconds": time.time() - t0, "errors": err}))
"""
_PROBE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "wss_video_latency.py")


_BUNDLE_RUNFILE = "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _bundle_default() -> str | None:
    rf = os.environ.get("HITL_BUNDLE_RUNFILE") or _BUNDLE_RUNFILE
    try:
        from python.runfiles import runfiles

        p = runfiles.Create().Rlocation(rf)
        return p if p and os.path.exists(p) else None
    except Exception:
        return None


def console(res, line: str, listen: float = 4.0) -> str:
    """Write one console line to the DUT and return what it printed meanwhile."""
    cmd = (
        "stty -F /dev/ttyACM0 raw -echo 115200 2>/dev/null; "
        f"timeout {listen:g} cat /dev/ttyACM0 & sleep 1; "
        f"printf '%s\\n' {shlex.quote(line)} > /dev/ttyACM0; wait"
    )
    p = res.ssh_serialized(cmd, capture=True, timeout=60)
    out = (p.stdout or "") + (p.stderr or "")
    # The reply lines only: the rest is the DUT's ordinary log scrolling past.
    mine = [x for x in out.splitlines() if x.startswith("[board]")]
    _log(f"[console] {line!r} -> " + (" | ".join(mine) if mine else "(no [board] reply seen)"))
    return out


def measure(res, host: str, name: str, seconds: float, every: float) -> dict:
    ph = core.Phase(name)
    result: dict = {}
    b64 = base64.b64encode(_TRAFFIC.encode()).decode()

    def traffic() -> None:
        p = res.ssh(
            f"python3 -c \"import base64;exec(base64.b64decode('{b64}'))\" {host} {seconds:g} "
            f"{res.tmp}/wss_video_latency.py",
            capture=True,
            timeout=seconds + 60,
        )
        for line in reversed((p.stdout or "").splitlines()):
            try:
                result.update(json.loads(line))
                break
            except ValueError:
                continue

    th = threading.Thread(target=traffic, daemon=True)
    th.start()
    t_end = time.time() + seconds
    time.sleep(min(3.0, every))  # let the rate controllers see the traffic first
    while time.time() < t_end:
        try:
            core.add_station_sample(ph, res.wifi_station(host))
        except Exception as e:  # noqa: BLE001 - one lost sample is not a phase failure
            _log(f"[{name}] station sample failed: {e}")
        time.sleep(every)
    th.join(timeout=90)
    if result.get("seconds"):
        ph.goodput_kbps = result.get("bytes", 0) / 1000.0 / result["seconds"]
        ph.traffic_errors = int(result.get("errors", 0))
    return core.summary(ph)


def run(args) -> int:
    from hitl_client import Reservation
    from provision import check_flash, dut_target, provision_dut

    phases = [p.strip() for p in args.phases.split(",") if p.strip()]
    bad = [p for p in phases if p not in core.PHASES]
    if bad:
        raise SystemExit(f"unknown phase(s) {bad}; known: {sorted(core.PHASES)}")
    out_dir = args.out_dir or os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or os.getcwd()
    os.makedirs(out_dir, exist_ok=True)
    res = Reservation(server=args.server, owner=args.owner, device=args.device)
    res.acquire()
    summaries: list[dict] = []
    board: dict | None = None
    rc = 1
    try:
        creds = res.wifi()
        if not creds:
            raise SystemExit("rig serves no AP")
        ssid, password = creds
        bundle = None if args.no_flash else (args.bundle or _bundle_default())
        if not args.no_flash and not bundle:
            raise SystemExit("no flash bundle (pass --bundle, or --no-flash to measure as-is)")
        if bundle:
            _log(f"[flash] {os.path.basename(bundle)} -> {res.host}")
            remote = res.put(bundle, f"rf_{os.path.basename(bundle)}")
            check_flash(
                res.ssh(
                    f"hitl-flash {remote} --monitor --monitor-seconds 8",
                    capture=True,
                    timeout=200,
                )
            )
        redirect = provision_dut(res, ssid, password, 60.0, 3)
        res.scp_to([_PROBE])
        host, _ = dut_target(redirect, "wss")
        _log(f"[dut] {host}")
        board = core.parse_board_line(console(res, "BOARD STATUS"))
        _log(f"[board] {board}")
        for name in phases:
            cmds = core.PHASES[name]
            if cmds:
                if board is None:
                    _log(f"[{name}] skipped: the firmware has no BOARD console (old image)")
                    continue
                for cmd in cmds:
                    console(res, cmd)
                time.sleep(args.settle)
                # Read the switch back (the pin levels) so a phase is never mislabeled.
                console(res, "BOARD STATUS")
            s = measure(res, host, name, args.seconds, args.every)
            summaries.append(s)
            print(core.result_line(s), flush=True)
        if board and board.get("board") == "xiao-c6":
            # rfsw-off is a bench knob: power the switch again whatever happens next.
            console(res, "BOARD RFSW ON")
            if args.restore != "none":
                pick = core.pick_antenna(
                    summaries, None if args.restore == "auto" else args.restore
                )
                console(res, f"BOARD ANTENNA {pick.upper()}")
                after = core.parse_board_line(console(res, "BOARD STATUS"))
                print(f"RESULT rf_antenna restored antenna={pick} board={after}", flush=True)
        rc = 0
    finally:
        res.release()
        with open(os.path.join(out_dir, "rf_antenna.json"), "w", encoding="utf-8") as f:
            json.dump({"board": board, "phases": summaries}, f, indent=1)
        for name, text in res.serial_logs.items():
            try:
                safe = re.sub(r"[^A-Za-z0-9_.-]", "_", name)
                with open(os.path.join(out_dir, f"serial_{safe}.log"), "w", encoding="utf-8") as f:
                    f.write(text)
            except OSError:
                pass
    return rc


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("--server", default=None)
    ap.add_argument("--owner", default=None)
    ap.add_argument("--device", default=None, help="unit name (else $HITL_DEVICE)")
    ap.add_argument("--bundle", default=None)
    ap.add_argument("--no-flash", action="store_true", help="measure the firmware already on it")
    ap.add_argument("--phases", default="rfsw-off,onboard,external")
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--every", type=float, default=2.0, help="station sample period (s)")
    ap.add_argument("--settle", type=float, default=3.0, help="s after a switch change")
    ap.add_argument(
        "--restore",
        default="auto",
        choices=["auto", "onboard", "external", "none"],
        help="antenna to leave the board on (auto: the better measured link)",
    )
    ap.add_argument("--out-dir", default=None)
    sys.exit(run(ap.parse_args()))


if __name__ == "__main__":
    main()
