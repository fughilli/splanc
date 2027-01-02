"""Thin HITL reservation client for the generalized hitl-reserve daemon.

Talks the daemon's JSON API directly (POST /reserve, /reservation/{id}/heartbeat,
/release; GET /status) and does the ssh/scp/tunnel plumbing in Python. The
reservation workflow (flashing, tunneling to a DUT via the rig) is splanc-specific,
so it lives HERE in the harness rather than in the general `hitl` CLI — the CLI
stays a minimal reserve/status/release/shared client.

The `Reservation` API is unchanged from the previous CLI-shelling version, so
callers (the e2e driver, the reach probe, the benches) stay put:

    r = Reservation(); r.acquire()          # pick a free rig, reserve, hold it
    remote = r.put(bundle); r.ssh(f"hitl-flash … {remote}", capture=True)
    with r.forward(dut_ip, 81) as port: ...  # tunnel to the DUT via the rig
    r.release()                             # or use it as a context manager

Model: acquire() picks a matching free host from the pool ($HITL_HOSTS, or the
legacy $HITL_SERVERS), reserves a unit with a throwaway SSH key, and holds the
lease with a background heartbeat thread until release(). Each operation is a short
ssh/scp to the unit's endpoint. Stdlib only (urllib/subprocess/threading).
"""

from __future__ import annotations

import base64
import http.client
import json
import os
import random
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from typing import NamedTuple

import dut_console
import dut_park
import esptool_reset
import hitl_metrics
import phase_timer
import serial_capture
import toolbox


def _host_of(base_url: str) -> str:
    """The hostname out of a base URL like 'http://hitl-rig-1:8087' -> 'hitl-rig-1'."""
    return base_url.split("://", 1)[-1].split("/", 1)[0].rsplit(":", 1)[0]


class ReserveError(RuntimeError):
    pass


class RigLost(ReserveError):
    """The rig went away UNDER a held reservation: an ssh into its container failed
    and the daemon no longer holds the reservation as active (a restart that could
    not re-adopt it, a rig reboot). Not a test failure: the message starts with
    "rig-lost:", which the CI verdict (pi/hitl/ci/verdict_core.py) treats as
    re-run-and-excuse — a later passing attempt makes the test a plain PASS."""


class DutUnreachable(ReserveError):
    """The DUT itself cannot be reached from the rig after provisioning: a device
    (or WiFi association) failure, not rig trouble. A ReserveError subclass so
    callers that only distinguish "the run could not complete" keep working."""


DEFAULT_PORT = "8087"
# ACL tag every splanc HITL rig carries; the pool falls back to discovering rigs by
# this tag on the tailnet when no host list is given (matches the old Go CLI's
# internal/tailnet). Override with $HITL_TAG.
DEFAULT_TAG = "tag:splanc-hitl"
# `--require` capability aliases (old CLI parseRequire): the logic analyzer is a
# per-unit tap capability, granular by the signal it taps.
_REQUIRE_ALIASES = {
    "analyzer": "logic-analyzer-led-strip",
    "analyzer-led-strip": "logic-analyzer-led-strip",
    "analyzer-spi": "logic-analyzer-spi",
}


# Caps a plain C6 player serves (catalog.json type esp32c6, plus the analyzer taps any
# discovered unit may carry). The ESP32-C3 type offers the same ones, so a request made of
# only these, with no chip, would match a C3 too (rig-1's two C3s, 2026-12-23).
_C6_PLAIN_CAPS = frozenset({"flash", "jtag", "improv", "wss-app", "led-strip"})


def default_sku(sku: str | None, device: str | None, caps: list[str]) -> str | None:
    """The unit type to ask for: `sku` when given; else "esp32c6" for a request that names
    no unit, no chip (no `chip:*` cap) and only plain-player caps, since the harness's
    firmware targets the C6 unless a test says otherwise. A request for other hardware (a
    P4's `p4`/`ethernet`, a network DUT's `spi-fpga`, ...) is left alone."""
    if sku or device:
        return sku
    if any(c.startswith("chip:") for c in caps):
        return None
    if all(c in _C6_PLAIN_CAPS or c.startswith("logic-analyzer") for c in caps):
        return "esp32c6"
    return None


def default_hitl() -> list[str]:
    """Kept for signature compatibility; the client no longer shells the CLI."""
    return (os.environ.get("HITL_BIN") or "hitl").split()


def _norm(tokens: list[str]) -> list[str]:
    """Canonicalize bare host / host:port / URL tokens to base URLs."""
    out: list[str] = []
    for tok in tokens:
        u = tok if "://" in tok else "http://" + tok
        if ":" not in u.split("://", 1)[1]:
            u = u + ":" + DEFAULT_PORT
        if u not in out:
            out.append(u)
    return out


def _discover_tailnet_rigs(status_json: str | None = None) -> list[str]:
    """Hostnames of online tailnet nodes carrying the HITL tag (default
    tag:splanc-hitl, override $HITL_TAG). The fallback when neither $HITL_HOSTS nor
    $HITL_SERVERS is set — how CI (which sets no host list) finds the fleet. Mirrors
    the old Go CLI's internal/tailnet: include Self if tagged, and tagged peers that
    are Online. `status_json` is injectable for tests; otherwise `tailscale status
    --json` is run locally. A missing/erroring tailscale CLI yields no rigs."""
    tag = os.environ.get("HITL_TAG") or DEFAULT_TAG
    if status_json is None:
        try:
            p = subprocess.run(
                ["tailscale", "status", "--json"], capture_output=True, text=True, timeout=15
            )
            if p.returncode != 0 or not (p.stdout or "").strip():
                return []
            status_json = p.stdout
        except Exception:  # noqa: BLE001 (no tailscale / not joined -> just no discovery)
            return []
    try:
        st = json.loads(status_json)
    except Exception:  # noqa: BLE001
        return []

    def host(n: dict) -> str:
        # The MagicDNS name's first label, not HostName: HostName is the OS's own
        # name, which on a Mac is "Mac mini" (a space, unusable in a URL), while the
        # MagicDNS label ("mac-mini") is what the tailnet resolves.
        dns = (n.get("DNSName") or "").rstrip(".")
        return dns.split(".", 1)[0] if dns else (n.get("HostName") or "")

    def tagged(n: dict | None) -> bool:
        return bool(n) and tag in (n.get("Tags") or [])

    hosts: list[str] = []
    self_n = st.get("Self")
    if tagged(self_n):  # self is included regardless of the Online flag
        hosts.append(host(self_n))
    for n in (st.get("Peer") or {}).values():
        if tagged(n) and n.get("Online"):  # skip offline peers so the pool doesn't stall
            hosts.append(host(n))
    return sorted(h for h in hosts if h)


def _split_hosts(raw: str | None) -> list[str]:
    return (raw or "").replace(",", " ").split()


def _pool(extra: list[str] | None = None, exclude: list[str] | None = None) -> list[str]:
    """Canonical base URLs: $HITL_HOSTS (or legacy $HITL_SERVERS) if set, else rigs
    discovered on the tailnet by the HITL tag.

    Discovery only reaches each rig's default daemon port (:8087). A second daemon on
    a rig (amd-rig's phone daemon on :8088) is added with `extra`, merged into the
    pool however it was built (the phone lanes pass it; see pi/hitl/phone/phone_pool).
    `exclude` drops exact base URLs (a caller routing away from one daemon without
    fencing its whole host)."""
    tokens = _split_hosts(os.environ.get("HITL_HOSTS") or os.environ.get("HITL_SERVERS"))
    if not tokens:
        tokens = _discover_tailnet_rigs()
    tokens += list(extra or [])
    urls = _norm(tokens)
    if exclude:
        drop = set(_norm(list(exclude)))
        urls = [u for u in urls if u not in drop]
    # $HITL_EXCLUDE_HOSTS (comma/space list of hostnames) fences specific rigs OUT of
    # this run's pool. Used to keep a test lane off a rig it can't run on — e.g. the
    # netstack lane skips a rig whose AP the heapless netstack can't yet join (rig-3's
    # Pi 3 onboard AP drops the DUT's protected unicast; tracked as a firmware RX bug),
    # while the vendor-stack lane still uses it. Matched by hostname, so it applies
    # whether the pool came from $HITL_HOSTS or tailnet-tag discovery.
    excl = _excluded_hosts()
    if excl:
        urls = [u for u in urls if _host_of(u) not in excl]
    return urls


def _excluded_hosts() -> set[str]:
    """Hostnames fenced out of this run's pool: the lane-wide $HITL_EXCLUDE_HOSTS (set by
    the CI workflow, forwarded with --test_env) merged with $HITL_TEST_EXCLUDE_HOSTS, a
    per-test fence a single target sets in its BUILD `env`. The two are separate
    variables so neither overrides the other: the workflow's --test_env would replace a
    BUILD `env` value for the same name, silently dropping one of the fences."""
    excl: set[str] = set()
    for name in ("HITL_EXCLUDE_HOSTS", "HITL_TEST_EXCLUDE_HOSTS"):
        excl |= set((os.environ.get(name) or "").replace(",", " ").split())
    return excl


# How many times a queued reservation re-queues after the daemon forgets it (404),
# or migrates off a host that was cordoned while we waited.
_MAX_REQUEUES = 3

# Scheduling classes understood by a priority-aware hitl-reserved, highest first.
PRIORITY_CLASSES = ("merge-queue", "pr-ci", "dev")

# When no host can serve a request but some host didn't answer /status, survey again
# this many times (backing off SURVEY_RETRY_S, 2x, 3x ...) before failing: one dropped
# /status (a CI runner's first packets over a tailnet that just came up) must not fail a
# test as "no matching unit" when the only rig with that unit is up. A rig that stays
# unreachable still fails the test (a down rig is a failure), ~30 s later.
SURVEY_RETRIES = 3
SURVEY_RETRY_S = 5.0

# A redeploy restarts hitl-reserved: its API refuses connections for ~35-75 s, and an
# older daemon then lists no discovered units for a few seconds more. Running
# reservations survive that (the daemon re-adopts them), so a client must too: every
# call to a daemon rides out a restarting one for this long (s, $HITL_RESTART_WINDOW)
# before it fails. The window is counted in time slept, not wall time, so it is
# bounded and deterministic under a fake sleep.
RESTART_WINDOW_S = float(os.environ.get("HITL_RESTART_WINDOW") or 180)
_RESTART_STEP_MAX_S = 30.0


def daemon_restarting(e: BaseException) -> bool:
    """Whether `e` looks like a daemon that is restarting (worth waiting out): refused
    or reset connections and 5xx answers. A 4xx is a real answer and a timeout is a
    daemon that is up but slow, so neither is retried here."""
    if isinstance(e, urllib.error.HTTPError):
        return e.code >= 500
    if isinstance(e, ReserveError):  # _post's wrapped HTTPError: "<url>: <code> <detail>"
        m = re.search(r": (\d{3}) ", str(e))
        return bool(m and m.group(1).startswith("5"))
    if isinstance(e, urllib.error.URLError):
        return not isinstance(e.reason, (TimeoutError, socket.timeout))
    return isinstance(e, (ConnectionError, FileNotFoundError)) or (
        isinstance(e, OSError) and not isinstance(e, TimeoutError)
    )


def daemon_call(fn, what: str = "daemon call", window: float | None = None):
    """fn() retried with backoff while the daemon looks like it is restarting
    (daemon_restarting), for up to `window` s (RESTART_WINDOW_S) of waiting; then the
    last error is raised. Use it for every request a test makes to hitl-reserved
    mid-run (/status, /shared/... analyzer ops) so a redeploy is not a test failure."""
    budget = RESTART_WINDOW_S if window is None else window
    waited, step = 0.0, 2.0
    while True:
        try:
            return fn()
        except Exception as e:  # noqa: BLE001 (re-raised unless transient)
            if not daemon_restarting(e) or waited + step > budget:
                raise
            print(
                f"[hitl] {what}: {e}; daemon restarting? retrying in {step:.0f}s "
                f"({waited:.0f}/{budget:.0f}s)",
                flush=True,
            )
            time.sleep(step)
            waited += step
            step = min(step * 2, _RESTART_STEP_MAX_S)


# A class file older than this is stale: the request falls back to $HITL_PRIORITY.
PRIORITY_FILE_MAX_AGE_S = 120.0
# The classes a class file may name (CI's two; dev is never written by CI).
_FILE_CLASSES = ("merge-queue", "pr-ci")


def priority_from_file(text: str | None, now: float, max_age: float, start: str) -> str:
    """The class a request should use, from the class file's text (pure).

    The file is "<class> <unix seconds written>" and is kept current by the
    workflow while the job runs (hitl.yaml: a merge train's job re-reads its PR's
    `hitl-speculative` label every 30 s, so a train that becomes the chain head
    while its suite is queued requests its remaining boards as merge-queue, and one
    that stops being the head goes back to pr-ci). A missing, unreadable, stale
    (older than `max_age`, or from the future) or unknown entry means the job's own
    starting class `start` ($HITL_PRIORITY)."""
    try:
        cls, ts = (text or "").split()
        age = now - float(ts)
    except ValueError:
        return start
    cls = cls.strip().lower()
    if cls not in _FILE_CLASSES or not -5.0 <= age <= max_age:
        return start
    return cls


def _priority() -> str:
    """The scheduling class for a request made now: $HITL_PRIORITY normalized to a
    class name (default dev; unknown values pass through lowercased, and the daemon
    maps anything it doesn't know to dev), unless $HITL_PRIORITY_FILE holds a fresh
    class (see priority_from_file)."""
    start = (os.environ.get("HITL_PRIORITY") or "dev").strip().lower() or "dev"
    path = os.environ.get("HITL_PRIORITY_FILE")
    if not path:
        return start
    try:
        with open(path) as f:
            text = f.read(200)
    except OSError:
        text = None
    max_age = _env_float("HITL_PRIORITY_FILE_MAX_AGE", PRIORITY_FILE_MAX_AGE_S)
    return priority_from_file(text, time.time(), max_age or PRIORITY_FILE_MAX_AGE_S, start)


def higher_class(new: str, old: str) -> bool:
    """Whether the rigs serve class `new` ahead of `old` (an unknown class counts as dev)."""
    order = _FILE_CLASSES[::-1]  # lowest first; anything else is below them all
    rank = {c: i for i, c in enumerate(order, 1)}
    return rank.get(new, 0) > rank.get(old, 0)


def _env_float(name: str, default: float | None) -> float | None:
    v = os.environ.get(name)
    if v is None or not v.strip():
        return default
    return float(v)


