"""TEST ONLY: is the shared clock of the three boards good enough to judge a beat test? Reads only.

    bazel run //tools/minilab:meshclock -- watch 3=ADDRESS A=ADDRESS B=ADDRESS [--seconds 60]
    bazel run //tools/minilab:meshclock -- logs RUN-FOLDER [--from 21:30 --to 05:00] [--lines]

watch asks every board over Wi-Fi (no cable) and says GOOD or BAD every 2 s. It sends no command that sets a show
time. At its end it says which times to leave out of a beat test, and whether the test counts.
logs says per board how long the clock was good in a recorded run. qerr is in microseconds: how far a board is
from the others plus how unsure it is of them. A board that trusts nobody shows over 1000, or no sources.
--lines prints every reading of 200 or more with what was measured then and what else happened within 10 s.
"""

import argparse
import asyncio
import collections
import glob
import os
import struct
import time

from records import need, records, run

GOOD, FAULT = 200, 1000
UNKNOWN = 0xFFFFFFFF  # nothing compared yet: no number
SILENT_MS = 5000  # a neighbour not heard for this long is no neighbour (they send twice a second)
LIMIT = 1000  # us of link delay from which on a lamp no longer trusts that link (LAT_CLEAN_US)
MARGIN = 5.0  # s left out before and after each bad reading
MOST = 20.0  # % of a test that may be left out
LEAST = 480.0  # s that must be left
SIZE = 64  # what is read of a telemetry record (layout 1; it is longer)


def telemetry(rec: bytes) -> dict:
    """The clock in one telemetry record (web/src/net/meshTelemetry.ts has the whole layout)."""
    if len(rec) < SIZE:
        raise ValueError("telemetry record of %d bytes" % len(rec))
    return {
        "known": bool(rec[0] & 1),
        "sync": rec[1],
        "off": struct.unpack_from("<i", rec, 12)[0],
        "qerr": struct.unpack_from("<I", rec, 16)[0],
        "src": rec[24],
        "agree": rec[25],
        "epoch": bool(rec[61] & 1),
    }


def left_out(readings: list) -> list:
    """(from, to) to leave out: from the last good reading before a bad one to the next good one, and MARGIN more."""
    out: list = []
    for i, (t, ok) in enumerate(readings):
        if ok:
            continue
        lo = readings[i - 1][0] if i else t
        hi = readings[i + 1][0] if i + 1 < len(readings) else t
        lo, hi = max(lo - MARGIN, readings[0][0]), min(hi + MARGIN, readings[-1][0])
        if out and lo <= out[-1][1]:
            out[-1] = (out[-1][0], max(hi, out[-1][1]))
        else:
            out.append((lo, hi))
    return out


def verdict(readings: list, epoch: bool) -> str:
    """What a beat test measured during these readings is worth."""
    if len(readings) < 2:
        return "BEAT TEST DOESN'T COUNT: fewer than 2 readings"
    of = readings[-1][0] - readings[0][0]
    cut = left_out(readings)
    gone = sum(b - a for a, b in cut)
    day = lambda t: time.strftime("%H:%M:%S", time.localtime(t))  # noqa: E731
    text = "leave out: %s\n" % (", ".join("%s-%s" % (day(a), day(b)) for a, b in cut) or "nothing")
    text += "left out %.0f of %.0f s (%.1f %%), %.0f s remain\n" % (
        gone,
        of,
        100 * gone / of,
        of - gone,
    )
    why = []
    if epoch:
        why.append("a show time was set")
    if gone > of * MOST / 100:
        why.append("more than %.0f %% left out" % MOST)
    if of - gone < LEAST:
        why.append("less than %.0f s remain" % LEAST)
    return text + ("BEAT TEST DOESN'T COUNT: " + ", ".join(why) if why else "BEAT TEST COUNTS")


def fault(b: dict, others: int) -> str:
    """Why this board's clock can't be used for the test ('' = it can)."""
    if not b["known"] or b["sync"] != 2:
        return "not in step with a mesh"
    if b["epoch"]:
        return "a show time is set: restart all boards at the same time"
    if b["src"] < others or b["agree"] < others:
        return "agrees with %d of %d others" % (b["agree"], others)
    if b["qerr"] == UNKNOWN:
        return "qerr unknown"
    if b["qerr"] >= GOOD:
        return "qerr %d" % b["qerr"]
    return ""


