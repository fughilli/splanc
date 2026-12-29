"""TEST ONLY: one page about a long run, in one pass over logs of any size.

    bazel run //tools/minilab:night -- RUN-FOLDER [--names 3=0b1c,A=2d3e,B=4f50] [--tape 3-A=1.60,A-B=1.60,B-3=1.00]

RUN-FOLDER is a recorder's folder (board*.log), with ranges.jsonl if "update ranges" ran next to it. Reads only.
"""

import argparse
import bisect
import collections
import glob
import json
import os
import re
import statistics
import time

from records import need, records, run

HOUR = 3600.0


def clock(t: float) -> str:
    return time.strftime("%H:%M:%S", time.localtime(t))


def pct(v: list, p: float) -> float:
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * p / 100))]


def kv(s: str) -> dict:
    return dict(re.findall(r"(\w+)=(\S+)", s))


class Hist:
    """Counts of whole numbers: percentiles without keeping every value."""

    def __init__(self) -> None:
        self.c: collections.Counter = collections.Counter()

    def add(self, v: int) -> None:
        self.c[v] += 1

    def n(self) -> int:
        return sum(self.c.values())

    def pct(self, p: float) -> int:
        left = self.n() * p / 100
        for v in sorted(self.c):
            left -= self.c[v]
            if left < 0:
                return v
        return max(self.c)


def near(times: list, answers: list) -> float:
    """The share of `times` within 0.2 s of an answer, percent."""
    n = 0
    for t in times:
        i = bisect.bisect_left(answers, t - 0.2)
        n += i < len(answers) and answers[i] <= t + 0.2
    return 100 * n / max(1, len(times))


