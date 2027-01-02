"""Unit tests for mesh_invite_core (docs/design/mesh-discovery-invite.md §13)."""

import asyncio
import base64

from mesh_invite_core import (
    VIA_BLE,
    ble_drops,
    ble_links,
    ble_stats,
    camp_channel,
    camp_home,
    drops_delta,
    forge_parts,
    inv_stats,
    invitable,
    joined_ap,
    listed,
    mesh_info,
    near_rtts,
    nearby_entry,
    put_back,
    rtt_summary,
    signflip_p,
    split_windows,
    stat_delta,
    t3_v2,
    touch_phase,
    touch_problems,
    uplink_writes,
    verdict,
    verdict_ble,
    verdict_camp,
    verdict_short,
)

INV = (
    "12345 [inv] window_ms={w} held=0 heard=3 not_mine=1 stale=0 foreign={f} held_n={h} "
    "confirmed=0 bad_sig=0 accepted={a} carried=1 delivered={d}"
)
INFO = "999 [mesh] info id=3170 phase=member mesh_id=5e1f00d1 ch=11 rule_ch=11 moves=0 pwr=20"


def test_lines():
    before = inv_stats(["x", INV.format(w=1000, f=0, h=0, a=0, d=0)])
    after = inv_stats([INV.format(w=900, f=1, h=0, a=1, d=2), "noise"])
    assert after["window_ms"] == 900 and stat_delta(before, after, "accepted") == 1
    assert stat_delta(before, after, "delivered") == 2 and stat_delta({}, {}, "held_n") == 0
    i = mesh_info(["noise", INFO])
    assert (i["id"], i["mesh_id"], i["phase"]) == (0x3170, 0x5E1F00D1, "member")
    assert inv_stats([]) == {} and mesh_info([]) == {}


def test_nearby_entry():
    kh = base64.b64encode(bytes([0xAB] * 8)).decode()
    s = {
        "nearby": [
            {
                "node": 0x2222,
                "keyHash": kh,
                "nonce": 7,
                "heardBy": 0x3A41,
                "via": 1,
                "invitable": True,
            }
        ]
    }
    e = nearby_entry(s, 0x2222)
    assert e and e["key_hash"] == "ab" * 8 and e["heard_by"] == 0x3A41 and invitable(e)
    assert nearby_entry(s, 0x1111) is None and not invitable(None)
    assert not invitable(nearby_entry({"nearby": [{"node": 5}]}, 5))


