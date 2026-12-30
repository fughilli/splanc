"""The scheduled full run's class while a rig is out (pi/hitl/ci/full_run_class.py)."""

import full_run_class as f
import pytest

MAIN = ("workflow_dispatch", "refs/heads/main")


def _rig(state="ok", cordoned=False, chip="esp32c6"):
    u = {"name": "x-1", "capabilities": [f"chip:{chip}", "wss-app"], "health": {"state": state}}
    return {"cordoned": cordoned, "units": [u]}


@pytest.mark.parametrize(
    "status",
    [None, {}, _rig("suspended"), _rig(cordoned=True), _rig(chip="esp32c3")],
    ids=["no-answer", "no-units", "suspended", "maintenance", "no-c6"],
)
def test_one_run_a_day_is_pr_ci_while_the_rig_serves_no_board(status):
    got = [f.full_run_class("dev", *MAIN, h, status) for h in (4, 10, 16, 22)]
    assert got.count("pr-ci") == 1 and got.count("dev") == 3


def test_it_ends_by_itself_when_the_rig_is_back():
    assert f.full_run_class("dev", *MAIN, f.HOUR_UTC, _rig()) == "dev"
    old_daemon = {"units": [{"capabilities": ["chip:esp32c6"]}]}  # no health field
    assert f.full_run_class("dev", *MAIN, f.HOUR_UTC, old_daemon) == "dev"


@pytest.mark.parametrize(
    "default,event,ref",
    [
        ("dev", "push", "refs/heads/main"),
        ("dev", "workflow_dispatch", "refs/heads/x"),
        ("merge-queue", "pull_request", "refs/pull/1/merge"),
        ("pr-ci", "pull_request", "refs/pull/1/merge"),
    ],
)
def test_no_other_run_changes_class(default, event, ref):
    assert f.full_run_class(default, event, ref, f.HOUR_UTC, None) == default
