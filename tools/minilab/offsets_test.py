"""offsets.py on made-up recordings whose board share, pair share and scale are known."""

import json
import random
import tempfile

import offsets

NAMES = {"3": "0003", "A": "000a", "B": "000b"}


def record(folder, restarts, board, pair, dist=((1.0, 1.0, 1.0),), scale=1.0, seed=1):
    r = random.Random(seed)
    t, o3, e = 1000.0, 0.0, {"000a": 0.0, "000b": 0.0}
    log, far, notes = ["%d [mesh] info id=0003 ch=11" % (t * 1e6)], [], []

    def stretch(d, seconds=120):
        nonlocal t
        for s in range(seconds):
            t += 1
            for p, x in (("000a", d[0]), ("000b", d[1])):
                mm = 1000 * (scale * x + 0.3 + o3 + e[p] + r.gauss(0, 0.05))
                log.append(
                    "%d [mesh] range id=%s range_mm=%d sigma_mm=9 n=32 age_ms=1 phase_self=41 "
                    "phase_peer=41 oneway_mm=%d two_way=1" % (t * 1e6, p, mm, s)
                )
            if s % 10 == 0:
                m = round(scale * d[2] + 0.3 + r.gauss(0, 0.05), 2)
                x = {"from": "000a", "to": "000b", "m": m, "age_ms": 0}
                far.append({"t": t, "pairs": [x], "members": {"000a": {"s": int(t), "age_ms": 0}}})

    for d in dist:
        notes.append("%d 3-A %.2f m, 3-B %.0f cm, A-B %.2f m" % (t * 1e6, d[0], d[1] * 100, d[2]))
        stretch(d)
    for _ in range(restarts):
        log.append("%d [boot] reset_reason=USB (11)" % (t * 1e6))
        o3, e = r.gauss(0, board), {p: r.gauss(0, pair) for p in e}
        stretch(dist[-1])
    for name, x in (
        ("board1.log", log),
        ("notes.txt", notes),
        ("ranges.jsonl", map(json.dumps, far)),
    ):
        with open(folder + "/" + name, "w") as f:
            f.write("\n".join(x) + "\n")


def analyse(**k):
    with tempfile.TemporaryDirectory() as d:
        record(d, **k)
        ps = offsets.pieces(*offsets.load(d, NAMES), 45)
        return ps, offsets.jumps(ps)


def test_board_share():
    _, js = analyse(restarts=40, board=0.4, pair=0.0)
    v = offsets.shares(js)["3"]
    # A jump is the difference of two draws: sqrt(2) of the spread.
    assert v["restarts"] == 40 and 0.4 < v["board"] < 0.75, v
    assert v["pair"] < 0.03 and v["control"] < 0.06, v


def test_pair_share():
    _, js = analyse(restarts=40, board=0.0, pair=0.4)
    v = offsets.shares(js)["3"]
    assert 0.4 < v["pair"] < 0.75 and v["board"] < 0.3, v


def test_scale():
    ps, js = analyse(restarts=0, board=0, pair=0, scale=1.1, dist=((1, 2, 1), (2, 4, 1), (4, 1, 1)))
    s, se, off, _ = offsets.fit(ps)
    assert abs(s - 1.1) < 0.03 and se < 0.03, (s, se)
    assert abs(off[("3", "A")] - 0.3) < 0.06, off
    assert not js
    ps, _ = analyse(restarts=3, board=0.3, pair=0)
    assert offsets.fit(ps) is None


if __name__ == "__main__":
    test_board_share()
    test_pair_share()
    test_scale()
    print("ok")
