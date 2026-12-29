# The Splanc constitution

What Splanc is for and how work on it is chosen. It is ranked: when two parts
conflict, the earlier section wins, and within a list the earlier item wins.
Section 5 is a boundary, not a priority; nothing here lets anyone cross it.
Requirements, design docs and agent instructions yield to this page. Fix a
disagreement; don't work around it.

## 1. Purpose: the user needs

Splanc exists to meet the user needs in
[`requirements/requirements.yaml`](../requirements/requirements.yaml), the
source of truth. In short:

- **UN-1**: create, preview and tune effects quickly, on desktop and mobile.
- **UN-2**: AI and remapping workflows that are understandable, non-blocking and trustworthy.
- **UN-3**: drive effects from external inputs without extra hardware.
- **UN-4**: create, reconstruct, import, export and manage LED maps reliably, at any size.
- **UN-5**: commission, discover, connect to and update devices from the browser.
- **UN-6**: good visual quality and predictable performance on constrained hardware.
- **UN-7**: stay stable through long sessions, network transitions and memory pressure.
- **UN-8**: automated validation that is fast, reliable and representative of real devices.
- **UN-9**: lights stay smooth while the system does its own work in the background.
- **UN-10** (proposed in #1243): operator infrastructure that is secure, isolated and scalable.

## 2. How decisions are made

1. **No need, no work.** Every task, PR and decision names the need it moves
   (UN, or a PR/RISK under one). Work that moves no need doesn't happen.
2. **Measured gaps set the order, not gut feel.** The traceability report and
   dashboards show them: needs not validated, requirements unverified or
   under-verified, risks not controlled, and anything regressing. The biggest
   risk reduction per unit of effort goes first.
3. **Evidence, not assertion.** Claims come with a number, test, log or
   screenshot, and a choice shows the data that decides it. If the data is
   missing, getting it is the first step.

## 3. Standing rules

1. **Effects keep running.** Never reboot, park, blank or stutter an effect to
   do housekeeping such as Wi-Fi, crypto, flash or updates. Lag is better than a cut.
2. **Effects run indefinitely.** All effect state stays bounded (wrapped
   phases, rates integrated over time), and a fixture resumes its effect after
   any restart.
3. **Control never drops.** The phone-to-fixture control link is worth more
   than mesh throughput.
4. **UI has room to breathe.** Don't cram controls together, and give each
   multi-step feature its own flow. Check every UI change in screenshots on
   phone and desktop, in dark and light themes. Device problems go in a
   per-device event list, not in toasts.
5. **A flake is a bug.** Find the root cause and fix it. Never just re-run.
6. **Tests are deterministic.** Use fakes, mocks and logical time, not
   wall-clock timing or how loaded the host is. Soaks run long enough to mean
   something, without retries.
7. **Hardware truth.** A rig that is down is a CI failure, never a skip. Every
   failure on real hardware comes with the device's serial log. Tests change
   only the devices under test; changing a test host needs owner approval.
8. **Never stall on the owner; land everything.** Finished implementation is
   queued right away, without waiting for review answers. Only section 5 waits.
9. **No idle-gating.** Deploy infrastructure as soon as it is ready, and
   re-run any job the deploy interrupted.
10. **Bounded waits.** Every wait has a timeout and a failure condition.
11. **Decisions are legible.** Every owner request is written down with its
    status. Every owner decision is its own item, with options and a
    recommendation. Owner change requests land before the PR merges, and fixes
    a feature needs go into that feature's PR.
12. **Public means public.** Commits, PRs and docs contain no private names,
    hosts, addresses, conversations or secrets.
13. **Never lock a lamp out.** No permitted user input or interrupted update may
    leave a lamp unreachable over the air. A release that breaks this is not
    proposed.

## 4. Design principles

- **Structural concision.** One mechanism per job, one role per host and the
  fewest moving parts. A new mechanism replaces the old one; it doesn't sit
  beside it. The proxies are in
  [requirements-driven-development.md](requirements-driven-development.md).
- **Budgets are proven.** Memory, timing and airtime are budgets that are
  measured and gated in CI, not pools we hope are big enough.
- **One narrow interface.** Every client (app, agent, console) drives fixtures
  through the same named, versioned protocol. See the [manifesto](manifesto.md).

## 5. What only the owner decides

On these, propose one decision with options and a recommendation, then wait:

- **Releases**: no app or firmware release without owner-approved previews.
- **Host changes**: rig hosts, build hosts and anything that isn't a device
  under test or an agent's own workspace.
- **Spending**: paid services, hardware, plans and quotas.
- **Outward-facing actions**: anything public, or anything addressed to people
  outside the project.
- **Credentials and permissions**: creating, widening, sharing or revoking
  them.
- **This page.**

Everything else is delegated. Decide it by section 2 and act.
