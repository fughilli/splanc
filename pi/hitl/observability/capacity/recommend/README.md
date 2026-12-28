# HITL capacity recommender: what exactly to add to the pool

The capacity model one level up answers "how many boards is each pool short?" from an
Erlang-C queue model. This directory answers the owner's follow-up: **which specific
build** (board type, analyzer, attenuator, which rig or colocation domain) cuts queue
time the most, and the most per dollar. For example:

> Mean queue time drops ~15% (90% CI 11–19%; p90 −22%) if you add two C6 DUTs in
> colocation domain ap:rig-2 (hitl-rig-2), each with a logic analyzer. Est. cost $76
> (lead ~7 days); mostly helps led_capture/wifi_cadence.

It is a **what-if replay**, not a formula. It replays real demand through the scheduler
the fleet is moving to, once on today's fleet and once on today's fleet plus each
candidate, and compares the same jobs.

## Pieces

| file                                             | what                                                                                                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.json`                                   | **owner-tunable** inputs: part prices and lead times (placeholders), labour rate, rig slot limits, candidate templates, pin generalisations, planned-demand overrides, the policy, search settings |
| `caprec.py`                                      | the library: fleet from `/status`, demand rules, candidates, replay, metrics, bootstrap, sentences                                                                                                 |
| `run_caprec.py`                                  | the CLI: `labels`, `bank`, `evaluate`, `publish`                                                                                                                                                   |
| `fleet_status_snapshot.json`                     | the rigs' `/status` on 2026-12-16, used when a rig cannot be reached                                                                                                                               |
| `test_caprec.py`                                 | unit tests; the replay test needs `SCHEDSIM_DIR`                                                                                                                                                   |
| `../gen_dashboard.py`                            | the "What to add to the pool?" section of the `hitl-capacity` dashboard                                                                                                                            |
| `.github/workflows/hitl-capacity-recommend.yaml` | the weekly refresh                                                                                                                                                                                 |

The simulator is **not copied**. It is the scheduler simulator in hitl-reserve
(`tools/schedsim`, PR #24), imported from a checkout (`--schedsim` or `SCHEDSIM_DIR`; the
workflow pins the merged commit 115c850). Interface used: `trace.build(resv)`,
`sim.Sim(trace, fleet, policy, scarce_penalty, seed)` with `.scarce_first`,
`.reserve_after`, `.run()`, `job["start"]`, `.intervals`, `sim.Unit` and `sim.serves`. A job
the fleet can never serve is dropped by the simulator at arrival (as the daemon rejects
it) and counted as unserved.

## The model

1. **Demand.** The rigs' `hitl-reserved` journals give each reservation: owner (the test
   name, or `hitl-harness` for tests that do not set one), requested type, capabilities
   and pins, priority class, request, activation and release times. `trace.py` turns them
   into jobs. A mesh test's n reservations become one job of n boards that must share an
   RF domain, with the hold time all members were active together. A shared group
   reservation (`shape=3x[...]`, since 2026-12-23) is read here (`caprec.shaped_jobs`),
   because `journal.py` would take it for a single board. The bank is the last
   7 UTC days, one trace per day. `labels` reads the `hitl_tests` CI logs so jobs owned by
   `hitl-harness` get their bazel target name ("which tests benefit").
2. **Fleet.** Each daemon's `/status` (units, types, capabilities), with one RF colocation
   domain per rig (`ap:<rig>`, its provisioning AP), as in hitl-reserve's
   `docs/design/colocated-scheduling.md`. `catalog.json` adds capabilities `/status` does
   not report yet (rig-4's XIAO U.FL boards) and leaves fenced rigs out (rig-3).
3. **Candidates.** Each template in `catalog.json` × each placement: a plain C6, a C6
   with a logic analyzer, an analyzer retrofitted to an existing C6, a XIAO pair with a
   programmable attenuator between them (its own RF sub-domain on rig-4, inside rig-4's
   AP domain), P4+C6 boards, a new Pi host rig with N slots (a new AP domain), phones.
   A C6 that would go over its rig's limit of C6s at a time (`/status`) says so: the replay
   assumes the limit is raised with it.
   Costs are summed from `parts` (and `labour`, if a rate is set). A candidate that needs
   more boards than the rig has free slots (`hosts.max_duts`) is not offered.
4. **Replay.** Every candidate's fleet replays every day through the **approved policy**
   (hitl-reserve PR #24, desk D-790/D-791): each daemon plans its own boards, clients
   queue on the rig quoting the earliest start, scarce capabilities are planned first,
   and a job gets a binding slot after waiting 30 min. Jobs keep their measured hold
   times and arrival times.
5. **Compare.** Per job, over the jobs both replays served: mean, p50 and p90 queue wait,
   overall and per request shape; waits over 1 h per day (starvation); jobs no board can
   serve; utilisation per board type and of the new boards; CI run wall-clock. Confidence
   is a 90% interval from a block bootstrap over (day, arrival hour) blocks, so a CI burst
   is resampled whole.
6. **Rank and search.** Each candidate alone, by reduction (impact) and by reduction per
   $100 (value). `recommendations` keeps the best-value size and placement of each kind
   of build (a reduction of at least `min_reduction_pct` whose 90% interval excludes
   zero). The **buying order** is greedy: add the best-value item, re-replay with it
   bought, repeat (`bundle_steps` deep, the `bundle_width` best-value candidates each
   step). The top recommendation and the bundle are also replayed at ×1.2 demand, on the
   `growth_days` days in the middle by job count: at ×1.5 the queue hardly drains.

## Output: `recommendations.json`

On the `hitl-capacity-data` release, next to `capacity.json`. For agents:

- `sentences[]`: plain-language recommendations in the owner's format, ranked, then the
  buying order.
- `recommendations[]`: the same as data: `describe`, `cost_usd`, `lead_days`,
  `mean_pct` (mean wait reduction), `ci_lo`/`ci_hi`, `p50_pct`, `p90_pct`,
  `per_100usd`, `benefits[]` (test, minutes saved per day, share), `ci_wall_delta_min`,
  `new_unit_util`, `per_day_pct`.
- `bundle.steps[]`, `candidates[]` (every candidate, `rank_impact`, `rank_value`,
  `no_demand`), `baseline`, `growth[]`, `bars[]`, `benefits[]`, `demand.tests[]` (per test
  shape and hold distribution), `demand.arrivals[]` (per day and class, CI runs), `window`,
  `fleet`, `assumptions[]`.

## Running

```bash
S=/path/to/hitl-reserve/tools/schedsim
cd pi/hitl/observability/capacity/recommend
SCHEDSIM_DIR=$S python3 test_caprec.py
# demand bank: journals from the rigs (read-only), CI runs and test labels from GitHub
GITHUB_TOKEN=... python3 run_caprec.py labels --repo OWNER/splanc --since 2026-12-09 --out labels.json
GITHUB_TOKEN=... python3 run_caprec.py bank --ssh hitl-rig-1,hitl-rig-2,hitl-rig-4,hitl-rig-5 \
    --days 7 --repo OWNER/splanc --labels labels.json --schedsim $S --out bank.json.gz
