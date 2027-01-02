"""PR-36 — readiness-aware HITL/CI orchestration with contention control (CI side).

The HITL GitHub Actions lane (.github/workflows/hitl.yaml) encodes the orchestration
that keeps a shared, flaky bench trustworthy under concurrent CI:

  * the ``concurrency`` group is scoped PER PR/ref (not one global ``hitl-tests``
    group), so different PRs run concurrently and a new push supersedes only its
    OWN in-flight run — the old global group serialized everything and silently
    cancelled intermediate PRs' HITL check (7dc83fd8 / FUG-102);
  * the step that frees runner disk (``uses: ...maximize-github-runner-space``)
    runs before Nix is installed and before the ``bazel test`` step (FUG-76: the
    runner's ~14 GB can't hold the esp32c6-from-source closure + caches);
  * the ``bazel test`` invocation passes ``--flaky_test_attempts=N`` with N >= 2,
    so a transient per-boot DUT wedge recovers on a fresh flash while a real
    regression still fails all attempts and gates.

Stdlib-only text inspection of the committed workflow (no YAML dep, so it can never
abort suite collection); each case FAILS if that orchestration regresses. The
workflow is test data of //pi/hitl/tests:hitl_test, so under Bazel a missing file
FAILS every case; only a source-checkout run without it SKIPs.
"""

import os
import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.requirements("PR-36")

_WORKFLOW_REL = ".github/workflows/hitl.yaml"


def _repo_file(relpath):
    """Locate a workspace-relative file under Bazel runfiles or in a source checkout."""
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - offline (no runfiles): fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        cand = base / relpath
        if cand.is_file():
            return cand
    return None


def _text():
    p = _repo_file(_WORKFLOW_REL)
    if p is None:
        if os.environ.get("TEST_SRCDIR"):
            pytest.fail(
                f"HITL workflow {_WORKFLOW_REL!r} missing from the test's runfiles (BUILD data)"
            )
        pytest.skip(f"HITL workflow {_WORKFLOW_REL!r} not found in this source checkout")
    return p.read_text()


def _steps(text):
    """The workflow's steps, in order, as (name, uses, run) — split on the `- `
    items of the (single) job's `steps:` list."""
    lines = text.splitlines()
    start = next(i for i, ln in enumerate(lines) if re.match(r"^\s*steps:\s*$", ln))
    item_indent = None
    blocks = []
    for ln in lines[start + 1 :]:
        if not ln.strip() or ln.lstrip().startswith("#"):
            if blocks:
                blocks[-1].append(ln)
            continue
        indent = len(ln) - len(ln.lstrip())
        if item_indent is None:
            item_indent = indent
        if indent < item_indent:
            break  # left the steps list
        if indent == item_indent and ln.lstrip().startswith("- "):
            blocks.append([ln])
        elif blocks:
            blocks[-1].append(ln)

    def field(block, key):
        for ln in block:
            m = re.match(rf"^\s*(?:-\s+)?{key}:\s*(.*?)\s*$", ln)
            if m:
                return m.group(1)
        return ""

    return [("\n".join(b), field(b, "name"), field(b, "uses")) for b in blocks]


def _bazel_test_commands(step_text):
    """Each `bazel test ...` command in a run script, continuation lines joined.
    Startup options may come between (`bazel ${OB:+--output_base=$OB} test`)."""
    joined = re.sub(r"\\\n\s*", " ", step_text)
    startup = r"(?:\s+(?:\$\{[^}]*\}|--\S+))*"
    return [
        ln.strip() for ln in joined.splitlines() if re.match(rf"^\s*bazel{startup}\s+test\b", ln)
    ]


def test_concurrency_group_is_scoped_per_ref_not_global():
    m = re.search(r"(?m)^\s*group:\s*(.+?)\s*$", _text())
    assert m, "the HITL lane declares no concurrency group"
    group = m.group(1)
    # Per-PR/ref scoping: a template that expands to a per-PR/ref value, never
    # the bare constant that serialized (and cancelled) every run.
    assert group != "hitl-tests", "concurrency group reverted to the global value"
    exprs = re.findall(r"\$\{\{(.*?)\}\}", group)
    assert exprs, f"concurrency group is a constant, not per-ref: {group!r}"
    per_ref = re.compile(
        r"github\.(ref|head_ref|ref_name|event\.pull_request\.number|event\.number)\b"
    )
    assert any(
        per_ref.search(e) for e in exprs
    ), f"concurrency group's template references no PR/ref context: {group!r}"


