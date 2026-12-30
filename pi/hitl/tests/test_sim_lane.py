"""The optional simulated-C6 HITL lane (.github/workflows/hitl-sim.yaml, owner D-952).

Pinned: the pyrite backend stays off unless HITL_BACKEND=pyrite (a normal run's
Reservation is the rig one and the shims are never on the import path); the lane skips
without its secret and never gates; the report puts each simulator verdict next to the
real rig's and only calls a difference where both ran.
"""

import asyncio
import importlib.util
import json
import os
import re
import socket
import subprocess
import sys
import threading
from pathlib import Path

import board_caps
import dut_console
import hitl_client
import provision
import pytest
import sim_compare
import sim_plan


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001
        pass
    for base in Path(__file__).absolute().parents:
        if (base / relpath).is_file():
            return base / relpath
    pytest.skip(f"{relpath} not found")


T = sim_plan.Test


def _ci_tests():
    return _repo_file("pi/hitl/sim/ci_tests.txt").read_text()


def _backend_module():
    """pyrite_backend, imported under another name (see test_backend_is_off_by_default)."""
    path = _repo_file("pi/hitl/harness/pyrite_backend.py")
    spec = importlib.util.spec_from_file_location("pyrite_backend_under_test", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_backend_is_off_by_default():
    assert os.environ.get("HITL_BACKEND") != "pyrite"
    assert hitl_client.Reservation.__module__ == "hitl_client"
    assert "pyrite_backend" not in sys.modules
    assert not any(p.rstrip("/").endswith("shims/python") for p in sys.path)


def test_ci_test_list_parses_to_harness_labels():
    labels = [t.label for t in sim_plan.parse(_ci_tests())]
    assert labels and len(labels) == len(set(labels))
    assert all(re.fullmatch(r"//pi/hitl/harness:\w+", x) for x in labels)


def test_plan_parses_marks_and_rejects_a_mark_without_a_reason():
    got = sim_plan.parse("# c\n\n//a:b 60\n//a:c 5 known-fail: why: so\n//a:d 9 not-run: long\n")
    assert got == [
        T("//a:b", 60),
        T("//a:c", 5, "known-fail", "why: so"),
        T("//a:d", 9, "not-run", "long"),
    ]
    for bad in ("//a:b", "//a:b 5 known-fail", "//a:b 5 known-fail:", "//a:b 5 skip: x"):
        with pytest.raises(ValueError, match="line 1"):
            sim_plan.parse(bad)


def test_shards_are_balanced_by_time_and_lose_nothing_but_not_run():
    tests = [T(f"//a:t{i}", s) for i, s in enumerate((9, 70, 2, 100, 60, 90, 3, 10))]
    got = sim_plan.shards([*tests, T("//a:out", 50, "not-run", "r")], 2, 2)
    assert sorted(t.seconds for s in got for t in s) == sorted(t.seconds for t in tests)
    # the longest pair on one shard, the next on the other, which also gets the short ones
    assert [[t.seconds for t in s] for s in got] == [[100, 90], [70, 60, 10, 9, 3, 2]]
    ci = [t for t in sim_plan.parse(_ci_tests()) if t.mark != "not-run"]
    assert sorted(t.label for s in sim_plan.shards(ci, 4, 2) for t in s) == sorted(
        t.label for t in ci
    )


def test_plan_cli_lists_the_run_once_tests(tmp_path):
    (tmp_path / "t").write_text("//a:x 9\n//a:y 8 known-fail: r\n//a:z 7 not-run: r\n")
    out, once = tmp_path / "out", tmp_path / "once"
    args = ["--tests", str(tmp_path / "t"), "--shards", "1", "--jobs", "2", "--shard", "0"]
    sim_plan.main([*args, "--out", str(out), "--once", str(once)])
    assert out.read_text() == "//a:x\n//a:y\n" and once.read_text() == "//a:y\n"


def test_named_tests_run_once_whatever_their_mark(tmp_path):
    (tmp_path / "t").write_text("//a:x 9\n//a:y 8\n//a:z 7 not-run: r\n")
    out, once = tmp_path / "out", tmp_path / "once"
    args = ["--tests", str(tmp_path / "t"), "--shards", "3", "--jobs", "2"]
    args += ["--shard", "0", "--out", str(out)]
    sim_plan.main([*args, "--once", str(once), "--only", "z x"])
    assert out.read_text() == once.read_text() == "//a:x\n//a:z\n"
    with pytest.raises(SystemExit, match="nope"):
        sim_plan.main([*args, "--only", "nope"])


def test_report_shows_known_failures_as_failing_and_calls_out_a_pass():
    tests = [T("//a:k", 1, "known-fail", "gap"), T("//a:n", 1, "not-run", "rig only")]
    md = sim_compare.markdown(sim_compare.compare(tests, {"//a:k": "FAIL"}, None))
    assert "0 of 1 selected" in md and "1 excluded" in md and "Unexpected passes" not in md
    assert "| `k` | FAIL | NO_RUN |  | gap |" in md
    assert "| `n` | NOT_RUN | NO_RUN |  | rig only |" in md
    rows = sim_compare.compare(tests, {"//a:k": "PASS"}, None)
    assert sim_compare.unexpected_passes(rows) == ["k"]
    assert "Unexpected passes include `k`" in sim_compare.markdown(rows)


def test_compare_calls_a_difference_only_where_both_ran():
    names = ["//a:pass", "//a:diff", "//a:flaky", "//a:rig_skipped", "//a:sim_missing"]
    tests = [T(x, 1) for x in names]
    sim = {"//a:pass": "PASS", "//a:diff": "FAIL", "//a:flaky": "FLAKY", "//a:rig_skipped": "PASS"}
    rig = {"//a:pass": "PASS", "//a:diff": "PASS", "//a:flaky": "PASS", "//a:sim_missing": "FAIL"}
    rows = {r["label"]: r for r in sim_compare.compare(tests, sim, rig)}
    assert rows["//a:pass"]["agree"] == "yes"
    assert rows["//a:diff"]["agree"] == "NO"
    assert rows["//a:flaky"]["agree"] == "yes"
    skipped = rows["//a:rig_skipped"]
    assert (skipped["sim"], skipped["rig"], skipped["agree"]) == ("PASS", "NOT_SELECTED", "")
    assert rows["//a:sim_missing"]["sim"] == "NOT_RUN" and rows["//a:sim_missing"]["agree"] == ""


def test_compare_without_a_rig_run():
    rows = sim_compare.compare([T("//a:x", 1)], {"//a:x": "PASS"}, None)
    assert [(r["sim"], r["rig"], r["agree"]) for r in rows] == [("PASS", "NO_RUN", "")]
    md = sim_compare.markdown(rows)
    assert "1 passed including retries" in md and "informational" in md
    assert "| `x` | PASS | NO_RUN |  |  |" in md


def test_rig_column_names_where_the_verdict_came_from():
    rows = sim_compare.compare([T("//a:x", 1)], {"//a:x": "PASS"}, {"//a:x": "FAIL"})
    md = sim_compare.markdown(rows, "https://example.invalid/run/1", "real rig (main @ abc1234)")
    assert (
        "| simulator | [real rig (main @ abc1234)](https://example.invalid/run/1) | agree |" in md
    )
    assert "| `x` | PASS | FAIL | NO |  |" in md


def test_first_attempts_and_hardware_revision(tmp_path, capsys):
    tests, sim, rig, report = (tmp_path / f for f in ("tests", "sim", "rig", "report"))
    tests.write_text("//a:x 1\n//a:y 2\n//a:z 3\n//a:rig 4 not-run: rig only\n")
    sim.write_text(
        json.dumps(
            [
                {"label": "//a:x", "verdict": "PASS", "attempts": [{"status": "PASSED"}]},
                {
                    "label": "//a:y",
                    "verdict": "FLAKY",
                    "attempts": [{"status": "FAILED"}, {"status": "PASSED"}],
                },
            ]
        )
    )
    rig.write_text(
        json.dumps(
            [
                {"label": "//a:x", "verdict": "FAIL"},
                {"label": "//a:y", "verdict": "RIG_DOWN"},
            ]
        )
    )
    args = ["--tests", str(tests), "--sim", str(sim), "--rig", str(rig), "--json-out", str(report)]
    for flags in ([], ["--sim-sha", "a", "--rig-sha", "b"]):
        assert sim_compare.main(args + flags) == 0
        x, y = json.loads(report.read_text())[:2]
        assert x["agree"] == "NO" and y["agree"] == ""
        assert not x["same_revision"] and not y["same_revision"]
        md = capsys.readouterr().out
        assert "1 of 3 selected" in md and "2 passed including retries" in md
        assert "1 missing, 1 excluded" in md
        assert "1 of 1 disagree with real rig (a different revision)" in md
    assert sim_compare.main(args + ["--sim-sha", "a", "--rig-sha", "a", "--only", "x y"]) == 0
    x, y = json.loads(report.read_text())
    assert x["same_revision"] and x["agree"] == "NO" and x["first_attempt"] == "PASSED"
    assert y["agree"] == "" and y["attempt_count"] == 2 and y["first_attempt"] == "FAILED"
    md = capsys.readouterr().out
    assert "1 of 2 selected" in md and "1 of 1 disagree with real rig (the same revision)" in md
    assert sim_compare.main(args + ["--only", "rig"]) == 0
    assert "0 of 1 selected" in capsys.readouterr().out


def test_opt_in_smoke_requires_complete_first_attempts(tmp_path):
    tests, sim, report = (tmp_path / f for f in ("tests", "sim", "report"))
    tests.write_text(_ci_tests())
    args = ["--tests", str(tests), "--sim", str(sim), "--json-out", str(report)]
    smoke = [
        {
            "label": "//pi/hitl/harness:" + name,
            "verdict": "PASS",
            "attempts": [{"status": "PASSED"}],
        }
        for name in sim_compare.SMOKE
    ]
    sim.write_text(json.dumps(smoke))
    assert sim_compare.main(args + ["--require-smoke"]) == 0
    for incomplete in (
        smoke[:-1],
        [*smoke[:-1], dict(smoke[-1], attempts=[])],
        [*smoke[:-1], dict(smoke[-1], verdict="FLAKY")],
    ):
        sim.write_text(json.dumps(incomplete))
        assert sim_compare.main(args) == 0
        assert sim_compare.main(args + ["--require-smoke"]) == 1
        assert sim_compare.smoke_failures(json.loads(report.read_text())) == [sim_compare.SMOKE[-1]]


def test_workflow_falls_back_to_mains_newest_rig_verdict():
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    assert "-w hitl.yaml -b main -s completed" in wf
    assert 'label="real rig (main @' in wf and "--rig-label" in wf


def test_main_always_exits_zero(tmp_path):
    tests = tmp_path / "t.txt"
    tests.write_text("//a:x 1\n")
    summary = tmp_path / "s.md"
    assert (
        sim_compare.main(
            [
                "--tests",
                str(tests),
                "--sim",
                str(tmp_path / "missing.json"),
                "--summary",
                str(summary),
            ]
        )
        == 0
    )
    assert "NOT_RUN" in summary.read_text()


def test_workflow_skips_without_the_secret_and_never_gates():
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    # A gate job decides from the secret's presence; the sim job only runs when it is set,
    # so fork PRs (no secrets) and a repo without the secret show a skipped job.
    assert "SIMANTIC_TOKEN: ${{ secrets.SIMANTIC_TOKEN }}" in wf
    assert "needs.gate.outputs.enabled == 'true'" in wf
    assert "continue-on-error: true" in wf
    # The credentials reach the installer by environment only, never a command line.
    assert not re.search(r"run:.*secrets\.", wf)
    assert "pi/hitl/sim/install_sim.sh" in wf
    assert "--test_env=HITL_BACKEND=pyrite" in wf


def test_real_rig_lane_never_selects_the_simulator():
    assert "pyrite" not in _repo_file(".github/workflows/hitl.yaml").read_text()


def test_the_lane_never_crowds_out_gating_runs():
    # On every PR and train it held half of the repo's Actions slots (2026-12-25).
    wf = _repo_file(".github/workflows/hitl-sim.yaml").read_text()
    on_pr = wf.split("  pull_request:\n", 1)[1].split("  push:\n", 1)[0]
    paths = re.findall(r"- '([^']+)'", on_pr)
    assert paths == ["pi/hitl/sim/**", ".github/workflows/hitl-sim.yaml"]
    n = int(re.search(r"SHARDS: '(\d+)'", wf)[1])
    assert n <= 4 and f"'{list(range(n))}'" in wf


def _clock(tmp_path):
    """A sim clock that stands still until its virtual microseconds (`_q[1]`) are moved."""
    path = _repo_file("pi/hitl/sim/shims/python/vtime.py")
    spec = importlib.util.spec_from_file_location("vtime", path)
    vtime = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vtime)
    clock = vtime.Clock(str(tmp_path / "vtime"), create=True)
    clock.sim_started()
    return clock


