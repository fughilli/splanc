"""phase_timer: per-phase lines, the HITL_PHASES summary, and rig-command classes."""

import io
import json

from phase_timer import PhaseTimer, classify_remote


class Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def __call__(self) -> float:
        return self.t


def test_phase_lines_and_summary():
    clk, out = Clock(), io.StringIO()
    pt = PhaseTimer(clock=clk, out=out)
    clk.t = 110.0
    with pt.phase("reserve-wait"):
        clk.t = 400.0
    with pt.phase("flash"):
        clk.t = 421.5
    clk.t = 500.0
    s = pt.summary()
    assert s["total_s"] == 400.0
    assert s["phases"] == {"reserve-wait": {"n": 1, "s": 290.0}, "flash": {"n": 1, "s": 21.5}}
    assert s["unphased_s"] == 400.0 - 290.0 - 21.5
    lines = out.getvalue().splitlines()
    assert lines == ["[phase] reserve-wait 290.0s (at +10s)", "[phase] flash 21.5s (at +300s)"]
    pt.print_summary()
    last = out.getvalue().splitlines()[-1]
    assert last.startswith("HITL_PHASES ") and json.loads(last.split(" ", 1)[1]) == s


def test_overlapping_phases_never_double_count_unphased():
    clk = Clock()
    pt = PhaseTimer(clock=clk, out=io.StringIO())
    # Three DUTs flashed in parallel threads: 100-130, 105-140, 120-125.
    pt.add("flash", 100.0, 130.0)
    pt.add("flash", 105.0, 140.0)
    pt.add("flash", 120.0, 125.0)
    clk.t = 200.0
    s = pt.summary()
    assert s["phases"]["flash"] == {"n": 3, "s": 70.0}
    assert s["unphased_s"] == 100.0 - 40.0


def test_phase_recorded_when_the_block_raises():
    clk = Clock()
    pt = PhaseTimer(clock=clk, out=io.StringIO())
    try:
        with pt.phase("wire-provision"):
            clk.t = 160.0
            raise RuntimeError("no lease")
    except RuntimeError:
        pass
    assert pt.summary()["phases"]["wire-provision"] == {"n": 1, "s": 60.0}


def test_no_summary_without_phases():
    out = io.StringIO()
    PhaseTimer(out=out).print_summary()
    assert out.getvalue() == ""


def test_classify_remote():
    assert classify_remote("hitl-flash /tmp/x.tar --erase-fs --monitor") == "flash"
    assert classify_remote("hitl-monitor --reset --seconds 40") == "reset"
    assert classify_remote("hitl-monitor --seconds 5") is None
    assert (
        classify_remote("python3 -c 'x' 'hitl-monitor --reset --seconds 40' 'LEASE' 2") == "reset"
    )
    assert classify_remote("echo no-hitl-flash-here") is None
    assert classify_remote("stty -F /dev/ttyACM0 raw; timeout 9 cat /dev/ttyACM0") is None
