"""hitl-autochan: measure 2.4 GHz congestion, agree a fleet channel plan, switch when idle.

One instance runs on every rig host (systemd unit from nix/hitl-autochan.nix). It
owns the channel of the rig's provisioning AP (the NetworkManager `hitl-ap`
profile) and talks to three things:

* the radio, through `iw` (survey dump, scan, station dump, info) and `nmcli`;
* the local reservation daemon (hitl-reserved), whose GET/POST /maintenance
  cordon is the idle gate: an off-channel measurement or a channel switch runs
  only while the rig has 0 active and 0 queued reservations, and inside a cordon
  so no reservation can start mid-operation;
* its peers: every rig serves GET /state (estimates, channel, eligibility,
  intent) on --listen, and reads the others' to compute the shared plan
  (model.py).

Why idle-gated and not a CSA (hostapd chan_switch): the AP is NetworkManager's
wpa_supplicant AP, not hostapd, so there is no chan_switch to drive; brcmfmac
(the Pi 5 onboard radio) does not implement channel_switch either; and the C6
netstack firmware does not parse the Channel Switch Announcement element, so its
DUTs would just lose the AP. A switch therefore drops every station, which is
only acceptable while nothing is running. Off-channel measurement is gated the
same way: on brcmfmac `iw survey dump` retunes the radio to each channel for
80 ms (about 3.3 s off-channel for the whole dump), and a scan on any driver
leaves the operating channel for several seconds.

Modes: off (nothing), observe (measure, publish, plan, never switch), on.

Everything an operator needs is in the Prometheus textfile (hitl_autochan_*,
scraped by Alloy's textfile collector) and in journald lines starting
`autochan_event`.
"""

from __future__ import annotations

import argparse
import dataclasses
import fcntl
import http.server
import json
import os
import statistics
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from typing import Any, Callable, Mapping, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import iwparse  # noqa: E402
import model  # noqa: E402

STATE_VERSION = 1


@dataclasses.dataclass
class Config:
    host: str
    iface: str = "wlan0"
    conn: str = "hitl-ap"
    mode: str = "observe"  # off | observe | on
    channels: tuple = model.DEFAULT_CHANNELS
    peers: Mapping[str, str] = dataclasses.field(default_factory=dict)  # name -> base URL
    daemon_url: str = "http://127.0.0.1:8087"
    listen_port: int = 8089
    state_dir: str = "/var/lib/hitl/autochan"
    textfile_dir: str = "/run/hitl-textfile"
    ap_lock_dir: str = "/run/hitl-ap-lock"
    iw: str = "iw"
    nmcli: str = "nmcli"
    getent: str = "getent"
    tick_s: float = 30.0
    min_idle_s: float = 120.0
    measure_interval_s: float = 1800.0
    station_interval_s: float = 60.0
    plan_interval_s: float = 300.0
    half_life_s: float = 6 * 3600.0
    peer_fresh_s: float = 900.0
    peer_keep_s: float = 7 * 86400.0
    fleet_ap_keep_s: float = 2 * 86400.0
    fixed_ap_load: float = 0.3
    intent_hold_s: float = 60.0
    verify_ap_s: float = 30.0
    verify_stations_s: float = 180.0
    reassoc_fraction: float = 1.0
    quarantine_s: float = 48 * 3600.0
    max_consecutive_failures: int = 2
    min_gain: float = 0.15
    min_dwell_s: float = 12 * 3600.0
    settle_s: float = 3600.0
    # DUT link health (linkhealth.py pushes it after each main / merge-queue HITL
    # run): sparser than the radio measurements, so it decays more slowly.
    link_half_life_s: float = 24 * 3600.0
    # AP radio driver, for the contention sensitivity (model.RADIO_FACTORS). Empty =
    # read /sys/class/net/<iface>/device/driver.
    radio_driver: str = ""

    @classmethod
    def load(cls, path: str) -> "Config":
        with open(path) as f:
            d = json.load(f)
        known = {f.name for f in dataclasses.fields(cls)}
        d = {k: v for k, v in d.items() if k in known}
        if "channels" in d:
            d["channels"] = tuple(int(c) for c in d["channels"])
        return cls(**d)

    def policy(self) -> model.Policy:
        return model.Policy(self.min_gain, self.min_dwell_s, self.settle_s, self.intent_hold_s * 10)


