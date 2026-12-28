#!/usr/bin/env python3
"""TEST ONLY: what a restart does to the measured ranges, and a first offset and scale.

    python3 offsets.py run-02 [run-03 ...] --names 3=1a2b,A=3c4d,B=5e6f

Reads each run folder of minilab.py record (the console of the board on USB) and, if there,
its ranges.jsonl (update.py ranges: all pairs). Time is cut wherever a board restarts or a
distance is noted ("3-A 1.00 m, 3-B 2.00 m" in --note or typed while recording); each piece
gives one mean per pair.

Jump of a restart of board X with the others Y and Z:
  board share = sqrt(mean of jump XY * jump XZ)     what both of X's pairs do together
  pair share  = sqrt(mean of (jump XY - jump XZ)^2 / 2)   what each does alone, noise included
  control     = jump YZ                   nothing restarted there: drift and noise
The squares of the two shares add up to the square of a pair's jump. (Independent jumps of the
two pairs give a board share near 0; it takes many restarts to tell a small one from chance.)
One position can't split the standing offsets that way (three pairs, three boards: a board-only
answer always fits), only their changes. Offset and scale need two or more distances.
"""
from __future__ import annotations

import argparse
import glob
import json
import math
import os
import re
import statistics as st
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from minilab import Rec, num  # noqa: E402

DIST = re.compile(r"(\w+)\s*-\s*(\w+)\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*(cm|m)\b")


def pair(a: str, b: str) -> tuple:
    return tuple(sorted((a, b)))


def load(run: str, names: dict) -> tuple[dict, list, list]:
    """({pair: [(second, metres)]}, [(second, board restarted)], [(second, {pair: metres})])."""
    ids = {v: k for k, v in names.items()}
    ids.update({k: k for k in names})
    name = lambda i: ids.get(i, i)  # noqa: E731
    data: dict = {}
    cuts, tape, seen = [], [], set()
    for p in sorted(glob.glob(os.path.join(run, "board*.log"))):
        r = Rec(p)
        for me in r.ids:
            cuts += [(t / 1e6, name(me)) for t, _ in r.resets]
            seen.add(name(me))
        for (_, me, peer), e in r.ranges.items():
            data.setdefault(pair(name(me), name(peer)), []).extend(
                (x[0] / 1e6, x[1][0] / 1000) for x in e if x[1][2] >= 8
            )
    f = os.path.join(run, "ranges.jsonl")
    up: dict = {}
    if os.path.exists(f):
        last: dict = {}
        own = set(data)
        for x in open(f, encoding="utf-8"):
            r = json.loads(x)
            for p in r.get("pairs", []):
                k = pair(name(p["from"]), name(p["to"]))
                at = r["t"] - p["age_ms"] / 1000
                key = (p["from"], p["to"])
                if k in own or at - last.get(key, 0) < 5:
                    continue  # the console has it finer; or the same report asked again
                last[key] = at
                data.setdefault(k, []).append((at, p["m"]))
            for m, u in r.get("members", {}).items():
                began = r["t"] - u["age_ms"] / 1000 - u["s"]
                if u["s"] and name(m) not in seen:
                    if m in up and began - up[m] > 15:
                        cuts.append((began, name(m)))
                    up[m] = began if m not in up or began - up[m] > 15 else up[m]
    f = os.path.join(run, "notes.txt")
    if os.path.exists(f):
        for x in open(f, encoding="utf-8"):
            t, _, s = x.partition(" ")
            d = {
                pair(name(a), name(b)): float(v.replace(",", ".")) / (100 if u == "cm" else 1)
                for a, b, v, u in DIST.findall(s)
            }
            if d:
                tape.append((num(t, 0) / 1e6, d))
    return data, sorted(cuts), tape


