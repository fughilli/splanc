#!/usr/bin/env python3
"""Find private data in commits before they are public (the repository is public).

Looks at what each commit ADDS (lines, its message, its author and committer addresses), not
at the net diff: a later cleanup doesn't unpublish an earlier commit. Hex strings are decoded
as well, since binary log records carry the same text. Findings name the commit, the file and
the kind of data, never the value.

  pre-push hook (blocks; reads git's ref list on stdin), one line in .git/hooks/pre-push:
      python3 tools/privacy/privacy_check.py --pre-push || exit 1
  CI (warns only):
      python3 tools/privacy/privacy_check.py --warn --base origin/main HEAD
  by hand:
      python3 tools/privacy/privacy_check.py --base origin/main HEAD

What it accepts: a value the base already has, and allowlist.txt next to this file (test and
placeholder values). Names of people, networks or places can't be recognised by their form:
put yours, one per line, in the uncommitted file `git config privacy.words <path>` names
(default: privacy-words.txt in the repository's shared .git directory).

What it can't see: binary files, images, MAC addresses stored as raw bytes, and lines added
only while resolving a merge.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

HEX = re.compile(r"(?<![0-9A-Za-z])(?:[0-9a-fA-F]{2}){8,}(?![0-9A-Za-z])")
MAC = r"(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:])"
EMAIL = r"(?<![\w.+-])[\w.+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![\w-])"
DIGEST = (
    r"(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{64}|(?:[0-9A-Fa-f]{2}:){19,31}[0-9A-Fa-f]{2})(?![0-9A-Fa-f:])"
)

# kind -> pattern; the value is group 1 if there is one. Applied to every added line.
KINDS = {
    "MAC address": re.compile(MAC),
    "email address": re.compile(EMAIL),
    "certificate fingerprint": re.compile(
        rf"(?i:\b(?:cert(?:ificate)?|fingerprint|identity)\b)[^\n]{{0,60}}?({DIGEST})"
    ),
    "home path": re.compile(r"/Users/[A-Za-z][\w.-]+|/home/[A-Za-z][\w.-]+(?=/)|/workspace/home/"),
    "conversation id": re.compile(r"\bconv_[0-9A-Za-z]{16,}|claude\.ai/(?:code|chat)/[\w-]{12,}"),
    "key or token": re.compile(
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/]{40}"
        r"|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{40,}|\bsk-(?:ant|or|proj)-[\w-]{20,}"
        r"|\btskey-[a-z]+-\w{8,}|\bAKIA[0-9A-Z]{16}\b|\bgl(?:c|sa)_[\w+/=]{30,}"
    ),
}
# Only in recorded data, where they come from somebody's network; code is full of both.
RECORDED = re.compile(r"testdata/|fixture|capture|recording|\.(?:log|pcap|rec)$")
IN_RECORDED = {
    "Wi-Fi name": re.compile(r"(?i:\bssid)\s*[=:]\s*[\"']?([^\s\"'<>%(){},;]{3,32})"),
    "LAN address": re.compile(
        r"(?<![\d.])(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])"
    ),
}
# Hashes of files and packages, not of anybody's certificate.
LOCKFILE = re.compile(r"(?:\.lock|lock\.(?:json|yaml)|\.lock\.json)$")


class GitError(Exception):
    pass


def git(*args: str, ok: tuple[int, ...] = (0,)) -> str:
    p = subprocess.run(["git", *args], capture_output=True)
    if p.returncode not in ok:
        raise GitError(p.stderr.decode("utf8", "replace").strip() or f"git {args[0]} failed")
    return p.stdout.decode("utf8", "replace")


def load_allowlist(text: str) -> list[tuple[str, re.Pattern, re.Pattern]]:
    """`<kind> | <path regex> | <value regex>` per line (spaces around the bars); both match in full."""
    out = []
    for line in text.splitlines():
        if line.strip() and not line.startswith("#"):
            kind, path, value = (f.strip() for f in line.split(" | ", 2))
            if kind not in KINDS and kind not in IN_RECORDED:
                raise ValueError(f"allowlist: unknown kind {kind!r}")
            out.append((kind, re.compile(path), re.compile(value, re.I)))
    return out


def find(path: str, line: str, words: list[str]) -> list[tuple[str, str]]:
    """(kind, value) for everything private-looking in one line of `path`."""
    texts = [line]
    for h in HEX.findall(line):
        texts.append(bytes.fromhex(h).decode("latin1"))
    kinds = dict(KINDS)
    if RECORDED.search(path):
        kinds.update(IN_RECORDED)
    out = []
    for text in texts:
        for kind, rx in kinds.items():
            if kind == "certificate fingerprint" and LOCKFILE.search(path):
                continue
            for m in rx.finditer(text):
                value = m.group(1) if rx.groups else m.group(0)
                if kind == "MAC address" and int(value[:2], 16) & 1:
                    continue  # a group address: never one device's
                out.append((kind, value))
        low = text.lower()
        out += [("word from your list", w) for w in words if w in low]
    return out


MARK = "\x01commit "


def added(revs: list[str]):
    """(commit, place, line) for every line, message line and address the commits add."""
    fmt = f"--format={MARK}%h%n%ae%n%ce%n%B%x02"
    log = git("log", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-renames", fmt, *revs)
    for chunk in log.split(MARK)[1:]:
        head, _, diff = chunk.partition("\x02")
        commit, author, committer, message = (head.split("\n", 3) + [""] * 3)[:4]
        yield commit, "(commit author)", author
        yield commit, "(commit author)", committer
        for line in message.split("\n"):
            yield commit, "(commit message)", line
        path, header = "", False
        for line in diff.split("\n"):
            if line.startswith("diff --git "):
                header = True
            elif header and line.startswith("+++ "):
                path = line[6:].rstrip("\t")
            elif line.startswith("@@"):
                header = False
            elif not header and line.startswith("+"):
                yield commit, path, line[1:]


def allowed_at(path_rx: re.Pattern, place: str) -> bool:
    """A rule counts for its own paths, and for the allowlist that spells its value out."""
    return bool(path_rx.fullmatch(place)) or place == "tools/privacy/allowlist.txt"


def scan(revs: list[str], base: str, allow, words: list[str]) -> dict[tuple[str, str, str], int]:
    """{(commit, place, kind): lines} for `revs`, minus what is allowed or already on `base`."""
    found = []
    for commit, place, line in added(revs):
        for kind, value in find(place, line, words):
            here = [k for k, p, v in allow if v.fullmatch(value) and allowed_at(p, place)]
            if kind not in here:
                found.append((commit, place, kind, value.lower()))
    known = on_base({v for *_, v in found}, base)
    hits: dict[tuple[str, str, str], int] = {}
    for commit, place, kind, value in found:
        if value not in known:
            hits[commit, place, kind] = hits.get((commit, place, kind), 0) + 1
    return hits


def on_base(values: set[str], base: str) -> set[str]:
    """Those of `values` that `base` already publishes, in a file or as a commit's address."""
    if not values:
        return set()
    # -a: also in files git takes for binary; exit status 1 = no match.
    listed = "\n".join(sorted(values))
    p = subprocess.run(
        ["git", "grep", "-ahoiF", "-f", "-", base, "--"], input=listed.encode(), capture_output=True
    )
    if p.returncode not in (0, 1):
        raise GitError(p.stderr.decode("utf8", "replace").strip())
    known = set(p.stdout.decode("utf8", "replace").lower().split("\n"))
    if any("@" in v for v in values):
        # Also in messages: a squash merge credits the author's address there.
        known |= set(re.findall(EMAIL, git("log", "--format=%ae %ce%n%B", base).lower()))
    return values & known


