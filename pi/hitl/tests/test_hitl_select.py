"""HITL test selection (pi/hitl/ci/select_core.py + overrides.toml).

The policy that decides which on-hardware tests a PR / merge group runs. Pinned
here: the fail-safe paths (anything unsure runs everything), narrowing stages can
only remove and fall back to "keep" when unsure, the override map's reviewed rules,
and the outcome on last week's real merged PRs (their file lists and the impacted
targets Target Determinator reported for them, recorded in testdata).
"""

import json
import os
import re
from pathlib import Path

import pytest
import select_core as sc

POOL = [
    "//pi/hitl/harness:e2e_netstack",
    "//pi/hitl/harness:fx_bench_netstack",
    "//pi/hitl/harness:improv_e2e_led-mapper-pi",
    "//pi/hitl/harness:rig_isolation",
]
WEB_OTA = "//pi/hitl/harness:web_ota_journey"


def _repo_file(relpath):
    try:
        from python.runfiles import runfiles as _rf

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - no runfiles: fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        cand = base / relpath
        if cand.is_file():
            return cand
    if os.environ.get("TEST_SRCDIR"):
        pytest.fail(f"{relpath} missing from the test's runfiles (BUILD data)")
    pytest.skip(f"{relpath} not found")


@pytest.fixture(scope="module")
def rules():
    return sc.load_rules(_repo_file("pi/hitl/ci/overrides.toml").read_text())


def _sel(files, impacted, rules, **kw):
    return sc.select(POOL, files, impacted, rules=rules, **kw)


# --- fail safe -------------------------------------------------------------


def test_force_all_runs_every_pool_test_without_calling_it_unsure(rules):
    s = _sel(["web/src/main.ts"], [], rules, force_all="push to main: full suite")
    assert s.mode == sc.ALL and s.pool == POOL
    assert s.fail_safe is None


@pytest.mark.parametrize(
    "files,impacted,kw,why,lanes_on",
    [
        # no diff: nothing is known, so the path-selected phone lanes run too
        (None, [], {}, "changed-file list unavailable", True),
        # no bazel impact: the pool runs whole; the lanes still follow their paths
        (["web/src/main.ts"], None, {"impact_error": "cquery failed"}, "cquery failed", False),
    ],
)
def test_unsure_inputs_run_everything(rules, files, impacted, kw, why, lanes_on):
    s = _sel(files, impacted, rules, **kw)
    assert s.mode == sc.ALL and s.pool == POOL
    assert why in s.fail_safe
    assert all(s.lanes.values()) == lanes_on


def test_unusable_override_map_runs_everything():
    s = sc.select(POOL, ["web/src/main.ts"], [], rules=None, rules_error="bad toml")
    assert s.mode == sc.ALL and "bad toml" in s.fail_safe
    assert s.web == [WEB_OTA]


def test_a_run_without_a_diff_runs_the_web_lane(rules):
    s = _sel(None, None, rules, force_all="workflow_dispatch: the full suite")
    assert s.web == [WEB_OTA] and s.pool == POOL
    assert s.tests[WEB_OTA]["lane"] == "web"


def test_web_tests_names_every_test_of_the_web_lane():
    build = _repo_file("pi/hitl/harness/BUILD.bazel").read_text()
    rules = [r for r in re.split(r"(?m)^\)$", build) if '"hitl_web"' in r]
    names = [re.search(r'(?m)^    name = "([^"]+)"', r)[1] for r in rules]
    assert sorted(f"//pi/hitl/harness:{n}" for n in names) == sorted(sc.WEB_TESTS)


def test_the_web_lanes_result_reaches_the_verdict():
    wf = _repo_file(".github/workflows/hitl.yaml").read_text()
    assert 'echo "$all $web" | tr' in wf and '--bep "$t/hitl-bep-web.json"' in wf
    # judged after the side lanes (the web lane is one of them) have finished
    assert wf.index('wait "$phone_pid"') < wf.index("python3 pi/hitl/ci/hitl_verdict.py")


