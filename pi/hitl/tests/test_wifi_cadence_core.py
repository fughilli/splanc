"""The Wi-Fi cadence gate's pure logic (harness/wifi_cadence_core.py): analyzer frame
intervals against the steady baseline, the firmware's [fx] ft= fields, and the verdict.
The FAIL fixture mirrors the first hitl-rig-2 measurement: a heavy effect's frames
stretched 184 -> 196 ms while PBKDF2 shared the CPU 1:1 with rendering."""

import wifi_cadence_core as core


def frames(periods_ms, start=3000.0, flags=None):
    """Synthetic analyzer frames, starting after the capture warm-up by default."""
    out, t = [], start
    out.append({"start_us": t * 1000, "leds": 250, "flags": []})
    for i, p in enumerate(periods_ms):
        t += p
        out.append({"start_us": t * 1000, "leds": 250, "flags": (flags or {}).get(i + 1, [])})
    return out


def fx_line(rmax, wmax, dt=13, rn=77):
    return (
        "[fx] t=1.00 frame=10 update=ok shade_cancelled=0/250\n"
        f"[ft] r{rn}:12000/13000/{rmax} w{rn}:12000/13000/{wmax} dt{dt} fps=80 sl=9-9\n"
    )


def test_ft_fields_parse():
    s = core.ft_samples(fx_line(13500, 13600))
    assert s[0]["rmax"] == 13500 and s[0]["wmax"] == 13600 and s[0]["dt"] == 13
    v = core.device_view(fx_line(13500, 13600) + fx_line(14000, 13900))
    assert v["render_max_us"] == 14000 and v["wire_max_us"] == 13900 and v["windows"] == 2


def test_capture_truncated_edges_are_not_damage():
    f = frames([13.0] * 10)
    f[0]["flags"] = ["truncated", "bad_bit"]
    f[-1]["flags"] = ["truncated"]
    assert core.damaged(f) == []
    f[5]["flags"] = ["runt", "intra_gap"]
    assert [x["start_us"] for x in core.damaged(f)] == [f[5]["start_us"]]
    # "short_gap_before" alone isn't damage unless the latch low was really too short.
    f[6]["flags"] = ["short_gap_before"]
    f[6]["gap_before_us"] = 690.0
    assert len(core.damaged(f)) == 1
    f[6]["gap_before_us"] = 120.0
    assert len(core.damaged(f)) == 2
    assert len(core.wire_periods(f)) == 8  # the two truncated edge frames dropped


def test_baseline_threshold_has_a_floor():
    b = core.baseline([13000.0] * 100)
    assert b["median_us"] == 13000 and b["threshold_us"] == core.ABS_FLOOR_US
    b = core.baseline([13000.0] * 98 + [19000.0, 7000.0])
    assert b["threshold_us"] == 1.5 * 6000
    # A slow effect: 2 % of its frame period.
    assert core.baseline([183000.0] * 50)["threshold_us"] == 0.04 * 183000


def test_capture_warmup_damage_is_reported_not_graded():
    f = frames([13.0] * 300, start=0.0)  # ~3.9 s from the capture start
    for i in range(1, 120):  # every frame of the first ~1.5 s
        f[i]["flags"] = ["partial_bits", "bad_bit"]
    f[200]["flags"] = ["runt"]  # and one at 2.6 s
    base = core.baseline(core.wire_periods(frames([13.0] * 50)))
    w = core.phase_wire(core.wire_periods(f), f, base)
    assert w["damaged"] == 1 and w["damaged_warmup"] == 119


def test_a_step_in_a_heavy_frame_cost_is_not_a_stall():
    # #786, train 1225-433 rejoin on rig-2: 181.9 ms frames stepping to 188.5 ms in
    # multi-second blocks (the shared air while associated), regular within each block.
    base = core.baseline(core.wire_periods(frames([181.9] * 100)))
    steps = frames([181.9] * 40 + [188.5] * 20 + [183.0] * 10 + [188.8] * 12 + [181.9] * 20)
    w = core.phase_wire(core.wire_periods(steps), steps, base)
    assert w["excursions"] == 0, w


