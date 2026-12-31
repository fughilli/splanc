"""HITL lane verdict (pi/hitl/ci/verdict_core.py) and the flake report's parsing.

Pinned: which failing attempts are rig availability failures (RIG_DOWN: they FAIL the
job, name the rig, are never re-queued or skipped, and still gate when a retry passed
or the test is quarantined), that a pass after a failing attempt is FLAKY (passes, but
warns and is listed as a flake to file), that quarantined tests otherwise run and report
but never gate, that a malformed quarantine list is rejected, that no driver turns a
failed reservation, flash or provisioning into a pass, and that the workflow wires the
verdict in. The attempt logs below are trimmed from real hitl_tests job logs
(2026-10, and 2026-12-04's PR #736 run with amd-rig down after a power cut); the rest
are built from hitl_client's exact error formats.
"""

import datetime as dt
import json
import re
from pathlib import Path

import flake_report
import hitl_verdict
import pytest
import verdict_core as vc

E2E = "//pi/hitl/harness:e2e_netstack"
FX = "//pi/hitl/harness:fx_bench_netstack"
REJOIN = "//pi/hitl/harness:rejoin_loop"

ACTIVATION_TIMEOUT = """\
queued: position 7
queued: position 6
Traceback (most recent call last):
hitl_client.ReserveError: reservation 4d34850d8cfe1ca0 did not activate within 2400s
"""
NO_UNIT_REPORTED_AS_FAIL = """\
FAIL: no reachable host with a matching unit (device=any, sku=esp32c6, caps=[]); \
http://tentacle-lamp-1:8087: <urlopen error [Errno 111] Connection refused>
[junit] wrote 1 phase result(s) -> /tmp/test.xml
"""
KILLED_WHILE_QUEUED = """\
[ble-e2e] sequence: hello + 7 map windows (6706B map)
queued: position 4
queued: position 3
-- Test timed out at 2026-10-22 23:19:54 UTC --
"""
GANG_DEADLINE = """\
queued: position 43 class=pr-ci eta~46m21s
released
hitl_client.ReserveError: reservation gang of 3 did not activate (queue deadline passed; \
last: the run's queue deadline passed) (rig http://hitl-rig-2:8087)
"""
WSS_NEVER_UP = """\
reserved: id=7293a07def2bd666 on http://hitl-rig-1:8087 unit=c6-2ce684
[flash] OK — booted the app and BLE is advertising
ws never came up at wss://localhost:41023/ws: TimeoutError: timed out during opening handshake
===== DUT serial log: c6-2ce684 dut0.log (reservation 7293a07def2bd666) (last 40 of 900 lines) =====
hitl_client.ReserveError: reservation x did not activate within 2400s
"""
OFF_MARGIN = """\
reserved: id=1 on http://hitl-rig-2:8087 unit=c6-a
FAIL: 2 effect(s) off-margin, 0 missing vs golden
"""
TIMEOUT_MID_RUN = """\
reserved: id=1 on http://hitl-rig-1:8087 unit=c6-123170
BOOT_JSON {"booted": true, "lease_ms": 10313}
-- Test timed out at 2026-10-22 23:19:54 UTC --
"""
RIG_SSH = """\
reserved: id=1 on http://hitl-rig-2:8087 unit=c6-a
hitl_client.ReserveError: could not probe DUT 10.42.0.5 from the rig (ssh exited 255)
"""

# 2026-12-04, PR #719 on hitl-rig-mac-2 (a phone bench with no provisioning AP). The
# causes are fixed in hitl_client (no AP-less rig in the unpinned pool, a private
# scratch dir per reservation), so if either comes back it must FAIL loudly, not be
# skipped as infra (owner: CI hygiene). With RIG_DOWN an AP-less rig fails as "rig".
NO_AP_E2E = """\
reserved: id=02e50694676dd5fa on http://hitl-rig-mac-2:8087 unit=c6-red class=pr-ci
[serial] serial-capture: none

FAIL: no WiFi credentials for provisioning: pass --wifi-ssid (or $HITL_WIFI_SSID); \
the rig offered none (its /status failed, or it runs no provisioning AP)
released
"""
NO_AP_FX_BENCH = """\
reserved: id=6c0289a80fce71c9 on http://hitl-rig-mac-2:8087 unit=c6-green class=pr-ci
released
no WiFi: rig serves no AP; pass --wifi-ssid or --device-ws
"""
SCP_DENIED = """\
reserved: id=5d5e568d7fcc42e7 on http://hitl-rig-mac-2:8087 unit=c6-blue class=pr-ci
[flash] copying esp32c6_netstack_flashbundle.tar -> hitl-rig-mac-2:/tmp/esp32c6_netstack_flashbundle.tar
scp: dest open "/tmp/esp32c6_netstack_flashbundle.tar": Permission denied
released
Traceback (most recent call last):
    res.scp_to([bundle], "/tmp/")
subprocess.CalledProcessError: Command '['scp', '-i', '/tmp/hitl-key-9h5ecjhy/id']' returned \
non-zero exit status 1.
"""


# 2026-12-04, PR #736: the Android lane's one pinned rig was down after a power cut.
AMD_RIG_DOWN = """\
[reserve] 'android-phone' on http://amd-rig:8088
Traceback (most recent call last):
  File "hitl_client.py", line 673, in _pick_server
    raise ReserveError(
hitl_client.ReserveError: no reachable host with a matching unit (device=android-phone, \
sku=any, caps=[]); http://amd-rig:8088: <urlopen error timed out>
"""
QUEUED_ON = "queued: position 2 class=pr-ci eta~1m00s\n"
RESERVED_ON_MAC2 = "reserved: id=1 on http://hitl-rig-mac-2:8087 unit=c6-red class=pr-ci\n"


@pytest.mark.parametrize(
    "log,kind,why",
    [
        (ACTIVATION_TIMEOUT, "rig", "reservation_timeout"),
        # hitl_client's progress-driven give-ups (#376)
        (
            "[x] reserving on http://hitl-rig-2:8087\n"
            + QUEUED_ON
            + "hitl_client.ReserveError: reservation ab12 did not activate "
            "before the CI deadline (HITL_DEADLINE; waited 14400s)\n",
            "rig",
            "ci_deadline",
        ),
        (
            "[reserve] 'c6' on http://hitl-rig-2:8087\n"
            + QUEUED_ON
            + "hitl_client.ReserveError: reservation ab12 did not activate (queue stalled: "
            "no progress for 3600s, HITL_QUEUE_STALL_TIMEOUT=3600; waited 5000s)\n",
            "rig",
            "queue_stalled on hitl-rig-2",
        ),
        (
            "FAIL: reservation ab12 did not activate (rig unhealthy: daemon unreachable for 301s)\n",
            "rig",
            "rig_unreachable",
        ),
        # hitl_client now names the rig in every give-up
        (
            "FAIL: reservation ab12 did not activate (rig unhealthy: daemon unreachable for "
            "301s) (rig http://hitl-rig-1:8087)\n",
            "rig",
            "rig_unreachable on hitl-rig-1",
        ),
        (
            "hitl_client.ReserveError: reservation released before activating: rig restarting "
            "(rig http://hitl-rig-2:8087)\n",
            "rig",
            "released_before_activating on hitl-rig-2",
        ),
        (
            "rebalanced: http://hitl-rig-1:8087 still queued; started on http://hitl-rig-2:8087 "
            "as ab12\nreservation ab12 did not activate (rig unhealthy: no unit can serve this "
            "request for 600s)\n",
            "rig",
            "no_unit_can_serve on hitl-rig-2",
        ),
        (
            "reservation ab12 did not activate within the 21600s safety cap (HITL_ACTIVATE_MAX)\n",
            "rig",
            "reservation_timeout",
        ),
        (
            "hitl_client.ReserveError: reservation released before activating: rig restarting\n",
            "rig",
            "released_before_activating",
        ),
        (
            "hitl_client.ReserveError: no hosts: set --server, $HITL_HOSTS/$HITL_SERVERS, or "
            "join a tailnet with rigs tagged tag:splanc-hitl\n",
            "rig",
            "no_matching_unit",
        ),
        (
            RESERVED_ON_MAC2 + "hitl_client.ReserveError: http://hitl-rig-mac-2:8087/reservation"
            "/1/wifi: 501 no AP\n",
            "rig",
            "rig_http on hitl-rig-mac-2",
        ),
        (
            RESERVED_ON_MAC2 + "hitl_client.ReserveError: tunnel to 10.42.0.5:443 via "
            "hitl-rig-mac-2 did not come up (ssh exited 255)\n",
            "rig",
            "rig_ssh on hitl-rig-mac-2",
        ),
        # HITL_HOLD_MAX expiry: the test held its unit too long -> a test problem
        (
            "reserved: id=1 on http://hitl-rig-1:8087 unit=c6-1\n[hitl] held the unit for "
            "HITL_HOLD_MAX=3600s; terminating to free it\n",
            "test",
            "failed",
        ),
        # every candidate unreachable (the real #736 amd-rig line) names the rig
        (AMD_RIG_DOWN, "rig", "no_matching_unit on amd-rig"),
        (NO_UNIT_REPORTED_AS_FAIL, "rig", "no_matching_unit on tentacle-lamp-1"),
        (KILLED_WHILE_QUEUED, "rig", "killed_while_queued"),
        # a mesh gang that never activated whole before the deadline: not "killed"
        (GANG_DEADLINE, "rig", "gang_deadline on hitl-rig-2"),
        (RIG_SSH, "rig", "rig_ssh on hitl-rig-2"),
        # A DUT that never opens its socket can be the firmware: an ordinary failure
        # (and the attached serial log's text doesn't count as the test's output).
        (NO_AP_E2E, "test", "test failure marker"),
        (NO_AP_FX_BENCH, "rig", "no_ap on hitl-rig-mac-2"),
        (SCP_DENIED, "test", "failed"),
        (WSS_NEVER_UP, "test", "failed"),
        (OFF_MARGIN, "test", "test failure marker"),
        (TIMEOUT_MID_RUN, "test", "failed"),
        ("", "test", "failed"),
    ],
)
def test_classify_attempt(log, kind, why):
    assert vc.classify_attempt(log) == (kind, why)


