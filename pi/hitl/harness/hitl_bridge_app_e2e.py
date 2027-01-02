"""The app adds the Splanc bridge to a lamp mesh, on hardware (D-629, D-840): the real app
(//web:ios_payload in headless Chromium, as mesh_app_e2e) pairs with the bridge DUT
`pi-bridge-1` through its own "Live via bridge" screen, makes a mesh of two C6s, and runs
"Add bridge to mesh" end to end (bridgeMeshFlow.ts: ask, heard, admit, member, delegate).
Then the bridge's own tools send one change to the whole mesh with the app's delegation.

Holds the bridge and two C6s of rig-1 (a new mesh needs two fixtures). The C6s are
flashed with `:esp32c6_netstack_meshdev`, wire-provisioned onto the rig AP and driven
through the non-resetting serial bridge; the app reaches each over an SSH forward (wss).

The bridge runs as a user's would: its agent (splanc-bridge.service) up, on the rig AP
(wlan0; the mesh is AP-anchored). For the run only, under /run (gone on a reboot):
  * the agent's relay is a relay this harness hosts (`splanc-agent relay`, the Worker on
    Node), reached from the bridge through a reverse SSH tunnel: no cloud, no tailnet;
  * the agent's players allow-list (#918, /var/lib/splanc-hitl/players) names only this
    run's C6s: the rig AP is shared with other reservations' lamps.
The app reaches the bridge through that relay (its direct LAN path isn't routable from
here; the client falls back to the relay by design).

  connect  the app connects to both C6s (seeded as known devices)
  pair     "Live via bridge": the bridge's pairing code (its status file) and the relay
           under Advanced; the app saves its credentials
  idle     unused for longer than a lamp keeps an idle session, then the devices list: the
           app still has its own connection to a (the bridge didn't take it)
  bridge_search  a search by the bridge takes a, unused: the app is back on it without
           a tap. --search-rounds 5 when the bridge's search itself changes (the second is its
           own, every 5 minutes)
  create   "Create a mesh" with both C6s: all set up, mesh ready
  offer    a's Mesh section offers "Add bridge to mesh"
  add      the flow: check, "Add bridge", the five stages, "Your bridge is in ..."
  bridge   pimesh on the bridge: a member of the app's mesh
  map      the mesh map lists the bridge ("Splanc bridge")
  early    a schedule, a loop and a scene for the whole mesh, each sent on the app's connection
           right behind its unlock: answered by the other C6 too, which then has them
  ai_send  MCP through the relay with the app's token: mesh_send set_brightness answered
           OK by every member (the other C6 and the bridge)
  restore  the bridge leaves; relay, players and Wi-Fi as found; the agent restarted;
           the C6s leave their mesh

Writes results.json + results.md + shots/; exit 0 iff bridge_app_e2e_core.verdict passes.
Run it in the same bridge slot as bridge_mesh_join (each ends with the bridge restored).

    bazel run //pi/hitl/harness:bridge_app_e2e -- --server http://hitl-rig-1:8087 \\
        --out /tmp/bridge_app_e2e [--units <c6> <c6>] [--expect-agent 1.19.5]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from pathlib import Path

import bridge_recovery
from bridge_app_e2e_core import (
    early_answer,
    hold_together,
    lost_and_back,
    mcp_result,
    mesh_id_int,
    route_mesh_id,
    send_ok,
    sent_to,
    sse_json,
    verdict,
)
from hitl_bridge_mesh_join import KEY, TOKEN, Bridge
from hitl_client import Reservation, ReserveError
from hitl_mesh_app_e2e import DESKTOP, TOPO_ROWS_JS, App, _chromium, _layout
from hitl_mesh_apply_at_skew import TimeDut, _hello, _rpc, lease_all
from hitl_mesh_gateway import _dec, _enc, mesh_send
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_gang import acquire_gang
from mesh_join_admin_core import membership
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
LABELS = "ab"
QUIET = "#/about"  # sends the lamp nothing (Effects and Show mode poll it: never idle)
SEARCH_JS = """([relay, token]) => new Promise((done, fail) => {
  const w = new WebSocket(relay.replace(/^http/, "ws") + "/live", ["splanc-live.v1", "bearer." + token]);
  const say = (m) => w.send(JSON.stringify(m));
  setTimeout(() => { w.close(); fail(new Error("no answer from the bridge")); }, 15000);
  w.onopen = () => say({ t: "hello", v: 1, client_id: "hitl-bridge-search-01", name: "HITL search" });
  w.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") say({ t: "q", id: 1, op: "players", refresh: true });
    if (m.t === "r" && m.id === 1) { w.close(); done(m.ok); }
  };
})"""
# Sends the armed frame (hex, sessionStorage "early") right behind the app's own unlock
# (ClientMessage.mesh_admin.unlock), on the app's connection, and keeps what comes back.
EARLY_JS = """() => {
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  const isUnlock = (d) => {
    const u = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(0);
    if (u[0] !== 0xaa || u[1] !== 0x06) return false; // field 101
    let i = 2;
    while (u[i] & 0x80) i++;
    return u[i + 1] === 0x12; // field 2
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) {
    send.call(this, d);
    const f = sessionStorage.getItem("early");
    if (!f || !isUnlock(d)) return;
    sessionStorage.removeItem("early");
    window.__early = [];
    this.addEventListener("message", async (e) => {
      const b = e.data instanceof Blob ? await e.data.arrayBuffer() : e.data;
      if (typeof b !== "string") window.__early.push(hex(b));
    });
    send.call(this, Uint8Array.from(f.match(/../g), (x) => parseInt(x, 16)));
  };
}"""
SEARCH_WAIT_S = 330  # the bridge searches every 5 minutes (agent/src/bridge/lanBridge.ts)
PILL_JS = (
    "() => { const p = document.querySelector('.desktop-connection.k-pill');"
    " return p ? p.dataset.state + ' ' + p.textContent : ''; }"
)
EARLY_TRIES = 3  # a save that reached the lamp too late to prove anything is sent again
IDLE_S = 20  # over the 15 s of firmware/player_app/session_takeover.h
BRIDGE_LABEL = "Splanc bridge"  # web/src/ui/screens/meshModel.ts
STATUS = "/run/splanc-bridge/status.json"
PLAYERS = "/var/lib/splanc-hitl/players"
RELAY_ENV = "/run/splanc-hitl-relay.env"
DROPIN_DIR = "/run/systemd/system/splanc-bridge.service.d"
DROPIN = f"{DROPIN_DIR}/hitl-relay.conf"
CREDS_KEY = "splanc.bridge.v1"  # web/src/ui/screens/bridgeLive.ts STORE_KEY
STAGES_JS = (
    "() => [...document.querySelectorAll('.mf-steps .mf-step')].map(li => ({"
    " name: (li.querySelector('.mf-step-name') || {}).textContent || '',"
    " text: (li.querySelector('.mf-step-text') || {}).textContent || '',"
    " state: ([...li.classList].find(c => c.startsWith('mf-step--')) || '').slice(9) }))"
)


def _log(msg: str) -> None:
    print(f"[bridge_app_e2e] {msg}", flush=True)


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def stage_bundle(tmp: str) -> str:
    """<root>/mcp/splanc-agent.mjs + compiler/ + simulator/ (the agent bundle's layout)."""
    root = os.path.join(tmp, "bundle")
    os.makedirs(os.path.join(root, "mcp"))
    mjs = _runfile("_main/agent/dist-mcp/splanc-agent.mjs")
    with open(mjs, "rb") as f, open(os.path.join(root, "mcp", "splanc-agent.mjs"), "wb") as g:
        g.write(f.read())
    wasm = _runfile("_main/agent/wasm")
    for sub in ("compiler", "simulator"):
        os.symlink(os.path.join(os.path.realpath(wasm), sub), os.path.join(root, sub))
    return root


class Relay:
    """`splanc-agent relay` on 127.0.0.1 (the relay Worker on Node), data in a temp dir."""

    def __init__(self, tmp: str, log_path: str) -> None:
        root = stage_bundle(tmp)
        self.port = _free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.log = open(log_path, "w")
        self.proc = subprocess.Popen(
            [
                "node",
                os.path.join(root, "mcp", "splanc-agent.mjs"),
                "relay",
                "--port",
                str(self.port),
                "--listen",
                "127.0.0.1",
                "--data-dir",
                os.path.join(tmp, "relay"),
            ],
            stdout=self.log,
            stderr=subprocess.STDOUT,
        )
        end = time.monotonic() + 30
        while time.monotonic() < end:
            try:
                urllib.request.urlopen(
                    f"{self.url}/.well-known/oauth-authorization-server", timeout=2
                )
                return
            except urllib.error.HTTPError:
                return  # it answered
            except Exception:  # noqa: BLE001 - not up yet
                if self.proc.poll() is not None:
                    break
                time.sleep(0.5)
        raise SystemExit(f"[bridge_app_e2e] the local relay didn't start (see {log_path})")

    def close(self) -> None:
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        self.log.close()


def reverse_tunnel(br: Bridge, remote_port: int, local_port: int) -> subprocess.Popen:
    """`ssh -N -R`: the bridge's 127.0.0.1:remote_port reaches this host's local_port."""
    argv = ["ssh", "-N", "-i", KEY, "-p", str(br.port)]
    for o in (
        "IdentitiesOnly=yes",
        "StrictHostKeyChecking=no",
        "UserKnownHostsFile=/dev/null",
        "LogLevel=ERROR",
        "ConnectTimeout=10",
        "BatchMode=yes",
        "ExitOnForwardFailure=yes",
        "ServerAliveInterval=10",
    ):
        argv += ["-o", o]
    argv += ["-R", f"127.0.0.1:{remote_port}:127.0.0.1:{local_port}", "root@127.0.0.1"]
    return subprocess.Popen(argv, stdin=subprocess.DEVNULL)


class Mcp:
    """A minimal streamable-HTTP MCP client for the relay's /mcp (the pairing token)."""

    def __init__(self, relay: str, token: str) -> None:
        self.url, self.token, self.session = f"{relay}/mcp", token, ""
        self.n = 0

    def _post(self, body: dict, timeout: float = 60.0) -> list[dict]:
        h = {
            "authorization": f"Bearer {self.token}",
            "content-type": "application/json",
            "accept": "application/json, text/event-stream",
        }
        if self.session:
            h["mcp-session-id"] = self.session
        req = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers=h)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            self.session = r.headers.get("mcp-session-id") or self.session
            return sse_json(r.read().decode())

    def rpc(self, method: str, params: dict | None = None, timeout: float = 60.0) -> dict:
        self.n += 1
        body = {"jsonrpc": "2.0", "id": self.n, "method": method}
        if params is not None:
            body["params"] = params
        for m in self._post(body, timeout):
            if m.get("id") == self.n:
                return m
        return {}

    def start(self) -> dict:
        init = self.rpc(
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "bridge_app_e2e", "version": "1"},
            },
        )
        try:
            self._post({"jsonrpc": "2.0", "method": "notifications/initialized"}, 20)
        except Exception:  # noqa: BLE001 - 202 with no body on some servers
            pass
        return init

    def call(self, tool: str, args: dict, timeout: float = 90.0) -> dict:
        return mcp_result(self.rpc("tools/call", {"name": tool, "arguments": args}, timeout))


