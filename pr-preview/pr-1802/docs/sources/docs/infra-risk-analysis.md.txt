# Infrastructure risk analysis (UN-10)

This page scores the risks to the infrastructure that builds, validates and
runs Splanc, and ranks the candidate mitigations into a recommended order of
work. It backs RISK-13..16 and MIT-13..16 in
[`requirements/requirements.yaml`](../requirements/requirements.yaml) (see
[requirements-driven development](requirements-driven-development.md)).

Like [infrastructure.md](infrastructure.md), this page names roles, not hosts,
and gives no host names, addresses, credential names or access-control rules.
The detailed inventory behind each finding is kept privately.

## Method

Scores use the model's scales, the same as RISK-1..12:

| Severity   | Index | Likelihood | Index |
| ---------- | ----- | ---------- | ----- |
| negligible | 1     | rare       | 1     |
| low        | 2     | unlikely   | 2     |
| medium     | 3     | possible   | 3     |
| high       | 4     | likely     | 4     |
| critical   | 5     | certain    | 5     |

**Score = severity index x likelihood index** (1..25), the rules_requirements
risk score. Likelihood is estimated from incidents seen in operation (merge
queue log, rig journals, host disk reports, agent notes) up to 2026-12-21.
Where there was no incident, it is estimated from the exposure. Effort is in
agent-days of work, plus operator time where hardware has to move.

## Risks

