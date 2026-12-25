"""train_gate.py: main's post-merge HITL suite is skipped only when a train tested that tree."""

import re

import pytest
import train_gate as g

REPO = "o/r"
SHA = "a" * 40
DATA = "pi/hitl/observability/fxbench/data/history.json"


def pr(n, ref="mergetrain/1225-1", repo=REPO):
    return {"number": n, "head": {"sha": f"{n:040d}", "ref": ref, "repo": {"full_name": repo}}}


def check(conclusion="success", status="completed", id=1, name="hitl_tests"):
    return {"id": id, "name": name, "status": status, "conclusion": conclusion}


class World:
    """GitHub and git as the gate sees them. An Exception as a value is raised."""

    def __init__(self, pulls=(), checks=None, changed=None, head=SHA, message="m", compare="ahead"):
        self.pulls, self.checks, self.changed = pulls, checks or {}, changed or {}
        self.head, self.message, self.compare = head, message, compare

    @staticmethod
    def give(v):
        if isinstance(v, Exception):
            raise v
        return v

    def api(self, path):
        if "/pulls?" in path:
            return self.give(self.pulls)
        if m := re.search(r"/commits/(\w+)/check-runs", path):
            return {"check_runs": self.give(self.checks.get(int(m[1]), []))}
        if path.endswith("/commits/main"):
            return self.give(
                self.head
                if isinstance(self.head, Exception)
                else {"sha": self.head, "commit": {"message": self.message}}
            )
        if "/compare/" in path:
            return {"status": self.compare}
        raise AssertionError(path)

    def run(self):
        return g.decide(SHA, REPO, self.api, lambda t: self.give(self.changed[t["number"]]))


def test_skips_when_a_train_passed_on_this_tree():
    run, why = World([pr(7)], {7: [check()]}, {7: []}).run()
    assert not run
    assert "#7 (mergetrain/1225-1)" in why


def test_skips_when_only_the_bots_data_refresh_differs():
    run, why = World([pr(7)], {7: [check()]}, {7: [DATA]}).run()
    assert not run
    assert "1 bot data file" in why


@pytest.mark.parametrize(
    "changed", [["firmware/x.cpp"], [DATA, "web/a.ts"], ["pi/hitl/observability/fxbench/ingest.py"]]
)
def test_any_other_difference_runs(changed):
    assert World([pr(7)], {7: [check()]}, {7: changed}).run()[0]


@pytest.mark.parametrize(
    "checks",
    [
        [],  # nohitl train: no suite ran
        [check("skipped")],
        [check("failure")],
        [check("cancelled")],
        [check("timed_out")],
        [check(None, "in_progress")],
        [check("success", id=1), check("failure", id=2)],
        [check("success", id=1), check(None, "queued", id=2)],
        [check("success", id=1), check("cancelled", id=2)],
        [check(name="hitl_tests_other")],
    ],
)
def test_a_train_whose_newest_suite_did_not_pass_runs(checks):
    assert World([pr(7)], {7: checks}, {7: []}).run()[0]


def test_a_rerun_that_passed_and_the_skipped_label_runs_count_as_passed():
    checks = [check("failure", id=1), check("success", id=2), check("skipped", id=3)]
    assert not World([pr(7)], {7: checks}, {7: []}).run()[0]


def test_only_this_repos_train_prs_count():
    pulls = [pr(7, repo="evil/r"), pr(8, ref="feature/mergetrain/x"), {"number": 9, "head": None}]
    pulls.append({"number": 10, "head": {"sha": "x", "ref": "mergetrain/1", "repo": None}})
    ok = {n: [check()] for n in (7, 8)}
    run, why = World(pulls, ok, {7: [], 8: []}).run()
    assert run
    assert "0 compared" in why


def test_the_matching_train_is_found_among_others():
    w = World([pr(9), pr(8), pr(7)], {9: [check()], 7: [check()]}, {9: ["a"], 8: ["b"], 7: []})
    assert not w.run()[0]


def test_every_error_runs_the_suite_and_says_so():
    boom = RuntimeError("HTTP 403")
    for w in (
        World(boom),
        World([pr(7)], {7: boom}, {7: []}),
        World([pr(7)], {7: [check()]}, {7: boom}),
        World(head=boom),
    ):
        run, why = w.run()
        assert run
        assert "HTTP 403" in why


def test_an_error_on_one_train_does_not_hide_the_one_that_matches():
    w = World([pr(8), pr(7)], {7: [check()]}, {8: RuntimeError("gone"), 7: []})
    assert not w.run()[0]


def test_main_moved_on_skips_only_if_that_push_runs_the_gate():
    assert not World(head="b" * 40).run()[0]
    assert World(head="b" * 40, message="refresh data [skip ci]").run()[0]
    assert World(head="b" * 40, compare="diverged").run()[0]
    assert World().run()[0]  # still the head


def test_main_writes_the_decision(monkeypatch, tmp_path):
    out, summary = tmp_path / "out", tmp_path / "summary"
    for k, v in dict(SHA=SHA, REPO=REPO, GITHUB_OUTPUT=out, GITHUB_STEP_SUMMARY=summary).items():
        monkeypatch.setenv(k, str(v))
    for run, text in ((True, "run=true\n"), (False, "run=true\nrun=false\n")):
        monkeypatch.setattr(g, "decide", lambda *a, run=run: (run, "why"))
        assert g.main() == 0
        assert out.read_text() == text
    assert "why" in summary.read_text()
