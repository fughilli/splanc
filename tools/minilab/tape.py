"""TEST ONLY: evaluates the tape measurement, step by step, by the rule written down before any data.

    bazel run //tools/minilab:tape -- FOLDER [--ids 3=0b1c,A=2d3e,B=4f50] [--long 1.0]
                                      [--sides 2=2.00,2.01,1.99] [--skip 3]

FOLDER holds the walks tape-1-hop to tape-6-hop (hop.py --csi --out ...), as many as there are so far. The plan:
0.50, 2.00, 2.00, 0.50, 0.50, 2.00 m at places 1, 1, 2, 2, 3, 3. --long: the long side, if not 2.00 m. --sides:
a step's three real lengths (3 to A, A to B, B to 3) if they aren't the plan's. Without --ids the lamps are 3, A, B in
the order of the addresses given to hop.py.

A step is evaluated once and kept in its folder (tape.json), so each later call only takes the new one.
"""

import argparse
import collections
import json
import os
import struct

import numpy as np
from records import Unreadable, run

C = 0.299792458  # m/ns
STEP = 0.3125e-3  # GHz between two carriers
KA = np.r_[-26:0, 1:27]
SC = KA * STEP
W0 = 2 * np.pi
RAW = 640.0
ZERO_RAW, M_PER_RAW = 1424.0, 0.2342
GAP_MS = 6.0  # two frames of one product are at most this far apart
MIN_VISITS, MIN_CHANNELS = 3, 9
VISIT_S = 0.4
SAME_VISITS = 40  # a stamp and a response this many visits apart (16 s) can still be one frame's
OK_M = 0.30
PLAN = ((0, 1), (1, 1), (1, 2), (0, 2), (0, 3), (1, 3))  # (long side?, place)
PAIRS = (("3", "A"), ("A", "B"), ("B", "3"))
VERSION = 7


def wrap(a):
    return np.angle(np.exp(1j * np.asarray(a)))


def u32(a):
    return (a + 2**31) % 2**32 - 2**31


# -- reading a walk -----------------------------------------------------------------------------


def read_lamp(path: str) -> tuple:
    """One lamp's datagrams -> channel responses [(visit, channel, sender, seq, values)] and stamps."""
    with open(path, "rb") as f:
        d = f.read()
    o, parts, size, chan, ex, visit = 0, collections.defaultdict(dict), {}, {}, [], 0
    while o + 2 <= len(d):
        n = struct.unpack_from("<H", d, o)[0]
        g = d[o + 2 : o + 2 + n]
        o += 2 + n
        if g[:2] == b"LC" and len(g) >= 10:
            v, at, tot = struct.unpack_from("<HHH", g, 2)
            parts[v][at], size[v], chan[v], visit = g[10:], tot, g[8], v
        elif g[:2] == b"LX" and len(g) >= 4 + 32 * g[2]:
            for k in range(g[2]):
                peer, seq, c, bad, ppb, t1, s1, t2, s2, span, turn = struct.unpack_from(
                    "<HHBBhIiIiII", g, 4 + 32 * k
                )
                far = (span - turn * (1 - ppb * 4e-9) - ZERO_RAW) * M_PER_RAW
                far = None if bad else far
                ex.append((peer, seq, c, ppb * 4, t1 + s1 / RAW, t2 + s2 / RAW, visit, far))
    rec = []
    for v, q in parts.items():
        b = b"".join(q[a] for a in sorted(q))
        if len(b) != size[v]:
            continue  # a datagram of this visit got lost
        a = 0
        while a + 48 <= len(b):
            ln = struct.unpack_from("<H", b, a)[0]
            if ln == 0 or a + 48 + ln > len(b):
                break
            if ln == 128:
                iq = np.frombuffer(b[a + 48 : a + 176], np.int8).astype(float)
                seq = struct.unpack_from("<H", b, a + 4)[0] >> 4
                rec.append((v, chan[v], b[a + 2] << 8 | b[a + 3], seq, iq[1::2] + 1j * iq[::2]))
            a += 48 + ((ln + 3) & ~3)
    if not rec or not ex:
        raise Unreadable(
            "%s: %d bytes, %d channel responses and %d exchanges found. Either the board sent nothing or this is "
            "another format. NOTHING CAN BE SAID about this step; repeat it only after main has looked at it."
            % (path, len(d), len(rec), len(ex))
        )
    return rec, ex


def owners(lamps: list) -> list:
    """A lamp doesn't name itself: it is the one the others measured to and it didn't. (Not from the responses: a
    lamp of another mesh nearby is heard, too.)"""
    heard = [{e[0] for e in ex} for _, ex in lamps]
    every = set().union(*heard) if heard else set()
    return [next(iter(every - h)) if len(every - h) == 1 else None for h in heard]


