"""Tests for the no_unbounded_wait PreToolUse hook."""

import json
import os
import subprocess
import sys
import unittest

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "no_unbounded_wait.py")


def run(cmd, tool="Bash"):
    p = subprocess.run(
        [sys.executable, HOOK],
        input=json.dumps({"tool_name": tool, "tool_input": {"command": cmd}}),
        capture_output=True,
        text=True,
    )
    return p.returncode


BLOCK = [
    'until grep -q "^C 3" runs.txt; do sleep 20; done; bash run.sh D 1',
    "while ! curl -sf localhost:8080; do sleep 2; done",
    "for i in $(seq 1 240); do r=$(check); [ $r = ok ] && break; sleep 120; done",
    "until test -e /tmp/x\ndo\n  sleep 5\ndone",
    'cd /x && until ! pgrep -f "fxab/run.sh" >/dev/null; do sleep 20; done',
]
ALLOW = [
    "tools/agent/waitfor --timeout 30m --ok 'test -e x' --fail never",
    "for f in *.log; do grep -c FAIL $f; done",
    "while read -r l; do echo $l; done < file",
    "sleep 1 && ls",
    "bazel test //...",
    'for p in 1 2; do [ "$(cat /proc/$p/comm)" = sleep ] && echo $p; done',
    "while read -r l; do echo sleeping on $l; done < f",
    "for i in 1 2 3; do curl -sf u && break; sleep 5; done  # waitfor-exempt: bounded retry of a flaky fetch",
]


class HookTest(unittest.TestCase):
    def test_blocks_polling_loops(self):
        for c in BLOCK:
            with self.subTest(c=c):
                self.assertEqual(run(c), 2)

    def test_allows_other_commands(self):
        for c in ALLOW:
            with self.subTest(c=c):
                self.assertEqual(run(c), 0)

    def test_monitor_tool_too(self):
        self.assertEqual(run("until test -e x; do sleep 2; done", tool="Monitor"), 2)

    def test_malformed_input_allows(self):
        p = subprocess.run([sys.executable, HOOK], input="not json", capture_output=True, text=True)
        self.assertEqual(p.returncode, 0)


if __name__ == "__main__":
    unittest.main()
