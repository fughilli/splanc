# ciperf: CI and build critical-path observability

This tracks where CI and build wall time goes, so optimisation effort lands on the
critical path. The **CI & build critical path** Grafana dashboard
(`dashboards/ciperf.json`, uid `ciperf`) shows each pipeline's critical path over time,
and marks merges of optimisation PRs with an annotation.

| file                 | what                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ingest_ciperf.py`   | Collects Test / HITL / macOS runs from the GitHub API (stdlib). For each run it fetches jobs and steps, and parses the logs of the critical jobs: bazel elapsed time, critical path and process/disk-cache hits; `actions/cache` restore hit or miss; and, for HITL, per-test status, time and attempts plus the rig wait (`reserved ... waited=Ns`). It also collects merge-train PRs. Runs are cached per run, so a re-run only fetches new ones. `--seed` takes a previous dataset (path or URL). |
| `analyze.py`         | Builds the markdown report from a dataset. `--splice REPORT.md` rewrites the generated section of a hand-written report.                                                                                                                                                                                                                                                                                                                                                                             |
| `profile_summary.py` | Summarises a Bazel `--profile` JSON: wall, phases, critical-path items, mnemonics.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `publish.py`         | Writes the flat Grafana assets and uploads them to the `ciperf-data` release. `ci` takes a dataset; `local` takes the resgov profile index of the agent container.                                                                                                                                                                                                                                                                                                                                   |
| `gen_dashboard.py`   | Generates `dashboards/ciperf.json`. `--check` fails if the committed file is stale; `--push` pushes it to Grafana now.                                                                                                                                                                                                                                                                                                                                                                               |
| `optimizations.json` | The optimisation PRs to annotate once merged. A merged PR labelled `ci-perf` is annotated too.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `local_loop.sh`      | Agent container only: re-publishes the local build profiles whenever they change.                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Feeds

- **CI:** `.github/workflows/ciperf.yaml`, every 3 h. It seeds from `ciperf-state.json.gz`
  on the release, lists the last 3 days of runs, then re-uploads.
- **Local builds:** from the agent container, start the publisher once per container:
  `setsid nohup pi/hitl/observability/ciperf/local_loop.sh >/home/claude/ciperf-local.log 2>&1 &`

## Regenerate the report

```sh
d=pi/hitl/observability/ciperf
python3 $d/ingest_ciperf.py --days 14 --token-file <token> \
  --seed https://github.com/fughilli/splanc/releases/download/ciperf-data/ciperf-state.json.gz \
  --out /tmp/ciperf.json.gz
python3 $d/analyze.py /tmp/ciperf.json.gz --splice REPORT.md   # or --md - for the generated part alone
```

`analyze.py` also folds in the local Bazel profiles (`--profiles-index`). To profile one
build's critical path:

```sh
bazel build --profile=/tmp/p.json.gz ... && python3 $d/profile_summary.py /tmp/p.json.gz
```

## Caveats

- Rig wait (`waited=`) is only logged since 2026-12-18. Before then, a test's wall time
  includes the wait.
- Trains are derived from GitHub, not from the merge runner's log:
  - BUILT = the train PR was opened;
  - verdict = the last gating job ended;
  - MERGED = the last member merged.
- Cache "hit" means a restore found any entry, including an older one via `restore-keys`.
  The Bazel action hit rate is the real measure of cache quality.
