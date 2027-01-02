"""One board booking for a whole CI run's mesh tests (job 2, step 1; off by default).

Today every mesh HITL test books its own 2-3 C6 of one rig (mesh_gang.acquire_gang, one
shaped reservation) and waits in the rig's queue for them. This broker, one process per
HITL job, instead books a few shaped groups of GROUP_SIZE C6 (at most one per rig, at most
k), holds their leases and hands a free group to each waiting mesh test in turn, so the
group is collected once and the tests run back to back inside it.

Nothing changes unless $HITL_MESH_BROKER names the broker's unix socket: acquire_gang then
asks the broker first (`brokered_gang`), and books as today when the broker is not there,
declines, or fails.

The rules:
- **Queue.** The longest expected test first when the broker knows durations (--expect),
  else first come, first served. A retry (a target that asked before: bazel's
  --flaky_test_attempts) goes to the back.
- **Leases.** Each group is a hitl_client.Reservation: its own heartbeat thread keeps the
  lease; a group whose heartbeat thread has ended (the rig ended the lease) is dropped.
  $HITL_HOLD_MAX stays per test (each test's handle runs the hold watchdog); the broker
  re-books a free group once it has held it REBOOK_S (45 min), and never hands a group to
  a test whose expected duration would take the hold past MAX_HOLD_S.
- **A lost answer is not retried (#2509).** A POST /reserve with no answer within 60 s may
  have booked: the broker books nothing on that rig for LOST_ANSWER_COOLDOWN_S (longer
  than the rig's lease, so a booking nobody heard of has lapsed by then).
- **Isolation.** A group goes to the next test only after every board was reset and READ
  BACK clean (`reset_group`): the data partitions (NVS: Wi-Fi credentials; storage: mesh
  state, device key, certificate; coredump) are erased, each erased region is read back
  and must be all 0xFF, and the board must boot into its app, unprovisioned (BLE
  advertising). A failed light reset, a test that crashed, was cancelled or lost a DUT,
  or a test process that vanished without handing back, means a full reset (whole-chip
  erase, read-back, ROM health check). If that fails too the group is released and a new
  one booked. The flash is read and compared INSIDE the reservation: its contents (they
  may hold credentials and keys, and this repo is public) are never logged, printed,
  stored or copied off the rig. Only offsets, sizes and clean/not-clean verdicts are.
- **Named units, a pinned rig.** Such a request is served only by a held group that has
  those units (on that rig), when it is free; with none it is declined at once and the
  test books as today. (mesh_spike hands back a known-bad pair and asks for a named pair
  on the same rig: booking that past the broker would queue behind the broker's lease.)
- **Work runs out.** A free group is released once no queued request and no expected one
  (--expect targets that have not asked yet) could use it, after IDLE_RELEASE_S; `stop`
  releases everything.

Protocol (unix stream socket, one JSON object per line):
  test -> broker  {"op": "acquire", "n": 3, "sku": "esp32c6", "target": "//pi/hitl/...:x"}
  broker -> test  {"op": "queued", "ahead": 2}            (every KEEPALIVE_S while waiting)
                  {"op": "grant", "lease": ..., "members": [...], "ssh_key": ...} or
                  {"op": "decline", "why": ...}          (the test books as today)
  test -> broker  {"op": "release", "outcome": "ok" | "failed" | "crashed" | ...}
  broker -> test  {"op": "ok"}
The test keeps the connection open while it holds the group: if its process dies, the
broker sees the end of the stream and treats the group as crashed (full reset). The grant
carries the group's ephemeral ssh key (made by the broker's Reservation for this lease
only); the socket is owner-only (0600), and the test writes the key into its own 0700
temp dir and deletes it on hand-back.

By hand, around a bazel test run (not wired into hitl.yaml yet):
  python3 pi/hitl/harness/mesh_group_broker.py serve --socket "$PWD/mesh.sock" --groups 2 \
      --priority dev --expect mesh-targets.txt &
  bazel test --test_env=HITL_MESH_BROKER="$PWD/mesh.sock" ... <mesh targets>
  python3 pi/hitl/harness/mesh_group_broker.py stop --socket "$PWD/mesh.sock"
The socket must be reachable from the test (a sandboxed test may need
--sandbox_writable_path=<its dir>); if it is not, every test books as today.
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import re
import shlex
import shutil
import signal
import socket
import sys
import tempfile
import threading
import time
from dataclasses import dataclass, field

import hitl_client
from hitl_client import DutUnreachable, Reservation, ReserveError, ReserveTimeout, RigLost

ENV = "HITL_MESH_BROKER"
SKU = "esp32c6"
GROUP_SIZE = 3
MAX_GROUPS = 6
REBOOK_S = float(os.environ.get("HITL_MESH_REBOOK_S") or 45 * 60)
MAX_HOLD_S = 3600.0  # today's longest hold: one test's HITL_HOLD_MAX
IDLE_RELEASE_S = 30.0  # a free group with no use waits this long (a retry comes at once)
LOST_ANSWER_COOLDOWN_S = 600.0
BOOK_RETRY_S = 60.0  # after a failed booking, before the next try
KEEPALIVE_S = 30.0
CONNECT_TIMEOUT_S = 5.0
HAND_BACK_TIMEOUT_S = 15.0
LIGHT_RESET_TIMEOUT_S = 300.0
FULL_RESET_TIMEOUT_S = 600.0
# A test's way out of its group, as the broker grades it: these get a light reset.
CLEAN_OUTCOMES = ("ok", "failed")


def log(msg: str) -> None:
    print(f"[mesh-broker] {time.strftime('%H:%M:%SZ', time.gmtime())} {msg}", flush=True)


# ---------------------------------------------------------------- wire format
def send(sock: socket.socket, obj: dict) -> None:
    sock.sendall((json.dumps(obj) + "\n").encode())


class Lines:
    """Newline-delimited JSON from a socket. read(timeout) -> dict, None on a timeout;
    raises EOFError when the peer has gone."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock, self.buf = sock, b""

    def read(self, timeout: float | None) -> dict | None:
        while b"\n" not in self.buf:
            self.sock.settimeout(timeout)
            try:
                chunk = self.sock.recv(65536)
            except socket.timeout:
                return None
            if not chunk:
                raise EOFError("connection closed")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        try:
            msg = json.loads(line)
        except ValueError as e:
            raise EOFError(f"bad message: {e}") from e
        if not isinstance(msg, dict):
            raise EOFError("bad message: not an object")
        return msg


