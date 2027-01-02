"""train_gate.py: main's post-merge HITL suite is skipped only when a train tested that tree."""

import re

import pytest
import train_gate as g

REPO = "o/r"
SHA = "a" * 40
DATA = "pi/hitl/observability/fxbench/data/history.json"


def pr(n, ref="mergetrain/1225-1", repo=REPO, base=None, labels=("hitl",)):
    body = f"HITL tests are selected against:\nBase-commit: {base}\n" if base else "Merge train"
    return {
        "number": n,
        "body": body,
        "labels": [{"name": x} for x in labels],
        "head": {"sha": f"{n:040d}", "ref": ref, "repo": {"full_name": repo}},
    }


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

    # git: `changed` maps a train number to the files its tree differs from main's in, or
    # (train number, other commit) for another commit; main holds the commits already landed.
    main: tuple = ()

    def fetch(self, t):
        return True

    def changed_files(self, a, b):
        key = int(a) if b == SHA else (int(a), b)
        return self.give(self.changed.get(key, ["other/tree"]) if b != SHA else self.changed[key])

    def landed(self, commit):
        return commit in self.main

    def before(self, commit, n):
        assert commit == SHA
        return self.give(self.back)[:n]

    back: list = (
        []
    )  # main's commits before SHA, newest first; `changed` says which train is on each

    def run(self):
        return self.decide()[:2]

    def base(self):
        """What the run's tests are selected against (None: every test runs)."""
        run, why, base = self.decide()
        assert run, why
        return base

    def decide(self):
        world = self

        class Git:
            fetch = staticmethod(world.fetch)
            changed = staticmethod(world.changed_files)
            landed = staticmethod(world.landed)
            before = staticmethod(world.before)

        return g.decide(SHA, REPO, self.api, Git)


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


def tip(n):
    return f"{n:040d}"


def chain(passed, landed=()):
    """Train 9 (main's tree) built on 8, built on 7, built on main commit c0, which train 6 landed."""
    c0 = "c" * 40
    pulls = [pr(9, base=tip(8)), pr(8, base=tip(7)), pr(7, base=c0), pr(6)]
    w = World(
        pulls,
        {n: [check()] if n in passed else [check("failure")] for n in (9, 8, 7, 6)},
        {9: [], 8: ["a"], 7: ["a"], 6: ["a"], (8, tip(8)): [], (7, tip(7)): [], (6, c0): [DATA]},
    )
    w.main = (c0, *landed)
    return w


def test_a_train_vouches_through_the_trains_it_was_built_on():
    run, why = chain({9, 8, 7, 6}).run()
    assert not run
    assert "on top of 0000000000, which is covered too" in why


@pytest.mark.parametrize("missing", [9, 8, 7, 6])
def test_one_train_below_that_never_passed_breaks_the_chain(missing):
    assert chain({9, 8, 7, 6} - {missing}).run()[0]


def test_the_chain_is_followed_past_a_base_that_landed():
    assert not chain({9, 8, 7, 6}, landed=[tip(8), tip(7)]).run()[0]
    # 7 is known not to have passed, so 8 and 9, built on it, cover nothing below them.
    assert chain({9, 8, 6}, landed=[tip(8), tip(7)]).run()[0]


def test_where_the_list_of_trains_ends_the_chain_must_be_on_main():
    w = World(
        [pr(9, base=tip(8)), pr(8, base=tip(7))],  # 7 is too old to be listed
        {9: [check()], 8: [check()]},
        {9: [], 8: ["a"], (8, tip(8)): []},
    )
    run, why = w.run()
    assert run
    assert "#8 (mergetrain/1225-1) was built on 0000000000, which no train covers" in why
    w.main = (tip(7),)
    assert not w.run()[0]


def test_a_landed_base_that_no_train_tested_covers_nothing():
    # e.g. a nohitl merge: its own run on main may have been superseded by this push.
    w = World([pr(9, base="d" * 40)], {9: [check()]}, {9: []})
    w.main = ("d" * 40,)
    run, why = w.run()
    assert run
    assert "built on dddddddddd, which no train covers" in why


