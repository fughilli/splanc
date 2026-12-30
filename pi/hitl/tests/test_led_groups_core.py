"""The LED-groups HITL gate's pure logic (harness/led_groups_core.py) and the fx_bench
groups-mode acceptance."""

import led_groups_core as core

BLUE = (0, 0, 200)


def _pattern(tip1=core.TIP1, n=core.LEDS):
    """What the gate's effect renders: tips red with green = position in tip1, rest blue."""
    tips = core.tip_ids(tip1)
    ids = core.ranges_ids(tip1)
    px = []
    for i in range(n):
        if i in tips:
            g = int(255 * ids.index(i) / max(1, len(ids) - 1)) if i in ids else 0
            px.append((255, g, 0))
        else:
            px.append(BLUE)
    return px


def test_groups_doc_and_ids():
    d = core.groups_doc()
    assert d["map_id"] == core.MAP_ID
    assert [g["path"] for g in d["groups"]] == ["tips.tip1", "tips.tip2", "core"]
    assert core.ranges_ids([10, 3, 40, 2]) == [10, 11, 12, 40, 41]
    tips = core.tip_ids()
    assert tips == set(range(10, 20)) | set(range(40, 45))
    # The groups cover the 60 LEDs exactly once.
    every = sorted(
        core.ranges_ids(core.TIP1) + core.ranges_ids(core.TIP2) + core.ranges_ids(core.CORE)
    )
    assert every == list(range(core.LEDS))
    assert core.tip_ids(core.TIP1_NEW) == {12, 13, 14} | set(range(40, 45))


def test_pixels_slices_rgb():
    assert core.pixels(bytes([1, 2, 3, 4, 5, 6, 7]), 5) == [(1, 2, 3), (4, 5, 6)]


def test_pattern_accepts_the_render():
    assert core.pattern_problems(_pattern(), core.tip_ids(), core.TIP1) == []
    new = _pattern(core.TIP1_NEW)
    assert core.pattern_problems(new, core.tip_ids(core.TIP1_NEW), core.TIP1_NEW) == []


def test_pattern_flags_wrong_colours_and_flat_green():
    px = _pattern()
    px[15] = BLUE
    px[3] = (255, 0, 0)
    probs = core.pattern_problems(px, core.tip_ids(), core.TIP1)
    assert any("not red: [15]" in p for p in probs)
    assert any("not blue: [3]" in p for p in probs)
    flat = [(255, 0, 0) if c[0] == 255 else c for c in _pattern()]
    assert any("green" in p for p in core.pattern_problems(flat, core.tip_ids(), core.TIP1))
    # The old groups' output does not pass for the new groups (and vice versa).
    assert core.pattern_problems(_pattern(), core.tip_ids(core.TIP1_NEW), core.TIP1_NEW)
    assert core.pattern_problems(_pattern()[:30], core.tip_ids(), core.TIP1) == [
        "only 30 of 60 LEDs in the snapshot"
    ]


def test_all_blue():
    assert core.all_blue_problems([BLUE] * core.LEDS) == []
    assert core.all_blue_problems(_pattern())
    assert core.all_blue_problems([BLUE] * 3)


def test_link_state_and_deck_link():
    assert core.link_state(None) == core.LINK_NONE
    assert core.link_state(4) == core.LINK_STALE
    assert core.link_state("FX_LINK_OK") == core.LINK_OK
    reply = {
        "type": "effect_list",
        "effects": [
            {"effectId": "b", "deck": 1, "link": "FX_LINK_NONE"},
            {"effectId": "__grp", "importHash": 7, "moduleHash": 9, "link": "FX_LINK_OK"},
        ],
    }
    assert core.deck_link(reply) == {
        "id": "__grp",
        "link": core.LINK_OK,
        "import_hash": 7,
        "module_hash": 9,
    }
    assert core.deck_link(reply, 1)["link"] == core.LINK_NONE
    assert core.deck_link({}) is None


def test_fnv1a32_matches_the_reference_vectors():
    assert core.fnv1a32(b"") == 0x811C9DC5
    assert core.fnv1a32(b"a") == 0xE40C292C
    assert core.fnv1a32(b"foobar") == 0xBF9CF968


def test_region_header():
    assert core.region_header(b"") is None
    assert core.region_header(bytes([2, 1, 0, 0, 0, 0, 0, 0])) == (2, 1)


