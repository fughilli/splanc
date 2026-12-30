"""The HITL lane's verdict: a down rig fails the job; a flake passes but is flagged;
quarantined tests don't gate.

`bazel test` (with --flaky_test_attempts) says PASSED / FLAKY / FAILED / TIMEOUT per
target. The lane turns each target's attempts into one of:

  PASS         passed, every attempt.
  FLAKY        passed on a retry after a failing attempt of its own (owner decision,
               2026-12-04: "mark flaky but pass"). It doesn't gate, but it is never
               silent: the job prints a ::warning per flake and the summary lists each
               one with its failing attempts; on main and in the merge queue each is
               filed as a hitl-flaky issue (see `flakes()`, flake_issues_core and
               pi/hitl/ci/README.md "Flakes").
  FAIL         failed: at least one failing attempt and no passing one.
  RIG_DOWN     at least one attempt hit a rig-availability failure (the reservation
               never activated, no reachable rig had a matching unit, the rig's
               daemon / ssh / tunnel failed, or bazel killed the test while it was
               still queued). It FAILS the job even when a later attempt passed on
               another rig, and the summary names the rig so a down rig is plain to
               see. When an attempt also failed on its own (reached the hardware,
               failed) and none passed, the why adds "; test failure (attempt N: ...)":
               that target is a real failure as well as an outage, never infra to re-run.
               Never re-queued or skipped: a down rig is an addressable outage
               (power, network), not noise to hide (owner rule, 2026-12-04).
  QUARANTINED  listed in quarantine.toml: still runs and reports PASS/FLAKY/FAIL, never
               gates. A RIG_DOWN still gates under quarantine: quarantine excuses the
               test's own flakiness, not the bench.

A DUT that won't boot, join Wi-Fi or open its socket is an ordinary FAIL (it can be
the firmware under test), and so is a failed flash or provisioning of the DUT (the
drivers print `FAIL:`, never SKIP); see the flake budget policy in pi/hitl/ci/README.md.

Stdlib only (runs on the runner's python3; unit-tested in //pi/hitl/tests).
"""

from __future__ import annotations

import dataclasses
import datetime as _dt
import json
import re
import tomllib
from typing import Callable, Iterable, Mapping

import infra_incidents

PASS, FLAKY, FAIL, RIG_DOWN, QUARANTINED = "PASS", "FLAKY", "FAIL", "RIG_DOWN", "QUARANTINED"

