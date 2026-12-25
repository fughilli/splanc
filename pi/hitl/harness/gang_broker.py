"""Share one reserved mesh gang across several mesh tests (a local "gang broker").

Every mesh test reserves its own 2-3 boards (mesh_gang.acquire_gang), so a CI run's
mesh tests each queue for a gang of their own. With a broker running beside
`bazel test` ($HITL_GANG_BROKER = its URL, forwarded with --test_env), an
allow-listed test borrows a gang the broker already holds instead:

  test A ──lease──► broker ──(holds one shaped reservation on the least busy rig)
  test A ◄─members── ...runs, flashes its own image with --erase-fs as before...
  test A ──return─► broker: probe the boards; reuse, or let the gang go
  test B ──lease──► broker: same boards, no queue

What stays per test: the bazel target, its verdict and exit code, its serial logs
(the tests' bridges own the ttys and export them under the test's name), and
bazel's retry. Each test still flashes with a full chip erase, so it starts from
the same clean state as on a fresh reservation.

When the broker lets a gang go (releases it to the daemon) instead of reusing it:
  * the test raised (it unwound with an exception) — a crashed or wedged board then
    costs only that test; the next one gets a fresh reservation;
  * the same test asks again: bazel retries only failed tests, so a retry always
    gets a fresh gang, never the boards it just failed on;
  * a board fails the post-test probe (its container or tty is gone);
  * the gang has been held HOLD_MAX_S (bounded: it re-queues like any request);
  * the rig has other work queued for its C6s, in our class or above, and the gang
    has been held at least YIELD_AFTER_S — we do not sit on a full gang while
    other trains wait there;
  * nobody has asked for it for LINGER_S.

Not shared (the client falls back to its own acquire_gang): tests not on the
broker's allow list, pinned rigs or named units, and anything when the broker is
unreachable or cannot get a gang (the fallback then reports the real error).

The broker core (Broker) is pure: time, acquisition, probing and the rig's queue
are injected, so its policy is unit-tested with fakes and logical time
(pi/hitl/tests/test_gang_broker.py). main() wraps it in a small HTTP server.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import sys
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

HOLD_MAX_S = 20 * 60.0  # under the daemon's 30 min dev hold limit, for dev runs too
YIELD_AFTER_S = 10 * 60.0
LINGER_S = 90.0
TICKET_IDLE_S = 60.0  # a waiter that stopped polling is dropped (its test was killed)
LEASE_MAX_S = 3600.0  # a test that never returns its lease (SIGKILL): the gang goes
POLL_S = 2.0


class NotShareable(Exception):
    """The request is not served by the broker; the client reserves on its own."""


@dataclass
class Hold:
    """One gang the broker holds: `res` is whatever acquire() returned."""

    key: tuple
    res: Any
    acquired_at: float
    idle_since: float
    lease: str | None = None
    lease_test: str = ""
    lease_at: float = 0.0
    last_test: str = ""
    served: list[str] = field(default_factory=list)


@dataclass
class Ticket:
    id: str
    key: tuple
    test: str
    owner: str
    created: float
    polled: float
    state: str = "waiting"  # waiting | granted | error
    hold: Hold | None = None
    lease: str = ""
    error: str = ""


class Broker:
    """The sharing policy. acquire(key, owner) -> gang handle (blocking, called on
    spawn()'s thread); probe(handle) -> bool; release(handle); queue_waiting(handle)
    -> True if the gang's rig has other C6 work queued in our class or above."""

    def __init__(
        self,
        allow: set[str],
        acquire: Callable[[tuple, str], Any],
        probe: Callable[[Any], bool],
        release: Callable[[Any], None],
        queue_waiting: Callable[[Any], bool],
        now: Callable[[], float] = time.monotonic,
        spawn: Callable[[Callable[[], None]], None] | None = None,
        max_gangs: int = 2,
        hold_max: float = HOLD_MAX_S,
        yield_after: float = YIELD_AFTER_S,
        linger: float = LINGER_S,
        log: Callable[[str], None] = print,
    ) -> None:
        self.allow = set(allow)
        self._acquire, self._probe, self._release = acquire, probe, release
        self._queue_waiting = queue_waiting
        self.now = now
        self._spawn = spawn or (lambda fn: threading.Thread(target=fn, daemon=True).start())
        self.max_gangs, self.hold_max, self.yield_after, self.linger = (
            max_gangs,
            hold_max,
            yield_after,
            linger,
        )
        self.log = log
        self.lock = threading.RLock()
        self.holds: list[Hold] = []
        self.tickets: dict[str, Ticket] = {}
        self.acquiring: dict[tuple, int] = {}
        self._ids = itertools.count(1)
        self.stats = {"leases": 0, "acquired": 0, "released": 0}

    # --- client-facing ------------------------------------------------------
    def request(self, test: str, n: int, sku: str, owner: str) -> str:
        """Queue a lease request; returns a ticket id to poll()."""
        if test not in self.allow:
            raise NotShareable(f"{test} is not on the broker's share list")
        with self.lock:
            t = Ticket(f"t{next(self._ids)}", (n, sku), test, owner, self.now(), self.now())
            self.tickets[t.id] = t
            self._schedule()
            return t.id

    def poll(self, ticket: str) -> dict:
        with self.lock:
            t = self.tickets.get(ticket)
            if t is None:
                return {"state": "error", "error": "unknown ticket"}
            t.polled = self.now()
            self._schedule()
            out = {"state": t.state}
            if t.state == "granted":
                out["lease"] = t.lease
                out["handle"] = t.hold.res if t.hold else None
                del self.tickets[ticket]
            elif t.state == "error":
                out["error"] = t.error
                del self.tickets[ticket]
            return out

    def give_back(self, lease: str, ok: bool) -> None:
        """A test is done with its gang (ok = it did not unwind with an exception)."""
        with self.lock:
            h = next((h for h in self.holds if h.lease == lease), None)
            if h is None:
                return
            test, h.lease, h.last_test = h.lease_test, None, h.lease_test
            h.served.append(test)
            h.idle_since = self.now()
            why = "" if ok else f"{test} unwound with an error"
            why = why or self._retire_reason(h)
            if not why and not self._probe(h.res):
                why = "a board failed the post-test probe"
            if why:
                self._retire(h, why)
            self._schedule()

    def tick(self) -> None:
        with self.lock:
            self._schedule()

    def shutdown(self) -> None:
        with self.lock:
            for h in list(self.holds):
                self._retire(h, "broker shutting down")

    # --- policy -------------------------------------------------------------
    def _retire_reason(self, h: Hold) -> str:
        age = self.now() - h.acquired_at
        if age >= self.hold_max:
            return f"held {age:.0f}s (max {self.hold_max:.0f}s)"
        if age >= self.yield_after and self._queue_waiting(h.res):
            return f"other work queued on its rig after {age:.0f}s held"
        return ""

    def _retire(self, h: Hold, why: str) -> None:
        self.holds.remove(h)
        self.stats["released"] += 1
        self.log(f"[broker] releasing gang {h.res} ({why}); served {h.served}")
        try:
            self._release(h.res)
        except Exception as e:  # noqa: BLE001 (the daemon's lease reaps it)
            self.log(f"[broker] release {h.res}: {e}")

    def _schedule(self) -> None:
        now = self.now()
        # Waiters whose test stopped polling (killed) are dropped.
        for tid, t in list(self.tickets.items()):
            if t.state == "waiting" and now - t.polled > TICKET_IDLE_S:
                del self.tickets[tid]
        # Leases never returned (the test was SIGKILLed): the gang goes.
        for h in list(self.holds):
            if h.lease and now - h.lease_at > LEASE_MAX_S:
                self._retire(h, f"lease {h.lease} ({h.lease_test}) never returned")
        waiting = sorted(
            (t for t in self.tickets.values() if t.state == "waiting"), key=lambda t: t.created
        )
        for t in waiting:
            idle = [h for h in self.holds if h.key == t.key and h.lease is None]
            for h in idle:
                if h.last_test == t.test:
                    # A retry: bazel re-runs only failed tests. Never hand it the
                    # boards it just failed on.
                    self._retire(h, f"{t.test} asked again (a retry)")
                    continue
                why = self._retire_reason(h)
                if why:
                    self._retire(h, why)
                    continue
                self._grant(t, h)
                break
        # Gangs to acquire: one per waiter not yet covered, up to max_gangs in all.
        waiting = [t for t in self.tickets.values() if t.state == "waiting"]
        for key in {t.key for t in waiting}:
            need = sum(1 for t in waiting if t.key == key)
            have = self.acquiring.get(key, 0)
            while have < need and len(self.holds) + sum(self.acquiring.values()) < self.max_gangs:
                self.acquiring[key] = have = have + 1
                owner = next(t.owner for t in waiting if t.key == key)
                self._spawn(lambda key=key, owner=owner: self._acquire_one(key, owner))
        # Idle gangs nobody asked for in LINGER_S go.
        for h in list(self.holds):
            if (
                h.lease is None
                and now - h.idle_since >= self.linger
                and not any(t.key == h.key for t in waiting)
            ):
                self._retire(h, f"idle {now - h.idle_since:.0f}s")

    def _grant(self, t: Ticket, h: Hold) -> None:
        h.lease, h.lease_test, h.lease_at = f"l{next(self._ids)}", t.test, self.now()
        t.state, t.hold, t.lease = "granted", h, h.lease
        self.stats["leases"] += 1
        self.log(f"[broker] {t.test} gets gang {h.res} (lease {h.lease}; served {h.served})")

    def _acquire_one(self, key: tuple, owner: str) -> None:
        try:
            res = self._acquire(key, owner)
            err = ""
        except Exception as e:  # noqa: BLE001 — reported to a waiter, which falls back
            res, err = None, f"{type(e).__name__}: {e}"
        with self.lock:
            self.acquiring[key] -= 1
            if res is not None:
                now = self.now()
                self.holds.append(Hold(key, res, now, now))
                self.stats["acquired"] += 1
                self.log(f"[broker] acquired gang {res} for {key}")
            else:
                self.log(f"[broker] could not acquire a gang for {key}: {err}")
                w = next(
                    (
                        t
                        for t in sorted(self.tickets.values(), key=lambda t: t.created)
                        if t.key == key and t.state == "waiting"
                    ),
                    None,
                )
                if w is not None:
                    w.state, w.error = "error", err
            self._schedule()


# --- the real gang handle (runs in the broker process) ------------------------------
class Gang:
    """A gang the broker holds: one shaped Reservation (heartbeated by its own thread)."""

    def __init__(self, res) -> None:
        self.res = res

    def describe(self) -> dict:
        r = self.res
        return {
            "server": r.server,
            "id": r.id,
            "keyfile": r._keyfile,
            "units": [m._unit for m in r.members],
        }

    def __repr__(self) -> str:
        return f"{self.res.id}@{self.res.server}"


def _real_acquire(key: tuple, owner: str) -> Gang:
    from contextlib import ExitStack

    import mesh_gang

    n, sku = key
    stack = ExitStack()
    members = mesh_gang.acquire_gang(stack, [None] * n, None, owner, sku, log=print, broker=False)
    stack.pop_all()  # the broker releases it (Broker._retire), not this stack
    return Gang(members[0])


def _real_probe(g: Gang) -> bool:
    for m in g.res.members:
        try:
            p = m.ssh('test -e "$HITL_TTY"', capture=True, timeout=30, _raw=True)
        except Exception as e:  # noqa: BLE001
            print(f"[broker] probe {m._unit}: {e}", flush=True)
            return False
        if p.returncode != 0:
            print(f"[broker] probe {m._unit}: tty missing (rc={p.returncode})", flush=True)
            return False
    return True


def _real_release(g: Gang) -> None:
    g.res.release()


def _real_queue_waiting(g: Gang) -> bool:
    """Whether the gang's rig has other C6 work queued in our class or above."""
    import hitl_client

    try:
        q = hitl_client._get(g.res.server + "/queue", timeout=5)
    except Exception:  # noqa: BLE001 (unknown: keep the gang)
        return False
    rank = (
        hitl_client.PRIORITY_CLASSES.index(g.res.priority)
        if g.res.priority in hitl_client.PRIORITY_CLASSES
        else 2
    )
    above = sum(
        int(c.get("queued") or 0)
        for c in q.get("classes") or []
        if c.get("class") in hitl_client.PRIORITY_CLASSES[: rank + 1]
    )
    c6 = sum(int(t.get("queued") or 0) for t in q.get("types") or [] if t.get("type") == g.res.sku)
    return min(above, c6) > 0


# --- HTTP ------------------------------------------------------------------------
def serve(broker: Broker, port: int, port_file: str | None) -> ThreadingHTTPServer:
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):  # noqa: D401 (quiet)
            pass

        def _send(self, code: int, body: dict) -> None:
            b = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def _body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")

        def do_POST(self):  # noqa: N802
            try:
                b = self._body()
                if self.path == "/lease":
                    t = broker.request(
                        b["test"], int(b["n"]), b.get("sku") or "esp32c6", b.get("owner") or ""
                    )
                    return self._send(200, {"ticket": t})
                if self.path.startswith("/return/"):
                    broker.give_back(self.path.rsplit("/", 1)[1], bool(b.get("ok")))
                    return self._send(200, {})
                self._send(404, {"error": "no such route"})
            except NotShareable as e:
                self._send(409, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                self._send(500, {"error": f"{type(e).__name__}: {e}"})

        def do_GET(self):  # noqa: N802
            if self.path.startswith("/ticket/"):
                r = broker.poll(self.path.rsplit("/", 1)[1])
                h = r.pop("handle", None)
                if h is not None:
                    r["gang"] = h.describe()
                return self._send(200, r)
            if self.path == "/status":
                with broker.lock:
                    return self._send(
                        200,
                        {
                            "holds": [
                                {
                                    "gang": repr(h.res),
                                    "lease": h.lease,
                                    "test": h.lease_test,
                                    "served": h.served,
                                }
                                for h in broker.holds
                            ],
                            "waiting": [
                                t.test for t in broker.tickets.values() if t.state == "waiting"
                            ],
                            "stats": broker.stats,
                        },
                    )
            self._send(404, {"error": "no such route"})

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    if port_file:
        with open(port_file, "w") as f:
            f.write(str(srv.server_address[1]))
    return srv


# --- client side (runs in a test process) -------------------------------------------
def lease(url: str, n: int, sku: str, owner: str | None, log=print):
    """Borrow a gang from the broker at `url`: (members, lease id) or None (not shared:
    the caller reserves on its own). Blocks while the broker gets or frees a gang."""
    import hitl_client

    test = os.environ.get("TEST_TARGET") or ""
    owner = owner or os.environ.get("HITL_OWNER") or test
    try:
        r = hitl_client._post(
            url + "/lease", {"test": test, "n": n, "sku": sku, "owner": owner}, timeout=10
        )
    except Exception as e:  # noqa: BLE001 — 409 not shareable, or no broker
        log(f"[gang] not shared ({e}); reserving on our own")
        return None
    t0 = time.monotonic()
    while True:
        try:
            st = hitl_client._get(f"{url}/ticket/{r['ticket']}", timeout=10)
        except Exception as e:  # noqa: BLE001
            log(f"[gang] broker went away ({e}); reserving on our own")
            return None
        if st.get("state") == "granted":
            break
        if st.get("state") == "error":
            log(f"[gang] broker could not get a gang ({st.get('error')}); reserving on our own")
            return None
        time.sleep(POLL_S)
    waited = time.monotonic() - t0
    g = st["gang"]
    res = BrokeredReservation(url, st["lease"], g, sku, owner, waited)
    return res.members, st["lease"]


def _broker_reservation_class():
    import hitl_client
    import hitl_metrics
    import phase_timer

    class _BrokeredReservation(hitl_client.Reservation):
        """A test's view of a gang the broker holds: ssh/scp/tmp/park work as on a
        Reservation; release() hands the gang back instead of ending its lease."""

        def __init__(self, url, lease_id, g, sku, owner, waited):
            super().__init__(
                server=g["server"],
                owner=owner,
                sku=sku,
                shape=[None] * len(g["units"]),
                pinned=True,
            )
            self._broker, self._lease = url, lease_id
            self.id = g["id"]
            self._keyfile, self._keydir = g["keyfile"], None
            self.host = hitl_client._host_of(self.server)
            view = hitl_client._get(f"{self.server}/reservation/{self.id}")
            ep = view.get("endpoint") or {}
            self.port, self.user = ep.get("port"), ep.get("user")
            self._unit = view.get("unit")
            self.endpoint = f"{self.user}@{self.host}:{self.port}"
            self._build_members(view)
            self._t_active = time.monotonic()
            now = time.monotonic()
            phase_timer.record("reserve-wait", now - waited, now)
            print(
                f"reserved: id={self.id} on {self.server} unit={self._unit} class={self.priority}"
                f" waited={waited:.0f}s (shared gang, broker lease {lease_id})",
                flush=True,
            )
            # Per test, as on its own reservation: the rig-side serial capture (named
            # by this test, fetched and cleaned at release), the hold watchdog
            # ($HITL_HOLD_MAX bounds this test's use of the gang) and metric context.
            hitl_metrics.set_context(rig=hitl_client._host_of(self.server) or None, dut=self._unit)
            self._start_hold_watchdog()
            self._serial_start()
            self._esptool_setup()

        def release(self, outcome=None):
            exc = sys.exc_info()[1]
            ok = not hitl_client._exc_is_failure(exc) and outcome != "cancelled"
            if self.id is None:
                return
            if self._hold_timer is not None:
                self._hold_timer.cancel()
                self._hold_timer = None
            self._serial_fetch()
            self._park_duts()
            self._tmp_cleanup()
            if hitl_client._exc_is_failure(exc):
                hitl_client._dump_serial_logs()
            for m in self.members[1:]:
                try:
                    m.release(outcome)
                except Exception as e:  # noqa: BLE001
                    print(f"release member {m._unit}: {e}", flush=True)
            try:
                hitl_client._post(f"{self._broker}/return/{self._lease}", {"ok": ok}, timeout=60)
            except Exception as e:  # noqa: BLE001 (the broker's lease max reaps it)
                print(f"[gang] return to broker: {e}", flush=True)
            print(
                f"returned to broker held={time.monotonic() - self._t_active:.0f}s ok={ok}",
                flush=True,
            )
            self.id = None

    return _BrokeredReservation


def BrokeredReservation(*a, **k):  # noqa: N802 — built lazily (imports hitl_client)
    return _broker_reservation_class()(*a, **k)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--port-file")
    ap.add_argument(
        "--share",
        default=os.environ.get("HITL_GANG_SHARE", ""),
        help="comma-separated test targets that may share a gang",
    )
    ap.add_argument("--max-gangs", type=int, default=2)
    ap.add_argument("--hold-max", type=float, default=HOLD_MAX_S)
    ap.add_argument("--yield-after", type=float, default=YIELD_AFTER_S)
    ap.add_argument("--linger", type=float, default=LINGER_S)
    a = ap.parse_args()
    # The broker bounds its own holds (--hold-max); the per-test hold watchdog would
    # SIGTERM the whole broker. The tests' bridges own the DUT ttys, so no rig-side
    # serial capture either (each test exports its own console logs).
    os.environ.pop("HITL_HOLD_MAX", None)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    os.environ.pop("HITL_GANG_BROKER", None)
    allow = {s.strip() for s in a.share.split(",") if s.strip()}
    log = lambda m: print(f"{time.strftime('%H:%M:%S')} {m}", flush=True)  # noqa: E731
    b = Broker(
        allow,
        _real_acquire,
        _real_probe,
        _real_release,
        _real_queue_waiting,
        max_gangs=a.max_gangs,
        hold_max=a.hold_max,
        yield_after=a.yield_after,
        linger=a.linger,
        log=log,
    )
    srv = serve(b, a.port, a.port_file)
    log(f"[broker] serving on 127.0.0.1:{srv.server_address[1]}; sharing {sorted(allow)}")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        while True:
            time.sleep(5)
            b.tick()
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        b.shutdown()
        log(f"[broker] done: {b.stats}")
    return 0


if __name__ == "__main__":
    import signal

    signal.signal(signal.SIGTERM, lambda *a: sys.exit(0))
    sys.exit(main())