def pieces(data: dict, cuts: list, tape: list, settle: float) -> list:
    """[{what, start, dist, mean{pair}, se{pair}, n{pair}}] in order."""
    ts = [t for v in data.values() for t, _ in v]
    if not ts:
        return []
    marks = [(min(ts) - settle, "begin")] + cuts + [(t, "moved") for t, _ in tape]
    marks.sort()
    out, dist = [], {}
    for i, (t, what) in enumerate(marks):
        end = marks[i + 1][0] if i + 1 < len(marks) else float("inf")
        for tt, d in tape:
            if tt <= t + 1e-6 or i == 0 and tt < end:
                dist = {**dist, **d}
        p = {"what": what, "t": t, "dist": dict(dist), "mean": {}, "se": {}, "n": {}}
        for k, v in data.items():
            x = [m for at, m in v if t + settle <= at < end]
            if len(x) < 4:
                continue
            q = max(1, len(x) // 4)  # neighbours in time share exchanges: quarters, not samples
            qs = [st.fmean(x[j : j + q]) for j in range(0, q * 4, q)]
            p["mean"][k], p["se"][k], p["n"][k] = st.fmean(x), st.stdev(qs) / 2, len(x)
        out.append(p)
    return out


def jumps(ps: list) -> list:
    """[(board, {pair: jump}, control jump or None)] for each restart between two good pieces."""
    out, last = [], None
    since: list = []
    for p in ps:
        since.append(p["what"])
        if len(p["mean"]) < 2:
            continue
        who = {w for w in since if w not in ("begin", "moved")}
        if last and "moved" not in since and len(who) == 1:
            x = who.pop()
            d = {k: p["mean"][k] - last["mean"][k] for k in p["mean"] if k in last["mean"]}
            mine = {k: v for k, v in d.items() if x in k}
            rest = [v for k, v in d.items() if x not in k]
            if len(mine) == 2:
                out.append((x, mine, rest[0] if rest else None))
        last, since = p, []
    return out


def rms(x: list) -> float:
    return math.sqrt(st.fmean([v * v for v in x])) if x else float("nan")


def shares(js: list) -> dict:
    out = {}
    for x in sorted({j[0] for j in js}):
        m = [list(j[1].values()) for j in js if j[0] == x]
        out[x] = {
            "restarts": len(m),
            "jump": rms([v for a in m for v in a]),
            "board": math.sqrt(max(0.0, st.fmean([a * b for a, b in m]))),
            "pair": rms([a - b for a, b in m]) / math.sqrt(2),
            "control": rms([j[2] for j in js if j[0] == x and j[2] is not None]),
        }
    return out


def fit(ps: list) -> tuple | None:
    """(scale, its standard error, {pair: offset}, residual rms) of range = scale * distance +
    offset, one offset per pair and stretch without a restart; None with one distance only."""
    groups: dict = {}
    era = 0
    for p in ps:
        era += p["what"] not in ("begin", "moved")
        for k, m in p["mean"].items():
            if k in p["dist"]:
                groups.setdefault((k, era), []).append((p["dist"][k], m))
    sxx = sxy = 0.0
    rest, used = [], 0
    for g in groups.values():
        dx, dy = st.fmean([a for a, _ in g]), st.fmean([b for _, b in g])
        sxx += sum((a - dx) ** 2 for a, _ in g)
        sxy += sum((a - dx) * (b - dy) for a, b in g)
    if sxx < 0.05:
        return None
    s = sxy / sxx
    off: dict = {}
    for (k, _), g in groups.items():
        o = st.fmean([b - s * a for a, b in g])
        off.setdefault(k, []).append(o)
        rest += [b - s * a - o for a, b in g]
        used += len(g) - 1
    free = used - 1
    sd = math.sqrt(sum(v * v for v in rest) / free) if free > 0 else float("nan")
    return s, sd / math.sqrt(sxx), {k: st.fmean(v) for k, v in off.items()}, sd


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("run", nargs="+")
    ap.add_argument("--names", default="", help="3=1a2b,A=3c4d,B=5e6f (ids from MESH INFO)")
    ap.add_argument("--settle", type=float, default=45, help="seconds left out after each cut")
    a = ap.parse_args()
    names = dict(x.split("=") for x in a.names.split(",") if x)
    ps, js = [], []
    for run in a.run:
        one = pieces(*load(run, names), a.settle)
        js += jumps(one)
        ps += one
    keys = sorted({k for p in ps for k in p["mean"]})
    print("metres, raw; mean +- its standard error per piece\n%-10s" % "after", end="")
    print("".join("%18s" % "-".join(k) for k in keys))
    for p in ps:
        cell = lambda k: (  # noqa: E731
            "%+.2f +-%.2f" % (p["mean"][k], p["se"][k]) if k in p["mean"] else "-"
        )
        print("%-10s" % p["what"] + "".join("%18s" % cell(k) for k in keys))
    print("\nJumps at restarts (rms, m)")
    for x, v in shares(js).items():
        print(
            "board %s, %d restarts: jump of one pair %.3f = board share %.3f and pair share %.3f; "
            "control pair %.3f" % (x, v["restarts"], v["jump"], v["board"], v["pair"], v["control"])
        )
        if v["restarts"] < 10:
            print("  fewer than 10 restarts: only a first impression")
    if not js:
        print("none with both of the board's pairs measured before and after")
    f = fit(ps)
    print("\nOffset and scale")
    if f is None:
        print("no: needs the same pair at two or more noted distances")
        for k in keys:
            c = [p["mean"][k] - p["dist"][k] for p in ps if k in p["mean"] and k in p["dist"]]
            if c:
                sd = st.stdev(c) if len(c) > 1 else 0
                print(
                    "%s: offset %+.2f m if the scale is 1, varies by %.2f"
                    % ("-".join(k), st.fmean(c), sd)
                )
    else:
        print(
            "scale %.3f +- %.3f, left over %.2f m (one offset per pair and start)"
            % (f[0], f[1], f[3])
        )
        for k, o in sorted(f[2].items()):
            print("%s: offset %+.2f m (mean over the starts)" % ("-".join(k), o))
    return 0


if __name__ == "__main__":
    sys.exit(main())