ANALYZER_STOPPED = (
    "[capture] the logic analyzer returned no samples twice (the broker acquired again itself): "
    "an analyzer failure, not a finding about the lamp\n"
)
ON_RIG2 = "reserved: id=1 on http://hitl-rig-2:8087 unit=c6-003f08 waited=3s\n"


@pytest.mark.parametrize(
    "log",
    [
        ON_RIG2 + ANALYZER_STOPPED,
        # mesh_lone_gateway reports it inside its own FAIL line, then its verdict
        ON_RIG2
        + "[mesh_lone_gateway] run: FAIL RuntimeError('wire a next_before: "
        + ANALYZER_STOPPED
        + "[mesh_lone_gateway] RESULT FAIL ['run: RuntimeError(...)']\n",
        ON_RIG2 + ANALYZER_STOPPED + "verdict=FAIL\n",
    ],
)
def test_an_analyzer_stop_is_a_failure_under_its_own_name(log):
    assert vc.classify_attempt(log) == ("test", "analyzer stopped without data on hitl-rig-2")


def test_a_wrong_lamp_is_never_named_an_analyzer_stop():
    wrong = "[FAIL] 3 pixel(s) differ (best offset 0): []\nverdict=FAIL\n"
    assert vc.classify_attempt(ON_RIG2 + wrong) == ("test", "test failure marker")
    # The lamp was already wrong when the analyzer stopped: the lamp's failure keeps its name.
    log = ON_RIG2 + wrong + ANALYZER_STOPPED
    assert vc.classify_attempt(log) == ("test", "test failure marker")
    step = "[mesh_lone_gateway] back_b: FAIL b shows the wrong pattern {}\n"
    assert "analyzer" not in vc.classify_attempt(ON_RIG2 + step + ANALYZER_STOPPED)[1]
    # A trigger that never fired within its time is a finding about the lamp.
    never = "[capture] hitl-capture failed (rc=1)\ntrigger D0=r never fired after 5s\n"
    assert vc.classify_attempt(ON_RIG2 + never) == ("test", "failed")


def test_an_analyzer_abort_that_was_waited_out_names_no_failure():
    # led_capture_core.AbortWait's own lines, then a failure of another kind.
    waited = (
        "[capture] double abort 1 of the analyzer in this test: waiting 10 s, then try 1 of 3."
        ' hitl-capture: 500: {"error":"acquisition aborted twice: the analyzer returned no'
        ' samples, not a finding about the line. first: sigrok exit 0"}\n'
        "[capture] the analyzer works again, 16 s after its first double abort (try 1 of 3)\n"
    )
    wrong = "[FAIL] 3 pixel(s) differ (best offset 0): []\nverdict=FAIL\n"
    assert vc.classify_attempt(ON_RIG2 + waited + wrong) == ("test", "test failure marker")
    assert vc.classify_attempt(ON_RIG2 + waited) == ("test", "failed")
    # Every try empty: the failure keeps the analyzer's name.
    stop = ANALYZER_STOPPED.replace("itself):", "itself), and in 3 later tries:")
    assert vc.classify_attempt(ON_RIG2 + waited + stop) == (
        "test",
        "analyzer stopped without data on hitl-rig-2",
    )


def test_an_analyzer_stop_gates_like_any_failure_and_shows_in_the_flake():
    stop = ON_RIG2 + ANALYZER_STOPPED
    logs = {"a": stop, "b": stop}
    att = [vc.Attempt(1, "FAILED", "a"), vc.Attempt(2, "FAILED", "b")]
    assert vc.judge(vc.Outcome("//x:y", "FAILED", att), logs.get, att)[0] == vc.FAIL
    att = [vc.Attempt(1, "FAILED", "a"), vc.Attempt(2, "PASSED", "")]
    v, why, _ = vc.judge(vc.Outcome("//x:y", "FLAKY", att), logs.get, att)
    assert v == vc.FLAKY
    assert why == "passed after 1 failing attempt (analyzer stopped without data on hitl-rig-2)"


def test_a_rig_without_an_ap_is_rig_down_naming_the_rig():
    # provision.no_ap's line (the ~15 drivers that used to SKIP) and the SystemExit form.
    log = (
        "reserved: id=29d04b6e604b4350 on http://hitl-rig-mac-2:8087 unit=c6-red class=pr-ci\n"
        "[serial] serial-capture: none\n"
        "[wide] FAIL: the rig serves no AP (rig http://hitl-rig-mac-2:8087)\n"
        "released\n"
    )
    assert vc.classify_attempt(log) == ("rig", "no_ap on hitl-rig-mac-2")
    log = (
        "reserved: id=1 on http://hitl-rig-mac-2:8087 unit=c6-blue class=pr-ci\n"
        "released\nrig serves no AP (pass --wifi-ssid/--wifi-pass)\n"
    )
    assert vc.classify_attempt(log) == ("rig", "no_ap on hitl-rig-mac-2")


@pytest.mark.parametrize(
    "summary",
    [
        # the drivers' verdict summaries after provision.ungraded / no_ap (HITL run
        # 48443177626: kiosk, lamp_power, effect_store, live_latency, wide_uniforms)
        "RESULT kiosk verdict=FAIL fw=None \n[kiosk] FAIL the DUT was never reached\n",
        "RESULT live_latency verdict=FAIL (no run)\n",
        'RESULT wide_uniforms verdict=FAIL fw=None no-run\n[wide] reasons: ["no run"]\n',
    ],
)
def test_the_summary_after_a_rig_error_is_still_rig_down(summary):
    log = (
        "reserved: id=54b4c14969859c1a on http://hitl-rig-mac-2:8087 unit=c6-yellow class=pr-ci\n"
        "[serial] serial-capture: none\n"
        "[kiosk] FAIL: the rig serves no AP (rig http://hitl-rig-mac-2:8087)\n"
        "released\n" + summary
    )
    assert vc.classify_attempt(log) == ("rig", "no_ap on hitl-rig-mac-2")


