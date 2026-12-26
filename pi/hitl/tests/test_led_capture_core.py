"""Which hitl-capture failures hitl_led_capture.capture() acquires again (led_capture_core).

The two shapes are the analyzer daemon's (hitl-reserve shared/analyzer/analyzer.go): an empty
.sr from a sigrok run that exited 0 says "never fired" alone; a trigger that waited out its
deadline appends "after <deadline>"."""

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
