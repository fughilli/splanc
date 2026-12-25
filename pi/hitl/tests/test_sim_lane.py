"""The optional simulated-C6 HITL lane (.github/workflows/hitl-sim.yaml, owner D-952).

Pinned: the pyrite backend stays off unless HITL_BACKEND=pyrite (a normal run's
Reservation is the rig one and the shims are never on the import path); the lane skips
without its secret and never gates; the report puts each simulator verdict next to the
real rig's and only calls a difference where both ran.
"""

import os
import re
import sys
from pathlib import Path

import hitl_client
import pytest
import sim_compare


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001
        pass
    for base in Path(__file__).absolute().parents:
        if (base / relpath).is_file():
            return base / relpath
    pytest.skip(f"{relpath} not found")


def test_backend_is_off_by_default():
    assert os.environ.get("HITL_BACKEND") != "pyrite"
    assert hitl_client.Reservation.__module__ == "hitl_client"
    assert "pyrite_backend" not in sys.modules
    assert not any(p.rstrip("/").endswith("shims/python") for p in sys.path)


def test_ci_test_list_parses_to_harness_labels():
    tests = sim_compare.read_tests(_repo_file("pi/hitl/sim/ci_tests.txt").read_text())
    assert tests and len(tests) == len(set(tests))
    assert all(re.fullmatch(r"//pi/hitl/harness:\w+", t) for t in tests)


def test_read_tests_skips_comments_and_blanks():
    assert sim_compare.read_tests("# c\n\n//a:b  # long\n//a:c\n") == ["//a:b", "//a:c"]


def test_compare_calls_a_difference_only_where_both_ran():
    tests = ["//a:pass", "//a:diff", "//a:flaky", "//a:rig_skipped", "//a:sim_missing"]
    sim = {"//a:pass": "PASS", "//a:diff": "FAIL", "//a:flaky": "FLAKY", "//a:rig_skipped": "PASS"}
    rig = {"//a:pass": "PASS", "//a:diff": "PASS", "//a:flaky": "PASS", "//a:sim_missing": "FAIL"}
    rows = {r["label"]: r for r in sim_compare.compare(tests, sim, rig)}
    assert rows["//a:pass"]["agree"] == "yes"
    assert rows["//a:diff"]["agree"] == "NO"
    assert rows["//a:flaky"]["agree"] == "yes"
    assert rows["//a:rig_skipped"] == {
        "label": "//a:rig_skipped",
        "sim": "PASS",
        "rig": "NOT_SELECTED",
        "agree": "",
    }
    assert rows["//a:sim_missing"]["sim"] == "NOT_RUN" and rows["//a:sim_missing"]["agree"] == ""


def test_compare_without_a_rig_run():
    rows = sim_compare.compare(["//a:x"], {"//a:x": "PASS"}, None)
    assert rows == [{"label": "//a:x", "sim": "PASS", "rig": "NO_RUN", "agree": ""}]
    md = sim_compare.markdown(rows)
    assert "1 of 1 pass" in md and "never gates" in md and "| `x` | PASS | NO_RUN |  |" in md


def test_rig_column_names_where_the_verdict_came_from():
    rows = sim_compare.compare(["//a:x"], {"//a:x": "PASS"}, {"//a:x": "FAIL"})
    md = sim_compare.markdown(rows, "https://example.invalid/run/1", "real rig (main @ abc1234)")
    assert (
        "| test | simulator | [real rig (main @ abc1234)](https://example.invalid/run/1) | agree |"
        in md
    )
    assert "| `x` | PASS | FAIL | NO |" in md


def test_workflow_falls_back_to_mains_newest_rig_verdict():
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    assert "-w hitl.yaml -b main -s completed" in wf
    assert 'label="real rig (main @' in wf and "--rig-label" in wf


def test_main_always_exits_zero(tmp_path):
    tests = tmp_path / "t.txt"
    tests.write_text("//a:x\n")
    summary = tmp_path / "s.md"
    assert (
        sim_compare.main(
            [
                "--tests",
                str(tests),
                "--sim",
                str(tmp_path / "missing.json"),
                "--summary",
                str(summary),
            ]
        )
        == 0
    )
    assert "NOT_RUN" in summary.read_text()


def test_workflow_skips_without_the_secret_and_never_gates():
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    # A gate job decides from the secret's presence; the sim job only runs when it is set,
    # so fork PRs (no secrets) and a repo without the secret show a skipped job.
    assert "SIMANTIC_TOKEN: ${{ secrets.SIMANTIC_TOKEN }}" in wf
    assert "needs.gate.outputs.enabled == 'true'" in wf
    assert "continue-on-error: true" in wf
    # The credentials reach the installer by environment only, never a command line.
    assert not re.search(r"run:.*secrets\.", wf)
    assert "pi/hitl/sim/install_sim.sh" in wf
    assert "--test_env=HITL_BACKEND=pyrite" in wf


def test_real_rig_lane_never_selects_the_simulator():
    assert "pyrite" not in _repo_file(".github/workflows/hitl.yaml").read_text()


def test_the_lane_never_crowds_out_gating_runs():
    # On every PR and train it held half of the repo's Actions slots (2026-12-25).
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    on_pr = wf.split("  pull_request:\n", 1)[1].split("  push:\n", 1)[0]
    paths = re.findall(r"- '([^']+)'", on_pr)
    assert paths == ["pi/hitl/sim/**", ".github/workflows/hitl-sim.yaml"]
    assert "max-parallel: 2" in wf