def test_a_rig_ble_stall_is_rig_down_naming_the_rig():
    # kiosk_netstack on rig-1 (HITL run 49953635343): every product check passed, then
    # the rig's Improv provisioner sat behind the rig's AP lock until ssh killed it.
    # The driver now says so before its checks fail, and the verdict blames the rig.
    log = (
        "reserved: id=26c8db2350f84edf on http://hitl-rig-1:8087 unit=c6-711f48 class=pr-ci\n"
        "[kiosk] ble replies: ['welcome', 'kiosk_status'] pushes=['KIOSK_EVENT_ACTIVITY']\n"
        "[kiosk] rig BLE stalled: rig AP lock busy for 150s (adapter released meanwhile) "
        "(rig http://hitl-rig-1:8087)\n"
        "released\n"
        "RESULT kiosk verdict=FAIL fw=None ble=8/9\n"
        "[kiosk] FAIL ble/improv_graded: rig BLE stalled: rig AP lock busy for 150s\n"
    )
    assert vc.classify_attempt(log) == ("rig", "rig_ble on hitl-rig-1")
    # provision_dut's error carries the provisioner's JSON: the same line, rig-side.
    log = (
        "reserved: id=1 on http://hitl-rig-2:8087 unit=c6-003f08 class=pr-ci\n"
        'FAIL: provisioner exited 1: {"ok": false, "rig_side": true, "error": "rig BLE '
        "stalled: still waiting for the rig's BLE adapter/AP locks after 260s\"}\n"
    )
    assert vc.classify_attempt(log) == ("rig", "rig_ble on hitl-rig-2")


def test_a_board_left_unrestored_is_rig_down_and_a_failed_gate_stays_the_tests():
    # safe_start_gate on rig-1 (train 1227-503): every check passed, then the flash that
    # puts the board back to a plain image ran out of time. Never a pass (the next user
    # would get the fault image), named as the rig's, after the test's RESULT.
    log = (
        "reserved: id=c0dba19951f7db87 on http://hitl-rig-1:8087 unit=c6-711f48 class=pr-ci\n"
        "[safe-gate] ok   the loader answers over Wi-Fi\n"
        "[restore] flash still running after 300 s; its output so far:\n"
        "[safe-gate] RESULT PASS\n"
        "rig could not restore DUT c6-711f48 after the test: the restore flash ran out of "
        "time (300 s)\n"
    )
    assert vc.classify_attempt(log) == ("rig", "dut_restore on hitl-rig-1")
    failed = log.replace("[safe-gate] RESULT PASS", "[safe-gate] RESULT FAIL x\n[safe-gate] FAIL x")
    assert vc.classify_attempt(failed)[0] == "test"


def test_a_failure_marker_beats_a_rig_line():
    log = OFF_MARGIN + "hitl_client.ReserveError: reservation y did not activate within 60s\n"
    assert vc.classify_attempt(log)[0] == "test"


# --- BEP -> verdict --------------------------------------------------------


# Train 1224-321 (2026-12-24), //pi/hitl/harness:mesh_gateway_absent: attempt 1 reached
# rig-4 and failed on its own (two DUTs left in the update loader); the retries ran out of
# CI time queueing on rig-1 and rig-5.
UPDATE_LOADER = """\
queued: position 1 class=pr-ci eta~0s (no queue progress for 6m09s)
reserved: id=512df5f18ea8fdbc on http://hitl-rig-4:8087 unit=c6-70d350 class=pr-ci waited=13679s
[gang] 3 DUTs on http://hitl-rig-4:8087: c6-70d350, c6-86ff9c, c6-877188
[drive] 60-LED map + effect latched
released held=95s
[drive] device error: {'type': 'error', 'code': 'unsupported', 'message': 'the device is in its update loader'}
"""
CI_DEADLINE = """\
released
Traceback (most recent call last):
hitl_client.ReserveError: reservation 773d3780241ed2ff did not activate before the CI deadline \
(HITL_DEADLINE; waited 0s) (rig http://hitl-rig-1:8087)
"""


def _bep(*events):
    lines = []
    for label, attempts, overall in events:
        for n, (status, log) in enumerate(attempts, 1):
            lines.append(
                json.dumps(
                    {
                        "id": {"testResult": {"label": label, "run": 1, "shard": 1, "attempt": n}},
                        "testResult": {
                            "status": status,
                            "testActionOutput": [{"name": "test.log", "uri": "file://" + log}],
                        },
                    }
                )
            )
        lines.append(
            json.dumps(
                {
                    "id": {"testSummary": {"label": label}},
                    "testSummary": {"overallStatus": overall, "attemptCount": len(attempts)},
                }
            )
        )
    lines.append("not json")  # tolerated
    return vc.parse_bep(lines)


LOGS = {
    "/l/act": ACTIVATION_TIMEOUT,
    "/l/queued": KILLED_WHILE_QUEUED,
    "/l/wss": WSS_NEVER_UP,
    "/l/margin": OFF_MARGIN,
    "/l/amd": AMD_RIG_DOWN,
    "/l/ssh": RIG_SSH,
    "/l/ok": "reserved: id=1\nPASS\n",
    "/l/loader": UPDATE_LOADER,
    "/l/deadline": CI_DEADLINE,
}


def _read(path):
    return LOGS[path]


def _v(runs, quarantine=None, requested=(E2E, FX, REJOIN)):
    return {r.label: r for r in vc.verdict(requested, runs, quarantine or {}, _read)}


def test_pass_flaky_fail_and_rig_down():
    run = _bep(
        (E2E, [("FAILED", "/l/wss"), ("PASSED", "/l/ok")], "FLAKY"),
        (FX, [("FAILED", "/l/margin")] * 3, "FAILED"),
        (REJOIN, [("FAILED", "/l/act"), ("TIMEOUT", "/l/queued"), ("FAILED", "/l/act")], "FAILED"),
    )
    v = _v([run])
    assert v[E2E].verdict == vc.FLAKY
    assert v[E2E].why == "passed after 1 failing attempt (failed)"
    assert v[FX].verdict == vc.FAIL
    assert v[REJOIN].verdict == vc.RIG_DOWN
    assert v[REJOIN].why == ("rig availability failure: killed_while_queued, reservation_timeout")
    assert [r.label for r in vc.gating_failures(v.values())] == [FX, REJOIN]


def test_a_rig_down_attempt_fails_even_when_a_retry_passed_elsewhere():
    # rig-2's tunnel died; the retry landed on a healthy rig and passed. The job
    # must still go red and name rig-2.
    run = _bep((E2E, [("FAILED", "/l/ssh"), ("PASSED", "/l/ok")], "FLAKY"))
    v = _v([run], requested=(E2E,))
    assert v[E2E].verdict == vc.RIG_DOWN
    assert v[E2E].why == "rig availability failure: rig_ssh on hitl-rig-2"
    assert vc.gating_failures(v.values()) == [v[E2E]]
    assert vc.down_rigs(v.values()) == ["hitl-rig-2"]


def test_a_rig_down_beats_a_test_failure_in_the_same_target():
    run = _bep((FX, [("FAILED", "/l/margin"), ("FAILED", "/l/amd")], "FAILED"))
    v = _v([run], requested=(FX,))
    assert v[FX].verdict == vc.RIG_DOWN and "amd-rig" in v[FX].why


def test_a_rig_down_that_also_failed_on_its_own_names_the_test_failure():
    # Still RIG_DOWN (the outage shows), but the why carries attempt 1's own failure, so
    # a consumer (the merge train) never re-runs it as infra.
    run = _bep((FX, [("FAILED", "/l/loader"), ("FAILED", "/l/deadline")], "FAILED"))
    v = _v([run], requested=(FX,))
    assert v[FX].verdict == vc.RIG_DOWN
    assert v[FX].why == (
        "rig availability failure: ci_deadline on hitl-rig-1; test failure (attempt 1: failed)"
    )
    assert vc.TEST_FAILURE_WHY in v[FX].why
    # Across invocations too: the test failure in the first, the outage in the second.
    first = _bep((FX, [("FAILED", "/l/loader")], "FAILED"))
    second = _bep((FX, [("FAILED", "/l/deadline")], "FAILED"))
    v = _v([first, second], requested=(FX,))
    assert v[FX].verdict == vc.RIG_DOWN and vc.TEST_FAILURE_WHY in v[FX].why
    # A pass after them is no real failure: no test-failure note.
    passed = _bep(
        (FX, [("FAILED", "/l/loader"), ("FAILED", "/l/deadline"), ("PASSED", "/l/ok")], "FLAKY")
    )
    assert vc.TEST_FAILURE_WHY not in _v([passed], requested=(FX,))[FX].why


def test_a_rig_down_in_any_invocation_counts():
    first = _bep((REJOIN, [("FAILED", "/l/amd")], "FAILED"))
    passed = _bep((REJOIN, [("PASSED", "/l/ok")], "PASSED"))
    v = _v([first, passed], requested=(REJOIN,))
    assert v[REJOIN].verdict == vc.RIG_DOWN
    # every attempt of both invocations is in the report
    assert len(v[REJOIN].attempts) == 2


