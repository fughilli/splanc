#!/usr/bin/env python3
"""Summarise pi/hitl/ci/mesh_group_check.sh's two runs: verdicts, wall and reserve-wait
minutes, and the broker's hand-overs (outcome, reset kind, clean, seconds)."""

import json
import os
import re
import sys

VERDICT = re.compile(r"^(//\S+)\s+(PASSED|FAILED|FLAKY|TIMEOUT|NO STATUS)\b", re.M)
ANSI = re.compile(r"\x1b\[[0-9;]*m")
HELD = re.compile(r"^released held=(\d+)s", re.M)
WAITED = re.compile(r"^reserved: id=\S+ on \S+ unit=\S+ .*waited=(\d+)s", re.M)


def read(p):
    try:
        with open(p, errors="replace") as f:
            return ANSI.sub("", f.read())  # bazel colours its summary lines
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
        # Boards booked and held: grouped, the broker's one booking (each test's log also
        # counts the broker's wait, so the tests' own waits would count it three times);
        # separate, every test's own bookings.
        logs = (
            [read(os.path.join(out, "broker.log"))]
            if label == "grouped"
            else [read(os.path.join(out, f"{label}-{name}.log")) for name in verdicts]
        )
        runs[label] = {
            "rc": int(rc),
            "wall_min": round((int(t1) - int(t0)) / 60, 1),
            "verdicts": verdicts,
            "reserve_wait_min": {k: round(v / 60, 1) for k, v in waits.items()},
            "bookings": sum(len(WAITED.findall(x)) for x in logs),
            "booking_wait_min": round(sum(int(w) for x in logs for w in WAITED.findall(x)) / 60, 1),
            "held_min": round(sum(int(h) for x in logs for h in HELD.findall(x)) / 60, 1),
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
            f"{label}: wall {r['wall_min']} min, verdicts {r['verdicts']}, "
            f"{r['bookings']} booking(s) waiting {r['booking_wait_min']} min, "
            f"boards held {r['held_min']} min"
        )
    for h in hand:
        print(
            f"hand-over {h['group']}: {h['outcome']} -> {h['reset']} reset, clean={h['clean']}, {h['secs']}s"
        )
    if {"grouped", "separate"} <= set(runs):
        saved = runs["separate"]["wall_min"] - runs["grouped"]["wall_min"]
        print(f"minutes saved (wall, separate - grouped): {saved:.1f}")
        held = runs["separate"]["held_min"] - runs["grouped"]["held_min"]
        print(f"board-hold minutes saved (separate - grouped): {held:.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