# ---------------------------------------------------------------- the broker
@dataclass
class Group:
    gid: str
    res: Reservation
    base: str
    booked_at: float
    state: str = "free"  # free | busy | resetting | releasing
    reset: str | None = None  # None (clean) | "light" | "full"
    turns: int = 0
    idle_since: float = 0.0
    holder: str = ""

    @property
    def clean_free(self) -> bool:
        return self.state == "free" and self.reset is None


@dataclass
class Request:
    seq: int
    n: int
    target: str
    expected_s: float | None
    retry: bool
    event: threading.Event = field(default_factory=threading.Event)
    group: Group | None = None
    declined: str = ""
    # A request that names units (or pins a rig) can only use a held group that has them
    # (or is on that rig); a new booking never serves it.
    units: list = field(default_factory=list)
    server: str = ""

    @property
    def constrained(self) -> bool:
        return bool(self.server) or any(self.units)


class LostAnswer(ReserveError):
    """A booking's POST /reserve got no answer in time on `base`: it may have booked."""

    def __init__(self, base: str, msg: str) -> None:
        super().__init__(msg)
        self.base = base


def read_expect(path: str | None) -> dict[str, float | None]:
    """--expect: one mesh target per line, optionally followed by its expected seconds."""
    out: dict[str, float | None] = {}
    if not path:
        return out
    with open(path) as f:
        for line in f:
            parts = line.split("#", 1)[0].split()
            if not parts:
                continue
            secs = None
            if len(parts) > 1:
                try:
                    secs = float(parts[1])
                except ValueError:
                    secs = None
            out[parts[0]] = secs
    return out


def lease_alive(res: Reservation) -> bool:
    """A held lease is alive while its heartbeat thread runs: the thread ends only when
    the rig has ended the reservation (Reservation._gone_while_held) or on release."""
    t = getattr(res, "_hb_thread", None)
    return t is None or t.is_alive()