def test_quarantine_never_hides_a_down_rig():
    run = _bep((FX, [("FAILED", "/l/amd")] * 3, "FAILED"))
    v = _v([run], {FX: _entry(FX)}, requested=(FX,))
    assert v[FX].verdict == vc.RIG_DOWN
    assert vc.gating_failures(v.values()) == [v[FX]]


def test_summary_names_the_down_rigs():
    run = _bep(
        (E2E, [("FAILED", "/l/ssh"), ("PASSED", "/l/ok")], "FLAKY"),
        (FX, [("FAILED", "/l/amd")] * 2, "FAILED"),
        (REJOIN, [("PASSED", "/l/ok")], "PASSED"),
    )
    res = list(_v([run]).values())
    md = vc.summary_markdown(res, {}, dt.date(2026, 12, 4))
    assert "**Rig availability failure on: amd-rig, hitl-rig-2**" in md
    assert (
        f"| `{E2E}` | **FAIL (rig down)** | FLAKY | rig availability failure: rig_ssh on hitl-rig-2 |"
        in md
    )


def test_a_pass_after_a_failing_attempt_is_flaky_and_never_gates():
    run = _bep(
        (E2E, [("FAILED", "/l/wss"), ("TIMEOUT", "/l/margin"), ("PASSED", "/l/ok")], "FLAKY"),
        (REJOIN, [("PASSED", "/l/ok")], "PASSED"),
    )
    v = _v([run], requested=(E2E, REJOIN))
    assert v[E2E].verdict == vc.FLAKY
    assert v[E2E].why == "passed after 2 failing attempts (failed, test failure marker)"
    assert v[REJOIN].verdict == vc.PASS and v[REJOIN].why == "passed"
    assert vc.gating_failures(v.values()) == []
    assert vc.flakes(v.values()) == [v[E2E]]
    assert vc.flake_record(v[E2E]) == {
        "test": E2E,
        "why": v[E2E].why,
        "quarantined": False,
        "failed_attempts": [
            {
                "invocation": 0,
                "attempt": 1,
                "status": "FAILED",
                "why": "failed",
                "rig": "hitl-rig-1",
                "unit": "c6-2ce684",
                "reservation": "7293a07def2bd666",
            },
            {
                "invocation": 0,
                "attempt": 2,
                "status": "TIMEOUT",
                "why": "test failure marker",
                "rig": "hitl-rig-2",
                "unit": "c6-a",
                "reservation": "1",
            },
        ],
        "passed_attempt": 3,
    }


def test_reservation_of_reads_the_last_reservation_before_the_serial_tail():
    log = (
        "reserved: id=a on http://hitl-rig-1:8087 unit=c6-1 class=pr-ci\n"
        "reserved: id=b on http://hitl-rig-mac-2:8087 unit=c6-red class=pr-ci\n"
        "===== DUT serial log: x\nreserved: id=z on http://nope:1 unit=u\n"
    )
    assert vc.reservation_of(log) == {"rig": "hitl-rig-mac-2", "unit": "c6-red", "reservation": "b"}
    assert vc.reservation_of(KILLED_WHILE_QUEUED) == {}


def test_a_rig_down_attempt_is_never_downgraded_to_flaky():
    run = _bep((E2E, [("FAILED", "/l/ssh"), ("FAILED", "/l/wss"), ("PASSED", "/l/ok")], "FLAKY"))
    v = _v([run], requested=(E2E,))
    assert v[E2E].verdict == vc.RIG_DOWN and vc.flakes(v.values()) == []


def test_a_failure_in_an_earlier_invocation_makes_the_pass_flaky():
    first = _bep((REJOIN, [("FAILED", "/l/margin")], "FAILED"))
    passed = _bep((REJOIN, [("PASSED", "/l/ok")], "PASSED"))
    v = _v([first, passed], requested=(REJOIN,))
    assert v[REJOIN].verdict == vc.FLAKY and not vc.gating_failures(v.values())


def test_a_quarantined_flake_is_still_listed():
    run = _bep((FX, [("FAILED", "/l/margin"), ("PASSED", "/l/ok")], "FLAKY"))
    v = _v([run], {FX: _entry(FX)}, requested=(FX,))
    assert v[FX].verdict == vc.QUARANTINED and v[FX].quarantined_outcome == vc.FLAKY
    assert vc.flakes(v.values()) == [v[FX]] and vc.flake_record(v[FX])["quarantined"]


def test_summary_lists_the_flakes():
    run = _bep(
        (E2E, [("FAILED", "/l/wss"), ("PASSED", "/l/ok")], "FLAKY"),
        (REJOIN, [("PASSED", "/l/ok")], "PASSED"),
    )
    md = vc.summary_markdown(list(_v([run]).values()), {}, dt.date(2026, 12, 4))
    assert f"| `{E2E}` | pass (**flaky**) | FLAKY | passed after 1 failing attempt (failed) |" in md
    assert "**Flaky: 1 test(s) passed only on a retry**" in md
    assert f"- `{E2E}`: passed on attempt 2 after attempt 1: FAILED, failed" in md
    clean = _bep((REJOIN, [("PASSED", "/l/ok")], "PASSED"))
    assert "Flaky" not in vc.summary_markdown(
        list(_v([clean], requested=(REJOIN,)).values()), {}, dt.date(2026, 12, 4)
    )


def test_cli_passes_a_flaky_run_with_a_warning_and_writes_the_flakes(tmp_path, capsys, monkeypatch):
    # Attempt logs come from LOGS; every other path (targets, BEP, quarantine) is real.
    monkeypatch.setattr(
        hitl_verdict, "_read", lambda p: LOGS[p] if p in LOGS else Path(p).read_text()
    )
    bep = tmp_path / "bep.json"
    lines = []
    for n, (st, log) in enumerate([("FAILED", "/l/wss"), ("PASSED", "/l/ok")], 1):
        lines.append(
            json.dumps(
                {
                    "id": {"testResult": {"label": E2E, "attempt": n}},
                    "testResult": {
                        "status": st,
                        "testActionOutput": [{"name": "test.log", "uri": f"file://{log}"}],
                    },
                }
            )
        )
    lines.append(
        json.dumps(
            {
                "id": {"testSummary": {"label": E2E}},
                "testSummary": {"overallStatus": "FLAKY", "attemptCount": 2},
            }
        )
    )
    bep.write_text("\n".join(lines) + "\n")
    targets = tmp_path / "targets.txt"
    targets.write_text(E2E + "\n")
    q = tmp_path / "q.toml"
    q.write_text("")
    flakes_out, summary = tmp_path / "flakes.json", tmp_path / "summary.md"
    rc = hitl_verdict.main(
        [
            "--targets", str(targets), "--bep", str(bep), "--bazel-exit", "0",
            "--quarantine", str(q), "--flakes-out", str(flakes_out), "--summary", str(summary),
        ]
    )  # fmt: skip
    out = capsys.readouterr().out
    assert rc == 0
    assert f"::warning title=HITL flaky {E2E}::passed after 1 failing attempt (failed)" in out
    assert "::error" not in out
    assert [f["test"] for f in json.loads(flakes_out.read_text())] == [E2E]
    assert "Flaky: 1 test(s)" in summary.read_text()


def test_a_requested_test_with_no_result_fails():
    v = _v([_bep((E2E, [("PASSED", "/l/ok")], "PASSED"))], requested=(E2E, FX))
    assert v[FX].verdict == vc.FAIL and "no test result" in v[FX].why


def _entry(test, review_by=dt.date(2026, 11, 8)):
    return vc.Entry(test, "37% attempt failures", "#1", "@me", dt.date(2026, 10, 25), review_by)


def test_quarantined_tests_run_and_report_but_never_gate():
    run = _bep(
        (FX, [("FAILED", "/l/margin")] * 3, "FAILED"),
        (E2E, [("PASSED", "/l/ok")], "PASSED"),
    )
    v = _v([run], {FX: _entry(FX)}, requested=(E2E, FX))
    assert v[FX].verdict == vc.QUARANTINED and v[FX].quarantined_outcome == vc.FAIL
    assert vc.gating_failures(v.values()) == []
    md = vc.summary_markdown(list(v.values()), {FX: _entry(FX)}, dt.date(2026, 10, 26))
    assert "quarantined (FAIL)" in md and "past its review date" not in md
    late = vc.summary_markdown(
        list(v.values()), {FX: _entry(FX, dt.date(2026, 10, 1))}, dt.date(2026, 10, 26)
    )
    assert "past its review date" in late


