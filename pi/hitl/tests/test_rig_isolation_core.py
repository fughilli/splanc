"""Unit tests for the on-hardware rig-isolation probe's pure verdict
(rig_isolation_core). The hardware wrapper (harness/hitl_rig_isolation.py) reserves
a rig, fetches /status, and runs this verdict; here we cover the verdict off
hardware so its logic is proven regardless of the bench.

The first property: the daemon's advertised USB DUT names are serial-derived and no
two collide (by serial or by a repeated name). Those are untraced tooling tests of
the probe itself.

The PR-30 cases (D-938 T6) pin the verdict on the board the reservation actually got:
its chip MAC, read over its own port, must be the board /status, the container's
JTAG adapter serial and the catalog's port names say the unit is, and its container
must reach no other board. The hardware run of the same checks is
//pi/hitl/harness:rig_isolation's PR-30 cases at level hitl.
"""

import re

import pytest
import rig_isolation_core as core
from rig_isolation_core import board_identities, check_distinct_board_identities


def test_serial_derived_names_yield_distinct_identities():
    units = [
        {"name": "c6-071234", "type": "esp32c6"},
        {"name": "c6-58e6c5", "type": "esp32c6"},
        {"name": "c3-ab12ef", "type": "esp32c3"},
    ]
    ids = check_distinct_board_identities(units)
    assert ids == {"c6-071234": "071234", "c6-58e6c5": "58e6c5", "c3-ab12ef": "ab12ef"}


def test_two_units_sharing_a_serial_identity_are_rejected():
    # Two distinct unit names that resolve to the SAME board serial — the daemon
    # cannot tell these DUTs apart by physical identity.
    units = [
        {"name": "c6-071234", "type": "esp32c6"},
        {"name": "c3-071234", "type": "esp32c3"},  # same serial -> ambiguous identity
    ]
    with pytest.raises(AssertionError) as e:
        check_distinct_board_identities(units)
    assert "share board identity" in str(e.value)


def test_one_unit_name_listed_twice_is_rejected():
    # The realistic collision: names are derived from the serial, so the same board
    # surfacing twice shows up as a repeated NAME — which a {name -> serial} map
    # would silently merge into one entry.
    units = [{"name": "c6-abc123", "type": "esp32c6"}, {"name": "c6-abc123", "type": "esp32c6"}]
    with pytest.raises(AssertionError) as e:
        check_distinct_board_identities(units)
    assert "listed more than once" in str(e.value)


def test_board_identity_matching_is_case_insensitive():
    # The daemon may surface the serial in either case; the identity must be the
    # same board either way, so a case-only difference is still a collision.
    units = [{"name": "c6-ABCDEF", "type": "esp32c6"}, {"name": "c6-abcdef", "type": "esp32c6"}]
    with pytest.raises(AssertionError):
        check_distinct_board_identities(units)


def test_boot_order_slot_names_are_not_treated_as_board_identities():
    # Names that are NOT serial-derived (a boot-order slot, a composite bench) yield
    # no identities. A regression that renamed discovered boards to boot-order slots
    # surfaces as "nothing to evaluate", which FAILS (D-648: never a SKIP, never a
    # false PR-30 pass).
    units = [{"name": "dut0", "type": "esp32c6"}, {"name": "c6-sdr", "type": "esp32c6+hackrf"}]
    assert board_identities(units) == {}
    assert check_distinct_board_identities(units) == {}
    status, msg = core.verdict(units)
    assert status == "FAIL" and msg.startswith("no serial-derived board names to evaluate")


def test_verdict_passes_distinct_serial_names_and_fails_a_collision():
    ok = [{"name": "c6-107950"}, {"name": "c6-123170"}, {"name": "pi-ledmapper-1"}]
    status, msg = core.verdict(ok)
    assert status == "PASS" and msg.startswith("2 DUT(s) with distinct advertised identities")
    status, msg = core.verdict([{"name": "c6-abcdef"}, {"name": "c6-ABCDEF"}])
    assert status == "FAIL" and "share board identity" in msg