class Io:
    """Side effects, replaceable in tests."""

    def __init__(self, cfg: Config):
        self.cfg = cfg

    def run(self, argv: list[str], timeout: float = 30.0) -> tuple[int, str]:
        try:
            p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
            return p.returncode, p.stdout + (p.stderr if p.returncode else "")
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, str(e)

    def iw(self, *args: str, timeout: float = 30.0) -> tuple[int, str]:
        return self.run([self.cfg.iw, "dev", self.cfg.iface, *args], timeout)

    def nmcli(self, *args: str, timeout: float = 90.0) -> tuple[int, str]:
        return self.run([self.cfg.nmcli, *args], timeout)

    def resolve_local(self, url: str) -> str:
        """Rewrite an http://<name>.local:<port>/... URL to the host's IPv4 address.

        nss-mdns poisons a long-lived process: after one failed .local lookup (an
        offline peer such as hitl-rig-3), every later .local lookup in the same
        process fails with EBUSY until it restarts, so the agent lost every peer
        after its first plan. Resolving in a fresh `getent` process each time
        keeps one dead peer from taking the others down."""
        parts = urllib.parse.urlsplit(url)
        host = parts.hostname or ""
        if not host.endswith(".local"):
            return url
        rc, out = self.run([self.cfg.getent, "ahostsv4", host], timeout=8.0)
        addr = out.split()[0] if rc == 0 and out.split() else ""
        if not addr:
            return url
        netloc = addr + (f":{parts.port}" if parts.port else "")
        return urllib.parse.urlunsplit(parts._replace(netloc=netloc))

    def http_json(self, method: str, url: str, timeout: float = 8.0) -> Optional[Any]:
        url = self.resolve_local(url)
        req = urllib.request.Request(url, method=method, data=b"{}" if method == "POST" else None)
        if method == "POST":
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode() or "null")
        except Exception:  # noqa: BLE001 - any failure reads as "unknown"
            return None

    def sleep(self, s: float) -> None:
        time.sleep(s)

    def now(self) -> float:
        return time.time()


def log_event(kind: str, **kw: Any) -> None:
    """One structured journald line per event; priority err for alerts (<3>)."""
    prio = "<3>" if kw.get("alert") else "<6>"
    print(f"{prio}autochan_event {json.dumps({'event': kind, **kw}, sort_keys=True)}", flush=True)


