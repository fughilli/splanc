"""The on-hardware e2e run's traceability: one requirement per check, and what a
run that stops early reports.

The rule (e2e_phases, FUG-89): every check is one JUnit case that verifies at
most one requirement. A device failure fails the check that raised and every
planned check that never ran ("not reached"), each through its own case; rig or
setup trouble fails nothing (an untagged ``rig`` case plus skipped checks), so
the requirements those checks verify read neither VERIFIED nor FAILED. Checked
on e2e_phases directly and by driving hitl_e2e.run() with a fake rig, through
rules_requirements' own ingestion and verdicts, as the HITL workflow uses them.
The fixture model owns each check by name (`attribution: model`, as splanc's
model does), so a check's single tag is only a cross-check.
"""

import os
import subprocess
import xml.etree.ElementTree as ET
from contextlib import contextmanager

import hitl_e2e
import pytest
from e2e_phases import STEPS, TAGS, SetupError, is_infrastructure, plan_for, planned
from hitl_client import DutUnreachable, ReserveError
from provision import HarnessError
from rules_requirements.hooks.junit_writer import JUnitWriter
from rules_requirements.ingest import collect
from rules_requirements.model import parse_documents
from rules_requirements.trace import build_matrix

pytestmark = pytest.mark.requirements("PR-23")

ALL = ["flash_boot", "improv_provision", "websocket_checks", "run"]
PRS = sorted(set(TAGS.values()))
NEITHER = {"VERIFIED", "FAILED"}  # rig trouble: a requirement reads neither


def _claims(pr):
    """PR's claim on the checks it owns: JUnit outside a testlogs tree is the
    `suite:` pseudo-target."""
    owned = sorted(f"hitl_e2e.{key.replace('.', '::', 1)}" for key, v in TAGS.items() if v == pr)
    return [{"target": "suite:hitl_e2e", "cases": owned}]


def verdicts(xml_path):
    """Requirement verdicts for a run's JUnit, as the HITL report computes them,
    and the number of failed or errored cases that verify nothing (rig trouble,
    harness bugs)."""
    model, _ = parse_documents(
        [
            (
                "model.yaml",
                {
                    "config": {"prefixes": {"requirement": "PR"}, "attribution": "model"},
                    "user_needs": [{"id": "UN-1", "title": "n"}],
                    "requirements": [
                        {
                            "id": pr,
                            "title": pr,
                            "satisfies": ["UN-1"],
                            "method": "hitl",
                            "verified_by": _claims(pr),
                        }
                        for pr in PRS
                    ],
                },
            )
        ]
    )
    evidence = collect([xml_path])
    matrix = build_matrix(model, evidence)
    untraced = [c for c in evidence.cases if c.status in ("failed", "error") and not c.declared]
    return {pr: matrix.status(pr) for pr in PRS}, len(untraced)


def cases_of(xml_path):
    """[(classname::name, status, [requirement ids])] in file order."""
    out = []
    for tc in ET.parse(xml_path).getroot().iter("testcase"):
        status = "passed"
        for tag in ("failure", "error", "skipped"):
            if tc.find(tag) is not None:
                status = {"failure": "failed"}.get(tag, tag)
        ids = [
            v
            for prop in tc.iter("property")
            if prop.get("name") in ("requirement", "requirements")
            for v in (prop.get("value") or "").replace(",", " ").split()
        ]
        out.append((f"{tc.get('classname')}::{tc.get('name')}", status, ids))
    return out


def written(report, tmp_path):
    path = os.path.join(tmp_path, "test.xml")
    report.write(path)
    return verdicts(path)


def run_steps(plan, upto, fail=None):
    """Drive ``plan`` through steps, passing every check, until ``upto`` (exclusive)."""
    plan.setup_done()
    for step in ALL:
        if step == upto:
            if fail:
                raise fail
            return
        with plan.step(step):
            for check in STEPS[step]:
                plan.passed(check)


# --------------------------------------------------------------------------- unit


def test_every_check_verifies_exactly_one_requirement():
    planned_keys = {f"{s}.{c}" for s, cs in STEPS.items() for c in cs}
    assert set(TAGS) == planned_keys
    assert all(isinstance(v, str) and v.startswith("PR-") for v in TAGS.values())


def test_planned_steps_follow_the_options():
    assert planned(False, False, False, False) == ALL
    assert planned(True, True, False, False) == ["websocket_checks", "run"]
    # Wired serial provisioning replaces the BLE Improv step and verifies nothing itself.
    assert planned(False, False, True, False) == ["flash_boot", "websocket_checks", "run"]
    assert planned(False, False, False, True) == ["flash_boot", "improv_provision", "run"]