# -- phase per visit ----------------------------------------------------------------------------


def products(lamps: list, own: list) -> dict:
    """pair (a < b) -> visits [(visit, channel, gaps ms, products, clock rate ppb)]: the responses of two frames, one
    each way, multiplied (their radios' unknown phases cancel but for the clock rate times the gap).
    """
    ex = collections.defaultdict(list)
    for i, (_, e) in enumerate(lamps):
        for peer, seq, c, ppb, t1, t2, near, _ in e:
            ex[(own[i], peer, c, seq & 0xFFF)].append((near, (t1, t2, ppb)))
    car, rows = np.r_[0:32, -32:0], collections.defaultdict(list)
    use = [int(np.flatnonzero(car == k)[0]) for k in KA]
    for i, (rec, _) in enumerate(lamps):
        for v, ch, snd, seq, h in rec:
            # The frame counter (12 bits) comes round about every minute or two: the stamp of the same time.
            q = min(
                ex.get((snd, own[i], ch, seq & 0xFFF), ()),
                key=lambda x: abs(x[0] - v),
                default=None,
            )
            if q and abs(q[0] - v) <= SAME_VISITS and own[i] is not None:
                rows[(v, ch, frozenset((snd, own[i])))].append((snd, q[1], h[use]))
    out = collections.defaultdict(list)
    for (v, ch, pr), q in sorted(rows.items(), key=lambda x: x[0][:2]):
        if len(pr) != 2:
            continue
        a, b = sorted(pr)
        gaps, prod = [], []
        rate = [x[1][2] for x in q if x[0] == a]
        for s1, (t1, _, _), h in q:
            if s1 != a:
                continue
            for s2, (_, w2, _), h2 in q:
                d = u32(w2 - t1) * 1e-3
                if s2 == b and abs(d) <= GAP_MS:
                    gaps.append(d)
                    prod.append(h * h2)
        if gaps:
            out[(a, b)].append((v, ch, np.array(gaps), np.array(prod), float(np.median(rate))))
    return out


NEXT = np.flatnonzero(np.diff(KA) == 1)


def level(s: np.ndarray) -> np.ndarray:
    """Takes the slope along the carriers (the arrival times) out of every row."""
    w = np.angle((s[:, NEXT + 1] * s[:, NEXT].conj()).sum(1))
    return s * np.exp(-1j * w[:, None] * KA[None])


def per_visit(visits: list) -> tuple:
    """-> [(channel, 52 values, their slope as a number, visit)] of the usable visits, the clock rate's sign, the
    scatter between visits of one channel (degrees, modulo half a turn)."""
    rates = [x[4] for x in visits]
    good = [x for x in visits if len(x[2]) >= 3 and np.ptp(x[2]) > 1.0]
    if len(good) < 10:
        return [], 0, float("nan")
    med = np.median(rates)
    phase = [np.angle(level(x[3]).sum(1)) for x in good]

    def rot(c, r, g):
        return 2 * np.pi * (2407 + 5 * c) * 1e6 * r * 1e-9 * g * 1e-3

    _, sg, d0 = max(
        (
            sum(
                abs(np.exp(1j * (p + s * rot(x[1], med + d, x[2]))).sum())
                for x, p in zip(good, phase)
            ),
            s,
            d,
        )
        for s in (1, -1)
        for d in range(-150, 151, 3)
    )
    tries, out = np.arange(-60, 61, 1.0), []
    for (v, c, g, prod, _), p in zip(good, phase):
        turn = np.exp(1j * sg * rot(c, 1.0, g)[None] * tries[:, None])
        z = (np.exp(1j * (p + sg * rot(c, med + d0, g)))[None] * turn).mean(1)
        r = tries[(abs(z) - (tries / 60) ** 2 * 0.05).argmax()]
        s = level(prod * np.exp(1j * sg * rot(c, med + d0 + r, g))[:, None])
        acc = (s / abs(prod).mean(1, keepdims=True)).sum(0)
        out.append(
            (
                c,
                acc / abs(acc).max(),
                complex((prod[:, NEXT + 1] * prod[:, NEXT].conj()).sum()),
                v,
            )
        )
    spread = []
    for c in range(1, 12):
        t = np.array([np.angle(a.sum()) for k, a, *_ in out if k == c])
        if len(t) >= 3:
            m = min(max(abs(np.exp(2j * t).mean()), 1e-9), 1 - 1e-9)
            spread.append(np.degrees(np.sqrt(-2 * np.log(m))) / 2)
    return out, sg, float(np.median(spread)) if spread else float("nan")


