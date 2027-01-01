"""mesh_phone_in's judgement (mesh_phone_in_core)."""

import json

from mesh_phone_in_core import case_problems, control_problems, links, tries

IN = {"address": "c0", "ok": True, "s": 3.1, "error": ""}
OUT = {"address": "c1", "ok": False, "s": 30.2, "error": "not advertising"}


def test_tries_reads_only_the_clients_lines():
    out = "[improv] adapter lock held\n" + json.dumps(IN) + "\nnoise\n" + json.dumps(OUT)
    assert tries(out) == [IN, OUT]


def test_links_counts_links_between_lamps():
    up = "[mesh] ble link up: central to c0:00 why=Parent rssi=-50"
    assert links(["x", up, "[mesh] ble link down (was None)", up]) == 2


def test_a_case_needs_every_try_in_and_no_link():
    none = {"a": 0, "b": 0}
    assert case_problems("k", [IN, IN], 2, none) == []
    assert case_problems("k", [IN], 2, none)
    assert case_problems("k", [IN, OUT], 2, none)
    assert case_problems("k", [IN, {**IN, "s": 31.0}], 2, none)
    assert case_problems("k", [IN, IN], 2, {"a": 0, "b": 1})


def test_the_control_must_keep_the_phone_out():
    both = {"a": 1, "b": 1}
    assert control_problems([OUT, OUT], both) == []
    assert control_problems([OUT, IN], both)
    assert control_problems([], both)
    assert control_problems([OUT, OUT], {"a": 1, "b": 0})
