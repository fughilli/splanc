"""Which hitl-capture failures hitl_led_capture.capture() acquires again (led_capture_core).

The two shapes are the analyzer daemon's (hitl-reserve shared/analyzer/analyzer.go): an empty
.sr from a sigrok run that exited 0 says "never fired" alone; a trigger that waited out its
deadline appends "after <deadline>"."""

import pytest
from led_capture_core import acquisition_aborted

NO_TRIGGER = (
    "no data captured on D7 (trigger D7=r never fired — is the unit driving this line?"
    " wrong channel?)"
)
ABORTED = f'[capture] hitl-capture failed (rc=1)\nhitl-capture: 500: {{"error":"{NO_TRIGGER}"}}\n'
TIMED_OUT = f'[capture] hitl-capture failed (rc=1)\nhitl-capture: 500: {{"error":"{NO_TRIGGER} after 5.2s"}}\n'


def test_an_empty_acquisition_is_retried():
    assert acquisition_aborted(ABORTED)


def test_a_trigger_that_waited_out_its_deadline_is_a_finding():
    assert not acquisition_aborted(TIMED_OUT)


def test_other_failures_are_not_retried():
    assert not acquisition_aborted("hitl-capture: 500: sigrok capture: exit status 1: device busy")
    assert not acquisition_aborted("")


# hitl-reserve #51: the broker reports an empty acquisition as an abort, acquires again
# itself, and fails only after a second abort. Its texts below are the broker's own.
TWICE = (
    '[capture] hitl-capture failed (rc=1)\nhitl-capture: 500: {"error":"acquisition aborted twice:'
    " the analyzer returned no samples, not a finding about the line. first: sigrok exit 0, no .sr"
    ' written ... second: sigrok exit 0, .sr 210 B with 0 B of samples ..."}\n'
)


def test_a_double_abort_from_the_broker_is_told_from_a_single_one():
    from led_capture_core import aborted_twice

    assert aborted_twice(TWICE)
    assert not acquisition_aborted(TWICE)  # the broker already acquired twice
    assert not aborted_twice(ABORTED) and not aborted_twice(TIMED_OUT)


def test_a_capture_the_broker_got_on_its_second_try_is_logged():
    from led_capture_core import reacquired_note

    assert reacquired_note({"pixels": []}) is None
    note = reacquired_note(
        {
            "pixels": [{"r": 1, "g": 2, "b": 3}],
            "reacquired": {
                "exit_code": 0,
                "stderr": "fx2lafw: Failed to start acquisition:\n LIBUSB_ERROR_IO",
                "sample_bytes": 0,
                "run_ms": 12,
                "window_ms": 208,
                "bus": 3,
                "bus_peers": [
                    {"dev": "3-1.2", "unit": "c6-a", "urbs": 512},
                    {"dev": "3-1.3", "urbs": 4, "reenumerated": True},
                ],
            },
        }
    )
    assert note is not None
    for want in (
        "first acquisition was empty",
        "sigrok exit 0",
        "Bus 3",
        "c6-a 512 urbs",
        "3-1.3 4 urbs (re-enumerated)",
        "LIBUSB_ERROR_IO",
    ):
        assert want in note, (want, note)


def test_the_note_keeps_the_end_of_sigroks_debug_log_and_the_reset():
    from led_capture_core import reacquired_note

    note = reacquired_note(
        {
            "reacquired": {
                "exit_code": 0,
                "stderr": "sr: start\n" + "sr: noise\n" * 200 + "sr: transfer status 5",
                "reset": "reset, back on its port after 640 ms",
            }
        }
    )
    assert note.endswith("sr: transfer status 5")
    assert "sr: start" not in note
    assert "Before the second: reset, back on its port after 640 ms." in note


# -- waiting out a double abort (#840, #851) --------------------------------------------
# The reports as the job logs of 2026-12-28 and 2026-12-31 carry them.
def _report(first: str, second: str) -> str:
    return (
        'hitl-capture: 500: {"error":"acquisition aborted twice: the analyzer returned no'
        f' samples, not a finding about the line. first: {first}. second: {second}"}}\n'
    )


def _empty(ms: int, prev: str, urbs: int) -> str:
    return (
        "sigrok exit 0, no .sr written (wanted 5000000 samples at 24m on D6), ran"
        f" {ms} ms for a 208 ms window; 0 other request(s) waiting; before it: capture {prev};"
        f" bus 3 during it: 3-1=c6-b {urbs} urbs; 3-2.2 0 urbs; 3-2.3 0 urbs; 3-2.4 0 urbs"
    )


LOGGED = [
    _report(_empty(1224, "c6-b, ended 587.1 s earlier", 12), _empty(1227, "c6-b", 31)),
    _report(_empty(1224, "c6-a, ended 956.5 s earlier", 11), _empty(1227, "c6-a", 6)),
    _report(_empty(1228, "c6-a, ended 4.8 s earlier", 16), _empty(1228, "c6-a", 15)),
]
EMPTY_SR = "sigrok exit 0, .sr 210 B with 0 B of samples (wanted 5000000 samples at 24m on D6)"
OK = (0, '{"pixels":[{"r":255,"g":0,"b":0}]}\n')


