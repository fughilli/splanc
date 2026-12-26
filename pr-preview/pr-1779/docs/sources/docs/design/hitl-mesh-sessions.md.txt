# HITL mesh sessions: several mesh tests in one hold

Status: proposed (coordinator, 2026-12-26). Only the first step (§6) is to be built. Further
steps wait for the owner's planner decision (D-971) and a fresh look at what is still slow.

## 1. Why

When a merge train's suite runs out of single-board tests, it is left with 3-board mesh gangs
of about 4–8 minutes each. Every gang pays the same fixed cost before its checks start:
activation, a full-erase flash, boot, Wi-Fi join and DHCP, and usually forming a closed mesh.
After its checks it pays a release. From the passing runs of ten trains on 2026-12-25/26
(medians, seconds of the hold):

| part of the hold | 3-board gang | what it is |
| --- | --- | --- |
| setup | 4–5 | activation to first flash |
| flash | 30–35 | full-erase flash of three boards in parallel |
| boot + Wi-Fi | 11–16 | capture start to DHCP lease |
| forming | 6–13 | `MESH ON` / admin form to "member" on all three (from the tests' own reports) |
| release | 10–13 | serial logs, park, release |
| prep and checks | 120–440 | the test itself |

The fixed part is about 67 s per 3-board test (about 3.4 board-minutes). Across one suite it
comes to about 50 of 180 mesh board-minutes. Nearly every mesh test runs the same image,
`:esp32c6_netstack_meshdev`. The exceptions are `mesh_spike` (`meshspike`) and
`mesh_gateway_absent` (the OTA test-key image).

A per-rig replay of 12-26 04:15Z gives the time saved per train:

| lever | head train | other trains |
| --- | --- | --- |
| sessions of up to 5 tests, alone | 0 min | 9–13 min |
| sessions together with the planner on | 4–9 min more than the planner alone | 4–19 min more |

The planner is still the bigger lever.

Sharing the reservation alone is not enough. The gang broker (#1613) shared holds but
still reflashed, and saved under 1%. The saving here comes from skipping the flash, boot,
Wi-Fi and forming that a test before it has already done.

## 2. What may not change

- **No coverage lost.** Every test runs the same checks with the same verdict code. A session
  only skips setup that an earlier test in the same hold has already done, on the same image.
  Each test still runs alone, unchanged (`bazel run //pi/hitl/harness:mesh_effect`).
- **UN-8 holds.** A session must be at least as reliable as the separate tests. A rig fault
  is still reported as RIG_DOWN, not as a test failure.

## 3. Isolation rules

1. **Own verdict.** Each member test runs as its own process with its own
   `--out` directory, `results.json`/`results.md`, exit code and JUnit test case (named after its
   Bazel target). The session target passes only if every member's final verdict passes.
2. **Own logs.** Each member's DUT serial logs are cut to its own time window and saved under
   its own name (`<target>__serial-<dut>-<id>.log`), so a failure names its own lines.
3. **One failing cannot hide another.** When a member fails, its verdict is recorded and the
   session goes on to the next member. Before that next member, the boards are put back in a
   known state: full-erase reflash, re-provision, re-form. A failure costs the fixed part once;
   it never makes the next test start from a broken mesh.
4. **One failing cannot pass another.** A member never reads a verdict, result or state
   from the member before it, except the hand-over in rule 5.
5. **Hand-over is explicit and checked.** What carries over (mesh id, admin key, site secret,
   unit names, IPs) is written by the session runner to a small state file. The next member
   reads it with `--attach <file>`. Before its own checks, it verifies on every DUT's console
   that the state is what the file says: `MESH INFO` phase `member`, the mesh id, the members,
   and the admin session. If anything differs, the runner applies rule 3 and the member runs
   from scratch.
6. **Own retry.** A member that fails is retried once on its own. The retry runs at the end of
   the session if the hold remains, otherwise in a fresh reservation, from scratch. This matches
   `--flaky_test_attempts` for the separate targets: Bazel's retries rerun the whole session
   only when the runner itself fails (a rig fault, a crash).
7. **Bounded hold.** The session's `HITL_HOLD_MAX` is the sum of its members' bounds. A member
   past its own bound is stopped (SIGTERM, as today) and counts as a failure under rule 3.
8. **Flakes and verdicts by member.** The verdict file, Grafana push and flake filer see member
   names, never the session name.

## 4. Shape in Bazel and CI

- A session is a `py_test` (for example `mesh_session_closed`) that runs `mesh_session.py`
  with its members' scripts as data. The members keep their own targets for runs by hand
  and for runs outside a session.
- **CI selection.**
  - When any member is affected, the session target is selected, not the member target.
  - A member target gets the tag `hitl-session-member`, and the select step leaves it out
    of the pool while its session is selected.
  - `pi/hitl/tests` checks that every member belongs to exactly one session and that no
    test is left out.
- **Order inside a session.** Order follows what each test leaves behind:
  - tests that end in one formed mesh go first;
  - tests that reboot, revoke, leave or switch off go last;
  - a test that needs a fresh mesh starts after `MESH LEAVE` and a re-form, or does not share.

## 5. Which tests could share (later steps)

All of these are on the `meshdev` image and need three boards. None of them can drop to two
without losing a role: an outsider who joins, an absent member, a late joiner, a reboot while
two keep the mesh, or a separate gateway, publisher and subscriber.

- **Closed mesh with the admin key and a gateway session:** `mesh_neighbour`,
  `mesh_agent_tools`, `mesh_effect`, `mesh_gateway`.
- **Membership tests:** `mesh_join_admin` and `mesh_invite` share flash and Wi-Fi. They form
  their own mesh, because they test forming.
- **Last:** `mesh_apply_at_skew` and `mesh_smoke`, which reboot, rejoin and switch the mesh
  off. `mesh_app_e2e` creates its mesh from the app, so it needs a fresh mesh.
- **Pairs:** `mesh_lone_gateway`, `mesh_topic_pub`, `mesh_imu_share`, `mesh_clock_schedule`,
  `mesh_range`, `mesh_txpower` share flash and Wi-Fi in a 2-board session.
- **Not shared:** `mesh_spike` and `mesh_gateway_absent` (other images).

## 6. First step

The first step is two tests that build the same mesh: `mesh_agent_tools` then `mesh_effect`.
Both set up the same way: flash, provision onto the rig AP,
`MESH ON` on a closed mesh with this run's admin key, and the gateway session unlocked with the
admin's grant. Both end in that mesh, with only a cleanup after their checks (`MESH OFF` for
`mesh_agent_tools`; `leave` for `mesh_effect`, the rig as found). Run in a session:

- `mesh_agent_tools` skips its final `MESH OFF` and hands the formed closed mesh on (rule 5);
- `mesh_effect` attaches to it, loads its own effect, and runs its checks and its `leave` as
  today.

An optional third member, `mesh_neighbour`, uses the same `setup_pair` with an open dev-key
mesh instead of the closed one. It would share the flash, Wi-Fi and effect load, then re-form
(about 10 s). Add it only if the first two go well.

What gets built:

- `mesh_session.py`: rules 1–8, the state file, a per-member time window for serial logs, and
  JUnit with one test case per member.
- `--attach <file>` (skip flash, provision and form; verify per rule 5) and `--hand-over <file>`
  (skip the final mesh off; write the state) in the two tests.
- The `mesh_session_closed` target, the tag, the select-step change, and the coverage check.

Expected saving: one fixed part, one forming and one gang acquisition fewer per suite, about
70–80 s × 3 boards, or 3.5–4 board-minutes per suite (about 7 with the third member). The
point of this step is to prove the isolation rules, not the saving.

**Go/no-go before step 2:**

- The members' verdicts over 20 train runs match the separate targets' pass rate. A
  member that is flakier inside the session than alone is a bug in the hand-over.
- The measured saving matches the estimate.
- After the planner decision, the replay is rerun, to see whether sessions still matter.

## 7. Open questions

- How long a hold may last before it hurts the rig's other queues. With the planner on, a long
  binding slot delays everything behind it. A session may need to be cut at about 15 min and
  re-queued.
- Whether a session's members can be split across retries without re-forming. For now, the
  answer is no (rule 6 retries from scratch).
