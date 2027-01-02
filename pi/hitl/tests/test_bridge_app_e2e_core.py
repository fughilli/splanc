"""Unit tests for the bridge_app_e2e HITL's pure logic (bridge_app_e2e_core)."""

from __future__ import annotations

import copy
import json
from contextlib import ExitStack

import bridge_app_e2e_core as core
import pytest


def stages(state: str = "ok") -> list[dict]:
    return [{"name": t, "text": "", "state": state} for t in core.STAGE_TITLES]


def good() -> dict:
    return {
        "connect": {"ok": True},
        "pair": {"ok": True},
        "idle": {"ok": True},
        "bridge_search": {"ok": True},
        "create": {"ok": True},
        "early": {"ok": True},
        "offer": {"ok": True},
        "add": {"ok": True, "done": True, "stages": stages()},
        "bridge": {"phase": "member", "mesh_match": True},
        "map": {"listed": True},
        "ai_send": {
            "result": {
                "members": [
                    {"node": 0x2001, "status": "MESH_MEMBER_OK"},
                    {"node": 0x7B01, "status": "MESH_MEMBER_OK"},
                ]
            }
        },
        "restore": {"left": True, "agent_active": True, "relay_restored": True},
    }


def test_good_run_passes() -> None:
    assert core.verdict(good(), 2) == (True, [])


def test_missing_evidence_fails() -> None:
    ok, why = core.verdict({}, 2)
    assert not ok and len(why) >= 9


def test_failed_stage_fails() -> None:
    s = good()
    s["add"]["stages"][2] = {"name": "Admitted", "text": "no fixture heard it", "state": "err"}
    ok, why = core.verdict(s, 2)
    assert not ok and any("Admitted" in w for w in why)


def test_stages_out_of_order_fail() -> None:
    s = good()
    s["add"]["stages"] = list(reversed(stages()))
    assert not core.verdict(s, 2)[0]


def test_ai_send_needs_every_member() -> None:
    s = copy.deepcopy(good())
    s["ai_send"]["result"]["members"].pop()
    ok, why = core.verdict(s, 2)
    assert not ok and any("ai_send" in w for w in why)
    s = copy.deepcopy(good())
    s["ai_send"]["result"]["members"][1]["status"] = "MESH_MEMBER_TIMEOUT"
    assert not core.verdict(s, 2)[0]
    s = copy.deepcopy(good())
    s["ai_send"]["result"]["error"] = "MESH_SEND_LOCKED"
    assert not core.verdict(s, 2)[0]
    s = copy.deepcopy(good())
    s["ai_send"]["result"]["complete"] = False
    assert not core.verdict(s, 2)[0]
    s = copy.deepcopy(good())
    s["ai_send"]["result"]["gatewayStatus"] = 3
    assert not core.verdict(s, 2)[0]
    s = copy.deepcopy(good())
    s["ai_send"] = {"fail": "RuntimeError: relay down"}
    assert not core.verdict(s, 2)[0]


def test_the_wires_ok_is_no_error() -> None:
    s = good()
    s["ai_send"]["result"].update(error="MESH_SEND_OK", complete=True, gatewayStatus=0)
    ok, why = core.verdict(s, 2)
    assert ok, why


def test_restore_is_gated() -> None:
    s = good()
    s["restore"]["relay_restored"] = False
    assert not core.verdict(s, 2)[0]


def test_mesh_ids_and_route() -> None:
    assert core.route_mesh_id("#/mesh/bridge/2648687125?from=dev-x") == 2648687125
    assert core.route_mesh_id("#/mesh/topology") == 0
    assert core.mesh_id_int("1a2b3c4d") == 0x1A2B3C4D == core.mesh_id_int(0x1A2B3C4D)
    assert core.mesh_id_int(None) == 0 and core.mesh_id_int("zz") == 0


def test_mcp_reply_parsing() -> None:
    body = {
        "jsonrpc": "2.0",
        "id": 3,
        "result": {"content": [{"type": "text", "text": '{"members": []}'}]},
    }
    assert core.sse_json(json.dumps(body)) == [body]
    assert core.sse_json(f"event: message\ndata: {json.dumps(body)}\n\n") == [body]
    assert core.mcp_result(body) == {"members": []}
    err = {"result": {"isError": True, "content": [{"type": "text", "text": "no gateway"}]}}
    assert core.mcp_result(err) == {"error": "no gateway"}


