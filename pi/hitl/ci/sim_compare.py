#!/usr/bin/env python3
"""The optional sim lane's report: each test's simulator verdict next to the real rig's.

  sim_compare.py --tests pi/hitl/sim/ci_tests.txt --sim shard-0.json [--sim shard-1.json ...] \
      [--rig hitl-verdict.json] [--rig-url URL] [--rig-label LABEL] \
      [--summary "$GITHUB_STEP_SUMMARY"] [--json-out compare.json]

--sim and --rig are hitl_verdict.py --json-out files (a list of {label, verdict, ...}).
The rig file is the HITL workflow's `hitl-verdict` artifact: for the same commit when
that run exists and has finished, else main's newest (the workflow says which in
--rig-label, e.g. "real rig (main @ 1983acb)"); without one the column reads NO_RUN. The lane is
informational by default (owner, D-952). --require-smoke checks three existing tests
on a full run. The runner only needs the Python standard library.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sim_plan  # noqa: E402

# Reuse the results of the full run. Never reserve extra runners for these checks.
SMOKE = ("clock_sntp_netstack", "map_upload_netstack", "schedule_fire_netstack")


def verdicts(records: list[dict]) -> dict[str, str]:
    """label -> verdict (PASS / FLAKY / FAIL / RIG_DOWN / QUARANTINED) of one verdict file."""
    return {r["label"]: r.get("verdict", "?") for r in records if "label" in r}


def _passed(v: str) -> bool | None:
    if v in ("PASS", "FLAKY"):
        return True
    if v == "FAIL":
        return False
    return None  # not run, quarantined, unknown: no comparison


def compare(
    tests: list[sim_plan.Test], sim: dict[str, str], rig: dict[str, str] | None
) -> list[dict]:
    rows = []
    for t in tests:
        label = t.label
        s = sim.get(label, "NOT_RUN")
        r = rig.get(label, "NOT_SELECTED") if rig is not None else "NO_RUN"
        ps, pr = _passed(s), _passed(r)
        agree = "" if ps is None or pr is None else ("yes" if ps == pr else "NO")
        rows.append(
            {"label": label, "sim": s, "rig": r, "agree": agree, "mark": t.mark, "reason": t.reason}
        )
    return rows


def unexpected_passes(rows: list[dict]) -> list[str]:
    """Tests marked known-fail that passed: their mark in ci_tests.txt should go."""
    return [_name(r) for r in rows if r["mark"] and _passed(r["sim"])]


def _name(row: dict) -> str:
    return row["label"].rsplit(":", 1)[-1]


def first_pass(row: dict) -> bool:
    return (
        row["sim"] == "PASS" and row.get("first_attempt") == "PASSED" and row["attempt_count"] == 1
    )


def smoke_failures(rows: list[dict]) -> list[str]:
    passed = {_name(r) for r in rows if first_pass(r)}
    return [name for name in SMOKE if name not in passed]


def markdown(
    rows: list[dict],
    rig_url: str = "",
    rig_label: str = "real rig",
    *,
    context_only: bool = False,
    require_smoke: bool = False,
) -> str:
    both = [r for r in rows if r["agree"]]
    differ = [r for r in rows if r["agree"] == "NO"]
    rig = f"[{rig_label}]({rig_url})" if rig_url else rig_label
    out = [r for r in rows if r["mark"] == sim_plan.NOT_RUN]
    selected = [r for r in rows if r["mark"] != sim_plan.NOT_RUN]
    sim_pass = sum(1 for r in selected if _passed(r["sim"]))
    clean = sum(first_pass(r) for r in selected)
    missing = sum(r["sim"] == "NOT_RUN" for r in selected)
    unverified = sum(r["sim"] == "PASS" and not r.get("first_attempt") for r in selected)
    mode = "smoke checks required" if require_smoke else "informational"
    revision = "a different revision" if context_only else "the same revision"
    comparison = (
        f"{len(differ)} of {len(both)} disagree with {rig} ({revision})."
        if both
        else "No hardware verdicts to compare."
    )
    lines = [
        f"## HITL on the simulator ({mode})",
        "",
        f"{clean} of {len(selected)} selected tests passed on the first attempt. "
        f"{sim_pass} passed including retries. {missing} missing, {len(out)} excluded.",
        comparison,
        "",
        f"| test | simulator | {rig} | agree | known failure on the simulator |",
        "| --- | --- | --- | --- | --- |",
    ]
    if unverified:
        lines[3:3] = [f"{unverified} passes lack attempt records and cannot verify a clean run."]
    for r in rows:
        lines.append(f"| `{_name(r)}` | {r['sim']} | {r['rig']} | {r['agree']} | {r['reason']} |")
    if surprise := unexpected_passes(rows):
        names = ", ".join(f"`{x}`" for x in surprise)
        lines[2:2] = [f"**Unexpected passes include {names}.** Drop the mark in ci_tests.txt.", ""]
    return "\n".join(lines) + "\n"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--tests", required=True)
    p.add_argument("--sim", action="append", default=[])
    p.add_argument("--rig")
    p.add_argument("--rig-url", default="")
    p.add_argument("--rig-label", default="real rig")
    p.add_argument("--only", default="")
    p.add_argument("--sim-sha", default="")
    p.add_argument("--rig-sha", default="")
    p.add_argument("--require-smoke", action="store_true")
    p.add_argument("--summary")
    p.add_argument("--json-out")
    a = p.parse_args(argv)
    with open(a.tests) as f:
        tests = sim_plan.parse(f.read())
    if a.only.split():
        if a.require_smoke:
            p.error("--require-smoke needs a full run")
        names = a.only.split()
        sim_plan.only(tests, names)  # validate the selection without changing known-fail marks
        tests = [
            sim_plan.Test(t.label, t.seconds) if t.mark == sim_plan.NOT_RUN else t
            for t in tests
            if t.label.rsplit(":", 1)[-1] in names
        ]
    sim: dict[str, str] = {}
    attempts = {}
    for path in a.sim:
        try:
            with open(path) as f:
                records = json.load(f)
            sim.update(verdicts(records))
            for record in records:
                if "label" in record:
                    attempts[record["label"]] = record.get("attempts", [])
        except (OSError, ValueError) as e:
            print(f"sim_compare: skipping {path}: {e}", file=sys.stderr)
    rig = None
    if a.rig:
        try:
            with open(a.rig) as f:
                rig = verdicts(json.load(f))
        except (OSError, ValueError) as e:
            print(f"sim_compare: no rig verdict ({e})", file=sys.stderr)
    rows = compare(tests, sim, rig)
    context = rig is not None and (not a.sim_sha or a.sim_sha != a.rig_sha)
    for row in rows:
        tries = attempts.get(row["label"], [])
        row["first_attempt"] = tries[0].get("status") if tries else None
        row["attempt_count"] = len(tries)
        row["sim_sha"] = a.sim_sha
        row["rig_sha"] = a.rig_sha if rig is not None else ""
        row["same_revision"] = rig is not None and not context
    md = markdown(
        rows,
        a.rig_url if rig is not None else "",
        a.rig_label or "real rig",
        context_only=context,
        require_smoke=a.require_smoke,
    )
    print(md)
    for name in unexpected_passes(rows):
        print(f"::warning title=HITL sim: {name} passes now::drop its mark in ci_tests.txt")
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(md)
    if a.json_out:
        with open(a.json_out, "w") as f:
            json.dump(rows, f, indent=1)
    if a.require_smoke and (failed := smoke_failures(rows)):
        print("::error::Missing or unsuccessful first attempts for " + ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
