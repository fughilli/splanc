"""netstack ESP32-C5 port, M3: a WPA2-PSK station on our own MAC rings, on C5 silicon.

Reserves an ``esp32c5`` unit on a rig with a provisioning AP, flashes
//firmware/netstack:c5_sta_probe_flashbundle and hands the board the AP's credentials
over the console (uploaded as a file, sent as hex, never logged). The board joins on our
rings (open auth, association, the 4-way handshake), runs DHCP, ARP and pings with
software CCMP, self-tests the hardware AES block, then sends 40 frames per TX rate to the
AP. At each ``SYNC`` point this script reads the AP's counters for our station
(GET /reservation/<id>/wifi): the AP's signal for our frames and how many it received.
With the board's own ACK count that separates "the AP never got the frame" (a weak
link) from "the AP got it but we missed the ACK" (our MAC). The host re-checks the
``M3 RESULT`` line (netstack_c5_sta_core). See docs/design/netstack-c5-port.md, M3.

The DUT's console (``c5_sta_console.log``) and the AP report (``c5_sta_ap.json``) are
saved with the test outputs. A failure to reserve or flash, or a rig without an AP, is
rig trouble and a FAIL.

    bazel run //pi/hitl/harness:netstack_c5_sta -- [--server URL] [--device c5-f930d0]
"""

from __future__ import annotations

import json
import os
import shlex
import sys
import tempfile
import threading

import netstack_c5_sta_core as core
from hitl_client import Reservation
from hitl_netstack_c5_rx_sniff import _default_bundle, flash_run, parse_args

POLL_S = 1.5


def _save(name: str, text: str) -> None:
    out = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or tempfile.gettempdir()
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, name), "w", encoding="utf-8") as f:
        f.write(text)


def serve_syncs(
    res: Reservation, syncd: str, done: threading.Event, snaps: dict, read_ap=None
) -> None:
    """Until `done`: for each new at_<tag> file the board's SYNC line produced, read the
    AP's counters for our station into snaps[tag], then release the board (go_<tag>).
    `read_ap(ip)` replaces the rig-AP read (M5's test AP has no such API: None)."""
    seen: set[str] = set()
    while not done.is_set():
        p = res.ssh(
            f"cd {shlex.quote(syncd)} 2>/dev/null && for f in at_*; do "
            '[ -f "$f" ] && cat "$f"; done',
            capture=True,
            timeout=60,
        )
        for line in (p.stdout or "").splitlines():
            got = core.sync_ip(line)
            if not got or got[0] in seen:
                continue
            tag, ip = got
            seen.add(tag)
            if read_ap is not None:
                snaps[tag] = read_ap(ip)
                res.ssh(f"touch {shlex.quote(syncd)}/go_{tag}", capture=True, timeout=60)
                continue
            try:
                rep = res.wifi_stations(dut_ip=ip)
                snaps[tag] = core.station(rep)
                snaps[tag + "_raw"] = {
                    "stations": [
                        {k: s.get(k) for k in core.AP_FIELDS + ("mac",)}
                        for s in rep.get("stations") or []
                    ],
                    "missing": rep.get("missing"),
                }
            except Exception as e:  # noqa: BLE001 - recorded; the board goes on
                snaps[tag] = None
                snaps[tag + "_error"] = f"{type(e).__name__}: {e}"
            print(f"[c5] SYNC {tag}: AP view {snaps[tag]}", flush=True)
            res.ssh(f"touch {shlex.quote(syncd)}/go_{tag}", capture=True, timeout=60)
        done.wait(POLL_S)


def report(log: str, snaps: dict) -> None:
    rows = core.ap_rows(core.parse_ackrate(log), snaps)
    print("[c5] ACK study (one attempt per frame; AP rx = frames the AP counted):", flush=True)
    for r in rows:
        print(
            f"[c5]   {r['rate']:>4} gap {r['gap_ms']} ms pwr {r['pwr']}: "
            f"acked {r['acked']}/{r['sent']}  AP rx {r['ap_rx']}  "
            f"AP signal at us {r['ap_rssi_at_us']} dBm  our signal at AP "
            f"{r['our_signal_at_ap']} dBm",
            flush=True,
        )
    for rssi, sent, acked in core.parse_ackbins(log):
        print(f"[c5]   AP at {rssi:>4} dBm: {acked}/{sent} attempts ACKed", flush=True)
    _save("c5_sta_ap.json", json.dumps({"snapshots": snaps, "rows": rows}, indent=2))


def run(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    bundle = args.bundle or _default_bundle()
    if not bundle:
        print("FAIL: no c5_sta_probe_flashbundle.tar (pass --bundle)", file=sys.stderr)
        return 1
    res = Reservation(server=args.server or None, sku=args.sku, device=args.device or None)
    snaps: dict = {}
    done = threading.Event()
    try:
        res.acquire()
        print(f"[c5] reserved {res.id} on {res.server}", flush=True)
        creds = res.wifi()
        if not creds:
            print("FAIL: the rig serves no provisioning AP (rig trouble)", flush=True)
            return 1
        server: list[threading.Thread] = []

        def start(syncd: str) -> None:
            t = threading.Thread(target=serve_syncs, args=(res, syncd, done, snaps), daemon=True)
            t.start()
            server.append(t)

        rc, log = flash_run(
            res, bundle, args.seconds, "M3 VERDICT", "c5_sta_console.log", creds, start
        )
        done.set()
        for t in server:
            t.join(timeout=90)
    except Exception as e:  # noqa: BLE001 - reserve/scp/ssh trouble is a FAIL, never a skip
        print(f"FAIL: rig trouble: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    finally:
        done.set()
        res.release()
    if rc == 3:
        print("FAIL: flashing the C5 failed (rig trouble)", flush=True)
        return 1
    report(log, snaps)
    status, why = core.verdict(log)
    print(f"{status}: netstack C5 M3 station: {why}", flush=True)
    return 0 if status == "PASS" else 1


if __name__ == "__main__":
    sys.exit(run())