class _Rig:
    """Answers in order (the last one repeats) on a clock that only the waits move."""

    def __init__(self, *answers, takes: float = 3.0):
        self.answers, self.takes = list(answers), takes
        self.t, self.asked_at, self.waits, self.lines = 0.0, [], [], []

    def once(self):
        self.asked_at.append(self.t)
        self.t += self.takes
        return self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]

    def sleep(self, s):
        self.waits.append(s)
        self.t += s

    def wait(self):
        from led_capture_core import AbortWait

        return AbortWait(self.sleep, lambda: self.t, self.lines.append)


def test_a_logged_double_abort_is_acquired_again_after_ten_seconds():
    for text in LOGGED + [_report(EMPTY_SR, _empty(1230, "c6-a", 0))]:
        rig = _Rig((1, text), OK)
        w = rig.wait()
        assert w.acquire(rig.once) == OK
        assert rig.waits == [10.0] and w.aborts == 1 and w.retries == 1
        assert "double abort 1 of the analyzer in this test" in rig.lines[0]
        assert "sigrok exit 0" in rig.lines[0]  # the report itself is printed
        assert "works again, 16 s after" in rig.lines[1]


def test_a_double_abort_that_stays_ends_after_three_more_tries():
    rig = _Rig((1, LOGGED[0]))
    w = rig.wait()
    assert w.acquire(rig.once) == (1, LOGGED[0])
    assert len(rig.asked_at) == 4 and rig.waits == [10.0] * 3 and w.aborts == 4
    assert "no further try" in rig.lines[-1]


def test_no_try_starts_after_the_fixed_time():
    rig = _Rig((1, LOGGED[0]), takes=30.0)  # each answer takes long
    w = rig.wait()
    assert w.acquire(rig.once)[0] == 1
    assert rig.asked_at == [0.0, 40.0]


def test_the_waiting_of_a_whole_test_run_is_bounded_and_the_count_goes_on():
    rig = _Rig((1, LOGGED[0]))
    w = rig.wait()
    for _ in range(10):
        w.acquire(rig.once)
    assert sum(rig.waits) == w.RUN_S == 180.0
    assert w.aborts == 10 + 18


def test_nothing_else_is_ever_acquired_again():
    bad_exit = _empty(1224, "c6-a", 0).replace("exit 0", "exit 1")
    data = "sigrok exit 0, .sr 9000 B with 4096 B of samples (wanted 5000000 samples)"
    good = _empty(1224, "c6-a", 0)
    for text in (
        TIMED_OUT,  # the lamp sent nothing: a finding
        ABORTED,  # the older single report: capture() has its own one repeat for it
        "hitl-capture: 500: sigrok capture: exit status 1: device busy",
        "acquisition aborted (no samples from the analyzer: x); acquiring again failed: y",
        "acquisition aborted twice",  # no reports to tell
        _report(bad_exit, good),
        _report(good, bad_exit),
        _report(good, data),
        _report(good, NO_TRIGGER + " after 5.2s"),
        "",
    ):
        rig = _Rig((1, text), OK)
        w = rig.wait()
        assert w.acquire(rig.once) == (1, text), text
        assert not rig.waits and not rig.lines and w.aborts == 0


def test_pixels_are_returned_as_they_came_and_a_later_finding_counts():
    dark = (0, '{"pixels":[]}\n')  # wrong or missing pixels are the lamp's, not retried
    rig = _Rig(dark, OK)
    assert rig.wait().acquire(rig.once) == dark and not rig.waits
    rig = _Rig((1, LOGGED[0]), (1, TIMED_OUT), OK)
    assert rig.wait().acquire(rig.once) == (1, TIMED_OUT) and rig.waits == [10.0]


def _capture_with(monkeypatch, *answers):
    """hitl_led_capture.capture() against a rig that gives `answers`; -> (pixels, rig)."""
    import types

    import hitl_led_capture as hlc

    rig = _Rig(*answers)
    monkeypatch.setattr(hlc, "_ABORT_WAIT", rig.wait())

    def ssh(argv, capture, timeout):
        assert argv[:2] == ["hitl-capture", "--json"]
        rc, out = rig.once()
        return types.SimpleNamespace(returncode=rc, stdout=out if rc == 0 else "", stderr=out)

    monkeypatch.setattr(hlc, "_channel_map", lambda server: {"": {"channels": ["D7"]}})
    res = types.SimpleNamespace(ssh=ssh, server="http://rig")
    return (lambda: hlc.capture(res, "c6-a", 0)), rig


def test_capture_waits_out_a_double_abort_and_fails_as_before_when_it_stays(monkeypatch):
    run, rig = _capture_with(monkeypatch, (1, LOGGED[2]), OK)
    assert run() == [(255, 0, 0)] and rig.waits == [10.0]

    run, rig = _capture_with(monkeypatch, (1, LOGGED[2]))
    with pytest.raises(SystemExit) as e:
        run()
    # the CI verdict names the failure by this phrase (verdict_core)
    assert "the logic analyzer returned no samples twice" in str(e.value)
    assert "in 3 later tries" in str(e.value) and len(rig.asked_at) == 4

    run, rig = _capture_with(monkeypatch, (1, TIMED_OUT), OK)
    with pytest.raises(SystemExit) as e:
        run()
    assert "analyzer returned" not in str(e.value) and len(rig.asked_at) == 1
    assert "D7, the channel the rig's map gives c6-a" in str(e.value)

    run, rig = _capture_with(monkeypatch, (1, ABORTED), OK)  # the older broker's one repeat
    assert run() == [(255, 0, 0)] and not rig.waits and len(rig.asked_at) == 2
