"""mesh_group_broker: a CI job's mesh tests share a few held 3-C6 groups (job 2, step 1).

The broker's decisions run on a logical clock with its slow actions (book, reset, release)
run inline, against fake groups; the lost-answer case books through the real
Reservation against the fake rig socket of test_reserve_timeout; the acquire_gang switch
and the hand-back run through a real broker on a unix socket. No rig, no network."""

import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import types
from contextlib import ExitStack

import hitl_client
import mesh_gang
import mesh_group_broker as mgb
import pytest
from hitl_client import HostSlot, ReserveError
from test_reserve_timeout import NEVER, FakeRig

pytestmark = [pytest.mark.requirements("PR-36"), pytest.mark.usefixtures("clean_hitl_env")]


# --- fakes ----------------------------------------------------------------------------
class Member:
    def __init__(self, unit, port):
        self._unit, self.host, self.port, self.user = unit, "rig-host", port, "hitl"


class FakeGroup:
    """Stands in for a booked shaped Reservation of 3 boards."""

    made = 0

    def __init__(self, base, keyfile):
        FakeGroup.made += 1
        self.id = f"r{FakeGroup.made}"
        self.server, self.owner, self.priority, self.sku = base, "ci", "pr-ci", "esp32c6"
        self._keyfile = keyfile
        self.members = [Member(f"{base}-c6-{i}", 2200 + i) for i in range(3)]
        self.released = []
        self._hb_thread = None  # lease_alive: no thread = alive


class Rigs:
    """The pool as the broker's `book` sees it: the first rig not excluded."""

    def __init__(self, names, keyfile):
        self.names, self.keyfile = list(names), keyfile
        self.calls = []  # the exclude set of each booking
        self.fail = None

    def book(self, exclude):
        self.calls.append(set(exclude))
        if self.fail:
            raise self.fail
        for n in self.names:
            if n not in exclude:
                return FakeGroup(n, self.keyfile)
        raise ReserveError("no rig can run a shaped group of 3")


class Resets:
    """reset(res, kind, log): the verdict per call comes from `plan` (default clean)."""

    def __init__(self):
        self.calls = []  # (reservation id, kind)
        self.plan = {}  # (res id, kind) -> [verdicts...]

    def __call__(self, res, kind, log):
        self.calls.append((res.id, kind))
        seq = self.plan.get((res.id, kind))
        return seq.pop(0) if seq else True


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def keyfile(tmp_path):
    p = tmp_path / "id"
    p.write_text("-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n-----END OPENSSH PRIVATE KEY-----\n")
    return str(p)


@pytest.fixture
def env(keyfile):
    """A broker on a logical clock with inline actions, its fake pool and resets."""
    ns = types.SimpleNamespace()
    ns.clock, ns.rigs, ns.resets, ns.logs = (
        Clock(),
        Rigs(["A", "B", "C", "D"], keyfile),
        Resets(),
        [],
    )
    ns.released = []

    def release(res, outcome):
        res.released.append(outcome)
        ns.released.append((res.server, res.id, outcome))

    def make(k=2, **kw):
        ns.b = mgb.Broker(
            k,
            book=ns.rigs.book,
            reset=ns.resets,
            release=release,
            clock=ns.clock,
            spawn=lambda fn: fn(),
            log=ns.logs.append,
            **kw,
        )
        return ns.b

    ns.make = make
    return ns


def granted(reqs):
    return [r for r in reqs if r.group is not None]


# --- booking: k groups, distinct rigs -------------------------------------------------
def test_k_groups_land_on_distinct_rigs(env):
    b = env.make(k=3)
    reqs = [b.request(3, f"//t:{i}") for i in range(5)]
    assert len(b.groups) == 3
    assert sorted(g.base for g in b.groups) == ["A", "B", "C"]
    # Each booking excluded the rigs already holding a group.
    assert env.rigs.calls == [set(), {"A"}, {"A", "B"}]
    assert len(granted(reqs)) == 3 and len(b.queue) == 2


def test_k_is_capped_and_one_request_books_one_group(env):
    b = env.make(k=10)
    assert b.k == mgb.MAX_GROUPS
    b.request(2, "//t:a")
    assert len(b.groups) == 1  # a group only for a waiting request