def test_a_join_timeout_is_sim_seconds(tmp_path):
    # Under virtual time a console window of N sim seconds runs on a thread that the test
    # joins for N + a margin: in host time a slow sim's window outlives it (the log is lost).
    clock = _clock(tmp_path)
    done = threading.Event()
    th = threading.Thread(target=done.wait, daemon=True)
    th.start()
    joiner = threading.Thread(target=clock.join, args=(th, 1.0), daemon=True)
    joiner.start()
    joiner.join(0.1)
    assert joiner.is_alive()  # host time passing does not end it
    clock._q[1] = 1_000_000  # one sim second later it gives up, the thread still running
    joiner.join(10)
    assert not joiner.is_alive() and th.is_alive()
    done.set()
    clock.join(th, 1.0)
    assert not th.is_alive()


def test_a_sims_ports_are_distinct_free_and_outside_the_ephemeral_range():
    # One run failed because its BLE and UART bridges were given the same port.
    mod = _backend_module()
    ports = mod._free_port_block(7)
    assert len(set(ports)) == 7 and all(20000 <= p < 32768 for p in ports)
    with socket.socket() as s:
        s.bind(("127.0.0.1", ports[3]))
        assert ports[3] not in mod._free_port_block(7)


def _backend(tmp_path):
    """A pyrite Reservation with no sim behind it."""
    res = _backend_module().PyriteReservation(server=None)
    res._dir = str(tmp_path)
    return res


