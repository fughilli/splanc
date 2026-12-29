#!/usr/bin/env python3
"""TEST ONLY: records the USB consoles of three splanc.minis at once and puts them into one mesh.

    python3 minilab.py record --out run1 [--note "1 m, line of sight"] [PORT ...]
    python3 minilab.py summary run1
    python3 minilab.py check [PORT ...]

check: tries the console and one restart over USB on each board, with any Splanc firmware;
changes nothing on it. A freshly flashed board first has to mark its firmware as valid (about
20 s, at most 2 minutes); a restart before that sends it to the recovery program. check waits
for it, up to 2 minutes per board. Don't unplug or restart a fresh board by hand before that
either.

record: opens every board's console (default: all /dev/cu.usbmodem*), puts the boards into one
mesh with a key made on this computer, switches ranging on and writes every console line with
this computer's time to one file per board. After a restart of a board it sends the key again by
itself. Lines you type (then Return) are kept as notes with the time. Ctrl-C ends it and prints
the summary.

No Wi-Fi network is needed: the boards stay off any network and meet on one channel
(--channel, default 6), which ranging uses too. --wifi puts them on a network instead (it asks
for the name and password); all boards must then be on the same 2.4 GHz access point, whose
channel the mesh and ranging use. --restarts N --restart-every S restarts the boards in turn
over USB, N times each (the per-start range offset).

The key stays in ~/.splanc-minilab/key (only you can read it) and is never written to the
recording. Python 3.9 or later, no other packages.
"""
from __future__ import annotations

import argparse
import bisect
import getpass
import glob
import json
import math
import os
import queue
import re
import secrets
import select
import shlex
import statistics
import subprocess
import sys
import threading
import time

KEYFILE = os.path.expanduser("~/.splanc-minilab/key")
KV = re.compile(r"([a-z_0-9]+)=(\S+)")


def kv(line: str) -> dict:
    return dict(KV.findall(line))


def num(s, default=None):
    try:
        return int(s)
    except (TypeError, ValueError):
        return default


def num16(s):
    try:
        return int(s, 16)
    except (TypeError, ValueError):
        return None


def load_key(path: str) -> tuple[str, str]:
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write("%08x %s\n" % (secrets.randbits(31) | 1, secrets.token_hex(32)))
    with open(path) as f:
        mesh_id, site = f.read().split()
    return mesh_id, site


class Tty:
    """A board's USB console. Reading and writing only: the port is opened so that the board
    keeps running (no hang-up on close)."""

    def __init__(self, path: str):
        import termios

        self.path, self.fd = path, None
        fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        a = termios.tcgetattr(fd)
        a[0] = a[1] = a[3] = 0
        a[2] = (a[2] | termios.CREAD | termios.CLOCAL | termios.CS8) & ~termios.HUPCL
        a[4] = a[5] = termios.B115200
        a[6][termios.VMIN] = a[6][termios.VTIME] = 0
        termios.tcsetattr(fd, termios.TCSANOW, a)
        self.fd = fd
        # RTS down before DTR: the other order resets the board.
        self.lines(rts=False)
        self.lines(dtr=False)

    def lines(self, **on: bool) -> None:
        import fcntl
        import struct
        import termios

        for k, v in on.items():
            bit = termios.TIOCM_RTS if k == "rts" else termios.TIOCM_DTR
            fcntl.ioctl(self.fd, termios.TIOCMBIS if v else termios.TIOCMBIC, struct.pack("i", bit))

    def restart(self) -> None:
        """The chip's reset over USB, into the normal start (DTR stays down)."""
        self.lines(dtr=False)
        self.lines(rts=True)
        time.sleep(0.2)
        self.lines(rts=False)

    def read(self) -> bytes | None:
        """What has come in (b"" after 0.2 s of nothing), None when the port is gone."""
        r, _, _ = select.select([self.fd], [], [], 0.2)
        if not r:
            return b""
        try:
            b = os.read(self.fd, 65536)
        except BlockingIOError:
            return b""
        except OSError:
            return None
        return b or None

    def write(self, b: bytes) -> None:
        end = time.monotonic() + 2
        while b and time.monotonic() < end:
            _, w, _ = select.select([], [self.fd], [], 0.2)
            if w:
                b = b[os.write(self.fd, b) :]

    def close(self) -> None:
        os.close(self.fd)


class Cmd(Tty):
    """A console behind a command (the test rigs): cmd:<shell words>."""

    def __init__(self, path: str):  # noqa: super().__init__ opens a tty
        self.path = path
        self.p = subprocess.Popen(
            shlex.split(path[4:]), stdin=subprocess.PIPE, stdout=subprocess.PIPE
        )
        self.fd = self.p.stdout.fileno()
        self.wfd = self.p.stdin.fileno()

    def write(self, b: bytes) -> None:
        os.write(self.wfd, b)

    def restart(self) -> None:
        raise OSError("not over this port")

    def close(self) -> None:
        self.p.terminate()