class Broker:
    """The broker's state and decisions. `step()` decides under the lock and runs the slow
    actions (book, reset, release) outside it through `spawn` (a thread each by default;
    the unit tests run them inline on a logical clock)."""

    def __init__(
        self,
        k: int,
        book=None,
        reset=None,
        release=None,
        clock=time.monotonic,
        spawn=None,
        expect: dict[str, float | None] | None = None,
        group_size: int = GROUP_SIZE,
        rebook_s: float = REBOOK_S,
        max_hold_s: float = MAX_HOLD_S,
        idle_release_s: float = IDLE_RELEASE_S,
        cooldown_s: float = LOST_ANSWER_COOLDOWN_S,
        book_retry_s: float = BOOK_RETRY_S,
        log=log,
        force_crash: dict[str, float] | None = None,
    ) -> None:
        self.k = max(1, min(int(k), MAX_GROUPS))
        self.book = book or book_group
        self.reset = reset or reset_group
        self.release_res = release or release_group
        self.clock = clock
        self.spawn = spawn or (lambda fn: threading.Thread(target=fn, daemon=True).start())
        self.expected = dict(expect or {})
        self.outstanding = set(self.expected)  # expected targets that have not asked yet
        self.asked: set[str] = set()
        self.group_size = group_size
        self.rebook_s, self.max_hold_s = rebook_s, max_hold_s
        self.idle_release_s, self.cooldown_s = idle_release_s, cooldown_s
        self.book_retry_s = book_retry_s
        self.log = log
        self.cond = threading.Condition()
        self.groups: list[Group] = []
        self.queue: list[Request] = []
        self.booking = False
        self.book_error = ""
        self.next_book_at = 0.0
        self.cooldown: dict[str, float] = {}  # rig -> no booking there before this time
        self.stopping = False
        self._seq = 0
        self._gid = 0
        self.busy_actions = 0  # actions running now (stop() waits for them, bounded)
        # Board check only (`serve --force-crash`): the first grant to each named target
        # tells it to die mid-test, so a crash's full reset is proven between real tests.
        self.force_crash = dict(force_crash or {})
        self.handovers: list[dict] = []  # per hand-back: outcome, reset kind, seconds to clean

    # -- requests ------------------------------------------------------------------
    def request(
        self, n: int, target: str = "", units: list | None = None, server: str = ""
    ) -> Request:
        """Queue a test's request for n boards (the caller waits on `event`). `units`
        (a name, or None for any board, per slot) and `server` restrict it to a held
        group that has those units / is on that rig; with none such it is declined at
        once (the test books as today)."""
        with self.cond:
            self._seq += 1
            retry = bool(target) and target in self.asked
            expected = None if retry else self.expected.get(target)
            req = Request(
                self._seq, n, target, expected, retry, units=list(units or []), server=server
            )
            if target:
                self.asked.add(target)
                self.outstanding.discard(target)
            if self.stopping:
                req.declined = "the broker is stopping"
                req.event.set()
            elif not 1 <= n <= self.group_size or (req.units and len(req.units) != n):
                req.declined = f"{n} boards: a group has {self.group_size}"
                req.event.set()
            elif req.constrained and not any(
                self._serves(g, req) for g in self.groups if g.state != "releasing"
            ):
                req.declined = "no held group has those units / is on that rig"
                req.event.set()
            else:
                self.queue.append(req)
        self.step()
        return req

    def cancel(self, req: Request) -> None:
        """The test went away while queued (or after a grant it never took)."""
        with self.cond:
            if req in self.queue:
                self.queue.remove(req)
            g = req.group
        if g is not None:
            self.hand_back(g, "crashed")
        else:
            self.step()

    def hand_back(self, g: Group, outcome: str) -> None:
        """The test is done with group g: reset before the next one."""
        with self.cond:
            if g.state != "busy":
                return
            g.state = "free"
            g.reset = "light" if outcome in CLEAN_OUTCOMES else "full"
            g.idle_since = self.clock()
            g.handed_back_at = self.clock()
            g.handed_back_outcome = outcome
            self.log(
                f"{g.gid}: handed back by {g.holder or 'a test'} ({outcome}): "
                f"{g.reset} reset before the next test"
            )
            g.holder = ""
        self.step()

    @staticmethod
    def _serves(g: Group, req: Request) -> bool:
        """Whether group g can serve req (pure): its rig, and every named unit in it."""
        if req.server and req.server.rstrip("/") != (g.base or "").rstrip("/"):
            return False
        have = {m._unit for m in g.res.members}
        return all(u in have for u in req.units if u)

    @staticmethod
    def members_for(g: Group, req: Request) -> list:
        """g's members for req's slots, in order: a named slot gets that unit, the others
        the group's remaining members in their order."""
        named = {u for u in req.units if u}
        rest = [m for m in g.res.members if m._unit not in named]
        slots = req.units or [None] * req.n
        by_name = {m._unit: m for m in g.res.members}
        return [by_name[u] if u else rest.pop(0) for u in slots]

    def _order(self) -> list[Request]:
        """Longest expected first; unknown durations and retries after, first come first."""
        return sorted(
            self.queue,
            key=lambda r: (r.expected_s is None, -(r.expected_s or 0.0), r.seq),
        )

    # -- decisions -----------------------------------------------------------------
    def step(self) -> None:
        actions = []
        with self.cond:
            now = self.clock()
            # Groups whose lease the rig ended: drop them (a new one is booked on demand).
            # (A held group's test sees the loss itself; its group goes at hand-back.)
            for g in list(self.groups):
                if g.state == "free" and not lease_alive(g.res):
                    self.log(f"{g.gid}: the rig ended its lease; dropping it")
                    self._retire(g, "cancelled", actions)
            # Re-book a free group held REBOOK_S, so no daemon sees a hold longer than today's.
            for g in self.groups:
                if g.state == "free" and now - g.booked_at >= self.rebook_s:
                    self.log(f"{g.gid}: held {now - g.booked_at:.0f}s; re-booking")
                    self._retire(g, None, actions)
            # Hand clean groups to the queue, in order: the first request whose expected
            # duration fits the group's remaining hold; none fits -> a fresh group.
            for g in [g for g in self.groups if g.clean_free]:
                if not self.queue:
                    break
                age = now - g.booked_at
                usable = [r for r in self._order() if self._serves(g, r)]
                if not usable:
                    continue
                fits = [
                    r for r in usable if not r.expected_s or age + r.expected_s <= self.max_hold_s
                ]
                if not fits:
                    self.log(
                        f"{g.gid}: held {age:.0f}s; the next test would take the hold past "
                        f"{self.max_hold_s:.0f}s; re-booking"
                    )
                    self._retire(g, None, actions)
                    continue
                req = fits[0]
                self.queue.remove(req)
                g.state, g.turns, g.holder = "busy", g.turns + 1, req.target
                req.group = g
                req.event.set()
                self.log(f"{g.gid}: turn {g.turns} -> {req.target or 'a test'} ({req.n} boards)")
            # Dirty free groups: reset them (light, or full after a crash). Not once every
            # expected test has had its turn and none waits: the group then only waits out
            # the retry grace and is released (the release parks the boards); a reset
            # would race the broker's stop. A retry that asks in the grace gets the reset.
            done = bool(self.expected) and not self.outstanding and not self.queue
            for g in self.groups:
                if g.state == "free" and g.reset is not None and done:
                    if now - g.idle_since >= self.idle_release_s:
                        self.log(f"{g.gid}: every expected test has had its turn; releasing")
                        self._retire(g, None, actions)
                elif g.state == "free" and g.reset is not None:
                    g.state = "resetting"
                    actions.append(lambda g=g, kind=g.reset: self._do_reset(g, kind))
            # Release what no queued or expected request can use.
            demand = len(self.queue) + len(self.outstanding)
            soon = [g for g in self.groups if g.clean_free or g.state == "resetting"]
            surplus = len(soon) - demand
            for g in sorted(self.groups, key=lambda g: g.booked_at):
                if surplus <= 0:
                    break
                if g.clean_free and now - g.idle_since >= self.idle_release_s:
                    self.log(f"{g.gid}: no mesh test left that could use it; releasing")
                    self._retire(g, None, actions)
                    surplus -= 1
            # Book another group while requests wait with nothing free for them.
            live = [g for g in self.groups if g.state != "releasing"]
            free_soon = [g for g in live if g.clean_free or g.state == "resetting"]
            need = len([r for r in self.queue if not r.constrained]) - len(free_soon)
            if (
                need > 0
                and len(live) < self.k
                and not self.booking
                and not self.stopping
                and now >= self.next_book_at
            ):
                # A group being released may be booked again on its rig at once.
                exclude = {g.base for g in live} | {
                    b for b, until in self.cooldown.items() if until > now
                }
                self.booking = True
                actions.append(lambda ex=exclude: self._do_book(ex))
            # A request for named units whose group went away: it books as today.
            for req in [r for r in self.queue if r.constrained]:
                if not any(self._serves(g, req) for g in live):
                    req.declined = "the group with those units was released"
                    req.event.set()
                    self.queue.remove(req)
            # No group, none coming: the tests book as today rather than wait on us.
            if self.queue and not live and not self.booking and self.book_error:
                for req in self.queue:
                    req.declined = f"no group ({self.book_error})"
                    req.event.set()
                self.queue.clear()
            self.busy_actions += len(actions)
            self.cond.notify_all()
        for a in actions:
            self.spawn(self._counted(a))

    def _counted(self, fn):
        def run() -> None:
            try:
                fn()
            finally:
                with self.cond:
                    self.busy_actions -= 1
                    self.cond.notify_all()

        return run

    def _retire(self, g: Group, outcome: str | None, actions: list) -> None:
        g.state = "releasing"
        actions.append(lambda: self._do_release(g, outcome))

    # -- actions (outside the lock) ------------------------------------------------
    def _do_book(self, exclude: set[str]) -> None:
        try:
            res = self.book(exclude)
        except LostAnswer as e:
            with self.cond:
                self.booking = False
                self.book_error = str(e)
                self.cooldown[e.base] = self.clock() + self.cooldown_s
            self.log(
                f"booking on {e.base}: no answer in time; it may have booked, so no booking "
                f"there for {self.cooldown_s:.0f}s (not retried)"
            )
            self.step()
            return
        except BaseException as e:  # noqa: BLE001 - reported; the tests book as today
            with self.cond:
                self.booking = False
                self.book_error = str(e) or type(e).__name__
                self.next_book_at = self.clock() + self.book_retry_s
            self.log(f"booking failed: {self.book_error}")
            self.step()
            return
        with self.cond:
            self.booking = False
            self.book_error = ""
            self._gid += 1
            now = self.clock()
            g = Group(f"g{self._gid}", res, res.server or "", now, idle_since=now)
            stopping = self.stopping
            if stopping:
                g.state = "releasing"
            self.groups.append(g)
        units = ", ".join(m._unit or "?" for m in res.members)
        self.log(f"{g.gid}: {len(res.members)} boards on {g.base} (reservation {res.id}): {units}")
        if stopping:
            self._do_release(g, "cancelled")
        self.step()

    def _do_reset(self, g: Group, kind: str) -> None:
        ok = self._try_reset(g, kind)
        if not ok and kind == "light":
            self.log(f"{g.gid}: light reset not clean; full reset")
            ok = self._try_reset(g, "full")
        with self.cond:
            if g.state != "resetting":
                return
            if ok:
                g.state, g.reset, g.idle_since = "free", None, self.clock()
            else:
                g.state = "releasing"
            took = self.clock() - getattr(g, "handed_back_at", self.clock())
            self.handovers.append(
                {
                    "group": g.gid,
                    "outcome": getattr(g, "handed_back_outcome", ""),
                    "reset": kind,
                    "clean": ok,
                    "secs": round(took, 1),
                }
            )
        if ok:
            self.log(
                f"{g.gid}: clean (read back) {took:.0f}s after hand-back, ready for the next test"
            )
        else:
            self.log(f"{g.gid}: full reset failed; releasing it and booking another")
            self._do_release(g, "cancelled")
        self.step()

    def _try_reset(self, g: Group, kind: str) -> bool:
        try:
            return bool(self.reset(g.res, kind, lambda m: self.log(f"{g.gid}: {m}")))
        except Exception as e:  # noqa: BLE001 - a reset that raises is a failed reset
            self.log(f"{g.gid}: {kind} reset error: {type(e).__name__}")
            return False

    def _do_release(self, g: Group, outcome: str | None) -> None:
        try:
            self.release_res(g.res, outcome)
        except Exception as e:  # noqa: BLE001 - the lease lapses anyway
            self.log(f"{g.gid}: release: {e}")
        with self.cond:
            if g in self.groups:
                self.groups.remove(g)
            self.cond.notify_all()
        self.log(f"{g.gid}: released")
        self.step()

    # -- stop / status ---------------------------------------------------------------
    def stop(self, wait_s: float = FULL_RESET_TIMEOUT_S + 60) -> None:
        """Decline every queued request, release every group (held ones included: the
        run is over) and wait, bounded, for running actions."""
        actions = []
        with self.cond:
            self.stopping = True
            for req in self.queue:
                req.declined = "the broker is stopping"
                req.event.set()
            self.queue.clear()
            for g in self.groups:
                if g.state != "releasing":
                    if g.state == "resetting":
                        g.state = "releasing"  # _do_reset sees it and leaves it alone
                    self._retire(g, "cancelled" if g.state == "busy" else None, actions)
            self.busy_actions += len(actions)
        for a in actions:
            self.spawn(self._counted(a))
        with self.cond:
            self.cond.wait_for(lambda: self.busy_actions <= 0, timeout=wait_s)

    def status(self) -> dict:
        with self.cond:
            now = self.clock()
            return {
                "groups": [
                    {
                        "group": g.gid,
                        "rig": g.base,
                        "state": g.state,
                        "reset": g.reset,
                        "turns": g.turns,
                        "held_s": round(now - g.booked_at),
                    }
                    for g in self.groups
                ],
                "queued": [r.target or "?" for r in self._order()],
                "expected_left": len(self.outstanding),
                "booking": self.booking,
                "handovers": list(self.handovers),
            }

    # -- grants ----------------------------------------------------------------------
    def grant(self, req: Request) -> dict:
        """The grant a test adopts: the group's lease, its first n members' endpoints and
        the lease's ssh key (see the module docstring)."""
        g = req.group
        assert g is not None
        res = g.res
        with open(res._keyfile) as f:  # the broker's own ephemeral key for this lease
            key = f.read()
        return {
            "op": "grant",
            "group": g.gid,
            "turn": g.turns,
            "lease": res.id,
            "server": res.server,
            "owner": res.owner,
            "priority": res.priority,
            "sku": res.sku,
            "ssh_key": key,
            "members": [
                {"index": i, "unit": m._unit, "host": m.host, "port": m.port, "user": m.user}
                for i, m in enumerate(self.members_for(g, req))
            ],
            **(
                {"crash_after_s": self.force_crash.pop(req.target)}
                if req.target in self.force_crash
                else {}
            ),
        }