class Agent:
    def __init__(self, cfg: Config, io: Optional[Io] = None):
        self.cfg = cfg
        self.io = io or Io(cfg)
        self.lock = threading.Lock()
        # Serialises the loop's work with link-health ingests from the HTTP thread.
        self.op_lock = threading.RLock()
        self.tracker = model.IdleTracker()
        self.est = model.ChannelEstimates(cfg.half_life_s)
        self.link = model.ChannelEstimates(cfg.link_half_life_s)
        self.driver = cfg.radio_driver or self._detect_driver()
        self.state: dict[str, Any] = {
            "version": STATE_VERSION,
            "desired_channel": None,
            "last_switch": 0.0,
            "quarantine": {},
            "consecutive_failures": 0,
            "disabled": False,
            "cordon_owned": False,
            "history": [],
            "peers": {},
            "fleet_aps": {},
            "counters": {},
        }
        self.channel: Optional[int] = None
        self.intent: Optional[dict] = None
        self.last_plan: Optional[model.Plan] = None
        self.last_reason = ""
        self.stations: list[iwparse.Station] = []
        self.sta_prev: dict[str, iwparse.Station] = {}
        self.last_measure = 0.0
        self.last_station = 0.0
        self.last_planned = 0.0
        self.peer_up: dict[str, bool] = {}
        self._load()

    def _detect_driver(self) -> str:
        try:
            return os.path.basename(os.readlink(f"/sys/class/net/{self.cfg.iface}/device/driver"))
        except OSError:
            return ""

    # --- persistence ---------------------------------------------------------

    @property
    def state_path(self) -> str:
        return os.path.join(self.cfg.state_dir, "state.json")

    def _load(self) -> None:
        try:
            with open(self.state_path) as f:
                d = json.load(f)
        except (OSError, ValueError):
            return
        if d.get("version") != STATE_VERSION:
            return
        self.est = model.ChannelEstimates.from_state(d.pop("estimates", {}), self.cfg.half_life_s)
        self.link = model.ChannelEstimates.from_state(d.pop("link", {}), self.cfg.link_half_life_s)
        self.state.update(d)

    def save(self) -> None:
        os.makedirs(self.cfg.state_dir, exist_ok=True)
        d = dict(self.state, estimates=self.est.to_state(), link=self.link.to_state())
        tmp = self.state_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(d, f, indent=1, sort_keys=True)
        os.replace(tmp, self.state_path)

    def bump(self, name: str, n: float = 1) -> None:
        c = self.state["counters"]
        c[name] = c.get(name, 0) + n

    def record(self, kind: str, **kw: Any) -> None:
        ev = {"t": self.io.now(), "event": kind, **kw}
        self.state["history"] = (self.state["history"] + [ev])[-50:]
        log_event(kind, **kw)

    # --- daemon gate -------------------------------------------------------------

    def maintenance(self) -> Optional[dict]:
        return self.io.http_json("GET", self.cfg.daemon_url + "/maintenance")

    def gated(self, what: str, fn: Callable[[], Any]) -> tuple[bool, Any]:
        """Run fn inside our own cordon, only if the rig is (and stays) idle."""
        now = self.io.now()
        maint = self.maintenance()
        self.tracker.observe(maint, now)
        if not model.gate_open(maint, self.tracker, now, self.cfg.min_idle_s):
            return False, None
        self.state["cordon_owned"] = True
        self.save()
        after = self.io.http_json("POST", self.cfg.daemon_url + "/maintenance")
        try:
            if not model.cordon_held(after):
                self.record("gate_lost", what=what, maintenance=after)
                return False, None
            return True, fn()
        finally:
            self.io.http_json("POST", self.cfg.daemon_url + "/maintenance/release")
            self.state["cordon_owned"] = False
            self.save()

    def release_stale_cordon(self) -> None:
        """A crash inside gated() leaves the rig cordoned (the marker persists): undo it."""
        if self.state.get("cordon_owned"):
            self.io.http_json("POST", self.cfg.daemon_url + "/maintenance/release")
            self.state["cordon_owned"] = False
            self.record("stale_cordon_released")
            self.save()

    # --- radio -----------------------------------------------------------------------

    def read_channel(self) -> Optional[int]:
        rc, out = self.io.iw("info", timeout=10)
        return iwparse.parse_iface_channel(out) if rc == 0 else None

    def read_stations(self) -> list[iwparse.Station]:
        rc, out = self.io.iw("station", "dump", timeout=10)
        return iwparse.parse_stations(out) if rc == 0 else []

    def sample_stations(self) -> None:
        stas = self.read_stations()
        for s in stas:
            p = self.sta_prev.get(s.mac)
            for f in ("tx_packets", "tx_retries", "tx_failed"):
                cur, old = getattr(s, f), getattr(p, f) if p else None
                if cur is not None and old is not None and cur >= old:
                    self.bump("station_" + f, cur - old)
        self.sta_prev = {s.mac: s for s in stas}
        self.stations = stas

    def measure(self) -> None:
        """Off-channel measurement. Caller holds the idle gate."""
        now = self.io.now()
        rc, out = self.io.iw("survey", "dump", timeout=60)
        busy = model.survey_busy(iwparse.parse_survey(out)) if rc == 0 else {}
        busy = {c: v for c, v in busy.items() if c in self.cfg.channels}
        if busy:
            self.est.add("busy", busy, now)
        self.bump(f"measure_survey_{'ok' if busy else 'empty'}")
        rc, out = self.io.iw("scan", "ap-force", timeout=60)
        if rc != 0:
            rc, out = self.io.iw("scan", timeout=60)
        bsses = iwparse.parse_scan(out) if rc == 0 else []
        if bsses:
            self.est.add("interference", model.scan_interference(bsses, self.cfg.channels), now)
            for ssid, (ch, sig) in model.scan_fleet_aps(bsses).items():
                self.state["fleet_aps"][ssid] = {"channel": ch, "rssi": sig, "t": now}
        self.bump(f"measure_scan_{'ok' if bsses else 'empty'}")
        self.record("measured", survey_channels=sorted(busy), bss=len(bsses))

    def ingest_link_health(self, sample: Mapping[str, Any]) -> tuple[bool, str]:
        """A DUT link-health sample for this rig (from linkhealth.py after a HITL run).

        It is attributed to the AP's current channel, so a sample whose window
        started before the last switch (it may describe the old channel) is dropped."""
        if self.channel is None:
            return False, "own channel unknown"
        since = float(sample.get("since") or 0)
        if since < self.state["last_switch"]:
            self.bump("link_rejected")
            return False, "sample predates the last channel switch"
        now = self.io.now()
        took = []
        for metric in ("dup", "retry"):
            v = sample.get(metric)
            if isinstance(v, (int, float)) and 0 <= v <= 1:
                self.link.add(metric, {self.channel: float(v)}, now)
                took.append(metric)
        if not took:
            return False, "no dup/retry rate"
        self.bump("link_samples")
        self.record(
            "link_health",
            channel=self.channel,
            source=str(sample.get("source", ""))[:80],
            **{m: round(float(sample[m]), 4) for m in took},
        )
        self.save()
        return True, "ok"

    # --- switching -------------------------------------------------------------------

    def _ap_lock(self):
        """Hold the rig's airtime flock (#228) across the switch, if the dir exists."""
        if not os.path.isdir(self.cfg.ap_lock_dir):
            return None
        fd = os.open(os.path.join(self.cfg.ap_lock_dir, "lock"), os.O_CREAT | os.O_RDWR, 0o666)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            raise
        return fd

    def set_channel(self, ch: int) -> bool:
        rc, out = self.io.nmcli(
            "connection", "modify", self.cfg.conn, "802-11-wireless.channel", str(ch)
        )
        if rc != 0:
            self.record("nmcli_failed", step="modify", channel=ch, out=out[-300:])
            return False
        rc, out = self.io.nmcli("--wait", "60", "connection", "up", self.cfg.conn)
        if rc != 0:
            self.record("nmcli_failed", step="up", channel=ch, out=out[-300:])
            return False
        return True

    def wait_for(self, cond: Callable[[], bool], timeout: float, every: float = 5.0) -> bool:
        deadline = self.io.now() + timeout
        while True:
            if cond():
                return True
            if self.io.now() >= deadline:
                return False
            self.io.sleep(every)

    def switch(self, target: int, reason: str) -> str:
        """Move the AP to `target`, verify, roll back on failure. Caller holds the gate."""
        old = self.read_channel()
        if old is None:
            return "aborted"
        if old == target:
            return "noop"
        before = len(self.read_stations())
        try:
            lock = self._ap_lock()
        except OSError:
            self.record("switch_aborted", why="ap-lock held", target=target)
            return "aborted"
        try:
            self.record("switch_start", frm=old, to=target, stations=before, reason=reason)
            ok = self.set_channel(target) and self.wait_for(
                lambda: self.read_channel() == target, self.cfg.verify_ap_s
            )
            after = 0
            if ok:
                ok = self.wait_for(
                    lambda: model.reassociated(
                        before, len(self.read_stations()), self.cfg.reassoc_fraction
                    ),
                    self.cfg.verify_stations_s,
                )
                after = len(self.read_stations())
            if ok:
                self.state["last_switch"] = self.io.now()
                self.state["desired_channel"] = target
                self.state["consecutive_failures"] = 0
                self.record(
                    "switch_ok", frm=old, to=target, stations_before=before, stations_after=after
                )
                return "ok"
            # Roll back to where the DUTs were.
            back = self.set_channel(old) and self.wait_for(
                lambda: self.read_channel() == old, self.cfg.verify_ap_s
            )
            self.state["quarantine"][str(target)] = self.io.now() + self.cfg.quarantine_s
            self.state["consecutive_failures"] += 1
            self.state["last_switch"] = self.io.now()
            self.state["desired_channel"] = old
            if self.state["consecutive_failures"] >= self.cfg.max_consecutive_failures:
                self.state["disabled"] = True
            self.record(
                "switch_rollback" if back else "switch_rollback_failed",
                frm=old,
                to=target,
                stations_before=before,
                stations_after=after,
                disabled=self.state["disabled"],
                alert=True,
            )
            return "rollback" if back else "rollback_failed"
        finally:
            if lock is not None:
                os.close(lock)

    # --- peers + plan ------------------------------------------------------------------

    def published(self) -> dict:
        now = self.io.now()
        with self.lock:
            maint_idle = self.tracker.idle_for(now) >= self.cfg.min_idle_s
            return {
                "host": self.cfg.host,
                "mode": self.cfg.mode,
                "channel": self.channel,
                "eligible": self.cfg.mode == "on"
                and not self.state["disabled"]
                and maint_idle
                and now - self.state["last_switch"] >= self.cfg.min_dwell_s,
                "last_switch": self.state["last_switch"],
                "estimates": self.est.to_json(now),
                "link": self.link.to_json(now),
                "driver": self.driver,
                "radio": model.radio_factor(self.driver),
                "quarantine": self.state["quarantine"],
                "intent": self.intent,
                "disabled": self.state["disabled"],
                "fleet_aps": self.state["fleet_aps"],
                "updated": now,
                "plan": dataclasses.asdict(self.last_plan) if self.last_plan else None,
                "reason": self.last_reason,
                "history": self.state["history"][-10:],
            }

    def fetch_peers(self) -> None:
        for name, url in self.cfg.peers.items():
            if name == self.cfg.host:
                continue
            d = self.io.http_json("GET", url.rstrip("/") + "/state")
            self.peer_up[name] = isinstance(d, dict) and d.get("host") == name
            if self.peer_up[name]:
                d["fetched"] = self.io.now()
                self.state["peers"][name] = d

    def rigs(self) -> dict[str, model.Rig]:
        now = self.io.now()
        me = self.published()
        out = {
            self.cfg.host: model.Rig(
                name=self.cfg.host,
                channel=self.channel or self.cfg.channels[0],
                movable=self.cfg.mode == "on" and not self.state["disabled"],
                eligible=bool(me["eligible"]),
                estimates=me["estimates"],
                last_switch=self.state["last_switch"],
                quarantine={int(k): v for k, v in self.state["quarantine"].items()},
                radio=float(me["radio"]),
                link=me["link"],
            )
        }
        fleet_aps: dict[str, dict] = dict(self.state["fleet_aps"])
        for name, d in self.state["peers"].items():
            age = now - float(d.get("fetched", 0))
            if age > self.cfg.peer_keep_s or d.get("channel") is None:
                continue
            fresh = age <= self.cfg.peer_fresh_s
            out[name] = model.Rig(
                name=name,
                channel=int(d["channel"]),
                movable=fresh and d.get("mode") == "on" and not d.get("disabled"),
                eligible=fresh and bool(d.get("eligible")),
                estimates=(d.get("estimates") or {}) if fresh else {},
                last_switch=float(d.get("last_switch") or 0),
                quarantine={int(k): v for k, v in (d.get("quarantine") or {}).items()},
                intent=d.get("intent") if fresh else None,
                radio=float(d.get("radio") or 1.0),
                link=(d.get("link") or {}) if fresh else {},
            )
            for ssid, ap in (d.get("fleet_aps") or {}).items():
                if ssid not in fleet_aps or ap.get("t", 0) > fleet_aps[ssid].get("t", 0):
                    fleet_aps[ssid] = ap
        # Fleet APs that do not run autochan (amd-rig's phone AP, the mac bench) are
        # fixed co-channel occupants, learned from anyone's scans.
        for ssid, ap in fleet_aps.items():
            if (
                ssid in out
                or ssid in self.cfg.peers
                or now - ap.get("t", 0) > self.cfg.fleet_ap_keep_s
            ):
                continue
            out[ssid] = model.Rig(
                name=ssid, channel=int(ap["channel"]), movable=False, load=self.cfg.fixed_ap_load
            )
        return out

    def plan_and_maybe_switch(self) -> None:
        self.fetch_peers()
        if self.channel is None:
            with self.lock:
                self.last_plan, self.last_reason = None, "own channel unknown (iw info failed)"
            return
        now = self.io.now()
        rigs = self.rigs()
        target, reason, p = model.decide(
            self.cfg.host, rigs, self.cfg.channels, now, self.cfg.policy()
        )
        with self.lock:
            self.last_plan, self.last_reason = p, reason
        if target is None or self.cfg.mode != "on" or self.state["disabled"]:
            return
        # Announce, hold, re-read: the earliest (ts, name) intent wins a simultaneous decision.
        my_ts = self.io.now()
        with self.lock:
            self.intent = {"channel": target, "ts": my_ts}
        self.record("intent", to=target, reason=reason)
        try:
            self.io.sleep(self.cfg.intent_hold_s)
            self.fetch_peers()
            rigs = self.rigs()
            if not model.intent_wins(
                self.cfg.host, my_ts, rigs, self.io.now(), self.cfg.intent_hold_s * 10
            ):
                self.record("intent_yielded", to=target)
                self.bump("switch_yielded")
                return
            ran, result = self.gated("switch", lambda: self.switch(target, reason))
            result = result if ran else "gate_closed"
            self.bump(f"switch_{result}")
        finally:
            with self.lock:
                self.intent = None
            self.channel = self.read_channel() or self.channel
            self.save()

    def reapply_desired(self) -> None:
        """After a reboot or redeploy NM starts the nix-pinned channel: go back to ours."""
        want = self.state.get("desired_channel")
        if (
            self.cfg.mode != "on"
            or self.state["disabled"]
            or want is None
            or self.channel in (None, want)
        ):
            return
        if want not in self.cfg.channels:
            return
        ran, result = self.gated(
            "reapply", lambda: self.switch(int(want), "reapply desired channel")
        )
        if ran:
            self.bump(f"switch_{result}")
            self.channel = self.read_channel() or self.channel
            self.save()

    # --- loop -----------------------------------------------------------------------------

    def tick(self) -> None:
        now = self.io.now()
        self.tracker.observe(self.maintenance(), now)
        self.channel = self.read_channel() or self.channel
        if self.state.get("desired_channel") is None and self.channel is not None:
            self.state["desired_channel"] = self.channel
        if now - self.last_station >= self.cfg.station_interval_s:
            self.sample_stations()
            self.last_station = now
        if now - self.last_measure >= self.cfg.measure_interval_s:
            ran, _ = self.gated("measure", self.measure)
            if ran:
                self.last_measure = self.io.now()
        self.reapply_desired()
        if now - self.last_planned >= self.cfg.plan_interval_s:
            self.plan_and_maybe_switch()
            self.last_planned = self.io.now()
        self.save()
        self.write_textfile()

    def run(self) -> None:
        self.release_stale_cordon()
        while True:
            try:
                with self.op_lock:
                    self.tick()
            except Exception as e:  # noqa: BLE001 - keep the agent alive, report it
                self.bump("tick_errors")
                log_event("tick_error", error=repr(e))
            self.io.sleep(self.cfg.tick_s)

    # --- metrics -------------------------------------------------------------------------

    def metrics_text(self) -> str:
        now = self.io.now()
        L: list[str] = []

        def g(name: str, help_: str, kind: str, samples: list[tuple[str, float]]) -> None:
            L.append(f"# HELP {name} {help_}")
            L.append(f"# TYPE {name} {kind}")
            for labels, v in samples:
                L.append(f"{name}{labels} {v}")

        iface = f'iface="{self.cfg.iface}"'
        g(
            "hitl_autochan_info",
            "1, labelled with the agent mode.",
            "gauge",
            [(f'{{{iface},mode="{self.cfg.mode}"}}', 1)],
        )
        g(
            "hitl_autochan_channel",
            "Operating channel of the provisioning AP (0 = unknown).",
            "gauge",
            [(f"{{{iface}}}", self.channel or 0)],
        )
        planned = (self.last_plan.assignment.get(self.cfg.host) if self.last_plan else None) or 0
        g(
            "hitl_autochan_planned_channel",
            "This rig's channel in the latest fleet plan.",
            "gauge",
            [(f"{{{iface}}}", planned)],
        )
        g(
            "hitl_autochan_plan_improvement",
            "Objective drop the latest plan offers over the status quo.",
            "gauge",
            [(f"{{{iface}}}", round(self.last_plan.improvement, 4) if self.last_plan else 0)],
        )
        cong, wts, cost = [], [], []
        pub = {self.cfg.host: self.est.to_json(now)}
        for ch in self.cfg.channels:
            for m in model.METRICS:
                v, w = self.est.get(ch, m, now)
                if v is not None:
                    cong.append((f'{{channel="{ch}",metric="{m}"}}', round(v, 4)))
                    wts.append((f'{{channel="{ch}",metric="{m}"}}', round(w, 4)))
            cost.append(
                (
                    f'{{channel="{ch}"}}',
                    round(model.ext_cost(pub, ch, self.cfg.host, model.Weights()), 4),
                )
            )
        g(
            "hitl_autochan_congestion",
            "Time-weighted external congestion estimate per channel "
            "(busy: survey busy fraction minus own tx; interference: scan BSS index).",
            "gauge",
            cong,
        )
        g(
            "hitl_autochan_congestion_weight",
            "Decayed sample weight behind each estimate.",
            "gauge",
            wts,
        )
        g(
            "hitl_autochan_cost",
            "This rig's external-congestion cost per channel, 0..1.",
            "gauge",
            cost,
        )
        link = []
        for ch in self.cfg.channels:
            for m in ("dup", "retry"):
                v, w = self.link.get(ch, m, now)
                if v is not None:
                    link.append((f'{{channel="{ch}",metric="{m}"}}', round(v, 4)))
        g(
            "hitl_autochan_link",
            "Time-weighted DUT link health on each channel this rig used (dup: duplicate "
            "TCP segments / segments; retry: retried+failed DUT frames / frames).",
            "gauge",
            link,
        )
        me = model.Rig(
            self.cfg.host,
            self.channel or 0,
            False,
            radio=model.radio_factor(self.driver),
            link=self.link.to_json(now),
        )
        g(
            "hitl_autochan_sensitivity",
            "Contention sensitivity the plan uses for this rig (radio factor x measured suffering).",
            "gauge",
            [(f'{{driver="{self.driver}"}}', round(model.sensitivity(me, model.Weights()), 4))],
        )
        rates = [s.tx_bitrate_mbps for s in self.stations if s.tx_bitrate_mbps]
        g(
            "hitl_autochan_stations",
            "Stations associated to the AP.",
            "gauge",
            [(f"{{{iface}}}", len(self.stations))],
        )
        g(
            "hitl_autochan_station_tx_bitrate_median_mbps",
            "Median AP->station tx bitrate.",
            "gauge",
            [(f"{{{iface}}}", statistics.median(rates) if rates else 0)],
        )
        c = self.state["counters"]
        g(
            "hitl_autochan_station_tx_total",
            "AP->station tx counters summed over stations.",
            "counter",
            [
                (f'{{{iface},kind="{k}"}}', c.get("station_" + k, 0))
                for k in ("tx_packets", "tx_retries", "tx_failed")
            ],
        )
        g(
            "hitl_autochan_measurements_total",
            "Off-channel measurements, by kind and result.",
            "counter",
            [
                (f'{{kind="{k}",result="{r}"}}', c.get(f"measure_{k}_{r}", 0))
                for k in ("survey", "scan")
                for r in ("ok", "empty")
            ],
        )
        g(
            "hitl_autochan_switches_total",
            "Channel switch attempts by result.",
            "counter",
            [
                (f'{{result="{r}"}}', c.get(f"switch_{r}", 0))
                for r in (
                    "ok",
                    "rollback",
                    "rollback_failed",
                    "aborted",
                    "gate_closed",
                    "yielded",
                    "noop",
                )
            ],
        )
        g(
            "hitl_autochan_last_switch_timestamp_seconds",
            "Unix time of the last switch or rollback.",
            "gauge",
            [("", self.state["last_switch"])],
        )
        g(
            "hitl_autochan_disabled",
            "1 when switching is disabled after repeated failed switches.",
            "gauge",
            [("", int(bool(self.state["disabled"])))],
        )
        g(
            "hitl_autochan_idle_seconds",
            "How long the rig has had 0 active + 0 queued reservations.",
            "gauge",
            [("", round(self.tracker.idle_for(now), 1))],
        )
        g(
            "hitl_autochan_peer_up",
            "1 if the peer's /state was read on the last plan.",
            "gauge",
            [(f'{{peer="{p}"}}', int(u)) for p, u in sorted(self.peer_up.items())],
        )
        g(
            "hitl_autochan_link_samples_total",
            "DUT link-health samples, accepted and rejected.",
            "counter",
            [
                ('{result="ok"}', c.get("link_samples", 0)),
                ('{result="rejected"}', c.get("link_rejected", 0)),
            ],
        )
        g(
            "hitl_autochan_tick_errors_total",
            "Loop iterations that raised.",
            "counter",
            [("", c.get("tick_errors", 0))],
        )
        g(
            "hitl_autochan_last_run_timestamp_seconds",
            "Unix time of the last completed loop.",
            "gauge",
            [("", round(now))],
        )
        return "\n".join(L) + "\n"

    def write_textfile(self) -> None:
        d = self.cfg.textfile_dir
        if not os.path.isdir(d):
            return
        tmp = os.path.join(d, ".hitl_autochan.prom.tmp")
        with open(tmp, "w") as f:
            f.write(self.metrics_text())
        os.chmod(tmp, 0o644)
        os.replace(tmp, os.path.join(d, "hitl_autochan.prom"))


