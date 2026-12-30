"""mesh_scene_core: the firmware's scene log lines and the verdict (hitl_mesh_scene.py)."""

import mesh_scene_core as core

ROCK = 0x0B2C


def cue_lines(
    entry: int, fx: str, k: int, unix_ms: int, anchor: int = 1795589945000, me: int = 0x0A11
) -> list[str]:
    return [
        "[mesh] noise before",
        f"[scene] cue id={core.SCENE_ID} entry={entry} effect={fx} anchor_ms={anchor} me={me:04x}",
        f"[sched] mesh id=0 k={k}",
        "[sched] fire id=3 in_ms=10",
        f"[sched] applied id=0 at_ms=81234 due_ms=81230 late_ms=4 unix_ms={unix_ms}",
    ]


def good() -> core.SceneRun:
    r = core.SceneRun(rock_node=ROCK)
    r.store_answers = {"store_scene": {ROCK: "MESH_MEMBER_OK", 0x0C33: "MESH_MEMBER_OK"}}
    r.gateway = core.parse(cue_lines(1, core.SUB_FX, 4200, 1795589945010))
    r.rock = core.parse(cue_lines(0, core.PUB_FX, 4200, 1795589945013, me=ROCK))
    r.late = core.parse(cue_lines(1, core.SUB_FX, -1, 1795589999000, anchor=0, me=0x0C33))
    r.late_join_s = 21.5
    r.late_programs = [{"slot": "deck_b", "id": core.SUB_FX, "renders": True, "hash": 1}]
    r.resets = {"a": [], "b": []}
    return r


def test_parse_takes_the_first_cue_of_the_scene_and_what_follows_it():
    lines = ["[sched] mesh id=0 k=9", "[scene] cue id=other entry=0 effect=x anchor_ms=0 me=0001"]
    lines += cue_lines(1, core.SUB_FX, 77, 1000)
    m = core.parse(lines)
    assert (m.cue.entry, m.cue.effect, m.cue.anchor_ms, m.cue.me) == (
        1,
        core.SUB_FX,
        1795589945000,
        0x0A11,
    )
    assert (m.k, m.unix_ms, m.late_ms) == (77, 1000, 4)
    assert core.parse(["[sched] mesh id=0 k=9"]).cue is None


def test_a_good_run_passes():
    v, why = core.verdict(good())
    assert v == "PASS", why
    assert "applied_spread_ms=3" in core.result_line(v, good())


def test_different_frames_fail():
    r = good()
    r.rock.k = 4201
    v, why = core.verdict(r)
    assert v == "FAIL" and any("not the same frame" in w for w in why)


def test_wrong_entry_and_spread_fail():
    r = good()
    r.rock = core.parse(cue_lines(1, core.SUB_FX, 4200, 1795589945200, me=ROCK))
    v, why = core.verdict(r)
    assert any("rock: took entry 1" in w for w in why)
    assert any("ms apart" in w for w in why)


def test_the_rejoined_member_must_take_its_entry_from_the_catch_up():
    r = good()
    r.late = core.Member()
    assert any("never took the scene" in w for w in core.verdict(r)[1])
    r = good()
    r.late.cue.anchor_ms = 1795589945000
    assert any("not the catch-up" in w for w in core.verdict(r)[1])
    r = good()
    r.late_programs = []
    assert any("records do not show" in w for w in core.verdict(r)[1])


def test_refusals_and_resets_fail():
    r = good()
    r.store_answers["sc_pub"] = {ROCK: "MESH_MEMBER_FAILED"}
    r.resets["a"] = ["rst:0xc (SW_CPU_RESET)"]
    why = core.verdict(r)[1]
    assert any("sc_pub: node 0x0b2c MESH_MEMBER_FAILED" in w for w in why)
    assert any("a reset" in w for w in why)
