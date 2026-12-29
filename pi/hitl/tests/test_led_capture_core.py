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


# hitl-reserve #51: the broker reports an empty acquisition as an abort, acquires again
# itself, and fails only after a second abort. Its texts below are the broker's own.
TWICE = (
    '[capture] hitl-capture failed (rc=1)\nhitl-capture: 500: {"error":"acquisition aborted twice:'
    " the analyzer returned no samples, not a finding about the line. first: sigrok exit 0, no .sr"
    ' written ... second: sigrok exit 0, .sr 210 B with 0 B of samples ..."}\n'
)


def test_a_double_abort_from_the_broker_is_not_retried_again():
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