class Board:
    def __init__(self, path: str) -> None:
        self.name = os.path.basename(path)[:-4]
        self.id = "?"
        self.first = self.last = 0.0
        self.gaps: list = []
        self.resets: list = []
        self.alone: list = []
        self.states: collections.Counter = collections.Counter()
        self.qerr, self.gap = Hist(), Hist()
        self.over = 0
        self.steps = self.drops = self.beats = 0
        self.heap: dict = {}
        self.exchanges = 0
        self.asked = self.chance = (
            0.0  # shares next to an answer to the recorder: of the longest gaps, of any time
        )
        self.temp = [1e9, -1e9]
        self.channel: list = []
        now = up = left = seconds = 0
        late: list = []
        answers: list = []  # when the board answered a question of the recorder
        any_time: list = []
        for t, k, rest in records(path):
            if self.last and t - self.last > 5:
                self.gaps.append((self.last, t - self.last))
            self.first, self.last = self.first or t, max(self.last, t)
            if k in ("[mesh]", "[mt]"):
                answers.append(t)
            if k == "@G":
                v = rest.split()
                if len(v) > 1 and v[1].isdigit():
                    self.gap.add(int(v[1]) // 1000)
                    if int(v[1]) > 110000:
                        self.over += 1
                        late.append(t)
            elif k == "@H":
                v = rest.split()
                if len(v) == 8 and all(x.isdigit() for x in v[:1] + v[3:]):
                    seconds += 1
                    any_time.append(t)
                    if int(v[0]) + 1_000_000 < up:
                        self.reset(t, "seen by its clock")
                        left = 0
                    up, d = int(v[0]), int(v[6])
                    self.drops += d - left if seconds > 1 and d >= left else 0
                    left = d
                    h = int((t - self.first) // HOUR)
                    self.heap[h] = min(self.heap.get(h, 1 << 30), int(v[4]))
                    self.temp = [
                        min(self.temp[0], int(v[2]) / 100),
                        max(self.temp[1], int(v[2]) / 100),
                    ]
            elif k == "@F":
                self.beats += 1
            elif k == "@E":
                self.exchanges += 1
            elif k == "[mt]" and rest.startswith("st "):
                v = kv(rest)
                self.states[rest.split()[1]] += 1
                n = int(v["now"]) if v.get("now", "").isdigit() else 0
                if n + 1_000_000 < now:
                    self.reset(t, "seen by its clock")
                now = n or now
                if v.get("qerr", "").isdigit():
                    self.qerr.add(int(v["qerr"]))
                if v.get("peers", "").isdigit():
                    q = int(v["peers"])
                    if not self.alone or self.alone[-1][1] != q:
                        self.alone.append((t, q))
            elif k == "[mt]" and rest.startswith("step "):
                self.steps += 1
            elif k == "[mesh]" and rest.startswith("info id="):
                v = kv(rest)
                self.id = v.get("id", self.id)
                c = v.get("ch")
                if c and (not self.channel or self.channel[-1][1] != c):
                    self.channel.append((t, c))
            elif "reset_reason=" in rest:
                self.reset(t, rest.split("reset_reason=", 1)[1].strip()[:40])
                now = 0
        self.asked, self.chance = near(late, answers), near(any_time, answers)
        # One @H a second is what everything here hangs on; half of them may be lost.
        time_on = self.last - self.first - sum(g for _, g in self.gaps)
        need(path, "@H", seconds, max(10, int(time_on / 2)))

    def reset(self, t: float, why: str) -> None:
        if not self.resets or t - self.resets[-1][0] > 5:
            self.resets.append((t, why))


def board_page(b: Board) -> None:
    print(
        "\n%s (id %s): %s to %s, %.1f h"
        % (b.name, b.id, clock(b.first), clock(b.last), (b.last - b.first) / HOUR)
    )
    lost = sum(g for _, g in b.gaps)
    print(
        "  nothing recorded for more than 5 s: %d times, %.0f s in all" % (len(b.gaps), lost),
        end="",
    )
    print(
        "".join(
            "; %s for %.0f s" % (clock(t), g) for t, g in sorted(b.gaps, key=lambda x: -x[1])[:5]
        )
    )
    print("  records the board itself left out meanwhile: %d" % b.drops)
    print(
        "  restarts: %d%s"
        % (len(b.resets), "".join("; %s %s" % (clock(t), w) for t, w in b.resets[:8]))
    )
    n = max(1, sum(b.states.values()))
    if not b.states:
        print("  mesh clock and neighbours: NOT RECORDED (the recorder ran with --quiet?)")
    else:
        clock_page(b, n)
    print(
        "  ranging exchanges: %s" % (b.exchanges or "NONE RECORDED"),
    )
    if len(b.channel) > 1:
        print("  channel: " + ", ".join("%s %s" % (clock(t), c) for t, c in b.channel[:10]))
    if b.heap:
        print(
            "  lowest free memory by hour: %s; chip %.0f to %.0f C"
            % (" ".join("%d" % b.heap[h] for h in sorted(b.heap)), *b.temp)
        )
    if b.gap.c:
        print(
            "  light task late by over 15 ms: %d times, typical %d ms, over 110 ms %d (%.1f a minute), largest %d ms. "
            "Of those over 110 ms, %.0f %% came within 0.2 s of an answer to the recorder (#2176); of any time: %.0f %%"
            % (
                b.gap.n(),
                b.gap.pct(50),
                b.over,
                b.over / max(1e-9, (b.last - b.first) / 60),
                max(b.gap.c),
                b.asked,
                b.chance,
            )
        )
    else:
        print("  light task late by over 15 ms: NO RECORDS (@G)")
    print("  beats shown: %s" % (b.beats or "NONE RECORDED"))


def clock_page(b: Board, n: int) -> None:
    print(
        "  clock: %s; steps %d; stated uncertainty median %s us, 99 %% %s us"
        % (
            ", ".join("%s %.2f %%" % (k, 100 * v / n) for k, v in b.states.most_common()),
            b.steps,
            b.qerr.pct(50) if b.qerr.c else "?",
            b.qerr.pct(99) if b.qerr.c else "?",
        )
    )
    most = max((q for _, q in b.alone), default=0)
    away, end = [], [t for t, _ in b.alone[1:]] + [b.last]
    for (t, q), e in zip(b.alone, end):
        if q < most:
            away.append((t, e - t, most - q))
    print(
        "  heard fewer boards than %d: %d times, %.0f s in all%s"
        % (
            most,
            len(away),
            sum(d for _, d, _ in away),
            "".join(
                "; %s for %.0f s" % (clock(t), d)
                for t, d, _ in sorted(away, key=lambda x: -x[1])[:5]
            ),
        )
    )


def range_page(path: str, names: dict, tape: dict) -> None:
    pairs: dict = collections.defaultdict(list)
    up: dict = {}
    restarts, errors, heap = collections.defaultdict(list), 0, {}
    last = first = None
    holes = []
    with open(path) as f:
        for s in f:
            try:
                r = json.loads(s)
            except ValueError:
                continue
            t = r["t"]
            if "error" in r:
                errors += 1
                continue
            if last and t - last > 60:
                holes.append((last, t - last))
            first, last = first or t, t
            for p in r["pairs"]:
                if p["age_ms"] < 15000:
                    pairs[(p["from"], p["to"])].append((t, p["m"]))
            for n, m in r["members"].items():
                heap[n] = min(heap.get(n, 1 << 30), m["heap_min"] or 1 << 30)
                started = t - m["age_ms"] / 1000 - m["s"]
                if n in up and started - up[n] > 30:
                    restarts[n].append(started)
                up[n] = started
    if last is None:
        print("\nranges.jsonl: nothing in it (%d errors)" % errors)
        return
    print(
        "\nRanges read over Wi-Fi: %s to %s, %d errors, %d holes over 1 minute"
        % (clock(first), clock(last), errors, len(holes))
    )
    print(
        "".join(
            "  hole %s for %.0f s\n" % (clock(t), d)
            for t, d in sorted(holes, key=lambda x: -x[1])[:5]
        ),
        end="",
    )
    for n in sorted(up):
        print(
            "  board %s: restarts %d%s; lowest free memory %d"
            % (
                names.get(n, n),
                len(restarts[n]),
                "".join("; " + clock(t) for t in restarts[n][:8]),
                heap[n],
            )
        )
    print(
        "  metres, raw. By hour: the median; then the whole night: middle 90 %, changes over 0.5 m within a minute"
    )
    for k in sorted(pairs, key=lambda k: sorted(names.get(x, x) for x in k)):
        v = pairs[k]
        hours = collections.defaultdict(list)
        for t, m in v:
            hours[int((t - first) // HOUR)].append(m)
        jump, q = 0, []
        for t, m in v:
            if q and t - q[-1][0] < 60 and abs(m - q[-1][1]) > 0.5:
                jump += 1
            q = [(t, m)]
        a = [m for _, m in v]
        nm = "%s-%s" % tuple(names.get(x, x) for x in k)
        real = tape.get(nm) or tape.get("-".join(reversed(nm.split("-"))))
        mid = statistics.median(a)
        print(
            "  %-10s %s | %.2f to %.2f, %d jumps in %d%s"
            % (
                nm,
                " ".join("%.2f" % statistics.median(hours[h]) for h in sorted(hours)),
                pct(a, 5),
                pct(a, 95),
                jump,
                len(a),
                "; tape %.2f, median %+.2f off" % (real, mid - real) if real else "",
            )
        )


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("run")
    ap.add_argument("--names", default="")
    ap.add_argument("--tape", default="")
    a = ap.parse_args()
    os.chdir(os.environ.get("BUILD_WORKING_DIRECTORY", "."))  # bazel run starts elsewhere
    names = {v.lower(): k for k, v in (x.split("=") for x in a.names.split(",") if x)}
    tape = {k: float(v) for k, v in (x.split("=") for x in a.tape.split(",") if x)}
    logs = sorted(glob.glob(os.path.join(a.run, "board*.log")))
    if not logs:
        print("no recordings in %s" % a.run)
        return 1
    for p in logs:
        b = Board(p)
        board_page(b)
    r = os.path.join(a.run, "ranges.jsonl")
    if os.path.exists(r):
        range_page(r, names, tape)
    if len(logs) == 1:
        print("\nHow far the boards' clocks really are apart can't be seen with one board's log.")
    return 0


if __name__ == "__main__":
    run(main)