@pytest.mark.parametrize(
    "text",
    [
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\n",  # selects nothing
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\npool='some'\n",
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\nlanes=['pixel']\n",
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\ntests=['pi/x']\n",
        "[[rule]]\nid='x'\npaths=['a']\npool='all'\n",  # no why
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\npool='all'\ntypo=1\n",
        "[[rule]]\nid='x'\nwhy='y'\npaths=['a']\npool='all'\n" * 2,  # duplicate id
        "[[rul]]\n",
        "not toml [",
    ],
)
def test_malformed_override_map_is_rejected(text):
    with pytest.raises(sc.RulesError):
        sc.load_rules(text)


def test_a_pool_test_outside_the_bazel_universe_is_kept(rules):
    universe = POOL[:-1]
    s = _sel(["docs/x.md"], [], rules, impact_universe=universe)
    assert s.pool == [POOL[-1]]
    assert "outside the bazel-impact universe" in s.tests[POOL[-1]]["why"][0]["why"]


# --- bazel impact + overrides ---------------------------------------------


def test_nothing_impacted_and_no_override_runs_nothing(rules):
    s = _sel(["agent/src/tools.ts", "docs/whats-new.md"], [], rules)
    assert s.mode == sc.NONE and s.pool == [] and not any(s.lanes.values())
    assert s.tests[POOL[0]] == {
        "lane": "pool",
        "kept": False,
        "why": [{"stage": "bazel", "why": "not impacted"}],
    }


def test_bazel_impacted_tests_run(rules):
    s = _sel(["firmware/fx_vm/vm.rs"], POOL[:2] + ["//firmware/fx_vm:vm"], rules)
    assert s.mode == sc.SOME and s.pool == POOL[:2]


@pytest.mark.parametrize(
    "path",
    [".github/workflows/hitl.yaml", "pi/hitl/ci/select_core.py", ".bazelversion"],
)
def test_lane_selection_and_bazel_version_run_everything(rules, path):
    s = _sel([path], [], rules)
    assert s.mode == sc.ALL
    assert s.tests[POOL[0]]["why"][0]["stage"] == "override"


def test_a_rig_catalog_change_runs_only_what_bazel_says_reads_it(rules):
    # The rigs serve their deployed catalog, never the one under test.
    reads_it = "//pi/hitl/harness:rig_isolation"
    s = _sel(["pi/hitl/reserve/catalog.json"], [reads_it], rules)
    assert s.pool == [reads_it] and not any(s.lanes.values())


def test_web_ota_code_selects_the_web_ota_journey(rules):
    s = _sel(["web/src/net/otaUpdate.ts"], [], rules)
    assert s.pool == [] and s.web == [WEB_OTA]
    assert s.lanes["android"], "web/src/net is also an Android-journey path"


@pytest.mark.parametrize(
    "path,android,ios",
    [
        ("web/src/net/client.ts", True, False),
        ("web/src/driver/harness.ts", True, True),
        ("web/src/ui/screens/addDevice.ts", True, False),
        ("web/capacitor.config.ts", False, True),
        ("pi/hitl/phone/ios_journeys.py", True, True),
        ("pi/hitl/phone/journeys/connect.py", True, True),
        ("firmware/netstack/tcp.c", True, False),
        ("web/src/ui/screens/effects.ts", False, False),
    ],
)
def test_phone_lanes_keep_their_path_opt_ins(rules, path, android, ios):
    s = _sel([path], [], rules)
    assert s.lanes == {"android": android, "ios": ios}


def test_glob_semantics():
    rx = sc.glob_to_regex("web/src/flash/**")
    assert rx.match("web/src/flash/a.ts") and rx.match("web/src/flash/x/y.ts")
    assert not rx.match("web/src/flashy.ts")
    one = sc.glob_to_regex("pi/hitl/phone/ios_*")
    assert one.match("pi/hitl/phone/ios_journeys.py") and not one.match("pi/hitl/phone/ios_/x")
    assert sc.glob_to_regex("**/BUILD.bazel").match("BUILD.bazel")


