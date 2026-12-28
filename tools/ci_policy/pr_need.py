"""Does a pull request name the need it moves? (docs/CONSTITUTION.md section 2)

Reads the pull_request event ($GITHUB_EVENT_PATH) and exits 1 with instructions
when the description has no usable "Need:" line. Run by .github/workflows/pr-need.yaml.
"""

import json
import os
import re
import sys

# Pull requests opened before the rule existed are left alone.
SINCE = "2026-12-29T00:00:00Z"

# "Need: UN-7", also as "**Need:** UN-7" or "- Need: UN-7".
NEED_LINE = re.compile(r"^[\s>*_-]*need[*_]*\s*:[*_]*(?P<what>.*)$", re.IGNORECASE | re.MULTILINE)
# A user need, requirement, risk or mitigation (requirements/requirements.yaml), or an issue.
REFERENCE = re.compile(r"\b(?:UN|PR|RISK|MIT)-\d+\b|(?<![\w&])#\d+\b|/issues/\d+\b")
COMMENT = re.compile(r"<!--.*?(?:-->|\Z)", re.DOTALL)

HELP = """\
This pull request doesn't say which need it moves. Add a line like one of these to
its description (edit the description; no new commit is needed, the check re-runs):

  Need: UN-7 (stays stable through network changes)
  Need: PR-47, RISK-14
  Need: #1437

Use a user need (UN-n), a requirement (PR-n), a risk (RISK-n) or an issue number (#n).
The user needs are listed in docs/CONSTITUTION.md, the rest in
requirements/requirements.yaml. If nothing fits, open an issue that says who needs
this and why, and name that.
"""


def exempt(pr, repo):
    """Why the rule doesn't apply to this pull request, or None."""
    if pr["user"]["type"] == "Bot":
        return "opened by a bot"
    head = pr["head"]
    if head["ref"].startswith("mergetrain/") and (head["repo"] or {}).get("full_name") == repo:
        return "a merge train; its members carry their own Need lines"
    if pr["created_at"] < SINCE:
        return f"opened before {SINCE}"
    return None


def problem(body):
    """What is wrong with the description's Need line, or None."""
    lines = [m["what"] for m in NEED_LINE.finditer(COMMENT.sub("", body or ""))]
    if not lines:
        return 'no "Need:" line in the description'
    if not any(REFERENCE.search(what) for what in lines):
        return 'the "Need:" line names no UN-n, PR-n, RISK-n or #issue'
    return None


def main():
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        event = json.load(f)
    pr = event["pull_request"]
    why = exempt(pr, event["repository"]["full_name"])
    if why:
        print(f"Not checked: {why}.")
        return 0
    bad = problem(pr["body"])
    if bad:
        print(f"::error title=Need line::{bad}. See this job's log for what to write.")
        print(HELP)
        return 1
    print("The description names a need.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
