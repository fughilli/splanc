"""log_time: serial-log stamps as epoch times, and every per-phase reader across midnight UTC
(the stamps carry no date: a phase from 23:59:49 to 00:00:11 once counted no line at all)."""

from __future__ import annotations

import re

import ble_rename_core
import clock_app_core
import clock_sntp_core
import connect_render_core
import flash_render_core
import identify_blink_core
import log_time
import loop_core
import map_stream_core
import pytest
import schedule_core

MIDNIGHT = 1_700_006_400  # 2023-11-15T00:00:00Z
FT = "[ft] r80:12400/12500/12600 w80:1/1/1 dt13 fps=80 sl=3-3"
LATE = "[late] n=2 max=31000 ago_ms=300"


def at(offset_s: float, line: str) -> str:
    """`line` stamped `offset_s` from midnight."""
    s = round((offset_s % 86400) * 1000)
    return f"{s // 3600000:02d}:{s // 60000 % 60:02d}:{s // 1000 % 60:02d}.{s % 1000:03d}Z {line}\n"


def net(offset_s: int, gap_us: int = 40000) -> str:
    return at(offset_s, f"[net] t={(offset_s + 100) * 1000} segs=1 loop_gap_max={gap_us}us")


def test_midnight_constant():
    assert MIDNIGHT % 86400 == 0


def test_wrapped_diff():
    assert log_time.wrapped_diff(1.0, 86399.0) == 2.0
    assert log_time.wrapped_diff(86399.0, 1.0) == -2.0
    assert log_time.wrapped_diff(MIDNIGHT + 1.0, 86399.0) == 2.0


@pytest.mark.parametrize("near", [-3600.0, 0.0, 3600.0])
def test_stamps_resolve_to_the_run(near):
    log = at(-0.5, "before") + "no stamp\n" + at(0.25, "after")
    got = log_time.stamped(log, MIDNIGHT + near)
    assert got == [(MIDNIGHT - 0.5, "before"), (MIDNIGHT + 0.25, "after")]


def test_stamps_without_a_run_time_count_on_past_midnight():
    assert [t for t, _ in log_time.stamped(at(-1, "a") + at(1, "b"))] == [86399.0, 86401.0]


@pytest.mark.parametrize("core", [clock_app_core, clock_sntp_core, loop_core, schedule_core])
def test_frames_of_a_phase_across_midnight(core):
    phases = {"p": (MIDNIGHT - 11.0, MIDNIGHT + 11.0), "next": (MIDNIGHT + 20.0, MIDNIGHT + 30.0)}
    log = "".join(at(s, FT) for s in range(-10, 11)) + at(5, LATE) + at(25, LATE)
    got = core.frames(log, phases)
    assert got["p"]["ft"] == 21
    assert [x["t"] for x in got["p"]["late"]] == [MIDNIGHT + 4.7]  # after midnight: still seen
    assert [x["t"] for x in got["next"]["late"]] == [MIDNIGHT + 24.7]


def test_flash_render_across_midnight():
    t = MIDNIGHT
    phases = {"map": (t - 12.0, t + 12.0), "settings": (t + 15.0, t + 25.0)}
    log = "".join(net(s, 900_000 if s == 5 else 40_000) for s in range(-15, 30, 5))
    log += at(-3, "[fs] wrote /lfs/map.pb 9000 B us=140000") + at(4, LATE)
    log += at(18, "[fs] wrote /lfs/fx.pb 200 B us=20000")
    rep = flash_render_core.report(log, phases)
    assert rep.late_in("map") == 2 and rep.late_in("settings") == 0
    assert [w["path"] for w in rep.per_phase["map"]["writes"]] == ["/lfs/map.pb"]
    assert [w["path"] for w in rep.per_phase["settings"]["writes"]] == ["/lfs/fx.pb"]
    assert rep.worst_gap_us() == 900_000


def test_connect_render_across_midnight():
    t = MIDNIGHT
    phases = {
        "steady": (t - 20.0, t - 5.0),
        "connect": (t - 5.0, t + 10.0),
        "after": (t + 10.0, t + 20.0),
    }
    log = "".join(at(s, FT) for s in range(-19, 20)) + at(3, LATE)
    rep = connect_render_core.report(log, phases)
    assert rep.late_in("connect") == 2
    assert [len(rep.per_phase[n]["ft"]) for n in ("steady", "connect", "after")] == [15, 15, 9]


def test_map_stream_across_midnight():
    up = [map_stream_core.Upload(leds=580, t0=MIDNIGHT - 4.0, t1=MIDNIGHT + 6.0)]
    log = net(-10) + net(-5) + net(0) + net(5, 700_000) + net(20) + at(2, LATE)
    assert [w["gap_us"] for w in map_stream_core.gaps_in(log, up)] == [40_000, 700_000, 40_000]
    assert [x["n"] for x in map_stream_core.late_in(log, up)] == [2]


def test_identify_blink_across_midnight():
    ble = {"found": True, "capabilities": 1, "sent": True}
    log = "".join(at(s, f"[fx] t=1.00 frame={600 + 60 * s}") for s in (-3, -2, -1))
    log += at(-0.4, "[identify] blink requested")
    log += at(0.5, "[identify] blink done (539 LEDs x 2 ports)")
    good = log + at(1.0, "[fx] t=1.00 frame=700")
    assert identify_blink_core.grade(ble, good, 539, 2)["verdict"] == "PASS"
    g = identify_blink_core.grade(ble, good + at(2, "rst:0x1 (POWERON)"), 539, 2)
    assert any("rebooted" in p for p in g["problems"])  # a reboot after midnight is seen


def test_ble_rename_latency_across_midnight():
    names = [[1.0, "new", True, MIDNIGHT + 0.25]]
    p = {"want": "new", "watch": {"ok": True, "names": names, "scan_start_wall": MIDNIGHT - 5.0}}
    log = at(-0.5, '[ble] renamed advertisement to "new"')
    assert ble_rename_core.fw_latency(p, log) == {"fw_s": 0.75, "bracketed": True}


def test_stamp_helper():
    assert re.match(r"23:59:59\.500Z x", at(-0.5, "x"))
