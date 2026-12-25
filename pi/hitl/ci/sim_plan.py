#!/usr/bin/env python3
"""The sim lane's plan: which tests run, on which shard (.github/workflows/hitl-sim.yaml).

  sim_plan.py --tests pi/hitl/sim/ci_tests.txt --shards 3 --jobs 2 --shard 0 --out shard.txt [--once once.txt]

ci_tests.txt has one test per line: `label seconds [known-fail|not-run: reason]`.
  seconds     its measured time on the CI runner; the shards are balanced by it
  known-fail  it fails on the simulator for the reason given: run once, never retried
              (--once lists these), and a PASS is called out in the report so the entry goes
  not-run     left out (its failure is known and too long to repeat); the report says so
--only "name ..." picks those tests instead, marked or not: once each, all on one shard.
Stdlib only, so the workflow runs it with the runner's python3.
"""

from __future__ import annotations

import argparse
import dataclasses
import re

KNOWN_FAIL, NOT_RUN = "known-fail", "not-run"
_LINE = re.compile(
    rf"(?P<label>//\S+:\w+)\s+(?P<seconds>\d+)(?:\s+(?P<mark>{KNOWN_FAIL}|{NOT_RUN}):\s*(?P<reason>\S.*))?"
)


@dataclasses.dataclass(frozen=True)
class Test:
    label: str
    seconds: int
    mark: str = ""
    reason: str = ""


def parse(text: str) -> list[Test]:
    """ci_tests.txt's entries; `#` starts a comment line. A malformed line is an error."""
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        m = _LINE.fullmatch(line)
        if not m:
            raise ValueError(f"line {n}: want `label seconds [known-fail|not-run: reason]`: {line}")
        out.append(Test(m["label"], int(m["seconds"]), m["mark"] or "", m["reason"] or ""))
    return out


def shards(tests: list[Test], n: int, jobs: int) -> list[list[Test]]:
    """The tests that run, dealt onto n runners that each run `jobs` at a time. A shard's first
    `jobs` tests are its longest and of similar length: the lane runs them before the rest,
    because Bazel starts tests in an order of its own, and a long one started last leaves the
    other slot idle. Each other test goes to the shard that would finish first."""
    todo = sorted((t for t in tests if t.mark != NOT_RUN), key=lambda t: -t.seconds)
    out = [todo[i * jobs : (i + 1) * jobs] for i in range(n)]
    for t in todo[n * jobs :]:
        min(out, key=lambda s: finish(s, jobs)).append(t)
    return out


def finish(shard: list[Test], jobs: int) -> float:
    """Seconds until a shard's tests are done, if the rest pack perfectly."""
    first = max((t.seconds for t in shard[:jobs]), default=0)
    return first + sum(t.seconds for t in shard[jobs:]) / jobs


def only(tests: list[Test], names: list[str]) -> list[Test]:
    """The named tests, longest first, each to be run once. An unknown name is an error."""
    by_name = {t.label.rsplit(":", 1)[-1]: t for t in tests}
    if missing := [n for n in names if n not in by_name]:
        raise SystemExit(f"not in ci_tests.txt: {' '.join(missing)}")
    picked = [dataclasses.replace(by_name[n], mark=KNOWN_FAIL) for n in names]
    return sorted(picked, key=lambda t: -t.seconds)


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--tests", required=True)
    p.add_argument("--shards", type=int, required=True)
    p.add_argument("--jobs", type=int, required=True, help="tests a shard runs at a time")
    p.add_argument("--shard", type=int, required=True)
    p.add_argument("--only", default="", help="just these tests, by name")
    p.add_argument("--out", required=True, help="this shard's labels, one per line")
    p.add_argument("--once", help="the labels among them that must not be retried")
    a = p.parse_args(argv)
    with open(a.tests) as f:
        tests = parse(f.read())
    names = a.only.split()
    mine = only(tests, names) if names else shards(tests, a.shards, a.jobs)[a.shard]
    with open(a.out, "w") as f:
        f.writelines(t.label + "\n" for t in mine)
    if a.once:
        with open(a.once, "w") as f:
            f.writelines(t.label + "\n" for t in mine if t.mark == KNOWN_FAIL)
    print(f"shard {a.shard}: {len(mine)} tests, about {finish(mine, a.jobs) / 60:.0f} min")
    for t in mine:
        print(f"  {t.seconds:5d} s  {t.label}" + (f"  ({t.mark}: {t.reason})" if t.mark else ""))


if __name__ == "__main__":
    main()