# --- per-case JUnit of the lane verdict (D-938 T9, PR-36 evidence) ----------


def _lane_cases(xml_text):
    import xml.etree.ElementTree as ET

    root = ET.fromstring(xml_text)
    (suite,) = root.findall("testsuite")
    out = {}
    for tc in suite.findall("testcase"):
        props = {}
        reqs = []
        for p in tc.iter("property"):
            if p.get("name") == "requirement":
                reqs.append(p.get("value"))
            else:
                props[p.get("name")] = p.get("value")
        status = "passed"
        for tag in ("failure", "error", "skipped"):
            el = tc.find(tag)
            if el is not None:
                status, props["message"] = tag, el.get("message")
        out[tc.get("name")] = (status, reqs, props)
    return suite, out


@pytest.mark.requirements("PR-36")
def test_lane_junit_one_case_per_requested_test_rig_down_fails_flake_classified():
    run = _bep(
        (E2E, [("FAILED", "/l/wss"), ("PASSED", "/l/ok")], "FLAKY"),
        (FX, [("FAILED", "/l/margin")] * 3, "FAILED"),
        (REJOIN, [("FAILED", "/l/act"), ("TIMEOUT", "/l/queued"), ("FAILED", "/l/act")], "FAILED"),
    )
    v = _v([run], requested=(E2E, FX, REJOIN, "//pi/hitl/harness:ok"))
    suite, cases = _lane_cases(vc.junit_xml(list(v.values()), {}, {"dut_git_sha": "abc123"}))
    assert sorted(cases) == sorted([E2E, FX, REJOIN, "//pi/hitl/harness:ok"])
    assert suite.get("name") == "hitl_lane_verdict"
    assert suite.get("tests") == "4" and suite.get("failures") == "3"
    # A down rig is the lane's failure, against PR-36 and naming the cause.
    st, reqs, props = cases[REJOIN]
    assert (st, reqs, props["hitl.verdict"]) == ("failure", ["PR-36"], vc.RIG_DOWN)
    assert props["message"].startswith("rig down: rig availability failure")
    # A pass after a retry passes (it doesn't gate) but is classified as a flake.
    st, reqs, props = cases[E2E]
    assert (st, reqs, props["hitl.verdict"]) == ("passed", ["PR-36"], vc.FLAKY)
    assert props["hitl.why"] == "flaky: passed after 1 failing attempt (failed)"
    # A product failure on a ready rig is the test's, not the orchestration's: no PR.
    st, reqs, props = cases[FX]
    assert (st, reqs, props["hitl.verdict"]) == ("failure", [], vc.FAIL)
    # No result at all (build failed) is a FAIL too, never silently absent.
    st, reqs, props = cases["//pi/hitl/harness:ok"]
    assert (st, props["hitl.verdict"]) == ("failure", vc.FAIL)
    # Every case is hitl-level evidence stamped with the build it judged.
    for _, _, props in cases.values():
        assert props["level"] == "hitl"
        assert props["artifact.dut_git_sha"] == "abc123"
        assert props["rr.file"] == "pi/hitl/ci/hitl_verdict.py"


@pytest.mark.requirements("PR-36")
def test_lane_junit_applies_quarantine_but_never_hides_a_down_rig():
    run = _bep(
        (FX, [("FAILED", "/l/margin")] * 3, "FAILED"),
        (REJOIN, [("FAILED", "/l/amd")] * 3, "FAILED"),
    )
    q = {FX: _entry(FX), REJOIN: _entry(REJOIN)}
    v = _v([run], q, requested=(FX, REJOIN))
    _, cases = _lane_cases(vc.junit_xml(list(v.values()), q))
    st, reqs, props = cases[FX]
    assert (st, reqs, props["hitl.verdict"]) == ("skipped", ["PR-36"], vc.QUARANTINED)
    assert props["hitl.quarantined_outcome"] == vc.FAIL
    assert props["message"] == "quarantined (#1, review by 2026-11-08): FAIL: bazel FAILED"
    st, reqs, props = cases[REJOIN]
    assert (st, reqs, props["hitl.verdict"]) == ("failure", ["PR-36"], vc.RIG_DOWN)


@pytest.mark.requirements("PR-36")
def test_lane_junit_is_read_by_rules_requirements(tmp_path):
    """The traceability report reads the file: rr's own JUnit ingest sees one PR-36
    case per test at level hitl, with the verdict's status."""
    from rules_requirements import ingest

    run = _bep(
        (E2E, [("PASSED", "/l/ok")], "PASSED"),
        (REJOIN, [("FAILED", "/l/act")], "FAILED"),
    )
    v = _v([run], requested=(E2E, REJOIN))
    path = tmp_path / "test.xml"
    path.write_text(vc.junit_xml(list(v.values()), {}, {"dut_git_sha": "abc"}))
    got = {c.name: c for c in ingest.collect([str(path)]).cases}
    assert set(got) == {E2E, REJOIN}
    assert (got[E2E].status, got[E2E].declared, got[E2E].level) == ("passed", ("PR-36",), "hitl")
    assert (got[REJOIN].status, got[REJOIN].declared) == ("failed", ("PR-36",))
    assert got[E2E].artifact == {"dut_git_sha": "abc"}


@pytest.mark.requirements("PR-36")
def test_cli_writes_the_lane_junit(tmp_path, capsys):
    log = tmp_path / "act.log"
    log.write_text(ACTIVATION_TIMEOUT)
    bep = tmp_path / "bep.json"
    bep.write_text(
        "\n".join(
            json.dumps(e)
            for e in (
                {
                    "id": {"testResult": {"label": REJOIN, "attempt": 1}},
                    "testResult": {
                        "status": "FAILED",
                        "testActionOutput": [{"name": "test.log", "uri": f"file://{log}"}],
                    },
                },
                {
                    "id": {"testSummary": {"label": REJOIN}},
                    "testSummary": {"overallStatus": "FAILED"},
                },
            )
        )
    )
    targets = tmp_path / "targets.txt"
    targets.write_text(REJOIN + "\n")
    q = tmp_path / "q.toml"
    q.write_text("")
    out = tmp_path / "verdict.xml"
    rc = hitl_verdict.main(
        [
            "--targets", str(targets), "--bep", str(bep), "--bazel-exit", "3",
            "--quarantine", str(q), "--junit-out", str(out), "--artifact", "dut_git_sha=f00d",
        ]
    )  # fmt: skip
    capsys.readouterr()
    assert rc == 1  # rig down fails the lane
    _, cases = _lane_cases(out.read_text())
    st, reqs, props = cases[REJOIN]
    assert (st, reqs, props["artifact.dut_git_sha"]) == ("failure", ["PR-36"], "f00d")
    with pytest.raises(SystemExit):
        hitl_verdict.main(["--targets", str(targets), "--artifact", "nokey"])


def test_workflow_publishes_the_lane_junit_as_hitl_evidence():
    wf = _repo_file(".github/workflows/hitl.yaml").read_text()
    assert re.search(
        r'--junit-out "\$t/hitl-verdict-junit\.xml" --artifact dut_git_sha="\$GITHUB_SHA"', wf
    )
    assert "hitl-traceability-evidence/pi/hitl/ci/hitl_verdict/test.xml" in wf
    # The HITL report reads the collected evidence, which holds the lane's cases.
    # rr reads a test's target only from a path under a directory named testlogs.
    assert 'ln -sfn "$GITHUB_WORKSPACE/hitl-traceability-evidence" "$RUNNER_TEMP/testlogs"' in wf
    assert '--evidence "$RUNNER_TEMP/testlogs"' in wf


# --- quarantine list -------------------------------------------------------

GOOD = """
[[quarantine]]
test = "//pi/hitl/harness:rejoin_loop"
reason = "x"
issue = "#1"
owner = "@a"
since = 2026-10-25
review_by = 2026-11-08
"""


def test_quarantine_list_loads():
    q = vc.load_quarantine(GOOD)
    assert q[REJOIN].review_by == dt.date(2026, 11, 8)


@pytest.mark.parametrize(
    "text",
    [
        GOOD.replace('owner = "@a"\n', ""),  # missing key
        GOOD.replace("since = 2026-10-25", 'since = "soon"'),  # not a date
        GOOD.replace("//pi/hitl", "pi/hitl"),  # not a label
        GOOD + GOOD,  # duplicate
        GOOD.replace("[[quarantine]]", "[[quarantined]]"),
        "nope [",
    ],
)
def test_malformed_quarantine_list_is_rejected(text):
    with pytest.raises(vc.QuarantineError):
        vc.load_quarantine(text)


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


