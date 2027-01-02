"""Park every native-USB C6/C3 DUT off the air when its reservation ends.

Why: a provisioned DUT keeps its Wi-Fi credentials, so after its reservation ends it
stays on (or rejoins) the rig's bench AP. On hitl-rig-mac-2 the CoreWLAN host-AP admits
only 5 stations and both bench phones hold one each, so three idle lamps left over from
earlier reservations fill it, and the next reserved lamp gets deauth reason 5 ("AP
unable to handle all associated STAs") on every auth and never leases (PR #1146's CI,
2026-12-20). On every rig, idle DUTs that rejoin also churn the AP's station table.

The park: `esptool --before usb_reset --after no_reset chip_id` resets the chip into the
ROM download loop and leaves it there ("Staying in bootloader"). App and radio are
stopped, so the AP ages the station out. Flash is untouched; the next reservation's
flash (or any reset) boots the app again. Only DUTs that esptool_reset resolves to the
native USB-Serial-JTAG reset are parked this way.

A P4 (`esp32p4*` unit, a UART-bridge board: CH343, no USB reset into the ROM loop) is
parked on its console instead: `WIFI MODE offline`, which the P4 forwards to its C6
front end (the radio's owner). The C6 says goodbye to the AP and persists the mode
(docs/design/wifi-rejoin-policy.md); a restart then leaves the radio off and the lamp deaf
to open meshes, also after a power cut. The next reservation's Improv or
wired provision switches it back to `auto` ("provisioned while offline -> mode auto"),
and every P4 test provisions. rig-1's AP took 8 stations, and two idle P4s held two of
them for a day (2026-12-25: 662 minutes at the cap, a join refused).

Not parked here: the led-mapper Pis (network DUTs). Tests reach them over the LAN (their
`.local` name), and only improv_e2e puts them on the rig AP, where they then stay. A
release can't reach their shell (CI has no credential for them), so dropping that link
belongs on the rig side (`nmcli device disconnect wlan0` on the Pi; Improv's own
`connection up` rejoins it).

Opt out with HITL_PARK_ON_RELEASE=0 in the client's environment (a dev loop that
reuses a running board with --no-flash / --device-ws across reservations), or per DUT
in the catalog (HITL_PARK_ON_RELEASE[_N]=0 in the component env, for an always-on
fixture). A fixture unit is never parked, whatever its env says: HITL_FIXTURE_IMAGE
set, or a unit named or typed `coil`/`fixture` (is_fixture). The park is best-effort
and bounded: it never changes a test's verdict. It runs in hitl_client.Reservation.release(), after the
serial capture has let go of the port and before the reservation (and, on a Linux rig,
its container) goes away. A client that dies without releasing does not park.

The client-side helpers are pure (no ssh) so they unit-test offline.
"""

from __future__ import annotations

import base64
import re
import shlex
from typing import Mapping

import esptool_reset
import serial_capture

ENV_OPT_OUT = "HITL_PARK_ON_RELEASE"
PARKED = "Staying in bootloader"
# One esptool connect is a few seconds; a stuck port must not hold the release long.
PER_DUT_TIMEOUT = 40
REMOTE_TIMEOUT = 120


def enabled(env: Mapping[str, str]) -> bool:
    """False only when the client's environment opts out (HITL_PARK_ON_RELEASE=0)."""
    return (env.get(ENV_OPT_OUT) or "1").strip().lower() not in ("0", "false", "no", "off")


# Never parked, whatever the catalog env says: an always-on fixture. mac-2's COIL
# ("SilviasLamp") is the lamp the bench's station keeper keeps lit on the house LAN;
# parking it took it dark (2026-12-20). Matched on the unit's name and type, so a
# catalog that misses HITL_PARK_ON_RELEASE / HITL_FIXTURE_IMAGE is still covered.
FIXTURE_WORDS = ("coil", "fixture")


