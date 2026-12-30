"""Every HITL pool test has the eternal timeout.

The pool lane raises only Bazel's eternal size (--test_timeout=-1,-1,-1,N in
.github/workflows/hitl.yaml), and the wait for a board counts against a test's
timeout, so a pool test of any other size dies while still queued. This parses the
BUILD files that hold pool tests (they parse as Python) and fails on any
`hitl`-tagged test without timeout = "eternal". The BUILD files are test data of
//pi/hitl/tests:hitl_test: under Bazel a missing one FAILS; only a source-checkout
run without it SKIPs.
"""

import ast
import os
import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.requirements("PR-36")


def _repo_file(relpath):
    """Locate a workspace-relative file under Bazel runfiles or in a source checkout."""
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - offline (no runfiles): fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        cand = base / relpath
        if cand.is_file():
            return cand
    return None


# Where the pool tests live (the workflow's `hitl` tag query; every one is under
# the harness, plus the phone lanes). Each file is test data of :hitl_test.
_POOL_BUILD_FILES = ("pi/hitl/harness/BUILD.bazel", "pi/hitl/phone/BUILD.bazel")


def _literal_strings(node):
    """The string literals of a list expression (`[...]`, or `[...] + [...]`)."""
    if isinstance(node, ast.List):
        return [e.value for e in node.elts if isinstance(e, ast.Constant)]
    if isinstance(node, ast.BinOp):
        return _literal_strings(node.left) + _literal_strings(node.right)
    return []


def _pool_tests_without_eternal(build_text):
    """(name, timeout) of each `hitl`-tagged test rule in a BUILD file whose timeout
    is not "eternal". Starlark BUILD files parse as Python."""
    out = []
    for node in ast.walk(ast.parse(build_text)):
        if not isinstance(node, ast.Call):
            continue
        rule = ast.unparse(node.func)
        if not rule.endswith("_test"):
            continue  # only tests are in the pool (the query is tests(//...))
        kw = {k.arg: k.value for k in node.keywords if k.arg}
        if "hitl" not in _literal_strings(kw.get("tags", ast.List(elts=[]))):
            continue
        to = kw.get("timeout")
        to = to.value if isinstance(to, ast.Constant) else None
        if to != "eternal":
            name = kw.get("name")
            out.append((name.value if isinstance(name, ast.Constant) else "?", to))
    return out


def _build_file(rel):
    p = _repo_file(rel)
    if p is None:
        if os.environ.get("TEST_SRCDIR"):
            pytest.fail(f"{rel!r} missing from the test's runfiles (BUILD data)")
        pytest.skip(f"{rel!r} not found in this source checkout")
    return p.read_text()


def test_every_pool_test_has_the_eternal_timeout():
    """The pool lane raises only the eternal size (--test_timeout=-1,-1,-1,N), and
    the wait for a board counts against the test's timeout. A pool test of any
    other size dies at Bazel's default while still queued (board_apply_gate,
    "long" = 900 s, killed_while_queued in train 1224-359); hitl_client's
    HITL_DEADLINE is what bounds the wait."""
    short = {}
    for rel in _POOL_BUILD_FILES:
        for name, to in _pool_tests_without_eternal(_build_file(rel)):
            short[f"{rel}:{name}"] = to or "default (moderate, 300 s)"
    assert not short, f'pool tests without timeout = "eternal": {short}'
    # The hitl_test macro sets it for its whole fan-out.
    macro = _build_file("pi/hitl/harness/hitl_test.bzl")
    assert re.search(
        r'timeout\s*=\s*"eternal"', macro
    ), "hitl_test no longer sets the eternal timeout"


def test_the_timeout_check_sees_a_short_pool_test():
    build = (
        'py_test(name = "a", timeout = "long", tags = ["hitl", "manual"])\n'
        'py_test(name = "b", tags = ["hitl"] + EXTRA)\n'
        'py_test(name = "c", timeout = "eternal", tags = ["hitl"])\n'
        'py_binary(name = "d", tags = ["hitl"])\n'
        'py_test(name = "e", tags = ["hitl_ios"])\n'
    )
    assert _pool_tests_without_eternal(build) == [("a", "long"), ("b", None)]
