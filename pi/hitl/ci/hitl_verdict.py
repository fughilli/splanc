#!/usr/bin/env python3
"""Turn a HITL `bazel test` run into the lane's verdict (CLI around verdict_core).

  hitl_verdict.py --targets selected.txt --bep bep-1.json --bazel-exit 3 \
      --quarantine pi/hitl/ci/quarantine.toml \
      [--json-out verdict.json] [--summary "$GITHUB_STEP_SUMMARY"] \
      [--junit-out verdict.xml --artifact dut_git_sha="$GITHUB_SHA"]

Exit 0 when every requested, non-quarantined test passed; 1 otherwise. A rig
availability failure (RIG_DOWN) always fails, quarantined or not. A test that passed
only on a retry is FLAKY: it passes, but gets a ::warning and a line in the summary's
flake list, and --flakes-out writes the flakes as JSON (the record to file).
--junit-out writes one JUnit case per requested test (the lane's judgement of it, level
hitl, claiming PR-36; see verdict_core.junit_cases), the run's traceability evidence
that the lane failed a down rig, classified its flakes and applied its quarantine.
Stdlib only.
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verdict_core as vc  # noqa: E402

_OVERRIDES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "overrides.toml")
_DEFAULT_Q = os.path.join(os.path.dirname(os.path.abspath(__file__)), "quarantine.toml")


def _read(path: str) -> str:
    with open(path, errors="replace") as f:
        return f.read()


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--targets", required=True, help="the requested test labels, one per line")
    p.add_argument("--bep", action="append", default=[], help="--build_event_json_file, in order")
    p.add_argument("--bazel-exit", action="append", type=int, default=[])
    p.add_argument("--quarantine", default=_DEFAULT_Q)
    p.add_argument("--carry", help="results of an earlier attempt that stand (repeat_run.py)")
    p.add_argument("--json-out")
    p.add_argument("--summary")
    p.add_argument("--flakes-out", help="write the run's flakes (FLAKY tests) as JSON")
    p.add_argument(
        "--junit-out", help="write the lane's per-test verdict as JUnit (PR-36 evidence)"
    )
    p.add_argument(
        "--artifact",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="build identity stamped on each JUnit case (e.g. dut_git_sha=<sha>)",
    )
    p.add_argument(
        "--fleet-health",
        help="`hitl_client.py health --json` output: list the rigs' suspended units",
    )
    a = p.parse_args(argv)
    artifact = {}
    for kv in a.artifact:
        k, sep, v = kv.partition("=")
        if not sep or not k:
            p.error(f"--artifact wants KEY=VALUE, got {kv!r}")
        artifact[k] = v

    requested = [ln.strip() for ln in _read(a.targets).splitlines() if ln.strip()]
    try:
        quarantine = vc.load_quarantine(_read(a.quarantine))
    except (OSError, vc.QuarantineError) as e:
        # An unusable quarantine list quarantines nothing: every test gates.
        print(f"::warning title=HITL quarantine list unusable::{e}")
        quarantine = {}
    runs = []
    for b in a.bep:
        try:
            runs.append(vc.parse_bep(_read(b).splitlines()))
        except OSError:
            runs.append({})
    carry = {}
    if a.carry:
        try:
            carry = {r["label"]: vc.Result(**r) for r in json.loads(_read(a.carry))}
        except (OSError, ValueError, KeyError, TypeError) as e:
            print(f"::warning title=HITL earlier verdict unreadable::{e}")  # its tests then fail
    results = vc.verdict(requested, runs, quarantine, _read, carry)

    md = vc.summary_markdown(results, quarantine, dt.date.today())
    suspended, ap_down = [], []
    if a.fleet_health:
        try:
            fleet = json.loads(_read(a.fleet_health))
            suspended = vc.suspended_units(fleet)
            ap_down = vc.ap_down_rigs(fleet)
        except (OSError, ValueError) as e:
            print(f"::warning title=HITL fleet health unreadable::{e}")
    md += vc.ap_down_markdown(ap_down)
    md += vc.suspended_markdown(suspended)
    print(md)
    for r in ap_down:
        print(
            f"::warning title=HITL rig AP down on {r['rig']}::"
            f"{r['iface']}: {r['reason']} (failing since {r['since']})"
        )
    for u in suspended:
        print(
            f"::warning title=HITL unit suspended {u['unit']} on {u['rig']}::"
            f"{u['component']}: {u['reason']} (failing since {u['since']})"
        )
    if starved := vc.never_got_a_board(results):
        print(f"::error title=HITL out of boards::{vc.starved_text(results, starved)}")
    for r in results:
        if r.carried:
            continue
        if r.verdict == vc.FAIL:
            print(f"::error title=HITL FAIL {r.label}::{r.why}")
        elif r.verdict == vc.RIG_DOWN:
            print(f"::error title=HITL rig down {r.label}::{r.why}")
        elif r.verdict == vc.FLAKY:
            print(f"::warning title=HITL flaky {r.label}::{r.why}")
        elif r.verdict == vc.QUARANTINED and r.quarantined_outcome != vc.PASS:
            print(f"::warning title=HITL quarantined {r.label}::{r.quarantined_outcome}: {r.why}")
    try:
        exempt = vc.path_limited(_read(_OVERRIDES))
    except (OSError, ValueError):
        exempt = set()
    for label, minutes in sorted(vc.over_board_budget(runs, _read, exempt).items()):
        print(
            f"::warning title=HITL board time {label}::held a board for {minutes:.0f} min; the "
            f"budget is {vc.BOARD_BUDGET_MIN:.0f} min per suite. Share one reservation, or gate it "
            "by path (pi/hitl/ci/overrides.toml [gated])"
        )
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(md)
    if a.json_out:
        with open(a.json_out, "w") as f:
            json.dump([dataclasses.asdict(r) for r in results], f, indent=1)
    if a.flakes_out:
        with open(a.flakes_out, "w") as f:
            json.dump([vc.flake_record(r) for r in vc.flakes(results)], f, indent=1)
    if a.junit_out:
        with open(a.junit_out, "w", encoding="utf-8") as f:
            f.write(vc.junit_xml(results, quarantine, artifact))

    failed = vc.gating_failures(results)
    odd = [c for c in a.bazel_exit if c not in (0, 3)]  # 3 = some test failed
    if odd and not failed:
        print(f"::error title=HITL bazel error::bazel test exited {odd}")
        return 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