def is_fixture(unit_env: Mapping[str, str], unit_name: str = "") -> bool:
    """A fixture unit: HITL_FIXTURE_IMAGE set, or a unit name/type naming a fixture."""
    if (unit_env.get("HITL_FIXTURE_IMAGE") or "").strip():
        return True
    names = (
        unit_name or "",
        unit_env.get("HITL_UNIT_NAME") or "",
        unit_env.get("HITL_UNIT_TYPE") or "",
    )
    return any(w in n.lower() for n in names for w in FIXTURE_WORDS)


def park_indexes(unit_env: Mapping[str, str], unit_name: str = "") -> list[int]:
    """The reservation's DUT indexes to park: those esptool_reset gives the native
    USB-Serial-JTAG reset (C6/C3). The unit env is the reservation's HITL_* env.

    Never parked: a fixture unit (is_fixture), or a DUT whose catalog env opts out
    (HITL_PARK_ON_RELEASE[_N]=0)."""
    if is_fixture(unit_env, unit_name):
        return []
    return [
        n
        for n in esptool_reset.duts(unit_env)
        if esptool_reset.before_mode(unit_env, n) == esptool_reset.USB_RESET
        and enabled({ENV_OPT_OUT: unit_env.get(ENV_OPT_OUT + ("" if n == 0 else f"_{n}"), "")})
    ]


# The in-reservation parker: resolve each DUT's port exactly as the serial logger does
# (serial_capture.REMOTE_LOGGER's ports(): HITL_TTY[_N], HITL_ESP_PORT,
# HITL_ADAPTER_SERIAL, /dev/ttyACM0), then park the ones named on the command line.
REMOTE_PARKER = r"""
import subprocess, sys

ns = {"__name__": "hitl_serial_logger"}
exec(compile(LOGGER, "logger", "exec"), ns)
want = {int(a) for a in sys.argv[1:]}


def esptool(port, tries):
    for exe in (["esptool.py"], ["esptool"], [sys.executable, "-m", "esptool"]):
        argv = exe + ["--chip", "auto", "--port", port, "--before", "usb_reset",
                      "--after", "no_reset", "chip_id"]
        try:
            p = subprocess.run(argv, capture_output=True, text=True, timeout=TIMEOUT)
        except FileNotFoundError:
            continue
        except subprocess.TimeoutExpired:
            return "timeout"
        out = (p.stdout or "") + (p.stderr or "")
        if "Staying in bootloader" in out:
            return "parked"
        if tries > 1:
            return esptool(port, tries - 1)
        lines = [l for l in out.splitlines() if l.strip()]
        return "rc=%d %s" % (p.returncode, (lines[-1] if lines else "")[:160])
    return "no esptool"


found = dict(ns["ports"]())
for n in sorted(want):
    port = found.get(n)
    print("park: dut%d %s %s" % (n, port or "-", esptool(port, 2) if port else "no port"), flush=True)
"""


# P4 units (UART bridge): parked on the console, see the module docstring.
P4_TYPE_PREFIX = "esp32p4"
CONSOLE_PARK_LINE = "WIFI MODE offline"
# The C6 front end's confirmation (it prints its policy after the change). The P4's own
# "[wifi] policy -> offline" line is NOT it: two readers share UART0, and a copy the
# player's console hook reads never reaches the C6.
CONSOLE_PARKED = "[c6] [wifi] mode=offline"
CONSOLE_TRIES = 8
CONSOLE_WAIT_S = 4


def console_park_indexes(unit_env: Mapping[str, str], unit_name: str = "") -> list[int]:
    """The DUTs to park on the console: DUT 0 of a P4 unit (HITL_UNIT_TYPE esp32p4*)
    that is not native USB. Never a fixture, never a DUT whose catalog env opts out."""
    if is_fixture(unit_env, unit_name):
        return []
    utype = (unit_env.get("HITL_UNIT_TYPE") or "").strip().lower()
    if not utype.startswith(P4_TYPE_PREFIX):
        return []
    if esptool_reset.before_mode(unit_env, 0) == esptool_reset.USB_RESET:
        return []
    if not enabled({ENV_OPT_OUT: unit_env.get(ENV_OPT_OUT, "")}):
        return []
    return [0]


