"""esptool_reset: the DUT's esptool --before comes from its catalog identity.

rig-5 regression: two CH343 (1a86:55d3) P4 boards own the host's ttyACM0/1, the C6
DUTs are host ttyACM2/3 but appear in the container as /dev/ttyACM0, and esptool's
sysfs lookup BY NAME read the CH343 -> classic reset -> "Wrong boot mode detected".
These pin that a native USB-JTAG DUT always gets usb_reset (from the unit type or its
MAC-shaped adapter serial, never the tty name), that a UART-bridge DUT keeps
default_reset, and that the container toolbox (nix/container.nix) resolves the same.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import textwrap
from pathlib import Path
from unittest import mock

import esptool_reset as er
import pytest


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - offline: fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        cand = base / relpath
        if cand.is_file():
            return cand
    return None


# --- resolution -------------------------------------------------------------------

CASES = [
    # (env, dut, expected)
    ({"HITL_UNIT_TYPE": "esp32c6", "HITL_ADAPTER_SERIAL": "98:88:E0:70:DB:A8"}, 0, er.USB_RESET),
    ({"HITL_UNIT_TYPE": "esp32c3"}, 0, er.USB_RESET),
    # composite unit (c6-sdr / android-phone): type says nothing, the MAC serial does
    (
        {"HITL_UNIT_TYPE": "esp32c6+hackrf", "HITL_ADAPTER_SERIAL_1": "58:E6:C5:11:FC:D8"},
        1,
        er.USB_RESET,
    ),
    (
        {"HITL_UNIT_TYPE": "android-phone", "HITL_ADAPTER_SERIAL": "8C:FD:49:11:32:18"},
        0,
        er.USB_RESET,
    ),
    ({"HITL_ADAPTER_SERIAL": "98-88-e0-70-db-a8"}, 0, er.USB_RESET),
    # a CH343 / FTDI / CP210x serial is not MAC-shaped: keep the classic reset
    ({"HITL_UNIT_TYPE": "esp32p4-c6", "HITL_ADAPTER_SERIAL": "5CF7153559"}, 0, er.DEFAULT_RESET),
    ({"HITL_ADAPTER_SERIAL": "A50285BI"}, 0, er.DEFAULT_RESET),
    ({}, 0, er.DEFAULT_RESET),
    # the explicit catalog marker wins either way, dash spelling normalised
    ({"HITL_UNIT_TYPE": "esp32c6", "HITL_ESPTOOL_BEFORE": "default-reset"}, 0, er.DEFAULT_RESET),
    ({"HITL_ADAPTER_SERIAL": "5CF7153559", "HITL_ESPTOOL_BEFORE": "usb_reset"}, 0, er.USB_RESET),
    # per-DUT suffix: DUT 1's marker does not leak into DUT 0
    (
        {"HITL_ADAPTER_SERIAL": "5CF7153559", "HITL_ESPTOOL_BEFORE_1": "usb_reset"},
        0,
        er.DEFAULT_RESET,
    ),
    # the tty name is never consulted
    ({"HITL_TTY": "/dev/ttyACM0", "HITL_ADAPTER_SERIAL": "5CF7153559"}, 0, er.DEFAULT_RESET),
    ({"HITL_TTY": "/dev/ttyUSB0", "HITL_UNIT_TYPE": "esp32c6"}, 0, er.USB_RESET),
]


@pytest.mark.parametrize("env,dut,want", CASES)
def test_before_mode(env, dut, want):
    assert er.before_mode(env, dut) == want


def test_every_catalog_esp_dut_is_native_usb():
    # Every ESP DUT the fleet catalogs name is wired through its USB-JTAG by-id path,
    # so it must resolve to usb_reset (the bug: auto-detection said otherwise).
    for name in (
        "catalog-sdr.json",
        "catalog-phone.json",
        "catalog-mac.json",
        "catalog-mac-2.json",
        "catalog-meshbench.json",
    ):
        path = _repo_file("pi/hitl/reserve/" + name)
        assert path, name
        cat = json.loads(path.read_text())
        for comp in cat.get("components", []):
            if not str(comp.get("type", "")).startswith("esp32"):
                continue
            # A port-keyed DUT's serial is filled by the daemon from the attached board
            # ({usb_serial}): stand in a board MAC, as the reservation env would carry.
            env = {
                k: ("7C:0C:5F:CB:7D:9C" if v == "{usb_serial}" else v)
                for k, v in (comp.get("env") or {}).items()
            }
            keys = [k for k in env if k.startswith("HITL_ADAPTER_SERIAL")]
            assert keys, (name, comp["name"])
            dut = int(keys[0].rsplit("_", 1)[1]) if keys[0][-1].isdigit() else 0
            assert er.before_mode(env, dut) == er.USB_RESET, (name, comp["name"])
    fleet = json.loads(_repo_file("pi/hitl/reserve/catalog.json").read_text())
    assert "Espressif_USB_JTAG" in fleet["discovery"]["glob"]
    types = {fleet["discovery"]["type"]} | {
        o["type"] for o in fleet["discovery"]["chip_overrides"].values()
    }
    assert types <= er.NATIVE_USB_TYPES


# --- container-wide config seeding -------------------------------------------------


def test_seed_only_in_linux_all_native():
    c6 = {
        "HITL_UNIT_TYPE": "esp32c6",
        "HITL_ADAPTER_SERIAL": "98:88:E0:70:DB:A8",
        "HITL_TTY": "/dev/ttyACM0",
    }
    assert er.should_seed(c6, "Linux")
    # the Mac bench is host-native (shared home): never write there
    assert not er.should_seed(c6, "Darwin")
    two = {"HITL_ADAPTER_SERIAL": "58:E6:C5:11:FC:B0", "HITL_ADAPTER_SERIAL_1": "58:E6:C5:11:FC:D8"}
    assert er.duts(two) == [0, 1] and er.should_seed(two, "Linux")
    mixed = {"HITL_ADAPTER_SERIAL": "58:E6:C5:11:FC:B0", "HITL_ADAPTER_SERIAL_1": "5CF7153559"}
    assert not er.should_seed(mixed, "Linux")
    assert not er.should_seed({}, "Linux")


def test_parse_probe():
    out = "Linux\nHITL_UNIT_TYPE=esp32c6\nHITL_ADAPTER_SERIAL=98:88:E0:70:DB:A8\nHITL_TTY=/dev/ttyACM0\n"
    system, env = er.parse_probe(out)
    assert system == "Linux"
    assert env == {
        "HITL_UNIT_TYPE": "esp32c6",
        "HITL_ADAPTER_SERIAL": "98:88:E0:70:DB:A8",
        "HITL_TTY": "/dev/ttyACM0",
    }
    assert er.parse_probe("") == ("", {})


def test_config_matches_esptool_usb_jtag_reset():
    # esptool reset.py USBJTAGSerialReset, call for call (RTS/DTR, waits)
    steps = er.USB_JTAG_SEQUENCE.split("|")
    assert steps == ["R0", "D0", "W0.1", "D1", "R0", "W0.1", "R1", "D0", "R1", "W0.1", "D0", "R0"]
    text = er.config_text()
    assert "[esptool]\n" in text
    assert f"custom_reset_sequence = {er.USB_JTAG_SEQUENCE}\n" in text


def test_seed_cmd_writes_the_config(tmp_path):
    # Run the real shell command against a scratch $HOME and read back the file.
    env = dict(os.environ, HOME=str(tmp_path))
    p = subprocess.run(["sh", "-c", er.seed_cmd()], env=env, capture_output=True, text=True)
    assert p.returncode == 0, p.stderr
    assert p.stdout.strip().startswith("esptool-reset: usb_reset")
    cfg = tmp_path / ".config" / "esptool" / "esptool.cfg"
    assert cfg.read_text() == er.config_text()
    import configparser

    cp = configparser.ConfigParser()
    cp.read(cfg)
    assert cp.get("esptool", "custom_reset_sequence") == er.USB_JTAG_SEQUENCE


def test_probe_needs_only_uname_and_env():
    # The reservation container has no grep (2026-12-16 rig-5: a grep probe saw an
    # empty env, so nothing was seeded). Keep the probe to uname + env.
    assert er.PROBE_CMD == "uname -s; env"
    out = "Linux\nPATH=/bin\nHITL_UNIT_TYPE=esp32c6\nHITL_SSH_USER=agent\nHOME=/home/agent\n"
    system, env = er.parse_probe(out)
    assert system == "Linux" and er.should_seed(env, system)


def test_seed_and_probe_do_not_trip_serial_capture():
    # Reservation runs them _raw, but keep them free of port-user tokens anyway.
    import serial_capture

    assert not serial_capture.needs_port(er.PROBE_CMD)


# --- container toolbox parity ------------------------------------------------------


def _toolbox_resolvers():
    src = _repo_file("pi/hitl/nix/container.nix")
    assert src, "container.nix missing from runfiles"
    # hitl-flash's source is harness/hitl_flash.py (container.nix reads it in).
    flash = _repo_file("pi/hitl/harness/hitl_flash.py")
    assert flash, "hitl_flash.py missing from runfiles"
    monitor = _repo_file("pi/hitl/harness/hitl_monitor.py")  # hitl-monitor's
    assert monitor, "hitl_monitor.py missing from runfiles"
    text = "\n".join(p.read_text() for p in (src, flash, monitor))
    pat = re.compile(r"^( *)def esptool_before\(dut\):\n(?:\1 +.*\n)+", re.M)
    return text, [textwrap.dedent(m.group(0)) for m in pat.finditer(text)]


def test_toolbox_resolver_matches_harness():
    text, blocks = _toolbox_resolvers()
    assert len(blocks) == 2, "hitl-flash and hitl-monitor each carry esptool_before"
    for block in blocks:
        ns = {"os": os, "re": re}
        exec(block, ns)  # noqa: S102 - our own toolbox source
        for env, dut, want in CASES:
            with mock.patch.dict(os.environ, env, clear=True):
                assert ns["esptool_before"](dut) == want, (env, dut)


V4 = ("write_flash", "--flash_mode", "--flash_freq", "--flash_size")
V5 = ("write-flash", "--flash-mode", "--flash-freq", "--flash-size")


def _before_of(cmd):
    return cmd[cmd.index("--before") + 1]


def test_hitl_flash_passes_before_explicitly():
    # hitl-flash (harness/hitl_flash.py): --before resolved per DUT from its identity,
    # on the write_flash command line, never left to esptool's auto-detection.
    import hitl_flash

    m = {"chip": "esp32c6", "images": [{"offset": "0x0", "file": "boot.bin"}]}
    native = {"HITL_UNIT_TYPE": "esp32c6", "HITL_ADAPTER_SERIAL_1": "98:88:E0:70:DB:A8"}
    with mock.patch.dict(os.environ, native, clear=True):
        cmd = hitl_flash.flash_cmd(m, "/x", "/dev/ttyACM0", "460800", "0", spelling=V4)
        assert _before_of(cmd) == "usb_reset"
        assert cmd[cmd.index("--after") + 1] == "hard_reset"
        assert cmd[-2:] == ["0x0", "/x/boot.bin"] and "--erase-all" not in cmd
        # esptool v5 spells it with dashes
        cmd = hitl_flash.flash_cmd(m, "/x", "/dev/ttyACM0", "460800", "0", spelling=V5)
        assert _before_of(cmd) == "usb-reset" and cmd[cmd.index("--after") + 1] == "hard-reset"
        # an explicit --before wins
        cmd = hitl_flash.flash_cmd(m, "/x", "p", "1", "0", "default-reset", True, V4)
        assert _before_of(cmd) == "default_reset" and "--erase-all" in cmd
    with mock.patch.dict(os.environ, {"HITL_ADAPTER_SERIAL": "5CF7153559"}, clear=True):
        assert (
            _before_of(hitl_flash.flash_cmd(m, "/x", "p", "1", "0", spelling=V4)) == "default_reset"
        )


def test_toolbox_passes_before_explicitly():
    text, _ = _toolbox_resolvers()
    # hitl-monitor --reset: no hard-coded default_reset left
    assert '"--before", esptool_before(a.dut)' in text
    assert '"--before", "default_reset"' not in text