# --- PR-30 (D-938 T6): the board the reservation actually got ----------------
# Fake, locally administered MACs; a fake two-rig catalog keyed by USB port.

_PR30 = pytest.mark.requirements("PR-30")

MAC_A, MAC_B, MAC_C = "02:00:00:00:0a:a1", "02:00:00:00:0b:b2", "02:00:00:00:0c:c3"
CATALOG = {
    "discovery": {
        "key": "port",
        "port_names": {
            "rig-a": {"1-1": "c6-000aa1", "1-2": "c6-000bb2"},
            "rig-b": {"2-1": "c6-0ffff0"},
        },
    }
}


def _unit(name, serial, port, match=""):
    comp = {"name": name, "type": "esp32c6", "serial": serial, "port": port}
    if match:
        comp["match_serial"] = match
    return {"name": name, "type": "esp32c6", "components": [comp]}


UNITS = [_unit("c6-000aa1", MAC_A.upper(), "1-1"), _unit("c6-000bb2", MAC_B.upper(), "1-2")]
ENV_A = {"HITL_ADAPTER_SERIAL": MAC_A.upper(), "HITL_UNIT_TYPE": "esp32c6"}

READ_MAC_V4 = """\
esptool.py v4.8.1
Serial port /dev/ttyACM0
Connecting...
Chip is ESP32-C6 (QFN40) (revision v0.1)
MAC: 02:00:00:ff:fe:00:0a:a1
BASE MAC: 02:00:00:00:0a:a1
MAC_EXT: ff:fe
Hard resetting via RTS pin...
"""
READ_MAC_V5 = """\
esptool v5.0.0
Connected to ESP32-C6 on /dev/ttyACM0:
MAC:                02:00:00:ff:fe:00:0a:a1
BASE MAC:           02:00:00:00:0a:a1
MAC_EXT:            ff:fe
Hard resetting via RTS pin...
"""


@_PR30
@pytest.mark.parametrize(
    "out,mac",
    [
        (READ_MAC_V4, "020000000aa1"),
        (READ_MAC_V5, "020000000aa1"),
        ("MAC: 02:00:00:00:0b:b2\n", "020000000bb2"),  # a 6-byte-MAC chip (C3)
        ("MAC: 02:00:00:ff:fe:00:0c:c3\n", "020000000cc3"),  # EUI-64, no BASE line
        ("A fatal error occurred: Failed to connect to ESP32-C6: No serial data received.\n", ""),
        ("", ""),
    ],
)
def test_read_mac_parses_the_chips_base_mac(out, mac):
    assert core.parse_read_mac(out) == mac


@_PR30
def test_the_reserved_board_matching_status_env_and_catalog_passes():
    chip = core.parse_read_mac(READ_MAC_V4)
    assert core.check_reserved_board(chip, "c6-000aa1", UNITS, ENV_A, CATALOG, "rig-a") == []


@_PR30
def test_the_port_reaching_another_reservations_board_fails():
    # The container's /dev/ttyACM0 answers with board B: the wrong board would be
    # flashed / reset / inspected under this reservation (RISK-5).
    bad = core.check_reserved_board(
        core.norm_mac(MAC_B), "c6-000aa1", UNITS, ENV_A, CATALOG, "rig-a"
    )
    assert any("/status says unit c6-000aa1 is board 020000000aa1" in b for b in bad), bad
    assert any("HITL_ADAPTER_SERIAL" in b for b in bad), bad


@_PR30
def test_jtag_selecting_another_board_fails():
    env = dict(ENV_A, HITL_ADAPTER_SERIAL=MAC_B)
    bad = core.check_reserved_board(core.norm_mac(MAC_A), "c6-000aa1", UNITS, env, CATALOG, "rig-a")
    assert bad == [
        "HITL_ADAPTER_SERIAL (the board hitl-jtag selects) is 020000000bb2, "
        "but the serial port reaches 020000000aa1"
    ]