def serve(agent: Agent, port: int) -> http.server.ThreadingHTTPServer:
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a: Any) -> None:
            pass

        def _send(self, code: int, body: str, ctype: str = "application/json") -> None:
            b = body.encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self) -> None:
            if self.path == "/state":
                self._send(200, json.dumps(agent.published(), default=str))
            elif self.path == "/metrics":
                self._send(200, agent.metrics_text(), "text/plain; version=0.0.4")
            else:
                self._send(404, "{}")

        def do_POST(self) -> None:
            if self.path == "/link-health":
                # From the CI runner over the tailnet. Never from the DUTs' AP subnet.
                if self.client_address[0].startswith("10.42."):
                    self._send(403, "{}")
                    return
                try:
                    n = min(int(self.headers.get("Content-Length") or 0), 1 << 16)
                    sample = json.loads(self.rfile.read(n) or b"{}")
                except ValueError:
                    self._send(400, "{}")
                    return
                with agent.op_lock:
                    ok, why = agent.ingest_link_health(sample if isinstance(sample, dict) else {})
                self._send(200 if ok else 409, json.dumps({"ok": ok, "reason": why}))
                return
            # Re-enable switching after an operator looked at a rollback. Loopback only.
            if self.path == "/reset" and self.client_address[0] in ("127.0.0.1", "::1"):
                with agent.lock:
                    agent.state["disabled"] = False
                    agent.state["consecutive_failures"] = 0
                    agent.state["quarantine"] = {}
                agent.record("reset")
                agent.save()
                self._send(200, "{}")
            else:
                self._send(404, "{}")

    srv = http.server.ThreadingHTTPServer(("", port), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--config", required=True)
    args = ap.parse_args(argv)
    cfg = Config.load(args.config)
    if cfg.mode == "off":
        log_event("disabled_by_config")
        return 0
    agent = Agent(cfg)
    serve(agent, cfg.listen_port)
    agent.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
