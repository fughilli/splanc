#!/usr/bin/env python3
"""The optional sim lane's report: each test's simulator verdict next to the real rig's.

  sim_compare.py --tests pi/hitl/sim/ci_tests.txt --sim shard-0.json [--sim shard-1.json ...] \
      [--rig hitl-verdict.json] [--rig-url URL] [--rig-label LABEL] \
      [--summary "$GITHUB_STEP_SUMMARY"] [--json-out compare.json]

--sim and --rig are hitl_verdict.py --json-out files (a list of {label, verdict, ...}).
The rig file is the HITL workflow's `hitl-verdict` artifact: for the same commit when
that run exists and has finished, else main's newest (the workflow says which in
--rig-label, e.g. "real rig (main @ 1983acb)"); without one the column reads NO_RUN. The lane is
informational (owner, D-952): this prints a table and always exits 0. Stdlib only, so
the workflow runs it with the runner's python3.
"""

from __future__ import annotations

import argparse
import json
import sys


def read_tests(text: str) -> list[str]:
    """Labels from ci_tests.txt: one per line, `#` comments and blank lines skipped."""
    out = []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            out.append(line)
    return out


def verdicts(records: list[dict]) -> dict[str, str]:
    """label -> verdict (PASS / FLAKY / FAIL / RIG_DOWN / QUARANTINED) of one verdict file."""
    return {r["label"]: r.get("verdict", "?") for r in records if "label" in r}


def _passed(v: str) -> bool | None:
    if v in ("PASS", "FLAKY"):
        return True
    if v in ("FAIL", "RIG_DOWN"):
        return False
    return None  # not run, quarantined, unknown: no comparison


def compare(tests: list[str], sim: dict[str, str], rig: dict[str, str] | None) -> list[dict]:
    rows = []
    for label in tests:
        s = sim.get(label, "NOT_RUN")
        r = rig.get(label, "NOT_SELECTED") if rig is not None else "NO_RUN"
        ps, pr = _passed(s), _passed(r)
        agree = "" if ps is None or pr is None else ("yes" if ps == pr else "NO")
        rows.append({"label": label, "sim": s, "rig": r, "agree": agree})
    return rows


def markdown(rows: list[dict], rig_url: str = "", rig_label: str = "real rig") -> str:
    n = len(rows)
    sim_pass = sum(1 for r in rows if _passed(r["sim"]))
    both = [r for r in rows if r["agree"]]
    differ = [r for r in rows if r["agree"] == "NO"]
    rig = f"[{rig_label}]({rig_url})" if rig_url else rig_label
    lines = [
        "## HITL on the simulator (informational)",
        "",
        f"{sim_pass} of {n} pass on the simulated ESP32-C6. "
        f"{len(both)} also have a {rig} verdict; "
        f"{len(differ)} of those disagree. This lane never gates.",
        "",
        f"| test | simulator | {rig} | agree |",
        "| --- | --- | --- | --- |",
    ]
    for r in rows:
        name = r["label"].rsplit(":", 1)[-1]
        lines.append(f"| `{name}` | {r['sim']} | {r['rig']} | {r['agree']} |")
    return "\n".join(lines) + "\n"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--tests", required=True)
    p.add_argument("--sim", action="append", default=[])
    p.add_argument("--rig")
    p.add_argument("--rig-url", default="")
    p.add_argument("--rig-label", default="real rig")
    p.add_argument("--summary")
    p.add_argument("--json-out")
    a = p.parse_args(argv)
    with open(a.tests) as f:
        tests = read_tests(f.read())
    sim: dict[str, str] = {}
    for path in a.sim:
        try:
            with open(path) as f:
                sim.update(verdicts(json.load(f)))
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
    md = markdown(rows, a.rig_url if rig is not None else "", a.rig_label or "real rig")
    print(md)
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(md)
    if a.json_out:
        with open(a.json_out, "w") as f:
            json.dump(rows, f, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
