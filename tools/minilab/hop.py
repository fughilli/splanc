"""Range on channels 1, 6 and 11 in turn (with --csi: 1 to 11), over Wi-Fi: start on one lamp, read from all.

    bazel run //tools/minilab:hop -- --seconds 60 --out ch-B270 192.0.2.7 192.0.2.8 192.0.2.9

The first address gets the start (the mesh passes it on). After the end every lamp's raw exchanges are
fetched and summed up per direction and channel. --read only fetches the last walk, --stop ends it.
Needs a lab image with the LAB HOP command. Same network, no other tool on udp/9001 of the lamps."""

import argparse
import json
import os
import selectors
import socket
import statistics
import sys
import time

CH = (1, 6, 11)
CH_CSI = tuple(range(1, 12))
PORT = 9001
REF_X4 = 22784 // 4
FIELDS = (
    "on start_ms len_ms visit used cap limit kept thinned full bad late away early "
    "peer0 peer1 peer2 max_away_us"
).split()


def metres(x4: int) -> float:
    return (x4 / 4 - 1424) * 0.2342


class Lamp:
    def __init__(self, host: str) -> None:
        self.host = host
        self.s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.s.connect((host, PORT))

    def ask(self, cmd: str, want: str, tries: int = 12, wait: float = 0.5) -> str:
        """Send until an answer line starts with `want` (datagrams get lost)."""
        for _ in range(tries):
            try:
                self.s.send(cmd.encode())
                self.s.settimeout(wait)
                end = time.monotonic() + wait
                while time.monotonic() < end:
                    line = self.s.recv(2048).decode("ascii", "replace").strip()
                    if line.startswith(want):
                        return line
            except (socket.timeout, ConnectionError, OSError):
                time.sleep(0.05)
        raise TimeoutError("%s doesn't answer %r" % (self.host, cmd))

    def state(self, **k) -> dict:
        t = self.ask("LAB HOP", "@W ", **k).split()[1:]
        d = dict(zip(FIELDS, t))
        return {a: (v if a.startswith("peer") else int(v)) for a, v in d.items()}

    def words(self, used: int) -> list:
        n = (used + 63) // 64
        got: dict = {}
        for _ in range(40):
            miss = [i for i in range(1, n + 1) if i not in got]
            if not miss:
                break
            first = miss[0]
            count = min(16, miss[-1] - first + 1)
            try:
                self.s.send(b"LAB HOP dump %d %d" % (first, count))
                self.s.settimeout(0.6)
                for _ in range(count):
                    t = self.s.recv(2048).decode("ascii", "replace").split()
                    if len(t) == 3 and t[0] == "@V":
                        got[int(t[1])] = t[2]
            except (socket.timeout, ConnectionError, OSError):
                pass
        if len(got) < n:
            raise TimeoutError("%s: %d of %d lines missing" % (self.host, n - len(got), n))
        h = "".join(got[i] for i in range(1, n + 1))
        return [int(h[i : i + 4], 16) for i in range(0, len(h), 4)]


def decode(words: list, peers: list, ch: tuple = CH) -> list:
    """(visit, channel, peer, rtt x 4) per kept exchange."""
    out, visit = [], None
    for w in words:
        if w >> 14 == 3:
            visit = w & 0x3FFF
        elif visit is not None:
            d = w & 0x3FFF
            out.append(
                (
                    visit,
                    ch[visit % len(ch)],
                    peers[w >> 14],
                    REF_X4 + (d - 0x4000 if d & 0x2000 else d),
                )
            )
    return out


def summary(me: str, rows: list) -> list:
    out = []
    for peer in sorted({r[2] for r in rows}):
        for ch in CH_CSI:
            x = sorted(metres(r[3]) for r in rows if r[2] == peer and r[1] == ch)
            if x:
                q = lambda p: x[min(len(x) - 1, int(p * len(x)))]  # noqa: E731
                out.append(
                    {
                        "from": me,
                        "to": peer,
                        "ch": ch,
                        "n": len(x),
                        "median": round(statistics.median(x), 2),
                        "p05": round(q(0.05), 2),
                        "p95": round(q(0.95), 2),
                    }
                )
    return out


