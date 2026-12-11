"""Reservation.tmp: copies land in a per-reservation dir, never a fixed /tmp/ name.

Regression for 2026-12-03/04 on hitl-rig-mac-2: a darwin rig runs every reservation
as the same user on the host's one /tmp, and scp gives a new file the source's mode
(a bazel-out bundle is 0555). The first flash left /tmp/esp32c6_netstack_flashbundle.tar
read-only, so every later copy failed `scp: dest open ...: Permission denied` — 12
netstack tests across PR #719's hitl_tests run. The same 0555 copy also broke a second
copy within one reservation (fx_bench's recovery reflash)."""

import re
import subprocess
from pathlib import Path

import hitl_client
import pytest
from hitl_client import Reservation, ReserveError, reservation_tmp_dir


class _Proc:
    def __init__(self, rc=0):
        self.returncode, self.stdout, self.stderr = rc, "", ""


@pytest.fixture
def res(monkeypatch):
    r = Reservation(server="http://rig:8087")
    r.id, r.user, r.host, r.port, r._keyfile = "ab12cd34", "hitl", "rig", 22, "/k/id"
    r.ssh_calls, r.scp_calls = [], []

    def fake_ssh(cmd, capture=False, timeout=None, _raw=False):
        r.ssh_calls.append(cmd)
        return _Proc()

    def fake_run(argv, check=False, **kw):
        assert argv[0] == "scp"
        r.scp_calls.append(argv)
        return _Proc()

    monkeypatch.setattr(r, "ssh", fake_ssh)
    monkeypatch.setattr(hitl_client.subprocess, "run", fake_run)
    return r


def test_tmp_dir_is_named_by_the_reservation_id():
    assert reservation_tmp_dir("ab12cd34") == "/tmp/hitl-res-ab12cd34"
    for bad in ("", "../x", "a b", "a;rm -rf /"):
        with pytest.raises(ReserveError):
            reservation_tmp_dir(bad)


def test_tmp_is_made_once_and_fresh(res):
    assert res.tmp == "/tmp/hitl-res-ab12cd34"
    assert res.tmp == "/tmp/hitl-res-ab12cd34"
    assert len(res.ssh_calls) == 1
    # A leftover of the same name is replaced, and the dir is private to the holder.
    assert "rm -rf /tmp/hitl-res-ab12cd34" in res.ssh_calls[0]
    assert "mkdir -m 700 -p /tmp/hitl-res-ab12cd34" in res.ssh_calls[0]


def test_tmp_needs_an_active_reservation():
    r = Reservation(server="http://rig:8087")
    with pytest.raises(ReserveError):
        r.tmp


def test_tmp_create_failure_is_reported(res, monkeypatch):
    monkeypatch.setattr(res, "ssh", lambda *a, **k: _Proc(rc=1))
    with pytest.raises(ReserveError, match="could not create /tmp/hitl-res-ab12cd34"):
        res.tmp


def test_put_and_scp_to_default_into_the_scratch_dir(res):
    bundle = "/out/esp32c6_netstack_flashbundle.tar"
    assert res.put(bundle) == "/tmp/hitl-res-ab12cd34/esp32c6_netstack_flashbundle.tar"
    assert res.scp_to(["/a/hitl_improv.py", "/a/improv.py"]) == [
        "/tmp/hitl-res-ab12cd34/hitl_improv.py",
        "/tmp/hitl-res-ab12cd34/improv.py",
    ]
    assert res.scp_calls[0][-2:] == [
        bundle,
        "hitl@rig:/tmp/hitl-res-ab12cd34/esp32c6_netstack_flashbundle.tar",
    ]
    assert res.scp_calls[1][-1] == "hitl@rig:/tmp/hitl-res-ab12cd34/"
    assert res.put(bundle, "b1_x.tar") == "/tmp/hitl-res-ab12cd34/b1_x.tar"


def test_a_second_copy_of_the_same_file_removes_the_read_only_first(res):
    res.put("/out/b.tar")
    n = len(res.ssh_calls)
    res.put("/out/b.tar")
    assert res.ssh_calls[n:] == ["rm -f /tmp/hitl-res-ab12cd34/b.tar"]
    res.put("/out/c.tar")  # a new name needs no removal
    assert len(res.ssh_calls) == n + 1


def test_release_removes_the_scratch_dir(res, monkeypatch):
    monkeypatch.setattr(hitl_client, "_post", lambda *a, **k: {})
    res.put("/out/b.tar")
    res.release()
    assert res.ssh_calls[-1] == "rm -rf /tmp/hitl-res-ab12cd34"


def test_release_without_a_scratch_dir_runs_nothing(res, monkeypatch):
    monkeypatch.setattr(hitl_client, "_post", lambda *a, **k: {})
    res.release()
    assert res.ssh_calls == []


def test_a_failing_scp_still_raises(res, monkeypatch):
    def boom(argv, check=False, **kw):
        raise subprocess.CalledProcessError(1, argv)

    monkeypatch.setattr(hitl_client.subprocess, "run", boom)
    with pytest.raises(subprocess.CalledProcessError):
        res.put("/out/b.tar")


# --- no script copies onto a rig under a fixed /tmp/ name ----------------------

_FIXED_TMP = [
    # scp_to(..., "/tmp/...") / scp_to(..., f"/tmp/...")
    re.compile(r"scp_to\((?:[^()]|\([^()]*\))*,\s*f?[\"']/tmp\b"),
    # remote = "/tmp/" + os.path.basename(bundle)
    re.compile(r"[\"']/tmp/[\"']\s*\+\s*os\.path\.basename"),
    # hitl-flash /tmp/<bundle> / PYTHONPATH=/tmp python3 /tmp/<shipped>.py
    re.compile(r"hitl-flash /tmp/|PYTHONPATH=/tmp\b"),
]


def _sources():
    try:
        from python.runfiles import runfiles

        r = runfiles.Create()
        roots = [Path(r.Rlocation("_main/pi/hitl/" + d)) for d in ("harness", "phone")]
    except Exception:  # noqa: BLE001 — outside bazel: the source tree
        here = Path(__file__).resolve().parent.parent
        roots = [here / "harness", here / "phone"]
    files = [p for root in roots for p in root.rglob("*.py")]
    assert any(p.name == "hitl_e2e.py" for p in files), roots
    return files


def test_no_harness_copies_to_a_fixed_tmp_name():
    hits = [
        f"{p.name}: {line.strip()}"
        for p in _sources()
        for line in p.read_text(encoding="utf-8").splitlines()
        if any(rx.search(line) for rx in _FIXED_TMP)
    ]
    assert not hits, "copy into Reservation.tmp (res.put / res.scp_to) instead:\n" + "\n".join(hits)
