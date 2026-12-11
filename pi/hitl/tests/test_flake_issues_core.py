"""HITL flake auto-filing (D-647): pi/hitl/ci/flake_issues_core.py + file_flakes.py.

Pinned: one issue per flaky test with a stable title/label/hidden key, a repeat is a
comment on the open issue (found by key even if re-titled; the oldest if duplicated),
a closed issue gets a new one that links it, only main / merge-queue runs file, the
body carries the run, rig, DUT unit, attempts and the serial-log file names
serial_capture really writes, and the workflow wires the step with issues: write.
"""

import json
import re

import file_flakes
import flake_issues_core as fic
import pytest
import serial_capture
from test_hitl_verdict import _repo_file

E2E = "//pi/hitl/harness:e2e_netstack"
FX = "//pi/hitl/harness:fx_bench_netstack"

CTX = fic.RunContext(
    run_url="https://github.com/o/r/actions/runs/42",
    event="merge_group",
    ref="refs/heads/gh-readonly-queue/main/pr-1-abc",
    sha="0123456789abcdef0123",
    serial_logs_url="https://github.com/o/r/actions/runs/42/artifacts/7",
)

REC = {
    "test": E2E,
    "why": "passed after 2 failing attempts (failed, test failure marker)",
    "quarantined": False,
    "failed_attempts": [
        {
            "invocation": 0,
            "attempt": 1,
            "status": "FAILED",
            "why": "failed",
            "rig": "hitl-rig-1",
            "unit": "c6-2ce684",
            "reservation": "7293a07def2bd666",
        },
        {"invocation": 0, "attempt": 2, "status": "TIMEOUT", "why": "test failure marker"},
    ],
    "passed_attempt": 3,
}


def _issue(n, test, state="open", title=None, keyed=True, **kw):
    return dict(
        number=n,
        state=state,
        title=title if title is not None else fic.title_for(test),
        body=(fic.key_for(test) + "\nbody") if keyed else "body",
        **kw,
    )


@pytest.mark.parametrize(
    "event,ref,files",
    [
        ("push", "refs/heads/main", True),
        ("merge_group", "refs/heads/gh-readonly-queue/main/pr-9-x", True),
        ("workflow_dispatch", "refs/heads/main", True),
        ("workflow_dispatch", "refs/heads/some-branch", False),
        ("push", "refs/heads/feature", False),
        ("pull_request", "refs/pull/9/merge", False),
        ("", "", False),
    ],
)
def test_only_main_and_merge_queue_runs_file(event, ref, files):
    ok, why = fic.should_file(event, ref)
    assert ok is files and why


def test_a_new_flake_opens_one_issue_with_a_stable_title_and_key():
    (act,) = fic.plan([REC], [], CTX)
    assert act.kind == "open" and act.issue is None
    assert act.title == f"HITL flaky: {E2E}"
    assert act.body.startswith(f"<!-- hitl-flaky: {E2E} -->\n")
    assert "filed before" not in act.body


def test_the_body_names_the_run_rig_unit_attempts_and_serial_logs():
    body = fic.plan([REC], [], CTX)[0].body
    assert CTX.run_url in body and "merge_group" in body and "0123456789ab" in body
    assert "passed on attempt 3 after 2 failing attempts" in body
    assert "| 0 | 1 | FAILED | failed | hitl-rig-1 | c6-2ce684 | 7293a07def2bd666 |" in body
    # an attempt whose log named no reservation still gets a row
    assert "| 0 | 2 | TIMEOUT | test failure marker | ? | ? | ? |" in body
    assert f"[hitl-serial-logs artifact]({CTX.serial_logs_url})" in body
    assert "`pi_hitl_harness_e2e_netstack--c6-2ce684--7293a07def2bd666--*`" in body


def test_the_serial_log_prefix_matches_the_files_the_harness_writes():
    real = serial_capture.log_filename(E2E, "c6-2ce684", "7293a07def2bd666", "dut0.log")
    assert real.startswith(fic.serial_log_prefix(E2E, "c6-2ce684", "7293a07def2bd666"))
    assert real == fic.serial_log_prefix(E2E, "c6-2ce684", "7293a07def2bd666") + "dut0.log"


def test_without_an_artifact_url_it_names_the_artifact():
    ctx = fic.RunContext("u", "push", "refs/heads/main", "abc")
    rec = dict(REC, failed_attempts=[{"attempt": 1, "status": "FAILED", "why": "failed"}])
    body = fic.plan([rec], [], ctx)[0].body
    assert "the run's `hitl-serial-logs` artifact" in body
    assert "files `pi_hitl_harness_e2e_netstack--*`" in body


def test_a_repeat_comments_on_the_open_issue_instead_of_opening_another():
    acts = fic.plan([REC], [_issue(17, E2E), _issue(18, FX)], CTX)
    assert [(a.kind, a.issue) for a in acts] == [("comment", 17)]
    assert acts[0].body.startswith("Flaked again.")
    assert "hitl-rig-1" in acts[0].body and CTX.run_url in acts[0].body


def test_a_retitled_issue_is_still_found_by_its_key():
    acts = fic.plan([REC], [_issue(5, E2E, title="e2e flakes on rig-1 (investigating)")], CTX)
    assert [(a.kind, a.issue) for a in acts] == [("comment", 5)]