# A failing attempt is a rig-availability failure when it carries one of these and no
# test-failure marker.
_RIG_DOWN = [
    # hitl_client's progress-driven give-ups all read "reservation X did not activate
    # <reason>" (#376): the CI deadline, a stalled queue, an unhealthy rig (daemon
    # unreachable / no unit can serve), the safety cap, or the legacy fixed timeout.
    ("ci_deadline", re.compile(r"did not activate before the CI deadline")),
    ("queue_stalled", re.compile(r"did not activate \(queue stalled")),
    ("rig_unreachable", re.compile(r"did not activate \(rig unhealthy: daemon unreachable")),
    ("no_unit_can_serve", re.compile(r"did not activate \(rig unhealthy: no unit can serve")),
    # mesh_gang's all-or-none gang gave up at the run's queue deadline (a multi-DUT test that
    # never got all its units at once on a busy rig; it was not killed, it gave up).
    ("gang_deadline", re.compile(r"reservation gang of \d+ did not activate")),
    ("reservation_timeout", re.compile(r"reservation \S+ did not activate\b")),
    ("released_before_activating", re.compile(r"reservation released before activating")),
    (
        "no_matching_unit",
        # hitl_client's pick, and mesh_gang's (a named-unit gang, or N DUTs on one
        # rig), after riding out a restarting daemon for hitl_client.RESTART_WINDOW_S.
        re.compile(
            r"no reachable host with a matching unit|ReserveError: no hosts:"
            r"|no reachable rig holds all of|no reachable rig can run \d+ "
        ),
    ),
    (
        "rig_ssh",
        re.compile(
            r"could not probe DUT \S+ from the rig \(ssh|tunnel to \S+ via \S+ did not come up"
        ),
    ),
    ("rig_http", re.compile(r"ReserveError: https?://\S+: \d{3}\b")),
    # The reserved rig serves no AP (provision.no_ap / the drivers' SystemExit): a broken
    # rig, or a routing bug sending an AP test to a rig without one.
    ("no_ap", re.compile(r"\brig serves no AP\b")),
    # The rig's BLE side never reached the DUT: its adapter/AP locks stayed busy past the
    # budget, or its Improv provisioner went silent (hitl_improv / the drivers).
    ("rig_ble", re.compile(r"\brig BLE stalled\b")),
    # The bridge DUT (pi-bridge-1) stayed down through its whole recovery ladder (rollback,
    # netboot, PoE cycle; harness/bridge_recovery.ensure_healthy): it needs hands.
    ("bridge_down", re.compile(r"\bbridge DUT \S+ is down after its recovery ladder\b")),
    # The rig could not resolve a network DUT's mDNS name (hitl_client.assert_reachable):
    # the rig's avahi is down.
    ("rig_mdns", re.compile(r"\brig could not resolve DUT name\b")),
    # A console command the DUT never acknowledged, even after a re-send (the fast_rejoin
    # probe's fault injections): the bench's serial path, not the firmware under test.
    ("dut_console", re.compile(r"^DUT console lost a command: ", re.M)),
    # The flash left a DUT in its update loader, not the app (provision.check_not_in_loader,
    # hitl-flash's own "RIG:" line): rig trouble, named with the unit and the loader's reason.
    ("dut_in_loader", re.compile(r"\bcame up in its update loader after the flash\b")),
    # A test that left its board with a fault image could not flash it back (the restore
    # after the test; hitl_safe_start.restore): the next user would get a broken lamp. A
    # failure marker before this line still makes it the test's own failure.
    ("dut_restore", re.compile(r"\brig could not restore DUT \S+ after the test\b")),
]
# The rig went away UNDER a running test (hitl_client.RigLost: the holder's container
# or reservation vanished mid-test — a daemon restart that could not re-adopt it, a
# rig reboot). Owner rule 2026-12-21: such a job is re-run, and the loss does not
# count against the test: a later passing attempt makes it a plain PASS. Only when
# EVERY attempt lost the rig is it RIG_DOWN (it still gates, like any outage).
_RIG_LOST = re.compile(r"\brig-lost: ")
_NEVER_ACTIVATED = re.compile(r"\breservation (?:gang of \d+|\S+) did not activate\b")
_TEST_FAILURE = re.compile(
    r"AssertionError|verdict=FAIL|^(?:\[[\w-]+\] )?FAIL\b|^PROBLEM:|off-margin", re.M
)
# The logic analyzer stopped without data twice (hitl_led_capture.capture): the test never
# saw the lamp's LED signal. Still the test's failure, gating as before, but named for what it
# is, unless the test had already failed on its own before that line.
_ANALYZER_STOPPED = re.compile(r"\bthe logic analyzer returned no samples twice\b")
_STEP_FAILED = re.compile(r"^\[[\w-]+\] [^:\n]+: FAIL\b", re.M)  # a multi-step driver's step line
_SERIAL_TAIL = "===== DUT serial log:"  # the attached serial log isn't the test's output


_HOST = [
    # the rig named in the error itself
    re.compile(r"\(rig (https?://[^\s:;/)]+(?::\d+)?)\)"),
    re.compile(r"(https?://[^\s:;/]+(?::\d+)?): <urlopen error"),
    re.compile(r"ReserveError: (https?://[^\s:;/]+(?::\d+)?)/"),
    re.compile(r"via (\S+) did not come up"),
    # else the rig it reserved / queued on
    re.compile(r"(?m)^reserved: id=\S+ on (\S+)"),
    re.compile(r"(?m)^\[reserve\] .* on (\S+)"),
    re.compile(r"(?m)^rebalanced: .* started on (\S+)"),
]


def rig_of(log: str) -> str:
    """The rig an attempt's rig failure points at ('' if the log doesn't say)."""
    for rx in _HOST:
        found = rx.findall(log)
        if found:
            return re.sub(r"^https?://|:\d+$", "", found[-1])
    return ""


_RESERVED = re.compile(r"(?m)^reserved: id=(\S+) on (\S+) unit=(\S+)")


def reservation_of(log: str) -> dict:
    """Where an attempt ran: {"rig", "unit", "reservation"} of the LAST reservation its
    log reports ({} if it never reserved). The rig is the bare host name."""
    found = _RESERVED.findall(log.split(_SERIAL_TAIL)[0])
    if not found:
        return {}
    res_id, server, unit = found[-1]
    return {"rig": re.sub(r"^https?://|:\d+$", "", server), "unit": unit, "reservation": res_id}


