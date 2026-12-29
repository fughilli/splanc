#!/usr/bin/env python3
"""Pick the HITL tests a change can affect (CLI around select_core).

Run by .github/workflows/hitl.yaml before the bench is touched:

  hitl_select.py --pool pool.txt --changed-files changed.txt \
      --impacted td.txt [--impact-error td.err] --impact-universe universe.txt \
      [--force-all "push to main: full suite"] \
      --out-json selection.json --out-pool selected.txt --github-output "$GITHUB_OUTPUT"

Any error in here falls back to running every pool test (exit 0 with mode=all), so
a broken selector costs bench time, never coverage. Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import select_core  # noqa: E402

_DEFAULT_RULES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "overrides.toml")


def _lines(path):
    with open(path) as f:
        return [ln.strip() for ln in f if ln.strip()]


def _maybe_lines(path):
    if not path or not os.path.exists(path):
        return None
    try:
        return _lines(path)
    except OSError:
        return None


def run(a) -> select_core.Selection:
    pool = _lines(a.pool)
    changed = _maybe_lines(a.changed_files)
    impacted = _maybe_lines(a.impacted)
    impact_error = ""
    if a.impact_error and os.path.exists(a.impact_error):
        impact_error = open(a.impact_error).read().strip()
        if impact_error:
            impacted = None  # a recorded failure beats a partial list
    universe = _maybe_lines(a.impact_universe)
    rules, rules_error = None, ""
    try:
        rules = select_core.load_rules(open(a.rules).read())
    except (OSError, select_core.RulesError) as e:
        rules_error = str(e)
    stages = list(select_core.STAGES)
    try:
        soak = select_core.load_soak(open(a.rules).read())
    except (OSError, select_core.RulesError):
        soak = None  # rules_error already fails safe if the map is broken
    if soak is not None:
        # No image list (query not run / failed) => the stage keeps the soaks.
        stages.append(select_core.soak_stage(soak, _maybe_lines(a.image_files)))
    try:
        gated = select_core.load_gated(open(a.rules).read())
    except (OSError, select_core.RulesError):
        gated = None  # rules_error already fails safe if the map is broken
    if gated is not None:
        stages.append(select_core.gated_stage(gated))
    return select_core.select(
        pool,
        changed,
        impacted,
        impact_universe=universe,
        impact_error=impact_error[-300:],
        rules=rules,
        rules_error=rules_error,
        stages=stages,
        force_all=a.force_all,
        base=a.base,
        head=a.head,
    )


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--pool", help="every hitl-tagged pool test, one per line")
    p.add_argument("--changed-files", help="paths changed by the PR / merge group")
    p.add_argument("--impacted", help="target-determinator's impacted targets")
    p.add_argument("--impact-error", help="file holding target-determinator's error, if any")
    p.add_argument("--impact-universe", help="the tests target-determinator was asked about")
    p.add_argument("--rules", default=_DEFAULT_RULES)
    p.add_argument("--force-all", default="", help="run everything for this reason")
    p.add_argument("--base", default="")
    p.add_argument("--head", default="")
    p.add_argument(
        "--skip-scheduled-only",
        action="store_true",
        help="drop the overrides.toml [scheduled] tests (every run but the scheduled ones on main)",
    )
    p.add_argument(
        "--skip-quarantined",
        metavar="QUARANTINE_TOML",
        help="drop the tests this quarantine list names (PR, push and merge-queue runs)",
    )
    p.add_argument(
        "--covered-by",
        metavar="SELECTION_JSON",
        help="drop the pool tests this selection of another run on the same commit kept",
    )
    p.add_argument("--covered-run", default="", help="that run's URL, for the summary")
    p.add_argument("--out-json")
    p.add_argument("--out-pool", help="selected pool tests, one per line")
    p.add_argument("--github-output", help="append step outputs here ($GITHUB_OUTPUT)")
    p.add_argument("--summary", help="append a markdown summary here ($GITHUB_STEP_SUMMARY)")
    p.add_argument(
        "--image-files",
        help="main-repo files built into the DUT image the soak tests flash (bazel query)",
    )
    p.add_argument(
        "--print-soak-tests",
        action="store_true",
        help="print the soak tests' labels from the override map and exit",
    )
    a = p.parse_args(argv)
    if a.print_soak_tests:
        soak = select_core.load_soak(open(a.rules).read())
        print("\n".join(soak.tests) if soak else "")
        return 0
    if not a.pool:
        p.error("--pool is required")

    try:
        sel = run(a)
    except Exception:  # noqa: BLE001 - fail safe: run everything
        tb = traceback.format_exc()
        print(tb, file=sys.stderr)
        pool = _lines(a.pool)
        sel = select_core.select(pool, None, None, base=a.base, head=a.head)
        sel.fail_safe = f"selector error: {tb.strip().splitlines()[-1]}"

    if a.skip_scheduled_only:
        try:
            with open(a.rules) as f:
                sch = select_core.scheduled_only_tests(f.read())
            sel = select_core.skip_scheduled_only(sel, sch)
        except Exception as e:  # noqa: BLE001 - such a test then fails for want of its secret
            print(f"could not read the [scheduled] tests from {a.rules}: {e}")

    if a.skip_quarantined:
        try:
            with open(a.skip_quarantined) as f:
                q = select_core.quarantined_tests(f.read())
            sel = select_core.skip_quarantined(sel, q)
        except Exception as e:  # noqa: BLE001 - fail safe: keep them (costs bench time only)
            print(f"could not read {a.skip_quarantined}: {e}; running quarantined tests too")

    if a.covered_by:
        try:
            with open(a.covered_by) as f:
                sel = select_core.skip_covered(sel, json.load(f), a.covered_run)
        except Exception as e:  # noqa: BLE001 - fail safe: keep them (costs bench time only)
            print(f"could not read {a.covered_by}: {e}; running every test")

    changed = _maybe_lines(a.changed_files)
    md = select_core.summary_markdown(sel, len(changed) if changed is not None else None)
    print(md)
    if a.out_json:
        with open(a.out_json, "w") as f:
            json.dump(sel.to_json(), f, indent=1, sort_keys=True)
    if a.out_pool:
        with open(a.out_pool, "w") as f:
            f.write("".join(t + "\n" for t in sel.pool))
    if a.github_output:
        with open(a.github_output, "a") as f:
            f.write(f"mode={sel.mode}\n")
            f.write(f"pool_count={len(sel.pool)}\n")
            f.write(f"web_tests={' '.join(sel.web)}\n")
            for lane, on in sel.lanes.items():
                f.write(f"run_{lane}={'true' if on else 'false'}\n")
            f.write(f"fail_safe={'true' if sel.fail_safe else 'false'}\n")
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(md)
    return 0


if __name__ == "__main__":
    sys.exit(main())