class WaitPolicy:
    """When a queued client stops waiting for activation. Pure (see QueueWatch).

    * legacy_timeout — against a daemon that predates priorities (no queue-progress
      fields, e.g. amd-rig's :8088 phone daemon): give up once our queue position
      has not dropped for this long (2400 s). It used to be a fixed cap on the whole
      wait, which failed a waiter still moving up a long FIFO (main's
      android_kiosk_journey went from position 12 to 1, then gave up at 2400 s). A
      daemon that reports no position still gives up at 2400 s, as before.
    * stall_timeout ($HITL_QUEUE_STALL_TIMEOUT, default 3600 s) — against a
      priority-aware daemon: give up only after the queue made NO progress for this
      long (progress = our position dropped, or a unit we can use was freed). Default
      one hour because a CI-held unit is bounded by HITL_HOLD_MAX (3600 s in CI), so
      an hour with no unit freeing up means the rig is wedged, not busy.
    * hard_cap ($HITL_ACTIVATE_TIMEOUT or a caller's explicit timeout) — an absolute
      cap on this wait, if set.
    * deadline ($HITL_DEADLINE, unix epoch s) — the CI job's ceiling: never wait past
      it, so later flaky-retry attempts can't queue beyond the job's budget.
    * max_wait ($HITL_ACTIVATE_MAX, default 6 h) — a safety net for a priority-aware
      wait with no other cap.
    * unreachable_timeout ($HITL_RIG_UNREACHABLE_TIMEOUT, 300 s) /
      blocked_timeout (300 s) — the rig is unhealthy: the daemon stopped answering, or
      it reports no unit that could ever serve us (unplugged).
    * cordon_migrate_after (120 s) — our host was cordoned for maintenance: try to
      move to another host (see Reservation._migrate_off_cordoned).
    * hot (blocked "hot") — our host is too hot to start work (hitl-reserve's thermal
      guard): try to move at once, and again every HOT_MIGRATE_EVERY_S while it stays
      hot. A short hot spell fails nothing; a host still hot after its limit fails us
      as rig-down (state released), like any rig-down."""

    def __init__(
        self,
        legacy_timeout: float = 2400.0,
        stall_timeout: float = 3600.0,
        hard_cap: float | None = None,
        deadline: float | None = None,
        max_wait: float = 6 * 3600.0,
        unreachable_timeout: float = 300.0,
        blocked_timeout: float = 300.0,
        cordon_migrate_after: float = 120.0,
    ) -> None:
        self.legacy_timeout = legacy_timeout
        self.stall_timeout = stall_timeout
        self.hard_cap = hard_cap
        self.deadline = deadline
        self.max_wait = max_wait
        self.unreachable_timeout = unreachable_timeout
        self.blocked_timeout = blocked_timeout
        self.cordon_migrate_after = cordon_migrate_after

    @classmethod
    def from_env(
        cls, timeout: float | None = None, legacy_timeout: float | None = None
    ) -> "WaitPolicy":
        """`timeout` is an explicit hard cap (the caller's or $HITL_ACTIVATE_TIMEOUT
        via acquire); it also serves as the legacy fixed timeout unless
        `legacy_timeout` is given."""
        legacy = legacy_timeout if legacy_timeout is not None else timeout
        return cls(
            legacy_timeout=2400.0 if legacy is None else legacy,
            stall_timeout=_env_float("HITL_QUEUE_STALL_TIMEOUT", 3600.0),
            hard_cap=timeout,
            deadline=_env_float("HITL_DEADLINE", None),
            max_wait=_env_float("HITL_ACTIVATE_MAX", 6 * 3600.0),
            unreachable_timeout=_env_float("HITL_RIG_UNREACHABLE_TIMEOUT", 300.0),
        )


def _fmt_s(s: float) -> str:
    s = max(0, int(s))
    return f"{s // 60}m{s % 60:02d}s" if s >= 60 else f"{s}s"


class QueueWatch:
    """Tracks one queued reservation's waiting and decides when to give up (pure:
    every method takes `now`, so tests drive it without sleeping).

    A daemon is priority-aware when its reservation view carries `priority`; then
    the stall/health rules apply. Otherwise only the legacy fixed timeout does
    (plus the hard cap / deadline, which apply to both)."""

    def __init__(self, policy: WaitPolicy, now: float) -> None:
        self.p = policy
        self.start = now
        self.aware = False
        self.progress_at = now  # last progress, client clock
        self.last_ok = now  # last successful poll
        self.unreachable_since: float | None = None
        self.blocked = ""
        self.blocked_since: float | None = None
        self.last_pos: int | None = None
        self._last_line = ""
        self._last_print = -1e18

    def reset_progress(self, now: float) -> None:
        """A requeue/migration: a fresh slot is a fresh start for the stall clock."""
        self.progress_at = now
        self.last_pos = None

    def observe_unreachable(self, now: float) -> None:
        if self.unreachable_since is None:
            self.unreachable_since = now

    def observe(self, view: dict, now: float) -> str | None:
        """Fold in one queued view; return a log line to print, if any."""
        self.last_ok = now
        self.unreachable_since = None
        pos = view.get("position", -1)
        if view.get("priority"):
            self.aware = True
            # The daemon's own clock judges progress (immune to client clock skew).
            sp = view.get("since_progress_seconds") or 0
            self.progress_at = max(self.progress_at, now - float(sp))
        if self.last_pos is not None and isinstance(pos, int) and pos < self.last_pos:
            self.progress_at = now
        self.last_pos = pos if isinstance(pos, int) else self.last_pos
        blocked = view.get("blocked") or ""
        if blocked != self.blocked:
            self.blocked, self.blocked_since = blocked, (now if blocked else None)
        if not self.aware:
            line = f"queued: position {pos}"
            if line != self._last_line:
                self._last_line = line
                return line
            return None
        line = f"queued: position {pos} class={view.get('priority')}"
        eta = view.get("eta_seconds")
        if eta is not None:
            line += f" eta~{_fmt_s(eta)}"
        if blocked:
            line += f" BLOCKED({blocked})"
        stalled = now - self.progress_at
        # Print on change (ignoring the stall counter), else once a minute with it.
        if line != self._last_line or now - self._last_print >= 60:
            self._last_line, self._last_print = line, now
            return line + (f" (no queue progress for {_fmt_s(stalled)})" if stalled >= 60 else "")
        return None

    def should_migrate(self, now: float) -> bool:
        if self.aware and self.blocked == "hot":
            # A hot host starts nothing; move right away, retrying at a modest pace
            # while no other host can take us (each try surveys the whole pool).
            last = getattr(self, "_hot_tried", None)
            if last is not None and now - last < HOT_MIGRATE_EVERY_S:
                return False
            self._hot_tried = now
            return True
        return (
            self.aware
            and self.blocked == "cordoned"
            and self.blocked_since is not None
            and now - self.blocked_since >= self.p.cordon_migrate_after
        )

    def verdict(self, now: float) -> str | None:
        """None to keep waiting, else the reason to give up (completes the sentence
        'reservation X did not activate …')."""
        p = self.p
        waited = now - self.start
        if p.deadline is not None and now >= p.deadline:
            return f"before the CI deadline (HITL_DEADLINE; waited {waited:.0f}s)"
        if p.hard_cap is not None and waited >= p.hard_cap:
            return f"within {p.hard_cap:.0f}s"
        if not self.aware:
            if waited >= p.max_wait:
                return f"within the {p.max_wait:.0f}s safety cap (HITL_ACTIVATE_MAX)"
            if now - self.progress_at >= p.legacy_timeout:
                if self.progress_at == self.start:
                    return f"within {p.legacy_timeout:.0f}s"
                return (
                    f"(queue position stalled for {now - self.progress_at:.0f}s; "
                    f"waited {waited:.0f}s)"
                )
            return None
        if waited >= p.max_wait:
            return f"within the {p.max_wait:.0f}s safety cap (HITL_ACTIVATE_MAX)"
        if now - self.progress_at >= p.stall_timeout:
            return (
                f"(queue stalled: no progress for {now - self.progress_at:.0f}s, "
                f"HITL_QUEUE_STALL_TIMEOUT={p.stall_timeout:.0f}; waited {waited:.0f}s)"
            )
        if (
            self.unreachable_since is not None
            and now - self.unreachable_since >= p.unreachable_timeout
        ):
            return f"(rig unhealthy: daemon unreachable for {now - self.unreachable_since:.0f}s)"
        if self.blocked == "suspended":
            # The daemon fails such a reservation itself (state released, message
            # "rig-down: ..."); this covers the poll that sees it still queued.
            return "(rig unhealthy: every unit that can serve this request is suspended)"
        if (
            self.blocked == "no-unit"
            and self.blocked_since is not None
            and now - self.blocked_since >= p.blocked_timeout
        ):
            return f"(rig unhealthy: no unit can serve this request for {now - self.blocked_since:.0f}s)"
        return None


def _get(url: str, timeout: float = 10.0) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as r:  # noqa: S310 (trusted tailnet)
        return json.load(r)


# Counters since the daemon's start that tell a released booking from a lost one.
_COUNTERS = ("hitl_reservations_total", "hitl_reservation_abandoned_total")
_HEARTBEAT_FRESH_S = 120.0  # the lease is minutes long: a beat this recent keeps it


def queue_counters(metrics: str) -> tuple[float, float] | None:
    """(bookings made, bookings that left the queue without starting) since the daemon
    started, from its /metrics text; None if it counts no bookings (pure). The second
    counter is absent until the first one leaves."""
    made, gone = (
        [float(v) for v in re.findall(rf"(?m)^{n}(?:\{{.*\}})? +(\S+)$", metrics)]
        for n in _COUNTERS
    )
    return (sum(made), sum(gone)) if made else None


def was_released(before: tuple | None, now: tuple | None, heartbeat_age: float) -> bool:
    """Whether a waiting booking the daemon no longer knows was released on purpose, not
    lost (pure). A restart sets the counters back to 0, so counters that went on, with one
    more booking gone from the queue, mean the same daemon let it go; and our lease did not
    just run out if a heartbeat got through lately. Unsure = lost: book again."""
    if before is None or now is None or heartbeat_age > _HEARTBEAT_FRESH_S:
        return False
    return now[0] >= before[0] and now[1] > before[1]


def _read_counters(server: str) -> tuple[float, float] | None:
    try:
        with urllib.request.urlopen(f"{server}/metrics", timeout=10.0) as r:  # noqa: S310
            return queue_counters(r.read().decode(errors="replace"))
    except Exception:  # noqa: BLE001 (unknown: the caller books again, as before)
        return None


# POST /reserve: a rig with a free unit starts the containers before it answers (one
# after another for a gang), which takes up to ~20 s on a rig whose CPU is held back
# (rig-5, 12-30). A client that gives up first leaves a booking nobody holds until its
# lease runs out. So the answer gets 60 s; reaching the rig keeps the short limit, so a
# rig that is down still fails fast.
RESERVE_READ_TIMEOUT_S = float(os.environ.get("HITL_RESERVE_READ_TIMEOUT") or 60)
CONNECT_TIMEOUT_S = 15.0

# Opens the TCP connection (socket.create_connection); tests swap in a fake rig.
_create_connection = socket.create_connection


class ConnectTimeout(TimeoutError):
    """The host could not be reached in time: no request was sent."""


class ReserveTimeout(ReserveError):
    """The rig took the request but sent no answer in time. It may have booked anyway:
    never book again blindly after this (the booking would be doubled)."""


class _SplitTimeoutHTTPConnection(http.client.HTTPConnection):
    """An HTTP connection with one limit for reaching the host and another for its
    answer (urllib has a single timeout for both)."""

    def __init__(self, host, *, connect_timeout: float, read_timeout: float, **kw):
        kw.pop("timeout", None)  # urllib passes its own; ours win
        super().__init__(host, timeout=connect_timeout, **kw)
        self._read_timeout = read_timeout
        self._create_connection = _create_connection

    def connect(self):
        try:
            super().connect()
        except (TimeoutError, socket.timeout) as e:
            raise ConnectTimeout(f"could not reach {self.host}: {e}") from e
        self.sock.settimeout(self._read_timeout)


class _SplitTimeoutHandler(urllib.request.HTTPHandler):
    def __init__(self, connect_timeout: float, read_timeout: float):
        super().__init__()
        self._limits = {"connect_timeout": connect_timeout, "read_timeout": read_timeout}

    def http_open(self, req):
        return self.do_open(
            lambda host, **kw: _SplitTimeoutHTTPConnection(host, **self._limits, **kw), req
        )


def _post(url: str, body: dict | None = None, timeout: float = 15.0) -> dict:
    """POST `body` as JSON. A POST /reserve waits RESERVE_READ_TIMEOUT_S for the answer
    (reaching the rig keeps `timeout`), and a lost answer raises ReserveTimeout."""
    data = json.dumps(body).encode() if body is not None else b""
    req = urllib.request.Request(
        url, data=data, method="POST", headers={"Content-Type": "application/json"}
    )
    reserve = urllib.parse.urlsplit(url).path.endswith("/reserve")
    try:
        if reserve:
            handler = _SplitTimeoutHandler(min(timeout, CONNECT_TIMEOUT_S), RESERVE_READ_TIMEOUT_S)
            r = urllib.request.build_opener(handler).open(req)
        else:
            r = urllib.request.urlopen(req, timeout=timeout)  # noqa: S310
        with r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")
        raise ReserveError(f"{url}: {e.code} {detail}") from e
    except Exception as e:
        if not (reserve and _is_answer_timeout(e)):
            raise  # unreachable, refused, or another request: as before
        raise ReserveTimeout(
            f"{url}: no answer within {RESERVE_READ_TIMEOUT_S:.0f}s; if the rig booked "
            "anyway, that booking is released when its lease runs out"
        ) from e


def _is_answer_timeout(e: BaseException) -> bool:
    """A timeout after the request went out (not one reaching the host)."""
    if isinstance(e, urllib.error.URLError):
        e = e.reason
    return isinstance(e, (TimeoutError, socket.timeout)) and not isinstance(e, ConnectTimeout)


def unit_health(u: dict) -> str:
    """The rig's own health verdict on a unit (hitl-reserve health checks): "ok",
    "suspect" (its last probe failed: withheld until one passes) or "suspended"
    (never granted). "ok" from a daemon that predates health checks."""
    return (u.get("health") or {}).get("state") or "ok"


# Units with this capability need the rig's provisioning AP (hitl-reserve's
# --health-ap-capability default).
AP_CAPABILITY = "wss-app"


def ap_down(st: dict) -> dict | None:
    """The rig's provisioning AP when its health check says it is down (hitl-reserve
    /status `ap`, state "suspended"), else None. A down AP suspends no unit, but
    the rig fails every request only AP units could serve as rig-down."""
    ap = st.get("ap") or {}
    return ap if ap.get("state") == "suspended" else None


def with_ap_health(st: dict) -> dict:
    """st with every AP unit marked suspended (component "ap:IFACE") while the
    rig's AP is down, so routing, capacity and rig-down messages treat them like
    any unit the rig will not grant. st itself is not changed."""
    ap = ap_down(st)
    if ap is None:
        return st
    iface = ap.get("component") or "?"
    units = []
    for u in st.get("units") or []:
        if AP_CAPABILITY in (u.get("capabilities") or []) and unit_health(u) != "suspended":
            u = dict(u)
            u["health"] = {
                "state": "suspended",
                "component": f"ap:{iface}",
                "probe": "ap",
                "reason": f"the rig's Wi-Fi AP {iface} is down: {ap.get('reason') or '?'}",
                "since": ap.get("since"),
            }
        units.append(u)
    return {**st, "units": units}


def suspended_note(base: str, u: dict) -> str:
    """One suspended unit, for a rig-down message: name, rig, why and since when."""
    h = u.get("health") or {}
    comp = f"{h['component']}: " if h.get("component") else ""
    since = f" (failing since {h['since']})" if h.get("since") else ""
    return f"{u.get('name', '?')} on {_host_of(base) or base}: {comp}{h.get('reason') or 'suspended'}{since}"


def _unit_serves(u: dict, unit_type: str, caps: list[str]) -> bool:
    """Whether a FREE unit can serve the request under the pin rules the pool sees."""
    if u.get("active") is not None or unit_health(u) != "ok":
        return False
    if unit_type and u.get("type") != unit_type:
        return False
    have = set(u.get("capabilities") or [])
    if not set(caps).issubset(have):
        return False
    if not unit_type and u.get("pin_only"):
        return False  # caps-only/unconstrained never targets a pin-only unit
    return True


# How often a waiter on a hot host (hitl-reserve thermal guard) re-tries moving.
HOT_MIGRATE_EVERY_S = 30.0


def host_is_hot(st: dict) -> bool:
    """Whether a host's /status says it is too hot to start work (thermal guard)."""
    return ((st.get("thermal") or {}).get("state")) == "hot"


class HostSlot(NamedTuple):
    """One pool host rated for one request (see host_slot). `cordoned` means "starts
    nothing now": in maintenance, or too hot (thermal guard). Routing uses such a
    host only when nothing else can serve the request."""

    base: str
    admit: int  # free matching units the daemon could activate right now (caps applied)
    ahead: int  # waiters already queued there that compete with us
    capacity: int  # most matching reservations the host can ever run at once
    cordoned: bool

    @property
    def room(self) -> int:
        """Units left for us after the waiters ahead: > 0 = we'd start at once."""
        return self.admit - self.ahead

    @property
    def wait(self) -> float:
        """Expected-wait proxy for a full host: waiters ahead per unit of capacity."""
        return (self.ahead - self.admit + 1) / max(self.capacity, 1)


