"""mesh_busy_app_core (the PR #1931 busy re-send visit's pure logic): the gateway's busy
refusals, a lamp's uniforms from effect_uniforms, app-vs-lamp comparison and the verdict."""

import base64
import json

from mesh_busy_app_core import (
    busy_count,
    compare,
    lamp_uniforms,
    markdown,
    plan_values,
    refusals,
    verdict,
)

MANIFEST = [
    {"name": "cloud_speed", "slot": 0, "width": 1},
    {"name": "flash_rate", "slot": 1, "width": 1},
    {"name": "cloud_dark", "slot": 2, "width": 3},
    {"name": "rumble", "slot": 5, "width": 1},
]
CURRENT = [
    {"slot": 0, "value": [0.3]},
    {"slot": 1, "value": [3.4]},
    {"slot": 2, "value": [0.0, 0.01, 0.05]},
    {"slot": 5, "value": [0.85]},
]


def test_refusals_counts_only_busy_sends():
    lines = [
        "[mesh] gw send op=12 refused err=4",
        "[mesh] gw send op=13 refused err=2",
        "[mesh] gw share op=14 module=0 refused err=4",
        "[mt] apply us=1 k=2 ms=3",
        "noise [mesh] gw send op=15 refused err=4 tail",
    ]
    assert [r["op"] for r in refusals(lines)] == [12, 13, 14, 15]
    assert busy_count(lines) == 2


def test_lamp_uniforms_manifest_as_bytes_str_or_base64():
    js = json.dumps(MANIFEST)
    for raw in (js.encode(), js, base64.b64encode(js.encode()).decode()):
        u = lamp_uniforms({"manifest": raw, "current": CURRENT})
        assert u["cloud_speed"] == [0.3]
        assert u["cloud_dark"] == [0.0, 0.01, 0.05]
        assert u["rumble"] == [0.85]


def test_lamp_uniforms_without_manifest_is_slot_keyed():
    assert lamp_uniforms({"current": CURRENT})["#1"] == [3.4]


def test_compare_and_verdict():
    app = {"cloud_speed": 0.3, "rumble": 0.85}
    good = {"cloud_speed": [0.3], "rumble": [0.85]}
    stale = {"cloud_speed": [0.3], "rumble": [0.5]}
    c = compare(app, {"a": good, "b": good})
    assert c["ok"] and len(c["rows"]) == 4
    run = {"busy_refusals": 2, "compare": c, "toasts": []}
    assert verdict(run)[0] == "PASS"
    assert verdict({**run, "busy_refusals": 0})[0] == "NOT_TRIGGERED"
    toast = [{"text": "That change didn't go through: the mesh is busy, try again"}]
    assert verdict({**run, "toasts": toast})[0] == "FAIL"
    lost = compare(app, {"a": stale, "b": good})
    assert not lost["ok"]
    assert verdict({**run, "compare": lost})[0] == "FAIL"
    assert verdict({"error": "boom"})[0] == "ERROR"
    assert not compare(app, {"a": {}})["ok"]  # nothing read is not a match
    assert "| rumble | b |" in markdown({"runs": [{"label": "fix", **run, "verdict": "PASS"}]})


def test_plan_values_round_robin_distinct_from_mid():
    sliders = [{"min": 0.0, "max": 2.0}, {"min": 0.0, "max": 4.0}, {"min": 0.05, "max": 0.5}]
    plan = plan_values(sliders, 8)
    assert [i for i, _ in plan] == [0, 1, 2, 0, 1, 2, 0, 1]
    for i, v in plan:
        lo, hi = sliders[i]["min"], sliders[i]["max"]
        assert lo <= v <= hi and abs(v - (lo + hi) / 2) > 1e-6
    # Each slider's last value differs from its previous one (an older value is told apart).
    last: dict[int, list[float]] = {}
    for i, v in plan:
        last.setdefault(i, []).append(v)
    assert all(len(set(vs)) == len(vs) for vs in last.values())