def _phases(**over):
    p = {
        "form": {"formed": True},
        "nearby": {"listed": True, "invitable": True},
        "invite": {
            "stale_error": "MESH_ADMIN_STALE_NONCE",
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "c_mesh_id": 5,
            "mesh_id": 5,
            "accepted": 1,
            "delivered": 2,
        },
        "control": {"sent": 8, "ok": 8},
        "foreign": {"foreign": 1, "stayed": True},
        "held": {"held": 1, "joined_unconfirmed": False, "joined_confirmed": True},
        "t3": _t3([[10.0] * 100] * 30, [[10.0] * 99 + [18.0]] * 30),
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def _t3(quiet: list[list[float]], busy: list[list[float]]) -> dict:
    v2 = t3_v2(quiet, busy)
    v2.update({"pings_sent": 6000, "rig_samples": 6000, "rto": 0})
    return {
        "v2": v2,
        "quiet": rtt_summary([x for w in quiet for x in w], 0, 0),
        "busy": rtt_summary([x for w in busy for x in w], 0, 0),
    }


def _jitter(i: int, n: int = 100, base: float = 10.0) -> list[float]:
    """A window of quiet-looking RTTs: base +- a few ms, deterministic."""
    return [base + ((i * 7 + k * 13) % 9) * 0.5 for k in range(n)]


def test_verdict():
    ok, why = verdict(_phases(), {"a": []}, {})
    assert ok, why
    ok, why = verdict(_phases(foreign={"stayed": False}), {}, {})
    assert not ok and any("foreign" in w for w in why)
    ok, why = verdict(_phases(held={"joined_unconfirmed": True}), {"c": ["boot"]}, {"x": "E"})
    assert not ok and len(why) == 3
    ok, why = verdict(_phases(t3={"v2": {}}), {}, {})
    assert not ok and "T3 measured nothing" in why
    s = rtt_summary([], 3, 0)
    assert s["p50_ms"] is None and s["drops"] == 3


def test_t3_v2_null_passes():
    q = [_jitter(i) for i in range(30)]
    b = [_jitter(i + 100) for i in range(30)]
    g = t3_v2(q, b)
    assert g["fail"] is None and g["pairs"] == 30, g
    # One AP hiccup (a burst of late pings) in one busy window is one pair: no late fail.
    b2 = [list(w) for w in b]
    b2[7][:6] = [300.0, 250.0, 200.0, 150.0, 100.0, 50.0]
    assert t3_v2(q, b2)["fail"] is None


def test_t3_v2_late_shift_stall():
    q = [_jitter(i) for i in range(30)]
    # More late pings in most busy windows: late.
    late = [_jitter(i + 100)[:-2] + [45.0, 45.0] for i in range(30)]
    assert t3_v2(q, late)["fail"] == "late"
    # Every busy window 3.5 ms slower: shift.
    shift = [[x + 3.5 for x in _jitter(i + 100)] for i in range(30)]
    g = t3_v2(q, shift)
    assert g["fail"] == "shift" and g["shift_ms"] > 1.5
    # A 300 ms stall in 4 busy windows, none in quiet: stall (not enough pairs for late).
    st = [_jitter(i + 100) for i in range(30)]
    for i in (3, 11, 19, 27):
        st[i][50] = 400.0
    assert t3_v2(q, st)["fail"] == "stall"
    # The same stalls in 3 quiet windows too: busy 4 < quiet 3 + 3, no stall fail.
    q2 = [list(w) for w in q]
    for i in (1, 9, 17):
        q2[i][20] = 400.0
    assert t3_v2(q2, st)["fail"] is None
    ok, why = verdict(_phases(t3=_t3(q, shift)), {}, {})
    assert not ok and any(w.startswith("T3 shift") for w in why)


def test_signflip_p():
    assert signflip_p([0, 0, -1]) == 1.0
    assert signflip_p([1]) == 0.5
    assert signflip_p([1] * 10) == 1 / 1024


def test_split_windows_and_uplink_exclusion():
    # 2 windows of 3 pings (quiet, busy); ping 1 timed out (no sample); ping 4 lies 0.1 s
    # from a 25 ms uplink write and is left out; a 10 ms write excludes nothing.
    writes = uplink_writes(
        [
            (4_100_000, "[loop] slow ws 30 ms: in 9 B dispatch 1, reply 600 B write 25 prio 9"),
            (1_000_000, "[loop] slow ws 12 ms: in 9 B dispatch 1, reply 60 B write 10 prio 9"),
        ]
    )
    assert writes == [4_100_000]
    samples = [10.0, 11.0, 12.0, 13.0, 14.0]
    at = [0, 2_000_000, 3_000_000, 4_000_000, 5_000_000]
    idx = [0, 2, 3, 4, 5]
    q, b, left = split_windows(samples, at, idx, [("quiet", 3), ("busy", 3)], writes)
    assert q == [[10.0, 11.0]] and b == [[12.0, 14.0]] and left == 1


def _ble_phases(**over) -> dict:
    p = {
        "form": {"formed": True},
        "nearby": {
            "listed": True,
            "entry": {"key_hash": "ab" * 8, "nonce": 5, "via": VIA_BLE, "heard_by": 0x0B0B},
        },
        "invite": {
            "stale_error": "MESH_ADMIN_STALE_NONCE",
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "mesh_id": 7,
            "c_mesh_id": 7,
            "delivered_by": {"a": 0, "b": 1},
            "heard_by": "0b0b",
            "b_id": "0b0b",
            "a_id": "0a0a",
        },
        "control": {"sent": 8, "ok": 8},
        "topology": {"c_ble_links": [0x0B0B]},
        "effect": {
            "c_applied_s": 1.4,
            "ctl_sent": 8,
            "ctl_ok": 8,
            "drops": {"b": (0, 0, 2), "c": (0, 0, 0)},
        },
        "time": {"agree": {"beacons": 40, "c": {"p95_abs_us": 900}}},
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_verdict_ble():
    ok, why = verdict_ble(_ble_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    # Listed over Wi-Fi: not the BLE leg.
    e = dict(_ble_phases()["nearby"]["entry"], via=1)
    ok, why = verdict_ble(_ble_phases(nearby={"entry": e}), {}, {})
    assert not ok and any("T1" in w for w in why)
    # The gateway delivered it, b did not (T6).
    ok, why = verdict_ble(_ble_phases(invite={"delivered_by": {"a": 1, "b": 0}}), {}, {})
    assert not ok and sum("T6" in w for w in why) == 2
    # The gateway took an invite with an old nonce (the lamp would drop it without a word).
    ok, why = verdict_ble(_ble_phases(invite={"stale_error": "MESH_ADMIN_OK"}), {}, {})
    assert not ok and any("old nonce" in w for w in why)
    # The gateway lists c (it hears c's beacon itself): fine; a stranger listing it is not.
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0a0a"}), {}, {})
    assert ok, why
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0c0c"}), {}, {})
    assert not ok and "T6" in why[0]
    # T4: one control lost; T5: the BLE member drifts past 5 ms.
    ok, why = verdict_ble(_ble_phases(control={"ok": 7}), {}, {})
    assert not ok and "T4" in why[0]
    ok, why = verdict_ble(
        _ble_phases(time={"agree": {"beacons": 40, "c": {"p95_abs_us": 9000}}}), {}, {}
    )
    assert not ok and "T5" in why[0]
    ok, why = verdict_ble(_ble_phases(time={"agree": {}}), {}, {})
    assert not ok and "T5" in why[0]
    # A c that camps left the AP: no beacons to compare, but it must be on b's mesh time.
    synced = {"time": {"st": "synced"}, "peers": [{"st": "synced"}]}
    camped = {"agree": {"beacons": 0}, "c_camps": True}
    ok, why = verdict_ble(_ble_phases(time={**camped, "c_time": synced}), {}, {})
    assert ok, why
    for bad in ({}, {**synced, "peers": []}, {**synced, "time": {"st": "forming"}}):
        ok, why = verdict_ble(_ble_phases(time={**camped, "c_time": bad}), {}, {})
        assert not ok and "T5" in why[0], bad
    # Beacons there: measured, camped or not.
    far = {"beacons": 40, "c": {"p95_abs_us": 9000}}
    ok, why = verdict_ble(
        _ble_phases(time={"agree": far, "c_camps": True, "c_time": synced}), {}, {}
    )
    assert not ok and "5000" in why[0]
    # The effect: too slow, never applied, a control lost, a control frame dropped.
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": 2.6}), {}, {})
    assert not ok and "2.6 s" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": None}), {}, {})
    assert not ok and "never applied" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"ctl_ok": 7}), {}, {})
    assert not ok and "7/8" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 1, 0), "c": (0, 0, 0)}}), {}, {})
    assert not ok and "b dropped" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 0, 0), "c": None}}), {}, {})
    assert not ok and "from c" in why[0]