# ---------------------------------------------------------------- booking (real rigs)
def _survey(exclude: set[str]):
    probe = Reservation(sku=SKU, exclude_servers=sorted(exclude))
    slots, inventories, errs = probe._survey(probe._pool())
    return probe, slots, inventories, errs


def pick_rig(slots, features: dict, exclude: set[str], n: int = GROUP_SIZE, rng=None) -> str | None:
    """The rig the next group books on (pure): not one already holding a group (or cooling
    down after a lost answer), serving shaped requests, able to run n boards at once."""
    import random

    from mesh_gang import choose_gang_host

    able = [
        s
        for s in slots
        if s.base not in exclude
        and hitl_client.supports({"features": features.get(s.base)}, "shape")
    ]
    return choose_gang_host(able, n, rng or random.Random())


def book_group(exclude: set[str], n: int = GROUP_SIZE) -> Reservation:
    """Book one shaped group of n C6 on a rig not in `exclude` and wait until it is active
    (the usual WaitPolicy and $HITL_DEADLINE). A POST with no answer raises LostAnswer:
    the broker does not book there again for a while (#2509)."""
    probe, slots, inventories, errs = _survey(exclude)
    base = pick_rig(slots, probe.features, exclude, n)
    if base is None:
        raise ReserveError(
            f"no rig (other than {sorted(exclude) or 'none'}) can run a shaped group of {n} "
            f"{SKU}; " + "; ".join(inventories + errs)
        )
    r = Reservation(server=base, sku=SKU, shape=[None] * n, colocate="rf", pinned=True)
    # The tests capture their own serial logs; the broker must not hold the DUT ports.
    r.serial_capture = False
    try:
        r.acquire()
    except ReserveTimeout as e:
        raise LostAnswer(base, f"reserve on {base}: {e}") from e
    # $HITL_HOLD_MAX bounds each test's hold (its handle runs the watchdog), not the
    # broker's: its own timer would SIGTERM the broker. REBOOK_S bounds the group's hold.
    if r._hold_timer is not None:
        r._hold_timer.cancel()
        r._hold_timer = None
    return r