def classify_attempt(log: str) -> tuple[str, str]:
    """-> ("rig", why) or ("test", why) for one FAILED/TIMEOUT attempt's test.log.
    A rig `why` is "<class> on <rig>" (or just the class if no rig is named); an
    attempt on a unit in a bench incident (infra_incidents.toml) is "infra:<id> on <rig>"."""
    own = log.split(_SERIAL_TAIL)[0]
    # An attempt on a unit a bench incident covers (infra_incidents.toml: a wrong-chip
    # unit, ...) is the bench's failure whatever the test printed: the test ran against
    # the wrong hardware.
    where = reservation_of(own)
    inc = infra_incidents.match(where.get("unit", ""), where.get("rig", "")) if where else None
    if inc is not None:
        return "rig", f"infra:{inc.id} on {where['rig']}"
    # A harness reports its reserve error as "FAIL: <error>", and a driver that hit one
    # still prints its summary ("RESULT x verdict=FAIL (no run)", "[x] FAIL the DUT was
    # never reached") after it: judge the failure markers only on the output BEFORE the
    # first rig error. A test that already failed before the rig broke stays a test FAIL.
    lines = own.splitlines()
    first_rig = next(
        (i for i, ln in enumerate(lines) if any(rx.search(ln) for _, rx in _RIG_DOWN)), len(lines)
    )
    rest = "\n".join(lines[:first_rig])
    # The mesh drivers print the summary ("RESULT x verdict=FAIL peers=None") just BEFORE the
    # line that names the reservation. An attempt that never got a board has no failure of its own.
    if (
        first_rig < len(lines)
        and _NEVER_ACTIVATED.search(lines[first_rig])
        and not re.search(r"(?m)^(?:reserved|rebalanced): ", rest)
    ):
        rest = ""
    lost = next((i for i, ln in enumerate(lines) if _RIG_LOST.search(ln)), None)
    if lost is not None and not _TEST_FAILURE.search("\n".join(lines[: min(lost, first_rig)])):
        rig = rig_of(own)
        return "lost", f"rig_lost on {rig}" if rig else "rig_lost"
    if stop := _ANALYZER_STOPPED.search(rest):
        # The line itself may carry the test's own marker ("[x] run: FAIL ... [capture] ...").
        before = rest[: rest.rfind("\n", 0, stop.start()) + 1]
        if not _TEST_FAILURE.search(before) and not _STEP_FAILED.search(before):
            rig = rig_of(own)
            return "test", "analyzer stopped without data" + (f" on {rig}" if rig else "")
    if _TEST_FAILURE.search(rest):
        return "test", "test failure marker"
    name = next((n for n, rx in _RIG_DOWN if rx.search(own)), None)
    # Killed (bazel TIMEOUT) while still waiting in the rig queue: it never reserved.
    if name is None and re.search(r"(?m)^queued:", own) and not re.search(r"(?m)^reserved:", own):
        name = "killed_while_queued"
    if name is None:
        return "test", "failed"
    rig = rig_of(own)
    return "rig", f"{name} on {rig}" if rig else name


@dataclasses.dataclass(frozen=True)
class Entry:
    test: str
    reason: str
    issue: str
    owner: str
    since: _dt.date
    review_by: _dt.date


class QuarantineError(ValueError):
    pass


_KEYS = {"test", "reason", "issue", "owner", "since", "review_by"}


def load_quarantine(text: str) -> dict[str, Entry]:
    try:
        doc = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise QuarantineError(str(e)) from e
    if set(doc) - {"quarantine"}:
        raise QuarantineError(f"unknown top-level keys {sorted(set(doc) - {'quarantine'})}")
    out: dict[str, Entry] = {}
    for i, q in enumerate(doc.get("quarantine", [])):
        if set(q) != _KEYS:
            raise QuarantineError(f"entry #{i}: needs exactly {sorted(_KEYS)}, got {sorted(q)}")
        if not str(q["test"]).startswith("//"):
            raise QuarantineError(f"entry #{i}: test must be an absolute label")
        for k in ("since", "review_by"):
            if not isinstance(q[k], _dt.date):
                raise QuarantineError(f"entry #{i}: {k} must be a TOML date (YYYY-MM-DD)")
        if q["test"] in out:
            raise QuarantineError(f"duplicate entry for {q['test']}")
        out[q["test"]] = Entry(**{k: q[k] for k in _KEYS})
    return out