def test_simulated_board_selects_the_supermini_descriptor_without_a_rig(tmp_path):
    res = _backend(tmp_path)
    assert board_caps.descriptor_for_board(res.dut_board()) == "board_caps.textproto"


def test_backend_serves_the_pid_file_commands_of_a_console_window(tmp_path):
    res = _backend(tmp_path)
    pid = tmp_path / "w" / "c.pid"
    res.ssh("mkdir -p /tmp/w; rm -f /tmp/w/c.pid")
    assert pid.parent.is_dir() and not pid.exists()
    assert res.ssh("test -s /tmp/w/c.pid").returncode == 1
    pid.write_text("1\n")
    assert res.ssh("test -s /tmp/w/c.pid").returncode == 0
    res.ssh("kill $(cat /tmp/w/c.pid) 2>/dev/null; rm -f /tmp/w/c.pid")
    assert not pid.exists()


def test_backend_runs_a_monitor_wrapped_in_stop_on_match(tmp_path):
    res = _backend(tmp_path)
    got = {}
    res._hitl_monitor = lambda args, stop: got.update(args=args, stop=stop) or "log"
    p = res.ssh(
        provision.stop_on_match("hitl-monitor --reset --seconds 40", "LEASE", 2, arm="BOOT")
    )
    assert p.stdout == "log" and got["args"] == ["--reset", "--seconds", "40"]
    seen, grace = got["stop"]
    assert grace == 2.0
    assert not seen("LEASE\nBOOT") and seen("BOOT\nLEASE")


