"""The safe start gate's judgement (pi/hitl/harness/safe_start_gate_core.py)."""

import ledmapper_pb2 as pb
import safe_start_gate_core as core


def _welcome(**kw):
    w = pb.Welcome(device_name=kw.pop("name", "N"))
    if kw.pop("safe", True):
        w.safe_start.reason = kw.pop("reason", core.CRASH)
        w.safe_start.failed_starts = kw.pop("failed", 3)
        w.safe_start.off.extend(kw.pop("off", ["leds", "effect"]))
    hw = pb.HardwareConfigState(led_capacity=kw.pop("cap", 256))
    hw.channels.add(led_count=kw.pop("leds", 300))
    return core.welcome_dict(w, hw, False)


def test_a_safe_start_that_kept_everything_passes():
    assert core.judge_safe(_welcome(), 1, "N", 300) == []
    assert core.judge_safe(_welcome(reason=core.NO_WAY_OUT), 4, "N", 300) == []


def test_each_thing_lost_or_untold_is_named():
    cases = [
        (dict(safe=False), "isn't told"),
        (dict(reason=core.NO_WAY_OUT), "reason"),
        (dict(failed=1), "failed starts"),
        (dict(off=["leds"]), "'effect'"),
        (dict(name="Led Widget"), "name is lost"),
        (dict(leds=0), "LED count is lost"),
        (dict(cap=512), "not small"),
    ]
    for change, said in cases:
        why = core.judge_safe(_welcome(**change), 1, "N", 300)
        assert len(why) == 1 and said in why[0], (change, why)


def test_console_lines():
    log = [
        "[boot] reset_reason=PANIC (4)",
        "[t=7798] *** DHCP LEASE ACQUIRED \u2014 IP 10.0.0.5 over heapless WiFi ***",
        "[boot] reset_reason=SW (3)",
        "x TCP LISTEN on 10.0.0.9:443",
    ]
    assert core.starts(log) == 2 and core.last_lease(log) == "10.0.0.9"
    assert core.last_lease([]) == ""
    assert core.ble_address("[ble] advertising 'X' as F4:12:fa:00:11:22\n") == "f4:12:fa:00:11:22"


def test_the_flash_command_never_changes_the_bundle_path():
    # The restore was the first flash's text with "25" replaced by "5", which also hit a
    # reservation id with a 25 in it: the bundle was not found, and the rig got the blame.
    image = "/tmp/hitl-res-5aeddba2b9753025/fw.tar"
    for seconds in (25, 5):
        cmd = core.flash_cmd(image, seconds).split()
        assert image in cmd
        assert cmd[-2:] == ["--monitor-seconds", str(seconds)]


def test_a_failed_flash_shows_its_error_output():
    assert "no such file" in core.flash_output("", "Traceback\nno such file\n")
    assert core.flash_output(b"written\n", None) == "written"
    assert core.flash_output("written", "port busy") == "written\n[stderr] port busy"
    assert core.flash_output(None, None) == "(it printed nothing)"
