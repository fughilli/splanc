"""Pure verdict logic for the on-hardware rig-isolation probe.

Given a rig's ``/status`` unit list, decide whether the live daemon advertises its
USB DUTs by a STABLE PHYSICAL identity (a serial-derived ``c6-<serial>`` name, from
the board's USB-JTAG by-id symlink) and whether any two DUTs collide on that
identity. Kept here, free of any reservation/HTTP, so the verdict is unit-tested off
hardware (``tests/test_rig_isolation_core.py``) while the hitl wrapper
(``hitl_rig_isolation.py``) only does the reserve + ``/status`` fetch.

A discovered ESP board's name is ``<prefix><serial>`` where the serial is the board's
USB-JTAG serial (its MAC, separators stripped) — see DESIGN.md "Multiple DUTs per
rig". Two units sharing a serial (or one name listed twice, the realistic form: the
name is derived from the serial) would mean the daemon could flash/inspect the
wrong board. That name check is a sanity check of the daemon's advertised names
only, not PR-30 evidence. The PR-30 checks are below it (`check_reserved_board`,
`check_container_reach`): they judge the board the reservation actually got, read
over its own serial port, and what its container can reach.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

# c6-071234 / c3-ab12ef… : a chip-family prefix then the board serial (hex, >=4 nybbles).
_BOARD_NAME_RE = re.compile(r"^c\d+-([0-9a-fA-F]{4,})$")


def board_identities(units: list[dict[str, Any]]) -> dict[str, str]:
    """{unit name -> its physical serial identity} for every USB-board unit whose
    name is serial-derived. Empty if the rig advertises no such units (then `verdict`
    FAILS: owner decision D-648, never a SKIP)."""
    out: dict[str, str] = {}
    for u in units:
        name = str(u.get("name", ""))
        m = _BOARD_NAME_RE.match(name)
        if m:
            out[name] = m.group(1).lower()
    return out


def check_distinct_board_identities(units: list[dict[str, Any]]) -> dict[str, str]:
    """Assert no two USB-board units share a physical serial identity.

    Returns the {name -> serial} map (empty => nothing to evaluate). Raises
    AssertionError naming the colliding units if two share a serial or a name.
    Counts over the RAW unit list, so a name listed twice (which the
    {name -> serial} map would silently merge) is caught too.
    """
    pairs = []  # (name, serial) for every serial-derived unit, duplicates kept
    for u in units:
        name = str(u.get("name", ""))
        m = _BOARD_NAME_RE.match(name)
        if m:
            pairs.append((name, m.group(1).lower()))
    for name, serial in pairs:
        assert serial, f"unit {name} has an empty board serial identity"
    dup_names = sorted(n for n, c in Counter(n for n, _ in pairs).items() if c > 1)
    if dup_names:
        raise AssertionError(
            f"unit name(s) {dup_names} listed more than once — the rig advertises one "
            "board identity for several DUTs"
        )
    by_serial = Counter(s for _, s in pairs)
    for serial, count in sorted(by_serial.items()):
        if count > 1:
            names = sorted(n for n, s in pairs if s == serial)
            raise AssertionError(
                f"units {names} share board identity {serial!r} "
                "— the rig cannot tell these DUTs apart by physical identity"
            )
    return dict(pairs)


def verdict(units: list[dict[str, Any]]) -> tuple[str, str]:
    """("PASS" | "FAIL", message) for a rig's /status units.

    PASS: at least one serial-derived board identity, none colliding. FAIL: two DUTs
    share an identity (or a name is listed twice), or the rig advertises NO
    serial-derived names at all (a discovery regression to boot-order slots, say).
    That last case used to SKIP; it FAILS now (owner decision D-648: a rig problem
    fails CI). The probe reserves only units that carry the discovery `chip:<soc>`
    capability, so a bench whose DUTs are named by hand (explicit --dut, the Mac
    bench) is never routed here: its names are operator-chosen, not serial-derived,
    and this claim doesn't apply to it."""
    names = sorted(str(u.get("name", "?")) for u in units)
    try:
        ids = check_distinct_board_identities(units)
    except AssertionError as e:
        return "FAIL", str(e)
    if not ids:
        return "FAIL", f"no serial-derived board names to evaluate (units={names})"
    return "PASS", f"{len(ids)} DUT(s) with distinct advertised identities: {ids}"