def test_bake_groups_are_sorted_disjoint_and_fragmented():
    d = core.bake_groups_doc("__m")
    assert d["map_id"] == "__m"
    seen: set = set()
    for g in d["groups"]:
        r = g["ranges"]
        assert len(r) == 8, g  # four runs per child
        starts = r[::2]
        assert starts == sorted(starts)
        ids = core.ranges_ids(r)
        assert max(ids) < core.BAKE_LEDS
        assert not seen & set(ids)
        seen |= set(ids)
    assert {g["path"].split(".")[0] for g in d["groups"]} == {"a", "b"}
    # The bake effect asks six per-LED queries (in_group, group_index, group_t x2).
    for f in ("in_group", "group_index", "group_t"):
        assert core.BAKE_EFFECT.count(f + '("a")') == 1
        assert core.BAKE_EFFECT.count(f + '("b")') == 1


def test_parse_bake_lines_and_result():
    log = "\n".join(
        [
            "I (1) boot",
            "[gm] bake load us=120 max_us=120 leds=60 lanes=2 live=0 bytes=96 n=1",
            "[gm] bake module us=21000 max_us=21000 leds=2048 lanes=6 live=0 bytes=9000 n=2",
            "noise [gm] bake load us=19000 max_us=21000 leds=2048 lanes=6 live=0 bytes=9000 n=3",
        ]
    )
    lines = core.parse_bake_lines(log)
    assert [d["why"] for d in lines] == ["load", "module", "load"]
    assert lines[1]["us"] == 21000 and lines[1]["lanes"] == 6
    b = core.bake_result(lines)
    assert b["us"] == 21000 and b["max_us"] == 21000 and b["count"] == 2
    assert b["all_us"] == [21000, 19000] and b["leds"] == 2048
    assert core.bake_result(lines[:1]) is None
    assert core.parse_bake_lines("") == []


def test_la_problems():
    assert core.la_problems(_pattern()[:10], core.tip_ids()) is None
    assert core.la_problems(_pattern(), core.tip_ids()) == []
    # A GRB strip swaps the channels but keeps the split.
    grb = [(g, r, b) for r, g, b in _pattern()]
    assert core.la_problems(grb, core.tip_ids()) == []
    assert core.la_problems([BLUE] * core.LEDS, core.tip_ids())


def test_unit_has_analyzer_needs_the_units_own_tap():
    la = {"kind": "logic-analyzer", "present": True}
    st = {
        "units": [
            {"name": "c6-a", "capabilities": ["led-strip", "logic-analyzer-led-strip"]},
            {"name": "c6-b", "capabilities": ["led-strip"]},
        ],
        "shared": [la],
    }
    assert core.unit_has_analyzer(st, "c6-a")
    # Rig 1: an analyzer on the rig, wired to another unit's strip.
    assert not core.unit_has_analyzer(st, "c6-b")
    assert not core.unit_has_analyzer(st, "nope")
    assert not core.unit_has_analyzer({**st, "shared": [{**la, "present": False}]}, "c6-a")
    assert not core.unit_has_analyzer({**st, "shared": []}, "c6-a")