def test_pick_rig_skips_held_rigs_and_daemons_without_shapes():
    slots = [HostSlot(b, 3, 0, 4, False) for b in ("A", "B", "C")]
    feats = {"A": ["shape"], "B": ["shape"], "C": []}
    picks = {mgb.pick_rig(slots, feats, {"A"}) for _ in range(20)}
    assert picks == {"B"}
    assert mgb.pick_rig(slots, feats, {"A", "B"}) is None


# --- queue order ----------------------------------------------------------------------
def test_queue_longest_expected_first_then_fifo_and_retries_last(env):
    b = env.make(k=1, expect={"//t:short": 100.0, "//t:long": 900.0, "//t:x": 50.0})
    first = b.request(3, "//t:x")
    assert first.group is not None
    a = b.request(3, "//t:short")
    u = b.request(3, "//t:unknown")
    long_ = b.request(3, "//t:long")
    g = first.group
    holders = [g.holder]
    b.hand_back(g, "ok")
    holders.append(g.holder)
    b.hand_back(g, "ok")
    holders.append(g.holder)
    assert holders == ["//t:x", "//t:long", "//t:short"]
    assert long_.group is g and a.group is g and u.group is None
    # A retry of //t:long (it asked before) queues behind the unknown one.
    retry = b.request(3, "//t:long")
    assert retry.retry and retry.expected_s is None
    b.hand_back(g, "ok")
    assert u.group is g and retry.group is None
    b.hand_back(g, "failed")
    assert retry.group is g and g.turns == 5


# --- hand-over: reset + read-back ------------------------------------------------------
def test_group_goes_to_the_next_test_only_after_a_clean_reset(env):
    b = env.make(k=1)
    deferred = []
    b.spawn = deferred.append  # hold the actions to look between them
    one = b.request(3, "//t:one")
    deferred.pop(0)()  # the booking
    assert one.group is not None
    two = b.request(3, "//t:two")
    b.hand_back(one.group, "ok")
    assert two.group is None and one.group.state == "resetting"
    assert env.resets.calls == []  # queued, not run yet: nobody gets the group
    deferred.pop(0)()  # the reset runs and reads back clean
    assert env.resets.calls == [(one.group.res.id, "light")]
    assert two.group is one.group and two.group.turns == 2


@pytest.mark.parametrize("outcome", ["crashed", "cancelled", "dut-dead"])
def test_a_crashed_test_gets_a_full_reset(env, outcome):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    two = b.request(3, "//t:two")
    b.hand_back(one.group, outcome)
    assert env.resets.calls == [(one.group.res.id, "full")]
    assert two.group is one.group


def test_board_check_force_crash_goes_once_to_its_target_and_handovers_are_timed(env):
    b = env.make(k=1, force_crash={"//t:two": 60.0})
    one = b.request(3, "//t:one")
    assert "crash_after_s" not in b.grant(one)
    two = b.request(3, "//t:two")
    env.clock.now += 5
    b.hand_back(one.group, "ok")
    assert b.grant(two)["crash_after_s"] == 60.0
    assert "crash_after_s" not in b.grant(two)  # once only: a retry runs normally
    env.clock.now += 7
    b.hand_back(two.group, "crashed")
    assert [(h["outcome"], h["reset"], h["clean"]) for h in b.handovers] == [
        ("ok", "light", True),
        ("crashed", "full", True),
    ]
    assert b.status()["handovers"] == b.handovers