# ---------------------------------------------------------------------------
# Build Event Protocol (--build_event_json_file) -> per-target attempts


@dataclasses.dataclass
class Attempt:
    n: int
    status: str  # PASSED / FAILED / TIMEOUT / ...
    log: str  # path to the attempt's test.log ('' if none)
    seconds: float = 0.0  # its duration, the wait for a board included


@dataclasses.dataclass
class Outcome:
    label: str
    overall: str = "NO_STATUS"
    attempts: list[Attempt] = dataclasses.field(default_factory=list)


def _file(uri: str) -> str:
    return uri[len("file://") :] if uri.startswith("file://") else ""


def _seconds(result: Mapping) -> float:
    """A testResult event's duration (newer Bazel: "12.3s"; older: milliseconds)."""
    try:
        if "testAttemptDuration" in result:
            return float(str(result["testAttemptDuration"]).rstrip("s"))
        return float(result.get("testAttemptDurationMillis", 0)) / 1000
    except ValueError:
        return 0.0


def parse_bep(lines: Iterable[str]) -> dict[str, Outcome]:
    out: dict[str, Outcome] = {}
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        try:
            ev = json.loads(ln)
        except json.JSONDecodeError:
            continue
        eid = ev.get("id", {})
        if "testResult" in eid and "testResult" in ev:
            label = eid["testResult"]["label"]
            o = out.setdefault(label, Outcome(label))
            log = next(
                (
                    _file(f.get("uri", ""))
                    for f in ev["testResult"].get("testActionOutput", [])
                    if f.get("name") == "test.log"
                ),
                "",
            )
            o.attempts.append(
                Attempt(
                    int(eid["testResult"].get("attempt", 1)),
                    ev["testResult"].get("status", "NO_STATUS"),
                    log,
                    _seconds(ev["testResult"]),
                )
            )
        elif "testSummary" in eid and "testSummary" in ev:
            label = eid["testSummary"]["label"]
            out.setdefault(label, Outcome(label)).overall = ev["testSummary"].get(
                "overallStatus", "NO_STATUS"
            )
    for o in out.values():
        o.attempts.sort(key=lambda a: a.n)
    return out


def merge(runs: Iterable[Mapping[str, Outcome]]) -> dict[str, Outcome]:
    """Later invocations (a re-queue) supersede earlier ones target by target, but
    every attempt is kept for the report."""
    out: dict[str, Outcome] = {}
    for run in runs:
        for label, o in run.items():
            prev = out.get(label)
            o2 = Outcome(label, o.overall, (prev.attempts if prev else []) + o.attempts)
            out[label] = o2
    return out


# ---------------------------------------------------------------------------


@dataclasses.dataclass
class Result:
    label: str
    verdict: str  # PASS / FLAKY / FAIL / RIG_DOWN / QUARANTINED
    status: str  # bazel's overall status of the deciding run
    why: str
    quarantined_outcome: str = ""  # PASS/FLAKY/FAIL under quarantine
    attempts: list[dict] = dataclasses.field(default_factory=list)
    carried: bool = False  # from an earlier attempt of the same run (repeat_run.py)


def judge(
    o: Outcome, read_log: Callable[[str], str], last_attempts: Iterable[Attempt]
) -> tuple[str, str, list[dict]]:
    """Verdict of one target from its deciding run's attempts."""
    rows = []
    for a in last_attempts:
        row = {"attempt": a.n, "status": a.status}
        if a.status != "PASSED":
            try:
                text = read_log(a.log) if a.log else ""
            except OSError:
                text = ""
            kind, why = classify_attempt(text) if text else ("test", "no log")
            row.update(kind=kind, why=why)
            row.update(reservation_of(text))
        rows.append(row)
    rig = [r for r in rows if r.get("kind") == "rig"]
    if rig:
        # Even if a later attempt passed (on another rig): the outage must show.
        whys = ", ".join(sorted({r["why"] for r in rig}))
        why = f"rig availability failure: {whys}"
        tested = [r for r in rows if r.get("kind") == "test"]
        if tested and o.overall not in ("PASSED", "FLAKY"):
            why += f"; {_test_why(tested)}"
        return RIG_DOWN, why, rows
    if o.overall in ("PASSED", "FLAKY"):
        failed = [r for r in rows if r.get("kind") == "test"]
        if failed:
            return FLAKY, _flaky_why(failed), rows
        # Attempts that only lost the rig (kind "lost") were re-run and passed: PASS.
        return PASS, "passed", rows
    if not rows:
        return FAIL, f"no attempt recorded (bazel status {o.overall})", rows
    failing = [r for r in rows if r.get("kind")]
    if failing and all(r["kind"] == "lost" for r in failing):
        whys = ", ".join(sorted({r["why"] for r in failing}))
        return RIG_DOWN, f"rig lost under every attempt: {whys}", rows
    return FAIL, f"bazel {o.overall}", rows