# ---------------------------------------------------------------------------
# PR-30 (D-938 T6): the board the reservation actually got.
#
# The checks above only read the daemon's advertised names. These read the board on
# the other end of the reservation container's /dev/ttyACM0 (its eFuse MAC, over the
# ROM bootloader: `esptool read_mac`) and what that container can open, and check
# both against the identity the catalog and the daemon assign to the reserved unit:
#
#   * the chip's MAC is the board the daemon says is attached to the unit's port
#     (/status component `serial`), the adapter serial it injected into the container
#     (HITL_ADAPTER_SERIAL, what hitl-jtag selects), and the unit's pinned serial when
#     it has one (`match_serial`);
#   * the unit's name is the catalog's: the name `port_names` gives that physical port
#     when the catalog keys it by port, else a serial-derived name whose suffix is the
#     chip's MAC;
#   * nothing else is reachable from the container: one serial tty, no by-id link to
#     another board, at most one Espressif device in its private /dev/bus/usb, and no
#     other unit's board identity anywhere in what it can see.

ESPRESSIF_VID = 0x303A
_BYID_RE = re.compile(r"usb-Espressif_USB_JTAG_serial_debug_unit_([0-9A-Fa-f:]+)-if00")

_HEX_MAC = re.compile(r"^[0-9a-f]{12}$")
_MAC_LINE = re.compile(r"(?im)^\s*(BASE MAC|MAC)\s*:\s*([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5,7})\s*$")


def norm_mac(text: str | None) -> str:
    """'F0:F5:BD:2C:E6:86' / 'f0-f5-bd-2c-e6-86' / 'F0F5BD2CE686' -> 'f0f5bd2ce686'
    ('' when it isn't a 6-byte MAC)."""
    s = re.sub(r"[^0-9a-fA-F]", "", str(text or "")).lower()
    return s if _HEX_MAC.match(s) else ""


def parse_read_mac(out: str) -> str:
    """The chip's base MAC from `esptool read_mac` output (4.x and 5.x), normalised.

    An 802.15.4 chip (C6, H2) prints the 8-byte EUI-64 as `MAC:` and the 6-byte
    `BASE MAC:`; the base MAC is what its USB serial and by-id name carry, so it wins.
    An EUI-64 with no BASE MAC line is folded back (its middle ff:fe dropped). ''
    when the output names no MAC (the board never answered)."""
    found = {}
    for kind, mac in _MAC_LINE.findall(out or ""):
        found.setdefault(kind.upper(), re.sub(r"[^0-9a-f]", "", mac.lower()))
    if "BASE MAC" in found and _HEX_MAC.match(found["BASE MAC"]):
        return found["BASE MAC"]
    mac = found.get("MAC", "")
    if len(mac) == 16 and mac[6:10] == "fffe":
        mac = mac[:6] + mac[10:]
    return mac if _HEX_MAC.match(mac) else ""


def catalog_ports(catalog: dict[str, Any], name: str) -> list[tuple[str, str]]:
    """Every (rig, port) the catalog's `discovery.port_names` binds unit `name` to."""
    pn = (catalog.get("discovery") or {}).get("port_names") or {}
    return sorted(
        (rig, port) for rig, ports in pn.items() for port, n in (ports or {}).items() if n == name
    )


def catalog_name_at(catalog: dict[str, Any], rig: str, port: str) -> str:
    """The name `port_names` gives `port` on `rig` ('' if the catalog doesn't key it)."""
    pn = (catalog.get("discovery") or {}).get("port_names") or {}
    return str((pn.get(rig) or {}).get(port) or "")


