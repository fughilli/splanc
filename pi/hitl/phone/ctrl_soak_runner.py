"""One soak scenario on the bench (in-env): build the topology in the app, hammer the
gateway for `duration_s` with the plan's events at their times, and watch the control
link the whole time. No retries: a drop is recorded with its evidence and the run goes
on (a user would then tap Connect; the soak does the same, and records that it had to).

The link monitor (a thread) reads two things every POLL_S:
  - the app's own connection state (the app-bar pill: what the user sees), and
  - the control socket to the gateway (CDP Network events: open, frames, close).
A drop = the pill leaves "connected" or the gateway socket closes, while no phone- or
harness-caused disconnect is in progress. A stall = the socket is open and the phone
sent frames in the last STALL_S but got nothing back for STALL_S. An expected
disconnect (the event list's LINK_TAKING / GATEWAY_TAKING) must come back without any
action within RECOVER_S of its cause ending, else it is `no_recovery`.
"""

from __future__ import annotations

import json
import os
import random
import re
import threading
import time

import ctrl_soak_member_ota as member_ota
import ctrl_soak_plan as plan_mod
from ctrl_soak_cdp import CdpClosed, CdpError
from ctrl_soak_journeys import SHARE_BANDS_C6, SHARE_BANDS_P4, JourneyError, Journeys

POLL_S = 0.5
STALL_S = 3.0
RECOVER_S = 45.0
# A new control socket this soon after a phone-side cause ended (screen back on, app
# back in front) is the app re-opening its link for that cause, not an unexplained drop.
RECONNECT_GRACE_S = 30.0
EVIDENCE_PRE_S = 30.0
EVIDENCE_POST_S = 10.0
MAX_RTT_SAMPLES = 20000


def log(msg: str) -> None:
    print(f"[ctrl-soak] {time.strftime('%H:%M:%S')} {msg}", flush=True)