def test_la_aligns_a_capture_that_starts_mid_frame():
    pat = _pattern()
    n = core.LEDS
    tips = core.tip_ids()
    for k in (1, 37, n // 2, n - 1):
        # The trigger armed at LED k: k.. then the next frame's 0..
        cap = pat[k:] + pat + pat[:5]
        assert core.la_offset(cap, tips) == k
        assert core.la_problems(cap, tips) == []
    # A torn window (garbage at the seam) fails; a fresh capture clears it.
    torn = list(pat)
    torn[30] = (255, 0, 0)  # LED 30: a non-tip
    caps = iter([torn, pat[9:] + pat[:9]])
    probs, px, tries = core.la_judge(lambda: next(caps), tips)
    assert probs == [] and tries == 2
    # A real miswire fails every capture.
    grn = [(0, 200, 0) if i % 2 else c for i, c in enumerate(pat)]
    probs, _, tries = core.la_judge(lambda: grn, tips)
    assert probs and tries == 3
    # No analyzer / too short.
    assert core.la_judge(lambda: None, tips)[0] is None
    assert core.la_judge(lambda: pat[:10], tips)[0] is None


def test_verdict_and_result_line():
    run = core.Run()
    run.reached = True
    run.check("link", "output", True)
    run.check("bake", "under_one_frame", True)
    assert core.verdict(run) == core.PASS
    line = core.result_line(run, "v1", {"bake_us": 21000})
    assert line.startswith("RESULT led_groups verdict=PASS fw=v1 ")
    assert "link=1/1" in line and "bake=1/1" in line and "bake_us=21000" in line
    run.check("stale", "stale", False, "FX_LINK_OK")
    assert core.verdict(run) == core.FAIL
    # A phase cut short (no reconnect after the reboot) fails, never skips (D-648).
    run2 = core.Run()
    run2.reached = True
    run2.check("link", "output", True)
    run2.skip("reboot", "no reconnect")
    assert core.verdict(run2) == core.FAIL


def _s(label, per_led, leds=256):
    return {"label": label, "ledCount": leds, "measuredFrameCycles": int(per_led * leds)}


def test_groups_acceptance_pass_and_numbers():
    acc = core.groups_acceptance(
        [
            _s("grp_base", 1000),
            _s("grp_memo", 1020),
            _s("grp_helper_base", 3000),
            _s("grp_helper", 3050),
        ]
    )
    assert acc["ok"]
    g1, g2 = acc["gates"]
    assert g1["limit_per_led"] == 1030.0 and g1["delta"] == 20.0
    assert g2["limit_per_led"] == 3060.0
    lines = core.acceptance_lines(acc)
    assert lines[-1] == "RESULT fx_bench_groups verdict=PASS"
    assert lines[0].startswith("[groups] G1 PASS: grp_memo 1020.0")


def test_groups_acceptance_g1_floor_and_fail():
    # At a small base the 15-cycle floor beats 3%.
    ok = core.groups_acceptance(
        [
            _s("grp_base", 100),
            _s("grp_memo", 114),
            _s("grp_helper_base", 300),
            _s("grp_helper", 300),
        ]
    )
    assert ok["ok"]
    bad = core.groups_acceptance(
        [
            _s("grp_base", 1000),
            _s("grp_memo", 1040),
            _s("grp_helper_base", 3000),
            _s("grp_helper", 3061),
        ]
    )
    assert not bad["ok"]
    assert [g["ok"] for g in bad["gates"]] == [False, False]
    assert core.acceptance_lines(bad)[-1] == "RESULT fx_bench_groups verdict=FAIL"


def test_groups_acceptance_missing_sample_fails():
    acc = core.groups_acceptance([_s("grp_base", 1000), _s("grp_memo", 1000)])
    assert not acc["ok"]
    assert acc["gates"][1] == {"gate": "G2", "ok": False, "why": "missing grp_helper"}
    assert core.per_led({"ledCount": 0, "measuredFrameCycles": 5}) is None


def _locked(label, frame, kept, unlocked, locked):
    lock = {"lockKept": kept, "unlockedFrameCycles": unlocked, "lockedFrameCycles": locked}
    return {**_s(label, frame / 256), **lock}


def test_groups_acceptance_compares_like_with_like():
    """Board figures: the lamp kept the lock for grp_helper_base and dropped it for grp_helper."""
    g1 = [
        _locked("grp_base", 406495, True, 436348, 406138),
        _locked("grp_memo", 397534, True, 430762, 397395),
    ]
    base = _locked("grp_helper_base", 573394, True, 621542, 573390)
    acc = core.groups_acceptance([*g1, base, _locked("grp_helper", 614304, False, 589554, 557960)])
    assert acc["ok"]
    assert acc["gates"][1]["delta"] == -60.3  # as with both locked: about -61
    assert "best locked frame" in core.acceptance_lines(acc)[1]

    def g2(test, base=base):
        return core.groups_acceptance([*g1, base, test])["gates"][1]

    # 130 cycles per LED more in the group code fail in every state of the lock.
    more = 130 * 256
    unlocked_base = _locked("grp_helper_base", 628614, False, 621542, 573390)
    assert not g2(_locked("grp_helper", 557491 + more, True, 589554 + more, 557400 + more))["ok"]
    assert not g2(_locked("grp_helper", 614304 + more, False, 589554 + more, 557960 + more))["ok"]
    assert not g2(_locked("grp_helper", 613496 + more, False, 1, 0), unlocked_base)["ok"]
    assert not g2(_locked("grp_helper", 601328, False, 1, 557400 + more), unlocked_base)["ok"]
    assert not g2(_locked("grp_helper", 557491 + more, True, 1, 1), unlocked_base)["ok"]
    # The test program never had a good locked frame: both without the lock.
    row = g2(_locked("grp_helper", 612436, False, 597144, 0))
    assert row["ok"] and row["how"] == "both without the cache lock"
    assert not g2(_locked("grp_helper", 612436 + more, False, 597144 + more, 0))["ok"]
    # Nor had the base: comparing would hide a slow test program.
    row = g2(
        _locked("grp_helper", 557491, True, 589554, 557400),
        {**unlocked_base, "lockedFrameCycles": 0},
    )
    assert not row["ok"] and "nothing to compare" in row["why"]
    # Without the lock's own figures the measured ones are compared, as before.
    plain = [_s(x["label"], x["measuredFrameCycles"] / 256) for x in (*g1, base)]
    assert not core.groups_acceptance([*plain, _s("grp_helper", 614304 / 256)])["ok"]