def release_group(res: Reservation, outcome: str | None) -> None:
    res.release(outcome=outcome)


# ---------------------------------------------------------------- reset + read-back
# The script runs INSIDE each member's reservation (python3 + esptool are there). It prints
# only lines "mesh-reset: ..." with offsets, sizes and verdicts; esptool's own output (it
# includes the chip's MAC) and every byte read back stay in the reservation: read-backs go
# to a private temp dir, are compared there and deleted.
RESET_SCRIPT = r"""
import os, re, subprocess, sys, tempfile
mode, ble = sys.argv[1], sys.argv[2]
port = os.environ.get("HITL_TTY", "/dev/ttyACM0")
before = os.environ.get("HITL_ESPTOOL_BEFORE", "").strip().lower().replace("-", "_")
if not before:
    mac = re.match(r"^[0-9A-Fa-f]{2}([:-]?[0-9A-Fa-f]{2}){5}$", os.environ.get("HITL_ADAPTER_SERIAL", "").strip())
    c6 = os.environ.get("HITL_UNIT_TYPE", "").strip() in ("esp32c6", "esp32c3")
    before = "usb_reset" if (c6 or mac) else "default_reset"
v = subprocess.run(["esptool", "version"], capture_output=True, text=True)
m = re.search(r"v?(\d+)\.", (v.stdout or "") + (v.stderr or ""))
v5 = bool(m) and int(m.group(1)) >= 5
def sub(name):
    return name.replace("_", "-") if v5 else name
def esptool(*args, after="no_reset", timeout=240):
    cmd = ["esptool", "--chip", "esp32c6", "--port", port, "--before", sub(before), "--after", sub(after)]
    try:
        quiet = dict(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout)
        return subprocess.run(cmd + list(args), **quiet).returncode
    except subprocess.TimeoutExpired:
        return 124
def say(line):
    print("mesh-reset: " + line, flush=True)
TABLE, TABLE_LEN = 0x8000, 0xC00
def read(d, off, size, name):
    path = os.path.join(d, name)
    if esptool(sub("read_flash"), hex(off), hex(size), path):
        return None
    with open(path, "rb") as f:
        data = f.read()
    os.unlink(path)
    return data
def blank(d, off, size, name):
    data = read(d, off, size, name)
    ok = data is not None and len(data) == size and data.count(0xFF) == size
    del data
    say("region %#x+%#x %s: %s" % (off, size, name, "clean" if ok else "not clean"))
    return ok
def data_parts(table):
    out = []
    for i in range(0, len(table) - 31, 32):
        e = table[i:i + 32]
        if e[:2] != b"\xaa\x50":
            break
        name = re.sub(r"[^A-Za-z0-9_]", "", e[12:28].rstrip(b"\0").decode("ascii", "replace"))[:16] or "data"
        # Data partitions except otadata (which app boots): nvs, nvs_keys, storage, coredump, phy.
        if e[2] == 0x01 and e[3] != 0x00:
            out.append((int.from_bytes(e[4:8], "little"), int.from_bytes(e[8:12], "little"), name))
    return out
with tempfile.TemporaryDirectory(prefix="mesh-reset-") as d:
    os.chmod(d, 0o700)
    table = read(d, TABLE, TABLE_LEN, "table")
    parts = data_parts(table) if table else []
    table = None
    if mode == "light":
        if not parts:
            say("no partition table: not clean")
            sys.exit(3)
        ok = True
        for off, size, name in parts:
            if esptool(sub("erase_region"), hex(off), hex(size)):
                say("erase %#x+%#x %s: failed" % (off, size, name))
                ok = False
        ok = all([blank(d, off, size, name) for off, size, name in parts]) and ok
        if not ok:
            sys.exit(3)
        try:
            mon = ["hitl-monitor", "--reset", "--seconds", "12"]
            p = subprocess.run(mon, capture_output=True, text=True, errors="replace", timeout=90)
            up = re.search(ble, (p.stdout or "") + (p.stderr or "")) is not None
            p = None
        except subprocess.TimeoutExpired:
            up = False
        say("boot: " + ("app up, unprovisioned (advertising)" if up else "not up"))
        # Off the air until the next test flashes it (every test does): an unprovisioned
        # app listens for an open mesh (#721). The ROM download loop, as dut_park does.
        parked = esptool(sub("chip_id")) == 0
        say("park: " + ("rom loop, off the air" if parked else "failed"))
        sys.exit(0 if up else 3)
    if esptool(sub("erase_flash"), timeout=300):
        say("erase chip: failed")
        sys.exit(3)
    ok = all([blank(d, off, size, name) for off, size, name in [(0, 0x10000, "head")] + parts])
    rom = esptool("flash_id" if not v5 else "flash-id", timeout=60) == 0
    say("health: " + ("rom answers, chip blank" if rom else "rom does not answer"))
    sys.exit(0 if ok and rom else 3)
"""