def test_a_failed_read_back_escalates_to_a_full_reset(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    rid = one.group.res.id
    env.resets.plan[(rid, "light")] = [False]
    two = b.request(3, "//t:two")
    b.hand_back(one.group, "ok")
    assert env.resets.calls == [(rid, "light"), (rid, "full")]
    assert two.group is one.group  # the full reset read back clean


def test_a_failed_full_reset_releases_and_rebooks(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    old = one.group
    env.resets.plan[(old.res.id, "light")] = [False]
    env.resets.plan[(old.res.id, "full")] = [False]
    two = b.request(3, "//t:two")
    b.hand_back(old, "ok")
    assert old.res.released == ["cancelled"] and old not in b.groups
    assert two.group is not None and two.group is not old  # a new booking
    assert two.group.res.id != old.res.id


def test_the_test_vanishing_counts_as_a_crash(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    b.cancel(one)  # its connection ended without a hand-back
    assert env.resets.calls == [(one.group.res.id, "full")]


# --- releases -------------------------------------------------------------------------
def test_release_when_no_expected_or_queued_test_is_left(env):
    b = env.make(k=2, expect={"//t:a": None, "//t:b": None, "//t:c": None})
    a, bb = b.request(3, "//t:a"), b.request(3, "//t:b")
    assert len(b.groups) == 2
    env.clock.now += 100
    b.hand_back(a.group, "ok")
    b.step()
    assert len(b.groups) == 2  # //t:c has not asked yet: keep one free group for it
    c = b.request(3, "//t:c")
    assert c.group is a.group
    b.hand_back(bb.group, "ok")
    env.clock.now += mgb.IDLE_RELEASE_S - 1
    b.step()
    assert len(b.groups) == 2  # the grace for a retry
    env.clock.now += 2
    b.step()
    assert [g.gid for g in b.groups] == [c.group.gid]  # the busy one stays
    b.hand_back(c.group, "ok")
    env.clock.now += mgb.IDLE_RELEASE_S
    b.step()
    assert b.groups == [] and len(env.released) == 2


def test_the_last_expected_test_hands_back_without_a_reset(env):
    # Board run 2027-01-02: a reset after the last test raced the broker's stop.
    b = env.make(k=1, expect={"//t:a": None})
    a = b.request(3, "//t:a")
    env.clock.now += 100
    b.hand_back(a.group, "ok")
    b.step()
    assert env.resets.calls == [] and len(b.groups) == 1  # the retry grace
    env.clock.now += mgb.IDLE_RELEASE_S
    b.step()
    assert b.groups == [] and env.resets.calls == []
    assert len(env.released) == 1


def test_a_retry_in_the_grace_gets_the_reset_first(env):
    b = env.make(k=1, expect={"//t:a": None})
    a = b.request(3, "//t:a")
    b.hand_back(a.group, "crashed")
    b.step()
    again = b.request(3, "//t:a")
    assert env.resets.calls == [(a.group.res.id, "full")]
    assert again.group is a.group


def test_stop_releases_everything_and_declines_the_queue(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    two = b.request(3, "//t:two")
    b.stop()
    assert b.groups == [] and one.group.res.released == ["cancelled"]
    assert two.declined and two.event.is_set()
    late = b.request(3, "//t:late")
    assert late.declined


def test_no_group_to_be_had_declines_so_tests_book_as_today(env):
    b = env.make(k=1)
    env.rigs.fail = ReserveError("no rig can run a shaped group of 3")
    r = b.request(3, "//t:one")
    assert r.event.is_set() and "no group" in r.declined


# --- leases ---------------------------------------------------------------------------
def test_rebook_after_the_hold_limit(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    old = one.group
    env.clock.now += mgb.REBOOK_S + 1
    two = b.request(3, "//t:two")
    b.hand_back(old, "ok")  # free again, but held past REBOOK_S
    assert old.res.released == [None] and old not in b.groups
    assert two.group is not None and two.group is not old


def test_no_test_starts_that_would_hold_a_group_past_today_s_longest(env):
    b = env.make(k=1, expect={"//t:long": 3000.0})
    one = b.request(3, "//t:one")
    old = one.group
    env.clock.now += 1000  # 1000 s + 3000 s > 3600 s
    two = b.request(3, "//t:long")
    b.hand_back(old, "ok")
    assert old not in b.groups and two.group is not None and two.group is not old


def test_a_group_whose_lease_ended_is_dropped_and_rebooked(env):
    b = env.make(k=1)
    one = b.request(3, "//t:one")
    old = one.group
    b.hand_back(old, "ok")
    dead = threading.Thread(target=lambda: None)
    dead.start()
    dead.join()
    old.res._hb_thread = dead  # the heartbeat thread ended: the rig ended the lease
    two = b.request(3, "//t:two")
    assert old not in b.groups and old.res.released == ["cancelled"]
    assert two.group is not None and two.group is not old


def test_the_lease_heartbeat_beats_while_held(monkeypatch):
    """A group's lease is a Reservation whose heartbeat thread beats while the broker holds
    it, test after test, and stops only at release."""
    beats = []
    monkeypatch.setattr(
        hitl_client, "_post", lambda url, body=None, timeout=15.0: beats.append(url)
    )
    monkeypatch.setattr(hitl_client.Reservation, "_gone_while_held", lambda self: False)

    class Ticks:
        """threading.Event for the beat loop: wait() returns at once (a logical 20 s)."""

        def __init__(self):
            self.n, self.flag = 0, False
            self.turned, self.go = threading.Event(), threading.Event()

        def wait(self, timeout=None):
            self.n += 1
            if self.n == 5:  # five beats in: let the test look, then go on
                self.turned.set()
                self.go.wait(10)
            return self.flag

        def set(self):
            self.flag = True

        def is_set(self):
            return self.flag

    ticks = Ticks()
    fake_threading = types.SimpleNamespace(Event=lambda: ticks, Thread=threading.Thread)
    monkeypatch.setattr(hitl_client, "threading", fake_threading)
    r = hitl_client.Reservation(server="http://rig-a:8087")
    r.id = "r-9"
    r._start_heartbeat()
    assert ticks.turned.wait(10)
    assert mgb.lease_alive(r) and len(beats) == 4
    ticks.set()  # release() stops the thread
    ticks.go.set()
    r._hb_thread.join(10)
    assert not mgb.lease_alive(r)
    assert beats and set(beats) == {"http://rig-a:8087/reservation/r-9/heartbeat"}


# --- #2509: a lost answer is not retried ----------------------------------------------
def test_no_rebook_after_a_lost_reserve_answer(monkeypatch, tmp_path):
    rig = FakeRig(delay=NEVER)
    monkeypatch.setattr(hitl_client, "_create_connection", rig.create_connection)
    monkeypatch.setattr(hitl_client.time, "sleep", lambda s: None)

    def gen_key(self):
        self._keydir = str(tmp_path)
        self._keyfile = str(tmp_path / "id")
        (tmp_path / "id.pub").write_text("ssh-ed25519 AAAA test")

    monkeypatch.setattr(hitl_client.Reservation, "_gen_key", gen_key)
    monkeypatch.setattr(hitl_client.Reservation, "_pick_server", lambda self: self.server)
    slots = [HostSlot("http://hitl-rig-5:8087", 3, 0, 3, False)]
    probe = types.SimpleNamespace(features={"http://hitl-rig-5:8087": ["shape"]})
    monkeypatch.setattr(mgb, "_survey", lambda ex: (probe, slots, [], []))
    clock, logs = Clock(), []
    b = mgb.Broker(1, clock=clock, spawn=lambda fn: fn(), log=logs.append)
    r = b.request(3, "//t:one")
    assert rig.bookings == 1  # one POST, no second one
    assert b.cooldown["http://hitl-rig-5:8087"] == clock.now + mgb.LOST_ANSWER_COOLDOWN_S
    # With its only rig cooling down, the request is declined (the test books as today).
    assert r.declined and "no group" in r.declined
    b.request(3, "//t:two")
    b.step()
    assert rig.bookings == 1
    assert any("not retried" in m for m in logs)


# --- reset verdicts: only offsets, sizes, verdicts are logged ---------------------------
class ResetMember:
    def __init__(self, unit, rc, out):
        self._unit, self.rc, self.out, self.cmds = unit, rc, out, []

    def ssh_serialized(self, cmd, capture=False, timeout=None):
        self.cmds.append((cmd, timeout))
        return subprocess.CompletedProcess(cmd, self.rc, self.out, "")


SECRET = "psk=hunter2 key=deadbeef"


def test_reset_logs_verdicts_only_and_needs_all_boards_clean():
    clean = (
        "mesh-reset: region 0x9000+0x5000 nvs: clean\n"
        f"{SECRET}\n"
        "mesh-reset: region 0x160000+0x60000 spiffs: clean\n"
        "mesh-reset: boot: app up, unprovisioned (advertising)\n"
        "mesh-reset: region 0x9000+0x5000 nvs: clean " + SECRET + "\n"
    )
    dirty = "mesh-reset: region 0x9000+0x5000 nvs: not clean\n"
    logs = []
    good = [ResetMember(f"c6-{i}", 0, clean) for i in range(3)]
    res = types.SimpleNamespace(members=good)
    assert mgb.reset_group(res, "light", logs.append)
    assert len(logs) == 3 and not any("hunter2" in m or "deadbeef" in m for m in logs)
    assert "region 0x160000+0x60000 spiffs: clean" in logs[0]
    cmd, timeout = good[0].cmds[0]
    assert " light " in cmd and timeout == mgb.LIGHT_RESET_TIMEOUT_S
    res.members = good[:2] + [ResetMember("c6-2", 3, dirty)]
    assert not mgb.reset_group(res, "light", logs.append)
    res.members = [ResetMember("c6-0", 0, f"{SECRET}\n")]  # rc 0 but no verdict
    assert not mgb.reset_group(res, "full", logs.append)


def test_the_reset_script_erases_data_partitions_but_not_otadata():
    """Run the rig-side script against a fake esptool/hitl-monitor: it erases nvs,
    storage and coredump from the board's own table (never otadata or an app), reads each
    back, and prints nothing of what it read."""
    d = tempfile.mkdtemp(prefix="mgbt")
    try:
        table = bytearray(b"\xff" * 0xC00)
        entries = [  # type, subtype, offset, size, name
            (1, 0x02, 0x9000, 0x5000, b"nvs"),
            (1, 0x00, 0xE000, 0x2000, b"otadata"),
            (0, 0x00, 0x10000, 0x150000, b"loader"),
            (1, 0x82, 0x160000, 0x60000, b"spiffs"),
            (1, 0x03, 0x3F0000, 0x10000, b"coredump"),
        ]
        for i, (t, s, off, size, name) in enumerate(entries):
            e = b"\xaa\x50" + bytes([t, s]) + off.to_bytes(4, "little") + size.to_bytes(4, "little")
            e += name.ljust(16, b"\0") + b"\0\0\0\0"
            table[i * 32 : i * 32 + 32] = e
        with open(os.path.join(d, "table.bin"), "wb") as f:
            f.write(table)
        log = os.path.join(d, "calls")
        esptool = os.path.join(d, "esptool")
        with open(esptool, "w") as f:
            f.write(
                f"#!{sys.executable}\n"
                "import sys\n"
                f"open({log!r}, 'a').write(' '.join(sys.argv[1:]) + '\\n')\n"
                "a = sys.argv[1:]\n"
                "if a == ['version']: print('esptool.py v4.8.1'); sys.exit(0)\n"
                "print('MAC: board-id-PLANTED ' + 'secret-output')\n"
                "if 'read_flash' in a:\n"
                "    i = a.index('read_flash'); off, size, path = int(a[i+1], 16), int(a[i+2], 16), a[i+3]\n"
                f"    t = open({os.path.join(d, 'table.bin')!r}, 'rb').read()\n"
                "    data = t if off == 0x8000 else b'\\xff' * size\n"
                "    open(path, 'wb').write(data[:size])\n"
            )
        mon = os.path.join(d, "hitl-monitor")
        with open(mon, "w") as f:
            f.write("#!/bin/sh\necho 'boot wifi psk=hunter2'\necho '[ble] advertising'\n")
        for p in (esptool, mon):
            os.chmod(p, 0o755)
        os.symlink(sys.executable, os.path.join(d, "python3"))  # the rig's python3
        import provision

        assert provision.BLE_UP_RE.pattern in mgb.reset_cmd("light")
        run = subprocess.run(
            ["sh", "-c", mgb.reset_cmd("light")],
            capture_output=True,
            text=True,
            timeout=60,
            env={
                **os.environ,
                "PATH": d + os.pathsep + os.environ["PATH"],
                "HITL_UNIT_TYPE": "esp32c6",
            },
        )
        assert run.returncode == 0, run.stdout + run.stderr
        assert "hunter2" not in run.stdout and "secret-output" not in run.stdout
        assert "board-id-PLANTED" not in run.stdout
        assert mgb.reset_lines(run.stdout) == [
            "region 0x9000+0x5000 nvs: clean",
            "region 0x160000+0x60000 spiffs: clean",
            "region 0x3f0000+0x10000 coredump: clean",
            "boot: app up, unprovisioned (advertising)",
            "park: rom loop, off the air",
        ]
        calls = open(log).read()
        # Parked in the ROM loop afterwards: an unprovisioned app listens for an open mesh.
        assert "--after no_reset chip_id" in calls
        assert "erase_region 0x9000 0x5000" in calls and "erase_region 0x160000 0x60000" in calls
        assert "0xe000" not in calls and "0x10000 0x150000" not in calls  # otadata, the app
        assert "--before usb_reset" in calls
        full = subprocess.run(
            ["sh", "-c", mgb.reset_cmd("full")],
            capture_output=True,
            text=True,
            timeout=60,
            env={
                **os.environ,
                "PATH": d + os.pathsep + os.environ["PATH"],
                "HITL_UNIT_TYPE": "esp32c6",
            },
        )
        assert full.returncode == 0, full.stdout + full.stderr
        assert "secret-output" not in full.stdout and "board-id-PLANTED" not in full.stdout
        assert mgb.reset_lines(full.stdout) == [
            "region 0x0+0x10000 head: clean",
            "region 0x9000+0x5000 nvs: clean",
            "region 0x160000+0x60000 spiffs: clean",
            "region 0x3f0000+0x10000 coredump: clean",
            "health: rom answers, chip blank",
        ]
        assert "erase_flash" in open(log).read()
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_outcomes_and_what_the_broker_serves(monkeypatch):
    assert mgb.outcome_of(None) == "ok"
    assert mgb.outcome_of(SystemExit(0)) == "ok"
    assert mgb.outcome_of(SystemExit(1)) == "failed"
    assert mgb.outcome_of(RuntimeError("x")) == "crashed"
    assert mgb.outcome_of(hitl_client.RigLost("gone")) == "dut-dead"
    assert mgb.outcome_of(KeyboardInterrupt()) == "cancelled"
    assert mgb.not_brokerable([None, None], None, "esp32c6") == ""
    assert mgb.not_brokerable([None, "c6-x"], "http://r:8087", "esp32c6") == ""
    assert mgb.not_brokerable([None], None, "esp32c5") == "sku esp32c5"
    assert mgb.not_brokerable([None], None, None) == "sku None"
    assert mgb.not_brokerable([None] * 4, None, "esp32c6") == "4 boards"


def test_named_units_are_served_only_by_the_group_that_has_them(env):
    b = env.make(k=2)
    first = b.request(2, "//t:spike")
    g = first.group
    b.hand_back(g, "ok")
    # mesh_spike's second pick: a named pair on the rig of its first.
    pair = b.request(2, "//t:spike", units=["A-c6-2", "A-c6-0"], server="A")
    assert pair.group is g and len(b.groups) == 1  # no new booking for it
    assert [m["unit"] for m in b.grant(pair)["members"]] == ["A-c6-2", "A-c6-0"]
    mixed = types.SimpleNamespace(units=[None, "A-c6-1", None], n=3)
    assert [m._unit for m in b.members_for(g, mixed)] == ["A-c6-0", "A-c6-1", "A-c6-2"]
    # Units no held group has, or another rig: declined at once (book as today).
    assert b.request(2, "//t:x", units=["Z-c6-9", None]).declined
    assert b.request(2, "//t:x", server="B").declined
    assert len(b.groups) == 1


# --- the acquire_gang switch -------------------------------------------------------------
@pytest.fixture
def today(monkeypatch):
    """acquire_gang's own booking, stubbed: records that it ran."""
    calls = []

    def shaped(stack, base, units, owner, sku, log, pinned=True):
        calls.append(units)
        return ["today"] * len(units)

    monkeypatch.setattr(mesh_gang, "_pick", lambda n, server, sku, units: ("rig-1", True))
    monkeypatch.setattr(mesh_gang, "_acquire_shaped", shaped)
    return calls


def test_unset_broker_env_is_today_s_path(monkeypatch, today):
    monkeypatch.delenv(mgb.ENV, raising=False)

    def boom(*a, **k):
        raise AssertionError("the broker was asked")

    monkeypatch.setattr(mgb, "brokered_gang", boom)
    with ExitStack() as st:
        assert mesh_gang.acquire_gang(st, [None] * 3, log=lambda m: None) == ["today"] * 3
    assert today == [[None] * 3]


def test_unreachable_broker_falls_back(monkeypatch, today):
    monkeypatch.setenv(mgb.ENV, "/nonexistent/mesh-broker.sock")
    logs = []
    with ExitStack() as st:
        assert mesh_gang.acquire_gang(st, [None] * 3, log=logs.append) == ["today"] * 3
    assert today and any("booking as usual" in m and "cannot reach" in m for m in logs)


def test_other_chips_go_past_the_broker(monkeypatch, today):
    monkeypatch.setenv(mgb.ENV, "/nonexistent/mesh-broker.sock")
    logs = []
    with ExitStack() as st:
        mesh_gang.acquire_gang(st, [None, None], sku="esp32c5", log=logs.append)
    assert today and any("not asked (sku esp32c5)" in m for m in logs)


def test_a_declined_request_books_as_today(served, today):
    logs = []
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, ["c6-nowhere", None], log=logs.append)
    assert got == ["today"] * 2 and today == [["c6-nowhere", None]]
    assert any("declined" in m and "booking as usual" in m for m in logs)


@pytest.fixture
def served(monkeypatch, keyfile):
    """A real broker on a unix socket (fake pool and resets, real threads)."""
    for name in ("_serial_start", "_esptool_setup", "_toolbox_setup", "_start_hold_watchdog"):
        monkeypatch.setattr(mgb.BrokeredMember, name, lambda self: None)
    d = tempfile.mkdtemp(prefix="mgb")
    path = os.path.join(d, "s")
    rigs, resets, logs = Rigs(["A", "B"], keyfile), Resets(), []
    b = mgb.Broker(
        1,
        book=rigs.book,
        reset=resets,
        release=lambda res, outcome: res.released.append(outcome),
        log=logs.append,
    )
    srv = mgb.Server(b, path)
    srv.start()
    monkeypatch.setenv(mgb.ENV, path)
    monkeypatch.setenv("TEST_TARGET", "//pi/hitl/harness:mesh_smoke")
    yield types.SimpleNamespace(b=b, path=path, resets=resets, logs=logs)
    b.stop(wait_s=10)
    srv.close()
    shutil.rmtree(d, ignore_errors=True)


def _wait(b, pred):
    with b.cond:
        assert b.cond.wait_for(pred, timeout=10), "the broker never got there"


def test_acquire_gang_adopts_a_brokered_group_and_hands_it_back(served, today):
    assert stat.S_IMODE(os.stat(served.path).st_mode) == 0o600
    logs = []
    with ExitStack() as st:
        got = mesh_gang.acquire_gang(st, [None, None], log=logs.append)
        assert today == []  # not booked by the test
        assert [h._unit for h in got] == ["A-c6-0", "A-c6-1"]
        assert [h.port for h in got] == [2200, 2201] and got[0].user == "hitl"
        g = served.b.groups[0]
        assert all(h.lease_id == g.res.id and h.server == "A" for h in got)
        assert got[0].id != got[1].id and got[0].id.startswith(g.res.id + "-b1-")
        key = got[0]._keyfile
        assert got[1]._keyfile == key and stat.S_IMODE(os.stat(key).st_mode) == 0o600
        assert open(key).read() == open(g.res._keyfile).read()
        assert got[0].members == got
        assert g.state == "busy"
    _wait(served.b, lambda: served.resets.calls)
    assert served.resets.calls == [(g.res.id, "light")]
    assert not os.path.exists(key)  # the test's copy of the key went with the hand-back
    assert g.res.released == []  # the lease stays with the broker
    _wait(served.b, lambda: g.clean_free)
    # The next test gets the same group, a new turn.
    with ExitStack() as st:
        again = mesh_gang.acquire_gang(st, [None] * 3, log=logs.append)
        assert again[0].lease_id == g.res.id and again[0].id.startswith(g.res.id + "-b2-")
    assert any("mesh broker g1, turn 2" in m for m in logs)


def test_a_test_that_raises_hands_back_as_crashed(served, today):
    with pytest.raises(RuntimeError), ExitStack() as st:
        mesh_gang.acquire_gang(st, [None] * 3, log=lambda m: None)
        raise RuntimeError("the test blew up")
    _wait(served.b, lambda: served.resets.calls)
    assert served.resets.calls[0][1] == "full"


def test_a_test_process_that_dies_is_a_crash(served):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(served.path)
    mgb.send(s, {"op": "acquire", "n": 3, "sku": "esp32c6", "target": "//t:x"})
    assert mgb.Lines(s).read(10)["op"] == "grant"
    s.close()  # no hand-back
    _wait(served.b, lambda: served.resets.calls)
    assert served.resets.calls[0][1] == "full"


def test_status_and_stop_over_the_socket(served):
    st = mgb._ask(served.path, {"op": "status"})
    assert st["op"] == "status" and st["groups"] == []
    assert mgb._ask(served.path, {"op": "stop"}) == {"op": "ok"}
    assert served.b.stopping
