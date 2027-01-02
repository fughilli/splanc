"""Which of a run's selected HITL targets get their boards from the mesh group broker.

A target counts when its sources book through mesh_gang.acquire_gang (many tests reach
it through another test's module) and none books another chip there: the broker serves
only esp32c6 (anything else books as today). Writes one target
per line to --out, the broker's --expect file, and prints how many there are.

    python3 pi/hitl/ci/mesh_group_expect.py --targets "$all" --out expect.txt
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys

HARNESS = "pi/hitl/harness"
NAME = re.compile(r'^\s*name\s*=\s*"([^"]+)"', re.M)
SRCS = re.compile(r"^\s*srcs\s*=\s*\[([^\]]*)\]", re.M)
RULE = re.compile(r"^py_test\(\n(.*?)^\)", re.M | re.S)


def src_files(rule: str) -> list[str]:
    """The harness files among a py_test's srcs (pure)."""
    m = SRCS.search(rule)
    names = re.findall(r'"([^"]+)"', m.group(1)) if m else []
    return [n.split(":", 1)[-1] for n in names if n.startswith(f"//{HARNESS}:") or ":" not in n]


def uses_groups(texts: list[str]) -> bool:
    """Whether a test's sources book C6 boards through acquire_gang (pure)."""
    other = re.compile(r'sku\s*=\s*"esp32c(?!6)\d')
    return any("acquire_gang(" in t for t in texts) and not any(other.search(t) for t in texts)


def rules_for(targets: list[str]) -> dict[str, str]:
    """target -> its py_test rule text, from `bazel query --output=build`."""
    if not targets:
        return {}
    out = subprocess.run(
        ["bazel", "query", "--output=build", "set(" + " ".join(targets) + ")"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    rules = {}
    for body in RULE.findall(out):
        name = NAME.search(body)
        if name:
            rules[name.group(1)] = body
    return {t: rules.get(t.rsplit(":", 1)[-1], "") for t in targets}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--targets", required=True, help="the selected targets (space/newline list)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    targets = [t for t in a.targets.split() if t.startswith(f"//{HARNESS}:")]
    keep = []
    for t, rule in rules_for(targets).items():
        texts = []
        for f in src_files(rule):
            path = os.path.join(HARNESS, f)
            if os.path.exists(path):
                with open(path, encoding="utf-8") as fh:
                    texts.append(fh.read())
        if uses_groups(texts):
            keep.append(t)
    with open(a.out, "w", encoding="utf-8") as fh:
        fh.writelines(t + "\n" for t in keep)
    print(len(keep))
    return 0


if __name__ == "__main__":
    sys.exit(main())
