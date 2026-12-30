"""The standing audit of requirement limits (pi/hitl/observability/metrics/limit_audit.py).

Pinned: every place a watched limit is written agrees; a limit is proposed only on enough
clean runs and with room for noise; a proposal never loosens a limit.
"""

import os
import re
import shutil
from datetime import datetime, timedelta, timezone

import limit_audit as la
import pytest

NOW = datetime(2026, 12, 26, tzinfo=timezone.utc)
LIMIT = {"id": "x", "requirement": "PR-1", "what": "w", "series": ["g.m"], "step": 1, "edits": []}


def runs(values, limit=45.0, days=30, cmp="<=", **kw):
    """One value per run, spread evenly over the last `days` days, on five boards."""
    out = []
    for i, v in enumerate(values):
        t = NOW - timedelta(days=days * (1 - i / len(values)))
        ok = v <= limit if cmp == "<=" else v >= limit
        out.append(
            {"gate": "g", "metric": "m", "unit": "s", "value": v, "limit": limit, "cmp": cmp}
            | {"ok": ok, "run_id": i, "dut": f"c6-{i % 5}", "lane": "main", "branch": "main"}
            | {"time": t.strftime("%Y-%m-%dT%H:%M:%SZ")}
            | kw
        )
    return out


def state(rows, **kw):
    return la.audit(rows, LIMIT | kw, NOW)


def test_every_place_a_limit_is_written_agrees():
    limits = la.load_limits()
    assert len({x["id"] for x in limits}) == len(limits)
    for x in limits:
        got = {
            e["file"]: float(la.written(x, e)[1][1].replace("_", "")) / e.get("scale", 1)
            for e in x["edits"]
        }
        assert len({round(v, 9) for v in got.values()}) <= 1, (x["id"], got)


def test_ready_only_with_twice_the_worst_and_a_real_gain():
    s = state(runs([5.0] * 119 + [8.2]))
    assert (s["status"], s["proposed"], s["worst"]) == ("ready", 17, 8.2)
    s = state(runs([5.0] * 119 + [19.0]))  # 38 would be under 20% tighter
    assert (s["status"], s["proposed"]) == ("tight enough", None)


def test_an_outlier_older_than_the_window_still_counts():
    old = [r | {"run_id": -1} for r in runs([20.0], days=60)]
    assert state(old + runs([5.0] * 120))["proposed"] == 25  # not 10


@pytest.mark.parametrize(
    ("rows", "status", "why"),
    [
        (runs([5.0] * 99), "collecting", "only 99 runs"),
        (runs([5.0] * 120, days=10), "collecting", "days"),
        (runs([5.0] * 120, dut="c6-1"), "collecting", "only 1 boards"),
        (runs([5.0] * 119 + [46.0]), "failing", "1 of 120 runs failed it"),
        (runs([0.0] * 120, limit=0.0), "at its best", "nothing left"),
        (runs([5.0] * 60, days=15) + runs([5.0] * 60, limit=60.0), "collecting", "it changed"),
        (runs([5.0] * 120, lane="pr", branch="agent/x"), "no data", "no value"),
    ],
)
def test_not_proposed_without_enough_clean_evidence(rows, status, why):
    s = state(rows)
    assert (s["status"], s.get("proposed")) == (status, None) and why in s["why"]


def test_a_share_leaves_room_for_chance_and_for_twice_the_worst_run():
    share = {"per_run": 24, "step": 0.01}
    clean = runs([1.0] * 200, limit=0.9, cmp=">=", unit="pct", n=24)
    s = state(clean, **share)
    assert (s["status"], s["proposed"]) == ("ready", 0.95)  # one miss in 24 stays allowed
    clean[7]["value"] = 23 / 24  # two misses in 24 must stay allowed: 91%, no real gain
    assert state(clean, **share)["status"] == "tight enough"


