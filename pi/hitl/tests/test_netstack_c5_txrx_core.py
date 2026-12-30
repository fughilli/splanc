"""netstack_c5_txrx_core: host re-check of the C5 M2 (TX + ACK) firmware verdict."""

import netstack_c5_txrx_core as core

_RES = (
    "M2 RESULT map_ok=1 tx_done=60/60 resp={resp} retry={retry} ucast_acked={acked}/20 "
    "ghost_timeout={ghost}/20 vendor_during=0 handover_missed={missed}/30\n"
)
_STUDY = (
    "STUDY_SUM v=0 name=production trials=30 took_at_once=17 took_later=0 never=13 "
    "max_take_us=0\n"
    "STUDY_SUM v=1 name=stop-3ms-gap trials=30 took_at_once=30 took_later=0 never=0 "
    "max_take_us=0\n"
)


def _log(verdict="PASS", resp=24, retry=2, acked=19, ghost=20, missed=0):
    res = _RES.format(resp=resp, retry=retry, acked=acked, ghost=ghost, missed=missed)
    return _STUDY + res + (f"M2 VERDICT {verdict}\n")


def test_parse_result_fields():
    r = core.parse_result(_log())
    assert r["map_ok"] == 1
    assert (r["tx_done"], r["tx_done_of"]) == (60, 60)
    assert (r["ucast_acked"], r["ucast_acked_of"]) == (19, 20)
    assert (r["ghost_timeout"], r["ghost_timeout_of"]) == (20, 20)


def test_pass():
    status, why = core.verdict(_log())
    assert status == "PASS", why
    assert "AP ACKed 19/20 (measured)" in why


def test_no_verdict_line_fails():
    assert core.verdict("boot...\n")[0] == "FAIL"


def test_device_fail_is_reported():
    status, why = core.verdict("M2 VERDICT FAIL a transmit never completed\n")
    assert status == "FAIL" and "never completed" in why


def test_pass_without_result_fails():
    assert core.verdict("M2 VERDICT PASS\n")[0] == "FAIL"


def test_one_ghost_ack_fails():
    # Nobody may ACK a station that does not exist: one "ACK" means the status is wrong.
    status, why = core.verdict(_log(ghost=19))
    assert status == "FAIL" and "19/20" in why


def test_ack_rate_and_retries_are_reported_not_gated():
    # Radio-bound on the rig (weak 2.4 GHz link): measured in the summary, never a FAIL.
    status, why = core.verdict(_log(resp=10, retry=7, acked=1))
    assert status == "PASS", why
    assert "AP ACKed 1/20 (measured)" in why and "(7 retries)" in why


def test_too_few_responses_fail():
    assert core.verdict(_log(resp=4, retry=0))[0] == "FAIL"


def test_study_summary():
    s = core.parse_study(_log())
    assert s["production"]["never"] == 13
    assert s["stop-3ms-gap"]["took_at_once"] == 30


def test_a_missed_hand_over_fails():
    status, why = core.verdict(_log(missed=1))
    assert status == "FAIL" and "1/30" in why


def test_missing_study_fails():
    log = _log().replace(" handover_missed=0/30", "")
    assert core.verdict(log)[0] == "FAIL"
