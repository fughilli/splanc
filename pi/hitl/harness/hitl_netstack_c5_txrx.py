"""netstack ESP32-C5 port, M2: transmit from our TX ring on C5 silicon, and the RX hand-over.

Reserves an ``esp32c5`` unit, flashes //firmware/netstack:c5_txrx_probe_flashbundle,
resets the board and reads its console until ``M2 VERDICT``. The firmware sends
broadcast probe requests (APs must answer to our MAC), unicast probe requests to the
strongest AP (the ACK rate is measured), and frames to a station that does not exist (the
completion word must say ACK timeout, every time), then studies the RX DMA hand-over and
checks the fix (RxRing::install_verified) on 30 hand-overs. The host re-checks the
``M2 RESULT`` line (netstack_c5_txrx_core). See docs/design/netstack-c5-port.md, M2.

The DUT's console is saved with the test outputs (``c5_txrx_console.log``) and the
reservation's serial capture. A failure to reserve or flash is rig trouble and a FAIL.

    bazel run //pi/hitl/harness:netstack_c5_txrx -- [--server URL] [--device c5-f930d0]
"""

from __future__ import annotations

import sys

import netstack_c5_txrx_core as core
from hitl_netstack_c5_rx_sniff import flash_and_read, parse_args


def run(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    rc, log = flash_and_read(
        args, "c5_txrx_probe_flashbundle.tar", "M2 VERDICT", "c5_txrx_console.log"
    )
    if rc == 3:
        print("FAIL: flashing the C5 failed (rig trouble)", flush=True)
        return 1
    if rc == -1:
        print(f"FAIL: {log}", file=sys.stderr)
        return 1
    for name, s in core.parse_study(log).items():
        print(f"[c5] hand-over study {name}: {s}", flush=True)
    status, why = core.verdict(log)
    print(f"{status}: netstack C5 M2 TX: {why}", flush=True)
    return 0 if status == "PASS" else 1


if __name__ == "__main__":
    sys.exit(run())