@pytest.mark.parametrize(
    "exc, infrastructure",
    [
        (HarnessError("BLE never came up"), False),
        (DutUnreachable("DUT 10.0.0.5 is unreachable from the rig"), False),
        (KeyError("caps"), False),
        (subprocess.CalledProcessError(2, ["esptool", "write_flash"]), False),
        (ReserveError("tunnel did not come up"), True),
        (SetupError("no WiFi credentials"), True),
        (KeyboardInterrupt(), True),
        (subprocess.CalledProcessError(255, ["scp", "a", "rig:/tmp"]), True),
        (subprocess.CalledProcessError(1, ["scp", "a", "rig:/tmp"]), False),
        # A hung rig and a hung DUT look the same: counted against the device.
        (subprocess.TimeoutExpired(["ssh", "rig", "true"], 30), False),
    ],
)
def test_what_counts_as_rig_trouble(exc, infrastructure):
    assert is_infrastructure(exc) is infrastructure


def test_a_full_run_verifies_every_requirement(tmp_path):
    report = JUnitWriter("hitl_e2e", default_level="hitl")
    plan = plan_for(report, ALL)
    with plan.run():
        run_steps(plan, None)
    status, untraced = written(report, tmp_path)
    assert set(status.values()) == {"VERIFIED"} and untraced == 0
    assert all(c.requirement for c in report.cases)
    assert len(report.cases) == len(TAGS)


def test_a_device_stop_between_steps_fails_the_checks_that_never_ran(tmp_path):
    report = JUnitWriter("hitl_e2e", default_level="hitl")
    plan = plan_for(report, ALL)
    with pytest.raises(HarnessError):
        with plan.run():
            run_steps(plan, "websocket_checks", HarnessError("no device URL"))
    path = os.path.join(tmp_path, "test.xml")
    report.write(path)
    cases = cases_of(path)
    assert ("hitl_e2e.improv_provision::provisioned", "passed", ["PR-13"]) in cases
    assert ("hitl_e2e.websocket_checks::build_info", "failed", ["PR-35"]) in cases
    assert ("hitl_e2e.run::completed", "failed", ["PR-23"]) in cases
    assert all(len(ids) <= 1 for _, _, ids in cases)
    status, untraced = verdicts(path)
    assert status == {"PR-13": "FAILED", "PR-23": "FAILED", "PR-35": "FAILED"} and untraced == 0


def test_rig_trouble_fails_nothing_and_verifies_nothing_incomplete(tmp_path):
    report = JUnitWriter("hitl_e2e", default_level="hitl")
    plan = plan_for(report, ALL)
    with pytest.raises(ReserveError):
        with plan.run():
            run_steps(plan, "improv_provision", ReserveError("tunnel did not come up"))
    path = os.path.join(tmp_path, "test.xml")
    report.write(path)
    cases = cases_of(path)
    assert ("hitl_e2e::rig", "error", []) in cases  # listed, untagged
    assert {s for _, s, _ in cases} == {"passed", "skipped", "error"}
    status, untraced = verdicts(path)
    # PR-13 also needs the checks that never ran: flash_boot alone verifies nothing.
    assert not NEITHER & set(status.values()) and untraced == 1


def test_a_failed_check_is_not_recorded_twice(tmp_path):
    report = JUnitWriter("hitl_e2e", default_level="hitl")
    plan = plan_for(report, ALL)
    with pytest.raises(HarnessError):
        with plan.run():
            plan.setup_done()
            with plan.step("flash_boot"), plan.check("ble_advertising"):
                raise HarnessError("BLE never came up")
    names = [c.name for c in report.cases]
    assert names.count("ble_advertising") == 1 and len(names) == len(TAGS)
    status, _ = written(report, tmp_path)
    assert status["PR-13"] == "FAILED"


# --------------------------------------------------------------------------- run()


class FakeRig:
    """The parts of hitl_client.Reservation that run() uses."""

    def __init__(
        self,
        xml_path,
        wifi=("rig-ap", "psk"),
        forward_error=None,
        release_error=None,
        acquire_error=None,
        forward_exit_error=None,
    ):
        self.xml_path, self._wifi = xml_path, wifi
        self.forward_error, self.release_error = forward_error, release_error
        self.acquire_error, self.forward_exit_error = acquire_error, forward_exit_error
        self.report_written_before_release = None
        self.acquired = self.released = False

    def acquire(self):
        if self.acquire_error:
            raise self.acquire_error
        self.acquired = True

    def wifi(self):
        return self._wifi

    unit = "c6-test"

    def dut_board(self):
        return ""

    @contextmanager
    def forward(self, host, port):
        if self.forward_error:
            raise self.forward_error
        yield 40443
        if self.forward_exit_error:
            raise self.forward_exit_error

    def release(self):
        self.released = True
        self.report_written_before_release = os.path.exists(self.xml_path)
        if self.release_error:
            raise self.release_error