# --- narrowing stages ------------------------------------------------------


def _stage(result):
    return sc.Stage("t", lambda cands, ctx: result(cands) if callable(result) else result)


def test_a_confident_stage_drops_and_says_why(rules):
    st = _stage(sc.Drop({POOL[1]: "no requirement of this PR is verified by it"}))
    s = _sel(["firmware/x.c"], POOL[:2], rules, stages=[st])
    assert s.pool == [POOL[0]]
    assert s.tests[POOL[1]]["why"] == [
        {"stage": "t", "why": "no requirement of this PR is verified by it"}
    ]


@pytest.mark.parametrize(
    "result",
    [
        sc.Unknown("no traceability for these files"),
        sc.Drop({POOL[3]: "not a candidate"}),  # may only remove candidates
        lambda cands: 1 / 0,  # a broken stage
    ],
)
def test_an_unsure_or_broken_stage_keeps_everything(rules, result):
    s = _sel(["firmware/x.c"], POOL[:2], rules, stages=[_stage(result)])
    assert s.pool == POOL[:2]
    assert s.stages[-1]["result"] == "unknown"


def test_an_override_beats_a_narrowing_drop(rules):
    st = _stage(sc.Drop({POOL[0]: "x"}))
    s = _sel([".github/workflows/hitl.yaml"], POOL[:1], rules, stages=[st])
    assert s.mode == sc.ALL


def test_every_test_has_a_machine_readable_explanation(rules):
    s = _sel(["web/src/net/otaUpdate.ts", "firmware/x.c"], POOL[:1], rules)
    doc = json.loads(json.dumps(s.to_json()))
    for t, v in doc["tests"].items():
        assert isinstance(v["kept"], bool) and v["why"], t
        assert all("stage" in w for w in v["why"]), t


# --- last week's real merged PRs ------------------------------------------


def _real_prs():
    data = json.loads(_repo_file("pi/hitl/tests/testdata/hitl_select_prs.json").read_text())
    for pr in data["prs"]:
        pr["pool"] = data["pools"][pr["pool"]]
    return data


def test_recorded_prs_select_as_recorded(rules):
    data = _real_prs()
    counts = {sc.NONE: 0, sc.SOME: 0, sc.ALL: 0}
    for pr in data["prs"]:
        s = sc.select(pr["pool"], pr["files"], pr["impacted"], rules=rules)
        counts[s.mode] += 1
        assert s.mode == pr["expect_mode"], (pr["number"], s.mode, pr["expect_mode"])
        assert len(s.pool) == pr["expect_count"], pr["number"]
    assert counts == data["expect_counts"]


def test_device_free_prs_run_no_pool_test(rules):
    # web / agent / docs-only PRs: the bulk of last week's volume.
    device_free = ("web/", "agent/", "docs/")
    for pr in _real_prs()["prs"]:
        if all(f.startswith(device_free) for f in pr["files"]):
            s = sc.select(pr["pool"], pr["files"], pr["impacted"], rules=rules)
            assert s.pool == [], pr["number"]


def test_reservation_client_prs_run_everything(rules):
    # hitl_client (the reservation client every test imports) reaches the whole pool.
    for pr in _real_prs()["prs"]:
        if "pi/hitl/harness/hitl_client.py" in pr["files"]:
            s = sc.select(pr["pool"], pr["files"], pr["impacted"], rules=rules)
            assert s.mode == sc.ALL, pr["number"]


def test_push_runs_the_whole_pool_but_phone_lanes_still_follow_paths(rules):
    s = _sel(["web/src/net/client.ts"], None, rules, force_all="push to main")
    assert s.mode == sc.ALL and s.fail_safe is None
    assert s.lanes == {"android": True, "ios": False}
    assert s.web == [WEB_OTA]
    quiet = _sel(["docs/x.md"], None, rules, force_all="push to main")
    assert quiet.lanes == {"android": False, "ios": False} and quiet.web == []


# --- quarantined tests (owner decision: only the scheduled runs run them) ---------


