"""full_run_gate.py: the scheduled full run leaves out what another full run of the same commit
tests, and only that."""

import datetime as dt

import full_run_gate as g
import pytest
import select_core as sc

SHA, OTHER = "a" * 40, "b" * 40
T0 = dt.datetime(2026, 12, 29, 10, 0, tzinfo=dt.timezone.utc)
A, B, Q, S = (f"//pi/hitl/harness:{n}" for n in ("a", "b", "quarantined", "secret"))


def selection(kept=(A, B), left_out=((Q, "quarantine"), (S, "scheduled-only"))):
    tests = {t: {"lane": "pool", "kept": True, "why": []} for t in kept}
    for t, stage in left_out:
        tests[t] = {"lane": "pool", "kept": False, "why": [{"stage": stage, "why": ""}]}
    tests["lane:ios"] = {"lane": "ios", "kept": False, "why": [{"stage": "override", "why": ""}]}
    return {"tests": tests}


FULL = selection()
PARTIAL = selection(kept=(A,), left_out=((B, "bazel"), (Q, "quarantine")))


class Hub:
    """GitHub as the gate sees it: runs by id, each with the states its job goes through."""

    def __init__(self, *runs, fail=None):
        self.runs, self.now, self.fail, self.slept = runs, T0, fail, 0

    def api(self, path):
        if self.fail:
            raise self.fail
        if "/jobs" not in path:
            assert f"head_sha={SHA}" in path and "branch=main" in path
            return {"workflow_runs": [r["run"] for r in self.runs]}
        r = next(r for r in self.runs if f"/runs/{r['run']['id']}/" in path)
        state = r["states"].pop(0) if len(r["states"]) > 1 else r["states"][0]
        job = {"name": "hitl_tests", "status": "completed", "conclusion": state}
        if state == "running":
            job.update(status="in_progress", conclusion=None)
        job["completed_at"] = r["done"] and r["done"].strftime("%Y-%m-%dT%H:%M:%SZ")
        return {"jobs": [{"name": "Merge-train gate"}, job]}

    def selection(self, run):
        return next(r["sel"] for r in self.runs if r["run"]["id"] == run)

    def sleep(self, s):
        self.slept += 1
        self.now += dt.timedelta(seconds=s)

    def decide(self):
        return g.decide(SHA, "o/r", 1, self.api, self.selection, lambda: self.now, self.sleep)


def run(*states, id=7, event="push", sha=SHA, sel=FULL, done=T0 - dt.timedelta(hours=1)):
    url = f"https://github.com/o/r/actions/runs/{id}"
    return {
        "run": {"id": id, "event": event, "head_sha": sha, "html_url": url},
        "states": list(states),
        "sel": sel,
        "done": done,
    }


@pytest.mark.parametrize("event", ["push", "workflow_dispatch"])
def test_a_full_run_that_passed_lately_covers_the_commit(event):
    covered, why = Hub(run("success", event=event)).decide()
    assert covered == 7 and "actions/runs/7 passed" in why


@pytest.mark.parametrize(
    "other",
    [
        run("failure"),
        run("cancelled"),
        run("timed_out"),
        run("skipped"),
        run("success", sel=PARTIAL),
        run("running", sel=PARTIAL),
        run("success", sel=None),  # no selection uploaded: unknown
        run("success", done=T0 - dt.timedelta(hours=6, minutes=1)),
        run("success", sha=OTHER),
        run("success", event="pull_request"),
        run("success", id=1),  # this very run
    ],
    ids="failed cancelled timed-out skipped partial partial-running no-selection old "
    "other-commit pull-request itself".split(),
)
def test_a_run_that_does_not_count_lets_the_full_run_go_ahead(other):
    hub = Hub(other)
    covered, why = hub.decide()
    assert covered is None and why.startswith("Full run") and hub.slept == 0


def test_a_running_full_run_is_waited_for_until_it_passes():
    hub = Hub(run("running", "running", "success"))
    assert hub.decide()[0] == 7 and hub.slept == 2


@pytest.mark.parametrize("end", ["failure", "cancelled"])
def test_a_running_full_run_that_does_not_pass_covers_nothing(end):
    hub = Hub(run("running", end))
    covered, why = hub.decide()
    assert covered is None and "did not pass" in why and hub.slept == 1


def test_a_run_still_going_after_the_wait_counts():
    hub = Hub(run("running"))
    covered, why = hub.decide()
    assert covered == 7 and "being tested" in why
    assert hub.now - T0 == dt.timedelta(hours=g.WAIT_H)


def test_a_passed_run_beats_a_running_one():
    assert Hub(run("running", id=8), run("success")).decide()[0] == 7


@pytest.mark.parametrize("hub", [Hub(fail=RuntimeError("API down")), Hub(run("success", sel={}))])
def test_a_check_that_fails_lets_the_full_run_go_ahead(hub):
    covered, why = hub.decide()
    assert covered is None and "could not check" in why


def test_a_covered_run_still_does_what_only_a_scheduled_run_does():
    pool = [A, B, Q, S]
    left = sc.skip_covered(sc.select(pool, None, None, force_all="scheduled"), FULL, "URL")
    assert sorted(left.pool) == [Q, S]
    assert "URL" in left.tests[A]["why"][0]["why"]
    # A test the other run did not know stays in.
    more = sc.skip_covered(sc.select(pool + ["//x:new"], None, None, force_all="s"), FULL, "URL")
    assert "//x:new" in more.pool
