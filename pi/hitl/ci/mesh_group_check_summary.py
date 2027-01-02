#!/usr/bin/env python3
"""Summarise pi/hitl/ci/mesh_group_check.sh's two runs: verdicts, wall and reserve-wait
minutes, and the broker's hand-overs (outcome, reset kind, clean, seconds)."""

import json
import os
import re
import sys

VERDICT = re.compile(r"^(//\S+)\s+(PASSED|FAILED|FLAKY|TIMEOUT|NO STATUS)\b", re.M)
WAITED = re.compile(r"^reserved: id=\S+ on \S+ unit=\S+ .*waited=(\d+)s", re.M)


def read(p):
    try:
        with open(p, errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def main(out):
    runs = {}
    for line in read(os.path.join(out, "runs.txt")).splitlines():
        label, rc, t0, t1 = line.split()
        log = read(os.path.join(out, f"bazel-{label}.log"))
        verdicts = {t.split(":")[-1]: v for t, v in VERDICT.findall(log)}
        waits = {}
        for name in verdicts:
            waits[name] = sum(
                int(w) for w in WAITED.findall(read(os.path.join(out, f"{label}-{name}.log")))
            )
        runs[label] = {
            "rc": int(rc),
            "wall_min": round((int(t1) - int(t0)) / 60, 1),
            "verdicts": verdicts,
            "reserve_wait_min": {k: round(v / 60, 1) for k, v in waits.items()},
        }
    try:
        status = json.loads(read(os.path.join(out, "broker-status.json")) or "{}")
    except ValueError:
        status = {}
    hand = status.get("handovers") or []
    summary = {"runs": runs, "handovers": hand}
    with open(os.path.join(out, "summary.json"), "w") as f:
        json.dump(summary, f, indent=1)
    for label, r in runs.items():
        print(
            f"{label}: wall {r['wall_min']} min, verdicts {r['verdicts']}, reserve waits (min) {r['reserve_wait_min']}"
        )
    for h in hand:
        print(
            f"hand-over {h['group']}: {h['outcome']} -> {h['reset']} reset, clean={h['clean']}, {h['secs']}s"
        )
    if {"grouped", "separate"} <= set(runs):
        saved = runs["separate"]["wall_min"] - runs["grouped"]["wall_min"]
        print(f"minutes saved (wall, separate - grouped): {saved:.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
