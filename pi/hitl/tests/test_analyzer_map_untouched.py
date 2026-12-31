"""No test writes the rig's shared analyzer map (2026-12-31, rig 2).

A two-channel test pointed a board at its second pin by rewriting the map, was killed
before it could put it back, and every later capture of that board listened to a dead
line for two hours. The pin now travels in the request, so there is nothing to put back."""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import hitl_led_capture as hlc
import led_capture_core as core
import pytest

MAP = {
    "": {"channels": ["D6"], "protocol": "ws2812"},
    "c6-a": {"channels": ["D6"], "protocol": "ws2812"},
    "c6-b": {"channels": ["D7"], "protocol": "ws2812"},
}
# What each wire carries: channel 0 and channel 1 of the two boards.
WIRES = {"D6": 10, "D0": 11, "D7": 20, "D1": 21}


@pytest.fixture
def rig():
    """A rig that answers like the broker of hitl-reserve 9e533c3: `channels` in a request
    overrides the unit's mapped channel for that request; a dead line answers 500."""
    seen: list[dict] = []
    lock = threading.Lock()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            with lock:
                seen.append(req)
            status, body = 200, MAP
            if req["op"] == "capture":
                ch = (req.get("channels") or MAP.get(req["unit"], MAP[""])["channels"])[0]
                if ch in WIRES:
                    body = {"pixels": [{"r": WIRES[ch], "g": 0, "b": 0}]}
                else:
                    text = f"no data captured on {ch} (trigger {ch}=r never fired) after 20.2s"
                    status, body = 500, {"error": text}
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=srv.serve_forever)
    t.start()
    yield f"http://127.0.0.1:{srv.server_port}", seen
    srv.shutdown()
    t.join()
    srv.server_close()


def test_overlapping_two_channel_tests_each_read_their_own_pins(rig):
    url, seen = rig
    got: dict[str, list] = {"c6-a": [], "c6-b": []}

    def run(unit, ch1):
        for _ in range(10):
            got[unit].append(
                [hlc._capture_on_pin(url, unit, 0, p)[0][0] for p in (None, ch1, None)]
            )

    ts = [threading.Thread(target=run, args=a) for a in (("c6-a", "D0"), ("c6-b", "D1"))]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert got["c6-a"] == [[10, 11, 10]] * 10
    assert got["c6-b"] == [[20, 21, 20]] * 10
    # Nothing to put back: no request other than captures, whenever a test is killed.
    assert {r["op"] for r in seen} == {"capture"}


def test_a_dead_line_names_the_channel_and_who_chose_it(rig, monkeypatch):
    url, seen = rig
    with pytest.raises(RuntimeError) as e:
        hlc._capture_on_pin(url, "c6-a", 0, "D3")
    assert "no edge on D3, the channel this test asked for (the rig's map gives c6-a D6)" in str(
        e.value
    )
    assert [r["op"] for r in seen] == ["capture", "map.get"]  # asked once: a dead line is an answer
    monkeypatch.setitem(MAP, "c6-a", {"channels": ["D2"], "protocol": "ws2812"})
    with pytest.raises(RuntimeError) as e:
        hlc._capture_on_pin(url, "c6-a", 0, None)
    assert "no edge on D2, the channel the rig's map gives c6-a" in str(e.value)
    assert "never fired" in str(e.value)  # the rig's own words stay
    # A rig that can't say must not hide the failure itself.
    monkeypatch.setattr(hlc, "_channel_map", lambda server: 1 / 0)
    assert "unknown (ZeroDivisionError)" in hlc.listened(url, "c6-a")


def test_the_channel_comes_from_the_boards_entry_or_the_default():
    assert core.tap_of(MAP, "c6-b") == "D7"
    assert core.tap_of(MAP, "c6-new") == "D6"
    assert core.tap_of({"default": {"channels": ["D4"]}}, "x") == "D4"
    assert core.tap_of({}, "x") is None
    assert core.capture_request("c6-a", 5) == {"op": "capture", "unit": "c6-a", "samples": 5}


def test_only_the_mapping_tool_writes_the_map():
    # hitl_map_la is how a person records which wire a board is on.
    here = Path(core.__file__).resolve().parent
    drivers = sorted(here.glob("*.py"))
    assert {"hitl_led_timing.py", "hitl_fpga_ws281x.py"} <= {p.name for p in drivers}
    writers = {p.name for p in drivers if "map.set" in p.read_text()}
    assert writers == {"hitl_map_la.py"}, writers