def test_verdict_short():
    """The links as shipped: short, and none between the test's lamps after the invite."""
    key = {"via": VIA_BLE, "key_hash": b"k" * 16, "nonce": 7, "node": 3}
    assert invitable(key)
    span = {"peer": "c0:00", "up": 10.0, "down": 14.0}
    foreign = {"peer": "f0:00", "up": 70.0, "down": 74.2}
    touch = {
        "air_off": True,
        "links": [{"peer": "b0:00", "up": 100.0, "down": 104.0}],
        "held": 1,
        "air_at_held": 0,
        "ble_taken": 2,
        "joined_untouched": False,
        "joined": True,
    }

    def phases(spans=(span,), later=(), **invite):
        return {
            "form": {"formed": True},
            "nearby": {"entry": key},
            "invite": {
                "error": "MESH_ADMIN_OK",
                "joined": True,
                "c_mesh_id": 5,
                "mesh_id": 5,
                **invite,
            },
            "short": {
                "links": {"b": list(spans), "c": []},
                "later": {"b": list(later), "c": []},
                "own": ["a0:00", "b0:00", "c0:00"],
                "now": {"b": 90.0, "c": 90.0},
            },
            "control": {"sent": 8, "ok": 8},
            "touch": dict(touch),
        }

    assert verdict_short(phases(), {}, {}) == (True, [])
    # A lamp of another test started nearby: a look at it, over or still going, is normal.
    assert verdict_short(phases(spans=(span, foreign), later=["f0:00"]), {}, {}) == (True, [])
    just_up = {**foreign, "up": 88.0, "down": None}
    assert verdict_short(phases(spans=(span, just_up), later=["f0:00"]), {}, {})[0]
    unknown = phases()
    del unknown["short"]["own"]
    for bad in (
        unknown,
        phases(spans=()),
        phases(spans=(foreign,)),  # no proof that the invite went over Bluetooth
        phases(spans=(span, {**foreign, "down": 93.0})),
        phases(spans=(span, {**foreign, "up": 60.0, "down": None})),
        phases(spans=({**span, "down": None},)),
        phases(spans=({**span, "down": 40.0},)),
        phases(later=["c0:00"]),
        phases(later=["f0:00", "c0:00"]),
        phases(joined=False),
        {**phases(), "touch": {}},
        {**phases(), "touch": {**touch, "air_off": False}},
        {**phases(), "touch": {**touch, "links": []}},
        {**phases(), "touch": {**touch, "links": [foreign]}},
        {**phases(), "touch": {**touch, "air_at_held": 1}},
        {**phases(), "touch": {**touch, "ble_taken": 0}},
        {**phases(), "touch": {**touch, "held": 0}},
        {**phases(), "touch": {**touch, "joined_untouched": True}},
        {**phases(), "touch": {**touch, "joined": False}},
    ):
        assert not verdict_short(bad, {}, {})[0]