def test_a_new_push_supersedes_its_own_in_flight_run():
    assert re.search(
        r"(?m)^\s*cancel-in-progress:\s*true\b", _text()
    ), "cancel-in-progress must be true so a new push supersedes its own stale run"


def test_runner_disk_is_freed_before_the_heavy_build():
    steps = _steps(_text())
    names = [name for _, name, _ in steps]

    def index_of(pred, what):
        hits = [i for i, step in enumerate(steps) if pred(*step)]
        assert hits, f"no {what} step found; steps={names}"
        return hits[0]

    # The reclaim starts in the background (free-disk, mode: start) before Nix
    # installs, and the job waits for it (mode: wait) before the heavy build.
    def free_disk(mode):
        return lambda text, _n, uses: uses.endswith("/free-disk") and re.search(
            rf"mode:\s*{mode}\b", text
        )

    free = index_of(free_disk("start"), "disk-space reclaim start (free-disk, mode: start)")
    wait = index_of(free_disk("wait"), "disk-space reclaim wait (free-disk, mode: wait)")
    nix = index_of(
        lambda _t, name, uses: "nix-quick-install-action" in uses or name.lower() == "install nix",
        "Install Nix",
    )
    test_step = index_of(lambda text, _n, _u: bool(_bazel_test_commands(text)), "`bazel test`")
    assert free < nix, f"disk reclaim starts ({names[free]!r}) only after {names[nix]!r}"
    assert (
        wait < test_step
    ), f"disk reclaim is awaited ({names[wait]!r}) only after {names[test_step]!r}"


def test_suite_runs_with_flaky_attempts_so_a_transient_wedge_recovers():
    # The flag must be an argument of the `bazel test` invocation itself (an
    # explanatory comment or another command does not count), with at least one
    # retry.
    commands = [c for text, _, _ in _steps(_text()) for c in _bazel_test_commands(text)]
    assert commands, "the HITL lane has no `bazel test` invocation"
    attempts = [int(n) for c in commands for n in re.findall(r"--flaky_test_attempts=(\d+)\b", c)]
    assert attempts, "the HITL bazel test invocation does not pass --flaky_test_attempts=<N>"
    assert min(attempts) >= 2, f"--flaky_test_attempts={min(attempts)} gives a wedged DUT no retry"


# --- priority classes + progress-driven queue waits (hitl-reserve #17) ---------


def _gating_command():
    """The pool lane's `bazel test` (the one forwarding HITL_SERVERS)."""
    commands = [c for text, _, _ in _steps(_text()) for c in _bazel_test_commands(text)]
    gating = [c for c in commands if "--test_env=HITL_SERVERS" in c]
    assert len(gating) == 1, f"expected one pool-lane bazel test, got {gating}"
    return gating[0]


def _rig_class(event: str, head_ref: str = "", labels: tuple[str, ...] = ()) -> str:
    """Evaluate the workflow's HITL_PRIORITY expression for one event (GitHub's `a && b || c`
    returns the operand, as Python's `and`/`or` do)."""
    expr = re.search(r"(?m)^\s*HITL_PRIORITY:\s*\$\{\{(.+?)\}\}\s*$", _text()).group(1)
    ctx = {
        "github.event_name": repr(event),
        "github.head_ref": repr(head_ref),
        "github.event.pull_request.labels.*.name": "LABELS",
    }
    py = expr
    for k, v in ctx.items():
        py = py.replace(k, v)
    py = re.sub(r"startsWith\(([^,]+), ([^)]+)\)", r"(\1).startswith(\2)", py)
    py = re.sub(r"contains\(([^,]+), ([^)]+)\)", r"(\2 in \1)", py)
    py = py.replace("&&", " and ").replace("||", " or ").replace("!(", " not (")
    assert "github." not in py, py
    return eval(py, {"LABELS": list(labels)})  # noqa: S307 - the repo's own workflow text


def test_ci_reserves_with_one_rule_who_waits_for_the_run():
    # A merge waits: the merge queue and the train that is next to merge.
    assert _rig_class("merge_group") == "merge-queue"
    assert _rig_class("pull_request", "mergetrain/1226-1", ("hitl",)) == "merge-queue"
    # ... not a speculative follower (D-933): it yields to the chain head.
    assert _rig_class("pull_request", "mergetrain/1226-2", ("hitl", "hitl-speculative")) == "pr-ci"
    # A person waits: a labelled PR.
    assert _rig_class("pull_request", "fix/x", ("hitl",)) == "pr-ci"
    # Nobody waits: main's run after a merge (whatever the train was, #1728 folded in) and the
    # Mac's periodic runs (D-787). One rule, so train_gate no longer names a class.
    assert _rig_class("push") == "dev"
    assert _rig_class("workflow_dispatch") == "dev"
    assert "outputs.class" not in _text()
    assert "--test_env=HITL_PRIORITY" in _gating_command(), "HITL_PRIORITY not forwarded to tests"
    assert re.search(r"(?m)^\s*merge_group:\s*$", _text()), "no merge_group trigger"


