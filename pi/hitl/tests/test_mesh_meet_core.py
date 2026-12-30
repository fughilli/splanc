"""mesh_meet_core: one jump per meeting, the effect and the schedule through it, and the mesh
times afterwards."""

from __future__ import annotations

import dataclasses

import mesh_meet_core as core
from mesh_smoke_core import is_reset

T = {1: 60_000.0, 2: 120_000.0, 3: 180_000.0}
LIT = [(9, 0, 4)] * 4


def frames(n: int = 1800, dt: float = 1 / 60, bright_at: float = 12.0):
    return [
        (i * dt, [tuple(2 * v for v in p) for p in LIT] if i * dt >= bright_at else LIT)
        for i in range(n)
    ]


def lamp(jump: int | None, late_ms: float = 0.0) -> core.Lamp:
    lines = ["[ft] r84:1/2/3 fps=60", "[mt] st synced now=1 mesh=2 off=1 slewed=0 steps=1"]
    if jump is not None:
        lines.append(f"[mt] step {jump} us")
    rules = [core.Rule(i, t + 10, t + 500 + late_ms, t + 30 + late_ms) for i, t in T.items()]
    return core.lamp_of(lines, rules, is_reset)


def meeting() -> core.Meeting:
    lamps = {n: lamp(20_000_100 if n in "ab" else None) for n in "abcd"}
    return core.Meeting("m", ("a", "b"), 20_000_000, T, lamps, 10.0, frames(), 13.0)


def test_a_clean_meeting_passes() -> None:
    assert core.judge(meeting()) == ([], [])


def test_jumps_are_counted_on_every_lamp() -> None:
    for name, steps, word in (
        ("a", [], "0 jumps"),
        ("a", [20_000_000, -900_000], "2 jumps"),
        ("c", [20_000_000], "1 jumps"),
        ("b", [3_000_000], "jumped 3000000"),
    ):
        m = meeting()
        m.lamps[name].steps_us = steps
        why, _ = core.judge(m)
        assert len(why) == 1 and word in why[0] and f"{name}:" in why[0], why


def test_schedule_problems() -> None:
    def broken(change) -> str:
        m = meeting()
        change(m.lamps["b"])
        return "; ".join(core.judge(m)[0])

    assert "rule 2 applied 2 times" in broken(lambda x: x.rules.append(x.rules[1]))
    assert "rule 2 applied 0 times" in broken(lambda x: x.rules.pop(1))
    assert "skip lines" in broken(lambda x: x.skips.append("[sched] skip id=2 why=1"))
    # 20 s late by a wrong clock: right on the lamp's own clock, wrong everywhere else.
    late = dataclasses.replace(lamp(None).rules[1], rig_ms=140_500, utc_ms=140_030)
    why = broken(lambda x: x.rules.__setitem__(1, late))
    assert "off UTC" in why and "rule 2: apart" in why
    off = dataclasses.replace(lamp(None).rules[1], unix_ms=120_000 + 300)
    assert "on its own clock" in broken(lambda x: x.rules.__setitem__(1, off))


def test_the_error_a_lamp_states_for_its_clock_counts() -> None:
    # HITL run 3: the gateway's clock had moved on by 35 ms while the lamp was away.
    def line(t, e):
        return (t, f'[clock] valid=1 src=mesh unix_ms=1 local=x off=0 err_ms={e} age_s=0 tz="UTC0"')

    lines = [line(100, 20), line(5_000, 61), (6_000, "[mt] step 5 us"), line(9_000, 56)]
    assert core.stated_err_ms(lines, 7_000) == 56
    assert core.stated_err_ms(lines, 4_000) == 20
    assert core.stated_err_ms(lines, 9_500) == 56
    assert core.stated_err_ms(lines, 50) is None
    for err, off, bad in ((56, -41, False), (56, -67, True), (20, -41, True), (None, -41, True)):
        m = meeting()
        rule = m.lamps["c"].rules[1]
        m.lamps["c"].rules[1] = dataclasses.replace(rule, unix_ms=T[2] + off, err_ms=err)
        assert bool(core.judge(m)[0]) == bad, (err, off)


def test_the_effect_through_the_jump() -> None:
    m = meeting()
    m.lamps["a"].loads = ["[mesh] fx applied x"]
    assert "effect load" in core.judge(m)[0][0]
    m = meeting()
    m.frames[780] = (m.frames[780][0], [(0, 0, 0)] * 4)
    assert "1 dark frames" in core.judge(m)[0][0]
    m = meeting()
    del m.frames[780:783]
    assert "a gap of" in core.judge(m)[0][0]
    m = meeting()
    del m.frames[300:303]  # far from the jump: not this test's business
    assert core.judge(m) == ([], [])


