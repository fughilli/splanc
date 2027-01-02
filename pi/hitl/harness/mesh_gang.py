"""Reserve the 2-3 C6 DUTs of ONE rig for a mesh HITL test, without deadlocking.

A mesh test needs several DUTs on the same rig (they mesh over the air and anchor to that
rig's AP), but the reservation daemon hands out one unit per reservation. Reserving them one
by one, as the mesh scripts used to, has two failure modes once the suites run in CI:

- **Split rigs.** With no --server, each reservation picks a rig on its own, so the DUTs of
  one run can land on different rigs and never mesh.
- **Deadlock.** Two mesh tests on a 4-C6 rig that each hold some units and wait for more
  wait forever (each test's queue stalls until its stall timeout fails it).

So a gang:
1. picks ONE rig that can ever run all n reservations at once (matching units, class and
   host caps, a provisioning AP), by its free room (choose_gang_host, pure);
2. queues all n reservations at once on that rig (pinned: none migrates off it; the
   shaped path below is not pinned);
3. once the first is active, gives the rest `gather_s` to activate; if they don't, it lets
   go of every unit it holds or has queued, waits a random back-off and tries again. A
   gang never holds part of a rig indefinitely, so two gangs can't deadlock: one of them
   lets go, and the jittered back-off makes the next round go to one of them.

On a rig whose daemon serves shaped reservations (/status "features" has "shape",
hitl-reserve #26), the gang is instead ONE shaped request: the daemon grants all n
units together or none, inside one RF domain, so nothing is ever held idle and there
is no gather/back-off loop. Where daemons run the planner ("quote"), the rig is
picked by the earliest planned start (POST /quote) rather than by free room. Unless
the caller pinned a rig ($HITL_SERVER / server=) or named units (which live on one
rig), the shaped request is not pinned to that first pick: while it waits it moves
to any rig that can start the whole gang at once (hitl_client work stealing). Older
daemons keep the gather/back-off protocol below, so mixed fleets work.

The run's queue ceiling ($HITL_DEADLINE, set by CI) bounds the retries; past it the gang
fails with "did not activate ... (rig <url>)", which the CI verdict reports as RIG_DOWN.
A rig that can never host the gang fails at once (ReserveError): a FAIL, not a skip.

`export_serial_log` copies a mesh bridge's per-DUT console log (the scripts own the
tty, so hitl_client's own serial capture is off) into $HITL_SERIAL_LOG_DIR, the CI
artifact every HITL failure's DUT log goes to.
"""

from __future__ import annotations

import fcntl
import os
import random
import shutil
import threading
import time
from contextlib import ExitStack

from hitl_client import (
    _RESTART_STEP_MAX_S,
    RESTART_WINDOW_S,
    HostSlot,
    Reservation,
    ReserveError,
    _get,
    _pool,
    choose_quoted_host,
    queued_backlog,
    quote,
    shape_body,
    supports,
)

# Once the first unit of a gang is active, how long the others get to activate before the
# gang lets go of everything and backs off (a held-but-idle DUT is a DUT nobody else gets).
GATHER_S = float(os.environ.get("HITL_GANG_GATHER_S") or 900)
# Back-off between gang attempts: uniform(lo, hi) x the attempt number (capped at 4).
BACKOFF_S = (30.0, 120.0)
# Without $HITL_DEADLINE (a developer's run), give up after this long.
DEFAULT_BUDGET_S = 4 * 3600.0


def choose_gang_host(slots: list[HostSlot], n: int, rng: random.Random) -> str | None:
    """The rig a gang of `n` queues on, from each pool rig's rating for one unit (pure).

    Only a rig whose capacity (matching units after its class and host caps) is at least
    `n` can ever start the whole gang; a cordoned one only if nothing else can. Among
    those: one with room for all n now, weighted by that room; else one with room for
    some, weighted likewise; else the shortest expected wait (ties at random). None when
    no rig can ever host the gang."""
    able = [s for s in slots if s.capacity >= n]
    live = [s for s in able if not s.cordoned] or able
    if not live:
        return None
    for need in (n, 1):
        roomy = [s for s in live if s.room >= need]
        if roomy:
            return rng.choices([s.base for s in roomy], weights=[s.room for s in roomy])[0]
    best = min(s.wait for s in live)
    return rng.choice([s.base for s in live if s.wait == best])