def test_an_issue_filed_by_hand_with_the_title_is_reused():
    acts = fic.plan([REC], [_issue(6, E2E, keyed=False)], CTX)
    assert [(a.kind, a.issue) for a in acts] == [("comment", 6)]


def test_duplicates_go_to_the_oldest_open_issue():
    acts = fic.plan([REC], [_issue(30, E2E), _issue(12, E2E), _issue(20, E2E)], CTX)
    assert acts[0].issue == 12


def test_a_closed_issue_gets_a_new_one_that_links_the_latest_closed():
    acts = fic.plan([REC], [_issue(3, E2E, "closed"), _issue(9, E2E, "closed")], CTX)
    assert acts[0].kind == "open"
    assert "filed before as #9 (closed)" in acts[0].body


def test_pull_requests_and_unrelated_issues_are_ignored():
    issues = [
        _issue(1, E2E, pull_request={"url": "x"}),
        {"number": 2, "state": "open", "title": "something else", "body": None},
    ]
    assert [a.kind for a in fic.plan([REC], issues, CTX)] == ["open"]


def test_one_action_per_test_and_other_tests_are_independent():
    fx = dict(REC, test=FX, quarantined=True)
    acts = fic.plan([REC, REC, fx], [_issue(4, FX)], CTX)
    assert [(a.kind, a.test, a.issue) for a in acts] == [("open", E2E, None), ("comment", FX, 4)]
    assert "(quarantined)" in acts[1].body


def test_table_cells_are_escaped():
    rec = dict(REC, failed_attempts=[{"attempt": 1, "status": "FAILED", "why": "a|b\nc"}])
    assert "| a\\|b c |" in fic.plan([rec], [], CTX)[0].body


def test_run_context_from_env_links_the_attempt():
    env = {
        "GITHUB_SERVER_URL": "https://github.com",
        "GITHUB_REPOSITORY": "o/r",
        "GITHUB_RUN_ID": "42",
        "GITHUB_RUN_ATTEMPT": "2",
        "GITHUB_EVENT_NAME": "push",
        "GITHUB_REF": "refs/heads/main",
        "GITHUB_SHA": "abc",
        "HITL_SERIAL_LOGS_URL": "https://x/a/7",
    }
    ctx = file_flakes.context_from_env(env)
    assert ctx.run_url == "https://github.com/o/r/actions/runs/42/attempts/2"
    assert (ctx.event, ctx.ref, ctx.sha, ctx.serial_logs_url) == (
        "push",
        "refs/heads/main",
        "abc",
        "https://x/a/7",
    )
    del env["GITHUB_RUN_ATTEMPT"]
    assert file_flakes.context_from_env(env).run_url.endswith("/runs/42")


def test_a_pr_run_files_nothing(tmp_path, monkeypatch, capsys):
    f = tmp_path / "flakes.json"
    f.write_text(json.dumps([REC]))
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("GITHUB_REF", "refs/pull/9/merge")

    def boom(*a, **k):
        raise AssertionError("must not call the API")

    monkeypatch.setattr(file_flakes.GitHub, "call", boom)
    assert file_flakes.main(["--flakes", str(f)]) == 0
    assert "not filing" in capsys.readouterr().out


def test_no_flakes_file_or_no_flakes_is_a_no_op(tmp_path):
    assert file_flakes.main(["--flakes", str(tmp_path / "missing.json")]) == 0
    (tmp_path / "e.json").write_text("[]")
    assert file_flakes.main(["--flakes", str(tmp_path / "e.json")]) == 0


def test_main_opens_and_comments_through_the_api(tmp_path, monkeypatch):
    f = tmp_path / "flakes.json"
    f.write_text(json.dumps([REC, dict(REC, test=FX)]))
    for k, v in {
        "GITHUB_EVENT_NAME": "push",
        "GITHUB_REF": "refs/heads/main",
        "GITHUB_TOKEN": "t",
        "GITHUB_REPOSITORY": "o/r",
    }.items():
        monkeypatch.setenv(k, v)
    calls = []

    def call(self, method, path, data=None):
        calls.append((method, path.split("?")[0], data))
        if path.startswith("/issues?"):
            return [_issue(8, FX)]
        if method == "POST" and path == "/issues":
            return {"number": 99}
        return {}

    monkeypatch.setattr(file_flakes.GitHub, "call", call)
    assert file_flakes.main(["--flakes", str(f)]) == 0
    posts = [(m, p, d) for m, p, d in calls if m == "POST"]
    assert [(m, p) for m, p, _ in posts] == [("POST", "/issues"), ("POST", "/issues/8/comments")]
    assert posts[0][2]["labels"] == ["hitl-flaky"] and posts[0][2]["title"] == fic.title_for(E2E)


def test_workflow_files_flakes_with_issues_write():
    text = _repo_file(".github/workflows/hitl.yaml").read_text()
    job = text[text.index("  hitl_tests:") :]
    assert re.search(r"\n    permissions:\n(?:      .*\n)*      issues: write\n", job)
    step = job[job.index("- name: File HITL flakes") :]
    assert "pi/hitl/ci/file_flakes.py --flakes" in step[:2000]
    assert "steps.serial_logs.outputs.artifact-url" in step[:2000]
    assert job.index("id: serial_logs") < job.index("- name: File HITL flakes")