class Board(threading.Thread):
    """One console: record it, and keep the board in the mesh."""

    def __init__(self, i: int, path: str, rec: "Recorder"):
        super().__init__(daemon=True)
        self.i, self.path, self.rec = i, path, rec
        self.name = "board%d" % (i + 1)
        self.id = "?"
        self.boots = 0
        self.port: Tty | None = None
        self.replies: queue.Queue = queue.Queue()
        self.need_setup = threading.Event()
        self.need_setup.set()
        self.last = 0.0
        self.st: dict = {}
        self.range: dict = {}
        self.drops = "?"
        self.ch: str | None = None
        self.gone: dict = {}  # what is missing now -> since when (monotonic)
        self.known: dict = {}  # peers heard so far -> when last (monotonic)
        self.f = open(os.path.join(rec.out, self.name + ".log"), "a", encoding="utf-8")

    def note(self, s: str) -> None:
        self.f.write("%d #%s\n" % (time.time_ns() // 1000, s))
        self.f.flush()

    def run(self) -> None:
        buf = b""
        told = False
        while not self.rec.stop.is_set():
            if self.port is None:
                try:
                    self.port = (Cmd if self.path.startswith("cmd:") else Tty)(self.path)
                    self.note("port open")
                    self.need_setup.set()
                    buf, told = b"", False
                except OSError as e:
                    if not told:
                        self.note("port closed: %s" % e.strerror)
                        told = True
                    time.sleep(0.3)
                    continue
            b = self.port.read()
            t = time.time_ns() // 1000
            if b is None:
                self.note("port lost")
                p, self.port = self.port, None
                try:
                    p.close()
                except OSError:
                    pass
                time.sleep(0.3)
                continue
            buf += b
            *lines, buf = buf.split(b"\n")
            for x in lines:
                self.line(t, x.decode("utf-8", "backslashreplace").rstrip("\r"))
        self.f.close()

    def line(self, t: int, s: str) -> None:
        for x in self.rec.hidden:
            s = s.replace(x, "***")
        self.f.write("%d %s\n" % (t, s))
        self.last = time.monotonic()
        if "[boot] reset_reason=" in s:
            self.boots += 1
            self.st, self.range = {}, {}
            self.need_setup.set()
        elif "[mesh] info " in s:
            k = kv(s)
            self.id = k.get("id", self.id)
            ch = k.get("ch")
            if ch and ch != self.ch:
                if self.ch is not None:
                    self.rec.event("%s: channel %s -> %s" % (self.name, self.ch, ch))
                self.ch = ch
        elif "[mesh] nb id=" in s:
            k = kv(s)
            age = num(k.get("age_ms"), -1)
            if age >= 0:
                self.known[k["id"]] = time.monotonic() - age / 1000
        elif "[mt] st " in s:
            self.st = {**kv(s), "state": s.split("[mt] st ", 1)[1].split()[0]}
        elif "[mesh] range id=" in s:
            k = kv(s)
            self.range[k.get("id")] = k
            age = num(k.get("age_ms"), -1)
            if age >= 0:
                self.known["range " + k.get("id", "?")] = time.monotonic() - age / 1000
        elif "[log] build=" in s:
            self.drops = kv(s).get("drops", "?")
        if "[mesh]" in s or "[log]" in s or "[wire]" in s or "DHCP LEASE" in s:
            self.replies.put(s)

    def missing(self, what: str, last: float, limit: float) -> None:
        """One line when `what` has been silent for `limit` seconds, one when it is back."""
        now = time.monotonic()
        if what not in self.gone and now - last > limit:
            self.gone[what] = last
            at = time.strftime("%H:%M:%S", time.localtime(time.time() - (now - last)))
            self.rec.event("%s: %s MISSING since %s" % (self.name, what, at))
        elif what in self.gone and now - last < limit / 2:
            self.rec.event(
                "%s: %s back after %.1f s" % (self.name, what, last - self.gone.pop(what))
            )

    def watch(self) -> None:
        if self.last:
            self.missing("console", self.last, 5)
        if "console" in self.gone:
            return  # its view of the others is old too
        for k, last in list(self.known.items()):
            if not k.startswith("range ") and "range " + k not in self.known:
                continue  # a neighbour of another mesh, heard on the way in
            what = "ranging with " + k[6:] if k.startswith("range ") else "board " + k
            self.missing(what, last, 10)

    def send(self, line: str) -> None:
        p = self.port
        if p is None:
            return
        try:
            p.write(line.encode() + b"\n")
        except OSError:
            pass

    def ask(self, line: str, rx: str, timeout: float = 4.0, tries: int = 3) -> str | None:
        for _ in range(tries):
            while not self.replies.empty():
                self.replies.get_nowait()
            self.send(line)
            end = time.monotonic() + timeout
            while time.monotonic() < end and not self.rec.stop.is_set():
                try:
                    s = self.replies.get(timeout=0.2)
                except queue.Empty:
                    continue
                if re.search(rx, s):
                    return s
        return None


class Recorder:
    def __init__(self, a: argparse.Namespace):
        self.out = a.out
        os.makedirs(self.out, exist_ok=True)
        self.stop = threading.Event()
        self.mesh_id, self.site = load_key(a.key)
        self.hidden = [self.site]
        self.wifi = None
        if a.wifi:
            self.wifi = (input("Wi-Fi name: "), getpass.getpass("Wi-Fi password (not shown): "))
        if self.wifi:
            self.hidden += [x for x in self.wifi if len(x) > 3]
        self.period = a.period_ms
        self.after = a.send
        self.channel = a.channel
        self.keep, self.watch, self.quiet = a.keep, a.watch, a.quiet
        self.events = open(os.path.join(self.out, "events.txt"), "a", encoding="utf-8")
        self.restarts, self.restart_every = a.restarts, a.restart_every
        ports = a.port or sorted(glob.glob("/dev/cu.usbmodem*"))
        if not ports:
            sys.exit("no boards found (/dev/cu.usbmodem*): plug them in, or name the ports")
        self.boards = [Board(i, p, self) for i, p in enumerate(ports)]
        with open(os.path.join(self.out, "run.jsonl"), "a") as f:
            f.write(
                json.dumps(
                    {
                        "t": time.time(),
                        "note": a.note,
                        "ports": len(ports),
                        "period_ms": a.period_ms,
                    }
                )
                + "\n"
            )
        self.notes = open(os.path.join(self.out, "notes.txt"), "a", encoding="utf-8")
        if a.note:
            self.mark(a.note)

    def event(self, s: str) -> None:
        self.events.write("%d %s\n" % (time.time_ns() // 1000, s))
        self.events.flush()
        print("%s EVENT %s" % (time.strftime("%H:%M:%S"), s), flush=True)

    def mark(self, s: str) -> None:
        self.notes.write("%d %s\n" % (time.time_ns() // 1000, s))
        self.notes.flush()
        print("noted: %s" % s, flush=True)

    def setup(self, b: Board) -> None:
        """Into the mesh, ranging on; again after each restart."""
        b.need_setup.clear()
        if b.ask("LOG TEXT", r"\[log\] build=") is None:
            if b.port is not None and not b.need_setup.is_set():
                print("%s: no answer on the console yet" % b.name, flush=True)
                b.need_setup.set()
            return
        if self.watch:
            info = b.ask("MESH INFO", r"\[mesh\] (info |off|discovery|\?)")
            b.note("watch %s" % (info or "no answer"))
            print("%s: %s" % (b.name, info or "no answer to MESH INFO"), flush=True)
            if not (info and "phase=member" in info):
                b.need_setup.set()  # look again
            return
        if self.wifi:
            # Joined means an address: the mesh follows the access point's channel.
            if b.ask("PROV %s %s" % self.wifi, r"DHCP LEASE|re-received at IP", 45, 2) is None:
                print(
                    "%s: not on the Wi-Fi (name, password, 2.4 GHz?), trying again" % b.name,
                    flush=True,
                )
                b.need_setup.set()
                return
        info = b.ask("MESH INFO", r"\[mesh\] (info |off|discovery|\?)")
        k = kv(info) if info and "[mesh] info " in info else {}
        ok = k.get("phase") == "member" and num16(k.get("mesh_id")) == num16(self.mesh_id)
        if not ok:
            ok = b.ask("MESH ON", r"\[mesh\] ok on", 10) and b.ask(
                "MESH KEY %s %s" % (self.mesh_id, self.site), r"\[mesh\] ok key"
            )
        if ok and not self.wifi:
            b.ask("MESH CAMP on", r"\[mesh\] camp ")
            ok = b.ask("MESH CAMP ch %d" % self.channel, r"\[mesh\] camp on ch=%d\b" % self.channel)
        ok = (
            ok
            and b.ask("MESH RANGE period %d" % self.period, r"\[mesh\] ok range period")
            and b.ask("MESH RANGE on", r"\[mesh\] ok range on")
            and b.ask("MESH INFO", r"\[mesh\] info id=")
        )
        if ok and self.keep:
            ok = b.ask("MESH KEEP", r"\[mesh\] ok keep")
        for c in self.after:
            b.send(c)
        print(
            "%s: %s"
            % (
                b.name,
                "in the mesh as %s, ranging on" % b.id if ok else "setup FAILED, trying again",
            ),
            flush=True,
        )
        b.note("setup %s" % ("ok" if ok else "failed"))
        if not ok:
            b.need_setup.set()

    def poll(self, b: Board) -> None:
        n = 0
        while not self.stop.is_set():
            if b.need_setup.is_set():
                self.setup(b)
                self.stop.wait(1.0)
                continue
            if self.quiet:
                # Every line of an answer holds the board's main loop for 20 ms (#2176).
                if n % 30 == 0:
                    b.send("LOG ID")
                self.stop.wait(1.0)
                n += 1
                continue
            b.send("MESH RANGE")
            self.stop.wait(0.35)
            b.send("MESH NB")
            self.stop.wait(0.35)
            if n % 2 == 0:
                b.send("MESH TIME")
            elif n % 4 == 1:
                b.send("MESH INFO")
            elif n % 12 == 3:
                b.send("LOG ID")
            self.stop.wait(0.3)
            n += 1

    def status(self) -> None:
        print(time.strftime("%H:%M:%S"), end="")
        for b in self.boards:
            quiet = time.monotonic() - b.last > 5
            r = " ".join(
                "%s:%.2fm(s%.2f n%s ph%s/%s)"
                % (
                    i,
                    num(k.get("range_mm"), 0) / 1000,
                    num(k.get("sigma_mm"), 0) / 1000,
                    k.get("n"),
                    k.get("phase_self"),
                    k.get("phase_peer"),
                )
                for i, k in sorted(b.range.items())
            )
            print(
                " | %s %s %s err %s us, peers %s, drops %s %s"
                % (
                    b.name,
                    b.id,
                    "NO DATA" if quiet else b.st.get("state", "no mesh time"),
                    b.st.get("err", "?"),
                    b.st.get("peers", "?"),
                    b.drops,
                    r or "no range yet",
                ),
                end="",
            )
        print(flush=True)

    def run(self, seconds: float) -> None:
        for b in self.boards:
            b.start()
            threading.Thread(target=self.poll, args=(b,), daemon=True).start()
        if sys.stdin is not None and sys.stdin.isatty():
            threading.Thread(target=self.typed, daemon=True).start()
        if self.restarts:
            threading.Thread(target=self.restarter, daemon=True).start()
        print(
            "recording %d boards into %s; type a note + Return at any time, Ctrl-C ends"
            % (len(self.boards), self.out),
            flush=True,
        )
        end = time.monotonic() + seconds if seconds else float("inf")
        tick = 0
        try:
            while time.monotonic() < end:
                time.sleep(min(1, max(0.1, end - time.monotonic())))
                for b in self.boards:
                    b.watch()
                tick += 1
                if tick % 10 == 0:
                    self.status()
        except KeyboardInterrupt:
            pass
        self.stop.set()
        for b in self.boards:
            b.join(3)

    def restarter(self) -> None:
        for i in range(self.restarts * len(self.boards)):
            if self.stop.wait(self.restart_every):
                return
            b = self.boards[i % len(self.boards)]
            self.mark(
                "restarting %s (%d of %d)" % (b.name, i // len(self.boards) + 1, self.restarts)
            )
            b.note("restart")
            try:
                if b.port:
                    b.port.restart()
            except OSError as e:
                self.mark("%s: restart failed: %s" % (b.name, e))
        self.mark("all restarts done")

    def typed(self) -> None:
        for s in sys.stdin:
            if s.strip():
                self.mark(s.strip())


# -- summary ----------------------------------------------------------------------------------


def pct(xs: list, p: float) -> float:
    s = sorted(xs)
    return s[min(len(s) - 1, int(p / 100 * len(s)))]


class Rec:
    """One board's recording: its boots in order, each with its records."""

    def __init__(self, path: str):
        self.name = os.path.basename(path)[:-4]
        self.boot = 0
        self.ids: set = set()
        self.ap: dict = {}  # AP beacon time -> (boot, mesh µs, state)
        self.st: list = []
        self.ranges: dict = (
            {}
        )  # (boot, my id, peer id) -> [(t, mm, sigma, n, phases, own direction, two-way)]
        self.frames: dict = (
            {}
        )  # (sender, seq) -> [(computer time, boot, mesh µs, sent, stated error)]
        self.ex: dict = {}  # (boot, my id, peer) -> [x4 raw]
        self.ex_bad = 0
        self.beats: list = (
            []
        )  # (computer time, boot, mesh µs the light was on, count, period µs, µs after the beat)
        self.view: list = []  # the @B fields, split
        self.heap: list = (
            []
        )  # (computer time, boot, boots, temperature, free, lowest, largest, drops)
        self.heard = self.sent = self.hops = 0
        self.drops = 0
        self.resets: list = []
        self.lost = self.steps = 0
        me = "?"
        clock = 0
        with open(path, encoding="utf-8", errors="replace") as f:
            for raw in f:
                t, _, s = raw.rstrip("\n").partition(" ")
                t = num(t, 0)
                if "[boot] reset_reason=" in s:
                    self.boot += 1
                    clock = 0
                    self.resets.append((t, s.split("reset_reason=", 1)[1]))
                elif "[mesh] info id=" in s:
                    me = kv(s)["id"]
                    self.ids.add(me)
                elif "@C " in s:
                    f8 = s[s.index("@C ") :].split()
                    if len(f8) == 9:
                        src, seq, serr, mesh, err = (
                            f8[2],
                            num(f8[3]),
                            num(f8[5]),
                            num(f8[6]),
                            num(f8[7]),
                        )
                        if None not in (seq, serr, mesh, err) and serr <= 50:
                            self.frames.setdefault((src, seq), []).append(
                                (t, self.boot, mesh, src == me, err, f8[8])
                            )
                elif "@F " in s:
                    v = [num(x) for x in s[s.index("@F ") :].split()[1:]]
                    if len(v) == 6 and None not in v:
                        self.beats.append((t, self.boot, v[1], v[2], v[4], v[5]))
                elif "@B " in s:
                    self.view.append((t, s[s.index("@B ") :].split()))
                elif "@H " in s:
                    v = [num(x) for x in s[s.index("@H ") :].split()[1:]]
                    if len(v) == 8 and None not in v:
                        self.heap.append((t, self.boot, v[1], v[2], v[3], v[4], v[5], v[6]))
                        self.drops = max(self.drops, v[6])
                elif "@O " in s:
                    o6 = s[s.index("@O ") :].split()
                    self.hops += len(o6[3]) // 4 if len(o6) == 6 else 0
                elif "@R " in s:
                    self.heard += 1
                elif "@T " in s:
                    self.sent += 1
                elif "@E " in s:
                    e14 = s[s.index("@E ") :].split()
                    if len(e14) == 15 and num(e14[11]) is not None:
                        if e14[12] == "0":
                            self.ex.setdefault((self.boot, me, e14[2]), []).append(num(e14[11]))
                        else:
                            self.ex_bad += 1
                elif "[mt] ap tsf=" in s:
                    k = kv(s)
                    m = num(k.get("mesh"))
                    if m is not None and k.get("st") != "unsynced":
                        self.ap[k["tsf"]] = (self.boot, m, k.get("st"))
                elif "[mt] st " in s:
                    k = kv(s)
                    k["state"] = s.split("[mt] st ", 1)[1].split()[0]
                    now = num(k.get("now"), 0)
                    if (
                        now + 1_000_000 < clock
                    ):  # its clock went back: a restart whose text was missed
                        self.boot += 1
                        self.resets.append((t, "seen by its clock"))
                    clock = now
                    self.st.append((t, self.boot, k))
                elif "[mt] step " in s:
                    self.steps += 1
                elif "[mesh] range id=" in s:
                    k = kv(s)
                    v = [
                        num(k.get(x)) for x in ("range_mm", "sigma_mm", "n", "oneway_mm", "age_ms")
                    ]
                    if None in v:
                        continue
                    e = self.ranges.setdefault((self.boot, me, k["id"]), [])
                    key = (v[0], v[1], v[2], v[3])
                    if not e or e[-1][1] != key:  # a new estimate, not the same one asked again
                        e.append(
                            (t, key, k.get("phase_self"), k.get("phase_peer"), k.get("two_way"))
                        )
                elif "[log] build=" in s:
                    self.drops = max(self.drops, num(kv(s).get("drops"), 0))


def frame_diffs(a: "Rec", b: "Rec") -> dict:
    """Mesh time of `a` minus `b` at the same time beacon: {"third": a frame both heard,
    "ab"/"ba": sent by one and heard by the other} -> [(computer time, µs, stated errors)]."""
    out: dict = {"third": [], "ab": [], "ba": []}
    for k, va in a.frames.items():
        for x in va:
            for y in b.frames.get(k, ()):
                if abs(x[0] - y[0]) > 5_000_000 or "unsynced" in (x[5], y[5]):
                    continue  # another frame with the same number, or no mesh time yet
                kind = "ab" if x[3] else "ba" if y[3] else "third"
                out[kind].append((x[0], x[2] - y[2], max(x[4], y[4])))
    return out


def sync_report(rs: list) -> None:
    print(
        "\n== Sync, measured: difference of two boards' mesh time at one and the same radio frame"
    )
    for i, a in enumerate(rs):
        for b in rs[i + 1 :]:
            d = frame_diffs(a, b)
            for kind, what in (
                ("third", "at a third board's frames"),
                ("two", "at their own frames, both ways"),
            ):
                if kind == "two":
                    # One way holds the difference plus the delay, the other minus it: the mean
                    # of neighbouring ones is the difference.
                    ba = sorted(d["ba"])
                    v, j = [], 0
                    for t, x, e in sorted(d["ab"]):
                        while j + 1 < len(ba) and abs(ba[j + 1][0] - t) <= abs(ba[j][0] - t):
                            j += 1
                        if ba and abs(ba[j][0] - t) < 1_000_000:
                            v.append((t, (x + ba[j][1]) / 2, max(e, ba[j][2])))
                else:
                    v = d[kind]
                if len(v) < 20:
                    print("%s-%s %s: too few (%d)" % (a.name, b.name, what, len(v)))
                    continue
                ab = [abs(x[1]) for x in v]
                over = sum(abs(x[1]) > x[2] for x in v)
                print(
                    "%s-%s %s: p50 %.0f us, p99 %.0f us, largest %.0f us, mean %+.1f us, %d frames; "
                    "larger than the stated error in %.1f %%"
                    % (
                        a.name,
                        b.name,
                        what,
                        pct(ab, 50),
                        pct(ab, 99),
                        max(ab),
                        statistics.fmean(x[1] for x in v),
                        len(v),
                        100 * over / len(v),
                    )
                )


def f_measure(beats: list, period: float, offset: float | None) -> tuple[float, float]:
    """(F-measure at +-70 ms, the click track's offset in ms) of beat times (µs) against
    clicks every `period` µs; an unknown offset is the one the beats agree on."""
    if offset is None:
        a = [2 * math.pi * (b % period) / period for b in beats]
        offset = math.atan2(sum(map(math.sin, a)), sum(map(math.cos, a))) / (2 * math.pi) * period
    off = [(b - offset + period / 2) % period - period / 2 for b in beats]
    hit = {round((b - offset) / period) for b, o in zip(beats, off) if abs(o) <= 70_000}
    clicks = max(1, round((beats[-1] - beats[0]) / period) + 1)
    p, r = len(hit) / len(beats), len(hit) / clicks
    return (2 * p * r / (p + r) if p + r else 0.0), offset / 1000


def beat_report(rs: list, bpm: float) -> None:
    if not any(r.view for r in rs):
        return
    print("\n== Beats")
    for r in rs:
        out = [num(v[27], 0) / 100 for _, v in r.view if len(v) > 38]
        own = [num(v[12], 0) / 100 for _, v in r.view if len(v) > 38]
        conf = [num(v[30], 0) / 1000 for _, v in r.view if len(v) > 38]
        live = [num(v[19], 0) for _, v in r.view if len(v) > 38]
        if out:
            print(
                "%s: tempo %.1f (own microphone alone %.1f), confidence %.2f, streams used %.1f, "
                "beats shown %d, packets sent %d heard %d, sound seconds %.0f"
                % (
                    r.name,
                    statistics.median(out),
                    statistics.median(own),
                    statistics.median(conf),
                    statistics.fmean(live),
                    len(r.beats),
                    r.sent,
                    r.heard,
                    r.hops / 100,
                )
            )
        if r.beats:
            late = [b[5] / 1000 for b in r.beats]
            print(
                "%s: light on %.1f ms after the beat (p99 %.1f ms)"
                % (r.name, pct(late, 50), pct(late, 99))
            )
        if bpm and len(r.beats) > 10:
            f, off = f_measure([b[2] for b in r.beats], 60e6 / bpm, None)
            print(
                "%s: F-measure %.3f against %g clicks a minute (constant offset %.0f ms taken out)"
                % (r.name, f, bpm, off)
            )
    for i, a in enumerate(rs):
        for b in rs[i + 1 :]:
            ys = sorted(x[2] for x in b.beats)
            d = []
            for x in a.beats:
                j = bisect.bisect(ys, x[2])
                n = min((y - x[2] for y in ys[max(0, j - 1) : j + 1]), key=abs, default=None)
                if n is not None and abs(n) < x[4] / 2:
                    d.append(abs(n) / 1000)
            if len(d) > 10:
                print(
                    "%s-%s: lights apart p50 %.1f ms, p99 %.1f ms, %d beats (on mesh time: add the sync spread above)"
                    % (a.name, b.name, pct(d, 50), pct(d, 99), len(d))
                )


def memory_report(rs: list) -> None:
    for r in rs:
        if r.heap:
            print(
                "%s: lowest free memory %d B, largest piece at least %d B, chip %.0f to %.0f C, "
                "start counter %d to %d"
                % (
                    r.name,
                    min(h[5] for h in r.heap),
                    min(h[6] for h in r.heap),
                    min(h[3] for h in r.heap) / 100,
                    max(h[3] for h in r.heap) / 100,
                    r.heap[0][2],
                    r.heap[-1][2],
                )
            )


def summary(out: str, bpm: float = 0) -> int:
    rs = [Rec(p) for p in sorted(glob.glob(os.path.join(out, "board*.log")))]
    if not rs:
        print("no recordings in %s" % out)
        return 1
    print("\n== Boards")
    for r in rs:
        print(
            "%s  id %s  restarts seen %d  console records lost %d"
            % (r.name, ",".join(sorted(r.ids)) or "?", len(r.resets), r.drops)
        )
    events = os.path.join(out, "events.txt")
    if os.path.exists(events) and os.path.getsize(events):
        print("\n== Channel changes and missing boards")
        for x in open(events, encoding="utf-8"):
            t, _, what = x.rstrip("\n").partition(" ")
            print(time.strftime("%H:%M:%S", time.localtime(int(t) / 1e6)), what)
        print()
    memory_report(rs)
    sync_report(rs)
    if any(r.ap for r in rs):
        print("at the same access point beacon:")
    for i, a in enumerate(rs):
        for b in rs[i + 1 :]:
            both = [k for k in a.ap if k in b.ap]
            d = [a.ap[k][1] - b.ap[k][1] for k in both]
            if len(d) < 5:
                continue
            ab = [abs(x) for x in d]
            print(
                "%s-%s: spread p50 %d us, p99 %d us, largest %d us, mean offset %+.0f us, %d beacons"
                % (a.name, b.name, pct(ab, 50), pct(ab, 99), max(ab), statistics.fmean(d), len(d))
            )
    print("stated by the boards (for comparison only):")
    for r in rs:
        good = [
            num(k.get("err"))
            for _, _, k in r.st
            if num(k.get("err")) is not None and num(k.get("err")) < 2**31
        ]
        names: dict = {}
        for _, _, k in r.st:
            names[k["state"]] = names.get(k["state"], 0) + 1
        drift = [num(k.get("drift_ppb")) for _, _, k in r.st if num(k.get("drift_ppb")) is not None]
        print(
            "%s: states %s, stated error p50 %s us, p99 %s us, clock steps %d, drift against the radio clock %s ppb"
            % (
                r.name,
                names,
                pct(good, 50) if good else "?",
                pct(good, 99) if good else "?",
                r.steps,
                "%d" % statistics.median(drift) if drift else "?",
            )
        )
    print("\n== Single ranging exchanges (raw round trip in metres of distance, no calibration)")
    for r in rs:
        for (boot, me, peer), v in sorted(r.ex.items()):
            m = [(x / 4 - 1424.0) / 640 * 299.792458 / 2 for x in v]
            sd = statistics.pstdev(m)
            print(
                "%s start %d  %s->%s  mean %+.2f m  scatter of one exchange %.2f m  %d exchanges"
                % (r.name, boot, me, peer, statistics.fmean(m), sd, len(m))
            )
        if r.ex_bad:
            print("%s: %d exchanges outside the window" % (r.name, r.ex_bad))
    print("\n== Ranges (uncalibrated: each pair needs one run at a measured distance)")
    print("per restart: mean of the estimates, their scatter, how many")
    allm: dict = {}
    for r in rs:
        for (boot, me, peer), e in sorted(r.ranges.items()):
            e = [x for x in e if x[1][2] >= 8] or e
            mm = [x[1][0] for x in e]
            mean = statistics.fmean(mm) / 1000
            sd = statistics.pstdev(mm) / 1000
            ph = sorted({"%s/%s" % (x[2], x[3]) for x in e})
            allm.setdefault(tuple(sorted((me, peer))), []).append((r.name, boot, mean))
            print(
                "%s start %d  %s->%s  %+.2f m  scatter %.2f m  %d estimates  clock states %s  both directions %d %%"
                % (
                    r.name,
                    boot,
                    me,
                    peer,
                    mean,
                    sd,
                    len(mm),
                    " ".join(ph),
                    100 * sum(x[4] in ("1", "true") for x in e) // len(e),
                )
            )
    for pair, v in sorted(allm.items()):
        ms = [x[2] for x in v]
        print(
            "pair %s-%s: %+.2f m over %d starts/ends, spread between them %.2f m"
            % (*pair, statistics.fmean(ms), len(ms), max(ms) - min(ms))
        )
    beat_report(rs, bpm)
    return 0


# A fresh install is marked valid from 20 s on and given up at 120 s (firmware/ota/src/boot.rs
# HEALTHY_AFTER_MS, HEALTH_DEADLINE_MS): after that long without a restart it is settled.
SETTLE_S = 125.0
LOADER_S = 60.0  # the loader's last line this long ago and no app: it stays (recovery)


def settle(p, limit: float = SETTLE_S, clock=time.monotonic) -> str:
    """Waits until a restart can't end an unproven install: "valid" (the board said so), "old"
    (it ran for `limit` seconds without a restart) or "recovery" (the recovery program runs)."""
    tail, loader, t0, end = b"", False, clock(), clock() + 3 * limit
    while clock() < end:
        b = p.read()
        if b is None:
            raise OSError("port lost")
        buf = tail + b
        *lines, tail = buf.split(b"\n")
        for x in lines:
            if b"marked valid" in x:
                return "valid"
            if b"[loader] " in x:  # also runs for a moment after a flash, then starts the app
                loader, t0 = True, clock()
            if b"[boot] reset_reason=" in x:
                loader, t0 = False, clock()
        if clock() - t0 >= (LOADER_S if loader else limit):
            return "recovery" if loader else "old"
    raise OSError("the board keeps restarting")


def check(ports: list) -> int:
    ports = ports or sorted(glob.glob("/dev/cu.usbmodem*"))
    if not ports:
        print("no boards found (/dev/cu.usbmodem*)")
        return 1
    bad = 0
    for i, path in enumerate(ports):
        print("== port %d of %d" % (i + 1, len(ports)))

        def answers(p, seconds: float) -> tuple[bool, bool]:
            """(the console answered, a start was seen)"""
            buf, end, ask = b"", time.monotonic() + seconds, 0.0
            while time.monotonic() < end:
                if time.monotonic() >= ask:
                    p.write(b"\nLOG TEXT\n")
                    ask = time.monotonic() + 2
                b = p.read()
                if b is None:
                    raise OSError("port lost")
                buf += b
                if b"[log] build=" in buf:
                    return True, b"ESP-ROM" in buf or b"rst:0x" in buf
            return False, b"ESP-ROM" in buf or b"rst:0x" in buf

        try:
            p = Tty(path)
            ok, started = answers(p, 10)
        except OSError as e:
            print("FAIL opening or reading: %s" % e)
            bad += 1
            continue
        print("%s the console answers" % ("PASS" if ok else "FAIL"))
        print("%s opening the port leaves the board running" % ("FAIL" if started else "PASS"))
        bad += (not ok) + started
        print(
            "waiting until the firmware is marked valid (at most 2 minutes, don't unplug)",
            flush=True,
        )
        try:
            how = settle(p)
        except OSError as e:
            how = str(e)
        if how not in ("valid", "old"):
            print(
                "FAIL no restart tried: %s"
                % ("the recovery program runs" if how == "recovery" else how)
            )
            bad += 1
            p.close()
            continue
        print(
            "PASS %s"
            % ("marked valid" if how == "valid" else "running for 2 minutes without a restart")
        )
        t0, lost, ok, started = time.monotonic(), 0, False, False
        try:
            p.restart()
        except OSError as e:
            print("note: the port went away during the restart (%s)" % e)
        while time.monotonic() - t0 < 40 and not ok:
            try:
                if p is None:
                    p = Tty(path)
                got, seen = answers(p, 4)
                ok, started = got, started or seen
            except OSError:
                lost += 1
                if p is not None:
                    try:
                        p.close()
                    except OSError:
                        pass
                p = None
                time.sleep(0.2)
        print(
            "%s after a restart over USB the console answers again (%.1f s; port away: %s; start text seen: %s)"
            % (
                "PASS" if ok and (lost or started) else "FAIL",
                time.monotonic() - t0,
                "yes" if lost else "no",
                "yes" if started else "no",
            )
        )
        bad += not (ok and (lost or started))
        if p is not None:
            p.close()
    print("ALL PASS" if not bad else "%d FAILED" % bad)
    return 1 if bad else 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("record")
    r.add_argument("port", nargs="*")
    r.add_argument("--out", required=True, help="folder for this run")
    r.add_argument("--note", default="")
    r.add_argument(
        "--quiet",
        action="store_true",
        help="no status questions to the board (for a walk over channels); its own records go on",
    )
    r.add_argument(
        "--wifi", action="store_true", help="ask for the Wi-Fi and send it to the boards"
    )
    r.add_argument("--seconds", type=float, default=0, help="stop by itself after this long")
    r.add_argument("--period-ms", type=int, default=1000, help="measure each pair this often")
    r.add_argument(
        "--channel",
        type=int,
        default=6,
        choices=range(1, 14),
        help="the mesh's channel without a network",
    )
    r.add_argument(
        "--restarts", type=int, default=0, help="restart every board this many times, in turn"
    )
    r.add_argument("--restart-every", type=float, default=90, help="seconds between two restarts")
    r.add_argument(
        "--send",
        action="append",
        default=[],
        help="a console command for every board after its setup",
    )
    r.add_argument(
        "--keep",
        action="store_true",
        help="the boards store the key: after a restart they are back in the mesh by themselves",
    )
    r.add_argument(
        "--watch",
        action="store_true",
        help="only record: no key, no Wi-Fi, no ranging command (what a board does by itself)",
    )
    r.add_argument("--bpm", type=float, default=0, help="the click track's tempo, for the summary")
    r.add_argument("--key", default=KEYFILE, help=argparse.SUPPRESS)
    s = sub.add_parser("summary")
    s.add_argument("out")
    s.add_argument("--bpm", type=float, default=0, help="the click track's tempo")
    c = sub.add_parser("check")
    c.add_argument("port", nargs="*")
    a = ap.parse_args()
    if a.cmd == "check":
        return check(a.port)
    if a.cmd == "summary":
        return summary(a.out, a.bpm)
    Recorder(a).run(a.seconds)
    return summary(a.out, a.bpm)


if __name__ == "__main__":
    sys.exit(main())