def test_quarantined_tests_are_skipped_and_say_why(rules):
    s = _sel(["web/src/main.ts"], [], rules, force_all="push to main: full suite")
    q = {"//pi/hitl/harness:fx_bench_netstack", "//pi/hitl/harness:not_in_the_pool"}
    out = sc.skip_quarantined(s, q)
    assert "//pi/hitl/harness:fx_bench_netstack" not in out.pool
    assert out.pool == [t for t in POOL if t != "//pi/hitl/harness:fx_bench_netstack"]
    assert out.mode == sc.SOME
    t = out.tests["//pi/hitl/harness:fx_bench_netstack"]
    assert not t["kept"] and t["why"][0]["stage"] == "quarantine"
    assert out.stages[-1] == {
        "stage": "quarantine",
        "skipped": ["//pi/hitl/harness:fx_bench_netstack"],
    }
    # Nothing quarantined in the selection: unchanged.
    assert sc.skip_quarantined(s, set()) is s


def test_only_quarantined_tests_selected_leaves_nothing_to_run(rules):
    s = _sel(["web/src/main.ts"], [], rules, force_all="push to main: full suite")
    out = sc.skip_quarantined(s, set(POOL))
    assert out.pool == [] and out.mode == sc.NONE


def test_the_real_quarantine_list_parses():
    q = sc.quarantined_tests(_repo_file("pi/hitl/ci/quarantine.toml").read_text())
    assert all(t.startswith("//") for t in q)


def test_the_cli_skips_quarantined_tests(tmp_path):
    import hitl_select

    pool = tmp_path / "pool.txt"
    pool.write_text("".join(t + "\n" for t in POOL))
    q = tmp_path / "q.toml"
    q.write_text(
        '[[quarantine]]\ntest = "//pi/hitl/harness:rig_isolation"\nreason = "r"\n'
        'issue = "i"\nowner = "o"\nsince = 2026-12-17\nreview_by = 2026-12-24\n'
    )
    out = tmp_path / "sel.txt"
    gh = tmp_path / "gh.txt"
    rc = hitl_select.main(
        [
            "--pool", str(pool),
            "--force-all", "workflow_dispatch: the full suite",
            "--skip-quarantined", str(q),
            "--out-pool", str(out),
            "--github-output", str(gh),
        ]
    )  # fmt: skip
    assert rc == 0
    assert "//pi/hitl/harness:rig_isolation" not in out.read_text().split()
    assert "pool_count=3" in gh.read_text()


# --- scheduled-only tests (D-967: they need a secret only the scheduled runs get) ----


def test_scheduled_only_tests_are_skipped_and_say_why(rules):
    s = _sel(["web/src/main.ts"], [], rules, force_all="push to main: full suite")
    out = sc.skip_scheduled_only(s, {"//pi/hitl/harness:rig_isolation"})
    assert "//pi/hitl/harness:rig_isolation" not in out.pool
    t = out.tests["//pi/hitl/harness:rig_isolation"]
    assert not t["kept"] and t["why"][0]["stage"] == "scheduled-only"
    assert out.stages[-1] == {
        "stage": "scheduled-only",
        "skipped": ["//pi/hitl/harness:rig_isolation"],
    }
    assert sc.skip_scheduled_only(s, set()) is s


def test_the_bridge_mesh_join_test_is_scheduled_only_not_quarantined():
    text = _repo_file("pi/hitl/ci/overrides.toml").read_text()
    sc.load_rules(text)  # the [scheduled] table is a known top-level key
    sch = sc.scheduled_only_tests(text)
    assert "//pi/hitl/harness:bridge_mesh_join" in sch
    q = sc.quarantined_tests(_repo_file("pi/hitl/ci/quarantine.toml").read_text())
    assert not sch & q, "a scheduled-only test gates where it runs: never also quarantined"