def host_slot(base: str, st: dict, queue: dict | None, matches, priority: str = "dev") -> HostSlot:
    """Rate one host's /status (+ optional /queue summary) for a request whose unit
    filter is `matches` (pure; unit-tested).

    A free unit only counts if the daemon would ADMIT a reservation onto it: the
    host-wide `max_concurrent` and the per-class `max_concurrent_per_class` caps
    both apply (rig-2 once had 5 C6s under a cap of 4, so one unit always looked
    free and every reservation piled onto it while rig-1 idled). The competing
    queue is the per-type `queued` from GET /queue, limited to the waiters in
    classes that schedule at or ahead of ours; without /queue, the host's whole
    queue_length."""
    units = st.get("units") or []
    active = [u for u in units if u.get("active") is not None]
    active_by_type: dict[str, int] = {}
    for u in active:
        active_by_type[u.get("type")] = active_by_type.get(u.get("type"), 0) + 1
    class_cap = {k: int(v) for k, v in (st.get("max_concurrent_per_class") or {}).items() if v}
    host_cap = int(st.get("max_concurrent") or 0)
    free_by_type: dict[str, int] = {}
    all_by_type: dict[str, int] = {}
    for u in units:
        if not matches(u):
            continue
        t = u.get("type")
        all_by_type[t] = all_by_type.get(t, 0) + 1
        # A unit the rig's health checks withhold (suspect) is not free.
        if u.get("active") is None and unit_health(u) == "ok":
            free_by_type[t] = free_by_type.get(t, 0) + 1
    admit = 0
    for t, n in free_by_type.items():
        if t in class_cap:
            n = max(0, min(n, class_cap[t] - active_by_type.get(t, 0)))
        admit += n
    capacity = sum(min(n, class_cap.get(t, n)) for t, n in all_by_type.items())
    if host_cap > 0:
        admit = min(admit, max(0, host_cap - len(active)))
        capacity = min(capacity, host_cap)
    if queue:
        ahead = sum(
            int(t.get("queued") or 0)
            for t in queue.get("types") or []
            if t.get("type") in all_by_type
        )
        try:
            rank = PRIORITY_CLASSES.index(priority)
        except ValueError:
            rank = len(PRIORITY_CLASSES) - 1
        classes = queue.get("classes") or []
        if classes:
            at_or_above = sum(
                int(c.get("queued") or 0)
                for c in classes
                if c.get("class") in PRIORITY_CLASSES[: rank + 1]
            )
            ahead = min(ahead, at_or_above)
    else:
        ahead = int(st.get("queue_length") or 0)
    return HostSlot(base, admit, ahead, capacity, bool(st.get("cordoned")) or host_is_hot(st))


def rebalance_targets(slots: list[HostSlot], need: int = 1) -> list[HostSlot]:
    """The hosts a queued request of `need` units may move to (pure): not cordoned,
    able to run all `need` at once (capacity after caps), with room for all of them
    now. A plain request has need 1; a shaped one, its member count."""
    return [s for s in slots if not s.cordoned and s.capacity >= need and s.room >= need]


# The rig AP's {"ssid", "psk"}, as a file in a reservation's container.
WIFI_FILE = "/run/hitl/wifi.json"

# How long a rig may leave GET /status unanswered before that is the error.
STATUS_PATIENCE_S = 60.0


def serves_ap(status: dict) -> bool:
    """True if a rig's /status advertises a provisioning AP (ssid) for its DUTs."""
    p = status.get("provisioning") or {}
    return bool(p.get("ssid"))


def needs_rig_ap(pinned_server: bool, device: str | None) -> bool:
    """Whether a reservation must land on a rig that serves a provisioning AP.

    $HITL_NEEDS_AP=1/0 decides outright. Otherwise: yes, unless the caller brings
    its own network ($HITL_WIFI_SSID), pinned a rig ($HITL_SERVER / server=) or a
    unit (device=) — a pin is an explicit choice the pool must not override (the
    SDR bench has no AP and is only ever reached pinned; the phone lanes pass
    needs_ap=False to Reservation instead, since their benches serve no rig AP)."""
    env = os.environ.get("HITL_NEEDS_AP", "").strip()
    if env:
        return env not in ("0", "false", "no")
    if os.environ.get("HITL_WIFI_SSID"):
        return False
    return not pinned_server and not device


def reservation_tmp_dir(res_id: str) -> str:
    """The rig-side scratch dir of reservation `res_id` (see Reservation.tmp)."""
    if not re.fullmatch(r"[A-Za-z0-9_-]+", res_id or ""):
        raise ReserveError(f"unexpected reservation id {res_id!r}")
    return f"/tmp/hitl-res-{res_id}"