# A CI suite starts every gang test at once, so its gangs pick rigs within seconds of
# each other from the same pool snapshot, before any of them has queued: each sees the
# same quotes and they pile onto one rig (2026-12-26 04:19Z: 8 of a burst's 19 gangs on
# rig-2, which has 3 usable C6s). $HITL_PICK_LEDGER (hitl.yaml: one file per job) records
# every pick as "<unix time> <rig> <boards> <expected hold s>"; a pick adds the
# board-seconds its own suite sent to each rig in the last PICK_LEDGER_WINDOW_S (by then
# the daemon lists them in /schedule, which queued_backlog already counts) to that rig's
# quote, spread over the rig's units.
PICK_LEDGER_WINDOW_S = 180.0
PICK_HOLD_S = 300.0  # the typical gang hold, to weigh a pick the daemon doesn't list yet


def ledger_backlog(
    lines: list[str], now: float, window: float = PICK_LEDGER_WINDOW_S
) -> dict[str, float]:
    """Board-seconds per rig from the pick ledger's recent lines (pure)."""
    out: dict[str, float] = {}
    for line in lines:
        try:
            ts, base, boards, hold = line.split()
            age = now - float(ts)
            bs = int(boards) * float(hold)
        except ValueError:
            continue
        if -5.0 <= age <= window:  # the time is written rounded to the second
            out[base] = out.get(base, 0.0) + bs
    return out


def spread_quotes(
    quotes: dict[str, float], own: dict[str, float], slots: list[HostSlot]
) -> dict[str, float]:
    """Each quote raised by the suite's own recent board-seconds on that rig, spread
    over its matching units (pure)."""
    cap = {s.base: max(s.capacity, 1) for s in slots}
    return {b: t + own.get(b, 0.0) / cap.get(b, 1) for b, t in quotes.items()}


def _choose_with_ledger(
    quotes: dict[str, float], slots: list[HostSlot], n: int, rng: random.Random
) -> str | None:
    """choose_quoted_host, counting the suite's own just-made picks when
    $HITL_PICK_LEDGER is set (the read-pick-append runs under an exclusive lock, so
    the suite's picks see each other in order)."""
    path = os.environ.get("HITL_PICK_LEDGER")
    if not path or not quotes:
        return choose_quoted_host(quotes, slots, n, rng)
    try:
        f = open(path, "a+")
    except OSError:
        return choose_quoted_host(quotes, slots, n, rng)
    with f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        now = time.time()
        own = ledger_backlog(f.read().splitlines(), now)
        base = choose_quoted_host(spread_quotes(quotes, own, slots), slots, n, rng)
        if base:
            f.write(f"{now:.0f} {base} {n} {PICK_HOLD_S:.0f}\n")
            f.flush()
        return base


def _deadline() -> float:
    env = os.environ.get("HITL_DEADLINE")
    if env:
        try:
            return float(env)
        except ValueError:
            pass
    return time.time() + DEFAULT_BUDGET_S


def _pick(n: int, server: str | None, sku: str, units: list[str | None]) -> tuple[str, bool]:
    """(the rig to queue the gang on, whether its daemon serves shaped requests).

    While some rig could not answer (or listed no units: a daemon that just restarted),
    look again with backoff for up to RESTART_WINDOW_S of waiting before giving up — a
    redeploy of the one rig that holds the gang's units must not fail the test. The
    give-up message reads "no reachable rig ...", which the CI verdict grades as a
    rig-availability failure (re-run), not a test FAIL."""
    probe = Reservation(server=server, sku=sku)
    if probe._pinned_server:
        base = probe.server  # type: ignore[assignment]
        try:
            return base, supports(_get(base + "/status"), "shape")
        except Exception:  # noqa: BLE001 (the reserve itself reports an unreachable rig)
            return base, False
    waited, step = 0.0, 5.0
    while True:
        base, shaped, why, transient = _pick_once(n, sku, units, probe)
        if base is not None:
            return base, shaped
        if not transient or waited + step > RESTART_WINDOW_S:
            raise ReserveError(why)
        print(f"[mesh] {why}: looking again in {step:.0f}s", flush=True)
        time.sleep(step)
        waited += step
        step = min(step * 2, _RESTART_STEP_MAX_S)


