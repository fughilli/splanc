"""The mesh M3 smoke test's console parsing and verdict (mesh_smoke_core): the lines below
are the formats mesh_glue.h / mesh_ffi.rs / main.cpp print."""

import re
from pathlib import Path

import mesh_smoke_core
from mesh_smoke_core import (
    DELIVERY_MIN,
    Delivery,
    Results,
    formed,
    is_reset,
    kv_line,
    lease_ip,
    neighbours,
    paths,
    render,
    rx_counters,
    stats_complete,
    verdict,
)

NB = [
    "[mesh] nb id=1130 mac=98:88:e0:71:11:30 rssi=-20 rssi_avg=-21 age_ms=120 first_ms=900 rx=40 "
    "tx_ok=12 tx_fail=0 retries=1 ch=1 advert=1 advert_age_ms=400 adv_ch=1",
    "[mesh] nb id=1f48 mac=98:88:e0:71:1f:48 rssi=-9 rssi_avg=-10 age_ms=80 first_ms=950 rx=38 "
    "tx_ok=11 tx_fail=0 retries=0 ch=1 advert=0 advert_age_ms=-1 adv_ch=0",
    "[mesh] nbend",
]


def test_neighbours_and_formation():
    nb = neighbours(NB)
    assert set(nb) == {"1130", "1f48"}
    assert nb["1130"].present() and not nb["1f48"].present()
    assert formed(nb, ["1130"]) and not formed(nb, ["1130", "1f48"])
    assert nb["1130"].rssi == -20 and nb["1130"].tx_ok == 12


def test_testrx_and_kv():
    lines = [
        "[mesh] testrx from=3170 tag=11 port=18 uniq=200 dups=0 max_seq=199 sent_here=0",
        "[mesh] testrx from=1130 tag=12 port=17 uniq=198 dups=2 max_seq=199 sent_here=0",
        "[mesh] testrxend",
        "[mesh] env sealed=10 opened=7 bad_mic=3 dup=4 mesh_acked=2",
    ]
    t = rx_counters(lines)
    assert t[("3170", 11)]["uniq"] == 200 and t[("1130", 12)]["dups"] == 2
    assert kv_line(lines, "env")["bad_mic"] == "3"


def test_render_drops_the_first_window():
    ft = [
        f"[ft] r60:15000/{16000 + i}/18000 w60:15000/16000/17000 dt20 fps={f} sl=1-3"
        for i, f in enumerate([30, 60, 59, 61])
    ]
    r = render(ft)
    assert r["windows"] == 3 and r["fps_median"] == 60 and r["fps_min"] == 59
    assert render([])["windows"] == 0


def test_lease_and_reset_lines():
    assert (
        lease_ip("[t=900] *** DHCP LEASE ACQUIRED — IP 10.42.0.17 over heapless WiFi ***")
        == "10.42.0.17"
    )
    assert (
        lease_ip(
            "[t=1] [wire] PROV received (ssid=x) — already joined, link kept; PROV re-received at IP 10.42.0.9"
        )
        == "10.42.0.9"
    )
    assert lease_ip("954537867541 DHCP reply: type=5 yiaddr=10.42.0.52") == "10.42.0.52"
    assert lease_ip("DHCP reply: type=2 yiaddr=10.42.0.52") is None  # an OFFER, not a lease
    assert lease_ip("[mesh] ok on") is None
    assert is_reset("ESP-ROM:esp32c6-20220919") and is_reset("rst:0x15 (USB_UART_HPSYS)")
    assert not is_reset("[mesh] info id=3170")


def _passing() -> Results:
    r = Results()
    r.formation_s = {"a": 7.1, "b": 6.9, "c": 7.4}
    r.deliveries = {"bcast.a": Delivery("bcast.a", 200, {"b": 200, "c": 199})}
    r.gated = ["bcast.a"]
    r.replay = {
        "replayed": 20,
        "rejected": {"b": 20, "c": 17},
        "opened": {"b": 0, "c": 0},
        "extra_rx": 0,
    }
    r.wrong_key = {"bad_mic_delta": {"a": 5, "b": 6}, "leaked": 0, "joined": False}
    r.rejoin = {"back_s": 12.0, "after": 1.0}
    r.render_off = {"a": {"windows": 10, "fps_median": 60}}
    r.render_on = {"a": {"windows": 10, "fps_median": 59}}
    r.resets = {"a": []}
    return r


def test_verdict_passes_and_names_each_failure():
    ok, why = verdict(_passing())
    assert ok, why
    assert _passing().deliveries["bcast.a"].ratio() == 199 / 200 >= DELIVERY_MIN
    r = _passing()
    r.formation_s["c"] = None
    r.deliveries["bcast.a"].got["c"] = 150
    r.replay["extra_rx"] = 3
    r.wrong_key["leaked"] = 1
    r.rejoin = {}
    r.render_on["a"]["fps_median"] = 40
    r.resets["a"] = ["rst:0x15"]
    ok, why = verdict(r)
    assert not ok
    text = " | ".join(why)
    for word in (
        "not formed",
        "delivery 0.750",
        "replay",
        "wrong key",
        "rejoin: not run",
        "render 40",
        "reset",
    ):
        assert word in text, (word, text)