python3 run_caprec.py evaluate --bank bank.json.gz --schedsim $S \
    --status-hosts hitl-rig-1,hitl-rig-2,hitl-rig-4,hitl-rig-5 --out recommendations.json
```

**Keep the search small.** One fleet over 7 days costs about 3 min on a CI runner (16,000
jobs, December 2026), and the cost grows much faster than the number of jobs. All
seven days are replayed all the same: the busiest one is when boards are missing. With 22 candidates
the workflow hit its 90 min limit on every scheduled run. So `catalog.json` lists one size
per build (the buying order adds them up) and leaves out what never helped: an analyzer
added to an existing C6 (at most 1%), analyzers on P4 boards, and phones (their demand is
not in the bank). To ask about one of those, add its template and run `evaluate`. After
`time_budget_s` (100 min; the job's limit is 150) no further buying step or growth level
starts, so a result is always written. What was cut off is named in `skipped`, in the first
of the `sentences`, as a "NOT COMPUTED" row in the dashboard table it is missing from
(`bundle.steps`, `growth`) and as a warning on the run.

The weekly workflow reads `/status` over the tailnet and, when Tailscale SSH lets the CI tag
in, the journals too. Otherwise it reuses `caprec-bank.json.gz` from the release, scaled by
the change in daily demand board-hours that the capacity model measures live
(`--live-scale`, once the bank is 2 days old). **Refresh the bank by hand** (the `bank`
command, then upload it with `publish --upload-bank`) whenever the test mix changes a lot.
The dashboard shows when the journals were last read. A daemon endpoint that serves
reservation history (or the shaped-reservation registry work in hitl-reserve) would make
this automatic.

## Assumptions and limits

- **Open loop.** Jobs arrive at their measured times. In reality a CI suite submits later
  tests once earlier ones finish (bazel's test concurrency), so shorter waits would also
  pull later arrivals forward. The CI wall-clock estimate is conservative for that reason.
- **Each day replays from an empty bench.** Work spilling past midnight is not carried
  over.
- **Only served demand.** Requests that timed out or were cancelled before getting a
  board are not replayed (`trace.py` drops them), so a stressed pool's demand is
  understated.
- **No concurrency caps, no flakes.** Daemon `--max-concurrent` caps, client timeouts,
  retries, broken boards and AP airtime contention from more DUTs per AP are not
  modelled. More boards on one AP may cost some flake rate that the replay cannot see.
- **No demand, no benefit.** Capabilities no measured test requests (the programmable
  attenuator, P4, phones: the phone daemons' journals are not readable from CI) earn
  nothing. They are still listed, marked `no_demand`. To value a planned test, enable
  `demand_overrides` in `catalog.json`.
- **Pins stay pins**, except the CI tests in `generalize_pins`. An agent debugging one
  specific board is not helped by a new board.
- **Prices are placeholders.** The ranking by value moves with them; ranking by impact
  does not.
- The interval covers demand variability over the replayed days, not model error.
- The policy is the approved design, not today's daemon. Recommendations assume
  hitl-reserve's planner ships (PR #24's rollout).
