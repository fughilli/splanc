# HITL lane verdict and flake budget

The HITL lane (`.github/workflows/hitl.yaml`) runs every `hitl`-tagged test with
`--flaky_test_attempts=3` on a shared, contended bench. `hitl_verdict.py` turns that
run into the job's result.

## Verdicts

| verdict     | when                                                                      | gates? |
| ----------- | ------------------------------------------------------------------------- | ------ |
| PASS        | passed, every attempt                                                     | —      |
| FLAKY       | passed on a retry after a failing attempt of its own                      | no     |
| FAIL        | at least one failing attempt, and no attempt passed                       | yes    |
| RIG_DOWN    | any attempt hit a rig availability failure, even if a later one passed    | yes    |
| QUARANTINED | listed in `quarantine.toml`; runs and reports PASS/FAIL (not if RIG_DOWN) | no     |

A down or broken rig fails the job. It is never re-queued or skipped: a power cut or
a lost network link is an outage to fix (battery backup, a durable connection), and
hiding it lets the bench rot (owner rule, 2026-12-04). The summary names every rig
that failed (`Rig availability failure on: …`) and each RIG_DOWN row says which class
and rig. RIG_DOWN gates even when a retry later passed on another rig, and even for a
quarantined test: quarantine excuses a test's own flakiness, not the bench.

A rig availability failure (`verdict_core.classify_attempt` -> `rig`) is:

- the reservation never activated, i.e. any of hitl_client's give-ups
  (`did not activate …`): the CI deadline (`HITL_DEADLINE`, `ci_deadline`), a
  stalled queue (`queue_stalled`), an unhealthy rig (daemon unreachable,
  `rig_unreachable`; or no unit can serve the request, `no_unit_can_serve`), the
  safety cap or a fixed timeout (`reservation_timeout`); or it was released before
  activating (`released_before_activating`);
- no reachable rig had a matching unit, including every candidate rig being
  unreachable (`no_matching_unit`);
- the rig's ssh or tunnel failed (`could not probe DUT … from the rig (ssh …)`,
  `tunnel … did not come up`, `rig_ssh`), or its daemon answered with an HTTP error
  (`rig_http`);
- the reserved rig serves no AP (`no_ap`; the drivers print
  `FAIL: the rig serves no AP (rig <url>)` via `provision.no_ap`, never SKIP). Unpinned
  reservations are routed away from rigs without an AP, so reaching one is a broken rig
  or a routing bug, and both must be loud;
- bazel killed the test while it was still queued (a `queued:` line, no `reserved:`,
  `killed_while_queued`).

A DUT that won't boot, join Wi-Fi, lease, open its socket, or that drops off the
network is an ordinary FAIL: that can be the firmware under test, and it counts
against the test's flake budget. So is a **failed flash or provisioning of the DUT**
(owner decision, 2026-12-04): the drivers report it as `[tag] FAIL: flash failed …` /
`FAIL: provisioning failed …` (`provision.setup_failed`, `provision.check_flash`) and
exit non-zero, never SKIP, and the DUT serial log is printed and uploaded
(`hitl-serial-logs`) as for any failure. A driver may not ignore `hitl-flash`'s exit
status (that would test whatever image was already on the board); a unit test fails
if one does, or if one logs a flash/provisioning failure as a SKIP.

**No HITL test SKIPs** (owner decision D-648, 2026-12-10: "Fail them all"). A test that
can't grade a provisioned DUT FAILS, with a reason that says which, the same as a down
rig: no baseline connection, a reset that never reconnects (too few observed boots in
rejoin_loop included), a BLE scan or transport that never sees the board, a rig with
no reachable time server (clock_sntp), a flash with auto-suspend off (flash_render), a
phase that didn't run, and a rig that advertises no serial-derived DUT names
(rig_isolation, which now reserves only units with the discovery `chip:<soc>`
capability, so a hand-named bench is routed away instead). Drivers report it with
`provision.ungraded(tag, why)` or their core's FAIL reasons, and exit 0 only on PASS.
A unit test fails if a driver or core grades one of these SKIP / exit 0 again. The
one grade left that doesn't fail by itself is ble_rename's INCONCLUSIVE: a rename
latency the scan could only bound from above, on a side phase, while the new name did
reach the air. If its core phase (adv) is inconclusive, the run FAILS.