def test_a_stall_is_flagged_against_its_neighbours():
    base = core.baseline(core.wire_periods(frames([181.9] * 100)))
    # One frame 8 ms long inside a step: under the drift limit, but a stall.
    one = frames([181.9] * 30 + [188.5] * 10 + [196.5] + [188.5] * 10 + [181.9] * 30)
    w = core.phase_wire(core.wire_periods(one), one, base)
    assert w["excursions"] == 1 and w["worst_excursion_us"] == 196500, w


def test_a_warmup_step_does_not_loosen_the_baseline():
    # The cache-lock prober's disturbed relocks at the start of a capture (195 ms frames):
    # against the steady median they made a 1.5 x 11 ms threshold (train 1225-433, attempt 2).
    b = core.baseline([195000.0] * 12 + [184000.0] * 110)
    assert b["threshold_us"] == 0.04 * 184000, b


def test_phase_flags_an_excursion():
    base = core.baseline(core.wire_periods(frames([184.0] * 60)))
    ok = core.phase_wire(core.wire_periods(frames([184.0] * 60)), frames([184.0] * 60), base)
    assert ok["excursions"] == 0 and ok["damaged"] == 0
    slow = frames([184.0] * 20 + [196.0] * 12 + [184.0] * 20)
    bad = core.phase_wire(core.wire_periods(slow), slow, base)
    assert bad["excursions"] == 12 and bad["worst_excursion_us"] == 196000


def test_grade_pass_fail_skip():
    base = core.baseline(core.wire_periods(frames([13.0] * 50)))
    good = {
        "wire": core.phase_wire(core.wire_periods(frames([13.0] * 50)), frames([13.0] * 50), base),
        "device": {"windows": 5, "render_excess_us": 0, "wire_excess_us": 0, "dt_max_ms": 13},
    }
    r = {"light": {"baseline": base, "scan": good, "rejoin": good}}
    assert core.grade(r, ("scan", "rejoin"))["verdict"] == "PASS"
    late = frames([13.0] * 20 + [16.5] * 5 + [13.0] * 20)  # 3.5 ms > the 3 ms floor
    r["light"]["rejoin"] = {
        "wire": core.phase_wire(core.wire_periods(late), late, base),
        "device": {},
    }
    g = core.grade(r, ("scan", "rejoin"))
    assert g["verdict"] == "FAIL" and "rejoin" in g["problems"][0]
    # No analyzer: the device view decides.
    r = {
        "light": {
            "scan": {
                "wire": {"frames": 0},
                "device": {
                    "windows": 5,
                    "render_excess_us": 6000,
                    "wire_excess_us": 0,
                    "dt_max_ms": 13,
                },
            }
        }
    }
    assert core.grade(r, ("scan",))["verdict"] == "FAIL"
    # Nothing measured: FAIL (D-648: never a SKIP).
    g = core.grade({"light": {}}, ("scan",))
    assert g["verdict"] == "FAIL" and g["problems"][0].startswith("no phase produced")
    # A time-base jump fails regardless of the cadence.
    r = {"heavy": {"scan": {"wire": good["wire"], "device": {"windows": 5, "dt_max_ms": 1500}}}}
    assert core.grade(r, ("scan",))["verdict"] == "FAIL"