def test_the_cli_skips_scheduled_only_tests(tmp_path):
    import hitl_select

    pool = tmp_path / "pool.txt"
    pool.write_text("".join(t + "\n" for t in POOL))
    rules = tmp_path / "overrides.toml"
    rules.write_text('[scheduled]\nwhy = "w"\ntests = ["//pi/hitl/harness:rig_isolation"]\n')
    out = tmp_path / "sel.txt"
    rc = hitl_select.main(
        [
            "--pool", str(pool),
            "--rules", str(rules),
            "--force-all", "push to main: the full suite",
            "--skip-scheduled-only",
            "--out-pool", str(out),
        ]
    )  # fmt: skip
    assert rc == 0
    assert "//pi/hitl/harness:rig_isolation" not in out.read_text().split()


# --- soak gating (owner decision 2026-12-17) ---------------------------------

SOAK = "//pi/hitl/harness:rejoin_loop"
SOAK_POOL = POOL + [SOAK, "//pi/hitl/harness:ota_gate"]
IMAGE = ["firmware/player_app/main.cpp", "shared/protocol/proto/ledmapper.proto"]


@pytest.fixture(scope="module")
def soak():
    s = sc.load_soak(_repo_file("pi/hitl/ci/overrides.toml").read_text())
    assert s is not None
    return s


def _soak_sel(files, rules, soak, image=IMAGE, **kw):
    return sc.select(
        SOAK_POOL, files, SOAK_POOL, rules=rules, stages=[sc.soak_stage(soak, image)], **kw
    )


def test_the_override_map_names_the_five_soaks(soak):
    assert sorted(soak.tests) == sorted(
        "//pi/hitl/harness:" + n
        for n in (
            "rejoin_loop",
            "schedule_fire_netstack",
            "fx_bench_groups_netstack",
            "ble_player_e2e_netstack",
            "ota_gate",
        )
    )


@pytest.mark.parametrize(
    "path", ["web/src/main.ts", "docs/x.md", "agent/server.ts", "pi/server/x.py"]
)
def test_a_diff_outside_the_dut_image_drops_the_soaks(rules, soak, path):
    s = _soak_sel([path], rules, soak)
    assert SOAK not in s.pool and POOL[0] in s.pool
    why = s.tests[SOAK]["why"][0]
    assert why["stage"] == "soak" and "DUT image" in why["why"]


@pytest.mark.parametrize(
    "path",
    [
        "firmware/player_app/main.cpp",  # in the queried image
        "firmware/deleted_file.c",  # gone at head: still firmware/
        "shared/protocol/proto/ledmapper.proto",
        "MODULE.bazel",
        "patches/embedded-firmware-os.patch",
    ],
)
def test_a_diff_touching_the_dut_image_keeps_the_soaks(rules, soak, path):
    s = _soak_sel([path, "web/src/main.ts"], rules, soak)
    assert SOAK in s.pool and "//pi/hitl/harness:ota_gate" in s.pool


def test_a_soaks_own_code_keeps_only_that_soak(rules, soak):
    s = _soak_sel(["pi/hitl/harness/hitl_ota.py"], rules, soak)
    assert "//pi/hitl/harness:ota_gate" in s.pool and SOAK not in s.pool


def test_no_image_list_keeps_the_soaks(rules, soak):
    s = _soak_sel(["web/src/main.ts"], rules, soak, image=None)
    assert SOAK in s.pool
    assert s.stages[-1]["result"] == "unknown"


def test_push_and_dispatch_keep_the_soaks(rules, soak):
    s = _soak_sel(["web/src/main.ts"], rules, soak, force_all="push to main: the full suite")
    assert s.mode == sc.ALL and SOAK in s.pool


def test_the_workflow_or_selector_change_runs_everything_incl_soaks(rules, soak):
    s = _soak_sel([".github/workflows/hitl.yaml"], rules, soak)
    assert s.mode == sc.ALL


def test_malformed_soak_table_is_rejected():
    with pytest.raises(sc.RulesError):
        sc.load_soak('[soak]\nwhy = "x"\nimage = ["a"]\ntests = {"rel:x" = []}\n')
    with pytest.raises(sc.RulesError):
        sc.load_soak('[soak]\nwhy = "x"\nimage = ["a"]\ntests = {"//a:b" = []}\nbogus = 1\n')