def per_channel(visits: list, sg: int) -> dict:
    """channel -> (52 values, visits): the visits' mean with half turns taken out. sg +1: the values are conjugated.
    What a channel's slope differs from the others' is left in: that is the room, the common part is unknown.
    """
    out, slopes = {}, {}
    for c in range(1, 12):
        a = [x for k, x, *_ in visits if k == c]
        if len(a) < MIN_VISITS:
            continue
        th = np.array([np.angle(x.sum()) for x in a])
        m = np.angle(np.exp(2j * th).mean()) / 2
        s = sum(
            x * np.exp(-1j * (np.pi if abs(wrap(t - m)) > np.pi / 2 else 0)) for x, t in zip(a, th)
        )
        out[c] = (s, len(a))
        slopes[c] = sum(x[2] for x in visits if x[0] == c)
    mean = np.angle(sum(w / abs(w) for w in slopes.values())) if slopes else 0.0
    for c, (s, n) in out.items():
        s = s * np.exp(1j * wrap(np.angle(slopes[c]) - mean) * KA)
        out[c] = (s.conj() if sg > 0 else s, n)
    return out


# -- band and first path (mini/rangesim six.py, eleven.py) ----------------------------------------


def overlap(step: int) -> tuple:
    s, at = 16 * step, {int(k): i for i, k in enumerate(KA)}
    ia = [j for j, k in enumerate(KA) if int(k) - s in at]
    return ia, [at[int(KA[j]) - s] for j in ia]


def join(ch: dict, blind: bool) -> tuple:
    """The channels put together on their shared carriers -> frequencies, band, each channel's phase beyond the shape.
    blind: the measured phases don't place the band (second analysis)."""
    cs = sorted(ch)
    p = [ch[c][0].copy() for c in cs]
    m = len(p)
    shared = []
    for i in range(m - 1):
        ia, ib = overlap(cs[i + 1] - cs[i])
        shared.append((ia, ib, p[i][ia] * p[i + 1][ib].conj()))
    base = np.array([np.angle(r.sum()) for _, _, r in shared])
    wide = W0 * 5e-3 * np.diff(cs)  # radians a ns, from one channel to the next one there is
    slope = 0.0
    if not blind:
        # The mean delay turns the phase from channel to channel: the slope all steps agree on, whatever half
        # turns are in them. Beyond the range of DELAYS it would be the next turn.
        slope = float(
            DELAYS[np.cos(2 * (base[:, None] - wide[:, None] * DELAYS[None])).sum(0).argmax()]
        )
    a, b = np.zeros((2 * m, 2 * m)), np.zeros(2 * m)
    for i, c in enumerate(cs):
        tight = np.radians(max(20 / np.sqrt(ch[c][1]), 3))
        a[i, i] += 1 / 100.0**2 if blind else 1 / tight**2
        level_w = (1 / 300.0) ** 2 if blind else 1 / 400.0
        a[m + i, m + i] += level_w
        b[m + i] -= level_w * slope
    half = 0.0
    for i, (ia, ib, r0) in enumerate(shared):
        r = base[i] + np.angle(r0 * np.exp(-1j * base[i]))
        w = abs(r0) / abs(r0).mean() / 0.06**2
        if not blind:
            off = float(wrap(base[i] - wide[i] * slope))
            turn = np.pi * np.sign(off) if abs(off) > np.pi / 2 else 0.0
            half += 0.0 if turn == 0.0 else np.pi
            r = r - base[i] + wide[i] * slope + off - turn
            if half % (2 * np.pi):
                p[i + 1] = -p[i + 1]
        j = np.zeros((len(ia), 2 * m))
        j[:, i], j[:, i + 1] = 1, -1
        j[:, m + i], j[:, m + i + 1] = -W0 * SC[ia], W0 * SC[ib]
        a += (j.T * w) @ j
        b += (j.T * w) @ r
    u = np.linalg.solve(a, b)
    ix = [np.round((2.407 + 5e-3 * c + SC - 2.4) / STEP).astype(int) for c in cs]
    lo, hi = min(i.min() for i in ix), max(i.max() for i in ix)
    s, k = np.zeros(hi - lo + 1, complex), np.zeros(hi - lo + 1)
    # The receiver sets its gain anew on every channel: the shared carriers give the channels' levels, too.
    gain = [1.0]
    for i in range(m - 1):
        ia, ib = overlap(cs[i + 1] - cs[i])
        x, y = abs(p[i][ia]), abs(p[i + 1][ib])
        gain.append(gain[-1] * float((x * y).sum() / (y * y).sum()))
    for i in range(m):
        s[ix[i] - lo] += gain[i] * p[i] * np.exp(1j * (W0 * SC * u[m + i] - u[i]))
        k[ix[i] - lo] += 1
    ok = k > 0
    return 2.4 + np.arange(lo, hi + 1)[ok] * STEP, s[ok] / k[ok], dict(zip(cs, u[:m]))