# The in-reservation console parker: same port resolution as REMOTE_PARKER. Opens the port
# as serial_capture does (RTS dropped before DTR: the other order resets the board), sends
# the line until the C6 confirms, then restarts the board: only a boot in offline mode
# leaves the radio off and the mesh silent. Without the restart a lamp in no mesh goes on
# listening and joins the first open mesh it hears, and a P4 that restarted before the line
# does too. Prints one `park:` line per DUT.
REMOTE_CONSOLE_PARKER = r"""
import sys, time

ns = {"__name__": "hitl_serial_logger"}
exec(compile(LOGGER, "logger", "exec"), ns)
want = {int(a) for a in sys.argv[1:]}


def offline(port):
    try:
        import serial
    except ImportError:
        return "no pyserial"
    try:
        s = serial.Serial(port, 115200, timeout=0.2)
    except Exception as e:
        return "open failed: %s" % str(e)[:120]
    s.rts = False
    s.dtr = False
    buf = b""
    try:
        for _ in range(TRIES):
            s.write((LINE + "\n").encode())
            s.flush()
            end = time.monotonic() + WAIT
            while time.monotonic() < end:
                buf += s.read(4096)
                while b"\n" in buf:
                    raw, buf = buf.split(b"\n", 1)
                    t = raw.decode("utf-8", "replace")
                    if CONFIRM in t:
                        s.rts = True  # EN low
                        time.sleep(0.1)
                        s.rts = False
                        return "offline"
                    if t.startswith("[c6] [wifi]") and "refused:" in t:
                        return "refused: " + t.strip()[:120]
        return "no confirmation"
    finally:
        s.close()


found = dict(ns["ports"]())
for n in sorted(want):
    port = found.get(n)
    print("park: dut%d %s %s" % (n, port or "-", offline(port) if port else "no port"), flush=True)
"""


def remote_script() -> str:
    """REMOTE_PARKER with the logger's port resolution and the timeout inlined."""
    return (
        f"LOGGER = {serial_capture.REMOTE_LOGGER!r}\n"
        f"TIMEOUT = {PER_DUT_TIMEOUT}\n" + REMOTE_PARKER
    )


def console_script() -> str:
    """REMOTE_CONSOLE_PARKER with the logger's port resolution and its knobs inlined."""
    return (
        f"LOGGER = {serial_capture.REMOTE_LOGGER!r}\n"
        f"LINE = {CONSOLE_PARK_LINE!r}\n"
        f"CONFIRM = {CONSOLE_PARKED!r}\n"
        f"TRIES = {CONSOLE_TRIES}\n"
        f"WAIT = {CONSOLE_WAIT_S}\n" + REMOTE_CONSOLE_PARKER
    )


def console_park_cmd(indexes: list[int]) -> str:
    """Shell command that parks P4 DUTs `indexes` on the console (see park_cmd)."""
    return _cmd(console_script(), indexes)


def park_cmd(indexes: list[int]) -> str:
    """Shell command that parks DUTs `indexes` and prints one `park:` line per DUT.
    Uses the python3 the serial logger uses (the one that imports pyserial)."""
    return _cmd(remote_script(), indexes)


def _cmd(script: str, indexes: list[int]) -> str:
    b64 = base64.b64encode(script.encode()).decode()
    run = "import base64,sys;exec(base64.b64decode(sys.argv.pop(1)))"
    args = " ".join(str(int(n)) for n in indexes)
    return (
        serial_capture.PY_SELECT
        + 'if [ -z "$PY" ]; then echo "park: no python3 with pyserial"; exit 0; fi; '
        + f'"$PY" -c {shlex.quote(run)} {b64} {args}'
    )


_LINE = re.compile(r"^park: (dut\d+|no python3.*)(?: (\S+) (.*))?$")


def parse(out: str) -> list[str]:
    """The parker's `park:` lines, for the log (anything else is dropped)."""
    return [line.strip() for line in (out or "").splitlines() if _LINE.match(line.strip())]