def verdict(
    requested: Iterable[str],
    runs: list[Mapping[str, Outcome]],
    quarantine: Mapping[str, Entry],
    read_log: Callable[[str], str],
    carry: Mapping[str, Result] | None = None,
) -> list[Result]:
    """One Result per requested target. `runs` are the BEP outcomes of each bazel
    invocation in order; the last one with the target decides, except that a rig
    failure in ANY invocation makes it RIG_DOWN. `carry`: what an earlier attempt of the
    same run passed; it stands for the targets that no run here holds."""
    results = []
    for label in sorted(set(requested)):
        if carry and label in carry and not any(label in run for run in runs):
            results.append(carry[label])
            continue
        deciding = None
        for run in runs:
            if label in run:
                deciding = run[label]
        if deciding is None:
            v, why, rows, status = (
                FAIL,
                "no test result (build failed or bazel aborted)",
                [],
                "NO_STATUS",
            )
        else:
            v, why, rows = judge(deciding, read_log, deciding.attempts)
            status = deciding.overall
        all_rows = [
            dict(r, invocation=i)
            for i, run in enumerate(runs)
            if label in run
            for r in judge(run[label], read_log, run[label].attempts)[2]
        ]
        rig = sorted({r["why"] for r in all_rows if r.get("kind") == "rig"})
        if rig and v != RIG_DOWN:
            v, why = RIG_DOWN, "rig availability failure: " + ", ".join(rig)
        elif v == PASS:
            # A failing attempt in an earlier invocation also makes the pass a flake.
            failed = [r for r in all_rows if r.get("kind") == "test"]
            if failed:
                v, why = FLAKY, _flaky_why(failed)
        tested = [r for r in all_rows if r.get("kind") == "test"]
        if (
            v == RIG_DOWN
            and tested
            and status not in ("PASSED", "FLAKY")
            and TEST_FAILURE_WHY not in why
        ):
            why += f"; {_test_why(tested)}"  # in any invocation; see _test_why
        if label in quarantine and v != RIG_DOWN:  # quarantine never hides a down rig
            results.append(Result(label, QUARANTINED, status, why, v, all_rows or rows))
        else:
            results.append(Result(label, v, status, why, "", all_rows or rows))
    return results


# A pool test that runs on every change may hold a board this long per suite. Above it, share
# one reservation or gate it by path (overrides.toml [soak] / [gated]): p4_tracker_bench took
# ~80 min on the two P4s with Ethernet in each of three trains (2026-12-27).
BOARD_BUDGET_MIN = 15.0
_WAITED = re.compile(r"(?m)^reserved: id=\S+ .*\bwaited=(\d+)s")


def path_limited(overrides: str) -> set[str]:
    """The tests overrides.toml already keeps to the changes they test."""
    doc = tomllib.loads(overrides)
    return {t for k in ("soak", "gated") for t in doc.get(k, {}).get("tests", {})}


def over_board_budget(
    runs: Iterable[Mapping[str, Outcome]], read_log: Callable[[str], str], exempt: Iterable[str]
) -> dict[str, float]:
    """{label: minutes} of the passing tests that held boards over BOARD_BUDGET_MIN (the
    attempt's duration without its waits for a board)."""
    skip, out = set(exempt), {}
    for run in runs:
        for label, o in run.items():
            for a in o.attempts:
                if label in skip or a.status != "PASSED" or a.seconds <= BOARD_BUDGET_MIN * 60:
                    continue
                try:
                    own = read_log(a.log).split(_SERIAL_TAIL)[0]
                except OSError:
                    continue
                held = (a.seconds - sum(map(int, _WAITED.findall(own)))) / 60
                if held > BOARD_BUDGET_MIN:
                    out[label] = max(held, out.get(label, 0.0))
    return out


TEST_FAILURE_WHY = "test failure ("