class Clock:
    """Logical time: only sleep() moves it."""

    t = 0.0

    def now(self) -> float:
        return self.t

    async def sleep(self, s: float) -> None:
        self.t += s


class Gateway:
    """The gateway's Nearby list: filled for 60 s after an ask, the lamp heard `via`."""

    def __init__(self, clock: Clock, via: int = 1, heard_from: float = 0.0):
        self.clock, self.via, self.heard_from = clock, via, heard_from
        self.until, self.asks = 0.0, 0

    async def watch(self) -> None:
        self.asks += 1
        self.until = self.clock.t + 60.0

    async def state(self) -> dict:
        self.clock.t += 0.07  # the answer takes a while: the 30th look comes after 60 s
        if self.clock.t >= self.until or self.clock.t < self.heard_from:
            return {}
        key = base64.b64encode(b"k" * 8).decode()
        return {"nearby": [{"node": 3, "keyHash": key, "nonce": 7, "via": self.via}]}


def test_listed_keeps_the_list_open():
    def ask(gw: Gateway, **kw):
        return asyncio.run(
            listed(gw.state, gw.watch, 3, 60.0, now=gw.clock.now, sleep=gw.clock.sleep, **kw)
        )

    e, secs, _ = ask(Gateway(Clock()))
    assert invitable(e) and secs == 0.1
    gw = Gateway(Clock(), heard_from=50.0)
    e, secs, _ = ask(gw)
    assert invitable(e) and secs is not None and 50 < secs < 53 and gw.asks == 2
    # Heard, but not the way asked for: its entry, and no time.
    e, secs, _ = ask(Gateway(Clock()), via=VIA_BLE)
    assert invitable(e) and e["via"] == 1 and secs is None
    e, secs, _ = ask(Gateway(Clock(), heard_from=1e9))
    assert not invitable(e) and secs is None