class Monitor(threading.Thread):
    def __init__(self, ctx, scen, gw_url: str, out_dir: str) -> None:
        super().__init__(name="link-monitor", daemon=True)
        self.ctx = ctx
        self.scen = scen
        self.gw_url = gw_url
        self.out_dir = out_dir
        self.stop_ev = threading.Event()
        self.lock = threading.Lock()
        self.expect: str = ""  # the event currently taking the link down on purpose
        self.expect_end: float | None = None  # when that cause ended (recovery clock)
        self.during = "hammer"
        self.t0 = time.time()
        self.incidents: list[dict] = []
        self.open_inc: dict | None = None
        self.stall_inc: dict | None = None
        self.pill_log: list[tuple[float, str]] = []
        self.last_pill = ""
        self.remediating = False
        self.need_remedy = threading.Event()
        self.seen_socks: int | None = None
        self.away = threading.Event()
        self.last_cause: tuple[str, float] = ("", 0.0)  # (kind, when it ended)
        self.socks_at_expect = 0
        self.ctl: dict | None = None
        self.wrong_inc: dict | None = None
        self.polls = 0

    def control_socket(self) -> dict | None:
        links = self.ctx.phone.links
        if not links:
            return None
        socks = [
            s
            for s in list(links.sockets.values())
            if s["url"].startswith(self.gw_url) and s.get("tx", 0) > 0
        ]
        return max(socks, key=lambda s: s["created"]) if socks else None

    def active_is_gateway(self) -> bool | None:
        """Is the app's active device still the scenario's gateway? (None: unknown)"""
        try:
            act = self.ctx.app.eval("localStorage.getItem('ledmapper.activeDevice') || ''") or ""
        except Exception:  # noqa: BLE001
            return None
        slug = re.sub(
            r"[^a-z0-9]+", "-", self.gw_url.split("//", 1)[1].split("/", 1)[0], flags=re.I
        )
        return f"-{slug}-" in act + "-"

    def n_gw_socks(self) -> int:
        links = self.ctx.phone.links
        if not links:
            return 0
        return sum(1 for s in list(links.sockets.values()) if s["url"].startswith(self.gw_url))

    # -- what the scenario tells us ---------------------------------------------------

    def expecting(self, kind: str) -> None:
        with self.lock:
            self.expect = kind
            self.expect_end = None
            self.socks_at_expect = self.n_gw_socks()

    def cause_ended(self) -> None:
        with self.lock:
            if self.expect:
                self.expect_end = time.time()
                self.last_cause = (self.expect, self.expect_end)

    def connected(self) -> bool:
        return self.last_pill.startswith("connected")

    # -- the loop -----------------------------------------------------------------------

    def pill(self) -> str:
        if self.away.is_set():
            return "?away"  # the phone is away on purpose: don't poke a frozen page
        try:
            return self.ctx.app.pill()
        except (CdpError, CdpClosed, AssertionError, Exception):  # noqa: BLE001
            return "?devtools"

    def gw_socket(self) -> dict | None:
        links = self.ctx.phone.links
        if not links:
            return None
        socks = [s for s in links.sockets.values() if s["url"].startswith(self.gw_url)]
        return socks[-1] if socks else None

    def run(self) -> None:
        while not self.stop_ev.is_set():
            now = time.time()
            p = self.pill()
            if p != self.last_pill:
                self.pill_log.append((now, p))
                self.ctx.ev("pill", scenario=self.scen.index, pill=p, expect=self.expect)
                self.last_pill = p
            up = p.startswith("connected")
            sock = self.gw_socket()
            # A new control socket the app opened while the pill never left "connected":
            # a sub-second drop and reconnect, still a drop of the control link.
            n_socks = self.n_gw_socks()
            # The control socket = the newest gateway socket that has carried frames.
            # A new one taking over while the old one closed and the pill never left
            # "connected" is a silent drop + reconnect. A socket that never carries a
            # frame (the app probing a lamp from Devices) is not the control link.
            ctl = self.control_socket()
            if self.ctl is None:
                self.ctl = ctl
            elif ctl is not None and ctl is not self.ctl and self.ctl.get("closed"):
                self.ctl = ctl
                cause, ended = self.last_cause
                recent = cause if now - ended < RECONNECT_GRACE_S else ""
                if up and self.open_inc is None and not self.expect:
                    inc = self._new(
                        "expected" if recent else "drop", now, p, sock, cause_event=recent
                    )
                    inc["silent_reconnect"] = True
                    inc["recovered_s"] = 0.0
                    inc["auto_recovered"] = True
                    self._close(inc, now)
            with self.lock:
                expect, expect_end = self.expect, self.expect_end
            if self.open_inc is None:
                if not up and p not in ("?devtools", "?away"):
                    kind = "expected" if expect else "drop"
                    self.open_inc = self._new(kind, now, p, sock, cause_event=expect)
            else:
                inc = self.open_inc
                if up:
                    inc["recovered_s"] = round(now - inc["t"], 2)
                    base = expect_end or inc["t"]
                    inc["since_cause_end_s"] = round(now - base, 2)
                    inc["auto_recovered"] = not inc.get("user_action")
                    if inc["kind"] == "expected" and expect_end and now - expect_end > RECOVER_S:
                        inc["kind"] = "no_recovery"
                    self._close(inc, now)
                    self.open_inc = None
                    with self.lock:
                        if self.expect and self.expect_end:
                            self.expect = ""
                            self.expect_end = None
                            self.last_cause = (inc.get("cause_event") or "", now)
                else:
                    # A drop with no cause: give it RECOVER_S to come back by itself, then
                    # ask the scenario loop to do what a user does (tap Connect).
                    base = expect_end if inc["kind"] == "expected" else inc["t"]
                    if base and now - base > RECOVER_S and not inc.get("user_action"):
                        if inc["kind"] == "expected":
                            inc["kind"] = "no_recovery"
                        inc["user_action"] = "pending"
                        self.need_remedy.set()
            # The app switched to another lamp by itself (e.g. after Chrome restarted):
            # the user's slider now drives the wrong fixture.
            self.polls += 1
            if self.polls % 10 == 0 and up and not expect and not self.away.is_set():
                on_gw = self.active_is_gateway()
                if on_gw is False and self.wrong_inc is None:
                    self.wrong_inc = self._new("wrong_device", now, p, sock)
                elif on_gw and self.wrong_inc is not None:
                    self.wrong_inc["recovered_s"] = round(now - self.wrong_inc["t"], 2)
                    self.wrong_inc["auto_recovered"] = not self.wrong_inc.get("user_action")
                    self._close(self.wrong_inc, now)
                    self.wrong_inc = None
                elif on_gw is False and now - self.wrong_inc["t"] > RECOVER_S:
                    if not self.wrong_inc.get("user_action"):
                        self.wrong_inc["user_action"] = "pending"
                        self.need_remedy.set()
            # A silent link: open, the phone sending, nothing back.
            if up and sock and not sock.get("closed") and not expect:
                # Silent = a frame has gone STALL_S without anything coming back. (Not
                # "nothing received for STALL_S while sending": a debounced control
                # sends its next frame >STALL_S after the last reply, which is fine.)
                since = sock.get("unanswered_since")
                # ...and the phone kept sending (a lone fire-and-forget frame is not a stall).
                silent = (
                    bool(since) and now - since >= STALL_S and (sock.get("last_tx") or 0) > since
                )
                if silent and self.stall_inc is None:
                    self.stall_inc = self._new("stall", now, p, sock)
                    self.stall_inc["unanswered_since"] = since
                elif not silent and self.stall_inc is not None:
                    self.stall_inc["recovered_s"] = round(now - self.stall_inc["t"], 2)
                    self.stall_inc["auto_recovered"] = True
                    self.stall_inc["silent_s"] = round(now - self.stall_inc["unanswered_since"], 2)
                    self._close(self.stall_inc, now)
                    self.stall_inc = None
            # The cause is over once the app is back on a fresh socket, or has stayed up
            # through the grace window (a cause the link rode through, e.g. a short
            # background). A pill still showing "connected" just after a gateway reset is
            # the app not having noticed yet, not recovery.
            if expect and expect_end and up and self.open_inc is None:
                if n_socks > self.socks_at_expect or now - expect_end > RECONNECT_GRACE_S:
                    with self.lock:
                        self.expect = ""
                        self.expect_end = None
            self.stop_ev.wait(POLL_S)

    def _new(
        self, kind: str, t: float, pill: str, sock: dict | None, cause_event: str = ""
    ) -> dict:
        inc = {
            "kind": kind,
            "t": t,
            "t_into": round(t - self.t0, 1),
            "gateway": self.scen.gateway,
            "topology": topo_name(self.ctx, self.scen),
            "during": self.during,
            "cause_event": cause_event,
            "pill": pill,
            "socket": {k: v for k, v in (sock or {}).items()},
            "n": len(self.incidents) + 1,
        }
        self.incidents.append(inc)
        d = os.path.join(self.out_dir, f"inc{inc['n']:03d}-{kind}")
        os.makedirs(d, exist_ok=True)
        inc["evidence_dir"] = os.path.relpath(d, self.ctx.out)
        log(
            f"INCIDENT #{inc['n']} {kind} at +{inc['t_into']}s during {self.during} pill={pill!r} cause={cause_event!r}"
        )
        self.ctx.ev(
            "incident", scenario=self.scen.index, **{k: v for k, v in inc.items() if k != "socket"}
        )
        threading.Thread(target=self._shot, args=(d,), daemon=True).start()
        return inc

    def _shot(self, d: str) -> None:
        try:
            self.ctx.phone.screen_png(os.path.join(d, "phone.png"))
        except Exception:  # noqa: BLE001
            pass

    def _close(self, inc: dict, t: float) -> None:
        inc["t_end"] = t
        log(
            f"incident #{inc['n']} {inc['kind']} closed: "
            f"recovered in {inc.get('recovered_s')}s auto={inc.get('auto_recovered')}"
        )
        self.ctx.ev(
            "incident_end",
            scenario=self.scen.index,
            n=inc["n"],
            kind=inc["kind"],
            recovered_s=inc.get("recovered_s"),
            auto=inc.get("auto_recovered"),
        )

    def finish(self) -> None:
        self.stop_ev.set()
        self.join(timeout=5)
        now = time.time()
        for inc in (self.open_inc, self.stall_inc, self.wrong_inc):
            if inc is not None:
                inc["recovered_s"] = None
                inc["auto_recovered"] = False
                inc["t_end"] = now
                if inc["kind"] == "expected":
                    inc["kind"] = "no_recovery"