def unit_board(unit: dict[str, Any]) -> dict[str, str]:
    """{serial, port, match_serial} of a /status unit's USB board component."""
    for c in unit.get("components") or []:
        if c.get("serial") or c.get("port") or c.get("match_serial"):
            return {
                "serial": norm_mac(c.get("serial")),
                "port": str(c.get("port") or ""),
                "match_serial": norm_mac(c.get("match_serial")),
            }
    return {"serial": "", "port": "", "match_serial": ""}


def check_reserved_board(
    chip_mac: str,
    unit_name: str,
    units: list[dict[str, Any]],
    env: dict[str, str],
    catalog: dict[str, Any],
    rig: str,
) -> list[str]:
    """Problems with the identity of the board behind the reservation ([] = it is the
    catalog's unit). `chip_mac` is parse_read_mac's result, `units` the rig's /status
    units, `env` the container's HITL_* env, `rig` the rig's host name."""
    if not chip_mac:
        return ["could not read the chip MAC of the reserved DUT over its serial port"]
    unit = next((u for u in units if str(u.get("name", "")) == unit_name), None)
    if unit is None:
        return [f"reserved unit {unit_name!r} is not in the rig's /status"]
    board = unit_board(unit)
    bad = []
    if not board["serial"]:
        bad.append(f"/status reports no attached board serial for {unit_name}")
    elif board["serial"] != chip_mac:
        bad.append(
            f"the reservation's port reaches board {chip_mac}, but /status says unit "
            f"{unit_name} is board {board['serial']}"
        )
    if board["match_serial"] and board["match_serial"] != chip_mac:
        bad.append(f"unit {unit_name} is pinned to board {board['match_serial']}, got {chip_mac}")
    raw_adapter = (env.get("HITL_ADAPTER_SERIAL") or "").strip()
    adapter = norm_mac(raw_adapter)  # '' for a UART bridge's serial: nothing to compare
    if not raw_adapter:
        bad.append("the container has no HITL_ADAPTER_SERIAL to select its board by")
    elif adapter and adapter != chip_mac:
        bad.append(
            f"HITL_ADAPTER_SERIAL (the board hitl-jtag selects) is {adapter}, "
            f"but the serial port reaches {chip_mac}"
        )
    bound = catalog_ports(catalog, unit_name)
    expected = catalog_name_at(catalog, rig, board["port"]) if board["port"] else ""
    if expected:
        if expected != unit_name:
            bad.append(
                f"the catalog names port {board['port']} on {rig} {expected!r}, "
                f"but the reservation got unit {unit_name!r} there"
            )
    elif bound and board["port"] not in {p for _, p in bound}:
        # (`rig` unresolved, e.g. a rig pinned by address: the port alone must match.)
        where = ", ".join(f"{r} port {p}" for r, p in bound)
        bad.append(
            f"the catalog binds {unit_name!r} to {where}, but /status puts it on "
            f"{rig} port {board['port'] or '?'}"
        )
    elif not bound:
        m = _BOARD_NAME_RE.match(unit_name)
        if m and not chip_mac.endswith(m.group(1).lower()):
            bad.append(
                f"unit {unit_name!r} is named for board ...{m.group(1).lower()}, "
                f"but its serial port reaches {chip_mac}"
            )
    return bad


def parse_usb_descriptors(out: str) -> list[tuple[str, int, int]]:
    """(path, vid, pid) per `<path> <vid hex> <pid hex>` line (USB_SCAN_PY's output)."""
    rows = []
    for line in (out or "").splitlines():
        parts = line.split()
        if len(parts) == 3:
            try:
                rows.append((parts[0], int(parts[1], 16), int(parts[2], 16)))
            except ValueError:
                continue
    return rows