def passing_flash(res, bundle, monitor_seconds, plan):
    """A flash whose boot log shows BLE advertising (records its check)."""
    plan.passed("ble_advertising")
    return "booted"


def passing_ws_checks(ws_url, new_name, insecure, expected_caps, plan):
    """A WebSocket session whose every check passes."""
    for check in STEPS["websocket_checks"]:
        plan.passed(check)


@pytest.fixture
def drive(tmp_path, monkeypatch):
    """run() with a fake rig; returns (exit code or exception, verdicts, untraced, cases, rig)."""
    bundle = tmp_path / "esp32c6_netstack_flashbundle.tar"
    bundle.write_bytes(b"firmware")
    xml = str(tmp_path / "test.xml")
    monkeypatch.setenv("XML_OUTPUT_FILE", xml)
    monkeypatch.setattr(hitl_e2e, "default_bundle", lambda: str(bundle))
    monkeypatch.setattr(hitl_e2e, "board_caps_for", lambda board: None)
    monkeypatch.setattr(hitl_e2e, "dut_target", lambda redirect, scheme: ("10.0.0.5", 443))

    def go(argv=(), flash=None, provision=None, ws=None, wire=None, **rig_kwargs):
        rig = FakeRig(xml, **rig_kwargs)
        monkeypatch.setattr(hitl_e2e, "Reservation", lambda **_: rig)
        monkeypatch.setattr(hitl_e2e, "flash", flash or passing_flash)
        monkeypatch.setattr(hitl_e2e, "provision_dut", provision or (lambda *a: "http://10.0.0.5"))
        monkeypatch.setattr(hitl_e2e, "ws_checks", ws or passing_ws_checks)
        monkeypatch.setattr(hitl_e2e, "wire_provision_dut", wire or (lambda *a: "http://10.0.0.5"))
        try:
            outcome = hitl_e2e.run(hitl_e2e.parse_args(list(argv)))
        except BaseException as exc:  # noqa: BLE001 — the outcome under test
            outcome = exc
        if not os.path.exists(xml):
            return outcome, None, None, None, rig
        status, untraced = verdicts(xml)
        with open(xml, encoding="utf-8") as fh:
            cases = fh.read()
        return outcome, status, untraced, cases, rig

    return go


def raises(exc):
    def f(*_):
        raise exc

    return f


def test_run_success(drive):
    outcome, status, untraced, cases, rig = drive()
    assert outcome == 0 and set(status.values()) == {"VERIFIED"} and untraced == 0
    assert rig.report_written_before_release
    assert "esp32c6_netstack_flashbundle.tar@sha256:" in cases  # the firmware's content identity


def test_run_records_each_check_with_one_requirement(drive, tmp_path):
    outcome, _, _, _, _ = drive()
    assert outcome == 0
    cases = cases_of(str(tmp_path / "test.xml"))
    assert [(name, ids) for name, _, ids in cases] == [
        (f"hitl_e2e.{s}::{c}", [TAGS[f"{s}.{c}"]]) for s in ALL for c in STEPS[s]
    ]