def topo_name(ctx, scen) -> str:
    kinds = scen.kinds(ctx.plan_lamps)
    return f"{kinds} n={scen.size} gw={scen.gateway}"


def cut_evidence(ctx, inc: dict) -> None:
    """Every lamp's serial, the app console/socket log and logcat around the incident,
    written next to its screenshot and kept (lines only) in the incident record."""
    t0 = inc["t"] - EVIDENCE_PRE_S
    t1 = (inc.get("t_end") or inc["t"]) + EVIDENCE_POST_S
    d = os.path.join(ctx.out, inc["evidence_dir"])
    ev = {"serial": {}, "app": [], "logcat": []}
    for k, dut in ctx.duts.items():
        lines = dut.window(t0, t1)
        ev["serial"][k] = lines
        with open(os.path.join(d, f"serial-{k}.log"), "w") as f:
            f.writelines(f"{t:.3f} {s}\n" for t, s in lines)
    links = ctx.phone.links
    if links:
        ev["app"] = [(t, s) for t, s in links.console if t0 <= t <= t1]
        with open(os.path.join(d, "app-console.log"), "w") as f:
            f.writelines(f"{t:.3f} {s}\n" for t, s in ev["app"])
        with open(os.path.join(d, "sockets.json"), "w") as f:
            json.dump(list(links.sockets.values()), f, indent=1, default=str)
    try:
        with open(os.path.join(ctx.out, "phone.logcat"), encoding="utf-8", errors="replace") as f:
            for line in f:
                m = re.match(r"\s*(\d{9,}\.\d+)", line)
                if m and t0 <= float(m.group(1)) <= t1:
                    ev["logcat"].append((float(m.group(1)), line.rstrip()))
        with open(os.path.join(d, "logcat.txt"), "w") as f:
            f.writelines(s + "\n" for _t, s in ev["logcat"])
    except OSError:
        pass
    inc["evidence"] = ev