def _test_why(failed: list[dict]) -> str:
    """A RIG_DOWN target's attempts that reached the hardware and failed on their own (no
    attempt passed). Named in the why so the outage doesn't hide a real failure: a consumer
    must not re-run such a target as infra (rig-4, 2026-12-24: a DUT left in its update
    loader, then retries that ran out of CI time queueing elsewhere)."""
    parts = ", ".join(f"attempt {r.get('attempt', '?')}: {r.get('why', 'failed')}" for r in failed)
    return f"{TEST_FAILURE_WHY}{parts})"


def _flaky_why(failed: list[dict]) -> str:
    n = len(failed)
    whys = ", ".join(sorted({r.get("why", "failed") for r in failed}))
    return f"passed after {n} failing attempt{'s' if n != 1 else ''} ({whys})"


def gating_failures(results: Iterable[Result]) -> list[Result]:
    return [r for r in results if r.verdict in (FAIL, RIG_DOWN)]


def flakes(results: Iterable[Result]) -> list[Result]:
    """Tests that passed only on a retry (FLAKY, quarantined or not): each one is a
    flake to file. They don't gate. A carried one was filed by the attempt that ran it."""
    return [
        r
        for r in results
        if not r.carried
        and (r.verdict == FLAKY or (r.verdict == QUARANTINED and r.quarantined_outcome == FLAKY))
    ]


def flake_record(r: Result) -> dict:
    """One flake, in the shape an issue filer needs: the test, its failing attempts
    (number, bazel status, why, and the rig/unit/reservation it ran on when the log says)
    and the attempt that passed. The DUT serial logs are
    in the run's hitl-serial-logs artifact, named after the test."""
    return {
        "test": r.label,
        "why": r.why,
        "quarantined": r.verdict == QUARANTINED,
        "failed_attempts": [
            {
                k: a.get(k)
                for k in ("invocation", "attempt", "status", "why", "rig", "unit", "reservation")
                if k in a
            }
            for a in r.attempts
            if a.get("kind") == "test"
        ],
        "passed_attempt": next(
            (a.get("attempt") for a in reversed(r.attempts) if a.get("status") == "PASSED"), None
        ),
    }


def down_rigs(results: Iterable[Result]) -> list[str]:
    """The rigs named by the run's rig-availability failures (sorted, unique)."""
    rigs = set()
    for r in results:
        for row in r.attempts:
            if row.get("kind") == "rig" and " on " in row["why"]:
                rigs.add(row["why"].rsplit(" on ", 1)[1])
    return sorted(rigs)


def suspended_units(fleet_health: Iterable[dict]) -> list[dict]:
    """The units the rigs' own health checks have suspended, from `hitl_client.py
    health --json` (one entry per rig: url + suspended[]), as flat rows
    {rig, unit, component, reason, since, suspended_at}. A rig that could not answer
    is skipped here (an unreachable rig fails the tests that need it)."""
    rows = []
    for h in fleet_health:
        rig = h.get("url", "?").split("://", 1)[-1].split(":", 1)[0]
        for u in h.get("suspended") or []:
            rows.append(
                {
                    "rig": rig,
                    "unit": u.get("unit", "?"),
                    "component": u.get("component") or "",
                    "reason": u.get("reason") or "",
                    "since": u.get("since") or "",
                    "suspended_at": u.get("suspended_at") or "",
                }
            )
    return sorted(rows, key=lambda r: (r["rig"], r["unit"]))


def ap_down_rigs(fleet_health: Iterable[dict]) -> list[dict]:
    """The rigs whose provisioning AP their health check calls down, from
    `hitl_client.py health --json` (`ap_down`), as rows {rig, iface, reason,
    since, units}. No unit is suspended for it, but every request only those
    units could serve fails as rig down."""
    rows = []
    for h in fleet_health:
        ap = h.get("ap_down")
        if not ap:
            continue
        rows.append(
            {
                "rig": h.get("url", "?").split("://", 1)[-1].split(":", 1)[0],
                "iface": ap.get("component") or "",
                "reason": ap.get("reason") or "",
                "since": ap.get("since") or "",
                "units": list(ap.get("units") or []),
            }
        )
    return sorted(rows, key=lambda r: r["rig"])