def test_replay_verdict_counts_copies_of_one_frame():
    def why(**kw):
        r = _passing()
        r.replay.update(kw)
        ok, w = verdict(r)
        assert ok == (not w)
        return " | ".join(w)

    assert why() == ""
    # Ten copies must arrive and be rejected at every receiver, however many were lost on air.
    assert why(rejected={"b": 10, "c": 10}) == ""
    assert why(replayed=60, rejected={"b": 55, "c": 10}) == ""
    assert "need >= 10 of 20" in why(rejected={"b": 20, "c": 9})
    # One copy let through at the replay table fails, whatever the mesh dropped above it.
    assert "OPENED" in why(opened={"b": 0, "c": 1})
    assert "delivered" in why(extra_rx=1)
    # Nothing measured is not a pass.
    assert "OPENED" in why(opened={}) and "need >=" in why(rejected={})
    assert "OPENED" in why(opened={"b": 0, "c": -1})


def test_stats_reply_needs_every_counter_line():
    # rig-2 c6-71226c, #895's mesh_smoke attempt 2: the console dropped the `env` line while
    # `statsend` arrived; read as zeros, the replay check's dup delta came out at -4125.
    link = (
        "307174 [mesh] link queued=3088 full=23 bcast=1295 ucast_ok=3391 ucast_fail=195 "
        "attempts=7453 retries=2572"
    )
    env = "307174 [mesh] env sealed=2612 opened=5662 bad_mic=0 dup=4083 too_old=0"
    meshst = "307174 [mesh] meshst originated=670 delivered=1328 relayed=1100 duplicates=1413"
    end = "307174 [mesh] statsend"
    assert stats_complete([link, env, meshst, end])
    assert stats_complete([link, env, meshst])  # end marker lost: the counters still count
    assert not stats_complete([link, meshst, end])
    assert not stats_complete([env, meshst, end])
    assert not stats_complete([link, env, end])


def test_paths_of_a_lamp():
    """Each of the two paths by itself; a lost line is no answer, not "on"."""
    ip = "[mesh] ip on={} peers=0 rx=0 taken=0 off=0 not_splanc=0"
    ble = "[ble] on=1 air={} orphan=0 link=None pending=0 rx=0"
    assert paths([ip.format(1), ble.format(1)]) == {"air": True, "ip": True}
    assert paths([ip.format(1), ble.format(0)]) == {"air": False, "ip": True}
    assert paths([ip.format(0), ble.format(1)]) == {"air": True, "ip": False}
    assert paths(["[mesh] ok ip=on", ble.format(1)]) == {"air": True, "ip": None}


# Mesh tests that don't set the start condition themselves, and why.
NO_PATHS_ON = {
    "hitl_bridge_app_e2e.py": "the app itself sets up the mesh",
    "hitl_mesh_app_e2e.py": "the app itself sets up the mesh",
    "hitl_mesh_driver_ram.py": "one lamp, memory only: no other lamp has to hear it",
    "hitl_mesh_reform_heap.py": "one lamp, memory only: no other lamp has to hear it",
}


def test_every_mesh_test_starts_on_the_air():
    """A test that opens a lamp's mesh console sets "on the air, IP path on" and reads it back
    (MeshDut.paths_on), itself or in the setup it takes from another test."""
    own = re.compile(r"= (?:Time|Mesh|Range)Dut\(")
    shared = re.compile(r"\b(?:paths_on|setup_pair|_bring_up)\(")
    seen, without = set(), set()
    for p in Path(mesh_smoke_core.__file__).parent.glob("hitl_*.py"):
        text = p.read_text()
        if own.search(text):
            seen.add(p.name)
            if not shared.search(text):
                without.add(p.name)
    assert len(seen) >= 15, seen
    assert without == set(NO_PATHS_ON)


# Mesh tests that don't take their lamps out of other meshes first, and why.
NOT_ALONE = {
    "hitl_mesh_driver_ram.py": "measures the memory of a lamp as shipped: one that listens",
    "hitl_mesh_reform_heap.py": "about the listening itself",
}


def test_every_mesh_test_starts_alone():
    """A test that opens a lamp's mesh console first takes the lamp out of any mesh and stops
    its listening (Dut.alone): left alone, a bench lamp joins whatever open mesh is near."""
    own = re.compile(r"= (?:Time|Mesh|Range)Dut\(")
    shared = re.compile(r"\b(?:alone|setup_pair|_bring_up)\(")
    without = set()
    for p in Path(mesh_smoke_core.__file__).parent.glob("hitl_*.py"):
        text = p.read_text()
        if own.search(text) and not shared.search(text):
            without.add(p.name)
    assert without == set(NOT_ALONE)
