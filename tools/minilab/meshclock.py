"""TEST ONLY: is the shared clock of the three boards good enough to judge a beat test? Reads only.

    bazel run //tools/minilab:meshclock -- watch 3=ADDRESS A=ADDRESS B=ADDRESS [--seconds 60]
    bazel run //tools/minilab:meshclock -- logs RUN-FOLDER [--from 21:30 --to 05:00]

watch asks every board over Wi-Fi (no cable) and says GOOD or BAD every 5 s. It sends no command that sets a show
time. logs says per board how long the clock was good in a recorded run. qerr is in microseconds: how far a board is
from the others plus how unsure it is of them. A board that trusts nobody shows over 1000, or no sources.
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


def fault(b: dict, others: int) -> str:
    """Why this board's clock can't be used for the test ('' = it can)."""
    if not b["known"] or b["sync"] != 2:
        return "not in step with a mesh"
    if b["epoch"]:
        return "a show time is set: restart all boards at the same time"
    if b["src"] < others or b["agree"] < others:
        return "agrees with %d of %d others" % (b["agree"], others)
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
    end, good, bad = time.monotonic() + seconds, 0, 0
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
                ok = ok and not why
            good, bad = good + ok, bad + (not ok)
            print(
                time.strftime("%H:%M:%S"), "GOOD" if ok else "BAD ", " | ".join(words), flush=True
            )
            await asyncio.sleep(max(0.0, every - (time.monotonic() - t)))
    finally:
        for _, x in boards:
            await x.close()
    print("good %d, bad %d of %d readings" % (good, bad, good + bad))
    return int(bad > 0 or not good)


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


def logs(folder: str, lo: str, hi: str) -> int:
    paths = sorted(glob.glob(os.path.join(folder, "board*.log")))
    if not paths:
        print("no board*.log in %s" % folder)
        return 2
    for path in paths:
        v, src, reps, epochs, alone = [], collections.Counter(), collections.Counter(), [], []
        first = last = None
        for t, k, rest in records(path):
            if k != "[mt]" or not of_day(t, lo, hi):
                continue
            f = dict(x.split("=", 1) for x in rest.split() if "=" in x)
            if rest.startswith("epoch "):
                epochs.append((t, rest.split(" gen=")[0]))
            elif rest.startswith("time ") and f.get("epochs", "0") != "0":
                epochs.append((t, "epochs=" + f["epochs"]))
            elif rest.startswith("st ") and f.get("qerr", "").isdigit():
                q = int(f["qerr"])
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
    ap.add_argument("--every", type=float, default=5)
    ap.add_argument(
        "--from", dest="lo", default="00:00", help="logs: from this time of day (HH:MM)"
    )
    ap.add_argument("--to", dest="hi", default="24:00")
    a = ap.parse_args()
    if a.what == "logs":
        base = os.environ.get("BUILD_WORKING_DIRECTORY", ".")
        return logs(os.path.join(base, os.path.expanduser(a.where[0])), a.lo, a.hi)
    lamps = [tuple(x.split("=", 1)) for x in a.where]
    if any(len(x) != 2 for x in lamps) or len(lamps) < 2:
        ap.error("watch needs at least two NAME=ADDRESS")
    return asyncio.run(watch(lamps, a.seconds, a.every))


if __name__ == "__main__":
    run(main)