def root(s: np.ndarray) -> np.ndarray:
    """Square root along the band; of the two signs the one that continues the last two values."""
    h = np.sqrt(s.astype(complex))
    for k in range(1, len(h)):
        p = h[k - 1] if k < 3 else 2 * h[k - 1] - h[k - 2]
        if (h[k] * p.conj()).real < 0:
            h[k] *= -1
    return h


DELAYS = np.arange(-25, 75, 0.1)  # ns, both ways: a mean delay of -4 to 11 m
GRID = np.arange(-1, 32, 0.1)


def first_path(f: np.ndarray, y: np.ndarray, kmax: int = 5) -> float:
    """Few paths with continuous delays, their number by BIC, implausibly large cancelling gains refused; metres."""
    q = len(f) // 4 * 4
    f, y = f[:q].reshape(-1, 4).mean(1), y[:q].reshape(-1, 4).mean(1)
    fc, n = f - f.mean(), len(f)

    def e_of(t):
        return np.exp(-1j * W0 * fc[:, None] * np.asarray(t)[None] / C)

    def ev(t):
        m = e_of(t)
        g = np.linalg.solve(m.conj().T @ m + 1e-4 * n * np.eye(len(t)), m.conj().T @ y)
        r = y - m @ g
        return m, g, r, np.vdot(r, r).real

    def refine(t):
        t = np.array(t, float)
        m, g, r, e = ev(t)
        for _ in range(6):
            jc = np.c_[-1j * W0 / C * fc[:, None] * m * g[None], m, 1j * m]
            jr, k = np.r_[jc.real, jc.imag], len(t)
            a = jr.T @ jr
            a[np.diag_indices(3 * k)] += 1e-4 * n * (abs(g).max() ** 2 if k else 1)
            d = np.clip(np.linalg.solve(a, jr.T @ np.r_[r.real, r.imag])[:k], -0.5, 0.5)
            s = 1.0
            for _ in range(3):
                new = ev(t + s * d)
                if new[3] < e:
                    break
                s *= 0.3
            if new[3] >= e:
                break
            t = t + s * d
            stop = e - new[3] < 1e-4 * e
            m, g, r, e = new
            if stop:
                break
        return t, g, r, e

    y = y / np.sqrt(np.vdot(y, y).real / n)
    g0, top, r, t, best = e_of(GRID), abs(y).max(), y, [], (np.inf, None, None)
    for k in range(1, kmax + 1):
        if len(t):
            qq = np.linalg.qr(e_of(t))[0]
            b = g0 - qq @ (qq.conj().T @ g0)
            c = abs(r.conj() @ b) / np.maximum(np.linalg.norm(b, axis=0), 0.15 * np.sqrt(n))
        else:
            c = abs(r.conj() @ g0)
        t, g, r, e = refine(list(t) + [GRID[c.argmax()]])
        bic = 2 * n * np.log(e / n + 1e-3) + 3 * k * np.log(2 * n)
        if bic < best[0] and abs(g).max() < 1.6 * top:
            best = (bic, t.copy(), abs(g))
    _, t, a = best
    if t is None:
        return float("nan")
    return float(min(x for x, v in zip(t, a) if v >= 0.1 * a.max()))


SHIFTS = np.arange(-45, 45.01, 0.1)  # ns, both ways


def change(one: dict, two: dict) -> float:
    """Second analysis: change of distance between two walks of one pair; a constant phase per channel cancels."""
    both = {c for c in one if c in two}
    if len(both) < MIN_CHANNELS:
        return float("nan")
    f1, s1, u1 = join({c: one[c] for c in both}, True)
    f2, s2, u2 = join({c: two[c] for c in both}, True)
    k = np.array(sorted(both))
    du = np.array([u2[c] - u1[c] for c in k])
    q = abs(
        (np.exp(2j * du)[:, None] * np.exp(2j * W0 * 5e-3 * (k - 6)[:, None] * SHIFTS[None])).sum(0)
    )
    return first_path(f2, root(s2)) - first_path(f1, root(s1)) + C / 2 * float(SHIFTS[q.argmax()])


# -- jumps within a step ---------------------------------------------------------------------------

MIN_PIECE = 75  # visits (30 s)
JUMP_M, JUMP_DEG = 0.4, 25.0
GAIN_M, GAIN_DEG = 60.0, 80.0  # chance: about one a channel


