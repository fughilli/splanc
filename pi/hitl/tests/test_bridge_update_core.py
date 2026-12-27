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