async def watch(lamps: list, seconds: float, every: float) -> int:
    import update
    from update import oc, pb

    async def ask(lamp: "update.Lamp") -> dict:
        if lamp.sock is None:
            await lamp.open(time.monotonic() + 15)
        try:
            q = pb.GetDeviceLog(part=pb.DEVICE_LOG_TELEMETRY)
            r = await oc.rpc(lamp, oc.client(get_device_log=q), "device_log", timeout=8)
            if r.error:
                raise ValueError("refused: %s" % r.error)
            return telemetry(r.data)
        except Exception:
            await lamp.close()
            raise

    boards = [(n, update.Lamp(h, 443)) for n, h in lamps]
    end, seen, epoch = time.monotonic() + seconds, [], False
    try:
        while time.monotonic() < end:
            t = time.monotonic()
            got = await asyncio.gather(*(ask(x) for _, x in boards), return_exceptions=True)
            words, ok = [], True
            for (n, _), b in zip(boards, got):
                if isinstance(b, BaseException):
                    words.append("%s: NO ANSWER (%s)" % (n, str(b)[:80]))
                    ok = False
                    continue
                why = fault(b, len(boards) - 1)
                words.append(
                    "%s: qerr=%d src=%d/%d%s"
                    % (n, b["qerr"], b["agree"], b["src"], " (%s)" % why if why else "")
                )
                ok, epoch = ok and not why, epoch or b["epoch"]
            seen.append((time.time(), ok))
            print(
                time.strftime("%H:%M:%S"), "GOOD" if ok else "BAD ", " | ".join(words), flush=True
            )
            await asyncio.sleep(max(0.0, every - (time.monotonic() - t)))
    finally:
        for _, x in boards:
            await x.close()
    good = sum(ok for _, ok in seen)
    print("good %d, bad %d of %d readings" % (good, len(seen) - good, len(seen)))
    print(verdict(seen, epoch))
    return int(good < len(seen) or not good)


def stretches(v: list, limit: int) -> list:
    """(start, seconds, readings) of every unbroken run of readings of at least `limit`."""
    out, run_ = [], []
    for t, q in v + [(0.0, -1)]:
        if q >= limit:
            run_.append(t)
        elif run_:
            out.append((run_[0], run_[-1] - run_[0], len(run_)))
            run_ = []
    return out


def of_day(t: float, lo: str, hi: str) -> bool:
    x = time.strftime("%H:%M", time.localtime(t))
    return lo <= x < hi if lo <= hi else x >= lo or x < hi


def spikes(path: str, rows: list, near: list, lats: list) -> None:
    """Every reading of GOOD or more, with what decides its cause."""
    for t, f in rows:
        lat = {}
        for x, peer, v in lats:
            if t - 10 <= x <= t + 1:
                lat[peer] = (
                    v if len(v) < 8 else "none"
                )  # not measured yet: the smallest number there is
        by: dict = {}
        for x, w in near:
            if abs(x - t) <= 10 and (w not in by or abs(x - t) < abs(by[w])):
                by[w] = x - t
        print(
            "    %s qoff=%s qerr=%s err=%s spread=%s src=%s lat=%s | %s"
            % (
                time.strftime("%H:%M:%S", time.localtime(t)),
                *(f.get(k, "?") for k in ("qoff", "qerr", "err", "spread", "src")),
                ",".join(lat.values()) or "?",
                "; ".join("%+.0f s %s" % (d, w) for w, d in by.items()) or "-",
            )
        )


def delays(lats: list, v: list) -> None:
    """How often the link delays of all neighbours are past the limit together, with and without a spike."""
    rounds: list = (
        []
    )  # [second, {neighbour: delay}]: the lamp prints its neighbours one after the other
    for t, peer, x in lats:
        if not x.lstrip("-").isdigit() or len(x) > 8:
            continue
        if not rounds or t - rounds[-1][0] > 1 or peer in rounds[-1][1]:
            rounds.append((t, {}))
        rounds[-1][1][peer] = abs(int(x))
    # the clock reading next to each round, 2 s at most away
    count: collections.Counter = collections.Counter()
    i, near = 0, []
    for t, d in rounds:
        while i + 1 < len(v) and abs(v[i + 1][0] - t) <= abs(v[i][0] - t):
            i += 1
        if len(d) < 2 or abs(v[i][0] - t) > 2:
            count["skipped"] += 1
            continue
        over = sum(x > LIMIT for x in d.values())
        k = "all" if over == len(d) else "some" if over else "none"
        count[(k, v[i][1] >= FAULT)] += 1
        near += d.values()
    if not near:
        print("  link delay: no round with two neighbours")
        return
    near.sort()
    pick = lambda p: near[min(len(near) - 1, int(len(near) * p / 100))]  # noqa: E731
    print(
        "  link delay (without sign): median %d, 99 %% %d, highest %d; rounds skipped (fewer than 2 neighbours): %d"
        % (pick(50), pick(99), near[-1], count["skipped"])
    )
    for k in ("all", "some", "none"):
        print(
            "    %s over %d: %d rounds with a qerr of %d or more, %d without"
            % (k, LIMIT, count[(k, True)], FAULT, count[(k, False)])
        )