@pytest.fixture
def checkout(tmp_path):
    for x in la.load_limits():
        for e in x["edits"]:
            os.makedirs(tmp_path / os.path.dirname(e["file"]), exist_ok=True)
            shutil.copy(os.path.join(la.REPO, e["file"]), tmp_path / e["file"])
    return tmp_path


def test_a_proposal_is_written_everywhere_and_never_loosens(checkout):
    x = next(x for x in la.load_limits() if x["id"] == "mesh-rejoin")
    la.apply(x, 28, root=str(checkout))
    assert re.search(
        r"^REJOIN_MAX_S = 28\.0 ", (checkout / x["edits"][0]["file"]).read_text(), re.M
    )
    text = " ".join((checkout / "requirements/requirements.yaml").read_text().split())
    assert "shall be back in the mesh within 28 s" in text
    for worse in (28, 45):
        with pytest.raises(ValueError, match="not tighter"):
            la.apply(x, worse, root=str(checkout))


def test_a_share_is_written_as_a_percentage_in_the_requirement(checkout):
    x = next(x for x in la.load_limits() if x["id"] == "mesh-control-confirmed")
    la.apply(x, 0.95, root=str(checkout))
    text = " ".join((checkout / "requirements/requirements.yaml").read_text().split())
    assert "at least 95% of the changes shall be applied and confirmed" in text
    with pytest.raises(ValueError, match="not tighter"):
        la.apply(x, 0.9, root=str(checkout))


def test_report_and_dashboard_assets():
    rows = runs([5.0] * 120)
    md = la.report([state(rows), la.audit([], LIMIT, NOW)])
    assert "1 of 2 limits can be tightened" in md and "| ready | 10 s |" in md
    assert la.margins(rows, LIMIT)[0]["used_pct"] == 11.1
    names = {"hitl-limits.json", "hitl-limits-margin.json", "hitl-limits-failures.json"}
    assert set(la.assets(rows, NOW)) == names


def why(cause, *run_ids):
    return {("x", i): {"limit": "x", "cause": cause, "why": "because"} for i in run_ids}


def test_a_failure_that_was_not_mains_is_shown_but_not_counted():
    rows = runs([5.0] * 119 + [1600.0], lane="pr", branch="mergetrain/1")
    for cause in ("measurement", "rig", "bad PR"):
        s = la.audit(rows, LIMIT, NOW, why(cause, 119))
        assert (s["status"], s["worst"], s["failed"], s["set_aside"]) == ("ready", 5.0, 0, 1)
        assert max(m["used_pct"] for m in la.margins(rows, LIMIT, why(cause, 119))) < 100
        (f,) = la.failed_runs(rows, LIMIT, NOW, why(cause, 119))
        assert (f["run"], f["worst"], f["cause"], f["counts"]) == (119, 1600.0, cause, "no")
        assert f"x: 1 runs, {cause}, set aside. because" in la.report([s], [f])


def test_mains_own_and_unexplained_failures_count():
    rows = runs([5.0] * 119 + [46.0])
    # main's own run carries no PR to blame; an unexplained failure is no excuse either
    for failures in (why("main", 119), why("bad PR", 119), {}):
        s = la.audit(rows, LIMIT, NOW, failures)
        assert (s["status"], s["failed"], s["set_aside"]) == ("failing", 1, 0)
        assert la.failed_runs(rows, LIMIT, NOW, failures)[0]["counts"] == "yes"
    assert la.failed_runs(rows, LIMIT, NOW, {})[0]["cause"] == "not explained"


def test_the_recorded_reasons_name_a_known_limit_and_give_evidence(tmp_path):
    assert {limit for limit, _ in la.load_failures()} <= {x["id"] for x in la.load_limits()}
    bad = tmp_path / "f.toml"
    for entry in ('cause = "flaky"\nwhy = "x"', 'cause = "rig"\nwhy = " "'):
        bad.write_text(f'[[failure]]\nlimit = "x"\nruns = [1]\n{entry}\n')
        with pytest.raises(ValueError, match="needs a why"):
            la.load_failures(str(bad))
