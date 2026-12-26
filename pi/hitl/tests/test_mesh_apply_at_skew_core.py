"""mesh_apply_at_skew's analysis (mesh_apply_at_skew_core): AP-beacon reference, agreement,
apply-skew rounds and the verdict, on the line formats mesh_ffi.rs and main.cpp print."""

from mesh_apply_at_skew_core import (
    agreement,
    ap_pairs,
    applies,
    oracle_rms_us,
    parse_log,
    rounds,
    skew_summary,
    synced_at,
    to_ap_time,
    verdict,
)


def _log(
    clock_off: int, mesh_delta: int, ppm: float, applies_at: list[tuple[int, int]]
) -> list[str]:
    """A member whose clock is AP time * (1 + ppm) + clock_off and whose mesh time is AP time
    + 1000 s + mesh_delta; it logs one AP beacon per second and apply lines at the given AP
    times (with grid index k)."""
    out = ["#> MESH ON"]
    for s in range(1, 21):
        tsf = s * 1_000_000 + 2_400
        rx = int(tsf * (1 + ppm / 1e6)) + clock_off
        mesh = tsf + 1_000_000_000 + mesh_delta
        out.append(
            f"{1_000 + s * 1_000_000} [mt] ap tsf={tsf} rx={rx} hw=1 mesh={mesh} st=synced lag=40"
        )
    for tsf, k in applies_at:
        us = int(tsf * (1 + ppm / 1e6)) + clock_off
        out.append(f"{tsf + 3_000} [mt] apply us={us} k={k} ms={us // 1000}")
    out.append(f"{25_000_000} [mt] state synced off=1 joined=1 founded=0")
    return out


def test_agreement_and_apply_skew_through_the_ap_reference():
    # b's mesh time runs 150 µs ahead of a's; c's 80 µs behind; clocks are seconds apart.
    a = parse_log(_log(5_000_000, 0, 20, [(5_500_000, 440), (9_500_000, 760)]))
    b = parse_log(_log(-3_000_000, 150, -15, [(5_502_000, 440), (9_500_400, 760)]))
    c = parse_log(_log(70_000_000, -80, 5, [(5_499_000, 440), (9_513_000, 761)]))
    pairs = {"a": ap_pairs(a), "b": ap_pairs(b), "c": ap_pairs(c)}
    ag = agreement(pairs).summary()
    assert ag["beacons"] == 20
    assert abs(ag["b"]["median_us"] - 150) <= 1 and abs(ag["c"]["median_us"] + 80) <= 1
    assert ag["max_abs_us"] <= 151
    # The oracle maps each apply back to the AP's time (drift included).
    assert abs(to_ap_time(pairs["b"], applies(b)[0].us) - 5_502_000) < 2
    rs = rounds(
        [5_000_000, 9_000_000],
        2_000_000,
        {k: applies(v) for k, v in {"a": a, "b": b, "c": c}.items()},
        pairs,
    )
    s = skew_summary(rs)
    assert s["measured"] == 2 and s["same_frame"] == 1 and s["split_frame"] == 1
    assert abs(s["skew_max_us"] - 13_000) < 5
    assert abs(rs[0].skew_us() - 3_000) < 5
    assert oracle_rms_us(pairs["a"]) < 2
    ok, why = verdict({"apply": {"skew": s}})
    assert not ok and "13.00 ms" in why[0]
    ok, _ = verdict({"apply": {"skew": skew_summary(rs[:1])}})
    assert ok
    assert synced_at(a, 0) == 25_000_000


def test_a_console_line_that_arrives_late_stays_in_its_own_round():
    # Seen on rigs 2 and 4 (7 runs, 12-16 to 12-25): one member's serial output stood still
    # for 1-2 s and then came in one burst. Its apply line landed in the next round's window,
    # so lamps 0.6-1.9 ms apart read as 1.55-1.6 s apart.
    at = [(2_600_000 + i * 1_600_000, 200 + 128 * i) for i in range(6)]
    sent = [t - 600_000 for t, _ in at]
    logs = {
        "a": parse_log(_log(5_000_000, 0, 20, at)),
        "b": parse_log(_log(-3_000_000, 0, -15, [(t + 900, k) for t, k in at])),
    }
    pairs = {m: ap_pairs(v) for m, v in logs.items()}
    apps = {m: applies(v) for m, v in logs.items()}
    apps["b"][2].host_us += 1_488_000
    s = skew_summary(rounds(sent, 1_500_000, apps, pairs))
    assert (s["measured"], s["missing"], s["same_frame"]) == (6, 0, 6)
    assert s["skew_max_us"] < 1_000 and s["host_skew_max_us"] > 1_400_000
    # A lamp that really changes 1.2 s late still fails, and so does one that never does.
    late = {
        **apps,
        "b": applies(
            parse_log(
                _log(-3_000_000, 0, -15, [(at[0][0], 1), *[(t + 1_200_000, k) for t, k in at[1:]]])
            )
        ),
    }
    assert (
        verdict({"apply": {"skew": skew_summary(rounds(sent, 1_500_000, late, pairs))}})[0] is False
    )
    gone = {**apps, "b": apps["b"][:3] + apps["b"][4:]}
    ok, why = verdict({"apply": {"skew": skew_summary(rounds(sent, 1_500_000, gone, pairs))}})
    assert (ok, why) == (False, ["apply: 1 of 6 changes not made by every member"])