def check_container_reach(
    chip_mac: str,
    unit_name: str,
    units: list[dict[str, Any]],
    ttys: list[str],
    by_id: list[str],
    usb: list[tuple[str, int, int]],
) -> list[str]:
    """Problems with what the reservation container can reach ([] = only its own
    board). `ttys`: its /dev/ttyACM*|ttyUSB* nodes as "<path> <major:minor>" (a bare
    path counts as its own device); `by_id`: its /dev/serial/by-id
    names; `usb`: the (path, vid, pid) of each device in its /dev/bus/usb."""
    bad = []
    # The runner maps the board's tty in under its host kernel name (/dev/ttyACM3)
    # and links the catalog name /dev/ttyACM0 to it: two names, one device. Count
    # devices (major:minor, else the path), not names.
    devs: dict[str, list[str]] = {}
    for entry in ttys:
        path, _, dev = entry.partition(" ")
        devs.setdefault(dev.strip() or path, []).append(path)
    if len(devs) != 1:
        names = "; ".join(f"{d}: {sorted(ps)}" for d, ps in sorted(devs.items()))
        bad.append(
            f"the container sees {len(devs)} serial tty devices ({names or 'none'}), not one"
        )
    others = {}
    for u in units:
        name = str(u.get("name", ""))
        serial = unit_board(u)["serial"]
        if name != unit_name and serial and serial != chip_mac:
            others[serial] = name
    for link in by_id:
        m = _BYID_RE.search(link)
        mac = norm_mac(m.group(1)) if m else ""
        if mac and mac != chip_mac:
            owner = others.get(mac)
            bad.append(
                f"the container sees another board's serial link {link}"
                + (f" (unit {owner})" if owner else "")
            )
    esp = [p for p, vid, _ in usb if vid == ESPRESSIF_VID]
    if len(esp) > 1:
        bad.append(f"the container can open {len(esp)} Espressif USB devices {sorted(esp)}")
    return bad


# Runs in the reservation container (python3 is in its toolbox): the VID/PID of every
# node in its /dev/bus/usb, from the device descriptor usbfs returns on read.
USB_SCAN_PY = r"""
import glob, struct
for p in sorted(glob.glob('/dev/bus/usb/*/*')):
    try:
        with open(p, 'rb') as f:
            d = f.read(18)
        vid, pid = struct.unpack('<HH', d[8:12])
        print(p, '%04x' % vid, '%04x' % pid)
    except Exception:
        pass
"""


# Every serial tty node in the container with the device it opens (st_rdev of the
# node, symlinks followed), so two names for one device count once.
TTY_SCAN_PY = r"""
import glob, os
for p in sorted(glob.glob('/dev/ttyACM*') + glob.glob('/dev/ttyUSB*')):
    try:
        st = os.stat(p)
        print(p, '%d:%d' % (os.major(st.st_rdev), os.minor(st.st_rdev)))
    except OSError:
        pass
"""


def reach_cmd() -> str:
    """One shell round trip listing what the container can reach, in sections."""
    return (
        "echo '== ttys'; python3 -c " + _sh_quote(TTY_SCAN_PY) + "; "
        "echo '== by-id'; ls -1 /dev/serial/by-id 2>/dev/null; "
        "echo '== usb'; python3 -c " + _sh_quote(USB_SCAN_PY) + " 2>/dev/null; "
        "echo '== end'"
    )


def _sh_quote(s: str) -> str:
    return "'" + s.replace("'", "'\"'\"'") + "'"


def parse_reach(out: str) -> tuple[list[str], list[str], list[tuple[str, int, int]]]:
    """(ttys, by-id names, usb rows) from reach_cmd()'s output."""
    sections: dict[str, list[str]] = {}
    cur = None
    for line in (out or "").splitlines():
        if line.startswith("== "):
            cur = line[3:].strip()
            sections.setdefault(cur, [])
        elif cur and line.strip():
            sections[cur].append(line.strip())
    usb = parse_usb_descriptors("\n".join(sections.get("usb", [])))
    return sections.get("ttys", []), sections.get("by-id", []), usb


def read_mac_cmd(before: str) -> str:
    """Read the reserved DUT's eFuse MAC over its own port, then reboot it into its
    app (`--after hard_reset`): the DUT is the only thing it touches."""
    return f"esptool --port /dev/ttyACM0 --before {before} --after hard_reset read_mac"