def test_a_base_nobody_knows_or_a_loop_covers_nothing():
    assert World([pr(9, base="d" * 40)], {9: [check()]}, {9: []}).run()[0]
    assert World([pr(9, base=tip(9))], {9: [check()]}, {9: []}).run()[0]
    loop = World(
        [pr(9, base=tip(8)), pr(8, base=tip(9))],
        {9: [check()], 8: [check()]},
        {9: [], 8: ["a"], (8, tip(8)): [], (9, tip(9)): []},
    )
    assert loop.run()[0]


def over(says, passed={9, 7, 6, 5}, extra_differs=()):
    """The chain 9 on 8 on 7 on 6, where 8's own run is red and 9's body says `says`. 5 is an
    extra run on 9's tree."""
    w = chain(passed)
    w.pulls[0]["body"] += says
    w.pulls = [*w.pulls, pr(5)]
    if 5 in passed:
        w.checks[5] = [check()]
    w.changed.update({5: ["a"], (5, tip(9)): list(extra_differs)})
    return w


def test_a_train_that_landed_a_red_one_on_its_own_run_covers_it():
    assert over("").run()[0]
    assert not over("Covers: #8\n").run()[0]
    assert not over("Covers: #8\nExtra-run: #5\n").run()[0]
    assert not over("Covers: #8\nExtra-run: #5\n", extra_differs=[DATA]).run()[0]


def test_covering_excuses_only_the_named_trains():
    assert over("Covers: #7\n").run()[0]
    assert over("Covers: #8\n", {9, 6, 5}).run()[0]  # 7 is red too
    assert not over("Covers: #7, #8\n", {9, 6, 5}).run()[0]
    assert over("Covers: #8\n", {7, 6, 5}).run()[0]  # the covering train itself never passed


def test_the_extra_run_must_have_passed_on_the_same_tree():
    says = "Covers: #8\nExtra-run: #5\n"
    run, why = over(says, {9, 7, 6}).run()
    assert run and "names #5, which did not pass on its tree" in why
    assert over(says, extra_differs=["firmware/x.cpp"]).run()[0]
    assert over("Covers: #8\nExtra-run: #4\n").run()[0]  # not among the trains


def test_an_error_below_runs_the_suite():
    w = chain({9, 8, 7, 6})
    w.checks[7] = RuntimeError("HTTP 502")
    run, why = w.run()
    assert run
    assert "HTTP 502" in why


def after_nohitl(checks=None, **kw):
    """Main: SHA landed by nohitl train 8, before it c1 (also nohitl) and c2, which train 7 tested."""
    c1, c2 = "1" * 40, "2" * 40
    w = World(
        [pr(8, labels=()), pr(7)],
        {7: [check()]} if checks is None else checks,
        {8: [], 7: ["docs/a.md"], (7, c2): [DATA]},
        **kw,
    )
    w.back = [c1, c2, "3" * 40]
    return w, c2


def test_after_a_nohitl_train_only_what_no_train_tested_is_selected():
    w, c2 = after_nohitl()
    assert w.base() == c2  # past c1, which no train tested either
    assert f"anything since {c2} can affect" in w.run()[1]


@pytest.mark.parametrize("result", ["failure", "cancelled", "skipped"])
def test_a_commit_whose_train_did_not_pass_is_no_base(result):
    w, _ = after_nohitl({7: [check(result)]})
    assert w.base() is None
    assert "Running every test" in w.run()[1]


def test_without_a_tested_commit_on_main_every_test_runs():
    w, _ = after_nohitl()
    w.back = ["1" * 40, "3" * 40]
    assert w.base() is None


def test_an_error_while_looking_back_runs_every_test():
    w, _ = after_nohitl()
    w.back = RuntimeError("shallow")
    assert w.base() is None
    assert "shallow" in w.run()[1]
    w, c2 = after_nohitl()
    w.changed[7, c2] = RuntimeError("gone")
    assert w.base() is None


def test_a_skipped_run_names_no_base():
    assert World([pr(7)], {7: [check()]}, {7: []}).decide()[2] is None