def test_checked_in_quarantine_list_is_valid():
    vc.load_quarantine(_repo_file("pi/hitl/ci/quarantine.toml").read_text())


def test_workflow_runs_the_verdict_on_the_build_events():
    wf = _repo_file(".github/workflows/hitl.yaml").read_text()
    assert "--build_event_json_file=" in wf
    # Nothing is re-queued or skipped any more.
    assert "--requeue-out" not in wf and "hitl-bep-2" not in wf
    assert re.search(r"hitl_verdict\.py \"\$\{verdict_args\[@\]\}\" \\\s*\n\s*--json-out", wf)


_SWALLOWED = re.compile(
    r"except (?:hitl_client\.)?ReserveError\b[^\n]*\n(?:[^\n]*\n){0,3}?\s*return 0\b"
)


def test_no_driver_turns_a_failed_reservation_into_a_pass():
    hitl_e2e = _repo_file("pi/hitl/harness/hitl_e2e.py")
    drivers = sorted(hitl_e2e.parent.glob("hitl_*.py"))
    assert len(drivers) > 20, drivers
    bad = [p.name for p in drivers if _SWALLOWED.search(p.read_text(encoding="utf-8"))]
    assert not bad, f"a failed reservation (rig down) must fail, not exit 0: {bad}"


# A flash / provisioning failure logged as a SKIP, or graded "(infra)" by a core.
_SETUP_SKIPPED = re.compile(
    r"(?:flash|provisioning)[^\n\"]* failed[^\n]*— SKIP"
    r"|(?:flash|provisioning)[^\n\"]* failed[^\n]*\n\s*return 0\b"
    r"|never leased \(infra\)|setup provision never joined \(infra\)"
)
# A rig without an AP graded as a SKIP / exit 0 (it is a broken rig or a routing bug).
_NO_AP_SKIPPED = re.compile(
    r"serves no AP[^\n]*SKIP|serves no AP[^\n]*\n(?:[^\n]*\n)?\s*return 0\b"
    r"|\"SKIP\" if setup\[\"error\"\] == NO_AP"
)
# A hitl-flash run as a bare statement: its exit status is thrown away.
_FLASH_DISCARDED = re.compile(
    r"(?m)^(?P<prev>[^\n]*)\n[ ]*\w+\.(?:ssh|ssh_serialized)\(\s*\n?\s*f?\"hitl-flash "
)


def _harness_sources():
    hitl_e2e = _repo_file("pi/hitl/harness/hitl_e2e.py")
    srcs = sorted(hitl_e2e.parent.glob("hitl_*.py")) + sorted(hitl_e2e.parent.glob("*_core.py"))
    srcs.append(hitl_e2e.parent / "fx_bench.py")
    assert len(srcs) > 40, srcs
    return srcs


def test_no_driver_turns_a_failed_flash_or_provisioning_into_a_skip():
    # Owner rule (2026-12-04): a failed flash or provisioning of the DUT FAILS.
    bad = {
        p.name: m.group(0)[:80]
        for p in _harness_sources()
        for m in [_SETUP_SKIPPED.search(p.read_text(encoding="utf-8"))]
        if m
    }
    assert not bad, f"a failed flash / provisioning must FAIL, not SKIP: {bad}"


def test_no_driver_turns_a_rig_without_an_ap_into_a_skip():
    # A no-AP rig is a broken rig (or a routing bug, once #736 routes around them): FAIL.
    bad = {
        p.name: m.group(0)[:80]
        for p in _harness_sources()
        for m in [_NO_AP_SKIPPED.search(p.read_text(encoding="utf-8"))]
        if m
    }
    assert not bad, f"a rig that serves no AP must FAIL (provision.no_ap), not SKIP: {bad}"


def test_no_driver_ignores_a_failed_flash():
    # Ignoring hitl-flash's exit status tests whatever image was already on the board.
    bad = [
        p.name
        for p in _harness_sources()
        for m in _FLASH_DISCARDED.finditer(p.read_text(encoding="utf-8"))
        if not m["prev"].rstrip().endswith("check_flash(")
    ]
    assert not bad, f"wrap hitl-flash in provision.check_flash (or check returncode): {bad}"


# A test that could not grade a provisioned DUT graded as a SKIP / exit 0 (D-648: no
# baseline, a reset that never reconnects, a BLE scan that never saw the board, no time
# server, a flash without auto-suspend, too few boots, rig_isolation): all FAIL now.
_UNGRADED_SKIPPED = re.compile(
    r"— SKIP\b|RESULT SKIP\b|RESULT verdict=SKIP|\"verdict\": \"SKIP\""
    r"|\breturn (?:core\.)?SKIP\b|\breturn \"SKIP\"|\"status\": (?:core\.)?SKIP\b"
    r"|\"status\": \"skip\"|\bSKIP if\b|= \(?\"SKIP\"|\bSKIP, \["
    # the exit mapping where only FAIL fails, so anything else (a SKIP) exits 0
    r"|== (?:core\.)?(?:\"FAIL\"|FAIL) else 0\b"
)


def test_no_driver_turns_an_ungraded_dut_into_a_skip():
    # Owner decision D-648 ("Fail them all"): a DUT, firmware or rig problem fails CI.
    bad = {
        p.name: [m.group(0) for m in _UNGRADED_SKIPPED.finditer(p.read_text(encoding="utf-8"))]
        for p in _harness_sources()
    }
    bad = {k: v for k, v in bad.items() if v}
    assert not bad, f"grade an ungraded DUT FAIL (provision.ungraded), never SKIP / exit 0: {bad}"


# --- flake report ----------------------------------------------------------

JOB_LOG = """\
2026-10-22T01:00:00.0000000Z ==================== Test output for //pi/hitl/harness:rejoin_loop:
2026-10-22T01:00:00.0000000Z queued: position 3
2026-10-22T01:00:00.0000000Z hitl_client.ReserveError: reservation a did not activate within 2400s
2026-10-22T01:00:00.0000000Z ================================================================================
2026-10-22T01:00:00.0000000Z ==================== Test output for //pi/hitl/harness:rejoin_loop:
2026-10-22T01:00:00.0000000Z reserved: id=1 on http://hitl-rig-1:8087 unit=c6-1
2026-10-22T01:00:00.0000000Z -- Test timed out at 2026-10-22 01:00:00 UTC --
2026-10-22T01:00:00.0000000Z ================================================================================
2026-10-22T01:00:00.0000000Z ==================== Test output for //pi/hitl/harness:rejoin_loop:
2026-10-22T01:00:00.0000000Z reserved: id=2 on http://hitl-rig-1:8087 unit=c6-1
2026-10-22T01:00:00.0000000Z PASS
2026-10-22T01:00:00.0000000Z ================================================================================
2026-10-22T01:00:00.0000000Z //pi/hitl/harness:rejoin_loop    FLAKY, failed in 2 out of 3 in 900.1s
2026-10-22T01:00:00.0000000Z //pi/hitl/harness:e2e_netstack   PASSED in 91.8s
"""


def test_flake_report_splits_a_job_log_into_attempts():
    out = flake_report.split_log(JOB_LOG)
    assert out[E2E] == {"status": "PASSED", "attempts": 1, "failed": 0, "blocks": []}
    r = out[REJOIN]
    assert (r["status"], r["attempts"], r["failed"], len(r["blocks"])) == ("FLAKY", 3, 2, 2)
    s = flake_report.tally([("pull_request", t, x) for t, x in out.items()])
    assert s[REJOIN]["rig_down"] == 1 and s[REJOIN]["fail"] == 1 and s[REJOIN]["attempts"] == 2
    assert s[REJOIN]["flaky_runs"] == 1 and not s[REJOIN]["candidate"]


def test_an_unresolved_dut_name_is_rig_down():
    # fpga_ws281x on hitl-rig-1 while its avahi was down (2026-12-15..17).
    log = (
        "reserved: id=e2a18fcc62fab0e9 on http://hitl-rig-1:8087 unit=pi-ledmapper-1 class=pr-ci\n"
        "released\n"
        "hitl_client.ReserveError: rig could not resolve DUT name splanc-max-2.local (the rig's "
        "mDNS is down: check `systemctl status avahi-daemon` on the rig)\n"
    )
    assert vc.classify_attempt(log) == ("rig", "rig_mdns on hitl-rig-1")


