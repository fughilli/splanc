from p4_reserve_faults_core import read, verdict

OK = """
[ram] reserve link=1196/2716 low=1196 fb=0 eth=0/0 low=0 fb=0
[eth] link up 100 Mbps full duplex
[ram] reserve link=1196/2716 low=1196 fb=0 eth=10880/40144 low=4100 fb=0
[eth] console: PHY off ok
[eth] link down
[eth] console: PHY on ok
[eth] link up 100 Mbps full duplex
[link] console: resetting the front end
[link] C6 front end up over SDIO, image 763fc9c2 (matches)
[ram] reserve link=1196/2716 low=1196 fb=0 eth=10880/40144 low=4000 fb=0
"""


def test_a_clean_run_passes():
    f = read(OK)
    assert verdict(f, pulls=1) == []
    assert f.link_low == 1196 and f.eth_low == 4000 and f.link_up_after == 1


def test_a_fallback_fails():
    bad = OK + "[ram] reserve link=900/2716 low=860 fb=3 eth=10880/40144 low=4000 fb=0\n"
    why = verdict(read(bad), pulls=1)
    assert any("fallbacks: link 3" in w for w in why)


def test_missing_events_fail():
    why = verdict(read(OK), pulls=3)
    assert any("PHY off/on" in w for w in why) and any("link down/up" in w for w in why)
    assert verdict(read(OK.replace("front end up over SDIO", "x")), pulls=1)