class Lamp:
    """A lamp that left its mesh, as the firmware does it: the mesh is off, `AIR off` is refused
    until it is on again, and a new mesh starts with the air on."""

    join_timeout = 30.0

    def __init__(self, clock: Clock, fault: str = ""):
        self.clock, self.fault, self.on, self.air = clock, fault, True, 1
        self.held = self.taken = 0
        self.touched = self.joined = False
        self.last_hello = -1e9
        self.ups: list[dict] = []
        self.refused = 0

    def leave(self) -> None:
        self.on = False

    def _air(self, v: int) -> bool:
        if not self.on:
            self.refused += 1
            return False
        self.air = v
        return True

    def bluetooth_only(self) -> bool:
        if self.fault != "mesh stays off":
            self.on, self.air, self.last_hello = True, 1, self.clock.t  # one hello gets out
        ok = self._air(0)
        self.on = True  # DISCOVER on
        return ok

    def close_window(self) -> None:
        pass

    async def invite(self, p: dict) -> None:
        if self.fault == "never invited":
            return
        if self.air or self.clock.t - self.last_hello < 15.0:
            self.held = 1 if self.air else 0
            return
        peer = "f0:00" if self.fault == "a foreign link" else "b0:00"
        self.ups.append({"peer": peer, "up": self.clock.t, "down": self.clock.t + 5.0})
        self.held, self.taken = 1, 2
        self.joined = self.fault == "joins at once"

    def look(self) -> dict:
        self.clock.t += 0.3
        if self.fault == "joins untouched" and self.held and self.air:
            self.joined = True
        return {"held": self.held, "member": self.joined, "air": self.air, "ble_taken": self.taken}

    def links(self) -> list[dict]:
        return self.ups

    def air_on(self) -> None:
        self.air = 1

    def confirm(self) -> None:
        self.touched = True
        self.joined = self.joined or (bool(self.held) and self.fault != "never joins")


def test_touch_phase():
    def run(fault: str = "") -> tuple[Lamp, list[str]]:
        clock, p = Clock(), {}
        lamp = Lamp(clock, fault)
        asyncio.run(touch_phase(p, lamp, now=clock.now, sleep=clock.sleep))
        return lamp, touch_problems(p, {"a0:00", "b0:00", "c0:00"})

    lamp, why = run()
    assert why == [] and lamp.touched and lamp.refused == 0
    lamp, why = run("mesh stays off")  # `MESH AIR off` refused: the invite comes over Wi-Fi
    assert lamp.refused == 1 and lamp.held and len(why) == 3, why
    for fault, want in (
        ("never invited", 3),
        ("a foreign link", 1),
        ("joins at once", 1),
        ("joins untouched", 1),
        ("never joins", 1),
    ):
        assert len(run(fault)[1]) == want, (fault, run(fault)[1])


def test_ble_stats():
    line = "[ble] on=1 air=0 orphan=0 link=None pending=0 rx=3 taken=2 no_link=0"
    assert ble_stats(["x", line])["air"] == 0 and ble_stats([line])["taken"] == 2
    assert ble_stats([]) == {}


def test_ble_drops():
    line = "[ble] on=1 air=0 tx=40 tx_err=0 dropped=3 drops=0/1/2 once=5 connects=1"
    assert ble_drops(line) == (0, 1, 2) and ble_drops("[ble] on=1") is None
    later = line.replace("drops=0/1/2", "drops=0/1/7")
    assert drops_delta(line, later) == (0, 0, 5) and drops_delta("", later) is None


def test_ble_links():
    s = {
        "members": [
            {"node": 1, "neighbours": [{"node": 2, "ble": False}]},
            {"node": 2, "neighbours": [{"node": 3, "ble": True}, {"node": 1}]},
            {"node": 3, "neighbours": [{"node": 2, "ble": True}]},
        ]
    }
    assert ble_links(s, 3) == [2] and ble_links(s, 1) == [] and ble_links({}, 3) == []


def test_forge_parts_fit_the_console_line():
    frame = "ab" * 154
    lines = forge_parts(frame)
    assert all(len(x) <= 127 for x in lines), [len(x) for x in lines]
    assert lines[-1].startswith("MESH FORGE INV ") and all(
        x.startswith("MESH FORGE INV+ ") for x in lines[:-1]
    )
    assert "".join(x.split(" ")[-1] for x in lines) == frame
    assert forge_parts("ab" * 10) == ["MESH FORGE INV " + "ab" * 10]