def test_a_gate_that_cannot_start_runs_the_suite(monkeypatch, tmp_path):
    out = tmp_path / "out"
    env = dict(SHA=SHA, REPO=REPO, GITHUB_OUTPUT=out, GITHUB_STEP_SUMMARY=tmp_path / "s")
    for k, v in env.items():
        monkeypatch.setenv(k, str(v))

    def boom(sha):
        raise RuntimeError("git fetch: no")

    monkeypatch.setattr(g, "Git", boom)
    assert g.main() == 0
    assert out.read_text() == "run=true\nbase=\n"


def test_main_writes_the_decision(monkeypatch, tmp_path):
    out, summary = tmp_path / "out", tmp_path / "summary"
    for k, v in dict(SHA=SHA, REPO=REPO, GITHUB_OUTPUT=out, GITHUB_STEP_SUMMARY=summary).items():
        monkeypatch.setenv(k, str(v))
    monkeypatch.setattr(g, "Git", lambda sha: None)
    for run, base, text in (
        (True, "abc", "run=true\nbase=abc\n"),
        (False, None, "run=true\nbase=abc\nrun=false\nbase=\n"),
    ):
        monkeypatch.setattr(g, "decide", lambda *a, got=(run, "why", base): got)
        assert g.main() == 0
        assert out.read_text() == text
    assert "why" in summary.read_text()


# Main's last trains before 767501c0 (12-26 04:15Z), oldest first: PR, its tree, the tree it was
# built on, whether it ran HITL. The bases are the runner's own commits: none of their shas is on
# main, all of their trees are. The gate walked the whole way back and fell off the end of its
# list (#1689, which landed d788e2db, was 34th of the 30 it reads), so it ran a suite of 60-110
# minutes that every one of these trains had already passed.
D788, CHAIN = "t1689", [
    1720,
    1721,
    1722,
    1723,
    1724,
    1727,
    1729,
    1730,
    1732,
    1734,
    1735,
    1736,
    1738,
    1739,
]
NOHITL = {1723, 1724}


class TreeGit:
    """git by tree: every commit named here is its own sha for the tree it holds."""

    def __init__(self, tree_of, main_trees):
        self.tree_of, self.main_trees = tree_of, main_trees

    def fetch(self, t):
        pass

    def changed(self, a, b):
        return [] if self.tree_of[a] == self.tree_of[b] else ["some/file"]

    def landed(self, commit):
        return self.tree_of[commit] in self.main_trees

    def before(self, commit, n):
        return []


def december_26(failed=(), unlanded=()):
    tree_of, pulls, last = {SHA: f"t{CHAIN[-1]}"}, [], D788
    for n in CHAIN:
        base = f"{n:x}".rjust(40, "b")  # a commit of the runner's own
        tree_of[base], tree_of[tip(n)] = last, f"t{n}"
        hitl = n not in NOHITL
        pulls.append(pr(n, base=base if hitl else None, labels=("hitl",) if hitl else ()))
        if hitl:  # the next train's base stays behind a nohitl one
            last = f"t{n}"
    main_trees = {D788, *(f"t{n}" for n in CHAIN)} - {f"t{n}" for n in unlanded}

    def api(path):
        if "/pulls?" in path:
            return pulls[::-1]
        if m := re.search(r"/commits/(\w+)/check-runs", path):
            n = int(m[1])
            result = "skipped" if n in NOHITL else "failure" if n in failed else "success"
            return {"check_runs": [check(result)]}
        return {"sha": SHA, "commit": {"message": "m"}}

    return g.decide(SHA, REPO, api, TreeGit(tree_of, main_trees))[:2]


def test_replay_main_at_767501c0_is_covered_by_its_trains():
    run, why = december_26()
    assert not run, why
    assert "#1739" in why


@pytest.mark.parametrize("n", [1721, 1722])
def test_replay_a_train_in_the_middle_that_failed_still_runs_the_suite(n):
    run, why = december_26(failed=[n])
    assert run
    assert f"#{n} (mergetrain/1225-1) has no passing hitl_tests" in why


def test_replay_a_first_base_that_main_never_had_still_runs_the_suite():
    run, why = december_26(unlanded=[1689])
    assert run
    assert "#1720" in why
