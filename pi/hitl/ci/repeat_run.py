#!/usr/bin/env python3
"""A repeated HITL job runs only the tests that are still open (hitl.yaml, pull requests only).

"Re-run failed jobs" starts the whole job again, so a train that lacked one board for one test
used to book boards for its whole selection a second time (2026-12-30, #2447). Every attempt of
a run tests the same commit, so what an earlier attempt passed stands: this takes the last
attempt's `hitl-verdict` artifact and leaves those tests out. Open, and so run again, is every
test that failed, met a down rig, never got a board, or is not in that verdict.

  repeat_run.py --selected selected.txt --out-run run.txt --out-carry carry.json

--out-run gets the tests to run, --out-carry the earlier verdicts of the others, for
hitl_verdict.py --carry: the new verdict holds both, so the next attempt can build on it.
Without a readable earlier verdict everything runs. Stdlib only.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import subprocess
import sys
import zipfile
from collections.abc import Callable, Iterable

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verdict_core as vc  # noqa: E402

ARTIFACT = "hitl-verdict"


def passed(row: dict) -> bool:
    """This earlier verdict needs no repeat. A down rig does, even if a retry passed."""
    v = row.get("verdict")
    if v == vc.QUARANTINED:
        v = row.get("quarantined_outcome")
    return v in (vc.PASS, vc.FLAKY)


def split(selected: Iterable[str], earlier: Iterable[dict]) -> tuple[list[str], list[dict]]:
    """(the tests to run, the earlier results of the rest)."""
    done = {r["label"]: dict(r, carried=True) for r in earlier if passed(r)}
    want = list(selected)
    return [t for t in want if t not in done], [done[t] for t in want if t in done]


def earlier_verdict(repo: str, run: str, api: Callable[[str], bytes]) -> list[dict]:
    """The newest verdict an earlier attempt of this run uploaded; raises if there is none.
    Artifacts belong to the run, so an earlier attempt's stay listed."""
    got = json.loads(api(f"repos/{repo}/actions/runs/{run}/artifacts?name={ARTIFACT}&per_page=100"))
    arts = [a for a in got["artifacts"] if a["name"] == ARTIFACT and not a["expired"]]
    if not arts:
        raise ValueError("no earlier attempt left a verdict")
    newest = max(arts, key=lambda a: a["id"])
    with zipfile.ZipFile(
        io.BytesIO(api(f"repos/{repo}/actions/artifacts/{newest['id']}/zip"))
    ) as z:
        rows = json.loads(z.read(f"{ARTIFACT}.json"))
    for r in rows:
        vc.Result(**r)  # the shape hitl_verdict.py --carry takes
    return rows


def gh(path: str) -> bytes:
    r = subprocess.run(["gh", "api", path], capture_output=True, timeout=120)
    if r.returncode:
        raise RuntimeError(f"gh api {path}: {r.stderr.decode(errors='replace').strip()[:200]}")
    return r.stdout


def main(argv=None, api: Callable[[str], bytes] = gh) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--selected", required=True, help="the selected test labels, one per line")
    p.add_argument("--out-run", required=True)
    p.add_argument("--out-carry", required=True)
    a = p.parse_args(argv)
    with open(a.selected) as f:
        selected = [ln.strip() for ln in f if ln.strip()]
    run, carry = selected, []
    try:
        env = os.environ
        run, carry = split(
            selected, earlier_verdict(env["GITHUB_REPOSITORY"], env["GITHUB_RUN_ID"], api)
        )
        print(f"repeat: {len(run)} open test(s) run, {len(carry)} passed in an earlier attempt")
    except Exception as e:  # noqa: BLE001 - any doubt runs everything
        print(f"::warning title=HITL repeat runs everything::{e}")
    with open(a.out_run, "w") as f:
        f.writelines(t + "\n" for t in run)
    with open(a.out_carry, "w") as f:
        json.dump(carry, f, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