class Reservation:
    """One reservation held for the session; see the module docstring."""

    def __init__(
        self,
        server: str | None = None,
        owner: str | None = None,
        require: str | None = None,
        require_caps: list[str] | None = None,
        sku: str | None = None,
        device: str | None = None,
        hitl: list[str] | None = None,
        extra_servers: list[str] | None = None,
        exclude_servers: list[str] | None = None,
        needs_ap: bool | None = None,
        shape: list[str | None] | None = None,
        colocate: str | None = "rf",
        pinned: bool | None = None,
    ) -> None:
        # $HITL_SERVER pins a specific rig for every script (the old CLI honored it on
        # every subcommand); an explicit arg still wins.
        self.server = server or os.environ.get("HITL_SERVER") or None
        # pinned => never migrate off the server. A server is a pin unless the caller
        # says it is only where to START (pinned=False: mesh_gang picked the rig from
        # the pool, and the gang may still move to another rig that can start it).
        self._pinned_server = bool(self.server) if pinned is None else bool(pinned and self.server)
        # Scheduling class on a priority-aware daemon: CI sets $HITL_PRIORITY from the
        # GitHub event (merge-queue / pr-ci); humans and agents default to dev.
        self.priority = _priority()
        # Who is reserving (daemon metrics' owner_kind): the harness is automation.
        self.actor = os.environ.get("HITL_ACTOR") or "agent"
        self._hold_timer: threading.Timer | None = None
        self.owner = owner or os.environ.get("HITL_OWNER") or f"hitl-harness@{socket.gethostname()}"
        # `require` is a single capability alias; expand it (analyzer -> the granular
        # logic-analyzer-* tap cap) exactly as the old CLI's parseRequire did, then
        # fold it into require_caps. Without this "analyzer" never matches any unit
        # (units advertise logic-analyzer-led-strip / -spi) and the reservation queues
        # forever.
        caps = list(require_caps or [])
        if require:
            caps.append(_REQUIRE_ALIASES.get(require, require))
        self.require_caps = caps
        # sku -> unit_type (an explicit hardware-class target, e.g. "esp32c6"). Like
        # $HITL_SERVER/$HITL_OWNER above, default it from $HITL_SKU so a target can pin
        # the SoC uniformly via `env` (a c6 netstack test sets HITL_SKU=esp32c6 to skip
        # a same-rig esp32c3 DUT); an explicit arg still wins. This filters by the unit's
        # `type` (see _unit_serves), NOT a capability, so it keeps matching the old-daemon
        # c6 DUTs (which are type esp32c6 but carry no chip:* cap).
        self.sku = sku or os.environ.get("HITL_SKU") or None
        # -> unit (pin by exact name). $HITL_DEVICE pins it for drivers that take no
        # --device flag (e.g. an fx_bench A/B on one DUT), like $HITL_SERVER above.
        self.device = device or os.environ.get("HITL_DEVICE") or None
        # No chip named: a plain-player request means a C6, never the same-caps C3.
        self.sku = default_sku(self.sku, self.device, self.require_caps)
        self.id: str | None = None
        self.host: str | None = None
        self.port: int | None = None
        self.user: str | None = None
        self.endpoint: str | None = None
        self._unit: str | None = None
        self._reserve_body: dict | None = None  # kept so a lost queued slot can re-queue
        self._next_rebalance = 0.0  # next cross-rig work-stealing check (see _try_rebalance)
        self._beat_ok = 0.0  # when a heartbeat last got through (see was_released)
        self._counters: dict[str, tuple | None] = {}  # per rig, first read there
        self._next_upgrade = 0.0  # earliest next try for a higher class (see _try_upgrade)
        self._hb_stop: threading.Event | None = None
        self._held_id: str | None = None  # the active reservation this test holds
        self._hb_thread: threading.Thread | None = None
        self._keydir: str | None = None
        self._keyfile: str | None = None
        # Always-on DUT serial capture (see serial_capture). On unless
        # HITL_SERIAL_CAPTURE=0; `serial_logs` holds {log name: text} after release().
        self.serial_capture = os.environ.get("HITL_SERIAL_CAPTURE", "1") != "0"
        self._serial_on = False
        # The harness's hitl-flash dir in the reservation (toolbox), first on PATH.
        self._toolbox_dir: str | None = None
        self.serial_logs: dict[str, str] = {}
        # esptool --before for DUT 0, from the unit's catalog identity (see
        # esptool_reset); set at acquire(). Tests that run esptool themselves use it.
        self.esptool_before = esptool_reset.DEFAULT_RESET
        # The unit's HITL_* env (from the acquire-time probe); dut_park reads it.
        self._unit_env: dict[str, str] | None = None
        # Route only to rigs that serve a provisioning AP (see needs_rig_ap). A caller
        # that brings its own network (the phone benches: the phone and its C6 share
        # the bench's own Wi-Fi, not a rig AP in /status) passes needs_ap=False.
        self.needs_ap = (
            needs_rig_ap(self._pinned_server, self.device) if needs_ap is None else needs_ap
        )
        # Daemons discovery can't see (a rig's second daemon on another port) and base
        # URLs this request must not use; both apply to every survey (see _pool).
        self.extra_servers = list(extra_servers or [])
        self.exclude_servers = list(exclude_servers or [])
        # This reservation's private scratch dir on the rig (see `tmp`); created on
        # first use, removed at release().
        self._tmp: str | None = None
        self._shipped: set[str] = set()  # remote paths scp_to wrote this reservation
        # Set by abort() from another thread: a queued acquire() gives up (releases its
        # slot and raises ReserveError). mesh_gang uses it to let go of a partial gang.
        self._abort = threading.Event()
        self._abort_reason = ""
        # A SHAPED reservation (hitl-reserve "shape"): several units granted together
        # in ONE reservation, all or none, inside one `colocate` domain (a domain kind;
        # "rf" = boards sharing an RF environment / AP). `shape` lists the members:
        # a unit name, or None for any unit of `sku`. Only for daemons whose /status
        # lists the "shape" feature (see supports_shapes); mesh_gang decides. Once
        # active, `members` holds one Reservation-like handle per unit in `shape`
        # order (members[0] is this object), each with its own endpoint.
        self.shape = list(shape) if shape else None
        self.colocate = colocate
        self.members: list[Reservation] = [self]
        # Each surveyed daemon's /status "features" (see supports), by base URL.
        self.features: dict[str, list[str]] = {}

    # --- lifecycle -------------------------------------------------------
    def acquire(self) -> None:
        """Reserve a matching free rig and hold it with a heartbeat thread."""
        t_req = time.monotonic()
        self._gen_key()
        # The class is read per request: a merge train that became the chain head
        # since this object was made asks as merge-queue (see priority_from_file).
        cls = _priority()
        if cls != self.priority:
            print(
                f"[hitl] class {cls} (was {self.priority}): the train's state changed", flush=True
            )
            self.priority = cls
        if self.priority == "dev":
            self._dev_backoff()
        base = self._pick_server()
        pub = open(self._keyfile + ".pub").read().strip()
        body = {
            "owner": self.owner,
            "ssh_public_key": pub,
            # hitl-reserve scheduling class + actor; a daemon that predates them
            # ignores both (plain FIFO).
            "priority": self.priority,
            "actor": self.actor,
        }
        if self.shape:
            body.update(shape_body(self.shape, self.sku, self.require_caps, self.colocate))
        else:
            if self.device:
                body["unit"] = self.device
            if self.sku:
                body["unit_type"] = self.sku
            if self.require_caps:
                body["require_caps"] = self.require_caps
        self._reserve_body = body
        res = self._post_reserve(base, body)
        base = self._reserve_base
        self.server = base
        self.id = res.get("id")
        if not self.id:
            raise ReserveError(f"reserve gave no id: {res}")
        if self.shape and len(self.shape) > 1 and int(res.get("size") or 0) != len(self.shape):
            # A daemon that predates shapes ignores the field and would hand us ONE
            # unit: let it go at once rather than run a mesh test on one board.
            try:
                _post(f"{base}/reservation/{self.id}/release?outcome=cancelled")
            except Exception:  # noqa: BLE001 (its lease will lapse)
                pass
            self.id = None
            raise ReserveError(f"{base} does not support shaped reservations (got {res})")
        self._start_heartbeat()
        # $HITL_ACTIVATE_TIMEOUT, if set, is a hard cap on the wait (s); otherwise a
        # priority-aware daemon is waited on for as long as its queue makes progress
        # (see WaitPolicy), and an old daemon for the legacy fixed 2400 s.
        env = os.environ.get("HITL_ACTIVATE_TIMEOUT")
        self._await_active(float(env) if env else None)
        self._t_active = time.monotonic()
        self._held_id = self.id
        phase_timer.record("reserve-wait", t_req, self._t_active)
        print(
            f"reserved: id={self.id} on {self.server} unit={self._unit} class={self.priority}"
            f" waited={self._t_active - t_req:.0f}s",
            flush=True,
        )
        # Default the gate's HITL_METRIC records to this rig + DUT.
        hitl_metrics.set_context(rig=_host_of(self.server or "") or None, dut=self._unit)
        self._start_hold_watchdog()
        self._serial_start()
        self._esptool_setup()
        self._toolbox_setup()

    def _post_reserve(self, base: str, body: dict) -> dict:
        """POST /reserve, riding out a restarting daemon (daemon_call). A daemon that
        predates the pre-serve discovery scan (hitl-reserve #34) briefly answers a
        pinned unit with 400 "unknown unit" right after a restart: wait that out too,
        re-picking the host, within the same RESTART_WINDOW_S. Sets _reserve_base."""
        waited = 0.0
        while True:
            try:
                res = daemon_call(lambda: _post(base + "/reserve", body), f"reserve on {base}")
                self._reserve_base = base
                return res
            except ReserveError as e:
                msg = str(e)
                if not (": 400 " in msg and "unknown unit" in msg) or waited + 5 > RESTART_WINDOW_S:
                    raise
                print(f"[hitl] {msg}: daemon still discovering? retrying in 5s", flush=True)
                time.sleep(5)
                waited += 5
                base = self._pick_server()

    def _pool(self) -> list[str]:
        return _pool(self.extra_servers, self.exclude_servers)

    def _survey(self, pool: list[str]) -> tuple[list[HostSlot], list[str], list[str]]:
        """GET every pool host's /status (+ /queue on a priority-aware daemon) and rate
        it for THIS request (see host_slot). Returns (matching slots, inventories,
        errors); a host with no unit that could ever serve us is left out."""
        slots: list[HostSlot] = []
        inventories, errs = [], []
        self._suspended: list[str] = []
        for base in pool:
            try:
                # A rig whose AP is down cannot serve AP units: route around them.
                st = with_ap_health(_get(base + "/status"))
            except Exception as e:  # noqa: BLE001
                errs.append(f"{base}: {e}")
                continue
            units = st.get("units") or []
            self.features[base] = list(st.get("features") or [])
            if not units:
                # A daemon that lists no units at all has just (re)started and not yet
                # discovered its boards (or lost every one): not an answer to route on.
                errs.append(f"{base}: no units listed (daemon just restarted?)")
                continue
            if self.needs_ap and not serves_ap(st):
                # The netstack tests provision the DUT onto the rig's own AP. A rig
                # with no AP (a phone bench's C6s) can only SKIP or fail them in
                # seconds, which frees the unit again at once, so the pick keeps
                # handing it the next test: keep such a rig out of the pool.
                inventories.append(f"{base}: skipped (serves no provisioning AP)")
                continue
            inventories.append(
                f"{base}: "
                + ", ".join(
                    f"{u.get('name', '?')} ({u.get('type', '?')}: {','.join(u.get('capabilities') or [])})"
                    for u in units
                )
            )
            # A unit the rig suspended (its own health checks: the phone left adb, the
            # board left its USB port) is never granted: route around it, and name it
            # if nothing else can serve us.
            self._suspended += [
                suspended_note(base, u)
                for u in units
                if self._unit_matches(u) and unit_health(u) == "suspended"
            ]
            if not any(self._usable(u) for u in units):
                continue
            q = None
            if "queue_by_class" in st:  # priority-aware daemon: per-type queue depth
                try:
                    q = _get(base + "/queue", timeout=5)
                except Exception:  # noqa: BLE001 (fall back to /status queue_length)
                    q = None
            slots.append(host_slot(base, st, q, self._usable, self.priority))
        return slots, inventories, errs

    def _pick_server(
        self,
        pool: list[str] | None = None,
        allow_cordoned: bool = True,
        retries: int = SURVEY_RETRIES,
    ) -> str:
        """Pick a host to reserve on, by what the daemons can actually ADMIT now:

        1. a host whose free matching units, after its host-wide and per-class
           concurrency caps (a unit that is free but capped-out is NOT free) and the
           waiters already queued ahead of us, still has room — chosen at random
           WEIGHTED by that room, so a burst (the CI suite fires the whole set at once
           against one /status snapshot) splits across rigs in proportion to their
           free capacity instead of herding onto the single best one;
        2. else the host with the shortest expected wait (waiters ahead per unit of
           matching capacity), ties broken at random;
        3. a cordoned host only if nothing else can serve us (`allow_cordoned=False`
           refuses even that: used when migrating OFF one).
        Fails immediately when no reachable host has a matching unit.

        The pick is a snapshot; a queued reservation keeps re-checking the pool and
        moves when another host could start it at once (see _try_rebalance)."""
        if pool is None:
            pool = [self.server] if self.server else self._pool()
        if not pool:
            raise ReserveError(
                "no hosts: set --server, $HITL_HOSTS/$HITL_SERVERS, or join a tailnet "
                f"with rigs tagged {os.environ.get('HITL_TAG') or DEFAULT_TAG}"
            )
        # At least `retries` re-surveys (a dropped /status); and while a host that
        # could not answer may be a restarting daemon, keep surveying for up to
        # RESTART_WINDOW_S of waiting (retries=0 = one look, for rebalancing).
        waited, attempt = 0.0, 0
        while True:
            slots, inventories, errs = self._survey(pool)
            wait = min(SURVEY_RETRY_S * (attempt + 1), _RESTART_STEP_MAX_S)
            if slots or not errs or not retries:
                break
            if attempt >= retries and waited + wait > RESTART_WINDOW_S:
                break
            attempt += 1
            waited += wait
            print(
                f"[hitl] no matching unit among the hosts that answered; {'; '.join(errs)}: "
                f"surveying again in {wait:.0f}s",
                flush=True,
            )
            time.sleep(wait)
        live = [s for s in slots if not s.cordoned]
        free = [s for s in live if s.room > 0]
        if free:
            return random.choices([s.base for s in free], weights=[s.room for s in free])[0]
        if live:
            best = min(s.wait for s in live)
            return random.choice([s.base for s in live if s.wait == best])
        cordoned = [s.base for s in slots if s.cordoned]
        if cordoned and allow_cordoned:
            print(
                f"all matching hosts are cordoned or too hot; queueing on one: {cordoned}",
                flush=True,
            )
            return random.choice(cordoned)
        requested = (
            f"device={self.device or 'any'}, sku={self.sku or 'any'}, caps={self.require_caps}"
        )
        suspended = getattr(self, "_suspended", [])
        if suspended:
            # Rig down, not a skip: the only units that could run this are suspended
            # by their rigs' health checks (hitl-reserve), named here.
            raise ReserveError(
                f"no reachable host with a matching unit ({requested}): every matching "
                "unit is suspended by its rig's health checks: " + "; ".join(suspended)
            )
        raise ReserveError(
            f"no reachable host with a matching unit ({requested}); "
            + "; ".join(inventories + errs)
        )

    def _usable(self, u: dict) -> bool:
        """_unit_matches, minus units the rig has suspended."""
        return self._unit_matches(u) and unit_health(u) != "suspended"

    def _unit_matches(self, u: dict) -> bool:
        """Like _unit_serves but ignoring free/busy — for routing to a queueable host."""
        if self.device and u.get("name") != self.device:
            return False
        if self.sku and u.get("type") != self.sku:
            return False
        if not set(self.require_caps).issubset(set(u.get("capabilities") or [])):
            return False
        if not self.sku and not self.device and u.get("pin_only"):
            return False
        return True

    # --- dev back-off (the documented convention, applied for dev reservations) ---
    def _dev_backoff(self) -> None:
        """Before a DEV reservation enqueues, consult the rigs' cheap GET /queue and
        back off while every rig says dev should wait (CI bursts), instead of piling
        more waiters onto the queue. Bounded by $HITL_BACKOFF_MAX (default 1800 s):
        after that we enqueue anyway and the daemon's priority aging guarantees a
        turn. Disabled with HITL_BACKOFF=0. A rig without /queue (old daemon) or an
        unreachable pool ends the back-off at once (old behaviour)."""
        if os.environ.get("HITL_BACKOFF", "1") == "0":
            return
        budget = float(os.environ.get("HITL_BACKOFF_MAX") or 1800)
        give_up_at = time.time() + budget
        pool = [self.server] if self.server else self._pool()
        while True:
            wait = self._dev_retry_after(pool)
            remaining = give_up_at - time.time()
            if wait is None or wait <= 0:
                return
            if remaining <= 0:
                print("[hitl] dev back-off budget spent; enqueueing anyway", flush=True)
                return
            sleep_s = min(remaining, wait * random.uniform(0.8, 1.2))
            print(
                f"[hitl] fleet busy with CI (dev retry-after {wait:.0f}s on every rig); "
                f"backing off {sleep_s:.0f}s before enqueueing (HITL_BACKOFF=0 disables)",
                flush=True,
            )
            time.sleep(sleep_s)

    def _dev_retry_after(self, pool: list[str]) -> float | None:
        """The smallest dev retry-after hint (s) across the pool for a unit type this
        request can use; 0 = go ahead now, None = no hint available (old daemon,
        unreachable pool, or no matching type) -> don't back off."""
        best: float | None = None
        for base in pool:
            try:
                st = _get(base + "/status", timeout=5)
                q = _get(base + "/queue", timeout=5)
            except Exception:  # noqa: BLE001 (old daemon: 404 on /queue; or unreachable)
                return None
            types = {u.get("type") for u in st.get("units") or [] if self._unit_matches(u)}
            for t in q.get("types") or []:
                if t.get("type") in types:
                    v = float(t.get("retry_after_seconds") or 0)
                    best = v if best is None else min(best, v)
        return best

    # The whole CI suite fires at once against a small fleet, so a queue behind a
    # multi-minute soak is routine. A priority-aware daemon reports queue progress, so
    # we wait while it drains and give up only on a STALL, an unhealthy rig, a hard
    # cap or the CI job's deadline (WaitPolicy); against an old daemon we keep the
    # legacy fixed timeout. On giving up we RELEASE so we don't strand a queued slot
    # with the heartbeat thread keeping it alive; on an interrupt (Ctrl-C, SIGTERM
    # from a test timeout) we release too, so a killed client never leaks its slot.
    def _await_active(
        self, timeout: float | None = None, legacy_timeout: float | None = None
    ) -> None:
        try:
            self._await_active_inner(WaitPolicy.from_env(timeout, legacy_timeout))
        except (KeyboardInterrupt, SystemExit):
            # Interrupted while queued (Ctrl-C, or SIGTERM -> SystemExit from a test
            # timeout / cancelled job): release, or the slot outlives us until its
            # lease lapses and then activates for nobody.
            if self.id:
                try:
                    self.release(outcome="cancelled")
                except Exception:  # noqa: BLE001
                    pass
            raise

    def _await_active_inner(self, policy: "WaitPolicy") -> None:
        watch = QueueWatch(policy, time.time())
        requeues = 0
        self._beat_ok = time.time()
        while True:
            now = time.time()
            if self.server not in self._counters:
                self._counters[self.server] = _read_counters(self.server)
            reason = watch.verdict(now)
            if reason:
                break
            if self._abort.is_set():
                reason = f"(aborted: {self._abort_reason})"
                break
            try:
                r = _get(f"{self.server}/reservation/{self.id}")
            except urllib.error.HTTPError as e:
                # 404 while QUEUED = the daemon lost our slot (an older one keeps its queue
                # in memory; a restart drops every waiter), or somebody released it on
                # purpose (was_released: then stop). Lost: re-queue on the same
                # host instead of failing the test attempt — we lose our position, not
                # the run. Bounded, so a daemon that keeps forgetting us still fails.
                if e.code != 404 or not self._reserve_body or requeues >= _MAX_REQUEUES:
                    raise
                age = time.time() - self._beat_ok
                if was_released(self._counters.get(self.server), _read_counters(self.server), age):
                    # Somebody withdrew this booking on the rig. Booking again would bring
                    # it back as a ghost nobody asked for.
                    raise ReserveError(
                        f"reservation released before activating: {self.id} was withdrawn on "
                        f"the rig while it waited (rig {self.server})"
                    ) from e
                old = self.id
                try:
                    res = _post(f"{self.server}/reserve", self._reserve_body)
                except ReserveTimeout:
                    raise  # it may have booked: booking again would double it
                except ReserveError as re_err:
                    if re.search(r": 4\d\d ", str(re_err)):
                        raise  # rejected (e.g. the pinned unit is gone): a real error
                    time.sleep(5)  # daemon still coming up (5xx); retry the GET loop
                    continue
                except (urllib.error.URLError, ConnectionError, TimeoutError, OSError):
                    time.sleep(5)  # daemon not listening yet; retry the GET loop
                    continue
                self.id = res.get("id") or old
                self._counters.pop(self.server, None)  # a new daemon counts from 0
                requeues += 1
                print(
                    f"requeued: daemon lost reservation {old} (restart?); now {self.id}", flush=True
                )
                watch.reset_progress(time.time())
                continue
            except (urllib.error.URLError, ConnectionError, TimeoutError, OSError):
                # Daemon briefly unreachable (restarting): keep waiting, within policy.
                watch.observe_unreachable(time.time())
                time.sleep(5)
                continue
            state = r.get("state")
            if state == "active":
                ep = r.get("endpoint") or {}
                self.port, self.user = ep.get("port"), ep.get("user")
                # Reach the container over the SAME address we reached the daemon at,
                # not the daemon's advertised endpoint host — that may be a .local
                # (mDNS) name that doesn't resolve from every client, whereas the pool
                # address (a tailnet MagicDNS name) does. Matches the old CLI, which
                # derived the ssh host from the server URL rather than trusting --host.
                self.host = _host_of(self.server) or ep.get("host")
                self._unit = r.get("unit")
                self.endpoint = f"{self.user}@{self.host}:{self.port}"
                if self.shape:
                    self._build_members(r)
                # The daemon marks active as the container starts; give its sshd a
                # moment to bind so the first scp/ssh doesn't race it (best-effort, as
                # the old CLI's waitPort did — proceed regardless so a real failure
                # surfaces on the actual scp/ssh with a clear error).
                for m in self.members:
                    _wait_port(m.host, int(m.port), timeout=45)
                return
            if state == "released":
                raise ReserveError(
                    f"reservation released before activating: {r.get('message')} "
                    f"(rig {self.server})"
                )
            line = watch.observe(r, time.time())
            if line:
                print(line, flush=True)
            if (
                watch.should_migrate(time.time())
                and requeues < _MAX_REQUEUES
                and self._migrate_off_cordoned()
            ):
                requeues += 1
                watch.reset_progress(time.time())
                continue
            if self._upgrade_due(time.time()) and self._try_upgrade():
                watch.reset_progress(time.time())
                continue
            if self._rebalance_due(time.time()) and self._try_rebalance():
                watch.reset_progress(time.time())
                continue
            time.sleep(2)
        reservation_id, server = self.id, self.server
        try:
            self.release()
        except Exception:  # noqa: BLE001
            pass
        # "(rig <url>)" lets the CI verdict name the rig that is down.
        raise ReserveError(f"reservation {reservation_id} did not activate {reason} (rig {server})")

    def _build_members(self, view: dict) -> None:
        """One handle per unit of an active shaped reservation (see GangMember)."""
        units = view.get("units") or [view.get("unit")]
        eps = view.get("endpoints") or [view.get("endpoint") or {}]
        if len(units) != len(self.shape or []) or len(eps) != len(units):
            raise ReserveError(
                f"shaped reservation {self.id} came back with {len(units)} units / "
                f"{len(eps)} endpoints for {len(self.shape or [])} members (rig {self.server})"
            )
        self.members = [self]
        for i in range(1, len(units)):
            self.members.append(GangMember(self, i, units[i], eps[i] or {}))

    def abort(self, reason: str) -> None:
        """Make a queued acquire() (in another thread) give up within ~2 s: it releases
        its slot and raises ReserveError. No effect once the reservation is active."""
        self._abort_reason = reason
        self._abort.set()

    @property
    def aborted(self) -> bool:
        return self._abort.is_set()

    def _migrate_off_cordoned(self) -> bool:
        """Our host went into maintenance while we were queued (a redeploy drain can
        take hours). If we weren't pinned to it and another host can serve us, move:
        release here, re-reserve there. Returns whether we moved."""
        if self._pinned_server:
            return False
        try:
            others = [b for b in self._pool() if b != self.server]
            if not others or not self._reserve_body:
                return False
            target = self._pick_server(pool=others, allow_cordoned=False, retries=0)
            res = _post(f"{target}/reserve", self._reserve_body)
        except Exception as e:  # noqa: BLE001 (no alternative: keep waiting here)
            print(f"[hitl] host cordoned or hot; no other host to move to ({e})", flush=True)
            return False
        if not res.get("id"):
            return False
        old_server, old_id = self.server, self.id
        try:
            _post(f"{old_server}/reservation/{old_id}/release")
        except Exception:  # noqa: BLE001 (its lease will lapse)
            pass
        self.server, self.id = target, res["id"]
        print(
            f"migrated: {old_server} is cordoned or too hot; re-queued on {target} as {self.id}",
            flush=True,
        )
        return True

    # --- cross-rig work stealing --------------------------------------------
    # The daemons schedule per host, so a waiter queued on a busy rig stays there
    # even after another rig frees up (2026-11-23: 103 queued on rig-2 while 3 of
    # rig-1's C6s sat idle). A queued, unpinned client re-surveys the pool every
    # $HITL_REBALANCE_EVERY s (default 30, jittered; 0 disables) and moves when
    # another host could START it right now (room > 0 after caps and its queue).
    # It never gives up its place blindly: it reserves there first, keeps the old
    # slot until the new one is ACTIVE, and drops the new one if it queues instead
    # (someone else got the unit first).
    #
    # A SHAPED reservation (a mesh gang) moves the same way, but only to a host with
    # room for ALL its members now (2026-12-24: seven 3-board gangs sat 45+ min on
    # one rig with 2 boards free while two other rigs had all 4 C6s idle, because a
    # gang used to be pinned to the rig it first queued on).
    _REBALANCE_PROBE_S = 12.0

    def _rebalance_due(self, now: float) -> bool:
        every = _env_float("HITL_REBALANCE_EVERY", 30.0) or 0.0
        if every <= 0 or self._pinned_server or not self._reserve_body:
            return False
        if self._next_rebalance == 0.0:  # first check one interval after enqueueing
            self._next_rebalance = now + every * random.uniform(0.5, 1.0)
            return False
        if now < self._next_rebalance:
            return False
        self._next_rebalance = now + every * random.uniform(0.8, 1.2)
        return True

    def _try_rebalance(self) -> bool:
        """Move to another host that can start us now. Returns whether we moved."""
        others = [b for b in self._pool() if b != self.server]
        if not others:
            return False
        try:
            slots, _, _ = self._survey(others)
        except Exception:  # noqa: BLE001
            return False
        free = rebalance_targets(slots, len(self.shape or [None]))
        if not free:
            return False
        target = random.choices([s.base for s in free], weights=[s.room for s in free])[0]
        try:
            res = _post(f"{target}/reserve", self._reserve_body)
        except Exception:  # noqa: BLE001
            return False
        new_id = res.get("id")
        if not new_id:
            return False
        state = res.get("state")
        # A gang starts one container per member before it reports active.
        give_up = time.time() + self._REBALANCE_PROBE_S * max(1, len(self.shape or []))
        while state != "active" and time.time() < give_up:
            time.sleep(2)
            try:
                state = _get(f"{target}/reservation/{new_id}").get("state")
            except Exception:  # noqa: BLE001
                break
        if state != "active":
            try:  # lost the race for that unit: keep our original place
                _post(f"{target}/reservation/{new_id}/release")
            except Exception:  # noqa: BLE001 (its lease will lapse)
                pass
            return False
        old_server, old_id = self.server, self.id
        self.server, self.id = target, new_id  # the heartbeat thread follows these
        try:
            _post(f"{old_server}/reservation/{old_id}/release")
        except Exception:  # noqa: BLE001 (its lease will lapse)
            pass
        print(
            f"rebalanced: {old_server} still queued; started on {target} as {self.id}",
            flush=True,
        )
        return True

    # --- a waiting reservation whose class went up ---------------------------
    # A daemon keeps the class a reservation was booked with. The suite books nearly
    # all its boards at the start, so a merge train that became the head later had
    # nothing waiting as merge-queue (#2182). A queued client therefore books again on
    # the same rig when its class goes up, and gives up the old place only if the new
    # one stands and is not later.
    _UPGRADE_RETRY_S = 300.0

    def _upgrade_due(self, now: float) -> bool:
        if not self._reserve_body or now < self._next_upgrade:
            return False
        return higher_class(_priority(), self.priority)

    def _try_upgrade(self) -> bool:
        """Swap our queued place for one in the current, higher class on the same rig.
        Returns whether we swapped. Exactly one of the two places is released, also
        when interrupted half way."""
        self._next_upgrade = time.time() + self._UPGRADE_RETRY_S
        cls, old_cls = _priority(), self.priority
        if not higher_class(cls, old_cls):
            return False  # the class file changed or went stale since the check
        server, old_id = self.server, self.id
        body = {**self._reserve_body, "priority": cls}
        try:
            new_id = _post(f"{server}/reserve", body).get("id")
        except Exception as e:  # noqa: BLE001 (keep waiting in the old place)
            print(f"[hitl] class {cls}: could not book again ({e})", flush=True)
            return False
        if not new_id:
            return False
        loser, why = new_id, "the rig did not answer"
        try:
            new = _get(f"{server}/reservation/{new_id}")
            old = _get(f"{server}/reservation/{old_id}")
            eta, old_eta = new.get("eta_seconds"), old.get("eta_seconds")
            if old.get("state") == "active":
                why = "the old place just started"
            elif new.get("state") not in ("active", "queued"):
                why = f"the new place is {new.get('state')}"
            elif new["state"] == "queued" and None not in (eta, old_eta) and eta > old_eta:
                why = f"it would start later ({_fmt_s(eta)}, not {_fmt_s(old_eta)})"
            else:
                self.id, self.priority, self._reserve_body = new_id, cls, body
                loser = old_id
        except Exception as e:  # noqa: BLE001 (keep the old place)
            why = str(e) or why
        finally:
            try:
                _post(f"{server}/reservation/{loser}/release?outcome=cancelled")
            except Exception:  # noqa: BLE001 (its lease will lapse)
                pass
        if loser == new_id:
            print(f"[hitl] class {cls}: keeping {old_id} as {old_cls}: {why}", flush=True)
            return False
        print(f"[hitl] class {cls} (was {old_cls}): {old_id} is now {new_id}", flush=True)
        return True

    def _start_heartbeat(self) -> None:
        self._hb_stop = threading.Event()

        def beat() -> None:
            while not self._hb_stop.wait(20):
                try:
                    _post(f"{self.server}/reservation/{self.id}/heartbeat")
                    self._beat_ok = time.time()
                except Exception:  # noqa: BLE001
                    pass  # transient; the next tick retries, the reaper is the backstop
                if self._gone_while_held():
                    return

        self._hb_thread = threading.Thread(target=beat, daemon=True)
        self._hb_thread.start()

    def _gone_while_held(self) -> bool:
        """The daemon ended this reservation while the test still holds it. The likely
        cause is a dev hold released for waiting CI (hitl-reserve --dev-hold-limit,
        the pool rigs): CI's runs on main and the periodic runs reserve as dev. A
        released reservation is removed, so the daemon answers 404. Say so as a rig
        loss, which the verdict re-runs and excuses (verdict_core `rig-lost:`); the
        test's next step against the stopped container would otherwise read as a
        failure. Our own release() stops this thread first, and an unreachable daemon
        (restarting; it re-adopts) is not a loss."""
        rid, server = self._held_id, self.server
        if not rid or not server or rid != self.id:
            return False  # still queued (a lost queued slot re-queues itself), or done
        try:
            _get(f"{server}/reservation/{rid}")
            return False
        except urllib.error.HTTPError as e:
            if e.code != 404:
                return False
        except Exception:  # noqa: BLE001 - unreachable: the next tick asks again
            return False
        if self._held_id != rid or self._hb_stop is None or self._hb_stop.is_set():
            return False  # our own release() got there first
        print(
            f"rig-lost: reservation {rid} on {server} was ended by the rig while the test "
            f"held it (class {self.priority}; a dev hold yields to CI that has waited)",
            flush=True,
        )
        return True

    def _start_hold_watchdog(self) -> None:
        """$HITL_HOLD_MAX (s): bound how long this process may HOLD the unit once
        active. CI sets it because the per-test Bazel timeout is raised to cover long
        queue waits — without this a hung test body would now pin a scarce board for
        hours. On expiry we SIGTERM ourselves: the harness's SIGTERM hook turns that
        into SystemExit, so `finally: release()` still fetches the serial log and
        frees the unit (outcome=cancelled)."""
        hold_max = float(os.environ.get("HITL_HOLD_MAX") or 0)
        if hold_max <= 0:
            return

        def fire() -> None:
            print(
                f"[hitl] held the unit for HITL_HOLD_MAX={hold_max:.0f}s; terminating to free it",
                flush=True,
            )
            os.kill(os.getpid(), signal.SIGTERM)

        self._hold_timer = threading.Timer(hold_max, fire)
        self._hold_timer.daemon = True
        self._hold_timer.start()

    def release(self, outcome: str | None = None) -> None:
        # Fetch the DUT serial log BEFORE releasing (the container goes with the lease),
        # and dump its tail right away if we're unwinding from a failure.
        exc = sys.exc_info()[1]
        failing = _exc_is_failure(exc)
        if outcome is None and (_TERMINATING or isinstance(exc, KeyboardInterrupt)):
            outcome = "cancelled"  # the run was killed (test timeout / Ctrl-C), not done
        if self._hold_timer is not None:
            self._hold_timer.cancel()
            self._hold_timer = None
        self._serial_fetch()
        self._park_duts()
        self._tmp_cleanup()
        if failing:
            _dump_serial_logs()
        # A shaped reservation's other members are released with it (one lease);
        # fetch their serial logs / clean their scratch dirs first.
        for m in self.members[1:]:
            try:
                m.release(outcome)
            except Exception as e:  # noqa: BLE001
                print(f"release member {m._unit}: {e}", flush=True)
        self._held_id = None
        if self._hb_stop:
            self._hb_stop.set()
        if self.id and self.server:
            # ?outcome=cancelled is accounted separately in the daemon's capacity
            # metrics; an older daemon ignores the query string.
            q = "?outcome=cancelled" if outcome == "cancelled" else ""
            try:
                _post(f"{self.server}/reservation/{self.id}/release{q}")
                held = getattr(self, "_t_active", None)
                print(
                    "released" + (f" held={time.monotonic() - held:.0f}s" if held else ""),
                    flush=True,
                )
            except Exception as e:  # noqa: BLE001
                print(f"release: {e}", flush=True)
        self.id = None
        if self._keydir:
            shutil.rmtree(self._keydir, ignore_errors=True)
            self._keydir = None

    def __enter__(self) -> "Reservation":
        self.acquire()
        return self

    def __exit__(self, *exc) -> None:
        self.release()

    # --- DUT serial capture (serial_capture) -------------------------------
    def _serial_start(self) -> None:
        if not self.serial_capture or not self.user:
            return
        try:
            p = self.ssh(
                serial_capture.install_cmd(self._serial_dir()), capture=True, timeout=60, _raw=True
            )
            out = ((p.stdout or "") + (p.stderr or "")).strip().splitlines()
            line = out[-1] if out else f"rc={p.returncode}"
            self._serial_on = (
                p.returncode == 0
                and line.startswith("serial-capture: ")
                and not line.endswith((": none", "pyserial"))
            )
            print(f"[serial] {line}", flush=True)
        except Exception as e:  # noqa: BLE001 — capture must never fail the test
            print(f"[serial] capture unavailable: {e}", flush=True)

    # --- release-time DUT park (dut_park) ----------------------------------
    def _park_duts(self) -> None:
        """Leave this reservation's native-USB C6/C3 DUTs in the ROM download loop, and a
        P4's C6 front end in Wi-Fi offline mode, so they drop off the bench AP until the
        next flash, reset or provision (see dut_park). Runs
        after the serial capture has released the port. Never fails the test."""
        if not self.user or not self.id or self._unit_env is None:
            return
        if not dut_park.enabled(os.environ):
            print(f"[park] skipped ({dut_park.ENV_OPT_OUT}=0)", flush=True)
            return
        if dut_park.is_fixture(self._unit_env, self._unit or ""):
            print(f"[park] skipped: {self._unit} is a fixture (left running)", flush=True)
            return
        cmds = []
        indexes = dut_park.park_indexes(self._unit_env, self._unit or "")
        if indexes:
            cmds.append(dut_park.park_cmd(indexes))
        console = dut_park.console_park_indexes(self._unit_env, self._unit or "")
        if console:  # a P4: Wi-Fi offline on its console (dut_park)
            cmds.append(dut_park.console_park_cmd(console))
        for cmd in cmds:
            try:
                p = self.ssh(cmd, capture=True, timeout=dut_park.REMOTE_TIMEOUT, _raw=True)
                lines = dut_park.parse(p.stdout or "") or [f"park: rc={p.returncode}"]
            except Exception as e:  # noqa: BLE001 — the park is hygiene, never the verdict
                lines = [f"park: unavailable: {e}"]
            for line in lines:
                print(f"[{line.split(':', 1)[0]}]{line.split(':', 1)[1]}", flush=True)

    # --- esptool reset selection (esptool_reset) ---------------------------
    def _esptool_setup(self) -> None:
        """Resolve DUT 0's esptool --before from the unit's identity env and, in a
        native-USB Linux reservation container, seed the USB-JTAG esptool config so
        hitl-flash / hitl-monitor / ad-hoc esptool never fall back to sysfs
        auto-detection (wrong in a container whose /dev/ttyACM0 is renamed). Never
        fails the test: on any error the toolbox's own behaviour stands."""
        if not self.user:
            return
        try:
            p = self.ssh(esptool_reset.PROBE_CMD, capture=True, timeout=30, _raw=True)
            system, env = esptool_reset.parse_probe(p.stdout or "")
            self._unit_env = env
            self.esptool_before = esptool_reset.before_mode(env)
            if not esptool_reset.should_seed(env, system):
                print(f"[esptool] --before {self.esptool_before} (no config seeded)", flush=True)
                return
            q = self.ssh(esptool_reset.seed_cmd(), capture=True, timeout=30, _raw=True)
            out = ((q.stdout or "") + (q.stderr or "")).strip().splitlines()
            print(f"[esptool] {out[-1] if out else f'seed rc={q.returncode}'}", flush=True)
        except Exception as e:  # noqa: BLE001 — must never fail the test
            print(f"[esptool] reset selection unavailable: {e}", flush=True)

    # --- the harness's hitl-flash (toolbox) ---------------------------------
    def _toolbox_setup(self) -> None:
        """Ship the harness's hitl-flash (hitl_flash.py, the same source the rig image
        builds its copy from) into the reservation and put it first on PATH for every
        command, so a flash fix applies on every rig as soon as it merges. Never fails
        the test: without it the image's hitl-flash runs, as before."""
        if not self.user or not self.id:
            return
        try:
            rdir = f"{self.tmp}/toolbox"
            p = self.ssh(toolbox.install_cmd(rdir), capture=True, timeout=60, _raw=True)
            out = (p.stdout or "") + (p.stderr or "")
            if p.returncode == 0 and toolbox.installed(out, rdir):
                self._toolbox_dir = rdir
                print("[toolbox] hitl-flash: the harness's copy", flush=True)
            else:
                last = out.strip().splitlines()[-1:] or [f"rc={p.returncode}"]
                print(f"[toolbox] hitl-flash: the image's ({last[0][:120]})", flush=True)
        except Exception as e:  # noqa: BLE001 - must never fail the test
            print(f"[toolbox] hitl-flash: the image's ({e})", flush=True)

    @property
    def unit(self) -> str:
        """The reserved unit's name ("" before acquire)."""
        return self._unit or ""

    # The rig's declared board for a unit (hitl-app.nix dutBoards), mounted into every
    # reservation; read by the same rule as the toolbox's dut_board (container.nix).
    _DUT_BOARD_CMD = (
        'u="${HITL_UNIT:-}"; case "$u" in ""|*[!A-Za-z0-9._-]*) exit 0;; esac; '
        'f="/run/hitl/dut/board-$u"; [ -f "$f" ] && cat "$f"; exit 0'
    )

    def dut_board(self) -> str:
        """The board the rig declares for the reserved unit (e.g. "xiao-c6"), or ""
        when it declares none (the default board). Raises ReserveError when the
        reservation's container can't be asked, so a check that depends on the board
        never silently assumes the default."""
        p = self.ssh(self._DUT_BOARD_CMD, capture=True, timeout=30, _raw=True)
        if p.returncode != 0:
            raise ReserveError(
                f"could not read the declared board for {self.unit}: rc={p.returncode} "
                f"{(p.stderr or '').strip()[-200:]}"
            )
        v = (p.stdout or "").strip()
        if v and not re.fullmatch(r"[a-z0-9-]{1,15}", v):
            raise ReserveError(f"declared board for {self.unit} is malformed: {v[:40]!r}")
        return v

    def _serial_dir(self) -> str:
        """The serial logger's dir: per reservation, since a Mac rig shares /tmp."""
        reservation_tmp_dir(self.id or "")  # validates the id for the shell
        return serial_capture.remote_dir(self.id or "")

    def _serial_fetch(self) -> None:
        if not self._serial_on:
            return
        self._serial_on = False
        try:
            d = self._serial_dir()
            # Dump, then drop the dir: on a Mac rig it would outlive the reservation.
            p = self.ssh(
                serial_capture.fetch_cmd(d) + f"; rm -rf {shlex.quote(d)}",
                capture=True,
                timeout=90,
                _raw=True,
            )
            logs = serial_capture.parse_fetch(p.stdout or "")
        except Exception as e:  # noqa: BLE001
            print(f"[serial] could not fetch the DUT serial log: {e}", flush=True)
            return
        out_dir = (
            os.environ.get("HITL_SERIAL_LOG_DIR")
            or os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
            or tempfile.gettempdir()
        )
        target = os.environ.get("TEST_TARGET") or os.path.basename(sys.argv[0])
        for name, text in logs.items():
            self.serial_logs[name] = text
            label = f"{self._unit} {name} (reservation {self.id})"
            try:
                os.makedirs(out_dir, exist_ok=True)
                path = os.path.join(
                    out_dir,
                    serial_capture.log_filename(target, self._unit or "", self.id or "", name),
                )
                with open(path, "w", encoding="utf-8") as f:
                    f.write(text)
            except OSError as e:
                path = f"(not saved: {e})"
            _SERIAL_LOGS.append([label, text, False])
            print(f"[serial] {label}: {len(text.splitlines())} lines -> {path}", flush=True)

    def serial_tail(self, n: int = serial_capture.TAIL_LINES) -> str:
        """The last `n` lines of every DUT serial log fetched at release()."""
        return "\n".join(serial_capture.format_tail(k, v, n) for k, v in self.serial_logs.items())

    # --- ssh key ---------------------------------------------------------
    def _gen_key(self) -> None:
        self._keydir = tempfile.mkdtemp(prefix="hitl-key-")
        self._keyfile = os.path.join(self._keydir, "id")
        subprocess.run(
            [
                "ssh-keygen",
                "-t",
                "ed25519",
                "-N",
                "",
                "-q",
                "-f",
                self._keyfile,
                "-C",
                "hitl-harness",
            ],
            check=True,
        )

    def _ssh_base(self) -> list[str]:
        return [
            "ssh",
            "-i",
            self._keyfile,
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=/dev/null",
            "-o",
            "LogLevel=ERROR",
            "-p",
            str(self.port),
        ]

    # --- operations ------------------------------------------------------
    def ssh(
        self,
        remote_cmd: list[str] | str,
        capture: bool = False,
        timeout: float | None = None,
        _raw: bool = False,
    ) -> subprocess.CompletedProcess:
        """Run a shell command in the reservation's container. A command that opens
        the DUT's serial port itself (serial_capture.needs_port) runs with the
        background serial capture paused around it."""
        if isinstance(remote_cmd, list):
            remote_cmd = shlex.join(remote_cmd)
        remote_cmd = toolbox.with_path(remote_cmd, getattr(self, "_toolbox_dir", None))
        if not _raw and self._serial_on and serial_capture.needs_port(remote_cmd):
            remote_cmd = serial_capture.wrap_port_cmd(remote_cmd, self._serial_dir())
        argv = self._ssh_base() + [f"{self.user}@{self.host}", "sh", "-c", shlex.quote(remote_cmd)]
        writes_flash = is_flash_write(remote_cmd)
        try:
            with flash_guard(writes_flash, getattr(self, "_unit", None)):
                res = subprocess.run(
                    argv,
                    check=False,
                    timeout=timeout,
                    capture_output=capture,
                    text=capture or None,
                    encoding="utf-8" if capture else None,
                    errors="replace" if capture else None,
                    # Not in our process group: a group-wide SIGTERM (bazel's test timeout, a
                    # cancelled CI job) would kill the ssh, and the flash with it.
                    start_new_session=writes_flash,
                )
        except subprocess.TimeoutExpired as e:
            e.cmd = f"ssh {self.user}@{self.host}"  # not the whole script in the test log
            raise
        if res.returncode == 255:  # ssh itself failed (connection), not the command
            self._raise_if_lost()
        return res

    def _raise_if_lost(self) -> None:
        """Raise RigLost when the daemon no longer holds this reservation as active.
        A daemon that is briefly unreachable (restarting; it re-adopts running
        reservations) is NOT a loss: the caller just sees the ssh error."""
        if not getattr(self, "id", None) or not getattr(self, "server", None):
            return
        try:
            r = _get(f"{self.server}/reservation/{self.id}")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise RigLost(
                    f"rig-lost: reservation {self.id} on {self.server} is gone while the "
                    "test held it (rig restarted or rebooted without re-adopting it)"
                ) from e
            return
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError, ValueError):
            return
        if r.get("state") != "active":
            raise RigLost(
                f"rig-lost: reservation {self.id} on {self.server} is {r.get('state')!r} "
                "while the test held it"
            )

    # Well-known container path of the per-rig "serialize the USB-serial device ops"
    # lock dir. The daemon bind-mounts it (a host-shared dir) into every container
    # ONLY on a rig configured to serialize those ops — a board whose one shared USB
    # bus can't run two DUTs' flash/monitor at once (a Pi 3: all USB ports + the
    # radio dongle hang off a single USB 2.0 hub). Where the mount is absent (a Pi 5,
    # which flashes two DUTs concurrently fine) the lock is a no-op and ops run
    # unserialized. This is the flash-side twin of the BLE provisioning lock
    # (hitl_improv.py's /run/hitl/provision-lock), so each rig can DESCRIBE which
    # device ops it must serialize purely by which lock dirs its daemon mounts.
    SERIALIZE_LOCK_DIR = "/run/hitl/flash-lock"

    def ssh_serialized(
        self,
        remote_cmd: list[str] | str,
        capture: bool = False,
        timeout: float | None = None,
        lock_dir: str | None = None,
    ) -> subprocess.CompletedProcess:
        """Like ssh(), but hold a per-rig flock across the command when this rig is
        configured to serialize USB-serial device ops (see SERIALIZE_LOCK_DIR).

        Wraps the command in a tiny in-container python that flocks lock_dir/lock
        (LOCK_EX) for the command's duration IF lock_dir exists, else runs it
        unwrapped — so two containers on a serialize-configured rig never drive the
        shared USB bus at once (flash vs flash, flash vs monitor/reset), while a
        capable rig without the mount is unaffected. The container has python3 (the
        toolbox) but no flock(1), so the lock is taken in python. The real command is
        passed base64'd to sidestep the double sh -c quoting.
        """
        lock_dir = lock_dir or self.SERIALIZE_LOCK_DIR
        if isinstance(remote_cmd, list):
            remote_cmd = shlex.join(remote_cmd)
        kind = phase_timer.classify_remote(remote_cmd)
        if kind:
            with phase_timer.phase(kind):
                return self._ssh_serialized(remote_cmd, capture, timeout, lock_dir)
        return self._ssh_serialized(remote_cmd, capture, timeout, lock_dir)

    def _ssh_serialized(
        self, remote_cmd: str, capture: bool, timeout: float | None, lock_dir: str
    ) -> subprocess.CompletedProcess:
        # Pause the serial capture INSIDE the base64'd command (ssh() can't see it).
        if self._serial_on and serial_capture.needs_port(remote_cmd):
            remote_cmd = serial_capture.wrap_port_cmd(remote_cmd, self._serial_dir())
        b64 = base64.b64encode(remote_cmd.encode()).decode()
        py = (
            "import base64,fcntl,os,subprocess,sys;"
            f"d={lock_dir!r};"
            "fd=(os.open(d+'/lock',os.O_CREAT|os.O_RDWR,0o666) if os.path.isdir(d) else None);"
            "(fcntl.flock(fd,fcntl.LOCK_EX) if fd is not None else None);"
            "sys.exit(subprocess.call(['sh','-c',base64.b64decode(sys.argv[1]).decode()]))"
        )
        wrapped = f"python3 -c {shlex.quote(py)} {b64}"
        return self.ssh(wrapped, capture=capture, timeout=timeout, _raw=True)

    # --- the DUT's console ------------------------------------------------
    def _recording(self, dut: int, since: int | None = None) -> tuple[int, list[str]]:
        if not self._serial_on:
            raise dut_console.NoAnswer(
                "no serial recording in this reservation to read answers from"
            )
        cmd = dut_console.recording_cmd(self._serial_dir(), dut, since)
        p = self.ssh(cmd, capture=True, timeout=60, _raw=True)
        live, size, lines = dut_console.parse_recording((p.stdout or "") + (p.stderr or ""))
        if not live:
            raise dut_console.NoAnswer("the serial recorder isn't running (paused or stopped)")
        return size, lines

    def console(
        self, line: str, expect: str, timeout: float = 15, dut: int = 0
    ) -> dut_console.Answer:
        """Send `line` to the DUT's console and return the lamp's first line after it that
        matches the regex `expect`; NoAnswer when there is none within `timeout` s.

        Writes only: the recorder keeps reading, holds the port open (so this does not restart
        the board) and its log is where the answer is read. `expect` must be a line the lamp
        prints because of this command, not one it prints anyway. Never sends twice."""
        since, _ = self._recording(dut)
        write = dut_console.write_cmd(line, dut_console.dut_tty(dut))
        # _raw: the port's name must not pause the recorder
        p = self.ssh(dut_console.bounded_cmd(write, 10), capture=True, timeout=60, _raw=True)
        if p.returncode:
            raise dut_console.NoAnswer(
                f"console: {line!r} was not written (rc {p.returncode}): {(p.stderr or '')[-300:]}"
            )
        return dut_console.Answer(self.console_wait(expect, since, timeout, dut, line), since)

    def console_wait(
        self, expect: str, since: int, timeout: float, dut: int = 0, sent: str = ""
    ) -> str:
        """The first recorded line after `since` (Answer.since) matching `expect`, waiting up
        to `timeout` s; NoAnswer, with the last lines, when none comes."""
        end = time.monotonic() + timeout
        while True:
            _, lines = self._recording(dut, since)
            hit = dut_console.first_match(lines, expect)
            if hit is not None:
                return hit
            if time.monotonic() >= end:
                after = f" after {sent!r}" if sent else ""
                raise dut_console.NoAnswer(
                    f"console: no line matching {expect!r}{after} within {timeout:g} s. Last lines:\n"
                    + "\n".join(lines[-20:] or [dut_console.SILENT])
                )
            time.sleep(0.5)

    def run_python(self, source: str, timeout: float) -> str:
        """Run a Python script in the reservation; its output. A failing script raises with
        everything it printed, so its traceback can't get lost."""
        cmd = "python3 - <<'PYEOF'\n" + source.rstrip("\n") + "\nPYEOF"
        p = self.ssh_serialized(cmd, capture=True, timeout=timeout)
        out = (p.stdout or "") + (p.stderr or "")
        if p.returncode:
            raise RuntimeError(f"the script in the reservation failed (rc {p.returncode}):\n{out}")
        return out

    # Well-known container path of the per-rig "AP-exclusive bandwidth" lock dir — the
    # airtime twin of the flash/BLE-adapter locks. Every DUT on a rig shares ONE AP on
    # ONE 2.4 GHz channel with no airtime-fairness lever, so under concurrent multi-DUT
    # load a sibling's throughput starves the channel and breaks cross-DUT isolation.
    # A bandwidth-heavy test holds this flock across ONLY its throughput body, so those
    # bodies take turns on the air while every other phase (setup, idle control, decode)
    # still runs in parallel. The daemon bind-mounts the dir (a host-shared dir) into
    # every reservation container, making the flock a host-wide mutex across the rig's
    # containers; where the mount is absent (a rig not yet redeployed) the lock is a
    # no-op and traffic runs unserialized, exactly as today.
    #
    # Unlike ssh_serialized (which flocks for the duration of ONE remote command), the
    # bench traffic is driven from THIS process over an ssh `-L` tunnel, so the lock has
    # to be held on the rig across a local Python block. ap_lock() does that with a
    # long-lived ssh running a tiny in-container holder that flocks the dir and then
    # blocks until we release it (or its heartbeat lapses).
    AP_LOCK_DIR = "/run/hitl/ap-lock"

    @contextmanager
    def ap_lock(self, reason: str = "", heartbeat: float = 10.0, lock_dir: str | None = None):
        """Hold the per-rig AP-exclusive bandwidth flock across the enclosed block.

        Spawns a long-lived ssh into the reservation container running a holder that
        flocks `lock_dir/ap.lock` (LOCK_EX) — blocking until a sibling releases it —
        and then idles until we tell it to let go. We feed it a heartbeat line every
        `heartbeat`s over the ssh stdin; the holder releases (exits, closing its fd) on
        a clean EOF at context exit OR if it misses ~3 heartbeats. That heartbeat is the
        unconditional guard: if THIS process is killed the heartbeat thread stops with
        it, so the holder times out and flock auto-releases — a crashed/killed test can
        never strand the rig's airtime. Best-effort: no lock dir (rig not yet
        redeployed) ⇒ the holder prints UNSERIALIZED and we run the body unserialized.

        LOCK ORDER: a body holding this lock may still take the BLE-adapter lock (the
        mesh tests' BLE phases do). That can't deadlock with provisioning, because the
        provisioner never waits for the AP lock while holding the adapter lock (it lets
        the adapter go and backs off) — see hitl_improv._provision_locks.
        """
        lock_dir = lock_dir or self.AP_LOCK_DIR
        hb_timeout = max(heartbeat * 3.0, 5.0)  # holder releases if it misses ~3 beats
        py = _ap_holder_script(lock_dir, hb_timeout)
        argv = self._ssh_base() + [
            "-o",
            "ServerAliveInterval=5",
            "-o",
            "ServerAliveCountMax=3",
            f"{self.user}@{self.host}",
            f"python3 -c {shlex.quote(py)}",
        ]
        proc = subprocess.Popen(
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1
        )
        hb_stop = threading.Event()
        hb_thread: threading.Thread | None = None
        try:
            t0 = time.monotonic()
            held = False
            while True:
                line = proc.stdout.readline() if proc.stdout else ""
                if line == "":  # holder exited before a status ⇒ best-effort proceed
                    print(
                        f"[ap-lock] holder exited before acquiring (rc={proc.poll()}); "
                        "proceeding unserialized",
                        flush=True,
                    )
                    break
                tok = line.strip()
                if tok == "UNSERIALIZED":
                    print(
                        "[ap-lock] rig has no AP lock dir (pre-redeploy); "
                        "proceeding unserialized",
                        flush=True,
                    )
                    break
                if tok == "WAIT":
                    print(f"[ap-lock] waiting for rig AP-exclusive lock ({reason})…", flush=True)
                    continue
                if tok == "HELD":
                    held = True
                    print(
                        f"[ap-lock] AP lock held ({reason}; waited "
                        f"{time.monotonic() - t0:.1f}s)",
                        flush=True,
                    )
                    break
                # any other line is holder noise; keep reading for the status token
            if held:

                def _beat() -> None:
                    while not hb_stop.wait(heartbeat):
                        try:
                            proc.stdin.write("beat\n")
                            proc.stdin.flush()
                        except (BrokenPipeError, ValueError, OSError):
                            return  # holder gone; the reaper/EOF path releases it

                hb_thread = threading.Thread(target=_beat, daemon=True)
                hb_thread.start()
            yield
        finally:
            hb_stop.set()
            # Clean release: close stdin ⇒ holder sees EOF ⇒ exits ⇒ flock released.
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:  # noqa: BLE001
                pass
            if hb_thread is not None:
                hb_thread.join(timeout=2)
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()  # backstop; SIGHUP to the holder also frees the flock
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()

    # --- the reservation's private scratch dir --------------------------------
    @property
    def tmp(self) -> str:
        """This reservation's own scratch dir on the rig, made on first use and
        removed at release(). Copy bundles and helper scripts here, never to a fixed
        name in /tmp: on a container rig /tmp is private to the reservation, but a
        darwin (Mac) rig runs every reservation as the same user on the host's one
        /tmp. A fixed name there collides with whatever an earlier holder left
        behind (scp keeps the source's read-only 0555 mode from bazel-out, so the
        next copy over it fails "Permission denied", 2026-12-03 on hitl-rig-mac-2),
        and two units of one Mac flashing at once would swap bundles."""
        if self._tmp is None:
            if not self.id or not self.user:
                raise ReserveError("tmp: no active reservation")
            path = reservation_tmp_dir(self.id)
            p = self.ssh(
                f"rm -rf {shlex.quote(path)} && mkdir -m 700 -p {shlex.quote(path)}",
                capture=True,
                timeout=60,
                _raw=True,
            )
            if p.returncode != 0:
                raise ReserveError(
                    f"could not create {path} on the rig (ssh rc={p.returncode}): "
                    + ((p.stderr or "") + (p.stdout or "")).strip()
                )
            self._tmp = path
        return self._tmp

    def _tmp_cleanup(self) -> None:
        path, self._tmp = self._tmp, None
        self._shipped.clear()
        self._toolbox_dir = None  # it lived in the scratch dir
        if not path:
            return
        try:  # best effort: a container rig drops it anyway, a Mac would keep it
            self.ssh(f"rm -rf {shlex.quote(path)}", capture=True, timeout=30, _raw=True)
        except Exception as e:  # noqa: BLE001 — cleanup must never fail the test
            print(f"[tmp] could not remove {path}: {e}", flush=True)

    def put(self, local: str, name: str | None = None) -> str:
        """Copy one local file into the reservation's scratch dir (`tmp`), as `name`
        (default: its basename), and return its remote path."""
        dest = f"{self.tmp}/{name or os.path.basename(local)}"
        self._scp([local], dest, [dest])
        return dest

    def scp_to(self, locals_: list[str], remote_dir: str | None = None) -> list[str]:
        """Copy files into a rig dir and return their remote paths. `remote_dir`
        defaults to the reservation's scratch dir (`tmp`); pass one only for a dir
        this reservation owns. Never a bare /tmp/ (see `tmp`)."""
        if remote_dir is None:
            remote_dir = self.tmp
        remote_dir = remote_dir.rstrip("/") + "/"
        targets = [remote_dir + os.path.basename(p) for p in locals_]
        self._scp(locals_, remote_dir, targets)
        return targets

    def _scp(self, locals_: list[str], dest: str, targets: list[str]) -> None:
        again = [t for t in targets if t in self._shipped]
        if again:
            # scp gives a new file the source's mode, and a bazel-out bundle is 0555:
            # scp can't reopen our own earlier copy for writing, so remove it first.
            self.ssh(shlex.join(["rm", "-f", *again]), capture=True, timeout=60, _raw=True)
        argv = [
            "scp",
            "-i",
            self._keyfile,
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=/dev/null",
            "-o",
            "LogLevel=ERROR",
            "-P",
            str(self.port),
            *locals_,
            f"{self.user}@{self.host}:{dest}",
        ]
        subprocess.run(argv, check=True)
        self._shipped.update(targets)

    def _rig_status(self) -> dict:
        """GET /status, asked again for up to STATUS_PATIENCE_S. The daemon answers
        nobody while it starts a gang's containers (up to 14 s, 2026-12-28)."""
        end = time.monotonic() + STATUS_PATIENCE_S
        while True:
            left = end - time.monotonic()
            try:
                return _get(f"{self.server}/status", timeout=max(1.0, min(20.0, left)))
            except (OSError, http.client.HTTPException, ValueError) as e:
                if time.monotonic() + 2 >= end:
                    raise ReserveError(
                        f"{self.host or self.server}: GET /status failed for {STATUS_PATIENCE_S:.0f} s: {e}"
                    ) from e
                print(f"[hitl] GET /status failed ({e}); asking again", flush=True)
            time.sleep(2)

    def wifi(self) -> tuple[str, str] | None:
        """The rig's provisioning-network creds as (ssid, psk), or None if it runs
        none. Lets the e2e provision the DUT onto the rig's own AP with no external
        network. From /status if it has both, else from the file in the reservation's
        container (WIFI_FILE). A rig that doesn't answer raises ReserveError: None is
        only for one that answered and has no network."""
        p = self._rig_status().get("provisioning")
        if not p or not p.get("ssid"):
            return None
        if p.get("psk"):
            return (p["ssid"], p["psk"])
        r = self.ssh(f"cat {WIFI_FILE}", capture=True, timeout=60)
        try:
            w = json.loads(r.stdout) if r.returncode == 0 else {}
        except ValueError:
            w = {}
        if not isinstance(w, dict) or not w.get("ssid") or not w.get("psk"):
            # The network is there, so None ("runs none") would mislead.
            raise ReserveError(
                f"{self.host}: the rig serves {p['ssid']} but its container has no usable "
                f"{WIFI_FILE} (exit {r.returncode})"
            )
        return (w["ssid"], w["psk"])

    def wifi_stations(self, dut_ip: str | None = None) -> dict:
        """The rig AP's per-station link stats for THIS reservation's DUT(s).

        The rig hosts the provisioning AP the DUT joins, so the AP sees the DUT's
        real radio link (what a test can't see from inside the DUT): tx/rx bitrate,
        retries, tx_failed, signal, bytes/packets, per station MAC — from the
        daemon's `iw dev <ap> station dump` (GET /reservation/<id>/wifi). E.g. a
        video-latency test reads `rx_bitrate_mbps` (station -> AP) to know the
        fixture's actual uplink rate.

        The daemon only ever reports stations this reservation OWNS: a network DUT's
        address is owned automatically; a USB board's station (a fresh random MAC
        every boot) is owned by CLAIMING the IP it was provisioned to — pass
        `dut_ip` (exclusive among active reservations; idempotent, so passing it on
        every call is fine and re-resolves the DUT's current MAC). Returns the
        report: {reservation, unit, iface, time, stations: [{mac, ip, hostname,
        signal_dbm, signal_avg_dbm, tx_bitrate_mbps, rx_bitrate_mbps, tx_retries,
        tx_failed, ..., raw}], missing: [owned IPs with no station right now]}.
        Raises ReserveError if not reserved, if the rig's daemon predates the
        endpoint / runs no AP (404/501), or if another reservation owns the IP.
        """
        if not self.id or not self.server:
            raise ReserveError("wifi_stations: no active reservation")
        url = f"{self.server}/reservation/{self.id}/wifi"
        if dut_ip:
            return _post(url, {"ip": dut_ip})
        try:
            return _get(url)
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            raise ReserveError(f"{url}: {e.code} {detail}") from e

    def wifi_station(self, dut_ip: str) -> dict | None:
        """The AP's stats for the one station at `dut_ip` (claimed for this
        reservation), or None if it isn't associated right now. See wifi_stations."""
        rep = self.wifi_stations(dut_ip)
        return next((s for s in rep.get("stations") or [] if s.get("ip") == dut_ip), None)

    def assert_reachable(
        self,
        host: str,
        ports: tuple[int, ...] = (80, 81, 443),
        tries: int = 3,
        connect_timeout: int = 2,
    ) -> None:
        """Fail fast if the DUT isn't reachable from the rig before we tunnel to it.

        A board that associated with a *foreign* rig's AP (e.g. two co-located rigs
        sharing a provisioning SSID) provisions fine and reports an IP, but that IP
        lives on the other rig's LAN — every forward through THIS rig then dials into
        the void and the test dies much later with a vague "ws never came up". Probe
        the DUT's TCP ports from the rig's own network so that case fails immediately
        with an actionable message. A DUT on the right AP answers (open) or RSTs
        (closed) instantly, so this only spends real time when the board is genuinely
        unreachable (the connect hangs to the timeout). Any open port proves the DUT
        is on this rig's LAN — we don't require the player socket specifically, so
        this never races the WebSocket server's boot.

        `forward()` prepends the exact port it is about to tunnel to, so a network
        DUT that serves only on a non-default port is probed on that port too: the
        led-mapper-pi's player is wss:8443 and it never listens on 80/81/443, so
        the ESP32-only default set would false-flag it as "unreachable / foreign
        AP" on every subnet. The forwarded port is the one that actually matters —
        if the rig can open it, the tunnel works.
        """
        if host.rstrip(".").lower().endswith(".local"):
            # A network DUT is seeded by its mDNS name and the rig's daemon resolves it
            # host-side before injecting it (the reservation container has no mDNS). A
            # name still ending in .local here means the RIG could not resolve it: its
            # mDNS (avahi) is down, which is rig trouble, not the DUT. hitl-rig-1's avahi
            # failed at boot on 2026-12-15 (stale PID file) and fpga_ws281x reported a
            # "foreign AP" for two days while the board sat on the LAN, resolvable from
            # rig-2.
            raise ReserveError(
                f"rig could not resolve DUT name {host} (the rig's mDNS is down: check "
                f"`systemctl status avahi-daemon` on the rig)"
            )
        ports = tuple(dict.fromkeys(ports))  # de-dup (the forwarded port may be 443)
        portlist = " ".join(str(p) for p in ports)
        # POSIX sh (no `seq`); /dev/tcp is a bash feature, so the connect is bash -c.
        # A darwin session (hitl-rig-mac-2) has no timeout(1): there BSD nc's -G
        # (connect timeout) does the connect. Without the fallback every probe there
        # failed and a joined DUT was reported unreachable.
        probe = (
            "if command -v timeout >/dev/null 2>&1; then "
            f'c() {{ timeout {connect_timeout} bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }}; '
            f'else c() {{ nc -z -G {connect_timeout} "$1" "$2" >/dev/null 2>&1; }}; fi; '
            f"n=0; while [ $n -lt {tries} ]; do for p in {portlist}; do "
            f"c {host} $p && exit 0; done; n=$((n+1)); sleep 2; done; exit 7"
        )
        try:
            proc = self.ssh(
                probe, capture=True, timeout=tries * (len(ports) * connect_timeout + 3) + 30
            )
        except subprocess.TimeoutExpired as e:
            # The probe bounds itself on the rig; only the ssh link can hang this long.
            raise ReserveError(f"could not probe DUT {host} from the rig (ssh hung)") from e
        if proc.returncode == 0:
            return
        if proc.returncode != 7:  # not the probe's verdict: ssh/the rig itself failed
            raise ReserveError(
                f"could not probe DUT {host} from the rig (ssh exited {proc.returncode})"
            )
        raise DutUnreachable(
            f"DUT {host} is unreachable from the rig (no TCP on {portlist} after "
            f"{tries} tries). The board most likely joined a foreign AP — check for a "
            f"duplicate provisioning SSID across rigs (`hitl wifi`) — or never joined "
            f"WiFi. Failing here instead of a later, vaguer WebSocket timeout."
        )

    @contextmanager
    def forward(self, remote_host: str, remote_port: int, local_port: int | None = None):
        """Local-forward a localhost port (`local_port`, else a fresh one) to
        remote_host:remote_port via the rig.

        The tunnel's far end is dialed FROM the reservation's container (the -L
        target is resolved on the ssh server side), so the rig reaches the device;
        this host only needs to reach the rig. Yields the chosen local port.

        Preflight: assert the target is reachable from the rig first (all forwards
        in this harness target a just-provisioned DUT), turning a stray-board
        association into a clear error rather than a downstream socket timeout.
        """
        self.assert_reachable(remote_host, ports=(remote_port, 80, 81, 443))
        if local_port is None:
            local_port = _free_local_port()
        # ExitOnForwardFailure so ssh dies (rather than sitting with no tunnel) if the
        # local bind fails — otherwise the caller would burn its retry budget dialing a
        # port nothing listens on.
        argv = self._ssh_base() + [
            "-N",
            "-o",
            "ExitOnForwardFailure=yes",
            *_loopback_forwards(local_port, f"{remote_host}:{remote_port}"),
            f"{self.user}@{self.host}",
        ]
        proc = subprocess.Popen(argv)
        try:
            if not _wait_listen(local_port, timeout=20) or proc.poll() is not None:
                raise ReserveError(
                    f"tunnel to {remote_host}:{remote_port} via {self.host} did not come up "
                    f"(ssh exited {proc.poll()})"
                )
            print(
                f"tunnel: localhost:{local_port} -> (rig) -> {remote_host}:{remote_port}",
                flush=True,
            )
            yield local_port
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