def test_policy_round_trip_checks():
    ft = fx_line(13000, 13000)
    to_off = "[wifi] offline mode: Wi-Fi silent now (no scans, no TX)\n" + ft
    boot = (
        "rst:0x15\n[boot] reset_reason=USB (12)\n[wifi] offline mode: radio off (BLE + console)\n"
        + ft
    )
    back = (
        "[wifi] leaving offline mode: rejoining\n*** DHCP LEASE ACQUIRED — IP 10.42.0.9 ***\n" + ft
    )
    assert core.grade_policy(to_off, boot, back) == []
    # An offline boot that still started the radio, and no lease afterwards.
    bad_boot = boot.replace("offline mode: radio off", "x") + "[scan] err=0 found=3 AP(s)\n"
    p = core.grade_policy(to_off, bad_boot, ft)
    assert any("keep the radio off" in x for x in p) and any("vendor scan" in x for x in p)
    assert any("did not lease" in x for x in p)
    # The console drops lines under load (#786): a dropped banner is not a failure when
    # the other lines prove the same event.
    back_no_banner = "DHCP reply: type=5 yiaddr=10.42.0.52\n[dhcp] opts mask=255.255.255.0\n" + ft
    assert core.grade_policy(to_off, boot, back_no_banner) == []
    listen_only = "*** TCP LISTEN on 10.42.0.52:443 — heapless server ***\n" + ft
    assert core.grade_policy(to_off, boot, listen_only) == []
    boot_no_banner = (
        "rst:0x15\n[wifi] restored stored credentials (ssid=x) -> joining\n"
        "[wifi] policy offline (cap 60s, every 300s, decay 0h -> 900s)\n" + ft
    )
    assert core.grade_policy(to_off, boot_no_banner, back) == []
    # ...but the policy line alone does not hide a radio that ran.
    for radio in (
        "[scan] err=0 found=3 AP(s)\n",
        '[t=9] [scan] latched "x"\n',
        "DHCP DISCOVER sent (SW-enc 329 B)\n",
    ):
        p = core.grade_policy(to_off, boot_no_banner + radio, back)
        assert any("keep the radio off" in x for x in p), radio
    # A DISCOVER with no ACK is not a lease.
    p = core.grade_policy(to_off, boot, "DHCP DISCOVER sent (SW-enc 329 B)\n" + ft)
    assert any("did not lease" in x for x in p)
    # A reset while going offline is a failure (the reboot in the boot step is expected).
    assert any("reset" in x for x in core.grade_policy(to_off + "ESP-ROM:esp32c6\n", boot, back))


def test_short_capture_and_empty_baseline():
    # The analyzer's own verdict on a capture that overran (run 50623268839).
    la = {
        "capture": {
            "short_capture": True,
            "notes": ["received 9505280 of 294000000 samples: acquisition stopped early"],
        },
        "frames": [{"start_us": 68159.9}, {"start_us": 253715.6}],
    }
    assert "stopped early" in core.capture_short(la)
    assert core.capture_short({"capture": {"short_capture": False}}) is None
    assert core.capture_short(None) is None
    # Every frame inside the warm-up: no periods, no baseline, no StatisticsError.
    assert core.wire_periods(la["frames"]) == []
    assert core.baseline([]) is None


def _frames(gaps_us, start_us=3_000_000.0, flags=None):
    """Analyzer frames 4 ms apart from `start_us`, each with its low before it."""
    out = []
    for i, g in enumerate(gaps_us):
        out.append(
            {
                "index": i,
                "start_us": start_us + 4000.0 * i,
                "gap_before_us": g,
                "flags": list((flags or {}).get(i, [])),
            }
        )
    return out


def test_latch_report_counts_lows_under_the_latch():
    # Main at 512 LEDs: lows down to ~280-380 us after a late frame, none under 280.
    r = core.latch_report(_frames([None, 2100.0, 371.0, 2600.0, 282.0, 2000.0]))
    assert r["ok"] and r["under_latch"] == 0 and r["worst_gap_us"] == 282.0
    # A 100-LED strip without the latch tail: a low under 280 us fails, and it is damage.
    r = core.latch_report(_frames([None, 2100.0, 95.0, 2600.0]))
    assert not r["ok"] and r["under_latch"] == 1 and r["damaged"] == 1
    assert r["worst_gap_us"] == 95.0


def test_latch_report_skips_the_warm_up_and_cut_frames():
    # Inside the capture warm-up (WARMUP_US): an analyzer artifact, not graded.
    early = _frames([None, 50.0, 2000.0], start_us=0.0)
    assert core.latch_report(early + _frames([2000.0, 2000.0], start_us=3e6))["under_latch"] == 0
    # The capture window cuts the last frame ("truncated"): not damage.
    r = core.latch_report(_frames([None, 2000.0, 2000.0], flags={2: ["truncated"]}))
    assert r["ok"] and r["frames"] == 2
    # No frames (no strip on the wire, a dead tap): not a pass.
    assert not core.latch_report([])["ok"]


def test_parse_led_runs():
    assert core.parse_led_runs("250", 0) == [(250, 0)]
    assert core.parse_led_runs("250", 100) == [(250, 100)]
    assert core.parse_led_runs("1,30,100,60x2", 0) == [(1, 0), (30, 0), (100, 0), (120, 60)]
    try:
        core.parse_led_runs("60x3", 0)
        raise AssertionError("x3 accepted")
    except ValueError:
        pass