def test_what_the_analyzer_missed_is_not_a_pass() -> None:
    for change in ({"frames": []}, {"jump_s": None}, {"jump_s": 29.9}):
        why, missing = core.judge(dataclasses.replace(meeting(), **change))
        assert not why and len(missing) == 1
        assert core.verdict(why, missing) == "NOT MEASURED"
    assert core.verdict(["x"], ["y"]) == "FAIL" and core.verdict([], []) == "PASS"


def test_the_brightness_step_ties_capture_and_log() -> None:
    at = core.brightness_step_s(frames())
    assert at is not None and abs(at - 12.0) < 0.02
    assert core.brightness_step_s(frames(bright_at=99.0)) is None


def test_mesh_times_afterwards() -> None:
    def lines(off_us: int, ppm: int = 40) -> list:
        # Every fourth line comes through at once, the others up to 6 ms late.
        return [
            (
                t + (i % 4) * 2_000,
                f"[mt] st synced now={t} mesh={off_us + t + t * ppm // 10**6} "
                "off=0 slewed=0 steps=1",
            )
            for i, t in enumerate(range(0, 60_000_000, 2_000_000))
        ]

    st = {n: core.stamps(lines(o)) for n, o in (("a", 0), ("b", 1_000), ("c", -3_000))}
    apart = core.time_apart(st)
    assert apart is not None and apart["a"] == 0.0
    assert abs(apart["b"] - 1.0) < 0.1 and abs(apart["c"] + 3.0) < 0.1
    assert core.time_problems(apart) == ([], [])
    st["d"] = core.stamps(lines(5_000))
    assert "apart at the end" in core.time_problems(core.time_apart(st))[0][0]
    st["d"] = st["d"][:5]
    assert core.time_problems(core.time_apart(st))[1]


def set_lines(took: float = 700.0, late: float = 0.0, tz: str = "JST-9") -> list:
    took_line = "[mt] clock taken gen=9 origin=ffcc wmm=1 err_us=9 src=3 zone_changed=1"
    clock = f'[clock] valid=1 src=mesh unix_ms={int(9_003_000 - late)} local=x off=0 tz="{tz}"'
    return [(1_000.0 + took, took_line), (4_000.0, clock)]


def test_a_clock_the_user_sets() -> None:
    def judge(off: float | None = -42.0, a: float = 0.0, **c) -> tuple:
        lines = {"a": set_lines(late=a)[1:], "b": set_lines(), "c": set_lines(**c)}
        return core.set_problems(1_000.0, lines, "JST-9", off)

    assert judge() == ([], [])
    assert "3.5 s" in judge(took=3_500.0)[0][0]
    assert "apart" in judge(late=70.0)[0][0] and "zone" in judge(tz="UTC0")[0][0]
    assert judge(off=3.0)[1] and judge(off=None)[1]
    lines = {"a": set_lines()[1:], "b": []}
    why, miss = core.set_problems(1_000.0, lines, "JST-9", 40.0)
    assert "never" in why[0] and "printed no clock" in miss[0]
    st = "[mt] st synced now=1 mesh=1 off=0 rep=synced qoff=-41250 qerr=80 spread=1 src=3/3"
    assert core.own_off_ms(["x", st]) == -41.25 and core.own_off_ms([]) is None


def _st(steps: int) -> str:
    return (
        f"[mt] st synced now=1 mesh=2 off=1 err=40 agree=4 conf=high slewed=0 steps={steps} peers=3"
    )


def test_a_meeting_that_came_too_soon_is_told_apart() -> None:
    lines = {"a": [_st(3), _st(3)], "c": [_st(7), _st(8)]}
    assert core.early_jumps(lines, ("c",)) == {}, "only the injected one"
    lines["c"].append(_st(9))
    assert core.early_jumps(lines, ("c",)) == {"c": 1}
    lines["a"].append(_st(4))
    assert core.early_jumps(lines, ("c",)) == {"a": 1, "c": 1}
    m = core.Meeting("x", ("c",), 1, {}, early={"c": 1})
    m.lamps = {n: core.lamp_of([], [], lambda t: False) for n in "ac"}
    assert core.early_problems(m) == []
    m.lamps["c"].steps_us.append(5)
    assert len(core.early_problems(m)) == 1, "twice"
    m.early["a"] = 1
    assert len(core.early_problems(m)) == 2, "the side that stays"