def test_sent_to() -> None:
    a, b = "wss://a:1", "wss://b:1"
    frames = [
        (5.0, a + "/ws", "tx", 3, "1200"),  # before
        (11.0, a + "/ws", "tx", 4, "12020801"),  # time_sync_ping
        (12.0, a + "/ws", "rx", 4, "12020801"),
        (13.0, b + "/ws", "tx", 3, "1200"),
        (14.0, a + "/ws", "tx", 3, "aa0600"),  # field 101
    ]
    assert core.sent_to(frames, a, 10.0, 20.0) == [
        {"ago_s": 9.0, "message": 2},
        {"ago_s": 6.0, "message": 101},
    ]


def test_early_answer() -> None:
    def msg(ms: int, **kw: object) -> dict:
        return {
            "type": "mesh",
            "result": {"opId": 7, "members": [{"node": 9, "latencyMs": ms, **kw}]},
        }

    other = {"type": "mesh", "result": {"opId": 8}}
    assert core.early_answer([{"type": "schedule_state"}, other], 7) is None
    assert core.early_answer([other, msg(460)], 7)["ok"]
    missed = core.early_answer([msg(20)], 7)
    assert not missed["ok"] and missed["late"], "the window was missed: worth another try"
    lost = core.early_answer([msg(0, status="MESH_MEMBER_MISSING")], 7)
    assert not lost["ok"] and not lost["late"], "a lamp without it fails at once"
    assert not core.early_answer([{"type": "mesh", "result": {"opId": 7}}], 7)["ok"]
    s = good()
    s["early"] = {"ok": False}
    assert not core.verdict(s, 2)[0]


def test_lost_and_back() -> None:
    lines = [
        (1.0, "*** WS UPGRADED - LED Mapper protocol over heapless TLS ***"),
        (20.0, "*** SERVER session 1 idle 15s - taken over by a new client ***"),
        (20.01, "[wss] closed: takeover (4001) session 1 ws=1 tls=1"),
        (None, "noise"),
        (21.024, "[wss] closed: tcp fin (0) session 1 ws=0 tls=0 (counted)"),
    ]
    assert core.lost_and_back(lines) is None
    # The browser's first connection for a certificate it was told to accept ends early.
    lines.append((22.2, "[wss] closed: tcp fin (0) session 1 ws=0 tls=0 (counted)"))
    back = [*lines, (22.6, "*** WS UPGRADED - LED Mapper protocol over heapless TLS ***")]
    assert core.lost_and_back(back) == {"held_s": 1.024, "back_s": 2.6}


class _Board:
    def __init__(self, name, log):
        self.name, self.log = name, log

    def __enter__(self):
        self.log.append(f"+{self.name}")
        return self

    def __exit__(self, *_):
        self.log.append(f"-{self.name}")


def test_hold_together_never_keeps_the_lamps_while_the_bridge_is_busy():
    log, busy = [], [True, False]

    def bridge(held):
        if busy.pop(0):
            raise TimeoutError("busy")
        return held.enter_context(_Board("bridge", log))

    with ExitStack() as stack:
        got, rb = core.hold_together(
            stack,
            lambda held: [held.enter_context(_Board("lamps", log))],
            bridge,
            TimeoutError,
            log=lambda _m: None,
            sleep=lambda s: log.append(f"wait {s:.0f}"),
        )
        assert (got[0].name, rb.name) == ("lamps", "bridge")
        assert log == ["+lamps", "-lamps", "wait 60", "+lamps", "+bridge"]
    assert log[-2:] == ["-bridge", "-lamps"]


def test_hold_together_gives_up_after_its_rounds():
    log = []

    def bridge(_held):
        raise TimeoutError("busy")

    with ExitStack() as stack, pytest.raises(TimeoutError):
        core.hold_together(
            stack, lambda held: held.enter_context(_Board("lamps", log)), bridge, TimeoutError,
            log=lambda _m: None, rounds=3, sleep=lambda _s: None,
        )  # fmt: skip
    assert log == ["+lamps", "-lamps"] * 3
