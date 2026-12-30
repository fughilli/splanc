"""Pure logic for the bridge_update HITL (hitl_bridge_update.py): a system update installed
through the bridge's real updater, judged from the updater's state and the booted system."""

from __future__ import annotations

import json

FINAL = ("committed", "rolled_back", "failed")


def parse_state(text: str) -> dict:
    """/var/lib/splanc-system-update/state.json ({} if unreadable)."""
    try:
        v = json.loads(text or "")
    except ValueError:
        return {}
    return v if isinstance(v, dict) else {}


def settled(state: dict, version: str, since: float = 0.0) -> str:
    """This update's final result ('' while it is still going): a result newer than
    `since` (the last result before the run started) and nothing pending (a trial being
    health-checked is pending)."""
    last = state.get("last_result") or {}
    if state.get("pending") or float(last.get("at") or 0) <= since:
        return ""
    if last.get("result") == "failed":
        # An install that failed before any trial (download, signature, activation).
        return "failed"
    if last.get("version") != version:
        return ""
    return last.get("result") if last.get("result") in FINAL else ""


def verdict(expect: str, before: dict, after: dict) -> tuple[bool, list[str]]:
    """The gate (missing evidence fails).

    expect commit    the update committed and the bridge booted the new system, its agent up
    expect rollback  the bridge came back by itself on the system it had before (the bad
                     one is remembered as bad), reachable, its agent up
    """
    why: list[str] = []
    res = after.get("result")
    cur, top, was = after.get("current"), after.get("toplevel"), before.get("current")
    if not after.get("reachable"):
        why.append("the bridge is not reachable over SSH")
    if not after.get("agent_active"):
        why.append("splanc-bridge.service is not active")
    if expect == "commit":
        if res != "committed":
            why.append(f"result {res!r}, want committed")
        if not cur or cur != top:
            why.append(f"booted {cur!r}, want {top!r}")
    elif expect == "rollback":
        if res != "rolled_back":
            why.append(f"result {res!r}, want rolled_back")
        if not cur or cur != was:
            why.append(f"booted {cur!r}, want the previous system {was!r}")
        if top and top not in (after.get("bad") or []):
            why.append("the broken system isn't remembered as bad")
    else:
        why.append(f"unknown expectation {expect!r}")
    return not why, why