def test_backend_serves_the_harness_own_wired_provisioning(tmp_path):
    # #1803 gave the rig-side step a new form. The backend took it for a console read, wrote
    # nothing, and 17 tests failed as if the lamp had not answered.
    res = _backend(tmp_path)
    sent = []

    def console(data, window, pid=None):
        sent.append((data, window))
        log = "[wire] PROV received (ssid=net)\n*** DHCP LEASE ACQUIRED: IP 10.0.2.15\n"
        return subprocess.CompletedProcess(["tty"], 0, log, "")

    res._console = console
    provision.wire_provision_dut(res, "net", "pass word", timeout=60)
    assert sent == [(b"PROV net pass word\n", 60.0)]
    # the console windows the tests build themselves
    res.ssh(
        "timeout 8 cat /dev/ttyACM0 & sleep 2; printf '%s\\n' 'CLOCK RESTART' > /dev/ttyACM0; wait"
    )
    assert sent[1] == (b"CLOCK RESTART\n", 8.0)
    res.ssh(dut_console.window_cmd(8, "CLOCK RESTART", lead=2))
    assert sent[2] == (b"\nCLOCK RESTART\n", 8.0)
    res.ssh(dut_console.window_cmd(2, "WIFI SCANMISS 3", write_timeout=5))
    assert sent[3] == (b"\nWIFI SCANMISS 3\n", 2.0)
    with pytest.raises(NotImplementedError, match="on the tty"):
        res.ssh("python3 -c 'something new' /dev/ttyACM0")


def test_a_wait_for_timeout_is_sim_seconds(tmp_path):
    # kiosk waited 30 host s for a push the DUT sends after 15 of its own: on a sim at a
    # third of real time it gave up 5 device seconds early, every run.
    clock = _clock(tmp_path)

    async def go():
        pushed = asyncio.get_running_loop().create_future()
        waiting = asyncio.ensure_future(clock.wait_for(pushed, 1.0))
        assert not (await asyncio.wait({waiting}, timeout=0.1))[0]  # host time does not end it
        pushed.set_result("push")
        assert await waiting == "push"
        never = asyncio.ensure_future(clock.wait_for(asyncio.Event().wait(), 1.0))
        await asyncio.sleep(0)
        clock._q[1] = 1_000_000  # one sim second later it does
        with pytest.raises(asyncio.TimeoutError):
            await never

    asyncio.run(go())
