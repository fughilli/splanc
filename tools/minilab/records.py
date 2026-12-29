"""TEST ONLY: reads the recorder's board*.log for the evaluations.

A line is the computer's time (microseconds), then the board's own line: `TIME @E ...`. A console read through a rig's
tool has the rig's time as another number in between. The record is found by its name, never by its position.
"""

import re
import sys

LINE = re.compile(r"(\d{16}) (?:\d+ )?([@\[#]\S*)(?: (.*))?$")


class Unreadable(Exception):
    """A log doesn't hold what an evaluation needs: there is no result, not a good one."""


def records(path: str):
    """(time in s, name, the rest) of every line that is a record."""
    with open(path, errors="replace") as f:
        for s in f:
            m = LINE.match(s.rstrip("\r\n"))
            if m:
                yield int(m[1]) / 1e6, m[2], m[3] or ""


def need(path: str, what: str, found: int, least: int) -> None:
    if found < least:
        raise Unreadable(
            "%s: %d records %s found, at least %d expected. Either this is another line format, or they weren't "
            "recorded. NOTHING CAN BE SAID about this board from this file."
            % (path, found, what, least)
        )


def run(main) -> None:
    try:
        sys.exit(main())
    except Unreadable as e:
        print("\nERROR: %s" % e, flush=True)
        sys.exit(2)