def test_run_ws_checks_record_their_own_cases(drive, tmp_path, monkeypatch):
    """The real ws_checks() records each WebSocket assertion as its own check."""

    async def fake(ws_url, new_name, insecure, expected_caps, plan=None):
        for check in ("ws_connect", "build_info", "time_sync", "rename"):
            plan.passed(check)
        with plan.check("board_caps"):
            raise HarnessError("board capabilities mismatch")

    monkeypatch.setattr(hitl_e2e, "_ws_checks", fake)
    outcome, status, _, _, _ = drive(ws=hitl_e2e.ws_checks)
    assert outcome == 1
    cases = {name: (st, ids) for name, st, ids in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.websocket_checks::rename"] == ("passed", ["PR-13"])
    assert cases["hitl_e2e.websocket_checks::board_caps"] == ("failed", ["PR-35"])
    assert cases["hitl_e2e.websocket_checks::cert_page"][0] == "failed"  # not reached
    assert status["PR-35"] == "FAILED"


def test_run_plain_ws_skips_the_tls_checks(drive, tmp_path, monkeypatch):
    async def fake(ws_url, new_name, insecure, expected_caps, plan=None):
        for check in ("ws_connect", "build_info", "time_sync", "rename", "board_caps"):
            plan.passed(check)
        return {}

    monkeypatch.setattr(hitl_e2e, "_ws_checks", fake)
    outcome, _, _, _, _ = drive(["--ws-scheme", "ws"], ws=hitl_e2e.ws_checks)
    assert outcome == 0
    cases = {name: st for name, st, _ in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.websocket_checks::cert_page"] == "skipped"
    assert cases["hitl_e2e.websocket_checks::agent_manifest"] == "skipped"


def test_run_dut_unreachable_after_provisioning_is_a_device_failure(drive, tmp_path):
    outcome, status, _, _, _ = drive(forward_error=DutUnreachable("DUT 10.0.0.5 is unreachable"))
    assert outcome == 1
    cases = {name: st for name, st, _ in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.improv_provision::provisioned"] == "passed"
    assert cases["hitl_e2e.websocket_checks::ws_connect"] == "failed"
    assert status == {"PR-13": "FAILED", "PR-23": "FAILED", "PR-35": "FAILED"}


def test_run_tunnel_trouble_fails_nothing(drive):
    outcome, status, untraced, _, _ = drive(forward_error=ReserveError("tunnel did not come up"))
    assert outcome == 1 and not NEITHER & set(status.values()) and untraced == 1


def test_run_without_wifi_credentials_stops_before_flashing(drive):
    flashed = []
    outcome, status, untraced, _, _ = drive(wifi=None, flash=lambda *a: flashed.append(a))
    assert outcome == 1 and not flashed
    assert not NEITHER & set(status.values()) and untraced == 1


def test_run_device_failure_in_a_step(drive, tmp_path):
    outcome, status, _, _, _ = drive(provision=raises(HarnessError("join timed out")))
    assert outcome == 1
    cases = {name: (st, msg) for name, st, msg in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.flash_boot::ble_advertising"][0] == "passed"
    assert cases["hitl_e2e.improv_provision::provisioned"][0] == "failed"
    assert status["PR-13"] == status["PR-35"] == "FAILED"


def test_run_rig_transport_error_inside_a_step(drive):
    outcome, status, untraced, _, _ = drive(
        flash=raises(subprocess.CalledProcessError(255, ["scp", "b", "rig:"]))
    )
    assert isinstance(outcome, subprocess.CalledProcessError)
    assert "FAILED" not in status.values() and untraced == 1


def test_run_interrupted_still_writes_its_report(drive):
    outcome, status, untraced, _, _ = drive(ws=raises(KeyboardInterrupt()))
    assert isinstance(outcome, KeyboardInterrupt)
    assert not NEITHER & set(status.values()) and untraced == 1


def test_run_report_survives_a_failing_release(drive):
    outcome, status, _, _, rig = drive(release_error=KeyboardInterrupt())
    assert isinstance(outcome, KeyboardInterrupt) and rig.report_written_before_release
    assert set(status.values()) == {"VERIFIED"}


def test_run_rig_outage_while_reserving_fails_nothing(drive):
    import urllib.error

    outcome, status, untraced, _, _ = drive(
        acquire_error=urllib.error.URLError("connection refused")
    )
    assert isinstance(outcome, urllib.error.URLError)
    assert not NEITHER & set(status.values()) and untraced == 1


def test_run_skip_improv_without_a_url_is_a_setup_mistake(drive):
    outcome, status, untraced, _, rig = drive(["--skip-improv"])
    assert outcome == 1 and not rig.acquired  # caught before reserving a rig
    assert not NEITHER & set(status.values()) and untraced == 1


def test_run_wired_provisioning_with_a_space_in_the_ssid_stops_before_flashing(drive):
    flashed = []
    outcome, status, _, _, _ = drive(
        ["--wire-provision"], wifi=("rig ap", "psk"), flash=lambda *a: flashed.append(a)
    )
    assert outcome == 1 and not flashed and "FAILED" not in status.values()


def test_run_device_hang_counts_against_the_device(drive):
    hang = subprocess.TimeoutExpired(["ssh", "rig", "hitl-flash"], 180)
    outcome, status, _, _, _ = drive(flash=raises(hang))
    assert isinstance(outcome, subprocess.TimeoutExpired)
    assert status["PR-13"] == status["PR-35"] == status["PR-23"] == "FAILED"


def test_run_error_after_every_check_fails_only_the_completed_check(drive, tmp_path):
    outcome, status, untraced, _, _ = drive(forward_exit_error=RuntimeError("tunnel cleanup"))
    assert isinstance(outcome, RuntimeError)
    cases = {name: st for name, st, _ in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.run::completed"] == "failed"
    assert status == {"PR-13": "VERIFIED", "PR-23": "FAILED", "PR-35": "VERIFIED"}


def test_run_releases_the_rig_even_if_writing_the_report_fails(drive, monkeypatch):
    def broken(*_):
        raise KeyboardInterrupt

    monkeypatch.setattr(hitl_e2e, "_write_report", broken)
    outcome, _, _, _, rig = drive()
    assert isinstance(outcome, KeyboardInterrupt) and rig.released


def test_run_skip_flash_evidence_is_never_current(drive, monkeypatch):
    monkeypatch.setenv("GITHUB_SHA", "abc123")
    _, _, _, cases, _ = drive(["--skip-flash"])
    assert 'value="unknown (not flashed by this run)"' in cases and "abc123" not in cases
    assert "firmware_build_id" not in cases


def test_an_unknown_step_is_a_harness_bug_blaming_no_one(tmp_path):
    report = JUnitWriter("hitl_e2e", default_level="hitl")
    plan = plan_for(report, ALL)
    ran = []
    with pytest.raises(ValueError):
        with plan.run():
            plan.setup_done()
            with plan.step("websocket_check"):
                ran.append(True)
    assert not ran
    path = os.path.join(tmp_path, "test.xml")
    report.write(path)
    cases = cases_of(path)
    assert ("hitl_e2e::harness", "error", []) in cases
    assert "failed" not in {s for _, s, _ in cases}


def test_the_reachability_probe_tells_the_rig_from_the_dut():
    from hitl_client import Reservation

    rig = object.__new__(Reservation)
    for code, error in ((7, DutUnreachable), (255, ReserveError), (127, ReserveError)):
        rig.ssh = lambda *a, code=code, **k: subprocess.CompletedProcess([], code, "", "")
        with pytest.raises(error) as exc:
            rig.assert_reachable("10.0.0.5")
        assert (type(exc.value) is DutUnreachable) == (code == 7)

    def hung(*a, **k):
        raise subprocess.TimeoutExpired(["ssh", "rig"], 57)

    rig.ssh = hung
    with pytest.raises(ReserveError) as exc:
        rig.assert_reachable("10.0.0.5")
    assert type(exc.value) is ReserveError and is_infrastructure(exc.value)


@pytest.mark.parametrize(
    "argv, failure",
    [
        # Without the flash step, the device work starts with wired provisioning...
        (
            ["--skip-flash", "--wire-provision"],
            dict(wire=raises(HarnessError("DUT never acked PROV"))),
        ),
        # ...or with the reachability probe of an already-provisioned DUT.
        (
            ["--skip-flash", "--skip-improv", "--device-url", "http://10.0.0.5"],
            dict(forward_error=DutUnreachable("DUT 10.0.0.5 is unreachable")),
        ),
    ],
)
def test_run_skip_flash_device_failures_still_fail(drive, argv, failure, tmp_path):
    outcome, status, _, _, _ = drive(argv, **failure)
    assert outcome == 1
    cases = {name: st for name, st, _ in cases_of(str(tmp_path / "test.xml"))}
    assert cases["hitl_e2e.websocket_checks::ws_connect"] == "failed"
    assert status == {"PR-13": "FAILED", "PR-23": "FAILED", "PR-35": "FAILED"}


def test_run_explicit_ssid_with_a_space_is_refused_before_reserving(drive):
    outcome, _, _, _, rig = drive(["--wire-provision", "--wifi-ssid", "my ap"])
    assert outcome == 1 and not rig.acquired


def test_run_missing_bundle_file_is_refused_before_reserving(drive, tmp_path):
    outcome, status, untraced, _, rig = drive(["--bundle", str(tmp_path / "nope.tar")])
    assert outcome == 1 and not rig.acquired
    assert not NEITHER & set(status.values()) and untraced == 1


def test_run_leaves_no_partial_report(drive, tmp_path):
    drive()
    assert not [f for f in os.listdir(tmp_path) if f.endswith(".tmp")]


def test_board_caps_follow_the_declared_board(drive, monkeypatch):
    # The BOARD CAPS phase checks the descriptor of the board the rig declares for
    # the reserved unit (rig-4's XIAOs), not always the SuperMini's.
    seen = []
    monkeypatch.setattr(hitl_e2e, "board_caps_for", lambda board: seen.append(board) or None)
    monkeypatch.setattr(FakeRig, "dut_board", lambda self: "xiao-c6")
    outcome, *_ = drive()
    assert outcome == 0
    assert seen == ["xiao-c6"]


def test_undeclared_descriptor_is_setup_trouble():
    with pytest.raises(SetupError):
        hitl_e2e.board_caps_for("some-new-board")
