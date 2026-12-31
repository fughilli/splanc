"""Ask a lamp something over its serial console, and once more if the answer never comes.

The C6's USB console sometimes loses text on its way out, or hands it over seconds late (#2553).
A board test that waits for one answer then fails although the lamp did what it was told.
`ask()` sends the command a second time, under these rules:

- Only a command in REPEATABLE, whose second run changes nothing, may be asked twice.
- Each command waits for its own answer, value included (`ok ch=6`, not any `ok`), so an old
  answer to another command never counts.
- A refusal (`[mesh] fail ...`) is an answer: it raises Refused at once and isn't asked again.
- There is one second try. No answer to that either: TimeoutError, the test fails.
- Every missing answer is printed with the issue number and counted; `report_at_exit()` prints
  the sum and sends it as the metric `console_answers_missing`.
"""

from __future__ import annotations

import atexit
import re
from collections.abc import Callable
from typing import Any, Protocol

import hitl_metrics

ISSUE = 2553
FIRST_S = 5.0
SECOND_S = 10.0
# After a second try, how long the other of the two answers may still come. It must not be
# around when the next command waits for its own.
SETTLE_S = 5.0

# (the command, its answer); \1 in the answer is the command's own value.
REPEATABLE = (
    (r"MESH INFO", r"\[mesh\] info "),
    (r"MESH NB", r"\[mesh\] nbend\b"),
    (r"MESH ON", r"\[mesh\] ok on\b"),
    (r"MESH IDLE", r"\[mesh\] ok idle\b"),
    (r"MESH RESET", r"\[mesh\] ok reset\b"),
    (r"MESH ID (\d+)", r"\[mesh\] ok id=\1\b"),
    (r"MESH CH (\d+)", r"\[mesh\] ok ch=\1\b"),
    (r"MESH RXV (\d+)", r"\[mesh\] ok rxv=\1\b"),
    (r"MESH BLEADV ([01])", r"\[mesh\] ok bleadv=\1"),
    (r"MESH TXP (?:auto|fixed)", r"\[mesh\] ok txp\b"),
    (r"WIFI TXATTEN", r"\[wifi\] TXATTEN \d+ dB \("),
    (r"WIFI TXATTEN (\d+) temp", r"\[wifi\] TXATTEN \1 dB until reset\b"),
)
_REFUSED = re.compile(r"\[mesh\] (?:fail|\?) ")


class Refused(RuntimeError):
    """The lamp answered, and the answer is no."""


class Console(Protocol):
    label: str

    def mark(self) -> int: ...
    def send(self, line: str) -> None: ...
    def since(self, i: int) -> list[str]: ...
    def wait_lines(self, found: Callable[[list[str]], Any], since: int, timeout: float) -> Any: ...


missing: list[tuple[str, str, str]] = []  # (lamp, command, how it ended) of this process


def answer_of(command: str) -> re.Pattern[str]:
    """The answer `command` waits for; ValueError if it may not be sent twice."""
    for cmd, answer in REPEATABLE:
        m = re.fullmatch(cmd, command)
        if m:
            return re.compile(answer.replace("\\1", m[1]) if m.re.groups else answer)
    raise ValueError(f"{command!r} is not known to be safe to send twice (console_ask.REPEATABLE)")


def ask(
    c: Console,
    command: str,
    read: Callable[[list[str]], Any] | None = None,
    first_s: float = FIRST_S,
    second_s: float = SECOND_S,
    settle_s: float = SETTLE_S,
) -> Any:
    """Send `command`; return its answer line, or what `read` makes of the lines.

    `read` gets every line since the first try and returns None until the answer is complete;
    use it for an answer of several lines."""
    rx = answer_of(command)

    def line(lines: list[str]) -> str | None:
        return next((t for t in lines if rx.search(t)), None)

    get = read or line

    def found(lines: list[str]) -> tuple[Any] | None:
        for t in lines:
            if _REFUSED.search(t):
                raise Refused(f"{c.label}: {command!r} refused: {t}")
        got = get(lines)
        return None if got is None else (got,)

    start = c.mark()
    c.send(command)
    got = c.wait_lines(found, start, first_s)
    if got is not None:
        return got[0]
    print(
        f"[console] #{ISSUE} {c.label}: no complete answer to {command!r} in {first_s:g} s;"
        " asked once more",
        flush=True,
    )
    c.send(command)
    got = c.wait_lines(found, start, second_s)
    if got is None:
        _note(c.label, command, "no answer to the second try either")
        raise TimeoutError(f"{c.label}: no complete answer to {command!r} in two tries (#{ISSUE})")

    def both(lines: list[str]) -> bool | None:
        return True if sum(bool(rx.search(t)) for t in lines) >= 2 else None

    late = c.wait_lines(both, start, settle_s)
    _note(c.label, command, "the first answer came late" if late else "the first answer was lost")
    return got[0]


def _note(label: str, command: str, how: str) -> None:
    missing.append((label, command, how))
    print(
        f"[console] #{ISSUE} {label}: {command!r}: {how} (missing so far: {len(missing)})",
        flush=True,
    )


def report_at_exit(gate: str) -> None:
    """Print and send the count when the test ends, however it ends."""
    atexit.register(report, gate)


def report(gate: str) -> None:
    print(f"[console] #{ISSUE} answers missing in this run: {len(missing)}", flush=True)
    hitl_metrics.emit(gate, "console_answers_missing", len(missing), "count")
