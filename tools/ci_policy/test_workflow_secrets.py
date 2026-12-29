"""Which repository secrets reach which GitHub Actions jobs.

Three static checks over .github/workflows, so a change that widens a
credential's reach fails in review instead of shipping:

* Every secret is used only by the workflows listed for it in SECRET_SCOPES.
  Using a secret in a new workflow means adding it here, in the same PR.
* A job that can run a pull request's code (its workflow has a pull_request
  trigger) gets no secret other than GITHUB_TOKEN unless the job, or a job it
  needs, is guarded so the secret never reaches a pull request from outside
  this repository (or any pull request at all).
* Every workflow declares the GITHUB_TOKEN's permissions, except the ones in
  UNSCOPED_TOKEN_WORKFLOWS (a ratchet: the list may only shrink).
"""

import os
import re
from pathlib import Path

import pytest
import yaml

SECRET = re.compile(r"secrets\.([A-Za-z_][A-Za-z0-9_]*)")

# secret -> the workflows its role uses it in.
SECRET_SCOPES = {
    "ANTHROPIC_API_KEY": {"release.yaml"},
    "APPLE_APP_SPECIFIC_PASSWORD": {"pi-bridge-image.yml"},
    "APPLE_DIST_CERT_P12_BASE64": {"macos.yaml"},
    "APPLE_DIST_CERT_PASSWORD": {"macos.yaml"},
    "APPLE_ID": {"pi-bridge-image.yml"},
    "APPLE_PROVISIONING_PROFILE_BASE64": {"macos.yaml"},
    "APPLE_TEAM_ID": {"macos.yaml", "pi-bridge-image.yml"},
    "APP_STORE_CONNECT_ISSUER_ID": {"macos.yaml"},
    "APP_STORE_CONNECT_KEY_ID": {"macos.yaml"},
    "APP_STORE_CONNECT_KEY_P8_BASE64": {"macos.yaml"},
    "BRIDGE_NIX_SIGNING_KEY": {"pi-bridge-image.yml"},
    # The SSH key that opens only the HITL bridge DUT (owner D-967): hitl.yaml's scheduled
    # or dispatched run on main only (SECRET_STEP_CONDITIONS).
    "BRIDGE_TEST_KEY": {"hitl.yaml"},
    "CACHIX_AUTH_TOKEN": {"pi-bridge-image.yml"},
    "CLOUDFLARE_ACCOUNT_ID": {"deploy-relay.yml", "deploy-web.yml", "release.yaml"},
    "CLOUDFLARE_API_TOKEN": {"deploy-relay.yml", "deploy-web.yml", "release.yaml"},
    "GRAFANA_CLOUD_LOKI_KEY": {"hitl.yaml"},
    "GRAFANA_CLOUD_LOKI_URL": {"hitl.yaml"},
    "GRAFANA_CLOUD_LOKI_USER": {"hitl.yaml"},
    "GRAFANA_TOKEN": {"grafana-dashboards.yaml", "hitl-capacity.yaml", "hitl-landing.yaml"},
    "GRAFANA_URL": {"grafana-dashboards.yaml", "hitl-capacity.yaml", "hitl-landing.yaml"},
    "HITL_ANDROID_PIN": {"hitl.yaml"},
    "HITL_WIFI_PASS": {"hitl.yaml"},
    "HITL_WIFI_SSID": {"hitl.yaml"},
    "MAC_CSC_KEY_PASSWORD": {"pi-bridge-image.yml"},
    "MAC_CSC_LINK": {"pi-bridge-image.yml"},
    "OTA_SIGNING_KEY": {"release.yaml"},
    "SPLANC_IO_DISPATCH_TOKEN": {"release.yaml"},
    # The optional simulated-C6 HITL lane's Simantic sign-in (owner D-952).
    "SIMANTIC_EMAIL": {"hitl-sim.yaml"},
    "SIMANTIC_TOKEN": {"hitl-sim.yaml"},
    "TPLINK_PASS": {"hitl.yaml"},
    "TPLINK_USER": {"hitl.yaml"},
    "TS_AUTHKEY": {
        "hitl.yaml",
        "hitl-capacity-recommend.yaml",
        "hitl-ctrl-soak.yaml",
        "hitl-mesh-sync-fight.yaml",
        "rig-root-login.yaml",
    },
    "WIN_CSC_KEY_PASSWORD": {"pi-bridge-image.yml"},
    "WIN_CSC_LINK": {"pi-bridge-image.yml"},
}

