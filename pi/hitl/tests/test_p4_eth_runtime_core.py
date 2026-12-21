"""p4_eth_runtime_core: the replies on the held session, the console, and the verdict of
the runtime-Ethernet HITL test (hitl_p4_eth_runtime)."""

from p4_eth_runtime_core import Step, ble_address, classify, ip4, verdict

IP = 0xC0A84450  # 192.168.68.80


def _good_steps():
    steps = [classify("off", {"type": "ethernet_state", "linkUp": False, "ip": 0}, 12)]
    steps += [classify(f"off-{i}", {"type": "ethernet_state"}, 9) for i in range(5)]
    steps.append(classify("enable", {"type": "ethernet_state", "linkUp": False}, 15))
    steps.append(classify("after-0", {"type": "ethernet_state", "linkUp": False}, 9))
    steps.append(classify("after-1", {"type": "ethernet_state", "linkUp": True, "ip": IP}, 9))
    return steps


CLEAN = (
    "[eth] link up 100 Mbps full duplex\n[eth] bring-up took 2243 ms\n[net] relinks=0 c6resets=0\n"
)


def test_ip4_is_big_endian_octets():
    assert ip4(IP) == "192.168.68.80"


def test_classify_tells_unavailable_from_other_errors_and_silence():
    assert classify("x", None, 3000).kind == "no_reply"
    u = classify("x", {"type": "error", "code": "player_unavailable", "message": "not up"}, 10)
    assert u.kind == "unavailable"
    assert classify("x", {"type": "error", "code": "bad_message"}, 10).kind == "error"
    s = classify("x", {"type": "ethernet_state", "linkUp": True, "ip": IP, "error": ""}, 10)
    assert (s.kind, s.link_up, s.ip) == ("ok", True, IP)


def test_pass_needs_every_answer_an_address_and_no_relink():
    v = verdict(_good_steps(), CLEAN, True)
    assert v.status == "PASS", v.reasons
    assert v.eth_ip == "192.168.68.80"
    assert v.bringup_ms == [2243]
    assert "verdict=PASS" in v.line()


def test_the_regression_fails():
    # What main did before #1213: the set went unanswered, then player_unavailable, and
    # the P4 kept reopening its link.
    steps = _good_steps()[:6]
    steps.append(classify("enable", None, 3000))
    steps.append(classify("after-0", {"type": "error", "code": "player_unavailable"}, 10))
    console = "\n".join(
        ["[link] front end silent for 2758 ms (0 SDIO errors): reopening the link"]
        + ["[link] front end silent for 2000 ms (0 SDIO errors): reopening the link"] * 3
    )
    v = verdict(steps, console, None)
    assert v.status == "FAIL"
    assert v.relinks == 4
    joined = " ".join(v.reasons)
    assert "enable: no_reply" in joined
    assert "unavailable" in joined
    assert "never reached a link and an address" in joined


def test_a_panic_or_an_eth_error_fail():
    assert (
        verdict(_good_steps(), CLEAN + "Guru Meditation Error: Core  1 panic'ed\n", True).status
        == "FAIL"
    )
    bad = _good_steps() + [Step("after-2", "ok", 9, True, IP, error="phy_not_found")]
    assert verdict(bad, CLEAN, True).status == "FAIL"


def test_the_lan_probe_is_reported_not_gated():
    # Containers reach the rig AP only, not the LAN: a silent probe is expected.
    v = verdict(_good_steps(), CLEAN, False)
    assert v.status == "PASS" and "lan_probe=silent" in v.line()
    assert "lan_probe=answered" in verdict(_good_steps(), CLEAN, True).line()


def test_ble_address_from_the_front_end_identity():
    log = (
        '[player] identity E8:F6:0A:E2:C9:97 / "Led Widget D222C9"\n'
        '[player] identity from the front end: B0:A6:04:98:68:86 "Led Widget D222C9"\n'
    )
    assert ble_address(log) == "f0:a6:04:98:68:86"  # not the P4's own MAC
    assert ble_address("no identity yet") is None