@_PR30
def test_a_missing_adapter_serial_or_status_serial_fails():
    units = [_unit("c6-000aa1", "", "1-1")]
    bad = core.check_reserved_board(core.norm_mac(MAC_A), "c6-000aa1", units, {}, CATALOG, "rig-a")
    assert "/status reports no attached board serial for c6-000aa1" in bad
    assert "the container has no HITL_ADAPTER_SERIAL to select its board by" in bad


@_PR30
def test_a_unit_on_a_port_the_catalog_gives_another_name_fails():
    # /status puts unit c6-000aa1 on port 1-2, which the catalog names c6-000bb2.
    units = [_unit("c6-000aa1", MAC_A, "1-2")]
    bad = core.check_reserved_board(
        core.norm_mac(MAC_A), "c6-000aa1", units, ENV_A, CATALOG, "rig-a"
    )
    assert bad == [
        "the catalog names port 1-2 on rig-a 'c6-000bb2', but the reservation got unit "
        "'c6-000aa1' there"
    ]


@_PR30
def test_a_board_swapped_on_a_keyed_port_keeps_the_ports_name():
    # Owner rule 2026-12-21: a board swapped on a port inherits that port's unit, so
    # the name need not match the new board's MAC; the board must still be /status's.
    units = [_unit("c6-000aa1", MAC_C, "1-1")]
    env = dict(ENV_A, HITL_ADAPTER_SERIAL=MAC_C)
    assert (
        core.check_reserved_board(core.norm_mac(MAC_C), "c6-000aa1", units, env, CATALOG, "rig-a")
        == []
    )


@_PR30
def test_an_unresolved_rig_name_matches_on_the_catalog_port():
    assert (
        core.check_reserved_board(
            core.norm_mac(MAC_A), "c6-000aa1", UNITS, ENV_A, CATALOG, "100.64.0.9"
        )
        == []
    )
    units = [_unit("c6-000aa1", MAC_A, "9-9")]
    bad = core.check_reserved_board(
        core.norm_mac(MAC_A), "c6-000aa1", units, ENV_A, CATALOG, "100.64.0.9"
    )
    assert bad and "the catalog binds 'c6-000aa1' to rig-a port 1-1" in bad[0]


@_PR30
def test_an_unkeyed_port_needs_a_name_derived_from_the_chip_mac():
    units = [_unit("c6-000cc3", MAC_C, "7-7"), _unit("c6-0dead0", MAC_C, "7-8")]
    env = dict(ENV_A, HITL_ADAPTER_SERIAL=MAC_C)
    chip = core.norm_mac(MAC_C)
    assert core.check_reserved_board(chip, "c6-000cc3", units, env, CATALOG, "rig-a") == []
    bad = core.check_reserved_board(chip, "c6-0dead0", units, env, CATALOG, "rig-a")
    assert bad == [
        "unit 'c6-0dead0' is named for board ...0dead0, but its serial port reaches 020000000cc3"
    ]


@_PR30
def test_a_pinned_serial_must_be_the_chip():
    units = [_unit("c6-000aa1", MAC_A, "1-1", match=MAC_B)]
    bad = core.check_reserved_board(
        core.norm_mac(MAC_A), "c6-000aa1", units, ENV_A, CATALOG, "rig-a"
    )
    assert bad == ["unit c6-000aa1 is pinned to board 020000000bb2, got 020000000aa1"]


@_PR30
def test_no_chip_mac_or_unknown_unit_fails():
    assert core.check_reserved_board("", "c6-000aa1", UNITS, ENV_A, CATALOG, "rig-a") == [
        "could not read the chip MAC of the reserved DUT over its serial port"
    ]
    assert core.check_reserved_board(
        core.norm_mac(MAC_A), "c6-gone", UNITS, ENV_A, CATALOG, "rig-a"
    ) == ["reserved unit 'c6-gone' is not in the rig's /status"]


def _byid(mac):
    return f"usb-Espressif_USB_JTAG_serial_debug_unit_{mac.upper()}-if00"