# secret -> terms that every step using it must AND in its `if:` (and no `||`), so the
# value only reaches the runs named there. The secret must not appear outside such steps
# (not in a job's or workflow's env, not in another step).
SECRET_STEP_CONDITIONS = {
    "BRIDGE_TEST_KEY": (
        "github.event_name == 'workflow_dispatch'",
        "github.ref == 'refs/heads/main'",
    ),
}

# Workflows that still run with the repository's default GITHUB_TOKEN scope: may
# only shrink (scoping one is a permissions change, decided with the owner).
UNSCOPED_TOKEN_WORKFLOWS = {
    "fleet-inventory.yaml",
    "grafana-dashboards.yaml",
    "hitl-ctrl-soak.yaml",
    "hitl.yaml",
    "homeassistant.yaml",
    "macos.yaml",
    "test.yaml",
}

# A job condition that keeps a secret away from pull requests from outside this
# repository: it excludes pull_request events, requires the head repository to
# be this one, or only admits non-PR events / refs (every `||` term does).
_PR_EXCLUDED = (
    "github.event_name != 'pull_request'",
    "github.event.pull_request.head.repo.full_name == github.repository",
)
_NON_PR_TERM = re.compile(
    r"^\(?\s*(github\.event_name == '(?!pull_request)[a-z_]+'"
    r"|startsWith\(github\.ref, 'refs/(tags|heads)/[^']*'\)"
    r"|github\.ref == 'refs/(tags|heads)/[^']*')\s*\)?$"
)


def _workflow_paths():
    listed = os.environ.get("GITHUB_WORKFLOWS")
    if listed:
        return [Path(p) for p in listed.split()]
    for base in Path(__file__).absolute().parents:
        d = base / ".github" / "workflows"
        if d.is_dir():
            return sorted([*d.glob("*.yaml"), *d.glob("*.yml")])
    pytest.fail("no .github/workflows found (BUILD data or source checkout)")


def _load():
    out = {}
    for p in _workflow_paths():
        doc = yaml.safe_load(p.read_text())
        # YAML 1.1 reads the bare key `on` as True.
        doc["on"] = doc.pop(True, doc.get("on"))
        out[p.name] = doc
    assert out, "no workflows loaded"
    return out


WORKFLOWS = _load()


def _triggers(doc):
    on = doc["on"]
    if isinstance(on, str):
        return {on}
    return set(on)


def _secrets(node):
    return set(SECRET.findall(yaml.safe_dump(node))) - {"GITHUB_TOKEN"}


def _guarded(cond):
    if not cond:
        return False
    cond = str(cond)
    if any(g in cond for g in _PR_EXCLUDED):
        return True
    return all(_NON_PR_TERM.match(t.strip()) for t in cond.split("||"))


def _job_guarded(jobs, name, seen=()):
    job = jobs[name]
    if _guarded(job.get("if")):
        return True
    needs = job.get("needs") or []
    needs = [needs] if isinstance(needs, str) else needs
    # A job is skipped when a job it needs is skipped (unless it forces always()).
    if "always()" in str(job.get("if", "")):
        return False
    return any(n not in seen and _job_guarded(jobs, n, (*seen, name)) for n in needs)


def test_each_secret_is_used_only_by_the_workflows_of_its_role():
    used = {}
    for wf, doc in WORKFLOWS.items():
        for s in _secrets(doc):
            used.setdefault(s, set()).add(wf)
    unknown = sorted(set(used) - set(SECRET_SCOPES))
    assert not unknown, f"secrets with no listed scope (add them to SECRET_SCOPES): {unknown}"
    wider = {s: sorted(w - SECRET_SCOPES[s]) for s, w in used.items() if w - SECRET_SCOPES[s]}
    assert not wider, f"secrets used outside their listed workflows: {wider}"