def test_a_merge_train_keeps_its_class_current_while_it_runs():
    text = _text()
    # The job's class is fixed when it starts; a speculative train that becomes the
    # chain head mid-run asks for its remaining boards as merge-queue, via a class
    # file kept current from its PR's labels (hitl_client.priority_from_file).
    assert "--test_env=HITL_PRIORITY_FILE" in _gating_command()
    assert "TRAIN_PR: ${{ startsWith(github.head_ref, 'mergetrain/')" in text
    assert "grep -qx 'hitl-speculative'" in text and "hitl-priority" in text
    assert re.search(
        r"(?m)^\s*pull-requests: read\s*$", text
    ), "the job cannot read its PR's labels"


def test_queue_waits_have_a_job_ceiling_not_a_fixed_timeout():
    text = _text()
    cmd = _gating_command()
    # Tests may wait in a progressing queue past the old 3600 s per-test bound ...
    m = re.search(r"--test_timeout=(\S+)", cmd)
    assert m, "the pool lane keeps Bazel's 3600 s eternal timeout (it caps the queue wait)"
    eternal = int(m.group(1).split(",")[-1])
    assert eternal > 3600, f"eternal test timeout {eternal}s still caps the queue wait"
    # ... while the whole job keeps a hard ceiling: a deadline for getting a unit,
    # forwarded to every test, under the job's timeout-minutes ...
    assert "--test_env=HITL_DEADLINE" in cmd
    assert re.search(r"export HITL_DEADLINE=", text), "HITL_DEADLINE is never computed"
    tm = re.search(r"(?m)^\s*timeout-minutes:\s*(\d+)\s*$", text)
    assert tm and int(tm.group(1)) <= 360, "the HITL job has no explicit timeout-minutes ceiling"
    budget = re.search(r"(?m)^\s*HITL_QUEUE_BUDGET_MIN:\s*'?(\d+)'?\s*$", text)
    assert budget and int(budget.group(1)) < int(
        tm.group(1)
    ), "queue budget must leave time for the body"
    # ... and a hung test body still can't hold a board for longer than an hour.
    hold = re.search(r"(?m)^\s*HITL_HOLD_MAX:\s*'?(\d+)'?\s*$", text)
    assert hold and 0 < int(hold.group(1)) <= 3600, "raising the Bazel timeout needs HITL_HOLD_MAX"
    assert "--test_env=HITL_HOLD_MAX" in cmd
    # A test that gets its unit at the last moment can still use its whole hold: before the job is
    # killed (setup and uploads took up to 8 min), and before Bazel's timeout, which counts the wait.
    last_end = int(budget.group(1)) + int(hold.group(1)) / 60
    assert last_end + 10 <= int(tm.group(1)), "the job would be killed under the last hold"
    for lane in re.findall(r"--test_timeout=-1,-1,-1,(\d+)", text):
        assert int(lane) >= last_end * 60, "Bazel would kill the last hold"


def test_poe_switch_login_reaches_the_tests_by_name_only():
    """The rack PoE switch login (bridge_recovery -> poe_switch) comes from repo secrets and
    is forwarded into the tests by NAME (--test_env=TPLINK_USER): a value on the bazel
    command line would land in the BEP file and the logs."""
    t = _text()
    assert "TPLINK_USER: ${{ secrets.TPLINK_USER }}" in t
    assert "TPLINK_PASS: ${{ secrets.TPLINK_PASS }}" in t
    assert "--test_env=TPLINK_USER \\" in t
    assert "--test_env=TPLINK_PASS \\" in t
    assert not re.search(r"--test_env=TPLINK_\w+=", t), "never --test_env=NAME=value"
    assert not re.search(r"echo[^\n]*TPLINK_", t), "never echo the switch login"


def test_merge_train_prs_reserve_in_the_merge_queue_class():
    m = re.search(r"(?m)^\s*HITL_PRIORITY:\s*(.+?)\s*$", _text())
    expr = m.group(1)
    # The train PR's run is the one that gates the batch's merge (mergetrain.py).
    assert "startsWith(github.head_ref, 'mergetrain/')" in expr, expr