# --- path gating ---------------------------------------------------------------

GATED = "//pi/hitl/harness:mesh_reform_heap"
GATED_POOL = POOL + [GATED]


@pytest.fixture(scope="module")
def gated():
    g = sc.load_gated(_repo_file("pi/hitl/ci/overrides.toml").read_text())
    assert g is not None
    return g


def _gated_sel(files, rules, gated, **kw):
    return sc.select(
        GATED_POOL, files, GATED_POOL, rules=rules, stages=[sc.gated_stage(gated)], **kw
    )


def test_the_override_map_gates_mesh_reform_heap(gated):
    assert GATED in gated.tests


@pytest.mark.parametrize(
    "path",
    [
        "firmware/player_app/mesh_glue.h",
        "firmware/player_app/mesh_disc_pause.h",
        "firmware/player_app/mesh_ffi.rs",
        "pi/hitl/harness/mesh_reform_core.py",
    ],
)
def test_a_diff_touching_its_paths_keeps_the_gated_test(rules, gated, path):
    s = _gated_sel([path, "web/src/main.ts"], rules, gated)
    assert GATED in s.pool


@pytest.mark.parametrize(
    "path", ["firmware/player_app/main.cpp", "firmware/mesh/src/lib.rs", "web/src/main.ts"]
)
def test_other_diffs_drop_the_gated_test(rules, gated, path):
    s = _gated_sel([path], rules, gated)
    assert GATED not in s.pool and POOL[0] in s.pool
    why = s.tests[GATED]["why"][0]
    assert why["stage"] == "gated" and "none of its paths" in why["why"]


def test_push_and_dispatch_keep_the_gated_test(rules, gated):
    s = _gated_sel(["web/src/main.ts"], rules, gated, force_all="workflow_dispatch: the full suite")
    assert s.mode == sc.ALL and GATED in s.pool


RELAY = "//pi/hitl/harness:mesh_ble_relay"


@pytest.mark.parametrize(
    "path,runs",
    [
        ("firmware/mesh/src/ble_leg.rs", True),
        ("firmware/mesh/swarm/src/mesh.rs", True),
        ("firmware/blehost/ble_ffi.rs", True),
        ("firmware/netstack/src/coex.rs", True),
        ("firmware/netstack/src/hci.rs", True),
        ("firmware/player_app/mesh_glue.h", True),
        ("pi/hitl/harness/hitl_mesh_ble_relay.py", True),
        ("firmware/mesh/meshsim/src/scenarios.rs", False),
        ("firmware/player_app/main.cpp", False),
        ("web/src/main.ts", False),
    ],
)
def test_mesh_ble_relay_runs_for_what_it_proves(rules, gated, path, runs):
    """It needs four C6s of one rig at once, so other trains must not wait for it."""
    pool = POOL + [RELAY]
    s = sc.select(pool, [path], pool, rules=rules, stages=[sc.gated_stage(gated)])
    assert (RELAY in s.pool) == runs


def test_push_and_dispatch_keep_mesh_ble_relay(rules, gated):
    pool = POOL + [RELAY]
    why = "workflow_dispatch: the full suite"
    stages = [sc.gated_stage(gated)]
    s = sc.select(pool, ["web/src/main.ts"], pool, rules=rules, stages=stages, force_all=why)
    assert RELAY in s.pool


def test_malformed_gated_table_is_rejected():
    with pytest.raises(sc.RulesError):
        sc.load_gated('[gated]\nwhy = "x"\ntests = {"rel:x" = ["a"]}\n')
    with pytest.raises(sc.RulesError):
        sc.load_gated('[gated]\nwhy = "x"\ntests = {"//a:b" = []}\n')
    with pytest.raises(sc.RulesError):
        sc.load_gated('[gated]\nwhy = "x"\ntests = {"//a:b" = ["a"]}\nbogus = 1\n')