| Risk                                                                  | Severity | Likelihood | Score  |
| --------------------------------------------------------------------- | -------- | ---------- | ------ |
| [RISK-13](#risk-13) Agent workload compromises/degrades personal env. | high     | likely     | **16** |
| [RISK-14](#risk-14) A credential leaks across roles                   | critical | possible   | **15** |
| [RISK-15](#risk-15) Resource exhaustion fails/falsifies validation    | medium   | certain    | **15** |
| [RISK-16](#risk-16) An infrastructure deploy kills running validation | medium   | likely     | **12** |

### RISK-13

**An agent workload compromises or degrades an operator's personal environment.**

- **Exposure.** One machine runs three workload classes:

  - the agent container (builds, design work, merge queue runner);
  - a HITL reservation daemon (an iOS bench and its DUTs);
  - an operator's personal apps.

  An agent credential logs into an operator account on that machine. The
  agent's network identity is the operator's, so network policy cannot tell
  the two apart.

- **Incidents.** On 2026-12-21 the host disk was down to 5% free. The operator
  had to ask for 20 GB to be freed. The agent workspace share was 92% full.
  No compromise is known.
- **Severity high:** personal data and accounts are in reach. **Likelihood
  likely:** the degradation half has already happened.

### RISK-14

**A credential leaks across roles.**

- **Exposure.**
  - About 28 secrets sit in one store that every agent process can read, with
    no split by role. They include payment and billing secrets and an
    operator's repository token with admin reach.
  - One SSH key serves several hosts and roles.
  - One root key opens every rig.
- **Incidents.** A bench Wi-Fi passphrase was found copied in plain text into
  notes that every agent reads. It is a cross-role leak in practice, though a
  low-impact one. No external exfiltration is known.
- **Severity critical:** money and repository admin are in reach. **Likelihood
  possible:** there is no known breach, but there is a lot of exposure.

### RISK-15

**Resource exhaustion on a shared host fails or falsifies validation.**

**Incidents:**

- **2026-12-21:** the agent container's root filesystem was 99% full (1.8 GB
  free). The merge-queue runner failed four ticks in a row with `ENOSPC`.
- **2026-12-20:** two rig reboots, both caused by building on the rig. On a
  2 GB rig, the evaluator plus two jobs hung the machine. On a busy rig, an SD
  card stall tripped the hardware watchdog. Both dropped their reservations,
  and the second killed 3 CI attempts.
- **Recurring:** Bazel servers are OOM-killed into unreapable zombies.
  Parallel agent builds hit `EMFILE` on the shared workspace mount.
- **Earlier:** a full container root blocked firmware builds for a session.
- **Merge-queue log:** the orchestrator re-ran six PRs after root-causing their
  red to rig capacity or infrastructure, not to the PR.

**Severity medium:** the result is false reds and lost evidence. No false
green was seen. **Likelihood certain:** this happens several times a week.

### RISK-16

**An infrastructure deploy kills running validation.**

- **Exposure.**
  - The reservation daemon keeps its queue in memory. A closure switch
    restarts it, which drops every running and queued reservation, and the CI
    attempts holding them fail.
  - Gating deploys on an idle rig avoided this, but it held them for 40 min to
    4 h. As of 2026-12-21 the operator no longer allows it.
  - Deploys go to 5+ rigs, several times a week.
- **Severity medium:** red CI and lost runs, no false green. **Likelihood
  likely:** without a fix, every deploy to a busy rig hits this.

## Candidate mitigations

Each row gives the marginal score change when the mitigations are applied in
the recommended order below, so the reductions add up without double counting.
"In progress" means work has started (owner requests of 2026-12-21).

| #   | Mitigation                                                                                                                                                                                                               | Effort                      | Cost                                                                                               | Risk reduction (score before → after)                    | Δ total | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------- | ---------- |
| M1  | **Take high-value secrets out of agent reach:** payment, billing and admin-class secrets go behind a narrow relay or to an operator-only store; agents use a scoped bot token; no agent key logs into a personal account | 1 d                         | $0                                                                                                 | RISK-14 15 → 8 (high x unlikely); RISK-13 16 → 12        | 11      | none       |
| M2  | **Network segmentation:** agent hosts become a tagged node class; ACL allows only rig daemons and SSH, the binary cache and code hosting; operators' personal devices are denied                                         | 0.5 d                       | $0                                                                                                 | RISK-13 12 → 8 (likelihood → unlikely)                   | 4       | none       |
| M3  | **Resource governor + janitor** in ENFORCE mode on every build host, with a watermark on the host disk under the shared workspace (in progress, WARN mode)                                                               | 1 d left                    | $0                                                                                                 | RISK-15 15 → 9 (likelihood → possible)                   | 6       | none       |
| M4  | **Durable queue + live deploys:** the daemon persists its queue and re-adopts running reservations after a closure switch; the client re-runs any reservation lost to infrastructure (in progress)                       | 4 d                         | $0                                                                                                 | RISK-16 12 → 4 (low x unlikely); RISK-15 9 → 6           | 11      | none       |
| M5  | **Dedicated agent machine:** agent containers move off the shared machine onto their own host                                                                                                                            | 3 d                         | ~$800–1,500 one-off (mini PC / workstation) or ~$150–300/month (cloud VM, 8 vCPU / 32 GB / 500 GB) | RISK-13 8 → 4 (rare); RISK-15 6 → 4                      | 6       | M1, M2     |
| M6  | **Per-role credential stores:** each role mounts only its own store; per-host rig keys or short-lived SSH certificates; one scoped token per role                                                                        | 2 d                         | $0                                                                                                 | RISK-14 8 → 4 (likelihood → rare)                        | 4       | M1         |
| M7  | **Merge-queue runner on a validation host**, off the agent machine, with its own scoped token                                                                                                                            | 1 d                         | $0 (existing host)                                                                                 | RISK-15 4 → 2 (low x rare)                               | 2       | M3, M6     |
| M8  | **Single-role Mac:** the shared Mac keeps one role (HITL or personal); its iOS units consolidate onto the other Mac bench                                                                                                | 1.5 d + operator re-cabling | $0                                                                                                 | no score change; makes PR-46 true on the last mixed host | 0       | M5         |

Building on a rig (the 2026-12-20 reboots) is already forbidden unless the rig
is drained and cordoned. M3 enforces that from data rather than from a rule.

## Recommended order

Ranked by score reduction per agent-day, respecting the dependencies:

| Rank | Mitigation                       | Δ score / day  | Cumulative total score (58 at start) |
| ---- | -------------------------------- | -------------- | ------------------------------------ |
| 1    | M1 secrets out of agent reach    | 11             | 47                                   |
| 2    | M2 network segmentation          | 8              | 43                                   |
| 3    | M3 resource governor ENFORCE     | 6              | 37                                   |
| 4    | M4 durable queue + live deploys  | 2.8            | 26                                   |
| 5    | M5 dedicated agent machine       | 2              | 20                                   |
| 6    | M6 per-role credential stores    | 2              | 16                                   |
| 7    | M7 merge-queue runner off agents | 2              | 14                                   |
| 8    | M8 single-role Mac               | 0 (compliance) | 14                                   |

The first three cost about 2.5 agent-days and no money, and they remove 21 of
the 58 points. M4 is the only control for RISK-16. M5 is the only step that
costs money, and it is the step that makes PR-46 (one workload class per host)
true for agents. M1 and M2 come first so the new machine starts with scoped
credentials and its own network tag, instead of a copy of today's shared
store.

After all eight steps, every risk is at or below 4 (RISK-13 high x rare,
RISK-14 high x rare, RISK-15 low x rare, RISK-16 low x unlikely).

## Structural concision baseline

These are the proxies from the
[design principles](requirements-driven-development.md#design-principles),
measured on 2026-12-21:

- **Workload classes per host:** 3 on the shared Mac (agents, HITL, personal).
  It is 1 on every other host.
- **Distinct mechanisms for the same function:**

  - landing PRs: 2 (merge trains, with the parallel queue kept as a switch-back);
  - deploying a rig: 3 (live deploy, the older update target, an on-rig build);
  - reclaiming disk: 3 (the governor's janitor, an older janitor script,
    manual clean-ups).

  Each step above should leave these counts the same or lower.