def _step_condition_problems(wf, doc, secret, terms):
    """Where `secret` is used in `doc` outside a step whose `if:` ANDs every term."""
    out = []
    top = {k: v for k, v in doc.items() if k != "jobs"}
    if secret in _secrets(top):
        out.append(f"{wf}: used outside any job")
    for name, job in (doc.get("jobs") or {}).items():
        rest = {k: v for k, v in job.items() if k != "steps"}
        if secret in _secrets(rest):
            out.append(f"{wf}:{name}: used at job level")
        for i, step in enumerate(job.get("steps") or []):
            if secret not in _secrets(step):
                continue
            cond = str(step.get("if") or "")
            missing = [t for t in terms if t not in cond]
            if missing or "||" in cond:
                out.append(f"{wf}:{name} step {step.get('name', i)!r}: if {cond!r} lacks {missing}")
    return out


def test_step_scoped_secrets_reach_only_the_named_runs():
    problems = []
    for secret, terms in SECRET_STEP_CONDITIONS.items():
        uses = 0
        for wf, doc in WORKFLOWS.items():
            if secret in _secrets(doc):
                uses += 1
                problems += _step_condition_problems(wf, doc, secret, terms)
        assert uses, f"{secret} is listed in SECRET_STEP_CONDITIONS but no workflow uses it"
    assert not problems, "step-scoped secrets used outside their condition:\n" + "\n".join(problems)


@pytest.mark.parametrize(
    "step_if, ok",
    [
        ("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'", True),
        ("github.event_name == 'workflow_dispatch'", False),
        (
            "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"
            " || github.event_name == 'pull_request'",
            False,
        ),
        (None, False),
    ],
)
def test_the_step_condition_reader(step_if, ok):
    step = {"name": "k", "env": {"KEY": "${{ secrets.BRIDGE_TEST_KEY }}"}}
    if step_if:
        step["if"] = step_if
    doc = {"on": "workflow_dispatch", "jobs": {"j": {"steps": [step]}}}
    terms = SECRET_STEP_CONDITIONS["BRIDGE_TEST_KEY"]
    assert (not _step_condition_problems("w", doc, "BRIDGE_TEST_KEY", terms)) is ok
    job_level = {"on": "push", "jobs": {"j": {"env": {"K": "${{ secrets.BRIDGE_TEST_KEY }}"}}}}
    assert _step_condition_problems("w", job_level, "BRIDGE_TEST_KEY", terms)


def test_no_secret_reaches_a_pull_request_job_unless_the_job_is_guarded():
    leaks = []
    for wf, doc in WORKFLOWS.items():
        if not _triggers(doc) & {"pull_request", "pull_request_target"}:
            continue
        jobs = doc.get("jobs") or {}
        for name, job in jobs.items():
            s = _secrets(job)
            if s and not _job_guarded(jobs, name):
                leaks.append(f"{wf}:{name} {sorted(s)}")
    assert not leaks, "jobs that hand secrets to pull-request code without a guard:\n" + "\n".join(
        leaks
    )


def test_every_workflow_scopes_its_token_except_the_listed_ones():
    unscoped = {wf for wf, doc in WORKFLOWS.items() if "permissions" not in doc}
    new = sorted(unscoped - UNSCOPED_TOKEN_WORKFLOWS)
    assert not new, f"workflows with no top-level `permissions:` (declare the token's scope): {new}"
    fixed = sorted(UNSCOPED_TOKEN_WORKFLOWS - unscoped)
    assert not fixed, f"now scoped: remove from UNSCOPED_TOKEN_WORKFLOWS: {fixed}"


@pytest.mark.parametrize(
    "cond, guarded",
    [
        ("github.event_name != 'pull_request'", True),
        (
            "github.event_name == 'workflow_dispatch' || startsWith(github.ref, 'refs/tags/app-v')",
            True,
        ),
        ("github.ref == 'refs/heads/main'", True),
        ("github.event_name == 'workflow_dispatch' || github.event_name == 'pull_request'", False),
        ("always()", False),
        (None, False),
    ],
)
def test_the_guard_reader(cond, guarded):
    assert _guarded(cond) is guarded