def test_post_merge_suite_is_gated_on_the_merge_train_and_fails_safe():
    text = _text()
    job = re.search(r"(?ms)^  train_gate:\n(.*?)(?=^  [a-z_]+:\n)", text)
    assert job, "no train_gate job"
    body = job.group(1)
    assert "if: github.event_name == 'push'" in body, "the gate must only run for push to main"
    assert "run: python3 pi/hitl/ci/train_gate.py" in body and "timeout-minutes:" in body
    for scope in ("contents: read", "pull-requests: read", "checks: read"):
        assert scope in body, scope
    assert "write" not in body.split("steps:")[0]
    hitl = re.search(r"(?ms)^  hitl_tests:\n(.*?)\n    runs-on:", text).group(1)
    assert "needs: [train_gate]" in hitl
    # !cancelled(), not always(): a cancelled run must not start the suite; and a
    # skipped (non-push) or broken gate must run it.
    assert "!cancelled()" in hitl and "always()" not in hitl
    assert "needs.train_gate.result != 'success' || needs.train_gate.outputs.run != 'false'" in hitl


def test_a_merge_train_is_compared_with_its_own_base_and_anything_else_with_main():
    text = _text()
    step = re.search(
        r"(?ms)^      - name: Changed files\n(.*?)(?=^      - name: |^      # Free)", text
    )[1]
    assert "base=$(python3 pi/hitl/ci/train_base.py || true)" in step
    assert '[ -n "$base" ] || base=$(git rev-parse HEAD^1' in step, "no base must mean main"
    # The body is untrusted text: it reaches the script through the environment only.
    script = step.split("run: |")[1]
    assert "PR_BODY: ${{ github.event.pull_request.body }}" in step and "${{" not in script


def test_a_push_to_main_selects_against_what_the_trains_tested():
    text = _text()
    job = re.search(r"(?ms)^  train_gate:\n(.*?)(?=^  [a-z_]+:\n)", text)[1]
    assert "base: ${{ steps.gate.outputs.base }}" in job
    step = re.search(r"(?ms)^      - name: Changed files\n(.*?)(?=^      # Free)", text)[1]
    assert "TESTED_BASE: ${{ needs.train_gate.outputs.base }}" in step
    assert re.search(r"push\) base=\"\$TESTED_BASE\"", step)
    # No base (the gate found none, or broke) = no changed-file list = every test runs. The commit
    # before the push must not stand in for it: that one may be untested too.
    assert "github.event.before" not in text
    # Only the scheduled and manual runs are full whatever changed.
    force = re.search(r'(?ms)^          force=""\n(.*?)^          esac', text)[1]
    assert re.findall(r"(?m)^ +(\w+)\) force=", force) == ["workflow_dispatch"]


def test_mains_own_run_still_gates_main():
    text = _text()
    # It is the same job with the same verdict, so a failure there is main's: no continue-on-error.
    hitl = re.search(r"(?ms)^  hitl_tests:\n(.*?)^    steps:", text).group(1)
    assert "continue-on-error" not in hitl


def test_a_later_push_to_main_cancels_the_run_before_it():
    # What makes main's run after a nohitl train give way: every push shares one group.
    group = re.search(r"(?ms)^concurrency:\n(.*?)^jobs:", _text()).group(1)
    assert "|| github.event.pull_request.number || github.ref }}" in group
    assert "cancel-in-progress: true" in group


def test_the_mesh_group_broker_serves_trains_only_and_follows_the_switch():
    # Job 2 trial (#2549): the scheduled full runs stay the unchanged reference.
    run = next(
        b for b, name, _ in _steps(_text()) if name == "Discover and run the HITL test suite"
    )
    start = run[run.index("start_mesh_broker() {") : run.index("stop_mesh_broker() {")]
    assert '[ -n "$TRAIN_PR" ] || return 0' in start
    assert "pi/hitl/ci/mesh_groups_switch" in start and "= on ] || return 0" in start
    # The broker's socket reaches the tests, and only through the pool run's arguments.
    assert '"${mesh_args[@]}"' in run and "--test_env=HITL_MESH_BROKER" in start
    pool = run.index('run_hitl_set "$all"')
    assert run.rindex("start_mesh_broker", 0, pool) < pool < run.index("stop_mesh_broker\n", pool)
    switch = _repo_file("pi/hitl/ci/mesh_groups_switch")
    if switch and os.path.exists(switch):
        with open(switch) as f:
            word = "".join(ln for ln in f if not ln.startswith("#")).strip()
        assert word in ("on", "off")