# What the broker logs of a reset: only these shapes, nothing else the rig prints.
_RESET_LINE = re.compile(
    r"^mesh-reset: ("
    r"region 0x[0-9a-f]+\+0x[0-9a-f]+ [A-Za-z0-9_]{1,16}: (clean|not clean)"
    r"|erase (chip|0x[0-9a-f]+\+0x[0-9a-f]+ [A-Za-z0-9_]{1,16}): failed"
    r"|no partition table: not clean"
    r"|boot: (app up, unprovisioned \(advertising\)|not up)"
    r"|park: (rom loop, off the air|failed)"
    r"|health: (rom answers, chip blank|rom does not answer)"
    r")$"
)


def reset_lines(out: str) -> list[str]:
    """The verdict lines of a reset's output (pure); anything else is dropped unread."""
    return [ln[len("mesh-reset: ") :] for ln in out.splitlines() if _RESET_LINE.match(ln)]


def reset_cmd(kind: str) -> str:
    from provision import BLE_UP_RE

    b64 = base64.b64encode(RESET_SCRIPT.encode()).decode()
    py = "import base64,sys;exec(base64.b64decode(sys.argv.pop(1)))"  # argv[1] = the kind
    return f"python3 -c {shlex.quote(py)} {b64} {kind} {shlex.quote(BLE_UP_RE.pattern)}"


def reset_member(m: Reservation, kind: str, log) -> bool:
    """Reset one board (kind "light" or "full") and read it back; True when clean."""
    timeout = LIGHT_RESET_TIMEOUT_S if kind == "light" else FULL_RESET_TIMEOUT_S
    try:
        p = m.ssh_serialized(reset_cmd(kind), capture=True, timeout=timeout)
    except Exception as e:  # noqa: BLE001 - a failed reset, whatever broke
        log(f"{m._unit}: {kind} reset: {type(e).__name__}")
        return False
    verdicts = reset_lines(p.stdout or "")
    log(f"{m._unit}: {kind} reset rc={p.returncode}: " + ("; ".join(verdicts) or "no verdict"))
    return p.returncode == 0 and bool(verdicts)


def reset_group(res: Reservation, kind: str, log) -> bool:
    """Reset every board of the group in parallel; True only when all read back clean."""
    results: list[bool] = [False] * len(res.members)

    def run(i: int) -> None:
        results[i] = reset_member(res.members[i], kind, log)

    ts = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(len(res.members))]
    for t in ts:
        t.start()
    for t in ts:
        t.join(timeout=FULL_RESET_TIMEOUT_S + 60)
    return all(results)


# ---------------------------------------------------------------- server
class Server:
    """The broker behind a unix socket (one thread per connection)."""

    def __init__(self, broker: Broker, path: str) -> None:
        self.broker, self.path = broker, path
        self.sock: socket.socket | None = None
        self.done = threading.Event()

    def start(self) -> None:
        if os.path.exists(self.path):
            os.unlink(self.path)  # a stale socket from an earlier run
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        old = os.umask(0o177)  # owner-only: grants carry an ssh key
        try:
            s.bind(self.path)
        finally:
            os.umask(old)
        os.chmod(self.path, 0o600)
        s.listen(64)
        self.sock = s
        threading.Thread(target=self._accept, daemon=True).start()
        threading.Thread(target=self._tick, daemon=True).start()

    def _tick(self) -> None:
        while not self.done.wait(5.0):
            self.broker.step()  # idle releases, re-books, lost leases

    def _accept(self) -> None:
        while not self.done.is_set():
            try:
                conn, _ = self.sock.accept()  # type: ignore[union-attr]
            except OSError:
                return
            threading.Thread(target=self._serve, args=(conn,), daemon=True).start()

    def _serve(self, conn: socket.socket) -> None:
        with conn:
            lines = Lines(conn)
            try:
                msg = lines.read(30.0)
            except EOFError:
                return
            if not msg:
                return
            op = msg.get("op")
            if op == "stop":
                self.broker.stop()
                send(conn, {"op": "ok"})
                self.done.set()
                return
            if op == "status":
                send(conn, {"op": "status", **self.broker.status()})
                return
            if op != "acquire":
                send(conn, {"op": "decline", "why": f"unknown op {op!r}"})
                return
            if (msg.get("sku") or SKU) != SKU:
                send(conn, {"op": "decline", "why": f"the groups are {SKU}"})
                return
            self._acquire(conn, lines, msg)

    def _acquire(self, conn: socket.socket, lines: Lines, msg: dict) -> None:
        b = self.broker
        try:
            n = int(msg.get("n") or 0)
        except (TypeError, ValueError):
            n = 0
        units = msg.get("units") or []
        if not isinstance(units, list) or not all(u is None or isinstance(u, str) for u in units):
            units = [None] * n
        req = b.request(n, str(msg.get("target") or ""), units, str(msg.get("server") or ""))
        try:
            while not req.event.wait(KEEPALIVE_S):
                with b.cond:
                    ahead = b._order().index(req) if req in b.queue else 0
                send(conn, {"op": "queued", "ahead": ahead})
            if req.declined:
                send(conn, {"op": "decline", "why": req.declined})
                return
            send(conn, b.grant(req))
        except OSError:
            b.cancel(req)  # the test went away while queued (or before its grant)
            return
        g = req.group
        assert g is not None
        outcome = "crashed"
        try:
            while True:
                m = lines.read(None)
                if m and m.get("op") == "release":
                    outcome = str(m.get("outcome") or "crashed")
                    break
        except (EOFError, OSError):
            b.log(f"{g.gid}: {g.holder or 'a test'} went away without handing back")
        b.hand_back(g, outcome)
        try:
            send(conn, {"op": "ok"})
        except OSError:
            pass

    def close(self) -> None:
        self.done.set()
        if self.sock is not None:
            self.sock.close()
        try:
            os.unlink(self.path)
        except OSError:
            pass


# ---------------------------------------------------------------- the test's side
class BrokerUnavailable(RuntimeError):
    """The broker could not serve this request: the test books as today."""