def rtt_samples(links, gw_url: str, t0: float, t1: float) -> tuple[list[float], dict]:
    """Per frame the phone sent to the gateway, the delay to the next frame back (ms),
    and the longest silence from the gateway while the phone was sending."""
    tx = [t for t, u, _n in links.frames_tx if u.startswith(gw_url) and t0 <= t <= t1]
    rx = [t for t, u, _n in links.frames_rx if u.startswith(gw_url) and t0 <= t <= t1 + 5]
    out = []
    j = 0
    for t in tx:
        while j < len(rx) and rx[j] < t:
            j += 1
        if j < len(rx):
            out.append(round((rx[j] - t) * 1000, 1))
    gaps = [b - a for a, b in zip(rx, rx[1:])]
    return out[:MAX_RTT_SAMPLES], {
        "tx": len(tx),
        "rx": len(rx),
        "max_rx_gap_s": round(max(gaps), 2) if gaps else None,
    }


def lamp_label(ctx, k: str) -> str:
    """The lamp's name in the app (the saved device whose address is its IP)."""
    ip = ctx.ips[k]
    devs = ctx.app.eval("JSON.parse(localStorage.getItem('ledmapper.devices') || '[]')") or []
    for d in devs:
        if f"//{ip}/" in d.get("wssUrl", "") or d.get("wssUrl", "").endswith(f"//{ip}"):
            return d.get("label") or f"Lamp {k.upper()}"
    return f"Lamp {k.upper()}"


class _Labels:
    """The lamps' names in the app, looked up on each use: a row is renamed once its
    lamp tells the app its name."""

    def __init__(self, ctx) -> None:
        self.ctx = ctx

    def __getitem__(self, k: str) -> str:
        return lamp_label(self.ctx, k)


def mesh_leave_all(ctx) -> None:
    for d in ctx.duts.values():
        try:
            d.send("MESH LEAVE")
        except Exception:  # noqa: BLE001
            pass
    time.sleep(2.0)


# -- members off the AP (owner: only the gateway and the phone hold bench-AP slots) --------
# A member joins the mesh over Wi-Fi (the app provisions it through its own socket), then
# leaves the AP: wired PROV to a network that is not there drops the association and the
# join waits for a scan match that never comes, and WIFI MODE manual stops the background
# rescans, so the radio stays on the AP's channel (the mesh's), up and unassociated. The
# stored credentials are untouched (a network is stored only once it leases).
NOAP_SSID = "ctrlsoak-no-ap"
NOAP_PSK = "ctrlsoak-no-ap-psk"
OFF_AP_RE = r"PROV received \(ssid=ctrlsoak-no-ap\)"


def member_leave_ap(ctx, label: str, timeout: float = 15.0) -> dict:
    d = ctx.duts[label]
    mk = d.mark()
    d.send(f"PROV {NOAP_SSID} {NOAP_PSK}")
    d.send("WIFI MODE manual")
    ok = d.wait(OFF_AP_RE, timeout, since=mk) is not None
    ctx.off_ap.add(label)
    ctx.ev("member_off_ap", lamp=label, ok=ok)
    log(f"{label}: off the AP ({'PROV taken' if ok else 'no PROV echo'})")
    return {"lamp": label, "prov_taken": ok}


def member_rejoin_ap(ctx, label: str, timeout: float = 90.0) -> bool:
    """Back onto the bench AP (to be provisioned into a mesh again): auto mode + the real
    network; True once it leases (its IP is refreshed in ctx.ips)."""
    from ctrl_soak_env import LEASE_RE

    d = ctx.duts[label]
    mk = d.mark()
    d.send("WIFI MODE auto")
    d.send(f"PROV {ctx.ssid} {ctx.psk}", secret=True)
    end = time.time() + timeout
    while time.time() < end:
        for _t, s in d.since(mk):
            m = LEASE_RE.search(s)
            if m:
                ctx.ips[label] = m.group(1)
                ctx.off_ap.discard(label)
                ctx.ev("member_on_ap", lamp=label, ip=m.group(1))
                log(f"{label}: back on the AP at {m.group(1)}")
                return True
        time.sleep(0.5)
    ctx.ev("member_on_ap", lamp=label, ok=False)
    log(f"{label}: NOT back on the AP within {timeout:.0f}s")
    return False


def off_ap_report(ctx, labels, t0: float, t1: float) -> dict:
    """Per off-AP member: did it stay off (no lease, no AP association) and what its mesh
    said about the channel."""
    out = {}
    for k in labels:
        lines = [s for _t, s in ctx.duts[k].window(t0, t1)]
        out[k] = {
            "leased": sum(1 for s in lines if "DHCP LEASE ACQUIRED" in s),
            "assoc": sum(1 for s in lines if "auth ok -> assoc" in s or "assoc status=0" in s),
            "camp": [s.strip()[:160] for s in lines if "[mesh] channel:" in s][:5],
        }
    return out