def local_words() -> list[str]:
    path = git("config", "--path", "privacy.words", ok=(0, 1)).strip()
    if not path:
        path = os.path.join(git("rev-parse", "--git-common-dir").strip(), "privacy-words.txt")
    if not os.path.exists(path):
        return []
    lines = Path(path).read_text(encoding="utf8").splitlines()
    return [w.strip().lower() for w in lines if w.strip() and not w.startswith("#")]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("head", nargs="?", default="HEAD")
    ap.add_argument("--base", default="origin/main", help="what is public already")
    ap.add_argument("--pre-push", action="store_true", help="read git's pre-push list on stdin")
    ap.add_argument("--warn", action="store_true", help="GitHub warnings, always exit 0")
    ap.add_argument("--allowlist", default=str(Path(__file__).with_name("allowlist.txt")))
    a = ap.parse_args(argv)
    try:
        allow = load_allowlist(Path(a.allowlist).read_text(encoding="utf8"))
        words = local_words()
        if a.pre_push:
            # `<local ref> <local sha> <remote ref> <remote sha>`; all zeros = a deletion.
            heads = [f[1] for f in (ln.split() for ln in sys.stdin) if len(f) == 4]
            heads = [h for h in heads if h.strip("0")]
            revs = [*heads, "--not", a.base, "--remotes"] if heads else []
        else:
            revs = [a.head, "--not", a.base]
        hits = scan(revs, a.base, allow, words) if revs else {}
    except (GitError, OSError, ValueError, re.error) as e:
        print(f"privacy check: could not run: {e}", file=sys.stderr)
        if a.warn:
            print("::warning title=Privacy check::could not run; see the log")
        return 0 if a.warn else 2
    for (commit, place, kind), n in sorted(hits.items(), key=lambda x: x[0][1:]):
        text = f"{place}: {kind} ({n} line{'s' if n > 1 else ''}, commit {commit})"
        print(f"::warning title=Private data?::{text}" if a.warn else f"  {text}")
    if hits and not a.warn:
        print(
            "privacy check: this would publish what looks like private data (above).\n"
            "Take it out of the commit that adds it, not in a later one. If it is a made-up\n"
            "value, add it to tools/privacy/allowlist.txt.",
            file=sys.stderr,
        )
    return 1 if hits and not a.warn else 0


if __name__ == "__main__":
    sys.exit(main())