class GangMember(Reservation):
    """Member i (>= 1) of an active shaped reservation: its own unit, endpoint and
    environment, sharing the parent's lease and ssh key. ssh/scp/tmp/forward work as
    on a Reservation; release() only fetches its serial log and cleans its scratch
    dir (the parent's release ends the lease for every member)."""

    def __init__(self, parent: Reservation, index: int, unit: str, ep: dict) -> None:
        super().__init__(server=parent.server, owner=parent.owner, sku=parent.sku, needs_ap=False)
        self.parent = parent
        # The daemon names member i's environment "<id>-<i>"; use it for the
        # rig-side scratch/serial dirs so members never share one (a Mac rig shares /tmp).
        self.id = f"{parent.id}-{index}"
        self._keydir, self._keyfile = None, parent._keyfile
        self.port, self.user = ep.get("port"), ep.get("user")
        self.host = parent.host or ep.get("host")
        self._unit = unit
        self.endpoint = f"{self.user}@{self.host}:{self.port}"
        self.serial_capture = parent.serial_capture
        self.priority = parent.priority
        self.members = [self]
        self._serial_start()
        self._toolbox_setup()

    def wifi_stations(self, dut_ip: str | None = None) -> dict:
        # The daemon keys AP station ownership by the reservation, which is the
        # parent's (the whole gang is one reservation).
        return self.parent.wifi_stations(dut_ip)

    def _raise_if_lost(self) -> None:
        # The daemon knows the gang by the parent's id only: it answers 404 for
        # "<id>-<i>", so any dropped ssh connection to a member read as rig-lost.
        self.parent._raise_if_lost()

    def acquire(self) -> None:  # pragma: no cover — members come from the parent
        raise ReserveError("a gang member is acquired through its parent reservation")

    def release(self, outcome: str | None = None) -> None:
        if self.id is None:
            return
        self._serial_fetch()
        self._tmp_cleanup()
        self.id = None


