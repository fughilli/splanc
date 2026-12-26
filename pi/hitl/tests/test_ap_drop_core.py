import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "harness"))

from ap_drop_core import Phase, summary, verdict  # noqa: E402

MAC = "40:4c:ca:11:22:33"


def _spoof(t, kind, reason, damaged):
    return (
        t,
        f"[t=1] [wifi] console: spoofed {kind} to {MAC} reason={reason}{' damaged' if damaged else ''} submit=1",
    )


def test_damaged_phase_passes_when_ignored_and_link_stays():
    p = Phase("deauth", True, sent=10)
    p.helper = [_spoof(1_000_000, "deauth", 7, True)]
    p.target = [
        (
            1_002_000,
            "[t=5] [wifi] ignored a damaged deauth (reason=7 len=32 sig_len=30: FCS mismatch) n=3",
        )
    ]
    p.wss_alive = True
    assert verdict([p]) == ("PASS", [])


def test_damaged_phase_fails_on_a_drop_or_a_closed_session_or_no_evidence():
    p = Phase("disassoc", True, sent=10, wss_alive=True)
    p.target = [
        (5, "[t=5] *** WiFi DISASSOC (reason=7) — re-joining ***"),
        (6, "[wss] closed: link lost (0)"),
    ]
    v, why = verdict([p])
    assert v == "FAIL" and any("dropped" in w for w in why) and any("session" in w for w in why)
    assert any("never saw" in w for w in why)


def test_genuine_phase_times_the_drop_and_the_rejoin():
    p = Phase("deauth", False, sent=1)
    p.helper = [_spoof(1_000_000, "deauth", 7, False)]
    p.target = [
        (1_040_000, "[t=9] *** WiFi DEAUTH (reason=7) — re-joining ***"),
        (2_300_000, "[t=10] *** 4-WAY COMPLETE — CCMP KEYS INSTALLED, LINK UP ***"),
    ]
    s = summary(p)
    assert s["act_ms"] == 40.0 and s["rejoin_s"] == 1.26
    assert verdict([p]) == ("PASS", [])
    slow = Phase("deauth", False, sent=1, helper=p.helper, target=[(1_900_000, p.target[0][1])])
    v, why = verdict([slow])
    assert v == "FAIL" and any("acted" in w for w in why) and any("link back" in w for w in why)


def test_genuine_phase_fails_when_the_lamp_ignores_it():
    p = Phase("disassoc", False, sent=1, helper=[_spoof(1, "disassoc", 8, False)])
    p.target = [
        (
            2,
            "[t=5] [wifi] ignored a damaged disassoc (reason=8 len=28 sig_len=30: FCS mismatch) n=1",
        )
    ]
    v, why = verdict([p])
    assert v == "FAIL" and any("did not drop" in w for w in why)
    assert verdict([]) == ("FAIL", ["no phase ran"])