def _reoff_after_boot(ctx, label: str, delay: float) -> None:
    """After a member reboot: once its console is back, send it off the AP again (it boots
    onto its stored network; manual mode persists, the join window does not)."""
    time.sleep(delay + 3.0)
    d = ctx.duts[label]
    mk = d.mark()
    d.wait(r"\[mesh\]|TCP LISTEN|DHCP LEASE", 60.0, since=mk)
    member_leave_ap(ctx, label)


def run_scenario(ctx, scen) -> dict:
    """Build the topology, hammer, run the events, collect the incidents."""
    out_dir = os.path.join(ctx.out, f"s{scen.index:02d}")
    os.makedirs(out_dir, exist_ok=True)
    rng = random.Random(scen.seed)
    j = Journeys(ctx.app, ctx.phone, rng, log)
    res = {
        "index": scen.index,
        "seed": scen.seed,
        "gateway": scen.gateway,
        "members": scen.members,
        "topology": topo_name(ctx, scen),
        "transport": scen.transport,
        "setup": {},
        "events": [],
        "incidents": [],
    }
    ctx.ev("scenario_start", scenario=scen.index, gateway=scen.gateway, members=scen.members)
    log(
        f"=== scenario #{scen.index}: gw={scen.gateway} members={scen.members} "
        f"({len(scen.events)} events, {scen.duration_s:.0f}s)"
    )
    labels = _Labels(ctx)
    res["labels"] = labels
    gw_url = f"wss://{ctx.ips[scen.gateway]}/ws"
    mon = Monitor(ctx, scen, gw_url, out_dir)
    setup_inc = []

    # -- topology ---------------------------------------------------------------------
    t_setup = time.time()
    for k in sorted(getattr(ctx, "off_ap", set())):
        member_rejoin_ap(ctx, k)
    gw_url = f"wss://{ctx.ips[scen.gateway]}/ws"
    mon.gw_url = gw_url
    mesh_leave_all(ctx)
    try:
        j.dismiss_banners()
    except Exception:  # noqa: BLE001
        pass
    try:
        j.connect_to(labels[scen.gateway], timeout=60, ip=ctx.ips[scen.gateway])
        res["setup"]["connected"] = True
    except Exception as e:  # noqa: BLE001
        res["setup"]["connected"] = False
        setup_inc.append({"kind": "setup_failed", "what": "connect", "error": str(e)[:400]})
    members = list(scen.members)
    if members and res["setup"].get("connected"):
        try:
            ready = j.create_mesh(
                labels[scen.gateway], [labels[m] for m in members], f"Soak {scen.index}"
            )
            res["setup"]["mesh_ready_s"] = round(ready, 1)
            j.mesh_control_on(labels[scen.gateway])
            res["setup"]["mesh"] = True
            if getattr(ctx, "members_off_ap", False):
                res["setup"]["off_ap"] = [member_leave_ap(ctx, m) for m in members]
        except Exception as e:  # noqa: BLE001
            res["setup"]["mesh"] = False
            setup_inc.append({"kind": "setup_failed", "what": "create_mesh", "error": str(e)[:400]})
            members = []
    try:
        j.open_tune(0)
    except Exception as e:  # noqa: BLE001
        setup_inc.append({"kind": "setup_failed", "what": "open_tune", "error": str(e)[:400]})
    res["setup"]["seconds"] = round(time.time() - t_setup, 1)
    for k, x in enumerate(setup_inc):
        d = os.path.join(out_dir, f"setup{k}-{x['what']}")
        os.makedirs(d, exist_ok=True)
        x["evidence_dir"] = os.path.relpath(d, ctx.out)
        try:
            ctx.app.cdp.screenshot(os.path.join(d, "app.png"))
            with open(os.path.join(d, "page.json"), "w") as f:
                json.dump(ctx.app.survey(), f, indent=1)
        except Exception:  # noqa: BLE001
            pass
        x.update(
            {
                "t": time.time(),
                "t_into": 0.0,
                "gateway": scen.gateway,
                "topology": topo_name(ctx, scen),
                "during": "setup",
                "cause_event": "",
                "n": 0,
            }
        )
        x["t_end"] = x["t"]
        log(f"SETUP FAILED: {x['what']}: {x['error']}")
    ctx.ev("scenario_setup", scenario=scen.index, **res["setup"])

    # -- the hammer + events -----------------------------------------------------------
    mon.t0 = time.time()
    mon.start()
    t_start = time.time()
    moves = [0]

    def on_move(_i: int) -> None:
        moves[0] += 1

    in_mesh = list(members)
    pending = list(scen.events)
    end = t_start + scen.duration_s
    while time.time() < end:
        if mon.need_remedy.is_set():
            remedy(ctx, j, mon, labels[scen.gateway])
        if pending and time.time() - t_start >= pending[0].t:
            e = pending.pop(0)
            if (
                e.kind in ("member_reset", "member_power_cut", "member_remove")
                and e.target not in in_mesh
            ):
                res["events"].append(
                    {"kind": e.kind, "target": e.target, "skipped": "not in the mesh now"}
                )
                continue
            if e.kind == "member_add" and (e.target in in_mesh or not members):
                res["events"].append(
                    {"kind": e.kind, "target": e.target, "skipped": "no mesh / already in"}
                )
                continue
            if e.kind in plan_mod.NEEDS_MEMBER and not in_mesh:
                res["events"].append({"kind": e.kind, "skipped": "no mesh"})
                continue
            rec = run_event(ctx, j, mon, e, labels, scen, on_move)
            res["events"].append(rec)
            if rec.get("ok") and e.kind == "member_remove":
                in_mesh.remove(e.target)
            if rec.get("ok") and e.kind == "member_add":
                in_mesh.append(e.target)
            continue
        if not mon.connected():
            time.sleep(0.5)  # nothing to hammer: the monitor counts the time
            continue
        nxt = pending[0].t - (time.time() - t_start) if pending else end - time.time()
        burst = max(0.5, min(rng.uniform(2.0, 6.0), nxt))
        try:
            mon.during = "hammer"
            j.hammer_burst(burst, on_move)
        except (JourneyError, CdpError, CdpClosed) as e:
            # The tune sheet went away (a reconnect, a reload): reopen it next round.
            ctx.ev("hammer_interrupted", scenario=scen.index, error=str(e)[:200])
            time.sleep(0.5)
            try:
                if not ctx.app.cdp.closed.is_set():
                    j.open_tune()
            except Exception:  # noqa: BLE001
                reattach(ctx)
        time.sleep(rng.uniform(0.0, 0.3))
    t_end = time.time()
    mon.finish()

    # -- results ------------------------------------------------------------------------
    res["hammered_s"] = round(t_end - t_start, 1)
    res["moves"] = moves[0]
    if ctx.phone.links:
        rtts, stats = rtt_samples(ctx.phone.links, gw_url, t_start, t_end)
        res["rtt_ms"] = rtts
        res["link"] = stats
        ctx.phone.links.prune(t_end)
    res["pills"] = mon.pill_log
    for inc in setup_inc + mon.incidents:
        cut_evidence(ctx, inc)
    res["incidents"] = setup_inc + mon.incidents
    res["mesh_lines"] = mesh_summary(ctx, t_start, t_end)
    if getattr(ctx, "members_off_ap", False):
        res["off_ap"] = off_ap_report(ctx, [m for m in scen.members], t_start, t_end)
    fails = [i for i in res["incidents"] if i["kind"] != "expected"]
    log(
        f"=== scenario #{scen.index} done: {res['hammered_s']}s, moves={moves[0]}, "
        f"incidents={len(res['incidents'])} (failures {len(fails)}), link={res.get('link')}"
    )
    ctx.ev(
        "scenario_end", scenario=scen.index, incidents=len(res["incidents"]), failures=len(fails)
    )
    with open(os.path.join(out_dir, "result.json"), "w") as f:
        json.dump(res, f, indent=1, default=str)
    return res