def ap_down_markdown(rows: list[dict]) -> str:
    """The verdict's "rig AP down" section."""
    if not rows:
        return ""
    lines = [
        "",
        f"**Rig AP down ({len(rows)}): a test that needs the rig's Wi-Fi AP fails there as "
        "rig down.**",
        "",
        "| rig | AP | reason | failing since | units needing it |",
        "|---|---|---|---|---|",
    ]
    for r in rows:
        units = ", ".join(f"`{u}`" for u in r["units"])
        lines.append(f"| {r['rig']} | {r['iface']} | {r['reason']} | {r['since']} | {units} |")
    return "\n".join(lines) + "\n"


def suspended_markdown(rows: list[dict]) -> str:
    """The verdict's "suspended units" section: every unit a rig withholds, with why
    and since when, so a suspension is never silent (a test that needed one of them
    already FAILs as rig down; this names the hardware for every run)."""
    if not rows:
        return ""
    lines = [
        "",
        f"**Suspended units ({len(rows)}): the rigs' health checks took these out of "
        "service; a test that only they could serve fails as rig down.**",
        "",
        "| rig | unit | component | reason | failing since |",
        "|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(
            f"| {r['rig']} | `{r['unit']}` | {r['component']} | {r['reason']} | {r['since']} |"
        )
    return "\n".join(lines) + "\n"


_NO_BOARD = (
    "ci_deadline",
    "queue_stalled",
    "gang_deadline",
    "reservation_timeout",
    "killed_while_queued",
)


def never_got_a_board(results: Iterable[Result]) -> list[Result]:
    """Failed tests whose every attempt ended while still waiting for a board: they tested
    nothing, so they say nothing about the firmware."""
    return [
        r
        for r in results
        if r.verdict == RIG_DOWN
        and r.attempts
        and all(str(a.get("why", "")).split(" on ")[0] in _NO_BOARD for a in r.attempts)
    ]


def starved_text(results: list[Result], starved: list[Result]) -> str:
    other = len(gating_failures(results)) - len(starved)
    n = len(starved)
    return (
        f"{n} test{'s' if n != 1 else ''} never got a board and tested nothing: too few boards, "
        f"not a firmware failure. Failed for another reason: {other}."
    )


def summary_markdown(
    results: list[Result], quarantine: Mapping[str, Entry], today: _dt.date
) -> str:
    icon = {
        PASS: "pass",
        FLAKY: "pass (**flaky**)",
        FAIL: "**FAIL**",
        RIG_DOWN: "**FAIL (rig down)**",
        QUARANTINED: "quarantined",
    }
    lines = ["### HITL verdict", ""]
    rigs = down_rigs(results)
    if rigs:
        lines += [f"**Rig availability failure on: {', '.join(rigs)}**", ""]
    if starved := never_got_a_board(results):
        lines += [f"**{starved_text(results, starved)}**", ""]
    lines += ["| test | verdict | bazel | why |", "|---|---|---|---|"]
    for r in results:
        if r.carried:
            continue
        v = icon[r.verdict]
        if r.verdict == QUARANTINED:
            v += f" ({r.quarantined_outcome})"
        lines.append(f"| `{r.label}` | {v} | {r.status} | {r.why} |")
    fl = flakes(results)
    if fl:
        lines += [
            "",
            f"**Flaky: {len(fl)} test(s) passed only on a retry** (they don't gate; file "
            "each one as a flake, with its DUT serial log from the hitl-serial-logs "
            "artifact):",
            "",
        ]
        for r in fl:
            rec = flake_record(r)
            tries = "; ".join(
                f"attempt {a.get('attempt')}: {a.get('status')}, {a.get('why')}"
                for a in rec["failed_attempts"]
            )
            lines.append(f"- `{r.label}`: passed on attempt {rec['passed_attempt']} after {tries}")
    carried = [r.label for r in results if r.carried]
    if carried:
        lines += [
            "",
            f"**Not repeated: {len(carried)} test(s) passed in an earlier attempt of this run**, "
            "on the same commit:",
            "",
            *(f"- `{label}`" for label in carried),
        ]
    q = [quarantine[r.label] for r in results if r.label in quarantine and not r.carried]
    if q:
        lines += ["", "Quarantined (runs, reports, doesn't gate):", ""]
        for e in q:
            late = " — **past its review date**" if e.review_by < today else ""
            lines.append(
                f"- `{e.test}`: {e.reason} ({e.issue}, {e.owner}, review by {e.review_by}){late}"
            )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Per-case JUnit of the lane's verdict (D-938 T9): requirements evidence for PR-36.