def test_unsynced_beacons_and_missing_applies_are_not_counted():
    lines = [
        "10 [mt] ap tsf=1000000 rx=5 hw=1 mesh=5 st=unsynced lag=1",
        "20 [mt] ap tsf=2000000 rx=6 hw=1 mesh=6 st=synced lag=1",
    ]
    pa = ap_pairs(parse_log(lines))
    pb = ap_pairs(parse_log([x.replace("rx=", "rx=1").replace("mesh=", "mesh=1") for x in lines]))
    assert agreement({"a": pa, "b": pb}).n == 1
    rs = rounds([0], 1_000, {"a": [], "b": []}, {"a": pa, "b": pb})
    s = skew_summary(rs)
    assert s["missing"] == 1 and s["measured"] == 0
    assert verdict({"apply": {"skew": s}})[0] is False


def test_a_rebooted_device_must_report_synced_mesh_time():
    # The reboot phase records the rejoined device's MESH TIME state after its settle. Before
    # #999 MESH TIME printed no `[mt] time` line and every run recorded state None, unjudged.
    good = {"joined": "1", "founded": "0", "state": "synced"}
    assert verdict({"reboot": {"rejoined": good}}) == (True, [])
    for st, said in (("forming", "forming"), ("unsynced", "unsynced"), (None, "not reported")):
        ok, why = verdict({"reboot": {"rejoined": {**good, "state": st}}})
        assert ok is False
        assert why == [f"reboot: the rejoined device's mesh time is {said}, not synced"]
    # The record every CI run carried while [mt] time was hidden.
    assert (
        verdict({"reboot": {"rejoined": {"joined": None, "founded": None, "state": None}}})[0]
        is False
    )
    # Phases without a rejoined device are not judged on it.
    assert verdict({"apply": {}})[0] is True


def test_a_rebooted_member_maps_its_applies_through_its_own_boot():
    # Seen on rig-5 (12-25): member c rebooted after ~300 s of mesh. Its clock restarted at
    # 0, so its pairs from before and after the reboot overlap in `rx`, and an apply at
    # rx=55.74 s was interpolated between a post-reboot pair (rx 55.14 s) and a pre-reboot
    # one (rx 55.88 s, 300 s earlier on the AP): a 244 s "skew" for a lamp that applied
    # on time (its host-clock skew was 2 ms).
    def ap(host: int, tsf: int, rx: int) -> str:
        return f"{host} [mt] ap tsf={tsf} rx={rx} hw=1 mesh={rx} st=synced lag=40"

    lines = []
    # Boot 1: AP time = rx + 405_000_000 (rx 50..60 s).
    for s in range(50, 61):
        lines.append(ap(s * 1_000_000, s * 1_000_000 + 405_000_000, s * 1_000_000))
    # Boot 2, 300 s later on the AP: AP time = rx + 705_000_000 (rx again 50..60 s).
    for s in range(50, 61):
        lines.append(
            ap(300_000_000 + s * 1_000_000, s * 1_000_000 + 705_000_000, s * 1_000_000 + 500)
        )
    lines.append(f"{355_800_000} [mt] apply us=55743406 k=18875 ms=55743")
    c = parse_log(lines)
    pairs, a = ap_pairs(c), applies(c)[0]
    want = 55_743_406 - 500 + 705_000_000
    assert abs(to_ap_time(pairs, a.us, a.host_us) - want) < 2
    # Without the boot it was logged in, the two boots' pairs mix (the bug).
    assert abs(to_ap_time(pairs, a.us) - want) > 1_000_000
    # And a boot-1 apply still maps through boot 1.
    assert abs(to_ap_time(pairs, 55_000_000, 55_100_000) - 460_000_000) < 2
