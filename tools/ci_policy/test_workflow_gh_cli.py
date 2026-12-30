"""A job that calls gh must still have gh.

The disk clean-up action removes the GitHub CLI unless told to keep it. In the
app-v1.23.0 release, "Start the GitHub Pages publisher" then ended in "gh: command
not found", only a warning, so the job stayed green and the publisher never started.
"""

import os
import re
from pathlib import Path

import yaml

CLEANUP = "justinthelaw/maximize-github-runner-space@"
GH = re.compile(r"(?:^|[\s;&|(!])gh (?:api|issue|pr|release|run|workflow) ", re.M)


def lost_gh(doc):
    """Jobs with a step that calls gh after a clean-up step that removes it."""
    out = []
    for name, job in doc["jobs"].items():
        removed = False
        for step in job.get("steps", []):
            if str(step.get("uses", "")).startswith(CLEANUP):
                kept = str(step.get("with", {}).get("skip-components", "")).split(",")
                removed = "gh-cli" not in [k.strip() for k in kept]
            elif removed and GH.search(str(step.get("run", ""))):
                out.append(f"{name}: {step.get('name')}")
    return out


def test_gh_survives_the_disk_cleanup():
    paths = [Path(p) for p in os.environ["GITHUB_WORKFLOWS"].split()]
    assert any(p.name == "release.yaml" for p in paths)
    bad = {p.name: lost_gh(yaml.safe_load(p.read_text())) for p in paths}
    assert {
        k: v for k, v in bad.items() if v
    } == {}, "add `skip-components: gh-cli` to the clean-up step of these jobs"


def test_a_lost_gh_is_found():
    def job(**cleanup):
        steps = [{"uses": CLEANUP + "v1", **cleanup}, {"name": "s", "run": "gh run list -w x"}]
        return {"jobs": {"j": {"steps": steps}}}

    assert lost_gh(job()) == ["j: s"]
    assert lost_gh(job(**{"with": {"skip-components": "docker-engine, gh-cli"}})) == []