def shape_body(
    members: list[str | None], sku: str | None, caps: list[str] | None, colocate: str | None
) -> dict:
    """The reserve-body fields of a shaped request (pure): one member per entry, in
    order (a unit name pins it; None = any unit of `sku` with `caps`), colocated
    within `colocate`. The test target, when known, keys the daemon's hold estimate."""
    out = []
    for u in members:
        if u:
            out.append({"unit": u})
        else:
            m: dict = {}
            if sku:
                m["unit_type"] = sku
            if caps:
                m["require_caps"] = list(caps)
            out.append(m)
    shape: dict = {"members": out}
    if colocate:
        shape["colocation"] = {"within": colocate}
    body: dict = {"shape": shape}
    key = os.environ.get("HITL_ESTIMATE_KEY") or os.environ.get("TEST_TARGET")
    if key:
        body["estimate_key"] = key
    return body


def supports(status: dict, feature: str) -> bool:
    """Whether a daemon's /status lists `feature` ("shape", "quote")."""
    return feature in (status.get("features") or [])


# Quotes this close to the earliest are equally good: pick among them at random, so
# gangs that look at the pool in the same seconds don't all take the single minimum.
NEAR_QUOTE_S = 60.0


def choose_quoted_host(
    quotes: dict[str, float],
    slots: list[HostSlot],
    n: int,
    rng: random.Random,
    near: float = NEAR_QUOTE_S,
) -> str | None:
    """Pick a host for a shaped request from planner quotes (pure).

    `quotes` maps a host that answered POST /quote (feasible) to its planned start
    in seconds from now; `slots` rates every candidate host for one unit (see
    host_slot), so a host without a planner still competes by free room. A host that
    can start the whole request now (quote 0, or room >= n on a non-quoting host
    whose capacity >= n) wins, at random among such; else the earliest quote, at
    random among those within `near` s of it; None when no host quoted (the caller
    falls back to choose_gang_host)."""
    if not quotes:
        return None
    now = [b for b, t in quotes.items() if t <= 0]
    now += [
        s.base
        for s in slots
        if s.base not in quotes and not s.cordoned and s.capacity >= n and s.room >= n
    ]
    if now:
        return rng.choice(sorted(now))
    best = min(quotes.values())
    return rng.choice(sorted(b for b, t in quotes.items() if t <= best + near))


