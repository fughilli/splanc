"""console_ask: a missing answer is asked for once more, printed, counted, never made up."""

import console_ask
import pytest
from console_ask import Refused, answer_of, ask


class Lamp:
    """A console whose answers are scripted: one list of (seconds after the send, line) a send.
    Time is logical: it moves only while wait_lines() waits."""

    label = "a"

    def __init__(self, *answers):
        self.answers = list(answers)
        self.now, self.sent, self.due, self.lines = 0.0, [], [], []

    def mark(self):
        return len(self.lines)

    def send(self, line):
        self.sent.append(line)
        self.due += [(self.now + s, t) for s, t in (self.answers.pop(0) if self.answers else [])]
        self.due.sort()

    def since(self, i):
        return self.lines[i:]

    def wait_lines(self, found, since, timeout):
        end = self.now + timeout
        while (got := found(self.lines[since:])) is None:
            if not self.due or self.due[0][0] > end:
                self.now = end
                return None
            self.now, line = self.due.pop(0)
            self.lines.append(line)
        return got


@pytest.fixture(autouse=True)
def _fresh():
    console_ask.missing.clear()


def test_an_answer_is_asked_for_once():
    d = Lamp([(0.1, "1 [mesh] ok ch=6")])
    assert ask(d, "MESH CH 6") == "1 [mesh] ok ch=6"
    assert d.sent == ["MESH CH 6"] and console_ask.missing == []


def test_a_lost_answer_is_asked_for_once_more_printed_and_counted(capsys):
    d = Lamp([], [(0.1, "[wifi] TXATTEN 20 dB (power byte 0x04)")])
    assert "20 dB" in ask(d, "WIFI TXATTEN")
    assert d.sent == ["WIFI TXATTEN"] * 2
    assert console_ask.missing == [("a", "WIFI TXATTEN", "the first answer was lost")]
    assert capsys.readouterr().out.count("#2553") == 2


def test_two_missing_answers_fail_and_there_is_no_third_try():
    d = Lamp([], [], [(0.1, "[mesh] ok reset")])
    with pytest.raises(TimeoutError, match="#2553"):
        ask(d, "MESH RESET")
    assert len(d.sent) == 2 and len(console_ask.missing) == 1


def test_a_refusal_is_an_answer_and_not_asked_again():
    d = Lamp([(0.1, "[mesh] fail on: create refused")], [(0.1, "[mesh] ok on block=1")])
    with pytest.raises(Refused):
        ask(d, "MESH ON")
    assert d.sent == ["MESH ON"] and console_ask.missing == []


def test_only_the_answer_to_this_command_with_its_value_counts():
    d = Lamp([(0.1, "[mesh] ok ch=1"), (0.2, "[mesh] ok idle"), (0.3, "[mesh] ok ch=11")])
    with pytest.raises(TimeoutError):
        ask(d, "MESH CH 6")
    # The query's old answer doesn't stand for the new setting.
    d = Lamp([(0.1, "[wifi] TXATTEN 20 dB (power byte 0x04)")])
    with pytest.raises(TimeoutError):
        ask(d, "WIFI TXATTEN 0 temp")


def test_a_late_first_answer_is_gone_before_the_next_command():
    ok = "[mesh] ok txp"
    d = Lamp([(6.0, ok)], [(3.0, ok)], [])
    ask(d, "MESH TXP auto")
    assert console_ask.missing[0][2] == "the first answer came late"
    with pytest.raises(TimeoutError):
        ask(d, "MESH TXP fixed")


def test_an_answer_of_several_lines_is_read_over_both_tries():
    # The connection stalled: the end of the first table comes after the second MESH NB.
    def read(lines):
        rows = [t for t in lines if " nb id=1f48" in t]
        return rows[-1] if rows and any("nbend" in t for t in lines) else None

    row = "[mesh] nb id=1f48 retries=62"
    d = Lamp([(0.1, row), (5.5, "[mesh] nbend")], [(4.0, row), (4.1, "[mesh] nbend")])
    assert ask(d, "MESH NB", read) == row
    # The row never came: no table without it.
    d = Lamp([(0.1, "[mesh] nbend")], [(0.1, "[mesh] nbend")])
    with pytest.raises(TimeoutError):
        ask(d, "MESH NB", read)


@pytest.mark.parametrize(
    "command",
    [
        "MESH OFF",
        "MESH TX n=200",
        "MESH TEST n=5",
        "MESH ON force",
        "MESH KEY 1 2",
        "MESH TXP start 20",
        "WIFI TXATTEN 0",
        "MESH CH 6 x",
    ],
)
def test_a_command_that_may_do_more_the_second_time_is_never_sent(command):
    d = Lamp()
    with pytest.raises(ValueError):
        ask(d, command)
    assert d.sent == []


def test_every_command_in_the_list_has_its_answer():
    for command, line in {
        "MESH INFO": "[mesh] info on=1 mac=00:00:00:00:00:00",
        "MESH ID 2": "[mesh] ok id=2",
        "MESH RXV 64": "[mesh] ok rxv=64",
        "MESH BLEADV 0": "[mesh] ok bleadv=0",
        "MESH IDLE": "[mesh] ok idle (radio up, not associated)",
        "WIFI TXATTEN 0 temp": "[wifi] TXATTEN 0 dB until reset (power byte 0x14)",
    }.items():
        assert answer_of(command).search(line), command


def test_the_count_is_reported_even_if_it_is_zero(capsys):
    console_ask.report("mesh_spike")
    out = capsys.readouterr().out
    assert "answers missing in this run: 0" in out
    assert '"metric":"console_answers_missing"' in out
