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
2. queues all n reservations at once on that rig (pinned: none migrates off it);
3. once the first is active, gives the rest `gather_s` to activate; if they don't, it lets
   go of every unit it holds or has queued, waits a random back-off and tries again. A
   gang never holds part of a rig indefinitely, so two gangs can't deadlock: one of them
   lets go, and the jittered back-off makes the next round go to one of them.

The run's queue ceiling ($HITL_DEADLINE, set by CI) bounds the retries; past it the gang
fails with "did not activate ... (rig <url>)", which the CI verdict reports as RIG_DOWN.
A rig that can never host the gang fails at once (ReserveError): a FAIL, not a skip.

`export_serial_log` copies a mesh bridge's per-DUT console log (the scripts own the
tty, so hitl_client's own serial capture is off) into $HITL_SERIAL_LOG_DIR, the CI
artifact every HITL failure's DUT log goes to.
"""

from __future__ import annotations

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


def _deadline() -> float:
    env = os.environ.get("HITL_DEADLINE")
    if env:
        try:
            return float(env)
        except ValueError:
            pass
    return time.time() + DEFAULT_BUDGET_S


def _pick(n: int, server: str | None, sku: str, units: list[str | None]) -> str:
    """The rig to gang on. While some rig could not answer (or listed no units: a
    daemon that just restarted), look again with backoff for up to RESTART_WINDOW_S of
    waiting before giving up — a redeploy of the one rig that holds the gang's units
    must not fail the test. The give-up message reads "no reachable rig ...", which
    the CI verdict grades as a rig-availability failure (re-run), not a test FAIL."""
    probe = Reservation(server=server, sku=sku)
    if probe._pinned_server:
        return probe.server  # type: ignore[return-value]
    waited, step = 0.0, 5.0
    while True:
        base, why, transient = _pick_once(n, sku, units, probe)
        if base is not None:
            return base
        if not transient or waited + step > RESTART_WINDOW_S:
            raise ReserveError(why)
        print(f"[mesh] {why}: looking again in {step:.0f}s", flush=True)
        time.sleep(step)
        waited += step
        step = min(step * 2, _RESTART_STEP_MAX_S)


def _pick_once(
    n: int, sku: str, units: list[str | None], probe: Reservation
) -> tuple[str | None, str, bool]:
    """One look at the pool -> (rig or None, why not, whether a rig failed to answer)."""
    named = {u for u in units if u}
    if named:
        # Named units (e.g. the ones a rig's logic analyzer taps) pick the rig themselves.
        seen, transient = [], False
        for base in _pool():
            try:
                names = {u.get("name") for u in (_get(base + "/status").get("units") or [])}
            except Exception as e:  # noqa: BLE001
                seen.append(f"{base}: {e}")
                transient = True
                continue
            if named <= names:
                return base, "", False
            transient = transient or not names
            seen.append(f"{base}: {sorted(names)}")
        return None, f"no reachable rig holds all of {sorted(named)}; " + "; ".join(seen), transient
    slots, inventories, errs = probe._survey(_pool())
    base = choose_gang_host(slots, n, random.Random())
    if base is None:
        return (
            None,
            f"no reachable rig can run {n} {sku} DUTs at once (a mesh test needs them on "
            "one rig with a provisioning AP); " + "; ".join(inventories + errs),
            bool(errs),
        )
    return base, "", False


def acquire_gang(
    stack: ExitStack,
    units: list[str | None],
    server: str | None = None,
    owner: str | None = None,
    sku: str = "esp32c6",
    gather_s: float | None = None,
    log=print,
    skus: list[str] | None = None,
    last: list[bool] | None = None,
) -> list[Reservation]:
    """Hold len(units) DUTs of one rig (each a unit name, or None for any free one).

    `skus` gives each unit its own type (a mixed gang: C6 players and P4 + C6 units); it
    defaults to `sku` for all. `last` marks members that only start queuing once every
    other member is active: a unit of a pool with room (a P4 next to a contended C6 pool)
    is then not held idle while the others wait in the queue.

    Returns the active reservations in `units` order; each is released when `stack`
    unwinds (register DUT console callbacks after this call, so they close first)."""
    n = len(units)
    gather = GATHER_S if gather_s is None else gather_s
    deadline = _deadline()
    attempt = 0
    while True:
        attempt += 1
        base = _pick(n, server, sku, units)
        kinds = skus or [sku] * n
        res = [Reservation(server=base, owner=owner, device=u, sku=k) for u, k in zip(units, kinds)]
        errors: list[BaseException | None] = [None] * n
        done = [False] * n

        def run(i: int) -> None:
            try:
                res[i].acquire()
            except BaseException as e:  # noqa: BLE001 — reported by the gang below
                errors[i] = e
            finally:
                done[i] = True

        late = list(last) if last else [False] * n
        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(n)]
        started = [not lt for lt in late]
        for i, t in enumerate(threads):
            if started[i]:
                t.start()
        first_active: float | None = None
        why = ""
        try:
            while not all(done):
                now = time.time()
                active = [r for r in res if r.port is not None]
                if active and first_active is None:
                    first_active = now
                if not all(started) and all(
                    res[i].port is not None for i in range(n) if not late[i]
                ):
                    for i, t in enumerate(threads):
                        if not started[i]:
                            started[i] = True
                            t.start()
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
                            if not started[i]:  # never queued: nothing to wait for
                                errors[i] = ReserveError(f"not queued: {why}")
                                done[i] = True
                time.sleep(1.0)
        except BaseException:
            for r in res:
                r.abort("gang interrupted")
            for i, t in enumerate(threads):
                if started[i]:
                    t.join(timeout=10)
            for r in res:
                if r.id:
                    r.release(outcome="cancelled")
            raise
        for i, t in enumerate(threads):
            if started[i]:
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