def schedule_backlog(schedule: dict, priority: str, unit_type: str | None) -> float:
    """A lower bound (s) on when a new request of `priority` could start on a host,
    from its GET /schedule (pure): the board-seconds of every QUEUED slot in a class
    at or ahead of ours, on units of `unit_type`, spread over those units.

    POST /quote alone cannot say this: the daemon plans a waiter younger than its
    reserve-after (30 min) as a non-binding ETA that blocks no one, so a rig with
    twenty young gangs queued quotes as if it had none, and a whole CI burst of
    gangs lands on it (2026-12-25 22:02Z: 16 of 16 gangs to one rig, then 9 more
    at 22:23Z, while three rigs had short queues; quote 300 s for 10 gangs queued
    ahead in the engine itself). The daemon still lists those waiters, with their
    units and estimates, in /schedule."""
    try:
        rank = PRIORITY_CLASSES.index(priority)
    except ValueError:
        rank = len(PRIORITY_CLASSES) - 1
    ahead_classes = set(PRIORITY_CLASSES[: rank + 1])
    types = {u.get("name"): u.get("type") for u in schedule.get("units") or []}
    pool = [n for n, t in types.items() if unit_type is None or t == unit_type]
    if not pool:
        return 0.0
    board_s = 0.0
    for sl in schedule.get("slots") or []:
        if sl.get("running") or sl.get("priority") not in ahead_classes:
            continue
        units = [u for u in sl.get("units") or [] if u in pool]
        if not units and not sl.get("units"):
            # Not placeable in the plan at all: count its members from the shape.
            shape = sl.get("shape") or ""
            if unit_type is None or unit_type in shape:
                units = [None] * sum(int(n) for n in re.findall(r"(\d+)x\[", shape))
        board_s += len(units) * float(sl.get("estimate_seconds") or 0)
    return board_s / len(pool)


