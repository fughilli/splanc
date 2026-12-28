#!/usr/bin/env python3
"""TEST ONLY: what rhythm the microphone's onsets (@O) of a recording really hold.

    python3 onsets.py run-07 [--bpm 120]

Per board: how alike the onsets are to themselves 150 to 1200 ms later (the strongest lags),
for all bands, the bass band, and their sum (what the tempo search gets). Then the average
onset around the moments the board's own light came on (@F), and the gaps in the record.
"""

from __future__ import annotations

import argparse
import glob
import os
import statistics as st


def read(path: str):
    """({hop time in 10 ms: (all, bass)}, light-on times in the same clock, gaps)"""
    hops, lights, gaps, last = {}, [], [], None
    for line in open(path, encoding="utf8", errors="replace"):
        if "@O " in line:
            f = line.split("@O ", 1)[1].split()
            if len(f) < 4 or len(f[2]) != len(f[3]) or len(f[2]) % 4:
                continue
            try:
                t = int(f[0])
                a, b = ([int(x[i : i + 4], 16) / 256 for i in range(0, len(x), 4)] for x in f[2:4])
            except ValueError:
                continue
            if last is not None and abs(t - last) > 5000:
                gaps.append((last, t - last))
            for i, v in enumerate(zip(a, b)):
                hops[round(t / 10000) + i] = v
            last = t + 10000 * len(a)
        elif "@F " in line:
            f = line.split("@F ", 1)[1].split()
            if len(f) >= 2 and f[1].lstrip("-").isdigit():
                lights.append(int(f[1]))  # mesh time, like @O
    return hops, lights, gaps


def alike(x: list, lag: int) -> float:
    """Autocorrelation with hops that are missing (None) left out."""
    have = [v for v in x if v is not None]
    m, var = st.mean(have), st.pvariance(have)
    p = [(a - m) * (b - m) for a, b in zip(x[lag:], x) if a is not None and b is not None]
    return sum(p) / len(p) / var if p and var else 0.0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("run")
    ap.add_argument("--bpm", type=float, help="what was played")
    a = ap.parse_args()
    for path in sorted(glob.glob(os.path.join(a.run, "board*.log"))):
        hops, lights, gaps = read(path)
        name = os.path.basename(path)
        if len(hops) < 1000:
            print(name, "too few onsets:", len(hops))
            continue
        lo, hi = min(hops), max(hops)
        rows = [hops.get(i) for i in range(lo, hi + 1)] if hi - lo < 10**6 else []
        print(
            "%s: %d s, %d%% of the hops recorded"
            % (name, len(rows) / 100, 100 * len(hops) / max(len(rows), 1))
        )
        for what, f in (("all bands", lambda v: v[0]), ("bass", lambda v: v[1]), ("sum", sum)):
            x = [None if v is None else f(v) for v in rows]
            if len({v for v in x if v is not None}) < 2:
                print("  %-9s constant" % what)
                continue
            r = {lag: alike(x, lag) for lag in range(15, 121)}
            top = [k for k in r if r[k] >= max(r.get(k - 1, -1), r.get(k + 1, -1))]
            top = sorted(top, key=lambda k: -r[k])[:6]
            text = ", ".join("%d ms %.2f" % (10 * k, r[k]) for k in top)
            want = round(6000 / a.bpm) if a.bpm else 0
            if want in r:
                text += " | played %d ms: %.2f" % (10 * want, r[want])
            print("  %-9s strongest: %s" % (what, text))
        near = {}
        for t in lights:
            for d in range(-10, 40):
                v = hops.get(round(t / 10000) + d)
                if v is not None:
                    near.setdefault(d, []).append(v[0])
        if len(lights) > 20 and near:
            base = st.mean(v[0] for v in hops.values())
            peak = sorted(near, key=lambda d: -st.mean(near[d]))[:4]
            text = ", ".join(
                "%+d ms %.1fx" % (10 * d, st.mean(near[d]) / base if base else 0) for d in peak
            )
            print(
                "  around its own light (%d flashes), onset against the average: %s"
                % (len(lights), text)
            )
        apart = [(q[0] - p[0]) / 1000 for p, q in zip(gaps, gaps[1:])]
        if gaps:
            text = " (typically %d ms long, %d ms apart)" % (
                st.median(abs(g[1]) for g in gaps) / 1000,
                st.median(apart) if apart else 0,
            )
            print("  gaps in the record: %d%s" % (len(gaps), text))


if __name__ == "__main__":
    main()
