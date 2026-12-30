"""A repeated HITL job of a PR runs only the tests still open (pi/hitl/ci/repeat_run.py)."""

import io
import json
import zipfile

import hitl_verdict
import pytest
import repeat_run as rr
import verdict_core as vc

P = "//pi/hitl/harness:"
OK, FLAKED, DOWN, BAD, NEW = P + "ok", P + "flaked", P + "down", P + "bad", P + "new"


def _row(label, verdict, status="PASSED", why="passed", **kw):
    return dict(label=label, verdict=verdict, status=status, why=why, **kw)


EARLIER = [
    _row(OK, vc.PASS),
    _row(
        FLAKED,
        vc.FLAKY,
        "FLAKY",
        "passed after 1 failing attempt (test failed)",
        attempts=[
            {"attempt": 1, "status": "FAILED", "kind": "test", "why": "test failed"},
            {"attempt": 2, "status": "PASSED"},
        ],
    ),
    _row(DOWN, vc.RIG_DOWN, "FLAKY", "rig availability failure: rig_ssh on hitl-rig-2"),
    _row(BAD, vc.FAIL, "FAILED", "bazel FAILED"),
]
ALL = [OK, FLAKED, DOWN, BAD, NEW]


def _api(rows):
    """GitHub with one older and one newest verdict artifact, and one that expired."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("hitl-verdict.json", json.dumps(rows))
    arts = [
        {"id": 7, "name": "hitl-verdict", "expired": False},
        {"id": 9, "name": "hitl-verdict", "expired": False},
        {"id": 11, "name": "hitl-verdict", "expired": True},
    ]

    def api(path):
        if path.endswith("/zip"):
            assert path == "repos/o/r/actions/artifacts/9/zip"
            return buf.getvalue()
        assert path.startswith("repos/o/r/actions/runs/5/artifacts?")
        return json.dumps({"artifacts": arts}).encode()

    return api


def _repeat(tmp_path, monkeypatch, api, selected=ALL):
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setenv("GITHUB_RUN_ID", "5")
    sel, run, carry = (tmp_path / n for n in ("sel.txt", "run.txt", "carry.json"))
    sel.write_text("".join(t + "\n" for t in selected))
    args = ["--selected", str(sel), "--out-run", str(run), "--out-carry", str(carry)]
    assert rr.main(args, api) == 0
    return run.read_text().split(), carry


def _bep(tmp_path, statuses):
    ev = [
        {"id": {"testSummary": {"label": t}}, "testSummary": {"overallStatus": s}}
        for t, s in statuses.items()
    ]
    p = tmp_path / "bep.json"
    p.write_text("".join(json.dumps(e) + "\n" for e in ev))
    return str(p)


def _verdict(tmp_path, carry, bep=None, selected=ALL):
    sel = tmp_path / "sel.txt"
    sel.write_text("".join(t + "\n" for t in selected))
    out = {k: tmp_path / k for k in ("v.json", "f.json", "s.md")}
    argv = ["--targets", str(sel), "--carry", str(carry), "--json-out", str(out["v.json"])]
    argv += ["--flakes-out", str(out["f.json"]), "--summary", str(out["s.md"])]
    rc = hitl_verdict.main(argv + (["--bep", bep, "--bazel-exit", "0"] if bep else []))
    rows = {r["label"]: r for r in json.loads(out["v.json"].read_text())}
    return rc, rows, json.loads(out["f.json"].read_text()), out["s.md"].read_text()


def test_only_open_tests_run_again(tmp_path, monkeypatch):
    run, _ = _repeat(tmp_path, monkeypatch, _api(EARLIER))
    assert run == [DOWN, BAD, NEW]  # a down rig is open even when a retry passed


def _gone(path):
    raise RuntimeError("HTTP 502")


def _empty(path):
    return b'{"artifacts": []}'


@pytest.mark.parametrize(
    "api", [_gone, _empty, _api([{"label": OK, "surprise": 1}]), _api({"no": "list"})]
)
def test_without_a_usable_earlier_verdict_everything_runs(tmp_path, monkeypatch, api, capsys):
    run, carry = _repeat(tmp_path, monkeypatch, api)
    assert run == ALL and json.loads(carry.read_text()) == []
    assert "::warning" in capsys.readouterr().out


def test_the_new_verdict_holds_both_and_files_no_flake_twice(tmp_path, monkeypatch):
    run, carry = _repeat(tmp_path, monkeypatch, _api(EARLIER))
    bep = _bep(tmp_path, dict.fromkeys(run, "PASSED"))
    rc, rows, flakes, md = _verdict(tmp_path, carry, bep)
    assert rc == 0 and set(rows) == set(ALL) and flakes == []
    assert rows[FLAKED]["verdict"] == vc.FLAKY and rows[FLAKED]["carried"]
    assert not rows[BAD]["carried"]
    table, rest = md.split("**Not repeated: 2 test(s)")
    assert f"`{BAD}` | pass" in table and OK not in table and FLAKED not in table
    assert f"- `{OK}`" in rest and f"- `{FLAKED}`" in rest
    # The next attempt builds on it: nothing is open any more, and the verdict stays whole.
    run, carry = _repeat(tmp_path, monkeypatch, _api(list(rows.values())))
    assert run == []
    rc, rows, _, _ = _verdict(tmp_path, carry)
    assert rc == 0 and set(rows) == set(ALL)


def test_a_test_that_is_still_open_after_the_repeat_is_red(tmp_path, monkeypatch):
    run, carry = _repeat(tmp_path, monkeypatch, _api(EARLIER))
    bep = _bep(tmp_path, {DOWN: "PASSED", BAD: "FAILED"})  # NEW: no result at all
    rc, rows, _, _ = _verdict(tmp_path, carry, bep)
    assert rc == 1 and rows[BAD]["verdict"] == rows[NEW]["verdict"] == vc.FAIL


def test_a_result_of_this_attempt_beats_a_carried_one(tmp_path):
    carry = tmp_path / "carry.json"
    carry.write_text(json.dumps([dict(EARLIER[0], carried=True)]))
    rc, rows, _, _ = _verdict(tmp_path, carry, _bep(tmp_path, {OK: "FAILED"}), [OK])
    assert rc == 1 and rows[OK]["verdict"] == vc.FAIL


def test_an_unreadable_carry_file_never_passes_a_test(tmp_path):
    (tmp_path / "carry.json").write_text("{")
    rc, rows, _, _ = _verdict(tmp_path, tmp_path / "carry.json", None, [OK])
    assert rc == 1 and rows[OK]["verdict"] == vc.FAIL