def queued_backlog(base: str, priority: str, unit_type: str | None, timeout: float = 5.0) -> float:
    """schedule_backlog of `base`'s GET /schedule; 0 when it has none or doesn't answer."""
    try:
        return schedule_backlog(_get(base + "/schedule", timeout=timeout), priority, unit_type)
    except Exception:  # noqa: BLE001 (planner off = 404, or unreachable: quote alone)
        return 0.0


def quote(base: str, body: dict, timeout: float = 10.0) -> float | None:
    """POST /quote: the planned start (s from now) for `body`, or None when the
    daemon has no planner (404), finds it infeasible, or doesn't answer."""
    try:
        q = _post(base + "/quote", body, timeout=timeout)
    except Exception:  # noqa: BLE001 (404 = planner off; anything else: no quote)
        return None
    if not q.get("feasible") or q.get("start_seconds") is None:
        return None
    return float(q["start_seconds"])


# Set once SIGTERM arrives (a Bazel test timeout, a cancelled CI job, or the
# HITL_HOLD_MAX watchdog): release() then reports outcome=cancelled.
_TERMINATING = False

# --- a stop never cuts a flash off -------------------------------------------------
# A P4's bundle flash erases the whole chip, then writes the bootloader, the partition
# table and app0 only (app1 stays blank). Stopped part way, the board is left with no
# bootable app, rebooting forever (#1925 p4-c, 12-28 13:29Z: a SIGTERM 32 s into the
# flash). So a SIGTERM that arrives while a flash runs waits for it to finish, up to
# FLASH_STOP_LIMIT_S, and only then stops the test. Past the limit it stops anyway and
# says the board needs flashing (FLASH_NEEDED_MARK), so the next holder knows.
FLASH_STOP_LIMIT_S = float(os.environ.get("HITL_FLASH_STOP_LIMIT_S", "420"))
FLASH_NEEDED_MARK = "[flash] NEEDS-FLASHING"
_FLASH_WRITE = re.compile(
    r"(?:^|[\s'\"(;])hitl-flash\b"
    r"|(?:^|[\s'\"(;/])esptool(?:\.py|5)?\b[^;|&]*\b(?:write[-_]flash|erase[-_]flash|erase[-_]region)\b"
)
_FLASHING: list[str] = []  # the unit of each flash running now
_TERM_AT: float | None = None  # when a SIGTERM arrived during a flash
_FLASH_TIMER: threading.Timer | None = None


def is_flash_write(cmd: str) -> bool:
    """A rig command that erases or writes a DUT's flash (a stop must not cut it off)."""
    return bool(_FLASH_WRITE.search(cmd))


def _flash_stop_expired() -> None:
    # Re-deliver the stop: the handler sees the limit passed and ends the test.
    os.kill(os.getpid(), signal.SIGTERM)


def _term_during_flash() -> bool:
    """For the SIGTERM handler: True = deferred (a flash runs, inside the limit)."""
    global _TERM_AT, _FLASH_TIMER
    if not _FLASHING:
        return False
    now = time.monotonic()
    if _TERM_AT is None:
        _TERM_AT = now
        print(
            f"[flash] SIGTERM during a flash of {', '.join(_FLASHING)}: finishing it first"
            f" (up to {FLASH_STOP_LIMIT_S:g} s), then stopping",
            flush=True,
        )
        _FLASH_TIMER = threading.Timer(FLASH_STOP_LIMIT_S, _flash_stop_expired)
        _FLASH_TIMER.daemon = True
        _FLASH_TIMER.start()
        return True
    if now - _TERM_AT < FLASH_STOP_LIMIT_S:
        return True  # a repeated stop inside the limit changes nothing
    print(
        f"{FLASH_NEEDED_MARK} {', '.join(_FLASHING)}: the flash was still running"
        f" {FLASH_STOP_LIMIT_S:g} s after the stop; it was cut off and the board may not boot",
        flush=True,
    )
    return False


@contextmanager
def flash_guard(active: bool = True, unit: str | None = None):
    """Around a command that writes a DUT's flash: a SIGTERM inside it is deferred until
    it ends (see FLASH_STOP_LIMIT_S), then stops the test as SystemExit(143)."""
    global _TERM_AT, _FLASH_TIMER
    if not active:
        yield
        return
    _FLASHING.append(unit or "the DUT")
    try:
        yield
    finally:
        _FLASHING.pop()
        if not _FLASHING and _TERM_AT is not None:
            if _FLASH_TIMER is not None:
                _FLASH_TIMER.cancel()
                _FLASH_TIMER = None
            _TERM_AT = None
            print("[flash] the flash finished; stopping now (SIGTERM during the flash)", flush=True)
            global _TERMINATING
            _TERMINATING = True
            raise SystemExit(128 + signal.SIGTERM)


# --- failure hooks: print the DUT serial tail when the test is failing ------------
# [label, text, dumped] for every log fetched in this process.
_SERIAL_LOGS: list[list] = []
_HOOKS_INSTALLED = False


def _exc_is_failure(exc: BaseException | None) -> bool:
    if exc is None:
        return False
    if isinstance(exc, SystemExit):
        return exc.code not in (0, None)
    return True


def _dump_serial_logs() -> None:
    for entry in _SERIAL_LOGS:
        label, text, dumped = entry
        if not dumped:
            entry[2] = True
            print(serial_capture.format_tail(label, text), flush=True)


def _install_failure_hooks() -> None:
    """Make "failing" visible to the serial dump however a test fails: a non-zero
    sys.exit(), an uncaught exception, or bazel's SIGTERM on a test timeout (turned
    into SystemExit so `finally: res.release()` still fetches the log). Idempotent.

    Installed at IMPORT, not at acquire(): `sys.exit(main())` looks up `sys.exit`
    BEFORE calling main(), so patching it from inside main() is too late. With no
    captured logs the hooks are no-ops."""
    global _HOOKS_INSTALLED
    if _HOOKS_INSTALLED:
        return
    _HOOKS_INSTALLED = True
    orig_exit, orig_hook = sys.exit, sys.excepthook

    def _exit(code=0):
        if code not in (0, None):
            _dump_serial_logs()
        orig_exit(code)

    def _hook(tp, val, tb):
        orig_hook(tp, val, tb)
        _dump_serial_logs()

    sys.exit, sys.excepthook = _exit, _hook
    if threading.current_thread() is threading.main_thread():
        try:
            if signal.getsignal(signal.SIGTERM) in (signal.SIG_DFL, None):

                def _term(signum, _frame):
                    global _TERMINATING
                    if _term_during_flash():
                        return
                    _TERMINATING = True
                    print("[serial] SIGTERM (test timeout?) — releasing", flush=True)
                    raise SystemExit(128 + signum)

                signal.signal(signal.SIGTERM, _term)
        except (ValueError, OSError):
            pass


def _ap_holder_script(lock_dir: str, hb_timeout: float) -> str:
    """The in-container AP-lock holder that Reservation.ap_lock runs over ssh.

    No lock dir ⇒ print UNSERIALIZED and exit (best-effort: a rig not yet redeployed
    runs unserialized). Otherwise flock `lock_dir/ap.lock` (LOCK_EX) — announcing WAIT
    before the blocking acquire so the caller knows the link is up, HELD once acquired
    — then hold until stdin EOF (clean release at context exit) OR a heartbeat gap of
    `hb_timeout`s (the caller died and its heartbeat thread stopped). The fd closes on
    exit either way, so flock auto-releases and a crashed/killed test can't strand the
    rig's airtime. Kept as a builder so it can be unit-tested offline (the container
    has python3 but no flock(1), so the lock has to be taken in python)."""
    return (
        "import fcntl,os,select,sys\n"
        f"d = {lock_dir!r}\n"
        f"hb = {hb_timeout!r}\n"
        "if not os.path.isdir(d):\n"
        "    sys.stdout.write('UNSERIALIZED\\n'); sys.stdout.flush(); sys.exit(0)\n"
        "fd = os.open(d + '/ap.lock', os.O_CREAT | os.O_RDWR, 0o666)\n"
        "sys.stdout.write('WAIT\\n'); sys.stdout.flush()\n"
        "fcntl.flock(fd, fcntl.LOCK_EX)\n"
        "sys.stdout.write('HELD\\n'); sys.stdout.flush()\n"
        "while True:\n"
        "    r, _, _ = select.select([sys.stdin], [], [], hb)\n"
        "    if not r or not sys.stdin.readline():\n"
        "        break\n"  # heartbeat gap (caller gone) or EOF (clean release)
    )


def _have_ipv6_loopback() -> bool:
    try:
        with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as s:
            s.bind(("::1", 0))
        return True
    except OSError:
        return False


def _free_local_port() -> int:
    """A port free on every loopback address. "localhost" resolves to ::1 first: a port
    free on 127.0.0.1 alone can be another program's on ::1, and the test then talks to
    that program (a Bazel server answered a device's wss with WRONG_VERSION_NUMBER)."""
    v6 = _have_ipv6_loopback()
    for _ in range(50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
            if not v6:
                return port
            with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as s6:
                try:
                    s6.bind(("::1", port))
                except OSError:
                    continue
            return port
    raise ReserveError("no local port is free on both 127.0.0.1 and ::1")


def _loopback_forwards(local_port: int, target: str) -> list[str]:
    """ssh -L options for local_port on each loopback address by itself. For a plain
    `-L port:...` ssh is content with one of the two, even with ExitOnForwardFailure;
    named one by one, a taken address ends ssh and the tunnel fails with an error."""
    addrs = ["127.0.0.1"] + (["[::1]"] if _have_ipv6_loopback() else [])
    return [a for addr in addrs for a in ("-L", f"{addr}:{local_port}:{target}")]


def _wait_port(host: str, port: int, timeout: float) -> bool:
    """Block until host:port accepts a TCP connection, or timeout. Returns success."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(1.0)
            try:
                if s.connect_ex((host, port)) == 0:
                    return True
            except OSError:
                pass
        time.sleep(0.3)
    return False


def _wait_listen(port: int, timeout: float) -> bool:
    return _wait_port("127.0.0.1", port, timeout)


def queue_status(pool: list[str] | None = None) -> list[dict]:
    """Every pool host's cheap queue overview (GET /queue on a priority-aware
    daemon): depth per class, per unit type the ETA a new reservation of each class
    would face and the dev back-off hint. A host that can't answer appears as
    {"url": ..., "error": ...}. See AGENTS.md "Queue etiquette"."""
    out = []
    for base in pool if pool is not None else _pool():
        try:
            q = _get(base + "/queue", timeout=5)
            q["url"] = base
            out.append(q)
        except Exception as e:  # noqa: BLE001
            out.append({"url": base, "error": str(e)})
    return out


def fleet_health(pool: list[str] | None = None) -> list[dict]:
    """Every pool host's unit health (GET /health): its suspended units with why and
    since when, its provisioning AP when that is down ("ap_down": the AP's health
    plus the units that need it), and the recent state changes. A host that can't
    answer, or predates health checks, appears as {"url": ..., "error": ...}."""
    if pool is None:  # the CI pool plus the phone daemons ($HITL_EXTRA_SERVERS)
        pool = _pool(_split_hosts(os.environ.get("HITL_EXTRA_SERVERS")))
    out = []
    for base in pool:
        try:
            h = _get(base + "/health", timeout=5)
            st = _get(base + "/status", timeout=5)
            h["url"] = base
            h["suspended"] = [
                {"unit": u.get("name"), "type": u.get("type"), **(u.get("health") or {})}
                for u in st.get("units") or []
                if unit_health(u) == "suspended"
            ]
            ap = ap_down(st)
            if ap is not None:
                h["ap_down"] = {
                    **ap,
                    "units": [
                        u.get("name")
                        for u in st.get("units") or []
                        if AP_CAPABILITY in (u.get("capabilities") or [])
                    ],
                }
            out.append(h)
        except Exception as e:  # noqa: BLE001
            out.append({"url": base, "error": str(e)})
    return out


def _print_queue(summaries: list[dict]) -> None:
    for q in summaries:
        if "error" in q:
            print(f"{q['url']}  UNAVAILABLE ({q['error']})")
            continue
        maint = "  CORDONED" if q.get("cordoned") else ""
        print(f"{q['url']}  queued={q.get('queue_length', 0)}{maint}")
        for c in q.get("classes") or []:
            print(
                f"  class {c['class']:<12} queued={c['queued']:<3} "
                f"oldest={_fmt_s(c.get('oldest_wait_seconds', 0))}"
            )
        for t in q.get("types") or []:
            etas = " ".join(
                f"{k}~{_fmt_s(v)}" for k, v in sorted((t.get("eta_new_seconds") or {}).items())
            )
            ra = t.get("retry_after_seconds") or 0
            hint = "dev: go ahead" if not ra else f"dev: back off {_fmt_s(ra)}"
            print(
                f"  type  {t['type']:<14} units={t['units']} free={t['free']} "
                f"queued={t['queued']} eta-new[{etas}]  {hint}"
            )


_install_failure_hooks()

# HITL_BACKEND=pyrite: every `from hitl_client import Reservation` gets the simulator-backed one
# (pi/hitl/sim/README.md).
if os.environ.get("HITL_BACKEND") == "pyrite":
    from pyrite_backend import PyriteReservation as Reservation  # noqa: E402,F811

if __name__ == "__main__":
    # `python3 hitl_client.py queue [--json]`: the cheap pre-reserve check.
    if len(sys.argv) >= 2 and sys.argv[1] == "queue":
        res = queue_status()
        if "--json" in sys.argv[2:]:
            print(json.dumps(res, indent=2))
        else:
            _print_queue(res)
    elif len(sys.argv) >= 2 and sys.argv[1] == "health":
        # `python3 hitl_client.py health [--json]`: every rig's suspended units.
        res = fleet_health()
        if "--json" in sys.argv[2:]:
            print(json.dumps(res, indent=2))
        else:
            for h in res:
                if "error" in h:
                    print(f"{h['url']}  UNAVAILABLE ({h['error']})")
                    continue
                print(f"{h['url']}  suspended={len(h['suspended'])}")
                if h.get("ap_down"):
                    ap = h["ap_down"]
                    print(
                        f"  AP {ap.get('component')} DOWN: {ap.get('reason')} since {ap.get('since')}"
                        f" (rig-down for {', '.join(ap.get('units') or [])})"
                    )
                for u in h["suspended"]:
                    print(
                        f"  {u['unit']} ({u.get('component')}): {u.get('reason')} since {u.get('since')}"
                    )
    else:
        print("usage: hitl_client.py queue|health [--json]", file=sys.stderr)
        sys.exit(2)
