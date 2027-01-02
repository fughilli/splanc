"""Unit tests for the bridge_update HITL's pure logic (bridge_update_core)."""

from __future__ import annotations

import bridge_update_core as core

OLD, NEW = "/nix/store/aaa-nixos-system", "/nix/store/bbb-nixos-system"


def state(result: str | None, version: str = "0.0.9", at: float = 200.0, pending=None) -> dict:
    last = {"at": at, "result": result, "version": version} if result else None
    return {"v": 1, "pending": pending, "bad": [], "last_result": last}


def test_settled_waits_for_the_trial() -> None:
    assert core.settled(state("staged"), "0.0.9", 100) == ""
    assert core.settled(state("committed", pending={"new": NEW}), "0.0.9", 100) == ""
    assert core.settled(state("committed"), "0.0.9", 100) == "committed"
    assert core.settled(state("rolled_back"), "0.0.9", 100) == "rolled_back"


def test_settled_ignores_older_and_other_results() -> None:
    assert core.settled(state("committed", at=50), "0.0.9", 100) == ""
    assert core.settled(state("committed", version="0.0.8"), "0.0.9", 100) == ""
    assert core.settled(state("failed", version=None), "0.0.9", 100) == "failed"
    assert core.settled({}, "0.0.9", 0) == ""


def test_commit_verdict() -> None:
    before = {"current": OLD}
    after = {
        "reachable": True,
        "agent_active": True,
        "result": "committed",
        "current": NEW,
        "toplevel": NEW,
    }
    assert core.verdict("commit", before, after) == (True, [])
    assert not core.verdict("commit", before, dict(after, current=OLD))[0]
    assert not core.verdict("commit", before, dict(after, agent_active=False))[0]


def test_rollback_verdict() -> None:
    before = {"current": OLD}
    after = {
        "reachable": True,
        "agent_active": True,
        "result": "rolled_back",
        "current": OLD,
        "toplevel": NEW,
        "bad": [NEW],
    }
    assert core.verdict("rollback", before, after) == (True, [])
    assert not core.verdict("rollback", before, dict(after, bad=[]))[0]
    assert not core.verdict("rollback", before, dict(after, result="committed", current=NEW))[0]
    assert not core.verdict("rollback", before, dict(after, reachable=False))[0]
    assert not core.verdict("rollback", before, {})[0]


def test_cut_now_during_the_download() -> None:
    def at(**status) -> bool:
        return core.cut_now("download", {"reachable": True, "status": status}, NEW)

    assert at(state="downloading", bytes_done=5, bytes_total=9)
    assert not at(state="downloading", bytes_done=0, bytes_total=9)
    assert not at(state="downloading", bytes_done=9, bytes_total=9)
    assert not at(state="downloading", bytes_done=0, bytes_total=0)  # nothing to fetch
    assert not at(state="verifying", bytes_done=5, bytes_total=9)
    assert not at()
    assert not core.cut_now("download", {"reachable": False}, NEW)


def test_cut_now_during_the_first_boot() -> None:
    snap = {"reachable": True, "current": NEW, "state": {"pending": {"new": NEW}}}
    assert core.cut_now("trial", snap, NEW)
    assert not core.cut_now("trial", dict(snap, current=OLD), NEW)  # not rebooted yet
    assert not core.cut_now("trial", dict(snap, state={"pending": None}), NEW)  # confirmed
    assert not core.cut_now("trial", {"reachable": False}, NEW)


def test_intact_verdict() -> None:
    last = {"result": "committed", "version": "0.0.1", "at": 50}
    before = {"current": OLD, "state": {"last_result": last}}
    after = {
        "reachable": True,
        "agent_active": True,
        "current": OLD,
        "toplevel": NEW,
        "state": {"last_result": last, "pending": None},
        "cut_at": "download",
        "cut": {"boot": "b1"},
        "boot": "b2",
    }
    assert core.verdict("intact", before, after) == (True, [])
    for wrong in (
        {"current": NEW},
        {"agent_active": False},
        {"reachable": False},
        {"bad": [NEW]},
        {"state": {}},
        {"state": {"last_result": last, "staged": {"toplevel": NEW}}},
        {"state": {"last_result": last, "pending": {"new": NEW}}},
        {"state": {"last_result": dict(last, at=200, result="failed")}},
        {"boot": "b1"},  # it never lost its power
        {"boot": ""},
        {"cut": None},
        {"cut": {"boot": "b1", "error": "the port draws 9 W"}},
    ):
        assert not core.verdict("intact", before, dict(after, **wrong))[0], wrong


def test_rollback_after_a_cut_needs_the_cut() -> None:
    before = {"current": OLD}
    after = {
        "reachable": True,
        "agent_active": True,
        "result": "rolled_back",
        "current": OLD,
        "toplevel": NEW,
        "bad": [NEW],
        "cut_at": "trial",
        "cut": {"boot": "b1"},
        "boot": "b3",
    }
    assert core.verdict("rollback", before, after) == (True, [])
    assert not core.verdict("rollback", before, dict(after, cut=None))[0]
    assert not core.verdict("rollback", before, dict(after, boot="b1"))[0]


def test_refused_verdict() -> None:
    before = {"current": OLD, "boot": "b1", "state": {"checked_at": 100}}
    after = {
        "reachable": True,
        "agent_active": True,
        "current": OLD,
        "toplevel": NEW,
        "bad": [NEW],
        "boot": "b1",
        "ota_unit": "inactive",
        "state": {"checked_at": 200, "pending": None},
        "status": {"state": "idle", "message": "skipping 1.5.0: it failed on this bridge before"},
    }
    assert core.verdict("refused", before, after) == (True, [])
    for wrong in (
        {"current": NEW},
        {"bad": []},
        {"boot": "b2"},
        {"ota_unit": "active"},
        {"state": {"checked_at": 100}},
        {"state": {"checked_at": 200, "pending": {"new": NEW}}},
        {"status": {"state": "downloading", "message": ""}},
    ):
        assert not core.verdict("refused", before, dict(after, **wrong))[0], wrong
