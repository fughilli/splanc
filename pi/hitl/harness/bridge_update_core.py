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


def cut_now(at: str, snap: dict, top: str) -> bool:
    """Whether the bridge is where the power should go (`at`), as last seen.

    download  the updater is fetching the system: some of it is there, some is not
    trial     the new system runs its first boot and isn't confirmed yet
    """
    if not snap.get("reachable"):
        return False
    if at == "download":
        st = snap.get("status") or {}
        done, total = st.get("bytes_done") or 0, st.get("bytes_total") or 0
        return st.get("state") == "downloading" and 0 < done < total
    if at == "trial":
        pending = (snap.get("state") or {}).get("pending") or {}
        return snap.get("current") == top and pending.get("new") == top
    raise ValueError(f"unknown moment {at!r}")


def refused(before: dict, snap: dict) -> bool:
    """The updater looked at the offer, skipped it as bad and ended."""
    st, old = snap.get("state") or {}, before.get("state") or {}
    return (
        bool(snap.get("reachable"))
        and float(st.get("checked_at") or 0) > float(old.get("checked_at") or 0)
        and "skipping" in ((snap.get("status") or {}).get("message") or "")
        and snap.get("ota_unit") not in ("active", "activating", "deactivating")
    )


def verdict(expect: str, before: dict, after: dict) -> tuple[bool, list[str]]:
    """The gate (missing evidence fails).

    expect commit    the update committed and the bridge booted the new system, its agent up
    expect rollback  the bridge came back by itself on the system it had before (the bad
                     one is remembered as bad), reachable, its agent up
    expect intact    the power went during the download: the bridge starts the system it
                     had, and the update is neither half applied nor remembered as bad
    expect refused   the bridge remembers the system as bad and doesn't install it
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
    elif expect == "intact":
        st, old = after.get("state") or {}, before.get("state") or {}
        if not cur or cur != was:
            why.append(f"booted {cur!r}, want the previous system {was!r}")
        if not st:
            why.append("the updater's state can't be read")
        if st.get("pending") or st.get("staged"):
            why.append("the update is staged or pending: the cut came after the download")
        if st.get("last_result") != old.get("last_result"):
            why.append(f"the updater has a new result: {st.get('last_result')}")
        if top and top in (after.get("bad") or []):
            why.append("the update is remembered as bad, so it can't be installed again")
    elif expect == "refused":
        if not refused(before, after):
            why.append("the updater did not say that it skips this system")
        if not cur or cur != was:
            why.append(f"booted {cur!r}, want the previous system {was!r}")
        if (after.get("state") or {}).get("pending") or after.get("boot") != before.get("boot"):
            why.append("the bridge started an install")
        if top and top not in (after.get("bad") or []):
            why.append("the system isn't remembered as bad")
    else:
        why.append(f"unknown expectation {expect!r}")
    # A run with a power cut proves nothing unless the cut came at the wanted moment and the
    # bridge really started again.
    if after.get("cut_at") or expect == "intact":
        if not after.get("cut"):
            why.append(f"the power was not cut ({after.get('cut_at')} was never seen)")
        elif after["cut"].get("error"):
            why.append(f"the power was not cut: {after['cut']['error']}")
        elif not after.get("boot") or after.get("boot") == after["cut"].get("boot"):
            why.append("the bridge did not start again after the power cut")
    return not why, why