A failure marker in the test's own output (`AssertionError`, `FAIL`, `verdict=FAIL`,
`PROBLEM:`, `off-margin`) always makes the attempt a test failure, unless the line is
itself the reserve error the harness reports.

A logic analyzer that stops without data twice in a row (`analyzer stopped without data
on <rig>`) is a test failure too, and gates like one, but under its own name: the test never
saw the lamp's LED signal, so it says nothing about the lamp. If the test had already failed
before that, the failure keeps the test's name.

## Merge trains

The merge runner tests PRs in trains, each built on the one ahead (`mergetrain/<id>` PRs).

**What a train tests.** Its diff is taken against the commit it was built on, not main
(`train_base.py`): the tip of the nearest train ahead that runs HITL, or, with none ahead, the
last main commit such a train landed. The runner names it in the PR body (`Base-commit: <sha>`).
Without a usable base the diff is taken against main, as for any PR.

**Why that covers everything that reaches main.** Say main is covered up to commit B, and train T
was built on B.

1. A test T skipped has the same inputs on T's tree as on B's (that is what the selection
   establishes), so its result on B's tree stands. T ran the others. So T passing covers T's tree.
2. T merges only after the train that produced B has passed and merged. If that train fails, is
   rebuilt or changes, the runner rebuilds T on something else and tests it again.
3. A change that lands without HITL (a `nohitl` train, a merge by hand) covers nothing, so the base
   stays behind it: the next train's diff includes it.

By induction every change on main went through a selection that saw it.

**Skipping main's repeat of the suite** (`train_gate.py`) rests on the same chain, and checks it
instead of trusting the runner. T vouches for main's tree only if the tree is T's, T's own
`hitl_tests` passed, and T's base is covered: a train that passed HITL was tested on the base's tree,
that train's base is covered in turn, and so on back through the train PRs the gate reads. Where they
end, the last base must be a tree main has had. A train known not to have passed breaks the chain, and
the suite runs. So does any error. Commits are compared by tree, not sha: a train is built on the
runner's own copies of the commits ahead, which reach main as different (squash) commits.

A later train can also land a red one ahead of it. When that one failed on rig trouble only, and the
later train is green on a run that holds every test both selected, the runner lands their members
together, on exactly the later train's tree. If the later selection lacked tests, an extra train PR on
that same tree runs them first. A missing test, a real failure or another tree refuses it. The red run
is no evidence and stays red. The runner names what was covered in the later train's body (`Covers: #N`,
`Extra-run: #M`), and the gate then asks for no passing run of N, but for one of the later train and
one of M on its tree.

**After a `nohitl` train** main's own run tests what no train has: the gate looks back for the newest
commit of main that the trains cover, and the run selects its tests by the diff since then. Usually
that is none, and no board is booked. If there is no such commit within the last 40, or on any error,
every test runs. The run reserves boards in the `dev` class, so trains and PRs go first; a failure is
still main's and pauses merges. The next push to main cancels it if it is still going
(all pushes share one concurrency group). Nothing is lost: the next hardware train's base stays
behind the `nohitl` change (3. above), so its selection covers it, and so does the next push's.

**A repeated job runs only what is open** (`repeat_run.py`, pull requests only). "Re-run failed
jobs" tests the same commit again, so a test that an earlier attempt of the run passed (PASS or
FLAKY) stands and books no board. The others run: failed, rig down, never got a board, or missing
from the earlier verdict. The new `hitl-verdict` holds both, and the summary lists the tests not
repeated. If the earlier verdict can't be read, everything runs. Runs on main always run everything.

**What this does not catch.** An input the selection can't see (that is what `overrides.toml` is
for), and a flaky failure that happened to pass. The full run on main every 6 hours is the backstop
for both; it always runs every test.

## Flakes

A test that fails and then passes on a retry (`--flaky_test_attempts`) is **FLAKY**
(owner decision, 2026-12-04: "mark flaky but pass"). The job passes, but the flake is
never silent:

- the verdict row reads `pass (flaky)` with the failing attempts' classes;
- the job prints `::warning title=HITL flaky <test>::passed after N failing attempt(s) (…)`,
  which shows on the run and the PR's checks;