# How long the lamps wait for the bridge before they are let go (hold_together).
BRIDGE_WAIT_S = 90.0


@contextmanager
def _env(name: str, value: str):
    old = os.environ.get(name)
    os.environ[name] = value
    try:
        yield
    finally:
        if old is None:
            del os.environ[name]
        else:
            os.environ[name] = old


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    shots = Path(args.shots or os.path.join(args.out, "shots"))
    shots.mkdir(parents=True, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the serial bridges own the ttys
    bundle = _runfile(args.bundle)
    web = Path(_runfile(args.web))
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    lg = _layout()
    record: dict = {"args": dict(vars(args)), "steps": {}}
    steps: dict[str, dict] = record["steps"]
    duts: list[TimeDut] = []
    ui: list[App] = []
    t_start = time.time()
    tmp = tempfile.mkdtemp(prefix="bridge_app_e2e-")

    @contextmanager
    def step(name: str):
        t0 = time.monotonic()
        s = steps.setdefault(name, {"ok": False})
        _log(f"step {name}")
        try:
            yield s
        except Exception as e:  # noqa: BLE001 - recorded, judged by verdict()
            s["ok"] = False
            s["fail"] = f"{type(e).__name__}: {str(e).splitlines()[0][:300] if str(e) else ''}"
            _log(f"{name}: FAILED {s['fail']}")
            if ui:
                try:
                    ui[0].page.screenshot(path=os.path.join(args.out, f"fail-{name}.png"))
                    s["screen_text"] = ui[0].page.evaluate(
                        "() => document.body.innerText.slice(0, 1500)"
                    )
                except Exception:  # noqa: BLE001
                    pass
        s["seconds"] = round(time.monotonic() - t0, 1)
        _log(f"{name}: {json.dumps(s, default=str)[:1500]}")

    def need(name: str) -> None:
        if not steps.get(name, {}).get("ok"):
            raise RuntimeError(f"stopped: {name} failed")

    with ExitStack() as stack:
        # -- every board, held only once all are there ------------------------------------
        units = args.units or [None] * len(LABELS)

        def lamps(held: ExitStack) -> list[Reservation]:
            return acquire_gang(held, units, args.server, args.owner)

        def bridge(held: ExitStack) -> Reservation:
            rb = Reservation(
                server=args.server, owner=args.owner, device=args.bridge_unit, sku="pi-bridge"
            )
            with _env("HITL_ACTIVATE_MAX", str(BRIDGE_WAIT_S)):
                return held.enter_context(rb)

        gang, rb = hold_together(stack, lamps, bridge, ReserveError, _log)

        # -- the bridge: precheck, SSH -----------------------------------------------------
        addr = rb.ssh(
            'printf %s "${HITL_ADDRESS:-$HITL_DUT_ADDR}"', capture=True, timeout=30
        ).stdout.strip()
        record["precheck"] = bridge_recovery.ensure_healthy(rb, addr, KEY, args.bridge_unit)
        br = Bridge(stack.enter_context(rb.forward(addr, 22)))
        if not br.wait_up(120):
            raise SystemExit(f"[bridge_app_e2e] can't reach the bridge at {addr} over SSH")
        _log(f"reserved {rb._unit} ({rb.id})")
        ver = br.sh("splanc-bridge version", timeout=30).stdout
        record["bridge_version"] = ver.strip()
        if args.expect_agent and args.expect_agent not in ver:
            raise SystemExit(
                f"[bridge_app_e2e] the bridge doesn't run agent {args.expect_agent}: {ver.strip()!r}"
            )

        # -- the C6s: one rig's, flashed, on the AP, an effect running ---------------------
        for i, r in enumerate(gang):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, LABELS[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        a = duts[0]
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("[bridge_app_e2e] the rig serves no AP")
        ssid, psk = wifi
        boot: dict[str, str] = {}

        def flash(d: TimeDut) -> None:
            boot[d.label] = _flash(d.res, bundle, d.label)

        ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        for d in duts:
            if d.label not in boot:
                raise SystemExit(f"[bridge_app_e2e] {d.label}: flash did not complete")
            for _ in range(2):
                if ble_advertising(boot[d.label]):
                    break
                pr = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                boot[d.label] = (pr.stdout or "") + (pr.stderr or "")
            with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                f.write(boot[d.label])
            if not ble_advertising(boot[d.label]):
                raise SystemExit(f"[bridge_app_e2e] {d.label}: app never came up")
            d.res.scp_to([os.path.join(_HERE, "mesh_serial_bridge.py")])
            d.proc = None
            d.start(args.bridge_seconds)
            # An erased lamp joins any open mesh in range. This run's are in none until the
            # app makes theirs (the command holds until the lamp's next start).
            d.send("MESH DISCOVER off")
            d.cmd("MESH LEAVE", "ok", 6.0)

        ports: dict[str, int] = {}

        def lease(d: TimeDut, since: int, ip: str | None = None) -> None:
            d.ip = ip or _wait_lease(d, since, args.lease_timeout)
            ports[d.label] = stack.enter_context(d.res.forward(d.ip, 443))
            d.url = f"wss://localhost:{ports[d.label]}/ws"
            _log(f"{d.label} ({d.res._unit}) leased {d.ip}")

        lease_all(
            duts,
            lambda d: d.send(f"PROV {ssid} {psk}", secret=True),
            lambda d, m: _wait_lease(d, m, args.lease_timeout),
            lease,
        )
        for d in duts:
            asyncio.run(_load_effect(d.url, fxb, args.leds))
        time.sleep(args.settle)
        record["units"] = {d.label: {"unit": d.res._unit, "ip": d.ip} for d in duts}
        for d in duts:
            d.alone()

        # -- the bridge as a user's: agent up, our relay, our players, the rig AP ------------
        relay = Relay(tmp, os.path.join(args.out, "relay.log"))
        stack.callback(relay.close)
        rport = args.bridge_relay_port
        tunnel = reverse_tunnel(br, rport, relay.port)
        stack.callback(tunnel.terminate)
        q = shlex.quote
        st: dict = {}

        def restore() -> None:
            with step("restore") as s:
                # The agent leaves with its own provisioner token (bridge/mesh.ts).
                p = br.sh("splanc-bridge mesh leave", timeout=60)
                s["leave_out"] = (p.stdout or p.stderr or "").strip()[:300]
                ms = br.mesh()
                if ms.get("mesh_id"):  # still in: pimesh directly, with any harness token
                    tok = br.sh(f"cat {TOKEN} 2>/dev/null", timeout=30).stdout.strip()
                    s["pimesh_leave"] = br.mesh(f"leave {tok}".strip())
                    ms = br.mesh()
                s["left"] = not ms.get("mesh_id")
                br.sh(
                    f"rm -f {DROPIN} {RELAY_ENV}; : > {PLAYERS}; systemctl daemon-reload; "
                    "nmcli con delete hitl-ap >/dev/null 2>&1; "
                    "systemctl restart splanc-mesh.service splanc-bridge.service",
                    timeout=90,
                )
                time.sleep(5.0)
                s["agent_active"] = (
                    br.sh("systemctl is-active splanc-bridge.service", timeout=30).stdout.strip()
                    == "active"
                )
                env = br.sh(
                    "systemctl show -p EnvironmentFiles splanc-bridge.service", timeout=30
                ).stdout
                s["relay_restored"] = "splanc-hitl-relay" not in env
                for d in duts:
                    try:
                        if not d.alive():
                            d.start(args.bridge_seconds)
                        s.setdefault("c6_left", {})[d.label] = (
                            d.cmd("MESH LEAVE", "ok", 6.0) is not None
                        )
                    except Exception as e:  # noqa: BLE001
                        s.setdefault("c6_left", {})[d.label] = repr(e)
                log = br.sh(
                    "journalctl -u splanc-bridge -u splanc-mesh -b --no-pager -n 600", timeout=60
                )
                with open(os.path.join(args.out, "bridge.log"), "w") as f:
                    f.write(log.stdout or "")
                s["ok"] = s["left"] and s["agent_active"] and s["relay_restored"]

        try:
            with step("bridge_setup") as s:
                # A run that died mid-way may have left the bridge in a mesh.
                ms = br.mesh()
                if ms.get("mesh_id"):
                    tok = br.sh(f"cat {TOKEN} 2>/dev/null", timeout=30).stdout.strip()
                    s["stale_leave"] = br.mesh(f"leave {tok}".strip())
                players = "\n".join(d.ip for d in duts)
                br.sh(
                    f"mkdir -p {os.path.dirname(PLAYERS)} {DROPIN_DIR} && "
                    f"printf '%s\\n' {q(players)} > {PLAYERS} && "
                    f"printf 'SPLANC_RELAY=http://127.0.0.1:{rport}\\n' > {RELAY_ENV} && "
                    f"printf '[Service]\\nEnvironmentFile=-{RELAY_ENV}\\n' > {DROPIN} && "
                    "systemctl daemon-reload",
                    timeout=60,
                    check=True,
                )
                br.sh(
                    "nmcli con delete hitl-ap >/dev/null 2>&1; "
                    f"nmcli con add type wifi ifname wlan0 con-name hitl-ap ssid {q(ssid)} "
                    f"wifi-sec.key-mgmt wpa-psk wifi-sec.psk {q(psk)} connection.autoconnect no "
                    "802-11-wireless.powersave 2 "
                    "ipv4.never-default yes ipv6.method disabled >/dev/null && "
                    "nmcli --wait 60 con up hitl-ap >/dev/null",
                    timeout=90,
                )
                s["wlan0"] = br.sh(
                    "nmcli -t -f GENERAL.STATE dev show wlan0", timeout=30
                ).stdout.strip()
                # A fresh pimesh on the associated wlan0 (and no stale replay windows: the
                # C6s were flashed with their storage erased), then the agent on our relay.
                br.sh("systemctl restart splanc-mesh.service", timeout=60)
                time.sleep(5.0)
                br.sh("systemctl restart splanc-bridge.service", timeout=60)
                code = ""
                end = time.monotonic() + args.pair_timeout
                asked = False
                while time.monotonic() < end:
                    raw = br.sh(f"cat {STATUS} 2>/dev/null", timeout=30).stdout
                    try:
                        bs = json.loads(raw or "{}")
                    except ValueError:
                        bs = {}
                    s["state"] = bs.get("state")
                    code = ((bs.get("pairing") or {}).get("code")) or ""
                    if code:
                        break
                    if not asked and time.monotonic() > end - args.pair_timeout / 2:
                        br.sh("splanc-bridge new-code", timeout=30)
                        asked = True
                    time.sleep(2.0)
                st["code"] = code
                s["code_shown"] = bool(code)
                s["ok"] = bool(code) and s["wlan0"].split(":", 1)[-1].startswith("100")
            need("bridge_setup")

            # -- the app -----------------------------------------------------------------------
            from playwright.sync_api import sync_playwright

            httpd, hport = lg.serve(web)
            stack.callback(httpd.shutdown)
            origin = f"http://127.0.0.1:{hport}"

            def app_url(d: TimeDut) -> str:
                return f"wss://dut-{d.label}.localhost:{ports[d.label]}/ws"

            dev_ids = {
                d.label: "dev-" + re.sub(r"[^a-z0-9]+", "-", app_url(d), flags=re.IGNORECASE)
                for d in duts
            }
            seed = {
                "ledmapper.devices": json.dumps(
                    [
                        {
                            "id": dev_ids[d.label],
                            "wssUrl": app_url(d),
                            "label": f"Lamp {d.label.upper()}",
                            "bleMac": "",
                            "named": False,
                            "lastSeen": "2026-12-26T00:00:00Z",
                            "wssOkAt": "2026-12-26T00:00:00Z",
                        }
                        for d in duts
                    ]
                ),
                "ledmapper.activeDevice": dev_ids["a"],
                "fxedit.autopush.v1": "0",
            }
            pw = stack.enter_context(sync_playwright())
            browser = _chromium(pw)
            stack.callback(browser.close)
            ctx = browser.new_context(
                viewport=DESKTOP, device_scale_factor=2, ignore_https_errors=True
            )
            ctx.add_init_script(lg.seed_js(seed, args.theme))
            ctx.add_init_script(f"({EARLY_JS})()")
            page = ctx.new_page()
            app = App(page, shots, args.out, lg)
            ui.append(app)

            with step("connect") as s:
                page.goto(f"{origin}/index.html#/maps", wait_until="load", timeout=30_000)
                end = time.monotonic() + args.connect_timeout
                pill = ""
                while time.monotonic() < end:
                    pill = page.evaluate(PILL_JS)
                    if pill.startswith("connected"):
                        break
                    page.wait_for_timeout(500)
                s["pill"] = pill
                app.shot("connected")
                s["ok"] = pill.startswith("connected")
            need("connect")

            with step("pair") as s:
                app.go("#/bridge")
                code_in = page.locator(
                    "label.k-field:has(.k-field-label:has-text('Pairing code')) input"
                ).first
                code_in.wait_for(state="visible", timeout=20_000)
                code_in.fill(st["code"])
                page.locator("details.bridge-adv > summary").first.click()
                relay_in = page.locator(
                    "label.k-field:has(.k-field-label:text-is('Relay')) input"
                ).first
                relay_in.fill(relay.url)
                app.shot("bridge-pair")
                page.get_by_role("button", name="Pair", exact=True).click()
                end = time.monotonic() + 30
                creds: dict = {}
                while time.monotonic() < end:
                    raw = page.evaluate(f"localStorage.getItem({json.dumps(CREDS_KEY)})")
                    creds = json.loads(raw) if raw else {}
                    if creds.get("token"):
                        break
                    page.wait_for_timeout(500)
                st["token"] = creds.get("token", "")
                s["relay"] = creds.get("relay")
                page.wait_for_timeout(3000)  # the live screen connects through the relay
                app.shot("bridge-paired")
                s["ok"] = bool(st["token"]) and creds.get("relay") == relay.url
            need("pair")

            with step("idle") as s:
                app.go(QUIET)
                page.wait_for_timeout(IDLE_S * 1000)  # unused: any newcomer may take the lamp
                app.go("#/devices")
                page.wait_for_timeout(8000)
                s["ok"] = app.visible(
                    ".screen--devices-lib button.device-row:has(.device-dot[data-state='connected'])"
                )
            need("idle")

            with step("bridge_search") as s:
                # A search by the bridge takes the unused lamp; the app gets it back without
                # a tap. Round 2 is the bridge's own (every 5 minutes), the others the same
                # search on request. Losses are over a minute apart: the app doesn't fight
                # for a lamp taken again sooner (web/src/ui/app/comeBack.ts).
                quiet = time.monotonic()
                app.go(QUIET)
                s["rounds"] = rounds = []
                for n in range(args.search_rounds):
                    page.wait_for_timeout((IDLE_S if n == 0 else 63) * 1000)
                    m = duts[0].mark()
                    asked = time.monotonic()
                    if n != 1:
                        page.evaluate(SEARCH_JS, [relay.url, st["token"]])
                    end = time.monotonic() + (SEARCH_WAIT_S if n == 1 else 15)
                    while time.monotonic() < end and not lost_and_back(duts[0].since_timed(m)):
                        page.wait_for_timeout(500)
                    page.wait_for_timeout(12_000)
                    r = lost_and_back(duts[0].since_timed(m)) or {}
                    if not r:
                        # Who kept the lamp: the app's own messages since it went quiet.
                        now = time.monotonic()
                        s["app_sent"] = sent_to(app.frames, app_url(duts[0]), quiet, now)
                        s["searched_ago_s"] = round(now - asked, 1)
                        raise RuntimeError(f"round {n + 1}: not lost and served again")
                    r["own"] = n == 1
                    r["connected"] = page.evaluate(PILL_JS).startswith("connected")
                    rounds.append(r)
                    _log(f"bridge_search round {n + 1}: {json.dumps(r)}")
                s["ok"] = all(r["connected"] and r.get("back_s") is not None for r in rounds)
            need("bridge_search")

            with step("create") as s:
                app.open_device_sheet()
                app.click(".mesh-section button:has-text('Create a mesh')")
                app.wait(".cf-title:has-text('Create a mesh')")
                app.click("button:has-text('Get started')")
                app.wait(".cf-title:has-text('Which fixtures?')")
                # The app has replaced the seeded names by the lamps' own once it reached them.
                names = {dv["id"]: dv["label"] for dv in app.devices()}
                for d in duts[1:]:
                    page.locator(
                        f".mf-pick-row:has-text('{names[dev_ids[d.label]]}') input"
                    ).first.check()
                    page.wait_for_timeout(200)
                app.click("button:has-text('Continue')")
                app.wait(".cf-title:has-text('Name your mesh')")
                page.locator(".cf-field input").first.fill("Rig mesh")
                app.click("button:has-text('Create mesh')")
                app.wait(
                    ".cf-title:has-text('All set up'), .cf-title:has-text(\"Some fixtures didn't join\")",
                    args.setup_timeout * 1000,
                )
                s["setup_rows"] = app.text(".mf-steps")
                if not app.visible(".cf-title:has-text('All set up')"):
                    raise RuntimeError(f"set-up: {s['setup_rows']!r}")
                app.click("button:has-text('Continue')")
                app.wait(".cf-title:has-text('Your mesh is ready')", args.join_timeout * 1000)
                app.shot("mesh-ready")
                app.click("button:has-text('Done')")
                phases = {}
                for d in duts:
                    m = d.mark()
                    d.send("MESH INFO")
                    try:
                        d.wait_raw(r"\[mesh\] infoend", 8.0, m)
                        phases[d.label] = membership(d.since(m)).get("phase")
                    except TimeoutError:
                        phases[d.label] = None
                s["phase"] = phases
                s["ok"] = all(v == "member" for v in phases.values())
            need("create")

            with step("early") as s:
                # Saved for the whole mesh right after connecting (#2175): the lamp has the
                # command before the other lamp is in the session. Each is answered, by the
                # other lamp too, and is there afterwards.
                saves = {
                    "schedule": {
                        "type": "set_schedule",
                        "rules": [
                            {
                                "id": 7,
                                "disabled": True,
                                "label": "early",
                                "minute_of_day": 60,
                                "days_mask": 127,
                                "power": {"on": True},
                            }
                        ],
                    },
                    "loop": {
                        "type": "set_loop",
                        "loop": {
                            "id": 5,
                            "name": "early",
                            "entries": [{"effect_id": "early-fx", "duration_s": 20}],
                        },
                    },
                    "scene": {
                        "type": "store_scene",
                        "scene": {
                            "id": "early",
                            "name": "early",
                            "entries": [{"effect_id": "early-fx"}],
                        },
                    },
                }
                s["saves"] = {}

                def save(inner: dict, op: int) -> dict:
                    frame = _enc(mesh_send(inner, op, timeout_ms=4000)).hex()
                    app.go(QUIET)
                    page.evaluate("(f) => sessionStorage.setItem('early', f)", frame)
                    page.reload(wait_until="load", timeout=30_000)
                    end = time.monotonic() + args.connect_timeout
                    while time.monotonic() < end and not page.evaluate("() => !!window.__early"):
                        page.wait_for_timeout(100)
                    got = None
                    end = time.monotonic() + 7.0  # the app's own limit for such a save
                    while time.monotonic() < end and not got:
                        page.wait_for_timeout(100)
                        msgs = [
                            _dec(bytes.fromhex(h))
                            for h in page.evaluate("() => window.__early || []")
                        ]
                        got = early_answer(msgs, op)
                    return got or {"ok": False, "why": "no answer in 7 s"}

                for n, (what, inner) in enumerate(saves.items()):
                    # A lost packet can hold the command back until the other lamp is in the
                    # session (seen: 0.5 s). That run proves nothing: connect and send again.
                    # Any other failure counts at once.
                    for turn in range(EARLY_TRIES):
                        # The loop's: a number lamps once kept for their own catch-ups (#2195).
                        op = (0x0CEC3000 if what == "loop" else 0x0E00 + n) + 0x10 * turn
                        got = {**save(inner, op), "tries": turn + 1}
                        s["saves"][what] = got
                        _log(f"early {what}: {json.dumps(got)}")
                        if not got.get("late"):
                            break

                async def held() -> dict:
                    sock = await _hello(duts[1].url)
                    async with sock:
                        sc = await _rpc(sock, {"type": "get_schedule"}, ("schedule_state",))
                        lo = await _rpc(sock, {"type": "get_loops"}, ("loop_state",))
                        sn = await _rpc(sock, {"type": "get_scenes"}, ("scene_state",))
                    return {
                        "schedule": any(r.get("id") == 7 for r in sc.get("rules", [])),
                        "loop": any(x.get("id") == 5 for x in lo.get("loops", [])),
                        "scene": "early" in sn.get("ids", []),
                    }

                # On its own thread: the browser's event loop runs on this one.
                with ThreadPoolExecutor(1) as pool:
                    s["other_lamp_has"] = pool.submit(asyncio.run, held()).result(timeout=60)
                s["ok"] = all(x["ok"] for x in s["saves"].values()) and all(
                    s["other_lamp_has"].values()
                )

            with step("offer") as s:
                app.open_device_sheet()
                btn = ".mesh-section button:has-text('Add bridge to mesh')"
                app.wait(btn, 20_000)
                app.shot("device-sheet-add-bridge")
                s["ok"] = app.visible(btn)
            need("offer")

            with step("add") as s:
                app.click(".mesh-section button:has-text('Add bridge to mesh')")
                page.wait_for_timeout(1000)
                st["mesh_id"] = route_mesh_id(page.evaluate("location.hash"))
                s["mesh_id"] = st["mesh_id"]
                go = page.get_by_role("button", name="Add bridge", exact=True)
                try:
                    go.wait_for(state="visible", timeout=args.check_timeout * 1000)
                except Exception:  # noqa: BLE001 - the check screen said why
                    s["title"] = app.text(".cf-title")
                    raise RuntimeError(f"check: {s['title']!r} {app.text('.cf-lead')!r}")
                app.shot("bridge-check")
                t0 = time.monotonic()
                go.click()
                page.wait_for_timeout(1500)
                app.shot("bridge-adding")
                app.wait(
                    ".cf-title:has-text('Your bridge is in'), .cf-title:has-text(\"The bridge didn't join\")",
                    args.add_timeout * 1000,
                )
                s["add_s"] = round(time.monotonic() - t0, 1)
                s["title"] = app.text(".cf-title")
                s["stages"] = page.evaluate(STAGES_JS) or []
                s["done"] = s["title"].startswith("Your bridge is in")
                app.shot("bridge-done" if s["done"] else "bridge-failed")
                s["ok"] = s["done"]

            with step("bridge") as s:
                ms = br.mesh()
                s["phase"] = ms.get("phase")
                s["mesh_id"] = ms.get("mesh_id")
                s["member"] = ms.get("member")
                s["mesh_match"] = bool(st.get("mesh_id")) and mesh_id_int(
                    ms.get("mesh_id")
                ) == mesh_id_int(st["mesh_id"])
                s["status"] = {
                    k: ms.get(k) for k in ("node", "via", "channel", "channel_ok", "delegated")
                }
                s["ok"] = s["phase"] == "member" and s["mesh_match"]

            with step("map") as s:
                if steps["add"].get("done"):
                    app.click("button:has-text('Show the mesh map')")
                else:
                    app.go("#/mesh/topology")
                app.wait(".mesh-topo-view", 20_000)
                end = time.monotonic() + args.topology_timeout
                rows: list[dict] = []
                while time.monotonic() < end:
                    rows = page.evaluate(TOPO_ROWS_JS) or []
                    if any(BRIDGE_LABEL in r.get("name", "") for r in rows):
                        break
                    page.wait_for_timeout(2000)
                s["rows"] = rows
                s["listed"] = any(BRIDGE_LABEL in r.get("name", "") for r in rows)
                page.wait_for_timeout(800)
                app.shot("mesh-map-bridge")
                s["ok"] = s["listed"]

            with step("ai_send") as s:
                mcp = Mcp(relay.url, st["token"])
                init = mcp.start()
                s["server"] = (init.get("result") or {}).get("serverInfo")
                # The players this bridge may touch: discovery may not have seen them yet.
                s["add_player"] = {}
                for d in duts:
                    got = mcp.call("add_player", {"host": d.ip})
                    # This run erased the board, so its certificate is new; the bridge may
                    # remember the one from an earlier run.
                    new = re.search(r'trust_player \{player: "([0-9A-Fa-f:]{17})"', str(got))
                    if new:
                        mcp.call("trust_player", {"player": new[1]})
                        got = mcp.call("add_player", {"host": d.ip})
                    s["add_player"][d.label] = got
                r = mcp.call(
                    "mesh_send", {"message": {"type": "set_brightness", "brightness": 0.5}}
                )
                s["result"] = r
                s["ok"] = send_ok(r, len(duts))[0]
        finally:
            restore()

        ok, why = verdict(steps, len(duts))
        record["verdict"] = {"pass": ok, "reasons": why}
        record["elapsed_s"] = round(time.time() - t_start)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = ["# bridge_app_e2e", "", f"verdict: {'PASS' if ok else 'FAIL'} {why}", ""]
        for name, s in steps.items():
            lines.append(f"- {name}: {json.dumps(s, default=str)[:600]}")
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "bridge_app_e2e"))
    ap.add_argument("--units", nargs=2, default=None, help="2 C6 unit names (a = the app's)")
    ap.add_argument("--bridge-unit", default="pi-bridge-1")
    ap.add_argument("--expect-agent", default=None, help="fail unless the bridge runs this agent")
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--fxb", default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTint.fxb")
    )
    ap.add_argument("--web", default=os.environ.get("MESH_WEB_RUNFILE", "_main/web/ios_payload"))
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--bridge-relay-port", type=int, default=18787)
    ap.add_argument("--pair-timeout", type=float, default=90.0)
    ap.add_argument("--connect-timeout", type=float, default=90.0)
    ap.add_argument("--setup-timeout", type=float, default=120.0)
    ap.add_argument("--join-timeout", type=float, default=90.0)
    ap.add_argument("--search-rounds", type=int, default=1, help="bridge_search losses")
    ap.add_argument("--check-timeout", type=float, default=30.0)
    ap.add_argument("--add-timeout", type=float, default=150.0)
    ap.add_argument("--topology-timeout", type=float, default=40.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3600.0)
    ap.add_argument("--theme", choices=("light", "dark"), default="light")
    ap.add_argument("--shots", default=None)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/bridge_app_e2e")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