LANE_REQUIREMENT = "PR-36"  # readiness-aware HITL orchestration (mitigates RISK-11)
LANE_SUITE = "hitl_lane_verdict"


def junit_cases(results: Iterable[Result], quarantine: Mapping[str, Entry]) -> list[dict]:
    """One JUnit case per requested test, recording how the lane judged it.

    Each case is the lane's own judgement, not the test's (the test's JUnit carries
    the PRs it verifies). What the lane is accountable for, and claims PR-36 at level
    hitl for, is that its result can be trusted:

      PASS         passed.
      FLAKY        passed (a pass after a retry doesn't gate), classified as a flake
                   in its `hitl.verdict` / `hitl.why` properties; filed via --flakes-out.
      RIG_DOWN     failed: a down rig is a CI failure, and here the lane's failure.
      QUARANTINED  skipped: quarantine applied, so it neither verifies nor fails
                   PR-36; the message says the outcome it would have had and why.
      FAIL         failed but claims no requirement: the test failed on a ready rig,
                   which is the product's failure (already against the test's own
                   PRs), not the orchestration's.
    """
    out = []
    for r in results:
        req, status, msg = LANE_REQUIREMENT, "passed", ""
        if r.verdict == FLAKY:
            msg = f"flaky: {r.why}"
        elif r.verdict == RIG_DOWN:
            status, msg = "failed", f"rig down: {r.why}"
        elif r.verdict == QUARANTINED:
            e = quarantine.get(r.label)
            where = f" ({e.issue}, review by {e.review_by})" if e else ""
            status = "skipped"
            msg = f"quarantined{where}: {r.quarantined_outcome}: {r.why}"
        elif r.verdict == FAIL:
            req, status, msg = "", "failed", f"test failed: {r.why}"
        props = {"hitl.verdict": r.verdict, "hitl.bazel_status": r.status, "hitl.why": msg or r.why}
        if r.quarantined_outcome:
            props["hitl.quarantined_outcome"] = r.quarantined_outcome
        out.append(
            {
                "name": r.label,
                "requirement": req,
                "status": status,
                "message": msg,
                "properties": props,
            }
        )
    return out


_XML_BAD = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def _x(text: str) -> str:
    return _XML_BAD.sub(lambda m: f"#x{ord(m.group(0)):02X}", str(text))


def junit_xml(
    results: Iterable[Result],
    quarantine: Mapping[str, Entry],
    artifact: Mapping[str, str] | None = None,
    file: str = "pi/hitl/ci/hitl_verdict.py",
) -> str:
    """The lane's verdict as JUnit XML in rules_requirements' format (the shape its
    JUnitWriter writes: a `requirement` and `level` property per case, the build
    identity as `artifact.<key>` properties so stale evidence shows, and `rr.file`).
    Stdlib only: the verdict runs on the runner's python3, outside Bazel."""
    from xml.etree import ElementTree as ET

    cases = junit_cases(results, quarantine)
    root = ET.Element("testsuites")
    suite = ET.SubElement(
        root,
        "testsuite",
        name=LANE_SUITE,
        tests=str(len(cases)),
        failures=str(sum(c["status"] == "failed" for c in cases)),
        errors="0",
        skipped=str(sum(c["status"] == "skipped" for c in cases)),
        time="0.000",
    )
    for c in cases:
        tc = ET.SubElement(
            suite, "testcase", classname=LANE_SUITE, name=_x(c["name"]), time="0.000"
        )
        props = ET.SubElement(tc, "properties")
        if c["requirement"]:
            ET.SubElement(props, "property", name="requirement", value=c["requirement"])
        ET.SubElement(props, "property", name="level", value="hitl")
        for k, v in sorted((artifact or {}).items()):
            ET.SubElement(props, "property", name=_x(f"artifact.{k}"), value=_x(v))
        if file:
            ET.SubElement(props, "property", name="rr.file", value=_x(file))
        for k, v in c["properties"].items():
            ET.SubElement(props, "property", name=_x(k), value=_x(v))
        if c["status"] == "failed":
            ET.SubElement(tc, "failure", message=_x(c["message"])).text = _x(c["message"])
        elif c["status"] == "skipped":
            ET.SubElement(tc, "skipped", message=_x(c["message"]))
    tree = ET.ElementTree(root)
    ET.indent(tree)
    return '<?xml version="1.0" encoding="utf-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"
