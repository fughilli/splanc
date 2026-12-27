"""The simulator lane's alarm (pi/hitl/ci/sim_trend.py): one issue when many tests start to
fail from one main run to the next, closed again when they pass."""

import json
import os

import sim_trend


def _rows(fail=(), n=20):
    names = [f"t{i}" for i in range(n)]
    rows = [{"label": f"//a:{x}", "sim": "FAIL" if x in fail else "PASS"} for x in names]
    return rows + [{"label": "//a:rig_only", "sim": "NOT_RUN", "mark": "not-run"}]


class Gh:
    """The `gh` calls, answered from the runs and issues given."""

    def __init__(self, runs, issues=()):
        self.runs, self.issues, self.did = runs, list(issues), []

    def __call__(self, *a):
        if a[:2] == ("run", "list"):
            return json.dumps([{"databaseId": i, "headSha": "a" * 40} for i in self.runs])
        if a[:2] == ("run", "download"):
            if self.runs[int(a[2])] is None:
                raise RuntimeError("no artifact")
            with open(os.path.join(a[a.index("-D") + 1], "hitl-sim-compare.json"), "w") as f:
                json.dump(self.runs[int(a[2])], f)
            return ""
        if a[:2] == ("issue", "list"):
            return json.dumps(self.issues)
        self.did.append(a)
        return ""


def _run(tmp_path, gh, now, run="100"):
    f = tmp_path / "now.json"
    f.write_text(json.dumps(now))
    assert sim_trend.main(["--now", str(f), "--run", run, "--sha", "b" * 40], gh=gh) == 0
    return [d for d in gh.did if d[0] == "issue"]


def test_a_sharp_drop_opens_one_issue_naming_the_tests(tmp_path):
    bad = [f"t{i}" for i in range(6)]
    # 100 is this run, 99 has no comparison left: 98 is the one before
    gh = Gh({100: _rows(bad), 99: None, 98: _rows(["t0"])})
    ((_, verb, *rest),) = _run(tmp_path, gh, _rows(bad))
    body = rest[rest.index("-b") + 1]
    assert verb == "create" and "5 of the 20 tests" in body and "runs/98" in body
    assert "- `t1`" in body and "- `t0`" not in body  # t0 failed before too
    # while it is open there is no second one, and it closes when they pass again
    issues = [{"number": 7, "body": body}]
    assert _run(tmp_path, Gh(gh.runs, issues), _rows(bad)) == []
    ((_, verb, n, *_),) = _run(tmp_path, Gh(gh.runs, issues), _rows(["t1"]))
    assert (verb, n) == ("close", "7")


def test_a_shard_without_results_counts_and_ordinary_noise_does_not(tmp_path):
    lost = _rows()
    for r in lost[:10]:
        r["sim"] = "NOT_RUN"
    assert len(_run(tmp_path, Gh({98: _rows()}), lost)) == 1
    assert _run(tmp_path, Gh({98: _rows()}), _rows(["t1", "t2", "t3"])) == []
    assert _run(tmp_path, Gh({}), _rows(["t1", "t2", "t3", "t4", "t5"])) == []  # nothing before