def split(v, c, y, least_gain: float, size, least_size: float) -> list:
    """Visits from which on the level is another one: v visit, c channel, y one value a visit (complex: a direction).
    Every channel has a level of its own; the noise is what neighbouring visits of one channel differ by.
    """
    order = np.argsort(v, kind="stable")
    v, c, y = v[order], c[order], y[order]
    noise = {}
    for k in set(c.tolist()):
        q = y[c == k]
        if len(q) >= 6:
            d = np.diff(q)
            d = np.concatenate([d.real, d.imag]) if np.iscomplexobj(q) else d
            noise[k] = max(np.median(abs(d)) * 1.4826 / np.sqrt(2), 0.05)
    out: list = []

    def search(lo: int, hi: int) -> None:
        at = (v >= lo) & (v < hi)
        vv, cc, yy = v[at], c[at], y[at]
        best = (0.0, 0, 0.0)
        for t in range(lo + MIN_PIECE, hi - MIN_PIECE + 1, 5):
            gain, diff, left = 0.0, [], vv < t
            for k, s0 in noise.items():
                a, b = yy[left & (cc == k)], yy[~left & (cc == k)]
                if len(a) >= 3 and len(b) >= 3:
                    mid = np.mean if np.iscomplexobj(yy) else np.median
                    ma, mb = mid(a), mid(b)
                    gain += len(a) * len(b) / (len(a) + len(b)) * abs(ma - mb) ** 2 / s0**2
                    diff.append(size(ma, mb))
            if len(diff) >= 5 and gain > best[0]:
                best = (gain, t, abs(float(np.median(diff))))
        if best[0] > least_gain and best[2] >= least_size:
            out.append(best[1])
            search(lo, best[1])
            search(best[1], hi)

    if noise:
        search(int(v.min()), int(v.max()) + 1)
    # A cut found early may not be one any more between its final neighbours.
    out.sort()
    for t in list(out):
        i = out.index(t)
        lo, hi = ([-1] + out)[i], (out + [1 << 30])[i + 1]
        diff = []
        for k in noise:
            a, b = y[(c == k) & (v >= lo) & (v < t)], y[(c == k) & (v >= t) & (v < hi)]
            if len(a) and len(b):
                mid = np.mean if np.iscomplexobj(y) else np.median
                diff.append(size(mid(a), mid(b)))
        if abs(np.median(diff)) < least_size:
            out.remove(t)
    return out


def flight(lamps: list, own: list) -> dict:
    """pair -> rows (visit, channel, metres raw): the median of a visit, both directions together."""
    got, out = collections.defaultdict(list), collections.defaultdict(list)
    for i, (_, e) in enumerate(lamps):
        for x in e:
            if x[7] is not None and abs(x[7]) < 60:
                got[(tuple(sorted((own[i], x[0]))), x[6], x[2])].append(x[7])
    for (pr, v, c), y in got.items():
        out[pr].append((v, c, float(np.median(y))))
    return {pr: np.array(sorted(x)) for pr, x in out.items()}


def turned(a: complex, b: complex) -> float:
    return float(abs(np.degrees(np.angle(b * np.conj(a)))) / 2)


def pieces(far, use: list, sg: int) -> list:
    """The step cut where the time of flight or the phase changes its level; empty: neither does."""
    cuts: list = []
    if far is not None and len(far) >= 20:
        cuts += split(far[:, 0], far[:, 1], far[:, 2], GAIN_M, lambda a, b: b - a, JUMP_M)
    if len(use) >= 20:
        z = np.array([np.exp(2j * np.angle(x[1].sum())) for x in use])
        v, c = np.array([x[3] for x in use]), np.array([x[0] for x in use])
        for t in split(v, c, z, GAIN_DEG, turned, JUMP_DEG):
            if all(abs(t - q) > MIN_PIECE for q in cuts):
                cuts.append(t)
    if not cuts:
        return []
    seen = [x[3] for x in use] + ([] if far is None else far[:, 0].tolist())
    end, out = [int(min(seen)), *sorted(cuts), int(max(seen)) + 1], []
    for lo, hi in zip(end, end[1:]):
        lev, r = None, None
        if far is not None:
            x = far[(far[:, 0] >= lo) & (far[:, 0] < hi)]
            mid = [np.median(x[x[:, 1] == c][:, 2]) for c in set(x[:, 1])]
            lev = float(np.median(mid)) if mid else None
        ch = per_channel([u for u in use if lo <= u[3] < hi], sg)
        if len(ch) >= MIN_CHANNELS:
            f, s, _ = join(ch, False)
            r = first_path(f, root(s))
        out.append({"from_s": lo * VISIT_S, "to_s": hi * VISIT_S, "flight": lev, "reading": r})
    return out


def jumped(p: dict) -> bool:
    """A level changed within the step and the reading isn't shown to be the same on both sides of it."""
    r = [x["reading"] for x in p["pieces"]]
    return bool(r) and (any(x is None or not np.isfinite(x) for x in r) or max(r) - min(r) > OK_M)


# -- one step -------------------------------------------------------------------------------------


