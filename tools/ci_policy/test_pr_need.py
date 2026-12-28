"""The PR "Need:" line check (pr_need.py)."""

import json
import re
from pathlib import Path

import pr_need
import pytest

REPO = "o/r"


def pr(body="", ref="agent/x", user="User", created="2027-01-05T00:00:00Z", head_repo=REPO):
    return {
        "body": body,
        "created_at": created,
        "user": {"type": user},
        "head": {"ref": ref, "repo": head_repo and {"full_name": head_repo}},
    }


def run(monkeypatch, tmp_path, capsys, p):
    event = tmp_path / "event.json"
    event.write_text(json.dumps({"pull_request": p, "repository": {"full_name": REPO}}))
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(event))
    return pr_need.main(), capsys.readouterr().out


@pytest.mark.parametrize(
    "body",
    [
        "Need: UN-7 (stable under memory pressure)",
        "Fixes a thing.\r\n\r\nNeed: **UN-10**. Claims PR-47.\r\n",
        "**Need:** RISK-14",
        "- need: #1437",
        "Need: https://github.com/o/r/issues/12",
        "Need: something\n\nNeed: PR-3",
    ],
)
def test_accepted(monkeypatch, tmp_path, capsys, body):
    assert run(monkeypatch, tmp_path, capsys, pr(body))[0] == 0


@pytest.mark.parametrize(
    "body",
    [
        None,
        "",
        "We need: this" + " UN-7",
        "Need:",
        "Need: it is nicer",
        "<!-- Need: UN-7 -->",
        "<!-- Need: UN-7",
        "Closes #12",
    ],
)
def test_refused_with_help(monkeypatch, tmp_path, capsys, body):
    code, out = run(monkeypatch, tmp_path, capsys, pr(body))
    assert code == 1
    assert "::error" in out and "Need: UN-7" in out and "docs/CONSTITUTION.md" in out


@pytest.mark.parametrize(
    "p",
    [
        pr(ref="mergetrain/1228-536"),
        pr(user="Bot"),
        pr(created="2026-12-28T23:59:59Z"),
    ],
)
def test_exempt(monkeypatch, tmp_path, capsys, p):
    assert run(monkeypatch, tmp_path, capsys, p)[0] == 0


@pytest.mark.parametrize("head_repo", ["someone/r", None])
def test_a_fork_cannot_call_itself_a_merge_train(monkeypatch, tmp_path, capsys, head_repo):
    p = pr(ref="mergetrain/1", head_repo=head_repo)
    assert run(monkeypatch, tmp_path, capsys, p)[0] == 1


def test_the_unfilled_template_is_refused_and_a_filled_one_passes():
    for base in Path(__file__).absolute().parents:
        template = base / ".github" / "pull_request_template.md"
        if template.is_file():
            break
    else:
        pytest.fail("no .github/pull_request_template.md found (BUILD data or source checkout)")
    text = template.read_text()
    assert pr_need.problem(text)
    filled = re.sub(r"^Need:.*$", "Need: UN-5", text, flags=re.MULTILINE)
    assert pr_need.problem(filled) is None
