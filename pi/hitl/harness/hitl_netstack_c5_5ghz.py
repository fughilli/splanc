"""netstack ESP32-C5 port, M5: the WPA2 station on our own rings, on 5 GHz.

Reserves two rig-4 C5 units. The first runs //firmware/netstack:c5_softap, a vendor WPA2
access point on a 5 GHz channel with a 60 s group rekey (a test peer, so no rig-host
change). The second runs c5_sta_probe in 5 GHz mode: it joins the AP on our rings (OFDM
only, every frame of ours at 6 Mb/s), runs DHCP, ARP and pings under CCMP (hardware AES),
the ACK study at 6/12/24/54 Mb/s and lower power, then holds the association until the
AP's group rekey is serviced. The SSID and PSK are generated per run and sent to both
boards over the console (never logged). Both units are held as one gang
(`mesh_gang.acquire_gang`: it lets go and retries rather than holding one unit idle while
the other queues). Afterwards the AP's own receive counts per block are read from its
console (`DUMP`), which tells a frame the AP never received from an ACK we missed.
See docs/design/netstack-c5-port.md, M5.

Both consoles are saved with the test outputs (``c5_5ghz_ap.log``, ``c5_5ghz_sta.log``).
A failure to reserve or flash either unit is rig trouble and a FAIL.

    bazel run //pi/hitl/harness:netstack_c5_5ghz -- [--device STA] [--ap-device AP]
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import tempfile
import threading
from contextlib import ExitStack

import netstack_c5_sta_core as core
from hitl_netstack_c5_rx_sniff import _default_bundle, console_ask, flash_run
from hitl_netstack_c5_sta import serve_syncs
from mesh_gang import acquire_gang

CHANNEL = 36  # UNII-1, no DFS
REKEY_S = 60  # the vendor AP's minimum
HOLD_S = 90  # how long the station waits for the rekey


def _save(name: str, text: str) -> None:
    out = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or tempfile.gettempdir()
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, name), "w", encoding="utf-8") as f:
        f.write(text)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", ""))
    ap.add_argument("--device", default="", help="station unit, e.g. c5-f9317c")
    ap.add_argument("--ap-device", default="", help="access-point unit, e.g. c5-f92f80")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE", ""), help="station")
    ap.add_argument("--ap-bundle", default=os.environ.get("HITL_AP_BUNDLE", ""))
    ap.add_argument("--seconds", type=float, default=300.0, help="station console deadline")
    return ap.parse_args(argv)


def run(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    sta_bundle = args.bundle or _default_bundle("HITL_BUNDLE_RUNFILE")
    ap_bundle = args.ap_bundle or _default_bundle("HITL_AP_BUNDLE_RUNFILE")
    if not sta_bundle or not ap_bundle:
        print("FAIL: need the station and AP bundles (--bundle, --ap-bundle)", file=sys.stderr)
        return 1
    ssid = "splanc-m5-" + secrets.token_hex(3)
    psk = secrets.token_hex(12)
    snaps: dict = {}
    done = threading.Event()
    stack = ExitStack()
    try:
        ap_res, sta_res = acquire_gang(
            stack,
            [args.ap_device or None, args.device or None],
            server=args.server or None,
            sku="esp32c5",
        )
        print(f"[c5] AP unit {ap_res.id}, station unit {sta_res.id} on {ap_res.server}", flush=True)
        apcfg = f"APCFG {ssid.encode().hex()} {psk.encode().hex()} {CHANNEL} {REKEY_S}"
        rc, ap_log = flash_run(
            ap_res, ap_bundle, 60, "AP UP", "c5_5ghz_ap_boot.log", console=("NEED_APCFG", apcfg)
        )
        up = core.parse_ap_up(ap_log)
        if rc != 0 or not up:
            print("FAIL: the test AP did not come up (rig trouble)", flush=True)
            return 1
        print(f"[c5] test AP up on channel {up[0]}", flush=True)
        server: list[threading.Thread] = []

        def start(syncd: str) -> None:
            t = threading.Thread(
                target=serve_syncs,
                args=(sta_res, syncd, done, snaps),
                kwargs={"read_ap": lambda ip: None},
                daemon=True,
            )
            t.start()
            server.append(t)

        rc, log = flash_run(
            sta_res,
            sta_bundle,
            args.seconds,
            "M3 VERDICT",
            "c5_5ghz_sta.log",
            (ssid, psk, f"5 {HOLD_S}"),
            start,
        )
        done.set()
        for t in server:
            t.join(timeout=90)
        _, dump = console_ask(ap_res, "DUMP", "END")
        _save("c5_5ghz_ap.log", ap_log + "\n" + dump)
    except Exception as e:  # noqa: BLE001 - reserve/scp/ssh trouble is a FAIL, never a skip
        print(f"FAIL: rig trouble: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    finally:
        done.set()
        stack.close()
    if rc == 3:
        print("FAIL: flashing the station failed (rig trouble)", flush=True)
        return 1
    ap_rx, ap_sta = core.parse_ap_dump(dump)
    rows = core.ap_rows_5g(core.parse_ackrate(log), ap_rx)
    print("[c5] 5 GHz ACK study (one attempt per frame; AP rx = datagrams the AP got):")
    for r in rows:
        print(
            f"[c5]   {r['rate']:>4} gap {r['gap_ms']} ms pwr {r['pwr']}: "
            f"acked {r['acked']}/{r['sent']}  AP rx {r['ap_rx']}  "
            f"AP signal at us {r['ap_rssi_at_us']} dBm",
            flush=True,
        )
    print(f"[c5]   station RSSI at the AP: {ap_sta}", flush=True)
    _save("c5_5ghz_report.json", json.dumps({"rows": rows, "ap_sta": ap_sta}, indent=2))
    status, why = core.verdict_5g(log, up[0])
    print(f"{status}: netstack C5 M5 5 GHz station: {why}", flush=True)
    return 0 if status == "PASS" else 1


if __name__ == "__main__":
    sys.exit(run())