def listen(lamps: list, out: str, seconds: float) -> list:
    """Keep every lamp's datagrams with channel responses (`LC`) and raw stamps (`LX`) for `seconds`:
    one file per lamp, each datagram behind its length (2 bytes, little endian). Returns how many came.
    """
    sel, n = selectors.DefaultSelector(), [0] * len(lamps)
    files = [open(os.path.join(out, "csi-lamp%d.bin" % (i + 1)), "wb") for i in range(len(lamps))]
    for i, x in enumerate(lamps):
        sel.register(x.s, selectors.EVENT_READ, i)
    end, renew = time.monotonic() + seconds, 0.0
    while time.monotonic() < end:
        if time.monotonic() >= renew:  # a lamp forgets its listener after two minutes
            renew = time.monotonic() + 30
            for x in lamps:
                try:
                    x.s.send(b"?")
                except OSError:
                    pass
        for key, _ in sel.select(0.5):
            try:
                d = key.fileobj.recv(2048)
            except OSError:
                continue
            if d[:2] in (b"LC", b"LX"):
                files[key.data].write(len(d).to_bytes(2, "little") + d)
                n[key.data] += 1
    for f in files:
        f.close()
    sel.close()
    return n


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("hosts", nargs="+")
    ap.add_argument(
        "--seconds", type=int, default=60, help="at most 600; up to 60 nothing is thinned out"
    )
    ap.add_argument("--out", default="hop", help="directory for the raw values")
    ap.add_argument(
        "--csi",
        action="store_true",
        help="channels 1 to 11, with every channel response and raw stamp (also needed to --read such a walk)",
    )
    ap.add_argument("--read", action="store_true")
    ap.add_argument("--stop", action="store_true")
    a = ap.parse_args()
    lamps = [Lamp(h) for h in a.hosts]
    if a.stop:
        print(lamps[0].ask("LAB HOP off", "[lab] ok"))
        return 0
    os.makedirs(a.out, exist_ok=True)
    if not a.read:
        # A lamp that is just restarting doesn't hold up the others: it joins the walk when it's back.
        before = {}
        for x in lamps:
            try:
                before[x.host] = x.state(tries=4)["start_ms"]
            except TimeoutError as e:
                print(e, "- starting without it", flush=True)
        if not before:
            return 1
        first = next(x for x in lamps if x.host in before)
        first.ask(
            "LAB HOP on %d%s" % (a.seconds, " csi" if a.csi else ""), "[lab] ok", tries=1, wait=3
        )
        time.sleep(6)
        for x in lamps:
            try:
                s = x.state(tries=4)
            except TimeoutError as e:
                print(e, flush=True)
                continue
            print(
                x.host,
                "walking" if s["on"] and s["start_ms"] != before.get(x.host) else "NOT STARTED YET",
                flush=True,
            )
        left = max(0, min(a.seconds, 600) - 3)
        if a.csi:
            print("channel responses, datagrams per lamp:", listen(lamps, a.out, left), flush=True)
        else:
            time.sleep(left)
    ok, seen = 0, []
    for x in lamps:
        try:
            s = x.state(tries=40)
            rows = decode(
                x.words(s["used"]), [s["peer0"], s["peer1"], s["peer2"]], CH_CSI if a.csi else CH
            )
        except TimeoutError as e:
            print(e)
            continue
        ok += 1
        seen.append((x.host, s, rows))
        with open(os.path.join(a.out, "lamp%d.json" % (lamps.index(x) + 1)), "w") as f:
            json.dump({"host": x.host, "state": s, "exchanges": rows}, f)
        print(
            "%s: kept %d, thinned out %d, no room %d, not 41/41 or bad %d, late %d; visits away %d, home early %d, "
            "longest away %.1f ms"
            % (
                x.host,
                s["kept"],
                s["thinned"],
                s["full"],
                s["bad"],
                s["late"],
                s["away"],
                s["early"],
                s["max_away_us"] / 1000,
            )
        )
    # A lamp doesn't name itself: it is the one the others hear and it doesn't.
    ids = {p for _, s, _ in seen for p in (s["peer0"], s["peer1"], s["peer2"]) if p != "0000"}
    print("%-6s %-6s %3s %6s %7s %7s %7s" % ("from", "to", "ch", "n", "median", "p05", "p95"))
    for h, s, rows in seen:
        me = ids - {s["peer0"], s["peer1"], s["peer2"]}
        for r in summary(me.pop() if len(me) == 1 else h, rows):
            print("%-6s %-6s %3d %6d %7.2f %7.2f %7.2f" % tuple(r.values()))
    return 0 if ok == len(lamps) else 1


if __name__ == "__main__":
    sys.exit(main())