- the step summary lists every flake ("Flaky: N test(s) passed only on a retry") with
  its failing attempts;
- `hitl-flakes.json` (in the `hitl-verdict` artifact) holds one record per flake: the
  test, each failing attempt (number, bazel status, class) and the attempt that passed.
  The DUT serial logs of the failing attempts are in `hitl-serial-logs`.

A quarantined test that flaked is listed too. A rig availability failure is never
downgraded to FLAKY: it stays RIG_DOWN and gates.

### Bench incidents

A unit that was broken in a way the test's own output can't show (a wrong-chip unit, a
mis-cabled board) goes in `infra_incidents.toml`: its id, the unit names, the rig, the
UTC window and what fixed it. Every attempt on such a unit is graded a rig failure
(`infra:<id> on <rig>`), so it is never a test's FLAKY or FAIL and is never filed;
`flake_report.py` counts it with the rig failures, outside the flake budget; and
`ingest_hitl_metrics.py` drops its rows from the HITL performance data (on every
ingest, so an entry added after the fact scrubs rows already ingested). The first entry
is rig-4's three ESP32-C5 boards that ran as `c6-*` units on 2026-12-21 06:18-07:47Z.

### Filing (D-647)

Flakes are filed automatically, one GitHub issue per flaky test, by the workflow's
"File HITL flakes" step (`file_flakes.py`; the policy is `flake_issues_core.py`, unit
tested in `//pi/hitl/tests:hitl_test`):

- the issue is titled `HITL flaky: <label>`, carries the `hitl-flaky` label (created on
  first use) and a hidden `<!-- hitl-flaky: <label> -->` key, so re-titling it is fine;
- a repeat while it's open is a **comment** on it (the oldest open one if there are
  duplicates), not a new issue; once it's closed, the next flake opens a new issue that
  links the closed one;
- each issue/comment has the run link, event, ref and commit, every failing attempt
  (status, why, rig, DUT unit, reservation), the attempt that passed, and the
  `hitl-serial-logs` artifact link with the attempt's log file names;
- only the post-merge push to main, merge-queue runs and workflow_dispatch runs of main
  file. A PR run tests code that hasn't landed and may itself be the cause, so its flakes
  stay in its summary. The job needs `issues: write` for this; a filing error shows on
  the run but doesn't fail the tests.

Run it by hand with `python3 pi/hitl/ci/file_flakes.py --flakes hitl-flakes.json
--dry-run` (with GITHUB_TOKEN/GITHUB_REPOSITORY set, it reads the existing issues too).

## Board time budget

A pool test may hold a board for 15 minutes per suite (`BOARD_BUDGET_MIN` in
`verdict_core.py`), its wait for the board not counted. A passing test above that gets a
`HITL board time` warning on the run (it doesn't gate): run its steps in one reservation,
or limit it to the changes it tests with `[gated]` in `overrides.toml`. Tests already listed
under `[soak]` or `[gated]` are not flagged.

## Flake budget

Measured with `flake_report.py` over the trailing 7 days of hitl.yaml runs (main
pushes, the periodic dispatch runs, PRs and merge groups), counting only the test's
own attempts (rig availability failures fail the job, but they are the bench's, not
the test's):

- **attempt failure rate** = own failing attempts / own attempts;
- **flaky runs** = runs where the test failed and then passed on the same commit
  (proof the failure isn't the change under test);
- **red runs on main** = push/dispatch runs where every attempt failed on its own.

A test is a **quarantine candidate** when all of:

1. at least 20 own attempts in the window (enough data), and
2. at least 3 flaky runs (it fails without a code change), and
3. an attempt failure rate of 20% or more, **or** at least 2 red runs on main.

The lane's budget is an own-attempt failure rate under 5% per test; anything
above that is worth an issue even below the quarantine bar.

Quarantining is a reviewed change to `quarantine.toml`: every entry names the test,
the reason (with the numbers), an issue, an owner, the date and a review date at
most 14 days out. Quarantined tests keep running, so the data keeps coming. **Exit**
when a fix has landed and the test has had 20 consecutive runs without a failure of its
own, or re-decide at the review date (the verdict summary flags entries past it).
Never quarantine a test whose failures started with a specific change: that's a
regression, revert or fix it.
