#!/usr/bin/env python3
"""TEST ONLY: the single ranging exchanges behind each range: one heap or several, and do they
move with the signal strength?

    python3 dist.py run-01 [run-02 ...]

Per start and pair of the board on USB: percentiles and a histogram of the single exchanges
(raw metres), the clock states (39 instead of 41 is worth 1.6 to 2.6 m), the median per signal
strength (the last RSSI printed within 1 s) and per 30 s.
"""
from __future__ import annotations

import bisect
import collections
import glob
import os
import re
import statistics as st
import sys

M = 299.792458 / 640 / 2


def pct(x: list, p: float) -> float:
    x = sorted(x)
    return x[min(len(x) - 1, int(p * len(x)))]


def load(path: str) -> tuple:
    ex: dict = collections.defaultdict(list)
    nb: dict = collections.defaultdict(list)
    drops: dict = {}
    boot, me = 0, "?"
    with open(path, encoding="utf-8", errors="replace") as f:
        for x in f:
            t, _, s = x.partition(" ")
            if not t.isdigit():
                continue
            sec = int(t) / 1e6
            if "[boot] reset_reason=" in s:
                boot += 1
            elif "[mesh] info id=" in s:
                me = s.split("info id=", 1)[1].split()[0]
            elif "@E " in s:
                f15 = s[s.index("@E ") :].split()
                try:
                    if len(f15) == 15 and f15[12] == "0":
                        ex[(boot, f15[2])].append(
                            (sec, (int(f15[11]) / 4 - 1424.0) * M, f15[13] + "/" + f15[14])
                        )
                except ValueError:
                    pass
            elif "[mesh] nb id=" in s:
                m = re.search(r"nb id=(\w+) .*?\brssi=(-?\d+)", s)
                if m:
                    nb[m[1]].append((sec, int(m[2])))
            elif "@H " in s:
                f9 = s[s.index("@H ") :].split()
                if len(f9) == 9 and f9[7].isdigit():
                    a = drops.setdefault(boot, [int(f9[7]), 0])
                    a[1] = int(f9[7])
    return me, ex, nb, drops


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1].startswith("-"):
        print(__doc__)
        return 2
    for run in sys.argv[1:]:
        for path in sorted(glob.glob(os.path.join(run, "board*.log"))):
            me, ex, nb, drops = load(path)
            print("== %s  me %s" % (path, me))
            for b, (first, last) in sorted(drops.items()):
                print(
                    "start %d: %d records lost while recording (%d before it)"
                    % (b, last - first, first)
                )
            for (b, peer), v in sorted(ex.items()):
                m = [x[1] for x in v]
                if len(m) < 30:
                    continue
                ph = collections.Counter(x[2] for x in v)
                print(
                    "start %d %s->%s: %d exchanges, clock states %s"
                    % (b, me, peer, len(m), dict(ph))
                )
                ps = (0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99)
                print(
                    "  "
                    + "  ".join("p%g %.2f" % (100 * p, pct(m, p)) for p in ps)
                    + "  sd %.2f" % st.pstdev(m)
                )
                h = collections.Counter(round(x * 2) / 2 for x in m)
                top = max(h.values())
                for k in sorted(h):
                    if h[k] >= len(m) / 200:
                        print("  %+6.1f m %5d %s" % (k, h[k], "#" * max(1, 50 * h[k] // top)))
                at = [x[0] for x in nb[peer]]
                by: dict = collections.defaultdict(list)
                for t, r, _ in v:
                    i = bisect.bisect(at, t)
                    c = [j for j in (i - 1, i) if 0 <= j < len(at) and abs(at[j] - t) < 1]
                    if c:
                        j = min(c, key=lambda j: abs(at[j] - t))
                        by[nb[peer][j][1] // 3 * 3].append(r)
                print(
                    "  median by RSSI: "
                    + "  ".join(
                        "%d: %.2f (%d)" % (k, pct(x, 0.5), len(x))
                        for k, x in sorted(by.items())
                        if len(x) >= 20
                    )
                )
                w: dict = collections.defaultdict(list)
                for t, r, _ in v:
                    w[int((t - v[0][0]) // 30)].append(r)
                print(
                    "  median per 30 s: "
                    + " ".join("%.2f" % pct(x, 0.5) for _, x in sorted(w.items())[:40])
                )
    return 0


if __name__ == "__main__":
    sys.exit(main())
