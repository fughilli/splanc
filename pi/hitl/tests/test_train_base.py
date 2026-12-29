"""train_base.py: which commit a merge train's HITL selection is compared with."""

import subprocess

import pytest
import train_base as b

A, C, TIP = "a" * 40, "c" * 40, "f" * 40
BODY = f"Merge train `1`: ...\n\n- #7 @ 0123456789: x\n\nHITL tests are selected against:\nBase-commit: {A}\n\nbye"


def choose(head="mergetrain/1225-1", body=BODY, ancestor=lambda base, tip: True):
    return b.choose(head, body, TIP, ancestor)[0]


def test_a_train_is_compared_with_the_commit_it_names():
    assert choose() == A
    assert choose(body=BODY.replace("\n", "\r\n")) == A  # GitHub hands bodies back with CRLF


@pytest.mark.parametrize(
    "kw",
    [
        {"head": "feature/x"},
        {"head": "x/mergetrain/1"},
        {"body": None},
        {"body": "Merge train: no base"},
        {"body": f"Base-commit: {A[:10]}"},
        {"body": f"- #7: Base-commit: {A}"},  # a PR title can't name one
        {"body": f"Base-commit: {A}\nBase-commit: {C}"},
        {"body": f"Base-commit: {TIP}"},  # it would select nothing
        {"ancestor": lambda base, tip: False},
        {"ancestor": lambda base, tip: 1 / 0},
    ],
)
def test_anything_else_falls_back_to_main(kw):
    assert choose(**kw) is None


def test_main_prints_only_a_usable_base(monkeypatch, capsys):
    monkeypatch.setattr(b, "fetched_is_ancestor", lambda base, tip: True)
    monkeypatch.setenv("HEAD_REF", "mergetrain/1")
    monkeypatch.setenv("HEAD_SHA", TIP)
    monkeypatch.setenv("PR_BODY", BODY)
    assert b.main() == 0
    assert capsys.readouterr().out == f"{A}\n"
    monkeypatch.setenv("PR_BODY", "")
    assert b.main() == 0
    out = capsys.readouterr()
    assert out.out == "" and "main (the train names no single base commit)" in out.err


def test_the_ancestor_check_on_a_real_shallow_checkout(tmp_path, monkeypatch):
    def git(cwd, *a):
        ident = ["-c", "user.name=t", "-c", "user.email=t@t"]
        r = subprocess.run(["git", *ident, *a], cwd=cwd, capture_output=True, text=True, check=True)
        return r.stdout.strip()

    origin, ci = tmp_path / "origin", tmp_path / "ci"
    origin.mkdir()
    git(origin, "init", "-q", "-b", "main")
    shas = []
    for i in range(4):
        git(origin, "commit", "-q", "--allow-empty", "-m", str(i))
        shas.append(git(origin, "rev-parse", "HEAD"))
    git(origin, "checkout", "-q", "-b", "other", shas[0])
    git(origin, "commit", "-q", "--allow-empty", "-m", "elsewhere")
    other = git(origin, "rev-parse", "HEAD")
    git(origin, "config", "uploadpack.allowAnySHA1InWant", "true")
    git(tmp_path, "clone", "-q", "--depth=1", "-b", "main", f"file://{origin}", str(ci))
    monkeypatch.chdir(ci)
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert b.fetched_is_ancestor(shas[1], shas[3])
    assert not b.fetched_is_ancestor(other, shas[3])
    assert not b.fetched_is_ancestor("0" * 40, shas[3])
    # A full clone keeps its history: the fetch never makes it shallow.
    full = tmp_path / "full"
    git(tmp_path, "clone", "-q", f"file://{origin}", str(full))
    monkeypatch.chdir(full)
    assert b.fetched_is_ancestor(shas[1], shas[3])
    assert git(full, "rev-parse", "--is-shallow-repository") == "false"
    # Nor does it cut a developer's clone that counts as shallow because of one other branch.
    monkeypatch.delenv("GITHUB_ACTIONS")
    git(full, "fetch", "-q", "--depth=1", "origin", other)
    assert git(full, "rev-parse", "--is-shallow-repository") == "true"
    monkeypatch.setattr(b, "DEPTH", 1)
    b.fetch(shas[3])
    assert git(full, "rev-list", "--count", "origin/main") == "4"