def test_near_rtts():
    # Pings (u, 40 B) every 50 ms answered by pongs (d, 58 B) 12 ms later; a push (d, 200 B)
    # and a websockets keepalive (u, 23 B) in between are not pings or pongs; the last ping's
    # pong never came (a drop).
    recs = []
    for i in range(5):
        t = 1_000_000 + i * 50_000
        recs.append((t, "u", 40))
        if i < 4:
            recs.append((t + 12_000 + i * 1000, "d", 58))
        if i == 1:
            recs += [(t + 3_000, "d", 200), (t + 20_000, "u", 23)]
    recs.sort()
    r = near_rtts(recs)
    assert r["samples_ms"] == [12.0, 13.0, 14.0, 15.0] and r["unpaired"] == 1
    assert r["idx"] == [0, 1, 2, 3]
    assert (r["up_len"], r["down_len"]) == (40, 58)
    # A pong that arrives after the next ping belongs to no ping (the harness waited no
    # longer): unpaired, not a late sample.
    r = near_rtts([(0, "u", 40), (60_000, "u", 40), (70_000, "d", 58)])
    assert r["samples_ms"] == [10.0] and r["unpaired"] == 1


def test_verdict_rig_stamps():
    # The gate compares the rig-timed windows; a rig count short of the pings the runner got
    # answers to means the stamps are not the same pings.
    t = _phases()["t3"]
    t["v2"] = {**t["v2"], "rig_samples": 5990}
    ok, why = verdict(_phases(t3=t), {}, {})
    assert not ok and any("rig stamps" in w for w in why)


def _camp_phases(**over) -> dict:
    ctl = {"sent": 8, "ok": 8}
    p = {
        "form": {"formed": True},
        "invite": {"joined": True},
        "camp": {
            "camp_lines": [
                "[wifi] mesh-only: camping on ch 1, left the AP (no AP; credentials kept)"
            ],
            "camp_ch": 1,
            "mesh_ch": 1,
            "joins_after": [],
        },
        "control": dict(ctl),
        "reboot": {"rebooted": True, "back_member": True, "joins_after": []},
        "control_reboot": dict(ctl),
        "sweep": {"found_ch": 1, "mesh_ch": 1, "joins_after": []},
        "control_sweep": dict(ctl),
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_camp_lines():
    assert camp_channel(["x", "[mesh] camp: on ch 6 (mesh-only: no AP)"]) == 6
    assert camp_channel(["[wifi] mesh-only: camping on ch 11 (no AP; credentials kept)"]) == 11
    assert camp_channel(["[mesh] camp: off"]) is None
    assert camp_home("[mesh] camp: home ch 1 (found by sweep; sweeps=1 found=1 followed=0)") == 1
    assert camp_home(None) is None
    assert joined_ap("[t=1234] auth ok -> assoc")
    assert joined_ap("DHCP LEASE ACQUIRED  IP 10.0.0.5")
    assert not joined_ap("[mesh] camp: on ch 1 (mesh-only: no AP)")


def test_verdict_camp():
    ok, why = verdict_camp(_camp_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    ok, why = verdict_camp(_camp_phases(camp={"joins_after": ["auth ok -> assoc"]}), {}, {})
    assert not ok and "joined the AP" in why[0]
    ok, why = verdict_camp(_camp_phases(camp={"camp_ch": 6}), {}, {})
    assert not ok and "camped on ch 6" in why[0]
    ok, why = verdict_camp(_camp_phases(reboot={"back_member": False}), {}, {})
    assert not ok and "after a reboot" in why[0]
    ok, why = verdict_camp(_camp_phases(control_sweep={"ok": 7}), {}, {})
    assert not ok and "control_sweep" in why[0]
    ok, why = verdict_camp(_camp_phases(sweep={"found_ch": None}), {}, {})
    assert not ok and "sweep" in why[0]


def test_put_back_goes_on_after_a_refused_command():
    """A try that broke off with the mesh off (`MESH AIR on` refused), or the radio still cut."""

    def refusing(*refused):
        took = []

        def cmd(line, want, secs):
            if line in refused:
                raise TimeoutError(line)
            took.append(line)

        return cmd, took

    cmd, took = refusing()
    assert put_back(cmd) == []
    assert took == ["MESH AIR on", "MESH IP on", "MESH SCAN auto", "MESH LEAVE"]
    cmd, took = refusing("MESH AIR on", "MESH SCAN auto")
    assert len(put_back(cmd)) == 2
    assert took == ["MESH IP on", "MESH LEAVE"]
