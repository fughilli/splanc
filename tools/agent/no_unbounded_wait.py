#!/usr/bin/env python3
"""Claude Code PreToolUse hook: refuse hand-rolled polling loops; waits go through waitfor.

A loop that sleeps until something happens (`until X; do sleep 20; done`,
`while ! X; do sleep; done`, `for i in $(seq 240); do ...; sleep 120; done`) only knows
what success looks like. When success can no longer happen (the job died, the PR failed,
nothing will ever write the line it greps for), it hangs silently until its cap, or
forever. tools/agent/waitfor makes the timeout and the failure condition mandatory.

Wired from .claude/settings.json for the Bash and Monitor tools. Reads the hook JSON
on stdin; exit 2 blocks the call and shows stderr to the agent; exit 0 allows it.
A genuinely different loop (e.g. a bounded retry of a flaky download) can opt out
with a trailing comment `# waitfor-exempt: <reason>`.
"""
import json
import re
import sys

LOOP = re.compile(r"\b(until|while|for)\b(?P<head>.*?)\bdo\b(?P<body>.*?)\bdone\b", re.S)
SLEEP = re.compile(r"(^|[\s;&|(])sleep\s+[\d$\"']")
EXEMPT = re.compile(r"#\s*waitfor-exempt:\s*\S")

MSG = """Blocked: hand-rolled polling loop. Waits must go through tools/agent/waitfor, which
requires a timeout AND a failure condition, so a wait can never hang on something that
will not happen (a loop like this once sat deadlocked for 3 hours, and another waited
7 hours for a merge after the PR had already failed).

  tools/agent/waitfor --timeout 30m --every 20s --label <name> \\
      --ok   '<command that succeeds when done>' \\
      --fail '<command that succeeds when it can no longer happen>'   # or: --fail never
  tools/agent/waitfor --timeout 2h --pid <pid>          # wait for a job you started ($!)
  ... --while-pid <pid>                                  # FAIL if the producing job dies

Run it with run_in_background: true; you are woken on OK, FAIL or TIMEOUT.
Do not use `pgrep -f` in conditions (it matches the launching shell); keep $! instead.
If one step just follows another, run them in one script, in order.
Not a wait? End the command with `# waitfor-exempt: <reason>`."""


def offending(cmd: str) -> bool:
    if EXEMPT.search(cmd):
        return False
    for m in LOOP.finditer(cmd):
        if SLEEP.search(m.group("body")) or SLEEP.search(m.group("head")):
            return True
    return False


def main() -> int:
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0  # never break the session on malformed input
    ti = data.get("tool_input") or {}
    cmd = ti.get("command") or ti.get("script") or ""
    if isinstance(cmd, str) and offending(cmd):
        print(MSG, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
