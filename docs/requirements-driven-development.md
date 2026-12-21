# Requirements-driven development

This repo practises **requirements-driven development (RDD)**: every requirement
is written down in a machine-readable model, modules annotate the requirements
they implement, tests declare the requirements they verify, and CI aggregates
the test results into a report that shows, for the whole model, whether each
user need is **validated**, each requirement **verified** and each risk
**controlled** (FUG-88, FUG-89).

The tooling is [rules_requirements](https://github.com/Studio-Fug/rules_requirements)
([documentation](https://studio-fug.github.io/rules_requirements/)), a
standalone Bazel ruleset extracted from this repo. This page covers how splanc
uses it; the rules_requirements docs cover the model, verdicts and tools in
depth.

## The model

The source of truth is [`requirements/requirements.yaml`](../requirements/requirements.yaml):

| Kind                | Prefix  | Meaning                                                          | Status question                         |
| ------------------- | ------- | ---------------------------------------------------------------- | --------------------------------------- |
| User need           | `UN-`   | What a user must be able to do.                                  | **Validated?** (rolls up its PRs)       |
| Product requirement | `PR-`   | A verifiable requirement; `satisfies` user needs.                | **Verified?** (its tests, at its rigor) |
| Risk                | `RISK-` | A failure mode, with `severity`, `likelihood`, `residual`.       | **Mitigated?** (rolls up mitigations)   |
| Mitigation          | `MIT-`  | A risk control measure: `mitigates` risks, `implemented_by` PRs. | **Verified?** (rolls up its PRs)        |

FUG-88 stated each risk's mitigation as prose; each is captured as a
mitigation `MIT-n` (for `RISK-n`) implemented by a `category: risk-control`
product requirement (PR-26..37) that tests verify like any other PR. The
`config:` section keeps splanc's `PR-` prefix for requirements.

```yaml
requirements:
  - id: PR-34
    title: Pin the wire schema with cross-language conformance tests
    category: risk-control
    satisfies: [UN-3, UN-4, UN-6, UN-7]
    modules: [shared/protocol, pi/server, pi/reconstruction, web, solver]
    verified_by: ['//web:proto_test'] # coarse, per-target traceability
mitigations:
  - id: MIT-9
    title: Pin the wire schema with cross-language conformance tests
    mitigates: [RISK-9]
    implemented_by: [PR-34]
```

`bazel test //requirements:model_test` fails on any malformed entity, bad id,
dangling reference, orphaned requirement, unsatisfied need or uncontrolled
risk. It is also the evidence for PR-23 and PR-25 (the model and its coverage
gate), which cite it in `verified_by`.

## Design principles

Principles are cross-cutting: no single requirement owns them. Requirements
and reviews cite them, and each has measurable proxies tracked over time.

- **Structural concision.** Prefer one mechanism per job, one role per host,
  and the fewest distinct moving parts. A new mechanism for a job that
  already has one has to replace the old one, not sit beside it. Proxies:

  - **workload classes per host = 1** for every host (agents, validation and
    an operator's personal stack never share a machine; PR-46);
  - **distinct mechanisms per function** (for example, ways to land a PR,
    deploy a rig or reclaim disk), counted per function. The count should only
    go down.

  The current baseline is in
  [infra-risk-analysis.md](infra-risk-analysis.md#structural-concision-baseline).

The infrastructure needs behind these (UN-10, RISK-13..16) are scored and
ranked in [infra-risk-analysis.md](infra-risk-analysis.md).

## Annotating code and tests

Each module's `BUILD.bazel` docstring names the PRs it implements with an
`@rr(...)` annotation:

```python
"""pi/led_driver — SK9822/APA102 Gray-code pattern driver.

@rr(PR-11): implemented in this package (see requirements/requirements.yaml)
"""
```

Python tests declare the ONE requirement they verify with a marker
(module-wide via `pytestmark`, or per test), optionally with the rigor they
provide:

```python
pytestmark = pytest.mark.requirements("PR-13", level="hitl")
```

`@pytest.mark.rr(...)` is the same marker under its rules_requirements name.
Each package's `tests/pytest_main.py` delegates to
`rules_requirements.hooks.pytest_runner`, which writes JUnit to
`$XML_OUTPUT_FILE` with a `<property name="requirement">`; add
`@rules_requirements//python` to the `py_test`'s `deps`. A marker naming two
ids is quarantined (see below).

The on-hardware harness ([`pi/hitl/harness/hitl_e2e.py`](../pi/hitl/harness/hitl_e2e.py))
runs as a `CheckPlan` (from `rules_requirements`): ordered _steps_ (flash, provision, the
WebSocket session), which verify nothing by themselves, and _checks_, each one
JUnit case `hitl_e2e.<step>::<check>` that verifies exactly one PR (level
`hitl`; the steps, checks and their PRs are in
[`e2e_phases.py`](../pi/hitl/harness/e2e_phases.py)). Each case is stamped with
the firmware bundle (name and content hash) / DUT git SHA / board so stale
evidence is detectable. A device failure (a check failing, no device URL after
provisioning, the DUT unreachable from the rig) fails the check that raised and
every planned check that never ran ("not reached"), each against its own PR; a
timeout, or ssh dropping during a step's command on the rig, counts too, since
it cannot be told apart from a hung or failing DUT. Rig or setup trouble fails
no PR: anything during setup (reserving the rig, WiFi credentials, checking the
invocation and the bundle) and, afterwards, reservation and tunnel errors,
scp's exit 255, the reachability probe failing to reach the rig, or an
interrupt. It is recorded as one untagged `hitl_e2e::rig` case (an untraced
failure), and the checks that never ran are skipped, so their PRs read neither
VERIFIED nor FAILED from that run.

`bazel run //requirements:check_annotations` scans the tree and fails on any
annotation naming an id that does not exist.

## One test case, one requirement

A test case verifies **at most one** requirement. A set of test cases may
together verify one requirement, but no case counts toward two (FUG-89). So
every verification record is unambiguous: one case's result is evidence for
exactly one requirement, and the impact of a change on the verdicts is exact.

This is splanc's own policy, stricter than the standards its process follows.
IEC 62304 (§5.1.1 traceability in the development plan, §5.2.6 verifiable
requirements, §5.7 system testing), ISO 13485 (§7.3.6 verification records)
and ISO 14971 (§7.2 verification of risk controls, the MIT→PR links here) ask
for traceability from requirements and risk controls to tests, not for a
one-to-one mapping from test cases to requirements. The stricter rule is
deliberate.

**The model owns attribution** (`attribution: model` in `requirements.yaml`).
A requirement's `verified_by` claims the test cases it owns, and the claims of
different requirements must be disjoint:

```yaml
verified_by:
  - { target: //web:flashUsb_test, cases: ['*'] } # every case of the target
  - { target: //firmware/fps:fps_test, whole: true, reason: 'a plain rust_test: one Bazel result' }
  - target: //web:costModel_test # named cases only
    cases:
      - 'costModel::estimateFrameTime scales shade cost by led_count and reports a budget fraction'
      - 'costModel::confidenceOf colorizes by fit likelihood'
  - target: //pi/hitl/harness:e2e_netstack
    cases: ['hitl_e2e.websocket_checks::*'] # '*' is the only wildcard; '\*' is a literal *
```

A target with no per-case output (a plain `rust_test`, a HITL script that writes
no JUnit) can only be claimed `whole: true`, with the reason; a bare label is an
error (`bare-target-reference`). `config.variants` groups targets that run the
same test code (fx_bench and led_capture with and without the JIT), so one case
cannot get two owners across them.

Case names are the paths `rr cases --evidence bazel-testlogs --target <label>`
prints (`<module>::<test>` for pytest, `<file>::<title>` for node:test,
`<suite>.<step>::<check>` for the HITL CheckPlan). In-code tags (pytest
markers, `[rr:PR-n]` in a node:test title, `rr::verifies!`, `RR_VERIFIES`)
stay as single-id cross-checks: a tag that disagrees with its claim is a
`tag-mismatch` warning, and a tag on a case nobody claims is `unclaimed-tag`.

What enforces it:

- `rr validate` (`//requirements:model_test`) fails when two claims can select
  the same case (`shared-case`).
- `rr report` quarantines a case whose evidence names two ids, or that two
  claims select: it counts for nobody, every requirement it names reads
  INVALID, and the report exits 3.
- The verification sets are pinned in
  [`requirements/verification.rrlock`](../requirements/verification.rrlock):
  CI's `rr sets check` fails when a claimed case disappears, a new case joins
  a set, or an owner changes, so a rename or a deleted test is never a silent
  drop.

**A new test needs a claim, not just a tag.** Add its case (or a glob that
covers it) to the requirement's `verified_by`, run the suites, then re-lock:

```sh
bazel test //...      # writes bazel-testlogs
bazel run @rules_requirements//python:rr -- sets lock \
  --model requirements --evidence "$(readlink -f bazel-testlogs)"           # prints the diff
bazel run @rules_requirements//python:rr -- sets lock \
  --model requirements --evidence "$(readlink -f bazel-testlogs)" --write   # updates the lock
```

Review the lock diff like a golden file. Lock drift never turns `main` red
(that would pause the merge queue for every PR): on `main` the Test run's
traceability-report job reports it as a warning and in its job summary, and on a
pull request it fails that job, which is not a required check. Until 2026-12-28
(`RR_LOCK_GRACE_UNTIL` in test.yaml) it only warns everywhere, so PRs written
before the lock existed are not flagged. HITL cases can only be re-locked from
a HITL run's `hitl-traceability-evidence` (pass both evidence directories);
never pass `--allow-removals` with one lane's evidence only. The history of
the migration (the per-case ownership worksheet,
[`requirements/attribution.rrplan`](../requirements/attribution.rrplan)) is in
[the design](design/fug-89-case-ledger-v2.md) and issue #244.

## Verification rigor, staleness, cost pyramid, work queue

A passing test is not automatically enough: each PR's `method` names the rigor
its verification demands (`analysis < simulation < sil < hil < hitl`, plus
`inspection`; default `simulation`) and evidence carries the rigor it provides.
Hardware PRs covered only by simulation read **UNDER-VERIFIED** — real
verification debt made visible. Evidence recorded against a different
`--current-build` identity is **STALE**; a `hil`/`hitl` PR whose only evidence is
physical violates the **cost pyramid**; and every gap lands in a machine-readable
**work queue** routed `autonomous` (≤ `sil`: an agent can close it) or
`human-gate` (needs a bench or a person). See
[Concepts](https://studio-fug.github.io/rules_requirements/concepts.html) in the
rules_requirements docs for the exact semantics.

Most suites write per-case JUnit (pytest, the web `rr_node_test` runner, Rust
`rr_rust_test`, firmware `rr::RunCases`), so `verified_by` selects cases. A
target that only produces Bazel's single synthetic result (most HITL harness
scripts) is claimed whole, by one requirement.

## The report

CI's `traceability-report` job in [`.github/workflows/test.yaml`](../.github/workflows/test.yaml)
runs the suites, checks attribution (`rr validate --known-targets`, which also
catches a claim naming a target that no longer exists, and `rr sets check`
against the lock), then:

```sh
bazel run @rules_requirements//python:rr -- report \
  --model requirements \
  --evidence "$(readlink -f bazel-testlogs)" \
  --current-build dut_git_sha="$GITHUB_SHA" \
  --lane software --lane-targets lane.txt \
  --scan --root . \
  --queue-out traceability-queue.json \
  --json traceability-report.json --md traceability-report.md \
  --html traceability-report.html
bazel run @rules_requirements//python:rr -- check-report traceability-report.json
```

`lane.txt` lists the targets the software lane runs (`tests(//...)` minus
`manual`), so a HITL member reads "out of lane" there rather than missing, and
`rr check-report` re-proves from the JSON alone that no case has two owners.

The HTML, JSON, Markdown (also added to the job summary) and queue are uploaded
as the `traceability-report` artifact.

The reports are published at
**<https://fughilli.github.io/splanc/traceability/>** after every Test or HITL
run on `main` ([`.github/workflows/traceability-site.yaml`](../.github/workflows/traceability-site.yaml)):
the page is the combined report (the latest main Test run's software evidence
and the latest main HITL run's hardware evidence against the model), with each
run's own report under `software/` and `hitl/`, and the JSON report and gap
queue next to them. Hardware evidence stamped with a different commit than the
published one counts as STALE there, so right after a push (the Test run lands
before that commit's HITL run) requirements that only hardware verifies read
under-verified until the HITL run for the same commit finishes; the banner says
when this is the case. The combined report is the authoritative verdict: it is
the only one that sees both lanes of a verification set. The site build runs
`rr check-report` on it and flags a failure as a workflow warning (the site
publishes; the Test run's report is the gate).

HITL tests only run where the rigs are reachable, so the HITL workflow
([`.github/workflows/hitl.yaml`](../.github/workflows/hitl.yaml)) publishes its
own `hitl-traceability-report` from the on-hardware run: each e2e check is a
case verifying one PR at level `hitl`, stamped with the firmware bundle and DUT
commit (`GITHUB_SHA`). It reports as the `hitl` lane (`--lane hitl`), so
members of software targets read "out of lane" there. Both workflows' evidence
artifacts keep the earlier attempts of retried tests
(`test_attempts/attempt_N.xml`) beside the final `test.xml`: rr merges them, so
a case that failed and then passed on a `--flaky_test_attempts` retry reads
_flaky_ (UNDER-VERIFIED by the default `flaky: under-verify` policy) instead of
clean. Rig trouble is recorded as skipped, never failed, so infrastructure
retries do not count as flakiness.
Read the two reports together: the software report carries the
simulation-level evidence and the HITL report the `hitl`-level evidence, so a
PR that is UNDER-VERIFIED in one can be VERIFIED by the other. Under v0.3 a
requirement's verification set spans both lanes, so in either lane's own report
it can read INCOMPLETE ("out of lane"); the combined report is the full
verdict. HITL harness targets nobody claims (fx_bench, led_capture,
video_stream, ...) count for nothing; their failures appear as untraced
failures.

## Editing the model in the browser

```sh
bazel run //requirements:editor   # then open http://localhost:8080/
```

opens the rules_requirements [web editor](https://studio-fug.github.io/rules_requirements/guides/web-editor.html)
on `requirements/requirements.yaml`, reading test evidence from `bazel-testlogs`:

- **Author and edit** needs, PRs, risks and mitigations in forms; edits are
  small, comment-preserving YAML changes, verified before anything is written,
  so they review like hand edits.
- **Trace** each item both ways, on a graph coloured by verification status,
  down to the `@rr(...)` annotations and tests that implement and verify it.
- **Version**: diff the model between branches, tags and commits, tag
  baselines, and commit model changes (only the model files).
- **Review with agents**: a deterministic completeness check (untraced PRs,
  unverified or under-verified PRs, uncontrolled risks, stale evidence), and
  Claude-backed reviews — does a test really prove its PR, does a PR really
  enforce its mitigation, which hazards are missing. Findings become notes on
  the model (`kind: gap` / `todo` / `question`) or new entities, ready to drive
  the next implementation cycle. The Claude-backed reviews use the `anthropic`
  SDK from splanc's Python lock, with Claude credentials from the environment
  you `bazel run` the editor in: `ANTHROPIC_API_KEY`, or an `ant auth login`
  profile. Without credentials the deterministic completeness check still
  works (the Claude-backed reviews fail with an authentication error).

It binds to localhost only and edits your checkout.

## Recipes

- **Add a requirement:** add a `PR-…` entry (with `satisfies` and `modules`),
  add it to the implementing module's `@rr(...)` line, claim its test cases in
  `verified_by` (and tag each with that one id), and re-lock. Run
  `bazel test //requirements:model_test` and
  `bazel run //requirements:check_annotations`.
- **Add a risk + mitigation:** add the `RISK-…`, a `MIT-…` that `mitigates` it
  and is `implemented_by` a `category: risk-control` PR, and mark the tests that
  verify that PR.
- **Find gaps:** open the report (or `traceability-queue.json`) —
  `UNVERIFIED`/`UNDER-VERIFIED` PRs and `OPEN` risks are the work list.