RIG_LOST = (
    "reserved: id=ab12 on http://hitl-rig-4:8087 unit=c6-x\n"
    "flashing...\n"
    "hitl_client.RigLost: rig-lost: reservation ab12 on http://hitl-rig-4:8087 is gone while "
    "the test held it (rig restarted or rebooted without re-adopting it)\n"
    "[e2e] FAIL the DUT was never reached\n"
)
LOGS["/l/lost"] = RIG_LOST


def test_classify_rig_lost():
    kind, why = vc.classify_attempt(RIG_LOST)
    assert kind == "lost" and why == "rig_lost on hitl-rig-4"
    # A test that had already failed before the rig went away stays a test failure.
    assert vc.classify_attempt("AssertionError: x\n" + RIG_LOST)[0] == "test"


def test_a_rig_lost_attempt_that_was_rerun_and_passed_is_a_plain_pass():
    # Owner rule 2026-12-21: losing the rig is re-run, never counted against the test.
    run = _bep((E2E, [("FAILED", "/l/lost"), ("PASSED", "/l/ok")], "FLAKY"))
    v = _v([run], requested=(E2E,))
    assert v[E2E].verdict == vc.PASS
    assert vc.gating_failures(v.values()) == []
    assert vc.flakes(v.values()) == []


def test_losing_the_rig_on_every_attempt_is_rig_down():
    run = _bep((E2E, [("FAILED", "/l/lost")] * 3, "FAILED"))
    v = _v([run], requested=(E2E,))
    assert v[E2E].verdict == vc.RIG_DOWN
    assert v[E2E].why == "rig lost under every attempt: rig_lost on hitl-rig-4"


def test_rig_lost_plus_a_real_failure_is_a_fail():
    run = _bep((E2E, [("FAILED", "/l/lost"), ("FAILED", "/l/margin")], "FAILED"))
    assert _v([run], requested=(E2E,))[E2E].verdict == vc.FAIL


def test_mesh_gang_restart_give_up_is_a_rig_failure_not_a_test_fail():
    # Train 1221-145: mesh_lone_gateway's gang pick hit hitl-rig-2 mid-redeploy. Graded
    # plain FAIL, the merge train bisected a healthy batch; it is a rig failure (re-run).
    log = (
        "Traceback (most recent call last):\n"
        '  File "mesh_gang.py", line 97, in _pick\n'
        "hitl_client.ReserveError: no reachable rig holds all of ['c6-003f08', 'c6-fa0324']; "
        "http://hitl-rig-1:8087: ['c6-107950']; "
        "http://hitl-rig-2:8087: <urlopen error [Errno 111] Connection refused>\n"
    )
    kind, why = vc.classify_attempt(log)
    assert kind == "rig"
    assert why == "no_matching_unit on hitl-rig-2"


def test_mesh_spike_with_only_a_known_bad_pair_is_a_rig_failure():
    log = (
        "hitl_client.ReserveError: no reachable rig can run 2 esp32c6 DUTs over a sound radio"
        " path: the only pair is a known bad one (SKIPPED known bad radio path a/b)"
        " (rig http://hitl-rig-2:8087)\n"
    )
    assert vc.classify_attempt(log) == ("rig", "no_matching_unit on hitl-rig-2")


SUSPENDED_ONLY = """\
Traceback (most recent call last):
hitl_client.ReserveError: no reachable host with a matching unit (device=any, \
sku=android-phone, caps=[]): every matching unit is suspended by its rig's health \
checks: android-2m on hitl-rig-mac-2: moto-2m: adb -s X get-state: no devices \
(failing since 2026-12-22T06:44:10Z)
"""
RIG_DOWN_RELEASED = """\
hitl_client.ReserveError: reservation released before activating: rig-down: every unit \
on hitl-rig-mac-2 that can serve this request is suspended by the host's health checks: \
android-2m (moto-2m: adb -s X get-state: no devices; failing since 2026-12-22T06:44:10Z, \
suspended at 2026-12-22T06:44:40Z after 3 failed probes) (rig http://hitl-rig-mac-2:8087)
"""


@pytest.mark.parametrize("log", [SUSPENDED_ONLY, RIG_DOWN_RELEASED])
def test_a_test_whose_units_are_all_suspended_is_rig_down(log):
    kind, _ = vc.classify_attempt(log)
    assert kind == "rig"


FLEET_HEALTH = [
    {
        "url": "http://hitl-rig-mac-2:8087",
        "suspended": [
            {
                "unit": "android-2m",
                "component": "moto-2m",
                "state": "suspended",
                "reason": "adb -s X get-state: no devices",
                "since": "2026-12-22T06:44:10Z",
            }
        ],
    },
    {"url": "http://hitl-rig-1:8087", "suspended": []},
    {"url": "http://hitl-rig-2:8087", "error": "timed out"},
]


def test_the_verdict_names_every_suspended_unit():
    rows = vc.suspended_units(FLEET_HEALTH)
    assert rows == [
        {
            "rig": "hitl-rig-mac-2",
            "unit": "android-2m",
            "component": "moto-2m",
            "reason": "adb -s X get-state: no devices",
            "since": "2026-12-22T06:44:10Z",
            "suspended_at": "",
        }
    ]
    md = vc.suspended_markdown(rows)
    assert "Suspended units (1)" in md
    assert (
        "| hitl-rig-mac-2 | `android-2m` | moto-2m | adb -s X get-state: no devices | 2026-12-22T06:44:10Z |"
        in md
    )
    assert vc.suspended_markdown([]) == ""


def test_cli_lists_suspended_units_in_the_summary(tmp_path, capsys):
    targets = tmp_path / "t.txt"
    targets.write_text(E2E + "\n")
    bep = tmp_path / "bep.json"
    bep.write_text(
        json.dumps(
            {"id": {"testSummary": {"label": E2E}}, "testSummary": {"overallStatus": "PASSED"}}
        )
        + "\n"
    )
    health = tmp_path / "health.json"
    health.write_text(json.dumps(FLEET_HEALTH))
    summary = tmp_path / "summary.md"
    q = tmp_path / "q.toml"
    q.write_text("")
    rc = hitl_verdict.main(
        [
            "--targets", str(targets), "--bep", str(bep), "--bazel-exit", "0",
            "--quarantine", str(q), "--fleet-health", str(health), "--summary", str(summary),
        ]
    )  # fmt: skip
    out = capsys.readouterr().out
    assert "::warning title=HITL unit suspended android-2m on hitl-rig-mac-2::" in out
    assert "Suspended units (1)" in summary.read_text()
    assert rc == 0  # a suspended unit no test needed does not fail the run


def test_the_workflow_feeds_fleet_health_to_the_verdict():
    wf = _repo_file(".github/workflows/hitl.yaml").read_text()
    assert "hitl_client.py health --json" in wf
    assert "--fleet-health" in wf


def _workflow_verdict_argv(wf: str, t: Path) -> list[str]:
    """The verdict command line exactly as hitl.yaml writes it, with the shell's
    variables bound to files under t: from `python3 pi/hitl/ci/hitl_verdict.py`
    through `|| rc=1`, "${verdict_args[@]}" expanded from its assignment."""
    import shlex

    m = re.search(r"verdict_args=\((.*?)\)\n", wf)
    assert m, "hitl.yaml no longer assigns verdict_args=(...)"
    start = wf.index('python3 pi/hitl/ci/hitl_verdict.py "${verdict_args[@]}"')
    cmd = wf[start : wf.index("|| rc=1", start)].replace("\\\n", " ")
    cmd = cmd.replace('"${verdict_args[@]}"', m.group(1))
    env = {
        "t": str(t),
        "e1": "0",
        "GITHUB_SHA": "0" * 40,
        "GITHUB_STEP_SUMMARY": str(t / "summary.md"),
    }
    cmd = re.sub(r"\$(\w+)", lambda v: env[v.group(1)], cmd.replace("${", "$").replace("}", ""))
    argv = shlex.split(cmd)
    assert argv[:2] == ["python3", "pi/hitl/ci/hitl_verdict.py"], argv[:2]
    return argv[2:]


