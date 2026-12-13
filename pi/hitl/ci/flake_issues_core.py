"""Auto-filing HITL flakes as GitHub issues: one issue per flaky test, re-used on repeats.

Owner decision D-647 ("Yes, auto-file"). The HITL verdict writes hitl-flakes.json (one
record per test that passed only on a retry, see verdict_core.flake_record); the
workflow's "File HITL flakes" step hands it to file_flakes.py, which asks this module
what to do and then does it through the GitHub API.

Policy (pure, unit-tested in //pi/hitl/tests:test_flake_issues_core.py):

- Which runs file (`should_file`): the post-merge push to main, merge-queue
  (merge_group) runs, and workflow_dispatch runs of main (the periodic run). Not
  pull_request runs: a PR run tests code that hasn't landed, and it may be the very
  change that makes the test flaky. Its flakes stay in that run's summary for its
  author.
- One issue per test. Its title is `HITL flaky: <label>`, it carries the `hitl-flaky`
  label, and its body has a hidden `<!-- hitl-flaky: <label> -->` key, so a re-titled
  issue is still found. If an OPEN issue for the test exists, the flake is a comment on
  it (the oldest one, if there are duplicates). Otherwise a new issue is opened. If an
  earlier issue for the test was closed, the new one links it (the flake is back).
- Each issue/comment says: the run (link, event, ref, commit), every failing attempt
  (attempt number, bazel status, why, rig, DUT unit, reservation), the attempt that
  passed, and where the DUT serial log is (the run's hitl-serial-logs artifact and the
  file name prefix serial_capture.log_filename gives it).

Stdlib only: the workflow runs it with the runner's python3.
"""

from __future__ import annotations

import dataclasses
import re
from typing import Iterable, Mapping, Optional

LABEL = "hitl-flaky"
LABEL_COLOR = "fbca04"
LABEL_DESCRIPTION = "A HITL test that passed only on a retry (filed by HITL CI)"
TITLE_PREFIX = "HITL flaky: "
_KEY = re.compile(r"<!-- hitl-flaky: (\S+) -->")


def title_for(test: str) -> str:
    return TITLE_PREFIX + test


def key_for(test: str) -> str:
    return f"<!-- hitl-flaky: {test} -->"


def should_file(event: str, ref: str) -> tuple[bool, str]:
    """Whether this run files its flakes, and why (printed by the step)."""
    if event == "merge_group":
        return True, "merge-queue run"
    if event in ("push", "workflow_dispatch"):
        if ref == "refs/heads/main":
            return True, f"{event} on main"
        return False, f"{event} on {ref or '?'}, not main"
    return False, f"{event or '?'} run: only main and merge-queue runs file flakes"


@dataclasses.dataclass(frozen=True)
class RunContext:
    run_url: str  # https://github.com/<repo>/actions/runs/<id>/attempts/<n>
    event: str
    ref: str
    sha: str
    serial_logs_url: str = ""  # the hitl-serial-logs artifact (upload-artifact's artifact-url)


@dataclasses.dataclass(frozen=True)
class Action:
    kind: str  # "open" or "comment"
    test: str
    body: str
    title: str = ""  # open
    issue: Optional[int] = None  # comment


def serial_log_prefix(test: str, unit: str, reservation: str) -> str:
    """The file-name prefix the attempt's DUT serial logs have in hitl-serial-logs
    (serial_capture.log_filename(target, unit, reservation, <dut log>))."""
    return f"{_target_name(test)}--{unit or 'unit'}--{reservation or 'res'}--"


def _target_name(test: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", test.lstrip("/")).strip("_") or "hitl"


def _cell(v) -> str:
    s = "" if v is None else str(v)
    return s.replace("|", "\\|").replace("\n", " ") or "?"


def _report(rec: Mapping, ctx: RunContext) -> list[str]:
    test = rec["test"]
    failed = rec.get("failed_attempts", [])
    n = len(failed)
    lines = [
        f"`{test}` passed on attempt {rec.get('passed_attempt') or '?'} after "
        f"{n} failing attempt{'s' if n != 1 else ''}"
        + (" (quarantined)" if rec.get("quarantined") else "")
        + ".",
        "",
        f"- Run: {ctx.run_url} ({ctx.event} on `{ctx.ref}`, commit {ctx.sha[:12]})",
        "",
        "| invocation | attempt | bazel | why | rig | DUT unit | reservation |",
        "|---|---|---|---|---|---|---|",
    ]
    for a in failed:
        lines.append(
            "| "
            + " | ".join(
                _cell(a.get(k))
                for k in ("invocation", "attempt", "status", "why", "rig", "unit", "reservation")
            )
            + " |"
        )
    logs = sorted(
        {
            serial_log_prefix(test, a.get("unit", ""), a.get("reservation", ""))
            for a in failed
            if a.get("reservation")
        }
    )
    where = (
        f"the [hitl-serial-logs artifact]({ctx.serial_logs_url})"
        if ctx.serial_logs_url
        else "the run's `hitl-serial-logs` artifact"
    )
    lines += ["", f"DUT serial logs of the failing attempts: {where}"]
    if logs:
        lines += ["files " + ", ".join(f"`{p}*`" for p in logs) + "."]
    else:
        lines += [f"(the attempt logs don't name a reservation: files `{_target_name(test)}--*`)."]
    return lines


def issue_body(rec: Mapping, ctx: RunContext, previous: Optional[int] = None) -> str:
    test = rec["test"]
    lines = [
        key_for(test),
        f"HITL CI saw `{test}` fail and then pass on a retry. A flake passes the job "
        "(owner decision, 2026-12-04), so it is filed here to be root-caused, not re-run "
        '(pi/hitl/ci/README.md, "Flakes"). Every later flake of this test on main or '
        "in the merge queue is added as a comment while this issue is open.",
        "",
    ]
    if previous:
        lines += [f"The flake is back: it was filed before as #{previous} (closed).", ""]
    lines += ["## First seen", ""] + _report(rec, ctx)
    return "\n".join(lines) + "\n"


def comment_body(rec: Mapping, ctx: RunContext) -> str:
    return "\n".join(["Flaked again."] + [""] + _report(rec, ctx)) + "\n"


def _test_of(issue: Mapping) -> str:
    m = _KEY.search(issue.get("body") or "")
    if m:
        return m.group(1)
    t = issue.get("title") or ""
    return t[len(TITLE_PREFIX) :].strip() if t.startswith(TITLE_PREFIX) else ""


def plan(records: Iterable[Mapping], issues: Iterable[Mapping], ctx: RunContext) -> list[Action]:
    """What to file for this run's flakes, given the repo's `hitl-flaky` issues (any
    state, as the issues API returns them; pull requests are ignored)."""
    open_by: dict[str, int] = {}
    closed_by: dict[str, int] = {}
    for i in issues:
        if "pull_request" in i:
            continue
        test = _test_of(i)
        if not test:
            continue
        n = int(i["number"])
        if i.get("state") == "open":
            open_by[test] = min(n, open_by.get(test, n))  # oldest open = the canonical one
        else:
            closed_by[test] = max(n, closed_by.get(test, n))  # latest closed
    out: list[Action] = []
    seen: set[str] = set()
    for rec in records:
        test = rec["test"]
        if test in seen:
            continue
        seen.add(test)
        if test in open_by:
            out.append(Action("comment", test, comment_body(rec, ctx), issue=open_by[test]))
        else:
            out.append(
                Action(
                    "open", test, issue_body(rec, ctx, closed_by.get(test)), title=title_for(test)
                )
            )
    return out
