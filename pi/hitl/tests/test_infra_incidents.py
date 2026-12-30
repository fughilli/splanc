"""Bench incidents (pi/hitl/ci/infra_incidents.toml): attempts on a broken unit are the
bench's, not the test's. Pinned: the file parses and covers rig-4's three ESP32-C5 boards
that ran as c6-* units on 2026-12-21; such an attempt grades "rig" (infra:<id>) even with
the test's own FAIL markers, so a later pass is never FLAKY and nothing is filed; the
flake report keeps it out of the test's budget; the metrics ingest drops its rows; and a
malformed entry is rejected."""

import datetime as dt
import json

import flake_report
import infra_incidents as ii
import ingest_hitl_metrics as ing
import pytest
import verdict_core as vc

C5_ATTEMPT = (
    "reserved: id=35ad9de3a1b4caea on http://hitl-rig-4:8087 unit=c6-f9317c class=merge-queue\n"
    "A fatal error occurred: This chip is ESP32-C5, not ESP32-C6. Wrong --chip argument?\n"
    "[netstack-examples] FAIL: flash failed\n"
)
OWN_FAIL = "reserved: id=1 on http://hitl-rig-4:8087 unit=c6-86ff9c class=merge-queue\nFAIL: x\n"


def test_the_repo_file_parses_and_covers_the_rig4_c5_boards():
    incs = ii.load()
    inc = ii.match("c6-f9317c", "http://hitl-rig-4:8087", "2026-12-21T07:00:00Z")
    assert inc is not None and inc in incs and inc.id == "rig4-c5-as-c6"
    assert ii.match("c6-f9317c", "100.103.61.23") is inc  # the IP form, no time known
    # Outside the window, on another rig, or another unit: not covered.
    assert ii.match("c6-f9317c", "hitl-rig-4", "2026-12-21T09:00:00Z") is None
    assert ii.match("c6-f9317c", "hitl-rig-1") is None
    assert ii.match("c6-86ff9c", "hitl-rig-4") is None


def test_an_attempt_on_a_wrong_chip_unit_is_the_bench_not_the_test():
    assert vc.classify_attempt(C5_ATTEMPT) == ("rig", "infra:rig4-c5-as-c6 on hitl-rig-4")
    assert vc.classify_attempt(OWN_FAIL)[0] == "test"


def _bep(label, attempts, overall):
    lines = []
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
    return vc.parse_bep(lines)


def test_a_pass_after_a_wrong_chip_attempt_is_no_flake():
    label = "//pi/hitl/harness:netstack_examples"
    logs = {
        "/c5": C5_ATTEMPT,
        "/ok": "reserved: id=2 on http://hitl-rig-4:8087 unit=c6-86ff9c\nPASS\n",
    }
    runs = [_bep(label, [("FAILED", "/c5"), ("PASSED", "/ok")], "FLAKY")]
    (r,) = vc.verdict([label], runs, {}, logs.__getitem__)
    assert r.verdict != vc.FLAKY
    assert vc.flakes([r]) == []
    assert "infra:rig4-c5-as-c6" in r.why


def test_the_flake_report_counts_it_outside_the_budget():
    stats = flake_report.tally(
        [("push", "//t:x", {"status": "FLAKY", "attempts": 2, "failed": 1, "blocks": [C5_ATTEMPT]})]
    )["//t:x"]
    assert stats["fail"] == 0 and stats["flaky_runs"] == 0 and stats["rig_down"] == 1


def test_the_metrics_ingest_drops_rows_from_incident_units():
    rows = [
        {"dut": "c6-f9317c", "rig": "hitl-rig-4", "time": "2026-12-21T06:30:00Z", "value": 1},
        {"dut": "c6-f9317c", "rig": "hitl-rig-4", "time": "2026-12-20T06:30:00Z", "value": 2},
        {"dut": "c6-86ff9c", "rig": "hitl-rig-4", "time": "2026-12-21T06:30:00Z", "value": 3},
    ]
    assert [r["value"] for r in ing.drop_incident_rows(rows)] == [2, 3]


@pytest.mark.parametrize(
    "text",
    [
        'incident = [{id = "x"}]',
        '[[incident]]\nid="x"\nunits=["u"]\nrigs=[]\nstart=2026-01-02T00:00:00Z\n'
        'end=2026-01-01T00:00:00Z\nwhy="w"',
        '[[incident]]\nid="x"\nunits=["u"]\nrigs=[]\nstart=2026-01-01T00:00:00\n'
        'end=2026-01-02T00:00:00Z\nwhy="w"',
        "other = 1",
    ],
)
def test_a_malformed_incident_is_rejected(text):
    with pytest.raises(ii.IncidentError):
        ii.loads(text)


def test_a_well_formed_incident_loads():
    (inc,) = ii.loads(
        '[[incident]]\nid="x"\nunits=["u"]\nrigs=["r"]\nstart=2026-01-01T00:00:00Z\n'
        'end=2026-01-02T00:00:00Z\nwhy="w"'
    )
    assert inc.start == dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