def test_the_workflow_verdict_command_line_runs_against_the_script(tmp_path, capsys):
    # Every flag the workflow passes must be one this checkout's hitl_verdict.py takes
    # (a train once ran main's script against this change's workflow and died on
    # "unrecognized arguments: --fleet-health"). Run the exact line, fixture inputs.
    wf = _repo_file(".github/workflows/hitl.yaml").read_text()
    argv = _workflow_verdict_argv(wf, tmp_path)
    (tmp_path / "hitl-selected.txt").write_text(E2E + "\n")
    (tmp_path / "hitl-bep-1.json").write_text(
        json.dumps(
            {
                "id": {"testSummary": {"label": E2E}},
                "testSummary": {"overallStatus": "PASSED", "attemptCount": 1},
            }
        )
        + "\n"
    )
    (tmp_path / "hitl-fleet-health.json").write_text("[]")
    try:
        rc = hitl_verdict.main(argv)
    except SystemExit as e:  # argparse: a flag the script does not know
        pytest.fail(
            f"hitl_verdict.py rejects the workflow's command line {argv}: exit {e.code}\n{capsys.readouterr().err}"
        )
    assert rc == 0, capsys.readouterr().out
    for out in ("hitl-verdict.json", "hitl-flakes.json", "hitl-verdict-junit.xml", "summary.md"):
        assert (tmp_path / out).is_file(), out


def test_the_verdict_names_a_rig_whose_ap_is_down(tmp_path, capsys):
    fleet = FLEET_HEALTH + [
        {
            "url": "http://hitl-rig-5:8087",
            "suspended": [],
            "ap_down": {
                "component": "ap0",
                "state": "suspended",
                "reason": "AP ap0: none of the DUTs of 3 reservations has joined",
                "since": "2026-12-23T20:50:00Z",
                "units": ["c6-a", "c6-b"],
            },
        }
    ]
    rows = vc.ap_down_rigs(fleet)
    assert rows == [
        {
            "rig": "hitl-rig-5",
            "iface": "ap0",
            "reason": "AP ap0: none of the DUTs of 3 reservations has joined",
            "since": "2026-12-23T20:50:00Z",
            "units": ["c6-a", "c6-b"],
        }
    ]
    md = vc.ap_down_markdown(rows)
    assert "Rig AP down (1)" in md
    assert (
        "| hitl-rig-5 | ap0 | AP ap0: none of the DUTs of 3 reservations has joined "
        "| 2026-12-23T20:50:00Z | `c6-a`, `c6-b` |" in md
    )
    assert vc.ap_down_markdown([]) == ""

    targets = tmp_path / "t.txt"
    targets.write_text(E2E + "\n")
    bep = tmp_path / "bep.json"
    bep.write_text(
        json.dumps(
            {"id": {"testSummary": {"label": E2E}}, "testSummary": {"overallStatus": "PASSED"}}
        )
        + "\n"
    )
    health = tmp_path / "health.json"
    health.write_text(json.dumps(fleet))
    summary = tmp_path / "summary.md"
    q = tmp_path / "q.toml"
    q.write_text("")
    hitl_verdict.main(
        [
            "--targets", str(targets), "--bep", str(bep), "--bazel-exit", "0",
            "--quarantine", str(q), "--fleet-health", str(health), "--summary", str(summary),
        ]
    )  # fmt: skip
    assert "::warning title=HITL rig AP down on hitl-rig-5::ap0:" in capsys.readouterr().out
    assert "Rig AP down (1)" in summary.read_text()


# --- board time budget -----------------------------------------------------------


def _held(label, seconds, *waits, status="PASSED"):
    log = "".join(
        f"reserved: id={i} on http://hitl-rig-4:8087 unit=p4-c class=pr-ci waited={w}s\n"
        for i, w in enumerate(waits)
    )
    return {label: vc.Outcome(label, status, [vc.Attempt(1, status, log, seconds)])}


def test_a_test_over_the_board_budget_is_flagged_without_its_queue_wait():
    # Six reservations of 13 min that each waited 14 min (p4_tracker_bench, 2026-12-27).
    slow = _held(E2E, 6 * (13 + 14) * 60, *[14 * 60] * 6)
    # 40 min, 35 of them queued: 5 min on the board.
    queued = _held(FX, 40 * 60, 35 * 60)
    runs = [slow | queued]
    assert vc.over_board_budget(runs, lambda log: log, ()) == {E2E: 78.0}
    assert vc.over_board_budget(runs, lambda log: log, {E2E}) == {}


def test_the_bep_duration_is_read_in_both_spellings():
    def bep(**kw):
        return json.dumps(
            {
                "id": {"testResult": {"label": E2E, "attempt": 1}},
                "testResult": dict(status="PASSED", **kw),
            }
        )

    for line in (bep(testAttemptDuration="12.5s"), bep(testAttemptDurationMillis="12500")):
        assert vc.parse_bep([line])[E2E].attempts[0].seconds == 12.5


def test_path_limited_tests_are_exempt():
    text = '[soak.tests]\n"//a:soak" = ["x"]\n[gated.tests]\n"//a:gated" = ["y"]\n'
    assert vc.path_limited(text) == {"//a:soak", "//a:gated"}


FAST_REJOIN_LOST_ONLY = """\
reserved: id=fc4113c1b16b0994 on http://hitl-rig-2:8087 unit=c6-11f914 class=pr-ci waited=603s
DUT console lost a command: deaf: the DUT console lost deaf even after a re-send (rounds [2])
FAST_REJOIN_JSON {"verdict": "FAIL"}
RESULT unit=c6-11f914 deaf=2/2 p50=12.168 max=15.8 bound=18 alt=2 resends=1 verdict=FAIL
"""


def test_fast_rejoin_lost_console_command_alone_is_a_bench_failure():
    assert vc.classify_attempt(FAST_REJOIN_LOST_ONLY) == ("rig", "dut_console on hitl-rig-2")


def test_fast_rejoin_real_problem_next_to_a_lost_command_stays_a_test_failure():
    log = (
        "reserved: id=x on http://hitl-rig-2:8087 unit=c6-11f914 class=pr-ci waited=1s\n"
        "RESULT unit=c6-11f914 soft=2/3 p50=10 max=None bound=15 alt=0 verdict=FAIL\n"
        "  PROBLEM: soft: 1/3 rounds not back on wss within 15 s\n"
        "DUT console lost a command: deaf: the DUT console lost deaf even after a re-send\n"
    )
    assert vc.classify_attempt(log)[0] == "test"


def test_a_run_out_of_boards_says_so_and_stays_red():
    def res(name, *whys):
        rows = [{"attempt": i + 1, "status": "FAILED", "why": w} for i, w in enumerate(whys)]
        return vc.Result(f"//x:{name}", vc.RIG_DOWN, "FAILED", "rig", "", rows)

    starved = [res("a", *["ci_deadline on hitl-rig-2"] * 3), res("b", "killed_while_queued")]
    ran = res("c", "ci_deadline on hitl-rig-2", "test failure marker")
    broke = res("d", "rig_ssh on hitl-rig-1")
    fail = vc.Result("//x:e", vc.FAIL, "FAILED", "bazel FAILED")
    md = vc.summary_markdown([*starved, ran, broke, fail], {}, dt.date(2026, 12, 30))
    assert "**2 tests never got a board and tested nothing: too few boards, not a firmware" in md
    assert "Failed for another reason: 3." in md
    assert len(vc.gating_failures([*starved, ran, broke, fail])) == 5
    assert "never got a board" not in vc.summary_markdown([ran], {}, dt.date(2026, 12, 30))


def test_a_mesh_drivers_summary_before_the_deadline_line_is_no_test_failure():
    """Full run on main, 2026-12-30: four mesh tests never got a board and read as real failures."""
    summary = "[mesh_topics] RESULT mesh_neighbour verdict=FAIL peers=None nearest_m=None\n"
    deadline = (
        "[mesh_topics] RESULT FAIL ['bench: no DUT pair: reservation 140218655d5bd612 did not "
        "activate before the CI deadline (HITL_DEADLINE; waited 10888s) (rig http://hitl-rig-2:8087)']\n"
    )
    queued = "queued: position 20 class=dev eta~18m58s\nreleased\n"
    log = queued + summary + deadline
    assert vc.classify_attempt(log) == ("rig", "ci_deadline on hitl-rig-2")
    # It had a board and failed on it before the next reservation ran out: its own failure.
    had = "reserved: id=ab12 on http://hitl-rig-2:8087 unit=c6-1 class=dev waited=5s\n"
    assert vc.classify_attempt(had + summary + deadline) == ("test", "test failure marker")
