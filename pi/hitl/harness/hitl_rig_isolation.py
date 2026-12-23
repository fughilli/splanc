"""On-hardware rig-isolation probe (level hitl).

Reserves a free rig from the pool (so a DUT is actually attached and discovered), then
records three cases:

  * usb_duts_have_distinct_advertised_identities (untraced): the daemon's live
    ``/status`` advertises its USB DUTs by serial-derived names, no two colliding. It
    only reads the daemon's names, so it is a sanity check, not PR-30 evidence.
  * reserved_board_is_the_catalog_unit (PR-30): opens the reserved DUT's own port in
    its container and reads the chip's eFuse MAC (``esptool read_mac``, then a hard
    reset back into its app). That MAC must be the board ``/status`` says is attached
    to the reserved unit's port, the board the container's ``HITL_ADAPTER_SERIAL``
    selects for JTAG, and the unit's pinned serial if it has one; and the unit's name
    must be the one the catalog (``pi/hitl/reserve/catalog.json``) gives that port,
    or, on a port the catalog doesn't key, a name derived from that MAC.
  * no_other_board_reachable_from_the_reservation (PR-30): the container has one
    serial tty, no by-id link to another board, at most one Espressif device in its
    private ``/dev/bus/usb``, and no other unit's board identity in any of them.

Only the reserved DUT is touched (one read_mac, which resets it). Verdict logic is pure
in ``rig_isolation_core`` (unit-tested in ``//pi/hitl/tests:hitl_test``). FAILS when
the rig advertises no serial-derived board names (owner decision D-648: a rig problem
fails CI). It reserves only a unit with the discovery ``chip:<soc>`` capability, so a
hand-named bench (explicit ``--dut``, e.g. the Mac bench's ``c6-red``) is never routed
here. Any failure to reserve or read ``/status`` is rig trouble: recorded as an
untraced error case and a FAIL (exit 1). A DUT that never answers read_mac fails
the PR-30 case (it may be the wrong or a dead board), with its serial log attached.

    bazel run //pi/hitl/harness:rig_isolation -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import esptool_reset
import rig_isolation_core as core
from hitl_client import Reservation, ReserveError, _get, _host_of
from rules_requirements.hooks.junit_writer import JUnitWriter

_CASE = "usb_duts_have_distinct_advertised_identities"
_CASE_BOARD = "reserved_board_is_the_catalog_unit"
_CASE_REACH = "no_other_board_reachable_from_the_reservation"
_PR30 = "PR-30"
_CATALOG = "pi/hitl/reserve/catalog.json"


def _status_units(server: str) -> list[dict]:
    st = _get(f"{server}/status")
    return st.get("units") or []


def _load_catalog(path: str) -> dict:
    if not path:
        try:
            from python.runfiles import runfiles

            path = runfiles.Create().Rlocation("_main/" + _CATALOG) or ""
        except Exception:  # noqa: BLE001 - no runfiles: fall back to the source tree
            path = ""
        if not path or not os.path.isfile(path):
            here = os.path.dirname(os.path.abspath(__file__))
            path = os.path.join(here, "..", "reserve", "catalog.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _out(proc) -> str:
    return (proc.stdout or "") + (proc.stderr or "")


def _judge_board(res: Reservation, units: list[dict], catalog: dict, rig: str, report) -> bool:
    """Read the reserved board's chip MAC and what its container reaches; record the
    two PR-30 cases. True when both pass."""
    env = dict(getattr(res, "_unit_env", {}) or {})
    if not env:  # _esptool_setup's probe failed: ask once more
        p = res.ssh(esptool_reset.PROBE_CMD, capture=True, timeout=30, _raw=True)
        env = esptool_reset.parse_probe(p.stdout or "")[1]
    before = esptool_reset.before_mode(env)
    unit = getattr(res, "_unit", "") or ""

    proc = res.ssh(core.read_mac_cmd(before), capture=True, timeout=90)
    out = _out(proc)
    chip_mac = core.parse_read_mac(out)
    print(
        f"{rig}: unit {unit}: read_mac rc={proc.returncode} chip MAC={chip_mac or '?'}", flush=True
    )
    bad = core.check_reserved_board(chip_mac, unit, units, env, catalog, rig)
    if not chip_mac:
        bad.append("read_mac output (tail): " + out[-600:].strip())
    ok = not bad
    if ok:
        report.add(_CASE_BOARD, _PR30, "passed", "")
        print(f"{rig}: {unit} is board {chip_mac}, the catalog's unit", flush=True)
    else:
        print(f"FAIL: {rig}: {unit}: " + "; ".join(bad), flush=True)
        report.add(_CASE_BOARD, _PR30, "failed", f"{rig}: {unit}: " + "\n".join(bad))

    if not chip_mac:
        report.add(_CASE_REACH, _PR30, "failed", "not reached: the reserved board's MAC is unknown")
        return False
    proc = res.ssh(core.reach_cmd(), capture=True, timeout=60, _raw=True)
    ttys, by_id, usb = core.parse_reach(proc.stdout or "")
    print(f"{rig}: {unit}: container ttys={ttys} by-id={by_id} usb={len(usb)} node(s)", flush=True)
    reach = core.check_container_reach(chip_mac, unit, units, ttys, by_id, usb)
    if proc.returncode != 0 or "== end" not in (proc.stdout or ""):
        reach.append(f"the container listing did not complete (rc={proc.returncode})")
    if reach:
        print(f"FAIL: {rig}: {unit}: " + "; ".join(reach), flush=True)
        report.add(_CASE_REACH, _PR30, "failed", f"{rig}: {unit}: " + "\n".join(reach))
        return False
    report.add(_CASE_REACH, _PR30, "passed", "")
    return ok


def run(args: argparse.Namespace) -> int:
    report = JUnitWriter("hitl_rig_isolation", default_level="hitl")
    catalog = _load_catalog(args.catalog)
    # Reserve an esp32c6 DUT so the rig is live with its boards discovered.
    # Only auto-discovered boards carry chip:<soc> and serial-derived names: a hand-named
    # bench (explicit --dut) can't be judged on them, so it is routed away, not failed.
    caps = [f"chip:{args.sku}"] if args.sku else []
    res = Reservation(server=args.server or None, sku=args.sku or None, require_caps=caps)
    ok = True
    try:
        try:
            res.acquire()
            units = _status_units(res.server)
        except Exception as e:  # noqa: BLE001 - any reserve / HTTP / decode failure
            # Rig trouble (reservation, or the /status GET failing / returning junk),
            # not a verdict on the advertised identities.
            print(f"\nrig trouble: {type(e).__name__}: {e}", file=sys.stderr)
            report.add("reserve", None, "error", f"{type(e).__name__}: {e}")
            return 1
        rig = _host_of(res.server)
        names = sorted(str(u.get("name", "?")) for u in units)
        print(f"{rig}: /status units={names}", flush=True)
        status, msg = core.verdict(units)
        if status == "PASS":
            print(f"{rig}: {msg}", flush=True)
            report.add(_CASE, None, "passed", "")
        else:
            ok = False
            print(f"FAIL: {rig}: {msg}", flush=True)
            report.add(_CASE, None, "failed", f"{rig}: {msg}")
        try:
            ok = _judge_board(res, units, catalog, rig, report) and ok
        except ReserveError as e:  # the rig / reservation went away: rig trouble
            print(f"\nrig trouble: {type(e).__name__}: {e}", file=sys.stderr)
            report.add("rig", None, "error", f"{type(e).__name__}: {e}")
            ok = False
        except Exception as e:  # noqa: BLE001 - e.g. read_mac hung: can't tell from the DUT
            ok = False
            done = {c.name for c in report.cases}
            todo = [n for n in (_CASE_BOARD, _CASE_REACH) if n not in done]
            print(f"FAIL: {rig}: {type(e).__name__}: {e}", flush=True)
            report.not_reached(todo, f"{type(e).__name__}: {e}", tags={n: _PR30 for n in todo})
    finally:
        try:
            _write_report(report, args)
        finally:
            res.release()
    return 0 if ok else 1


def _write_report(report: JUnitWriter, args: argparse.Namespace) -> None:
    path = args.junit_xml or os.environ.get("XML_OUTPUT_FILE")
    if not path or not report.cases:
        return
    try:
        report.write(path + ".tmp")
        os.replace(path + ".tmp", path)
        print(f"[junit] wrote {len(report.cases)} case(s) -> {path}", flush=True)
    except OSError as e:
        print(f"[junit] could not write {path}: {e}", file=sys.stderr)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--server", default="", help="pin a rig base URL (else pick from the pool)")
    ap.add_argument(
        "--sku",
        default=os.environ.get("HITL_SKU", "esp32c6"),
        help="reserve a unit of this type (default esp32c6)",
    )
    ap.add_argument("--catalog", default="", help=f"the fleet catalog (default: {_CATALOG})")
    ap.add_argument("--junit-xml", default="", help="write the JUnit here (else $XML_OUTPUT_FILE)")
    return ap.parse_args(argv)


def main() -> int:
    return run(parse_args())


if __name__ == "__main__":
    sys.exit(main())
