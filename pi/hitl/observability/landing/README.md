# landing: feature work, landing ETAs and the HITL planner

The **Feature work, landing ETAs & HITL planner** Grafana dashboard
(`dashboards/hitl-landing.json`, uid `hitl-landing`) answers three questions:

1. **What feature work is outstanding?** Every open PR is grouped by feature (keyword
   rules on its title and branch, `publish.FEATURES`). Each row shows its desk project,
   CI on its head, whether it needs HITL, its place in the merge-train queue, and the
   stack it sits on.
2. **When will it land, given the HITL congestion?** ETAs come with p10/p50/p90 bands.
   A backtest against today's merges shows how far off they were.
3. **What does the hitl-reserve planner do?** Each shadow rig's plan is compared
   with what actually ran: planned vs actual waits, the cases where the plan and
   greedy FIFO disagree, and a plan-vs-actual Gantt.

| file               | what                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runlog.py`        | Parses the merge-train runner's log (`mergeq.runner.out`) into dated events, trains and per-PR state at any time.                                                   |
| `model.py`         | The estimator, a Monte Carlo replay of the runner with rates measured from its log, plus `backtest()` and `score()`.                                                |
| `planner.py`       | Plan vs actual per reservation from the `hitl_schedule_event` series (`/metrics/schedule`): waits, slip, inversions, the Gantt rows.                                |
| `sources.py`       | I/O: the runner's files, the GitHub GraphQL PR list, rig `/status` `/quote` `/schedule`, Prometheus through Grafana, the review desk (project names only), uploads. |
| `publish.py`       | `queue` (agent container) and `planner` (anywhere with a Grafana token). Both write flat JSON assets to the `landing-data` release.                                 |
| `gen_dashboard.py` | Generates the dashboard. `--check` fails if the committed file is stale; `--push` pushes it now.                                                                    |
| `local_loop.sh`    | Agent container: runs `publish.py queue --upload` every 10 min.                                                                                                     |
| `test_landing.py`  | Unit tests (synthetic logs and scrapes, fixed seeds).                                                                                                               |

## The estimator

The estimator replays `mergetrain.py` 400 times from the current queue:

- A train is the next K eligible PRs in `mergeq.txt` order. A PR boards only once its
  parent has merged or is boarding.
- At most 3 HITL trains run in the speculative chain at once, and only the head
  merges.
- A train's time from BUILT to verdict is drawn from recent trains. A train that is
  already running is drawn conditional on the time it has already run.
- A train is cancelled at the measured rate when a member's head moves or main
  moves. Its members go back to the queue, and one of them waits for a CI gate.
- A red train is bisected at the head of the chain. A real culprit, at the measured
  rate, fails for good. Every train behind a red or cancelled train is cancelled.
- Each merge pushes the measured number of waiting PRs into CONFLICT. Each waits a
  measured rebase time, then a CI gate.

Three variants are fitted and backtested. `pooled` uses 7 days of trains, `recent`
uses 24 h, and `congestion` scales durations by the fleet's HITL queue depth now.
The dashboard headlines the one with the lowest error today. Its parameters and
the backtest scores are on the dashboard.

## Feeds

- **Queue, ETAs, backtest (`landing-*.json`):** from the agent container. Start the
  publisher once per container:
  `setsid nohup pi/hitl/observability/landing/local_loop.sh >/home/claude/landing-local.log 2>&1 &`
- **Planner (`planner-*.json`):** `.github/workflows/hitl-landing.yaml`, every 30 min.
  It uses the "Grafana" environment's `GRAFANA_TOKEN`. To run it by hand:
  `GRAFANA_TOKEN=... python3 publish.py planner --out /tmp/p`.

## Caveats

- The backtest sees only what the runner logged. A PR waiting for CI on its head,
  with no log line yet, is invisible at that snapshot. A PR that has waited for a
  day without boarding is treated as not eligible.
- The runner's log times are UTC without a date. Dates come from the train ids
  (`TRAIN 1221-…`) and from day rollovers.
- Plan vs actual exists only for rigs in `--planner=shadow|on`, and only from when
  they switched. In shadow the plan is recomputed from what greedy actually did.
  An inversion therefore shows that the two policies disagree. It does not measure
  what `on` would have achieved over a whole day; the hitl-reserve schedsim replay
  does that.
- Gang shapes appear only after the shaped-reservation client (#885) lands. Until
  then every request is one board.
