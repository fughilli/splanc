"""Pick esptool's connect-time reset for a reserved DUT from its catalog identity.

Why this exists: esptool (and pyserial) work out "is this a native USB-Serial-JTAG
chip or a classic USB-UART bridge?" by looking the port up in sysfs BY NAME
(/sys/class/tty/<ttyname>). The reservation container sees the HOST's /sys, but the
daemon maps every unit's tty in under the container name /dev/ttyACM0. When another
USB serial device owns the host's ttyACM0 (rig-5: two ESP32-P4 boards with CH343
bridges, 1a86:55d3, enumerate before the C6 DUTs), esptool reads the CH343's VID/PID
for the C6's port, picks the classic DTR/RTS reset, and the C6 never enters download
mode ("Wrong boot mode detected (0x8)"). Now and then the wrong toggling DOES land in
download mode, and an --erase-all flash then drops mid-write and blanks the board.

So never rely on esptool's auto-detection here: the catalog already knows each DUT.
Every ESP32-C6/C3 DUT is wired through its own native USB-Serial-JTAG (discovery only
matches the Espressif USB-JTAG by-id symlinks, and its USB serial is the chip's MAC),
so those get `--before usb_reset`. Anything else (a UART-bridge board) keeps
`default_reset`. The tty NAME is never consulted: it is exactly what lies.

Resolution, per DUT index N (env suffix "" for DUT 0, "_N" otherwise):
  1. HITL_ESPTOOL_BEFORE[_N]   explicit catalog marker (component env), wins;
  2. HITL_UNIT_TYPE in NATIVE_USB_TYPES   (a discovered single-board unit);
  3. HITL_ADAPTER_SERIAL[_N] is a MAC   (Espressif USB-JTAG reports the chip MAC as
     its USB serial; a CH343/CP210x/FTDI serial is not MAC-shaped);
  4. otherwise default_reset.

The container toolbox (pi/hitl/nix/container.nix: hitl-flash, hitl-monitor) mirrors
this resolution; tests/test_esptool_reset.py pins the two in step.

Until a rig runs the toolbox that passes --before itself, the harness also seeds an
esptool config file in a native-USB reservation's container
(~/.config/esptool/esptool.cfg, read by esptool 4.x and 5.x) whose
custom_reset_sequence is esptool's own USB-JTAG reset. esptool uses that sequence for
every connect that resets, so the already-deployed hitl-flash / hitl-monitor and any
ad-hoc `esptool` in the session connect correctly with no redeploy. It is written only
in a Linux reservation container (fresh per reservation, discarded at release), never
on a host-native runner (the Mac bench shares the host user's home).
"""

from __future__ import annotations

import re
import shlex
from typing import Mapping

USB_RESET = "usb_reset"
DEFAULT_RESET = "default_reset"

# Resource types whose DUT is always attached through the chip's own USB-Serial-JTAG.
# esp32c6-quarantine: a native-USB C6 pulled from the pool (catalog.json chip_overrides);
# an explicit --unit repair check still needs the native-USB reset. esp32c5: the 5 GHz
# mesh dev boards (same USB-Serial-JTAG peripheral and reset sequence).
NATIVE_USB_TYPES = frozenset({"esp32c6", "esp32c3", "esp32c6-quarantine", "esp32c5"})

# esptool's USBJTAGSerialReset (esptool/reset.py, identical in 4.8 and 5.x) as a
# custom_reset_sequence string: idle, IO9 low, reset through (1,1), release.
USB_JTAG_SEQUENCE = "R0|D0|W0.1|D1|R0|W0.1|R1|D0|R1|W0.1|D0|R0"

_MAC = re.compile(r"^[0-9A-Fa-f]{2}([:-]?[0-9A-Fa-f]{2}){5}$")
_ENV_KEYS = ("HITL_ESPTOOL_BEFORE", "HITL_ADAPTER_SERIAL", "HITL_TTY")
_MAX_DUTS = 8

# The config file esptool searches after the cwd (esptool/config.py:
# cwd, then ~/.config/esptool, then ~). The ssh session's cwd is $HOME.
CONFIG_PATH = "$HOME/.config/esptool/esptool.cfg"


def _suffix(dut: int) -> str:
    return "" if dut == 0 else f"_{dut}"


def _norm_mode(mode: str) -> str:
    # esptool 5 spells the modes with dashes (and still accepts underscores).
    return mode.strip().lower().replace("-", "_")


def before_mode(env: Mapping[str, str], dut: int = 0) -> str:
    """The esptool --before mode for DUT `dut` (esptool 4 spelling)."""
    s = _suffix(dut)
    explicit = (env.get("HITL_ESPTOOL_BEFORE" + s) or "").strip()
    if explicit:
        return _norm_mode(explicit)
    if (env.get("HITL_UNIT_TYPE") or "").strip() in NATIVE_USB_TYPES:
        return USB_RESET
    if _MAC.match((env.get("HITL_ADAPTER_SERIAL" + s) or "").strip()):
        return USB_RESET
    return DEFAULT_RESET


def duts(env: Mapping[str, str]) -> list[int]:
    """DUT indexes this reservation names (by any per-DUT key); [0] if none do."""
    found = [n for n in range(_MAX_DUTS) if any(env.get(k + _suffix(n)) for k in _ENV_KEYS)]
    return found or [0]


def should_seed(env: Mapping[str, str], system: str) -> bool:
    """Seed the container-wide USB-JTAG esptool config? Only in a Linux reservation
    container, and only when EVERY DUT in it is native USB (the config applies to
    every port, so a mixed unit keeps per-command flags instead)."""
    if system.strip() != "Linux":
        return False
    return all(before_mode(env, n) == USB_RESET for n in duts(env))


# One ssh round trip: the OS, then the whole env (parse_probe keeps HITL_* only).
# Plain `env`: the reservation container's toolbox has no grep.
PROBE_CMD = "uname -s; env"


def parse_probe(out: str) -> tuple[str, dict[str, str]]:
    """(uname -s, {env}) from PROBE_CMD's stdout."""
    lines = (out or "").splitlines()
    system = lines[0].strip() if lines else ""
    env: dict[str, str] = {}
    for line in lines[1:]:
        k, sep, v = line.partition("=")
        if sep and k.startswith("HITL_"):
            env[k.strip()] = v.strip()
    return system, env


def config_text() -> str:
    return (
        "# Written by the HITL harness (pi/hitl/harness/esptool_reset.py): this\n"
        "# reservation's DUTs are native USB-Serial-JTAG, so every esptool connect\n"
        "# uses the USB-JTAG reset (sysfs auto-detection is wrong in a container).\n"
        "[esptool]\n"
        f"custom_reset_sequence = {USB_JTAG_SEQUENCE}\n"
    )


def seed_cmd() -> str:
    """Shell command that writes the config and prints one status line."""
    return (
        'mkdir -p "$HOME/.config/esptool" && '
        f'printf %s {shlex.quote(config_text())} > "{CONFIG_PATH}" && '
        f'echo "esptool-reset: usb_reset ({CONFIG_PATH})"'
    )