@_PR30
def test_a_container_that_reaches_only_its_own_board_passes():
    out = (
        "== ttys\n/dev/ttyACM0 166:3\n/dev/ttyACM3 166:3\n"
        f"== by-id\n{_byid(MAC_A)}\n"
        "== usb\n/dev/bus/usb/001/004 303a 1001\n/dev/bus/usb/001/001 1d6b 0002\n"
        "== end\n"
    )
    ttys, by_id, usb = core.parse_reach(out)
    assert ttys == ["/dev/ttyACM0 166:3", "/dev/ttyACM3 166:3"] and by_id == [_byid(MAC_A)]
    assert usb == [("/dev/bus/usb/001/004", 0x303A, 0x1001), ("/dev/bus/usb/001/001", 0x1D6B, 2)]
    assert (
        core.check_container_reach(core.norm_mac(MAC_A), "c6-000aa1", UNITS, ttys, by_id, usb) == []
    )


@_PR30
def test_a_container_that_reaches_another_reservations_board_fails():
    ttys = ["/dev/ttyACM0 166:0", "/dev/ttyACM1 166:1"]
    by_id = [_byid(MAC_A), _byid(MAC_B)]
    usb = [("/dev/bus/usb/001/004", 0x303A, 0x1001), ("/dev/bus/usb/001/005", 0x303A, 0x1001)]
    bad = core.check_container_reach(core.norm_mac(MAC_A), "c6-000aa1", UNITS, ttys, by_id, usb)
    assert bad == [
        "the container sees 2 serial tty devices (166:0: ['/dev/ttyACM0']; "
        "166:1: ['/dev/ttyACM1']), not one",
        f"the container sees another board's serial link {_byid(MAC_B)} (unit c6-000bb2)",
        "the container can open 2 Espressif USB devices "
        "['/dev/bus/usb/001/004', '/dev/bus/usb/001/005']",
    ]


@_PR30
def test_a_container_with_no_serial_tty_fails():
    bad = core.check_container_reach(core.norm_mac(MAC_A), "c6-000aa1", UNITS, [], [], [])
    assert bad == ["the container sees 0 serial tty devices (none), not one"]


@_PR30
def test_the_catalog_name_linked_to_the_host_kernel_tty_is_one_device():
    # Train 1222-277 (three rigs, every attempt): the runner maps the board's tty in
    # under its host kernel name and links /dev/ttyACM0 to it. Two names, one
    # device: not a second board. Counting names failed a correctly isolated rig.
    ttys = ["/dev/ttyACM0 166:3", "/dev/ttyACM3 166:3"]
    assert core.check_container_reach(core.norm_mac(MAC_A), "c6-000aa1", UNITS, ttys, [], []) == []
    # Two names AND a second device still fails, naming both.
    bad = core.check_container_reach(
        core.norm_mac(MAC_A), "c6-000aa1", UNITS, ttys + ["/dev/ttyACM8 166:8"], [], []
    )
    assert bad == [
        "the container sees 2 serial tty devices (166:3: ['/dev/ttyACM0', '/dev/ttyACM3']; "
        "166:8: ['/dev/ttyACM8']), not one"
    ]


def test_the_tty_scan_reports_each_nodes_device(tmp_path, monkeypatch):
    # TTY_SCAN_PY follows symlinks to the device it opens; on a host without ttys
    # it prints nothing. (Exercised on whatever /dev the test host has.)
    import contextlib
    import io

    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        exec(core.TTY_SCAN_PY, {})
    for line in buf.getvalue().splitlines():
        path, dev = line.split(" ")
        assert path.startswith("/dev/tty") and re.match(r"^\d+:\d+$", dev), line


def test_the_container_commands_touch_only_the_reserved_port():
    assert core.read_mac_cmd("usb_reset") == (
        "esptool --port /dev/ttyACM0 --before usb_reset --after hard_reset read_mac"
    )
    cmd = core.reach_cmd()
    assert "== end" in cmd and "/dev/bus/usb" in cmd
    # usbfs nodes are only read (the descriptor), never written or claimed.
    assert "'wb'" not in core.USB_SCAN_PY and "ioctl" not in core.USB_SCAN_PY