def evaluate(folder: str) -> dict:
    """One walk -> per pair the reading and how much data it stands on."""
    lamps = [read_lamp(os.path.join(folder, "csi-lamp%d.bin" % i)) for i in (1, 2, 3)]
    own, out = owners(lamps), {"version": VERSION, "own": [], "pairs": {}, "lamps": []}
    out["own"] = [None if o is None else "%04x" % o for o in own]
    for i in (1, 2, 3):
        try:
            with open(os.path.join(folder, "lamp%d.json" % i)) as f:
                x = json.load(f)
            out["lamps"].append(x["state"] | {"exchanges": len(x["exchanges"])})
            tof = collections.defaultdict(list)
            for _, c, peer, x4 in x["exchanges"]:
                tof[(peer, c)].append((x4 / 4 - 1424) * 0.2342)
            out.setdefault("tof", []).append(
                {
                    p: float(np.median([np.median(v) for (q, _), v in tof.items() if q == p]))
                    for p, _ in tof
                }
            )
        except (OSError, ValueError, KeyError):
            out["lamps"].append(None)
            out.setdefault("tof", []).append({})
    if None in own:
        return out
    far = flight(lamps, own)
    for (a, b), v in products(lamps, own).items():
        use, sg, spread = per_visit(v)
        ch = per_channel(use, sg)
        n = [sum(x[0] == c for x in use) for c in range(1, 12)]
        p = {"visits": n, "sign": int(sg), "spread_deg": spread, "reading": None}
        if len(ch) >= MIN_CHANNELS:
            f, s, _ = join(ch, False)
            p["reading"] = first_path(f, root(s))
        p["pieces"] = pieces(far.get((a, b)), use, sg)
        p["channels"] = {str(c): [x.real.tolist(), x.imag.tolist(), k] for c, (x, k) in ch.items()}
        out["pairs"]["%04x-%04x" % (a, b)] = p
    return out


TRIAL_MIN = (
    30  # exchanges and responses in every direction of a 90 s walk (seen on the rig: hundreds)
)


def trial(d: str, given: dict) -> int:
    """Does the whole chain deliver? Counts per direction; no distances, no rule."""
    lamps = [read_lamp(os.path.join(d, "csi-lamp%d.bin" % i)) for i in (1, 2, 3)]
    own, bad = owners(lamps), []
    if None in own:
        raise Unreadable("%s: not all three boards measured to each other (heard: %s)" % (d, own))
    name = {o: given.get("%04x" % o, x) for o, x in zip(own, ("3", "A", "B"))}
    if given and {"%04x" % o for o in own} != set(given):
        raise Unreadable(
            "%s: the boards are %s, not those in --ids" % (d, ["%04x" % o for o in own])
        )
    prod = products(lamps, own)
    for i, (rec, ex) in enumerate(lamps):
        with open(os.path.join(d, "lamp%d.json" % (i + 1))) as f:
            saved = len(json.load(f)["exchanges"])
        for o in own:
            if o != own[i]:
                sent = sum(e[0] == o for e in ex)
                heard = sum(r[2] == o for r in rec)
                print(
                    "  %s to %s: %d exchanges; responses of %s's frames at %s: %d"
                    % (name[own[i]], name[o], sent, name[o], name[own[i]], heard)
                )
                if min(sent, heard) < TRIAL_MIN:
                    bad.append("%s-%s" % (name[own[i]], name[o]))
        if saved == 0:
            bad.append("lamp%d.json" % (i + 1))
    for a in range(3):
        for b in range(a):
            n = len(prod.get(tuple(sorted((own[a], own[b]))), ()))
            print("  %s-%s: %d visits with both directions" % (name[own[b]], name[own[a]], n))
            if n < 10:
                bad.append("%s-%s together" % (name[own[b]], name[own[a]]))
    print(
        "TRIAL NOT GOOD, don't start step 1: too little from " + ", ".join(bad)
        if bad
        else "TRIAL GOOD"
    )
    return 2 if bad else 0


def cached(folder: str) -> dict:
    keep = os.path.join(folder, "tape.json")
    src = [os.path.join(folder, "csi-lamp%d.bin" % i) for i in (1, 2, 3)]
    try:
        if all(os.path.getmtime(keep) >= os.path.getmtime(x) for x in src):
            with open(keep) as f:
                r = json.load(f)
            if r["version"] == VERSION:
                return r
    except (OSError, ValueError, KeyError):
        pass
    r = evaluate(folder)
    with open(keep, "w") as f:
        json.dump(r, f)
    return r


def arrays(p: dict) -> dict:
    return {int(c): (np.array(x[0]) + 1j * np.array(x[1]), x[2]) for c, x in p["channels"].items()}


# -- the rule -------------------------------------------------------------------------------------


