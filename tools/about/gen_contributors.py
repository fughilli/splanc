#!/usr/bin/env python3
"""Write the About page's contributors (web/src/gen/contributors.ts).

Who: GitHub's contributors list for the repo, people only (no bots), in its order, and
only those who agreed to be named (AGREED). A
name is the one on the person's GitHub profile. What: the subsystems whose files their
commits touched, most touched first; a commit counts for its author and its co-authors.

    python3 tools/about/gen_contributors.py

Needs the full git history of the main branch (`origin/main`) and an authenticated `gh`
(in CI, GH_TOKEN). Release and main site builds run it before they build the app, so
each ships the list of that day; the committed file is what other builds show.
"""

from __future__ import annotations

import json
import subprocess
from collections import Counter
from pathlib import Path

REPO = "fughilli/splanc"
BRANCH = "origin/main"
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web/src/gen/contributors.ts"

# What the page says beyond GitHub's list, by login.
EXTRA = {"fughilli": {"role": "Project lead and maintainer", "url": "https://fughil.li"}}

# Only people who have agreed to be named on the page are written to it.
AGREED = {"fughilli"}

# Path prefix -> the subsystem named on the page; the longest matching prefix wins. Files
# that match none (lockfiles, root notes) don't count.
SUBSYSTEMS = {
    "web/": "Web app",
    "web/ios-config/": "iOS app",
    "web/native-plugins/": "iOS app",
    "tools/ios": "iOS app",
    "web/src/effects/": "Effects editor",
    "web/src/fx/": "Effects editor",
    "web/src/capture/": "Mapping",
    "web/src/code/": "Mapping",
    "web/src/cv/": "Mapping",
    "web/src/solver/": "Mapping",
    "solver/": "Mapping",
    "pi/reconstruction/": "Mapping",
    "shared/simulator/": "Mapping",
    "web/src/midi/": "Shows and MIDI",
    "web/src/ui/screens/show": "Shows and MIDI",
    "fx_compiler/": "Effects engine",
    "firmware/fx_": "Effects engine",
    "firmware/": "Lamp firmware",
    "firmware/mesh/": "Mesh and wireless",
    "firmware/netstack/": "Mesh and wireless",
    "firmware/c5mesh/": "Mesh and wireless",
    "pi/mesh_radio/": "Mesh and wireless",
    "pi/": "Raspberry Pi player",
    "pi/bridge/": "Splanc bridge",
    "pi/hitl/": "Hardware test rigs",
    "shared/protocol/": "Wire protocol",
    "agent/": "AI agent tools",
    "agent/relay/": "Cloud relay",
    "peripherals/": "Hardware",
    "fpga/": "Hardware",
    "shared/brand/": "Branding",
    "integrations/": "Smart home",
    "custom_components/": "Smart home",
    "tools/": "Developer tools",
    ".github/": "Developer tools",
    "docs/": "Documentation",
}

COMMITS_QUERY = """
query($owner: String!, $name: String!, $oid: GitObjectID!, $after: String) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        history(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { oid authors(first: 20) { nodes { user { login } } } }
        }
      }
    }
  }
}
"""


def run(*cmd: str) -> str:
    return subprocess.run(cmd, check=True, cwd=ROOT, stdout=subprocess.PIPE, text=True).stdout


def subsystem(path: str) -> str | None:
    best = max((p for p in SUBSYSTEMS if path.startswith(p)), key=len, default=None)
    return SUBSYSTEMS[best] if best else None


def commit_authors(head: str) -> dict[str, set[str]]:
    """Commit -> the GitHub logins of its author and co-authors."""
    owner, name = REPO.split("/")
    out: dict[str, set[str]] = {}
    fields = [f"query={COMMITS_QUERY}", f"owner={owner}", f"name={name}", f"oid={head}"]
    after: list[str] = []
    while True:
        args = [a for f in fields + after for a in ("-f", f)]
        history = json.loads(run("gh", "api", "graphql", *args))
        history = history["data"]["repository"]["object"]["history"]
        for c in history["nodes"]:
            out[c["oid"]] = {a["user"]["login"] for a in c["authors"]["nodes"] if a["user"]}
        if not history["pageInfo"]["hasNextPage"]:
            return out
        after = [f"after={history['pageInfo']['endCursor']}"]


def commit_subsystems(head: str) -> dict[str, set[str]]:
    """Commit -> the subsystems it touched."""
    out: dict[str, set[str]] = {}
    for entry in run("git", "log", "--name-only", "--no-renames", "--format=%x00%H", head).split(
        "\0"
    )[1:]:
        oid, *paths = entry.split("\n")
        out[oid] = {s for p in paths if p and (s := subsystem(p))}
    return out


def areas_by_login(
    authors: dict[str, set[str]], touched: dict[str, set[str]]
) -> dict[str, list[str]]:
    """Login -> subsystems, the one most of their commits touched first."""
    counts: dict[str, Counter[str]] = {}
    for oid, logins in authors.items():
        for login in logins:
            counts.setdefault(login, Counter()).update(touched.get(oid, ()))
    return {
        login: [s for s, _ in sorted(c.items(), key=lambda kv: (-kv[1], kv[0]))]
        for login, c in counts.items()
    }


def render(people: list[dict]) -> str:
    rows = "\n".join(f"  {json.dumps(p, ensure_ascii=False)}," for p in people)
    return f"""\
// GENERATED by tools/about/gen_contributors.py from GitHub's contributors list and the
// commit history. Do not edit; release and main site builds refresh it.

export interface Contributor {{
  login: string;
  name: string;
  url: string;
  /** Their title on the project, if they have one. */
  role?: string;
  /** The subsystems their commits touched, most touched first. */
  areas: string[];
}}

export const CONTRIBUTORS: readonly Contributor[] = [
{rows}
];
"""


def main() -> None:
    head = run("git", "rev-parse", BRANCH).strip()
    listed = json.loads(run("gh", "api", f"repos/{REPO}/contributors?per_page=100"))
    areas = areas_by_login(commit_authors(head), commit_subsystems(head))
    people, left_out = [], 0
    for c in listed:
        if c["type"] != "User":
            continue
        if c["login"] not in AGREED:
            left_out += 1
            continue
        login = c["login"]
        name = json.loads(run("gh", "api", f"users/{login}"))["name"] or login
        person = {"login": login, "name": name, "url": c["html_url"]}
        people.append({**person, **EXTRA.get(login, {}), "areas": areas.get(login, [])})
    people.sort(key=lambda p: "role" not in p)  # stable: otherwise GitHub's order
    OUT.write_text(render(people))
    print(f"{OUT}: {len(people)} contributors, {left_out} not asked yet or declined")


if __name__ == "__main__":
    main()
