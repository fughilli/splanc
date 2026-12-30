"""Restore a bench FIXTURE board before journeys that drive it.

hitl-rig-mac-2's COIL lamp is a C6 running the Splanc player: the tripod phones aim
their cameras at it (journeys/mapping_real.json, dialled with --device-ws). Since
2026-12-17 that board is ALSO a plain pool unit (`coil`, type esp32c6), so any C6
test may have flashed its own firmware onto it, wiping the lamp's player firmware,
Wi-Fi credentials, LED config + map and device certificate.

So the units that drive the fixture (the `+coil` phone units) carry
HITL_FIXTURE_IMAGE: a host-local full-flash image of the fixture as it should be,
read off the healthy board with `esptool read_flash 0 ALL`. It holds the bench
Wi-Fi credentials, so it lives only on the bench host (/var/lib/hitl/fixtures,
0700 to the reservation user) and is never copied off it. Before the journeys run,
the runner writes the image back over USB (the board's port resolved from its
HITL_ADAPTER_SERIAL, as everywhere on the darwin benches) and waits until the
fixture's player socket answers again.

Units without HITL_FIXTURE_IMAGE are untouched: restore_fixture() is a no-op.
"""

from __future__ import annotations

import shlex
import time
from typing import Callable
from urllib.parse import urlparse

# The darwin benches' nix python carries pyserial; the reserved session's bare
# python3 is the system one on macOS and lacks it (see ios_reservation.py).
_PY = '"$( [ -x /run/current-system/sw/bin/python3 ] && echo /run/current-system/sw/bin/python3 || echo python3 )"'

# Resolve the reserved board's serial port from HITL_ADAPTER_SERIAL (its MAC, matched
# case- and separator-insensitively against each port's USB serial number). macOS
# lists both /dev/tty.* and /dev/cu.*; esptool wants the callout (cu) device.
_FIND_PORT = (
    _PY
    + ' -c "import os,re,serial.tools.list_ports as L\n'
    + "w=re.sub(r'[^0-9a-f]','',os.environ.get('HITL_ADAPTER_SERIAL','').lower())\n"
    + "p=[x.device for x in L.comports() if w and re.sub(r'[^0-9a-f]','',(x.serial_number or '').lower())==w]\n"
    + "print(p[0].replace('/dev/tty.','/dev/cu.') if p else '')\""
)


def image_query_cmd() -> str:
    """Command printing the unit's fixture image path ('' when it has none)."""
    return 'printf %s "${HITL_FIXTURE_IMAGE:-}"'


def restore_cmd(image: str) -> str:
    """Command writing the full-flash fixture `image` back onto the reserved board,
    then hard-resetting it into the restored firmware. Fails (non-zero) when the
    image is missing or the board's port can't be resolved."""
    img = shlex.quote(image)
    return (
        "set -e; export PATH=/run/current-system/sw/bin:$PATH; "
        f'test -r {img} || {{ echo "fixture image {image} not readable" >&2; exit 3; }}; '
        f"PORT=$({_FIND_PORT}); "
        'test -n "$PORT" || { echo "fixture board ($HITL_ADAPTER_SERIAL) not found" >&2; exit 4; }; '
        'echo "fixture port $PORT"; '
        # A native USB-Serial-JTAG board: say so rather than rely on esptool's port
        # auto-detection. The image is the whole flash, so write it at 0x0 as-is.
        'esptool.py --chip esp32c6 --port "$PORT" --baud 460800 '
        "--before usb_reset --after hard_reset write_flash "
        f"--flash_mode keep --flash_freq keep --flash_size keep 0x0 {img}"
    )


def target_of(device_ws: str) -> tuple[str, int]:
    """(host, port) the fixture's player socket listens on, from its wss:// URL."""
    u = urlparse(device_ws)
    if not u.hostname:
        raise ValueError(f"no host in fixture URL {device_ws!r}")
    return u.hostname, u.port or (443 if u.scheme in ("wss", "https") else 80)


def reachable_cmd(host: str, port: int, timeout_s: float) -> str:
    """Command that polls TCP host:port until it accepts (exit 0) or `timeout_s`
    passes (exit 1). Run in the reservation: the bench host shares the fixture's LAN."""
    return (
        _PY
        + ' -c "import socket,sys,time\n'
        + f"end=time.time()+{timeout_s:g}\n"
        + "while time.time()<end:\n"
        + "  try:\n"
        + f"    socket.create_connection(({host!r},{port}),timeout=3).close(); sys.exit(0)\n"
        + "  except OSError: time.sleep(2)\n"
        + 'sys.exit(1)"'
    )


def restore_fixture(
    res,
    device_ws: str,
    log: Callable[[str], None] = print,
    reach_timeout_s: float = 180.0,
) -> bool:
    """Restore the reserved unit's fixture board when the unit names one.

    Returns False (and does nothing) for a unit without HITL_FIXTURE_IMAGE, True
    after a restore whose player socket answered again. Raises SystemExit when a
    restore was due but failed: the journeys would only time out against a board
    running some other test's firmware."""
    q = res.ssh(image_query_cmd(), capture=True, timeout=30)
    image = (q.stdout or "").strip()
    if not image:
        return False
    if not device_ws:
        raise SystemExit(
            "fixture unit: pass --device-ws (the fixture's player socket) so the "
            "restored board can be checked before the journeys"
        )
    host, port = target_of(device_ws)
    log(f"[fixture] restoring the fixture board from {image} …")
    t0 = time.monotonic()
    r = res.ssh(restore_cmd(image), capture=True, timeout=300)
    if r.returncode != 0:
        log((r.stdout or "")[-1500:] + (r.stderr or "")[-1500:])
        raise SystemExit(f"fixture restore failed (rc {r.returncode})")
    log(f"[fixture] flashed in {time.monotonic() - t0:.0f}s; waiting for {host}:{port} …")
    w = res.ssh(
        reachable_cmd(host, port, reach_timeout_s), capture=True, timeout=reach_timeout_s + 60
    )
    if w.returncode != 0:
        raise SystemExit(
            f"fixture restored but {host}:{port} did not answer within {reach_timeout_s:g}s "
            "(Wi-Fi join / DHCP?); see the board's serial log"
        )
    log(f"[fixture] {host}:{port} is back after {time.monotonic() - t0:.0f}s")
    return True