def _pick_once(
    n: int, sku: str, units: list[str | None], probe: Reservation
) -> tuple[str | None, bool, str, bool]:
    """One look at the pool -> (rig or None, whether it serves shaped requests, why not,
    whether a rig failed to answer)."""
    named = {u for u in units if u}
    if named:
        # Named units (e.g. the ones a rig's logic analyzer taps) pick the rig themselves.
        seen, transient = [], False
        for base in _pool():
            try:
                st = _get(base + "/status")
            except Exception as e:  # noqa: BLE001
                seen.append(f"{base}: {e}")
                transient = True
                continue
            names = {u.get("name") for u in (st.get("units") or [])}
            if named <= names:
                return base, supports(st, "shape"), "", False
            transient = transient or not names
            seen.append(f"{base}: {sorted(names)}")
        why = f"no reachable rig holds all of {sorted(named)}; " + "; ".join(seen)
        return None, False, why, transient
    slots, inventories, errs = probe._survey(_pool())
    # Planner quotes (only daemons that advertise "quote" are asked): the earliest
    # planned start for the whole shaped request wins; a host that says it can never
    # fit it drops out. A quote leaves out the host's young waiters (see
    # schedule_backlog), so it is raised to at least the queued backlog ahead of us.
    body = {"owner": probe.owner, "priority": probe.priority, "ssh_public_key": "quote"}
    body.update(shape_body(units, sku, None, "rf"))
    quotes: dict[str, float] = {}
    for s in slots:
        if s.capacity >= n and supports({"features": probe.features.get(s.base)}, "quote"):
            t = quote(s.base, body)
            if t is not None:
                quotes[s.base] = max(t, queued_backlog(s.base, probe.priority, sku))
    base = _choose_with_ledger(quotes, slots, n, random.Random())
    if base is None:
        base = choose_gang_host(slots, n, random.Random())
    if base is None:
        return (
            None,
            False,
            f"no reachable rig can run {n} {sku} DUTs at once (a mesh test needs them on "
            "one rig with a provisioning AP); " + "; ".join(inventories + errs),
            bool(errs),
        )
    return base, supports({"features": probe.features.get(base)}, "shape"), "", False


def gang_pinned(server: str | None, units: list[str | None]) -> bool:
    """Whether a gang must stay on the rig it queues on (pure): the caller pinned one
    (server= or $HITL_SERVER), or it names units, which only that rig holds."""
    return bool(server or os.environ.get("HITL_SERVER")) or any(units)


def _acquire_shaped(
    stack: ExitStack,
    base: str,
    units: list[str | None],
    owner: str | None,
    sku: str,
    log,
    pinned: bool = True,
) -> list[Reservation]:
    """The whole gang as one shaped reservation on `base` (all members or none). An
    unpinned one may move, while queued, to another rig that can start it now."""
    r = Reservation(server=base, owner=owner, sku=sku, shape=units, colocate="rf", pinned=pinned)
    r.acquire()  # waits under the usual WaitPolicy; raises ReserveError "(rig <url>)"
    # Released last (it ends the lease for every member); release() fetches the
    # other members' serial logs first.
    stack.callback(r.release)
    log(
        f"[gang] {len(units)} DUTs on {r.server} (one shaped reservation {r.id}): "
        + ", ".join(m._unit or "?" for m in r.members)
    )
    return r.members