def logs(folder: str, lo: str, hi: str, lines: bool = False) -> int:
    paths = sorted(glob.glob(os.path.join(folder, "board*.log")))
    if not paths:
        print("no board*.log in %s" % folder)
        return 2
    for path in paths:
        v, src, reps, epochs, alone = [], collections.Counter(), collections.Counter(), [], []
        first = last = None
        unknown, silent, rows, near, lats = 0, 0, [], [], []
        for t, k, rest in records(path):
            if not of_day(t, lo, hi):
                continue
            if k in ("[wifi]", "[ble]") or k == "[mesh]" and rest.startswith("channel"):
                # The kind of line only: the rest can hold addresses and network names.
                near.append((t, k + (" channel" if k == "[mesh]" else "")))
            if k != "[mt]":
                continue
            if rest.startswith(("sync ", "step ", "state ")):
                near.append((t, "clock " + " ".join(rest.split()[:2])))
            f = dict(x.split("=", 1) for x in rest.split() if "=" in x)
            if rest.startswith("epoch "):
                epochs.append((t, rest.split(" gen=")[0]))
            elif rest.startswith("time ") and f.get("epochs", "0") != "0":
                epochs.append((t, "epochs=" + f["epochs"]))
            elif rest.startswith("peer "):
                # A neighbour that went silent stays in the list with its last delay; only its age grows.
                age = f.get("age_ms", "")
                if age.isdigit() and int(age) > SILENT_MS:
                    silent += 1
                    continue
                lats.append((t, f.get("id", "?"), f.get("lat", "?")))
            elif rest.startswith("st ") and f.get("qerr") == str(UNKNOWN):
                unknown += 1
            elif rest.startswith("st ") and f.get("qerr", "").isdigit():
                q = int(f["qerr"])
                if q >= GOOD:
                    rows.append((t, f))
                v.append((t, q))
                src[f.get("src", "?")] += 1
                reps[f.get("rep", rest.split()[1])] += 1
                alone.append((t, int(q >= FAULT and int(f.get("err", FAULT)) < 100)))
                first, last = first or t, t
        need(path, "[mt] st with qerr=", len(v), 10)
        q = sorted(x for _, x in v)
        at = lambda p: q[min(len(q) - 1, int(len(q) * p / 100))]  # noqa: E731
        print(
            "%s: %d readings in %.1f h; qerr median %d, 99 %% %d, 99.9 %% %d, highest %d"
            % (
                os.path.basename(path),
                len(v),
                (last - first) / 3600,
                at(50),
                at(99),
                at(99.9),
                q[-1],
            )
        )
        if unknown:
            print("  unknown (nothing compared yet): %d readings, not counted" % unknown)
        for limit in (GOOD, FAULT):
            s = stretches(v, limit)
            print(
                "  %d or more: %d readings (%.3f %%) in %d stretches%s"
                % (
                    limit,
                    sum(n for *_, n in s),
                    100 * sum(n for *_, n in s) / len(v),
                    len(s),
                    "".join(
                        "; %s for %.0f s (%d)"
                        % (time.strftime("%H:%M:%S", time.localtime(t)), d, n)
                        for t, d, n in sorted(s, key=lambda x: -x[1])[:5]
                    ),
                )
            )
        s = stretches(alone, 1)
        t, d, n = max(s, key=lambda x: x[1], default=(0, 0, 0))
        print(
            "  trusts only itself (qerr %d or more, err under 100): %d readings in %d stretches%s"
            % (
                FAULT,
                sum(n for *_, n in s),
                len(s),
                (
                    "; longest %.0f s (%d readings) from %s"
                    % (d, n, time.strftime("%H:%M:%S", time.localtime(t)))
                    if s
                    else ""
                ),
            )
        )
        delays(lats, v)
        if silent:
            print(
                "  neighbour lines left out (not heard for over %d s): %d"
                % (SILENT_MS / 1000, silent)
            )
        if lines:
            spikes(path, rows, near, lats)
        print("  agree/sources %s; reported %s" % (dict(src.most_common(6)), dict(reps)))
        print(
            "  show time: %s"
            % (
                "%d lines, first %s %s"
                % (
                    len(epochs),
                    time.strftime("%H:%M:%S", time.localtime(epochs[0][0])),
                    epochs[0][1],
                )
                if epochs
                else "none seen"
            )
        )
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("what", choices=("watch", "logs"))
    ap.add_argument("where", nargs="+")
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--every", type=float, default=2)
    ap.add_argument("--lines", action="store_true", help="logs: every reading of 200 or more")
    ap.add_argument(
        "--from", dest="lo", default="00:00", help="logs: from this time of day (HH:MM)"
    )
    ap.add_argument("--to", dest="hi", default="24:00")
    a = ap.parse_args()
    if a.what == "logs":
        base = os.environ.get("BUILD_WORKING_DIRECTORY", ".")
        return logs(os.path.join(base, os.path.expanduser(a.where[0])), a.lo, a.hi, a.lines)
    lamps = [tuple(x.split("=", 1)) for x in a.where]
    if any(len(x) != 2 for x in lamps) or len(lamps) < 2:
        ap.error("watch needs at least two NAME=ADDRESS")
    return asyncio.run(watch(lamps, a.seconds, a.every))


if __name__ == "__main__":
    run(main)