def mesh_summary(ctx, t0: float, t1: float) -> dict:
    """Per lamp: resets, mesh lines worth counting (delivery), late frames."""
    out = {}
    pats = {
        "boots": re.compile(r"SPI_FAST_FLASH_BOOT|rst:0x[0-9a-f]+ \("),
        "panics": re.compile(r"Guru Meditation|abort\(\)|Stack protection"),
        "fx_applied": re.compile(r"\[mesh\] fx applied|scene apply"),
        "late": re.compile(r"\[late\]"),
        "mesh_busy": re.compile(r"MESH_SEND_BUSY|QueueFull|send busy|\bbusy\b(?!=)", re.I),
        "wss_lines": re.compile(r"\[wss\]"),
    }
    for k, d in ctx.duts.items():
        lines = d.window(t0, t1)
        out[k] = {name: sum(1 for _t, s in lines if rx.search(s)) for name, rx in pats.items()}
        out[k]["lines"] = len(lines)
        # The gateway's per-op delivery report: `[mesh] gw result op=.. n=.. ok=..
        # complete=.. lat_ms=[..] status=[..]` (mesh_gw.rs).
        res = [s for _t, s in lines if "[mesh] gw result" in s]
        if res:
            lat, bad, incomplete = [], {}, 0
            for s in res:
                m = re.search(r"lat_ms=\[([^\]]*)\]", s)
                if m:
                    lat += [int(x) for x in m.group(1).split(",") if x.strip().isdigit()]
                st = re.search(r"status=\[([^\]]*)\]", s)
                for x in st.group(1).split(",") if st else []:
                    if x.strip() and x.strip() != "Ok":
                        bad[x.strip()] = bad.get(x.strip(), 0) + 1
                if "complete=0" in s:
                    incomplete += 1
            lat.sort()
            out[k]["gw_results"] = {
                "n": len(res),
                "incomplete": incomplete,
                "not_ok": bad,
                "lat_ms_p50": lat[len(lat) // 2] if lat else None,
                "lat_ms_max": lat[-1] if lat else None,
            }
    return out


def reattach(ctx, mon=None) -> None:
    try:
        ctx.phone.attach(ctx.phone.links, timeout=30)
        ctx.app_rebind()
    except Exception as e:  # noqa: BLE001
        log(f"reattach failed: {e}")
    if mon is not None:
        mon.away.clear()


def remedy(ctx, j: Journeys, mon: Monitor, gw_label: str) -> None:
    """What a user does when control is gone and does not come back: tap Connect on
    the lamp; if the page itself is gone, reload. Recorded on the open incident."""
    mon.need_remedy.clear()
    inc = mon.open_inc
    # The app is up but on another lamp (wrong_device): switching back to the gateway
    # takes the link down on purpose. That reconnect is the remedy, not a drop.
    switching = inc is None and mon.wrong_inc is not None
    if switching:
        inc = mon.wrong_inc
        mon.expecting("remedy_switch")
    steps = []
    try:
        if ctx.app.cdp.closed.is_set():
            reattach(ctx)
            steps.append("reattach")
        j.connect_to(gw_label, timeout=30, ip=ctx.ips[mon.scen.gateway])
        steps.append("tap Connect")
    except Exception as e:  # noqa: BLE001
        steps.append(f"connect failed: {str(e)[:120]}")
        try:
            j.reload()
            time.sleep(6)
            reattach(ctx)
            steps.append("reload")
        except Exception as e2:  # noqa: BLE001
            steps.append(f"reload failed: {str(e2)[:120]}")
    if switching:
        mon.cause_ended()
    if inc is not None:
        inc["user_action"] = steps
    log(f"remedy: {steps}")


def run_event(ctx, j: Journeys, mon: Monitor, e, labels: dict, scen, on_move) -> dict:
    t0 = time.time()
    rec = {
        "kind": e.kind,
        "target": e.target,
        "t_plan": e.t,
        "t_into": round(t0 - mon.t0, 1),
        "hold_s": e.hold_s,
    }
    log(f"event {e.kind} {e.target} hold={e.hold_s} at +{rec['t_into']}s")
    ctx.ev("event", scenario=scen.index, **rec)
    mon.during = e.kind
    gw = labels[scen.gateway]
    phone = ctx.phone
    try:
        if e.kind in plan_mod.LINK_TAKING or e.kind in plan_mod.GATEWAY_TAKING:
            mon.expecting(e.kind)
        if e.kind == "slider_flick":
            j.slider_flick(on_move)
        elif e.kind == "slider_sweep":
            j.slider_sweep(on_move)
        elif e.kind == "multi_slider":
            j.multi_slider(on_move)
        elif e.kind == "brightness":
            j.brightness(on_move)
            j.open_tune()
        elif e.kind == "power_toggle":
            j.power_toggle(gw)
            j.open_tune()
        elif e.kind == "effect_change":
            j.effect_change()
        elif e.kind == "mesh_control_toggle":
            j.mesh_control_toggle(gw)
            j.open_tune()
        elif e.kind == "device_sheet":
            j.device_sheet(gw)
            j.open_tune()
        elif e.kind == "reload":
            j.reload()
            time.sleep(4)
            reattach(ctx, mon)
            mon.cause_ended()
        elif e.kind == "background":
            mon.away.set()
            phone._shell("input", "keyevent", "KEYCODE_HOME")
            time.sleep(e.hold_s)
            phone.bring_chrome_back()
            mon.cause_ended()
            reattach(ctx, mon)
        elif e.kind == "screen_off":
            mon.away.set()
            phone._shell("input", "keyevent", "KEYCODE_SLEEP")
            time.sleep(e.hold_s)
            phone.unlock()
            mon.cause_ended()
            reattach(ctx, mon)
        elif e.kind == "chrome_restart":
            mon.away.set()
            phone._shell("am", "force-stop", "com.android.chrome")
            time.sleep(2)
            phone.bring_chrome_back()
            time.sleep(5)
            reattach(ctx, mon)
            mon.cause_ended()
        elif e.kind == "wifi_toggle":
            phone._shell("svc", "wifi", "disable")
            time.sleep(e.hold_s)
            phone._shell("svc", "wifi", "enable")
            mon.cause_ended()
        elif e.kind in ("member_reset", "gateway_reset"):
            ctx.duts[e.target].reset()
            if e.target in getattr(ctx, "off_ap", set()):
                threading.Thread(
                    target=_reoff_after_boot, args=(ctx, e.target, 0.0), daemon=True
                ).start()
            if e.kind == "gateway_reset":
                time.sleep(1.0)
                mon.cause_ended()  # the lamp is booting: its own boot counts as recovery time
        elif e.kind in ("member_power_cut", "gateway_power_cut"):
            th = threading.Thread(target=ctx.duts[e.target].hard_off, args=(e.hold_s,), daemon=True)
            th.start()
            if e.target in getattr(ctx, "off_ap", set()):
                threading.Thread(
                    target=_reoff_after_boot, args=(ctx, e.target, e.hold_s), daemon=True
                ).start()
            if e.kind == "gateway_power_cut":
                th.join(timeout=e.hold_s + 10)
                mon.cause_ended()
        elif e.kind == "ota_gateway":
            # The app restarts the lamp into its loader, streams the image, and waits
            # for the new app to prove healthy: the link is down on purpose throughout,
            # and must be back (on its own) once the sheet says done.
            try:
                rec["ota"] = j.ota_update(gw)
            finally:
                mon.cause_ended()
            log(f"ota: {rec['ota']['outcome']} in {rec['ota']['s']}s")
            j.open_tune()
        elif e.kind == "share_effect":
            ctx.shares = getattr(ctx, "shares", 0) + 1
            kinds = {ctx.plan_lamps[k].kind for k in [scen.gateway, *scen.members]}
            bands = SHARE_BANDS_P4 if all(k.startswith("p4") for k in kinds) else SHARE_BANDS_C6
            rec["share"] = j.share_effect(ctx.shares, bands=bands)
            log(f"share: {rec['share']['outcome']} in {rec['share']['s']}s")
            j.open_tune()
        elif e.kind == "ota_member" and e.target in getattr(ctx, "off_ap", set()):
            # Firmware never crosses the mesh on main (the gateway's relay allow-list,
            # firmware/mesh/src/gateway.rs RELAYED, has no OTA arm) and the member has
            # no IP off the AP: nothing can update it. A gap, recorded as a failure.
            rec["ota_member"] = {
                "outcome": "no_path",
                "why": "member off the AP: no IP, " "and no firmware arm on the mesh relay",
            }
            raise RuntimeError(f"{e.target}: " + rec["ota_member"]["why"])
        elif e.kind == "ota_member":
            # The orchestrator pushes it (it has the proto): ask, and keep hammering.
            ctx.ota_members = getattr(ctx, "ota_members", 0) + 1
            rec["ota_member"] = ctx.ota_members
            log(member_ota.request_line(ctx.ota_members, scen.index, e.target, ctx.ips[e.target]))
        elif e.kind == "member_remove":
            j.member_remove(gw, labels[e.target])
            j.open_tune()
        elif e.kind == "member_add":
            off = e.target in getattr(ctx, "off_ap", set())
            if off and not member_rejoin_ap(ctx, e.target):
                raise RuntimeError(f"{e.target} did not rejoin the AP to be added")
            j.member_add(gw, labels[e.target])
            if off:
                member_leave_ap(ctx, e.target)
            j.open_tune()
        rec["ok"] = True
    except Exception as ex:  # noqa: BLE001
        mon.away.clear()
        rec["ok"] = False
        rec["error"] = f"{type(ex).__name__}: {str(ex)[:300]}"
        log(f"event {e.kind} FAILED: {rec['error']}")
        kind = {
            "ota_gateway": "ota_failed",
            "share_effect": "share_failed",
            "ota_member": "ota_member_failed",
        }.get(e.kind, "journey_failed")
        inc = {
            "kind": kind,
            "t": time.time(),
            "t_into": round(time.time() - mon.t0, 1),
            "gateway": scen.gateway,
            "topology": topo_name(ctx, scen),
            "during": e.kind,
            "cause_event": "",
            "error": rec["error"],
            "pill": mon.last_pill,
            "n": len(mon.incidents) + 1,
        }
        d = os.path.join(mon.out_dir, f"inc{inc['n']:03d}-{kind}")
        os.makedirs(d, exist_ok=True)
        inc["evidence_dir"] = os.path.relpath(d, ctx.out)
        inc["t_end"] = inc["t"]
        mon.incidents.append(inc)
        try:
            ctx.app.cdp.screenshot(os.path.join(d, "app.png"))
            with open(os.path.join(d, "page.json"), "w") as f:
                json.dump(ctx.app.survey(), f, indent=1)
        except Exception:  # noqa: BLE001
            pass
        try:
            j.close_sheets()
            j.open_tune()
        except Exception:  # noqa: BLE001
            pass
    rec["seconds"] = round(time.time() - t0, 1)
    mon.during = "hammer"
    return rec