def acquire_gang(
    stack: ExitStack,
    units: list[str | None],
    server: str | None = None,
    owner: str | None = None,
    sku: str = "esp32c6",
    gather_s: float | None = None,
    log=print,
) -> list[Reservation]:
    """Hold len(units) DUTs of one rig (each a unit name, or None for any free one).

    Returns the active reservations in `units` order; each is released when `stack`
    unwinds (register DUT console callbacks after this call, so they close first).

    With $HITL_MESH_BROKER set (a CI job's mesh_group_broker socket), the boards come
    from one of the job's held groups instead and go back to the broker, reset and read
    back clean, when `stack` unwinds; if the broker can't serve the request, the gang is
    booked as below (the reason is logged). Unset, nothing here changes."""
    if os.environ.get("HITL_MESH_BROKER"):
        from mesh_group_broker import brokered_gang

        got = brokered_gang(stack, units, server, owner, sku, log)
        if got is not None:
            return got
    n = len(units)
    gather = GATHER_S if gather_s is None else gather_s
    deadline = _deadline()
    attempt = 0
    while True:
        attempt += 1
        base, shaped = _pick(n, server, sku, units)
        if shaped and os.environ.get("HITL_GANG_SHAPED", "1") != "0":
            return _acquire_shaped(
                stack, base, units, owner, sku, log, pinned=gang_pinned(server, units)
            )
        res = [Reservation(server=base, owner=owner, device=u, sku=sku) for u in units]
        errors: list[BaseException | None] = [None] * n
        done = [False] * n

        def run(i: int) -> None:
            try:
                res[i].acquire()
            except BaseException as e:  # noqa: BLE001 — reported by the gang below
                errors[i] = e
            finally:
                done[i] = True

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(n)]
        for t in threads:
            t.start()
        first_active: float | None = None
        why = ""
        try:
            while not all(done):
                now = time.time()
                active = [r for r in res if r.port is not None]
                if active and first_active is None:
                    first_active = now
                if any(e is not None for e in errors):
                    why = "a member failed to reserve"
                elif first_active is not None and now - first_active > gather:
                    why = f"{n - len(active)} of {n} still queued {gather:.0f}s after the first"
                elif now > deadline:
                    why = "the run's queue deadline passed"
                if why:
                    for i, r in enumerate(res):
                        if r.port is None and not done[i]:  # still queued: give it up
                            r.abort(f"gang on {base}: {why}")
                time.sleep(1.0)
        except BaseException:
            for r in res:
                r.abort("gang interrupted")
            for t in threads:
                t.join(timeout=10)
            for r in res:
                if r.id:
                    r.release(outcome="cancelled")
            raise
        for t in threads:
            t.join()
        if all(e is None for e in errors):
            for r in res:
                stack.callback(r.release)
            log(f"[gang] {n} DUTs on {base}: " + ", ".join(f"{r._unit} ({r.id})" for r in res))
            return res
        for r in res:
            if r.id:
                r.release(outcome="cancelled")
        hard = [e for e, r in zip(errors, res) if e is not None and not r.aborted]
        if hard:
            raise hard[0]
        if time.time() > deadline:
            raise ReserveError(
                f"reservation gang of {n} did not activate (queue deadline passed; last: "
                f"{why}) (rig {base})"
            )
        wait = random.uniform(*BACKOFF_S) * min(attempt, 4)
        log(f"[gang] attempt {attempt} on {base}: {why}; let go, retrying in {wait:.0f}s")
        time.sleep(min(wait, max(0.0, deadline - time.time())))


def export_serial_log(path: str, tag: str = "") -> str | None:
    """Copy one DUT console log (a mesh bridge's serial-<label>-<unit>.log) into
    $HITL_SERIAL_LOG_DIR, named after the test target (+ `tag`, e.g. the reservation
    id: a flaky retry's log doesn't overwrite the first attempt's). The path, or None."""
    dest = os.environ.get("HITL_SERIAL_LOG_DIR")
    if not dest or not os.path.exists(path):
        return None
    target = (os.environ.get("TEST_TARGET") or "mesh").strip("/").replace("/", "_")
    target = target.replace(":", "__")
    stem, ext = os.path.splitext(os.path.basename(path))
    name = f"{target}__{stem}{'-' + tag if tag else ''}{ext}"
    try:
        os.makedirs(dest, exist_ok=True)
        out = os.path.join(dest, name)
        shutil.copyfile(path, out)
    except OSError as e:
        print(f"[serial] could not export {path}: {e}", flush=True)
        return None
    print(f"[serial] DUT console log -> {out}", flush=True)
    return out