class BrokerClient:
    def __init__(self, path: str) -> None:
        self.path = path
        self.sock: socket.socket | None = None
        self.lines: Lines | None = None

    def acquire(
        self, n: int, target: str, deadline: float, units: list | None = None, server: str = ""
    ) -> dict:
        """Queue for n boards and wait (up to `deadline`, wall clock) for a grant."""
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(CONNECT_TIMEOUT_S)
        try:
            s.connect(self.path)
            msg = {"op": "acquire", "n": n, "sku": SKU, "target": target, "pid": os.getpid()}
            if any(units or []) or server:
                msg.update(units=list(units or [None] * n), server=server)
            send(s, msg)
        except OSError as e:
            s.close()
            raise BrokerUnavailable(f"cannot reach {self.path}: {e}") from e
        self.sock, self.lines = s, Lines(s)
        while True:
            left = deadline - time.time()
            if left <= 0:
                self.close()
                raise ReserveError(
                    f"mesh broker: no group of {n} boards became free before the run's queue "
                    f"deadline (rig {self.path})"
                )
            try:
                msg = self.lines.read(min(left, KEEPALIVE_S * 3))
            except (EOFError, OSError) as e:
                self.close()
                raise BrokerUnavailable(f"the broker went away while queued: {e}") from e
            if msg is None:
                self.close()
                raise BrokerUnavailable("the broker stopped answering while queued")
            op = msg.get("op")
            if op == "queued":
                continue
            if op == "grant":
                return msg
            self.close()
            raise BrokerUnavailable(f"declined: {msg.get('why') or msg}")

    def release(self, outcome: str) -> None:
        if self.sock is None or self.lines is None:
            return
        try:
            send(self.sock, {"op": "release", "outcome": outcome})
            self.lines.read(HAND_BACK_TIMEOUT_S)
        except (EOFError, OSError) as e:
            print(f"[gang] mesh broker: hand-back: {e}", flush=True)
        finally:
            self.close()

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
        self.sock = self.lines = None


class BrokeredMember(Reservation):
    """A test's handle on one board of a brokered group: a Reservation bound to the
    member's unit and endpoint, sharing the broker's lease (the broker heartbeats it) and
    its ssh key. ssh/scp/tmp/forward/console/wifi/ap_lock work as on a Reservation; the
    serial capture, scratch dir and toolbox are this test's own (named per turn, so a
    retry's logs never overwrite the first attempt's). release() fetches the serial log
    and cleans up; it never ends the lease (the hand-back does, through the broker)."""

    def __init__(self, grant: dict, index: int, keyfile: str) -> None:
        super().__init__(
            server=grant["server"], owner=grant.get("owner"), sku=grant.get("sku"), needs_ap=False
        )
        m = grant["members"][index]
        self.lease_id = str(grant["lease"])
        self.id = f"{self.lease_id}-b{int(grant.get('turn') or 0)}-{index}"
        hitl_client.reservation_tmp_dir(self.id)  # validates it for the rig's shell
        self.index = index
        self.host, self.port, self.user = m.get("host"), m.get("port"), m.get("user")
        self._unit = m.get("unit")
        self.endpoint = f"{self.user}@{self.host}:{self.port}"
        self._keydir, self._keyfile = None, keyfile
        self.priority = grant.get("priority") or self.priority
        self._held_id = self.id

    def acquire(self) -> None:  # pragma: no cover - handles come from the broker
        raise ReserveError("a brokered board is acquired through the mesh broker")

    def _raise_if_lost(self) -> None:
        # The daemon knows the group's lease, not this handle's per-turn name.
        try:
            r = hitl_client._get(f"{self.server}/reservation/{self.lease_id}")
        except hitl_client.urllib.error.HTTPError as e:
            if e.code == 404:
                raise RigLost(
                    f"rig-lost: reservation {self.lease_id} on {self.server} is gone while "
                    "the test held it"
                ) from e
            return
        except (OSError, ValueError):
            return
        if r.get("state") != "active":
            raise RigLost(
                f"rig-lost: reservation {self.lease_id} on {self.server} is "
                f"{r.get('state')!r} while the test held it"
            )

    def wifi_stations(self, dut_ip: str | None = None) -> dict:
        # The daemon keys AP station ownership by the lease (the whole group).
        if not self.id or not self.server:
            raise ReserveError("wifi_stations: no active reservation")
        url = f"{self.server}/reservation/{self.lease_id}/wifi"
        if dut_ip:
            return hitl_client._post(url, {"ip": dut_ip})
        try:
            return hitl_client._get(url)
        except hitl_client.urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            raise ReserveError(f"{url}: {e.code} {detail}") from e

    def release(self, outcome: str | None = None) -> None:
        if self.id is None:
            return
        if self._hold_timer is not None:
            self._hold_timer.cancel()
            self._hold_timer = None
        self._serial_fetch()
        self._tmp_cleanup()
        self.id = None


def outcome_of(exc: BaseException | None) -> str:
    """How a test left its group, for the broker (pure): ok/failed get a light reset;
    crashed, cancelled and dut-dead a full one."""
    if exc is None:
        return "ok"
    if isinstance(exc, KeyboardInterrupt) or hitl_client._TERMINATING:
        return "cancelled"
    if isinstance(exc, SystemExit):
        return "ok" if exc.code in (0, None) else "failed"
    if isinstance(exc, (RigLost, DutUnreachable)):
        return "dut-dead"
    return "crashed"


class _HandBack:
    """The ExitStack exit callback of a brokered gang: release the handles (serial logs,
    scratch dirs), then hand the group back to the broker with the test's outcome."""

    def __init__(self, client: BrokerClient, handles: list[BrokeredMember], keydir: str) -> None:
        self.client, self.handles, self.keydir = client, handles, keydir

    def __call__(self, exc_type, exc, tb) -> bool:
        outcome = outcome_of(exc)
        for h in reversed(self.handles):
            try:
                h.release()
            except Exception as e:  # noqa: BLE001
                print(f"release {h._unit}: {e}", flush=True)
        if hitl_client._exc_is_failure(exc):
            hitl_client._dump_serial_logs()
        self.client.release(outcome)
        print(f"[gang] handed the group back to the mesh broker ({outcome})", flush=True)
        shutil.rmtree(self.keydir, ignore_errors=True)
        return False


def not_brokerable(units: list[str | None], server: str | None, sku: str | None) -> str:
    """Why a gang request goes past the broker (pure): "" when the broker may serve it."""
    if sku != SKU:
        return f"sku {sku}"
    if not 1 <= len(units) <= GROUP_SIZE:
        return f"{len(units)} boards"
    return ""


