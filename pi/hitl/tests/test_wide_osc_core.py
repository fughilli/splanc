"""wide_osc_core: only a datagram the lamp never counted may be sent again."""

from wide_osc_core import LAMP_LOST, OK, RESEND, UNKNOWN, judge, osc_counters

LINE = "07:17:01.100Z [osc] rx={} posted=4 coalesced=0 dropped={} drains=4 fill_max=6/22\n"


def _after(rx, dropped=0):
    return osc_counters(LINE.format(rx, dropped))[-1]


def test_counters_are_read_in_order():
    log = "07:16:57Z [osc] first datagram on udp/9000 (mailbox 728 B)\n"
    assert osc_counters(log) == []
    got = osc_counters(log + LINE.format(3, 0) + LINE.format(7, 1))
    assert [c["rx"] for c in got] == [3, 7]
    assert got[1]["dropped"] == 1 and got[1]["capacity"] == 22


def test_only_a_counted_loss_is_sent_again():
    assert judge(True, 4, 0, None) == (OK, "")
    assert judge(True, 4, 0, _after(4)) == (OK, "")
    v, why = judge(False, 4, 0, _after(3))
    assert v == RESEND and "1 of 4" in why
    # A second round counts from where the first left off.
    assert judge(False, 4, 3, _after(6))[0] == RESEND
    assert judge(False, 4, 3, _after(7))[0] == LAMP_LOST


def test_the_lamps_own_faults_are_never_excused():
    v, why = judge(False, 4, 0, _after(4))
    assert v == LAMP_LOST and "received all 4" in why
    assert judge(False, 4, 0, _after(3, dropped=2))[0] == LAMP_LOST
    assert judge(True, 4, 0, _after(4, dropped=2))[0] == LAMP_LOST
    assert judge(False, 4, 0, None)[0] == UNKNOWN
