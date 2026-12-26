"""Pure logic for the `clock_sntp_netstack` HITL (desk D-559 PR-4, D-561, docs/design/wall-clock.md
"Network time"): a netstack C6 that nobody pushes a time to sets its own clock from SNTP after
DHCP, the time matches the harness's UTC, and render never stalls for it. No hardware here;
unit-tested in //pi/hitl/tests:test_clock_sntp_core.

The DUT finds its server itself: the lease's NTP servers (DHCP option 42), else pool.ntp.org
through the lease's DNS and the rig's NAT. A rig whose AP offers neither an NTP server nor a
way out to the internet can't run this: that is a broken rig, and it FAILS like any other
(owner decision D-648: a rig problem fails CI), with the client's own last_result in the
reason so it is plain whether the rig or the firmware is at fault.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from clock_app_core import HOST_ERR_MS, Reading, frames  # noqa: F401  (re-exported)

GATED = ("sync", "read")
# The plan's bound: |device - harness| < 50 ms (plus the reading's half round trip, which the
# [sent, received] window already allows).
MAX_DELTA_MS = 50.0
# The client's failures that mean "the rig can't reach a time server" (no internet, no DNS,
# no NTP server): a rig fault, named as such in the FAIL reason. Anything else that never
# syncs is the firmware's.
INFRA_RESULTS = {
    "CLOCK_NTP_RESULT_NO_SERVERS",
    "CLOCK_NTP_RESULT_DNS_TIMEOUT",
    "CLOCK_NTP_RESULT_DNS_ERROR",
    "CLOCK_NTP_RESULT_TIMEOUT",
    "no_servers",
    "dns_timeout",
    "dns_error",
    "timeout",
}
SNTP = ("CLOCK_SOURCE_SNTP", "sntp")

# The lamp's own retry schedule (firmware/sntp/src/client.rs), which the sync bound follows:
# the public pool path loses answers now and then (#843: two rounds "unconfirmed" in train
# 1225-434, synced after 46 s against a fixed 30 s), so the gate allows each failed round the
# lamp reported its scheduled wait and checks the lamp kept to it, instead of a fixed window.
FAIL_FIRST_S = 15
FAIL_MAX_S = 300
UNCONFIRMED_RETRY_S = 3
UNCONFIRMED_QUICK = 2
# One round at most: DNS (3 tries x 1.5 s) + NTP (2 sends x 2 s), s.
ROUND_S = 8.5
# More failed rounds than this before the first sync: the rig's way out is broken (D-648).
MAX_FAILS = 4
UNCONFIRMED = ("CLOCK_NTP_RESULT_UNCONFIRMED", "unconfirmed")


def scheduled_waits(results: list[str]) -> list[float]:
    """The longest wait (s, jitter included) the lamp may take after each failed round,
    given the failures in order (the client's backoff)."""
    out, quick = [], 0
    for i, r in enumerate(results):
        wait = min(FAIL_FIRST_S << min(i - quick, 8), FAIL_MAX_S)
        if r in UNCONFIRMED and quick < UNCONFIRMED_QUICK:
            quick += 1
            wait = UNCONFIRMED_RETRY_S
        out.append(wait + max(wait // 8, 1) + 1.0)
    return out


def fail_sequence(sync_ntp: list[dict]) -> list[tuple[str, int]]:
    """(result, first next_poll_s seen) for each failed round before the first sync, from the
    sync phase's clock_state.ntp readings (fails counts them)."""
    seen: dict[int, tuple[str, int]] = {}
    for n in sync_ntp:
        f = int(n.get("fails", 0) or 0)
        res = ntp_result(n)
        if f and f not in seen and res and "SYNCED" not in res.upper():
            seen[f] = (res, int(n.get("nextPollS", n.get("next_poll_s", -1)) or -1))
    return [seen[k] for k in sorted(seen)]


@dataclass
class Report:
    readings: list[Reading] = field(default_factory=list)
    # Seconds from the session's start to the first valid SNTP reading (None: never).
    synced_after_s: float | None = None
    # clock_state.ntp at the end of the sync phase (last_result, server, rtt_ms, ...).
    ntp: dict = field(default_factory=dict)
    # Every clock_state.ntp read during the sync phase, in order.
    sync_ntp: list[dict] = field(default_factory=list)
    # Rounds before / after set_clock_config{sync_now}.
    rounds_before: int = 0
    rounds_after: int = 0
    per_phase: dict[str, dict] = field(default_factory=dict)

    def late_in(self, name: str) -> int:
        return sum(x["n"] for x in self.per_phase.get(name, {}).get("late", []))


def ntp_result(ntp: dict) -> str:
    return str(ntp.get("lastResult", ntp.get("last_result", "")) or "")


def sync_bound(rep: Report, sync_timeout_s: float) -> tuple[float, list[str]]:
    """The sync bound: `sync_timeout_s` for a first round that works, plus, per failed round
    the lamp reported, its scheduled wait and one more round; and what the lamp did that its
    schedule does not allow (a longer wait, too many failed rounds)."""
    fails = fail_sequence(rep.sync_ntp)
    waits = scheduled_waits([r for r, _ in fails])
    why = []
    if len(fails) > MAX_FAILS:
        why.append(
            f"{len(fails)} failed rounds before the first sync (> {MAX_FAILS}): the rig's way to a "
            f"time server is broken ({', '.join(r for r, _ in fails)})"
        )
    for i, ((res, nxt), w) in enumerate(zip(fails, waits), 1):
        if nxt > w:
            why.append(f"failed round {i} ({res}) waits {nxt} s, its schedule allows {w:.0f} s")
    return sync_timeout_s + sum(w + ROUND_S for w in waits), why


def verdict(rep: Report, sync_timeout_s: float) -> tuple[str, list[str]]:
    """PASS: the clock became valid from SNTP within `sync_timeout_s` plus the lamp's own
    retry schedule for any round that failed (sync_bound), every read is SNTP and
    within MAX_DELTA_MS (and its own error) of the harness's UTC window, a sync_now ran another
    round, and render ran with no late frame in the gated phases. FAIL otherwise, including
    when the client says the rig offered no reachable server (a rig fault: D-648)."""
    why: list[str] = []
    res = ntp_result(rep.ntp)
    if rep.synced_after_s is None:
        if res in INFRA_RESULTS or not res:
            why.append(
                f"never synced: no time server reachable from the rig "
                f"({res or 'no round finished'}; a rig fault unless the DUT's DNS/NAT path broke)"
            )
        else:
            why.append(f"never synced: {res}")
    else:
        bound, sched = sync_bound(rep, sync_timeout_s)
        why += sched
        if rep.synced_after_s > bound:
            why.append(
                f"synced only after {rep.synced_after_s:.0f} s (> {bound:.0f}: {sync_timeout_s:.0f} s "
                f"plus the retry schedule of {len(fail_sequence(rep.sync_ntp))} failed round(s))"
            )
    reads = [r for r in rep.readings if r.phase == "read"]
    if rep.synced_after_s is not None and not reads:
        why.append("read: no reading")
    for r in reads:
        if not r.valid:
            why.append("read: clock not valid")
            continue
        if r.source not in SNTP:
            why.append(f"read: source {r.source}, expected SNTP")
        d = r.delta_ms()
        if abs(d) > MAX_DELTA_MS:
            why.append(f"read: off by {d:+.1f} ms (> {MAX_DELTA_MS:.0f})")
        elif abs(d) > r.err_ms + HOST_ERR_MS:
            why.append(f"read: off by {d:+.1f} ms, outside its own ±{r.err_ms:.0f} ms")
    if rep.synced_after_s is not None and rep.rounds_after <= rep.rounds_before:
        why.append(f"sync_now: no new round ({rep.rounds_before} -> {rep.rounds_after})")
    for name in GATED:
        p = rep.per_phase.get(name)
        if p is None:
            why.append(f"{name}: no frame data")
            continue
        if p["ft"] == 0:
            why.append(f"{name}: no [ft] line: render not running")
        n = rep.late_in(name)
        if n:
            worst = max(x["max_us"] for x in p["late"])
            why.append(f"{name}: {n} late frame(s), worst {worst} us")
    return ("PASS" if not why else "FAIL"), why
