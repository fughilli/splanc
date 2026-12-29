"""TEST ONLY: what a jump of the measured distance looks like in a recorder's folder, to tell its causes apart.

Reads only.

    bazel run //tools/minilab:jump -- RUN-FOLDER --at 01:03:40 [--names 3=0b1c,A=2d3e,B=4f50] [--minutes 10]

For every direction (X>Y: X sends, Y answers), before and after the time: the median distance, how the single exchanges
spread, the board's temperature, and the clock rate between the two.
- One stamp of a board off: every pair of that board moves by the same amount, one way or both.
- The way the waves take (or an antenna): the pairs move by different amounts, both directions of a pair alike.
"""

import argparse
import collections
import glob
import os
import statistics
import time

from records import Unreadable, need, records, run

ZERO_X4, M_X4 = 1424 * 4, 0.2342 / 4


def pct(v: list, p: float) -> float:
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * p / 100))]


def read(path: str, lo: float, hi: float) -> tuple:
    """-> own id, exchanges [(time, peer, metres, ppb, phases)], temperatures [(time, degrees)] between lo and hi."""
    own, ex, temp = None, [], []
    for t, k, rest in records(path):
        if k == "[mesh]" and "info id=" in rest:
            own = rest.split("info id=", 1)[1].split()[0]
        if not lo <= t <= hi:
            continue
        v = rest.split()
        try:
            if k == "@E" and len(v) == 14 and v[11] == "0":
                ex.append((t, v[1], (int(v[10]) - ZERO_X4) * M_X4, int(v[9]), (v[12], v[13])))
            elif k == "@H" and len(v) == 8:
                temp.append((t, int(v[2]) / 100))
        except ValueError:
            pass
    mid = (lo + hi) / 2
    for what, side in (
        ("before", [x for x in ex if x[0] < mid]),
        ("after", [x for x in ex if x[0] >= mid]),
    ):
        need(path, "@E (exchanges) %s the time" % what, len(side), 10)
    need(path, "@H (temperature)", len(temp), 2)
    return own, ex, temp


def when(at: str, path: str) -> float:
    """The local time of day `at` within the log at path."""
    first = next((t for t, _, _ in records(path)), None)
    if first is None:
        raise Unreadable("%s: not a single record of the recorder in it" % path)
    d = time.localtime(first)
    h, m, s = (int(x) for x in at.split(":"))
    t = time.mktime((d.tm_year, d.tm_mon, d.tm_mday, h, m, s, 0, 0, -1))
    return t if t >= first else t + 86400


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("folder")
    ap.add_argument("--at", required=True, help="HH:MM:SS, local")
    ap.add_argument("--names", default="", help="3=id,A=id,B=id")
    ap.add_argument("--minutes", type=float, default=10)
    a = ap.parse_args()
    os.chdir(os.environ.get("BUILD_WORKING_DIRECTORY", "."))  # bazel run starts elsewhere
    name = {v.lower(): k for k, v in (x.split("=") for x in a.names.split(",") if x)}
    logs = sorted(glob.glob(os.path.join(a.folder, "board*.log")))
    if not logs:
        print("no board*.log in %s" % a.folder)
        return 1
    at, span = when(a.at, logs[0]), a.minutes * 60
    print("before / after %s, %g minutes each; metres raw" % (a.at, a.minutes))
    seen = set()
    for path in logs:
        own, ex, temp = read(path, at - span, at + span)
        me = name.get(own or "", own or os.path.basename(path)[:-4])
        seen.add(me)
        cut = [[y for t, y in temp if (t < at) == b] for b in (True, False)]
        print(
            "\n%s: temperature %s"
            % (
                me,
                " / ".join(
                    "%.1f (%.1f to %.1f)" % (statistics.median(c), min(c), max(c)) if c else "-"
                    for c in cut
                ),
            )
        )
        by = collections.defaultdict(lambda: ([], []))
        for e in ex:
            by[e[1]][e[0] >= at].append(e)
        for peer, sides in sorted(by.items()):
            you = name.get(peer, peer)
            med = [statistics.median(x[2] for x in s) if s else float("nan") for s in sides]
            print("  %s>%s  %+.2f / %+.2f m, shift %+.2f" % (me, you, *med, med[1] - med[0]))
            for label, s, m in zip(("before", "after "), sides, med):
                if not s:
                    print("      %s nothing" % label)
                    continue
                d = [x[2] for x in s]
                other = med[1] if m == med[0] else med[0]
                n = [sum(abs(x - y) <= 1 for x in d) / len(d) * 100 for y in (m, other)]
                print(
                    "      %s %5d exchanges, 10 to 90 %%: %+.2f to %+.2f; within 1 m of its level %.0f %%, of the "
                    "other level %.0f %%; clock rate %d ppb; states %s"
                    % (
                        label,
                        len(d),
                        pct(d, 10),
                        pct(d, 90),
                        *n,
                        statistics.median(x[3] for x in s),
                        ", ".join(sorted({"/".join(x[4]) for x in s})),
                    )
                )
            bins: dict = collections.defaultdict(list)
            for e in (x for s in sides for x in s):
                if abs(e[0] - at) < 60:
                    bins[int((e[0] - at) // 5)].append(e[2])
            print(
                "      a minute around, every 5 s: "
                + " ".join("%+.1f" % statistics.median(v) for _, v in sorted(bins.items()))
            )
    gone = sorted(set(name.values()) - seen)
    if gone:
        print(
            "\nNOT RECORDED: board %s. What it measured and its temperature are missing here."
            % ", ".join(gone)
        )
    return 0


if __name__ == "__main__":
    run(main)