def verdict(reads: dict, long: float) -> tuple:
    """reads: (step, pair number) -> (reading or None, tape). The rule of the tape test; 18 readings."""
    err = {k: r - t for k, (r, t) in reads.items() if r is not None and np.isfinite(r)}
    zero = float(np.median(list(err.values()))) if err else float("nan")
    hit = {k for k, e in err.items() if abs(e - zero) <= OK_M}
    per_pair = [sum(k[1] == p for k in hit) for p in range(3)]
    side = [
        [r for (s, _), (r, _) in reads.items() if r is not None and PLAN[s - 1][0] == x]
        for x in (0, 1)
    ]
    tape = [
        np.median([t for (s, _), (_, t) in reads.items() if PLAN[s - 1][0] == x]) for x in (0, 1)
    ]
    grow = float(np.median(side[1]) - np.median(side[0])) if side[0] and side[1] else float("nan")
    want = float(tape[1] - tape[0])
    grows = abs(grow - want) <= (OK_M if long > 1.5 else 0.15)
    if len(hit) >= 12 and sum(n >= 4 for n in per_pair) >= 2 and grows:
        word = "WORKS"
    elif len(hit) <= 6:
        word = "DOESN'T WORK"
    else:
        word = "UNDECIDED"
    return word, zero, len(hit), per_pair, grow, want


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("folder")
    ap.add_argument("--ids", default="", help="3=id,A=id,B=id")
    ap.add_argument("--long", type=float, default=2.0)
    ap.add_argument("--sides", action="append", default=[], help="STEP=3A,AB,B3 in metres")
    ap.add_argument("--skip", type=int, action="append", default=[], help="leave a step out")
    ap.add_argument(
        "--trial", action="store_true", help="FOLDER is one short walk: does everything arrive?"
    )
    a = ap.parse_args()
    os.chdir(os.environ.get("BUILD_WORKING_DIRECTORY", "."))  # bazel run starts elsewhere
    real = {int(s.split("=")[0]): [float(x) for x in s.split("=")[1].split(",")] for s in a.sides}
    given = {v.lower(): k for k, v in (x.split("=") for x in a.ids.split(",") if x)}
    if a.trial:
        return trial(a.folder, {k.lower(): v for k, v in given.items()})
    steps, reads, missing, broken = {}, {}, [], 0
    for n in range(1, 7):
        d = os.path.join(a.folder, "tape-%d-hop" % n)
        if n in a.skip or not os.path.isdir(d):
            continue
        gone = [x for i in (1, 2, 3) for x in ("csi-lamp%d.bin" % i, "lamp%d.json" % i)]
        gone = [x for x in gone if not os.path.exists(os.path.join(d, x))]
        if gone:
            raise Unreadable(
                "%s: %s missing, the walk was not saved completely" % (d, ", ".join(gone))
            )
        r = steps[n] = cached(d)
        long, place = PLAN[n - 1]
        print("\n== Step %d: %.2f m, place %d" % (n, a.long if long else 0.5, place))
        if None in r["own"]:
            print("NOT USABLE: a board gave no data (heard: %s). Repeat this step." % r["own"])
            broken = 2
            continue
        name = given or dict(zip(r["own"], ("3", "A", "B")))
        if any(o not in name for o in r["own"]):
            print("these boards are not the ones in --ids: %s" % r["own"])
            return 1
        short, jumps = [], []
        for p, (x, y) in enumerate(PAIRS):
            tape = real[n][p] if n in real else (a.long if long else 0.5)
            q = next(
                (v for k, v in r["pairs"].items() if {name[i] for i in k.split("-")} == {x, y}),
                None,
            )
            bad = q is not None and jumped(q)
            reads[(n, p)] = (q["reading"] if q and not bad else None, tape)
            if bad:
                jumps.append("%s-%s" % (x, y))
            enough = q is not None and q["reading"] is not None
            if not enough:
                short.append("%s-%s" % (x, y))
            tof = [
                t.get(o)
                for t, i in zip(r["tof"], r["own"])
                for o in r["own"]
                if {name[i], name[o]} == {x, y}
            ]
            tof = [t for t in tof if t is not None]
            print(
                "  %s-%s tape %.2f m: %s; usable visits a channel %s, between visits %s deg; time of flight, raw %s"
                % (
                    x,
                    y,
                    tape,
                    (
                        "phase reads %+.2f m (no zero point yet)" % q["reading"]
                        if enough
                        else "TOO LITTLE DATA"
                    ),
                    "%d-%d" % (min(q["visits"]), max(q["visits"])) if q else "0",
                    "%.0f" % q["spread_deg"] if q else "-",
                    "%.2f m" % np.mean(tof) if tof else "-",
                )
            )
            for z in q["pieces"] if q else ():
                print(
                    "      %s %3.0f to %3.0f s: time of flight %s, phase %s"
                    % (
                        "JUMPED" if bad else "level changed, reading didn't;",
                        z["from_s"],
                        z["to_s"],
                        "-" if z["flight"] is None else "%.2f m" % z["flight"],
                        "too little data" if z["reading"] is None else "%+.2f m" % z["reading"],
                    )
                )
        away = [x["max_away_us"] / 1e3 if x else None for x in r["lamps"]]
        print(
            "  longest time off the home channel, ms: %s"
            % ", ".join("%.0f" % x if x else "?" for x in away)
        )
        if short or jumps:
            missing.append(n)
            why = ["too little data for " + ", ".join(short)] if short else []
            why += ["JUMPED within the step: " + ", ".join(jumps)] if jumps else []
            print("REPEAT STEP %d if there is time: %s" % (n, "; ".join(why)))
        else:
            print("STEP %d IS GOOD, go on." % n)
    done = sorted({n for n, _ in reads})
    if not done:
        print("no usable step in %s yet" % a.folder)
        return 2
    med = {
        x: [r for (s, _), (r, _) in reads.items() if PLAN[s - 1][0] == x and r is not None]
        for x in (0, 1)
    }
    if med[0] and med[1]:
        print(
            "\nSo far: the median reading grows by %+.2f m from the short to the long side, the tape by %.2f m."
            % (np.median(med[1]) - np.median(med[0]), a.long - 0.5)
        )
    if len(done) < 6:
        print("Steps so far: %s. No verdict before all six." % ", ".join(map(str, done)))
        return broken
    word, zero, hits, per_pair, grow, want = verdict(reads, a.long)
    print("\n== The rule: the phase method %s" % word)
    print(
        "  %d of 18 readings within %.2f m of the tape (3-A %d, A-B %d, B-3 %d of 6); zero point %+.2f m; "
        "the median grows by %+.2f m, the tape by %.2f m"
        % (hits, OK_M, *per_pair, zero, grow, want)
    )
    if missing:
        print(
            "  pairs with too little data or a jump count as misses: step %s"
            % ", ".join(map(str, missing))
        )
    print("\n== Second analysis (decided beforehand, never a pass of the rule)")
    diffs, by_place = [], {(x, pl): n + 1 for n, (x, pl) in enumerate(PLAN)}

    def pair_of(n, p):
        r = steps[n]
        nm = given or dict(zip(r["own"], ("3", "A", "B")))
        q = next(
            (v for k, v in r["pairs"].items() if {nm[i] for i in k.split("-")} == set(PAIRS[p])),
            None,
        )
        return arrays(q) if q and not jumped(q) else {}

    for p in range(3):
        row = [
            change(pair_of(by_place[(0, pl)], p), pair_of(by_place[(1, pl)], p)) for pl in (1, 2, 3)
        ]
        diffs += row
        print("  %s-%s changes by %s m" % (*PAIRS[p], ", ".join("%+.2f" % x for x in row)))
        for x in (0, 1):
            off = offset_spread([pair_of(by_place[(x, pl)], p) for pl in (1, 2, 3)])
            what = "long" if x else "short"
            print(
                "     channel offsets alike at the three places, %s side: %.0f deg rms (52 = chance)"
                % (what, off)
            )
    fin = [x for x in diffs if np.isfinite(x)]
    near = sum(abs(x - want) <= OK_M for x in fin)
    ok = bool(fin) and abs(np.median(fin) - want) <= OK_M and near >= 4
    print(
        "  median %+.2f m, %d of 9 within %.2f m of the tape's %.2f m: %s"
        % (
            np.median(fin) if fin else float("nan"),
            near,
            OK_M,
            want,
            "a fixed offset per channel, can be calibrated out" if ok else "not shown",
        )
    )
    return 0


def offset_spread(chs: list) -> float:
    """rms difference (degrees, modulo half a turn) of the channels' phases beyond the shape, line taken out, between
    the walks at three places."""
    u = []
    for ch in chs:
        if len(ch) >= MIN_CHANNELS:
            u.append(join(ch, True)[2])
    out = []
    for i in range(len(u)):
        for j in range(i):
            k = np.array(sorted(set(u[i]) & set(u[j])))
            d = np.array([u[i][c] - u[j][c] for c in k])
            q = np.exp(2j * d)[:, None] * np.exp(2j * W0 * 5e-3 * (k - 6)[:, None] * SHIFTS[None])
            z = q[:, abs(q.sum(0)).argmax()]
            out += (np.degrees(np.angle(z * np.exp(-1j * np.angle(z.sum())))) / 2).tolist()
    return float(np.sqrt(np.mean(np.square(out)))) if out else float("nan")


if __name__ == "__main__":
    run(main)