def adopt(grant: dict, n: int, keydir: str) -> list[BrokeredMember]:
    """The test's handles on a grant's first n boards (the ssh key goes into `keydir`)."""
    keyfile = os.path.join(keydir, "id")
    fd = os.open(keyfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(grant["ssh_key"])
    handles = [BrokeredMember(grant, i, keyfile) for i in range(n)]
    handles[0].members = list(handles)
    return handles


def brokered_gang(
    stack, units: list[str | None], server: str | None, owner: str | None, sku: str | None, log
) -> list[Reservation] | None:
    """acquire_gang's broker path: the handles (handed back when `stack` unwinds), or None
    when the test should book as today (no broker, a request it doesn't serve, or it is
    unreachable/declines/fails; the reason is logged)."""
    path = os.environ.get(ENV)
    if not path:
        return None
    why = not_brokerable(units, server, sku)
    if why:
        log(f"[gang] mesh broker: not asked ({why}); booking as usual")
        return None
    from mesh_gang import _deadline

    n = len(units)
    t_req = time.monotonic()
    client = BrokerClient(path)
    try:
        # Named units / a pinned rig are served only from a held group that has them
        # (e.g. mesh_spike's second pick on the rig of its first); else declined at once.
        grant = client.acquire(
            n,
            os.environ.get("TEST_TARGET") or "",
            _deadline(),
            units=list(units),
            server=server or os.environ.get("HITL_SERVER") or "",
        )
    except BrokerUnavailable as e:
        log(f"[gang] mesh broker: {e}; booking as usual")
        return None
    keydir = tempfile.mkdtemp(prefix="hitl-key-")
    try:
        handles = adopt(grant, n, keydir)
    except Exception as e:  # noqa: BLE001 - a grant we can't use: book as today
        client.release("crashed")
        shutil.rmtree(keydir, ignore_errors=True)
        log(f"[gang] mesh broker: could not adopt the grant ({e}); booking as usual")
        return None
    stack.push(_HandBack(client, handles, keydir))
    first = handles[0]
    waited = time.monotonic() - t_req
    hitl_client.phase_timer.record("reserve-wait", t_req, time.monotonic())
    print(
        f"reserved: id={first.lease_id} on {first.server} unit={first._unit} "
        f"class={first.priority} waited={waited:.0f}s",
        flush=True,
    )
    hitl_client.hitl_metrics.set_context(
        rig=hitl_client._host_of(first.server or "") or None, dut=first._unit
    )
    # What acquire() sets up for a test, per test: the hold watchdog, serial capture,
    # esptool reset selection (board 0, as today) and the harness's hitl-flash.
    first._t_active = time.monotonic()
    first._start_hold_watchdog()
    for h in handles:
        h._serial_start()
        if h is first:
            h._esptool_setup()
        h._toolbox_setup()
    log(
        f"[gang] {n} DUTs on {first.server} (mesh broker {grant.get('group')}, turn "
        f"{grant.get('turn')}, reservation {first.lease_id}): "
        + ", ".join(h._unit or "?" for h in handles)
    )
    crash = grant.get("crash_after_s")
    if crash:
        # Board check only: die like a crashed test (no hand-back, no unwind), so the
        # broker sees the connection close and must fully reset the group.
        log(f"[gang] mesh broker board check: this test crashes on purpose in {crash:.0f}s")
        t = threading.Timer(float(crash), lambda: os._exit(3))
        t.daemon = True
        t.start()
    return list(handles)


# ---------------------------------------------------------------- entry point
def _ask(path: str, msg: dict, timeout: float = 600.0) -> dict:
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(CONNECT_TIMEOUT_S)
    with s:
        s.connect(path)
        send(s, msg)
        return Lines(s).read(timeout) or {}


def serve(args: argparse.Namespace) -> int:
    if args.priority:
        os.environ["HITL_PRIORITY"] = args.priority
    os.environ.setdefault("HITL_ESTIMATE_KEY", "mesh_group_broker")
    expect = read_expect(args.expect)
    k = args.groups
    if expect and not args.exact:
        k = min(k, max(1, math.ceil(len(expect) / 4)))
    crash = {}
    for spec in args.force_crash or []:
        target, _, secs = spec.rpartition("=")
        crash[target] = float(secs)
    broker = Broker(
        k,
        expect=expect,
        rebook_s=args.rebook_min * 60,
        max_hold_s=args.max_hold_min * 60,
        force_crash=crash,
    )
    server = Server(broker, args.socket)
    server.start()
    log(f"serving {args.socket}: up to {broker.k} groups of {GROUP_SIZE} {SKU}, one per rig")

    def term(signum, _frame):
        server.done.set()

    signal.signal(signal.SIGTERM, term)
    signal.signal(signal.SIGINT, term)
    try:
        while not server.done.wait(1.0):
            pass
    finally:
        broker.stop()
        server.close()
        log("stopped: every group released")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="run the broker until `stop` (or SIGTERM)")
    s.add_argument("--socket", required=True, help="the unix socket ($HITL_MESH_BROKER)")
    s.add_argument(
        "--groups", type=int, default=2, help=f"at most this many groups (<= {MAX_GROUPS})"
    )
    s.add_argument("--priority", default="", help="the class to book at (merge-queue/pr-ci/dev)")
    s.add_argument("--expect", default="", help="file: mesh targets of this run [seconds]")
    s.add_argument("--exact", action="store_true", help="don't cap --groups at ceil(targets/4)")
    s.add_argument("--rebook-min", type=float, default=REBOOK_S / 60)
    s.add_argument(
        "--max-hold-min",
        type=float,
        default=MAX_HOLD_S / 60,
        help="never start a test that would take a group's hold past this (dev: 30)",
    )
    s.add_argument(
        "--force-crash",
        action="append",
        metavar="TARGET=SECONDS",
        help="board check only: the first grant to TARGET makes it die after SECONDS",
    )
    for name in ("stop", "status"):
        p = sub.add_parser(name)
        p.add_argument("--socket", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "serve":
        return serve(a)
    try:
        print(json.dumps(_ask(a.socket, {"op": a.cmd}), indent=1))
    except OSError as e:
        print(f"mesh broker at {a.socket}: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
