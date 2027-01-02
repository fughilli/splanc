"""The Splanc bridge joins a lamp mesh, on hardware (D-629; docs/design/hitl-bridge-unit.md
§5.1, protocol variant): the bridge DUT `pi-bridge-1` (a Pi running the pi3-hitl bridge
image, seeded on rig-1) and one C6 on the same rig's AP.

Holds one C6 and the bridge. The C6 is flashed with `:esp32c6_netstack_meshdev`,
wire-provisioned onto the rig AP and driven through the non-resetting serial bridge (every
line logged under --out). The admin side is //firmware/mesh:mesh_admin_tool, as in
mesh_join_admin / mesh_host_member. The bridge is reached over SSH (deploy key) through a
forward from its own reservation to its management Ethernet.

  form     the C6 gets the mesh id, the site secret and the admin key: a mesh of one
  wifi     the bridge joins the rig AP (its mesh is AP-anchored: the AP's channel). Its agent
           (splanc-bridge.service) is stopped for the run: an agent without the players
           allow-list (#918) would open sessions to every lamp on the shared AP, other
           reservations' C6s included. pimesh (splanc-mesh.service) is what joins.
  found    pimesh is asked to join the mesh by approval (`provision <mesh id> -`, what
           `splanc-bridge mesh join` sends once it has the id); it is not a member, and the
           gateway lists it as pending under the bridge's own key hash
  admit    the admin's grant unlocks the gateway's connection and it admits the bridge: the
           bridge joins over the radio, gets the keys, syncs the admin session
  control  rounds of mesh_send{set_brightness}: the bridge answers OK each
  radio    the bridge lists the gateway as a radio neighbour (RSSI), channel_ok
  leave    the bridge leaves; the rig AP profile is removed, the agent restarted; the C6
           leaves its mesh (both as found)

Writes results.json + results.md; exit 0 iff bridge_mesh_join_core.verdict passes.

    bazel run //pi/hitl/harness:bridge_mesh_join -- --server http://hitl-rig-1:8087 \\
        --out /tmp/bridge_mesh_join
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import secrets
import shlex
import subprocess
import sys
import threading
import time
from contextlib import ExitStack, contextmanager

import bridge_recovery
from bridge_mesh_join_core import bridge_neighbour, reservation_plan, verdict
from hitl_client import Reservation, _get
from hitl_mesh_apply_at_skew import TimeDut, _hello
from hitl_mesh_gateway import Gw, mesh_send
from hitl_mesh_join_admin import Tool, _b64, _unb64, admin_msg
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_host_member_core import host_status
from mesh_join_admin_core import admin_error, member_status, membership, send_error
from mesh_smoke_core import is_reset, render
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
KEY = os.environ.get("BRIDGE_DEPLOY_KEY") or os.path.join(
    os.environ.get("BUILD_WORKSPACE_DIRECTORY", "."), "pi/provisioning/secrets/deploy_key"
)
SOCK = "/run/splanc-mesh/mesh.sock"
TOKEN = "/var/lib/splanc-hitl/mesh-token"  # this harness's provisioner token, on the bridge
BRIGHT = (
    {"type": "set_brightness", "brightness": 0.55},
    {"type": "set_brightness", "brightness": 0.45},
)
# The bridge's Python (the image has no python3 on PATH; the CLI wrapper names its env).
PY = (
    'PY=$(grep -o "/nix/store/[^ ]*-env/bin/python3" '
    '"$(readlink -f "$(command -v splanc-bridge)")" | head -1)'
)


def _log(msg: str) -> None:
    print(f"[bridge_mesh_join] {msg}", flush=True)


class Bridge:
    """The bridge DUT over SSH (deploy key) through a local forward to its port 22."""

    def __init__(self, port: int) -> None:
        self.port = port

    def sh(
        self, cmd: str, timeout: float = 60.0, check: bool = False
    ) -> subprocess.CompletedProcess:
        argv = ["ssh", "-i", KEY, "-p", str(self.port)]
        for o in (
            "IdentitiesOnly=yes",
            "StrictHostKeyChecking=no",
            "UserKnownHostsFile=/dev/null",
            "LogLevel=ERROR",
            "ConnectTimeout=10",
            "BatchMode=yes",
        ):
            argv += ["-o", o]
        argv += ["root@127.0.0.1", cmd]
        return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=check)

    def mesh(self, line: str = "status") -> dict:
        """One pimesh control-socket line; the JSON reply ({} if none)."""
        py = (
            "import socket;s=socket.socket(socket.AF_UNIX);s.settimeout(5);"
            f"s.connect({SOCK!r});s.sendall({line!r}.encode()+b'\\n');b=b''\n"
            "while not b.endswith(b'\\n'):\n c=s.recv(65536)\n if not c: break\n b+=c\n"
            "print(b.decode())"
        )
        p = self.sh(f'{PY}; "$PY" -c {shlex.quote(py)}', timeout=30)
        return host_status(p.stdout or "")

    def wait_up(self, timeout: float) -> bool:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                if self.sh("true", timeout=20).returncode == 0:
                    return True
            except subprocess.TimeoutExpired:
                pass
            time.sleep(3.0)
        return False


def _features(server: str | None) -> list[str]:
    """The daemon's /status features ([] when unknown: no server named, or no answer)."""
    if not server:
        return []
    try:
        return list(_get(f"{server}/status").get("features") or [])
    except Exception:  # noqa: BLE001 — unknown: the plain order still works
        return []


def _hold_pair(stack: ExitStack, args: argparse.Namespace, record: dict):
    """The bridge and the C6, held so neither idles while the other queues
    (bridge_mesh_join_core.reservation_plan). Returns (bridge, c6) handles."""
    plan = reservation_plan(_features(args.server), args.unit, args.bridge_unit)
    record["reservation_plan"] = plan["mode"]
    if plan["mode"] == "shape":
        g = Reservation(
            server=args.server, owner=args.owner, sku="esp32c6", shape=plan["shape"], colocate=None
        )
        stack.enter_context(g)
        return g.members[1], g
    r = Reservation(server=args.server, owner=args.owner, device=args.unit, sku="esp32c6")
    stack.enter_context(r)
    rb = Reservation(server=args.server, owner=args.owner, device=args.bridge_unit, sku="pi-bridge")
    # Bounded: a bridge busy elsewhere ends the run instead of holding the C6 for hours.
    t = threading.Timer(
        args.bridge_wait_s, rb.abort, [f"the bridge stayed busy for {args.bridge_wait_s:.0f} s"]
    )
    t.start()
    try:
        stack.enter_context(rb)
    finally:
        t.cancel()
    return rb, r


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    tool = Tool(_runfile(args.tool))
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    record: dict = {"args": dict(vars(args)), "mesh_id": tool.new["mesh_id"]}
    phases: dict[str, dict] = {}
    t_start = time.time()

    with ExitStack() as stack:
        rb, r = _hold_pair(stack, args, record)
        addr = rb.ssh(
            'printf %s "${HITL_ADDRESS:-$HITL_DUT_ADDR}"', capture=True, timeout=30
        ).stdout.strip()
        # Every bridge test starts with the precheck: a sick or unreachable bridge goes
        # through its recovery ladder (rollback, netboot, PoE) first; still down is a
        # rig-down failure (bridge_recovery.BridgeDown), not this test's.
        record["precheck"] = bridge_recovery.ensure_healthy(rb, addr, KEY, args.bridge_unit)
        br = Bridge(stack.enter_context(rb.forward(addr, 22)))
        if not br.wait_up(120):
            raise SystemExit(f"[bridge_mesh_join] can't reach the bridge at {addr} over SSH")
        _log(f"reserved {rb._unit} ({rb.id}) at {addr}")
        _log(f"reserved {r._unit} ({r.id})")
        d = TimeDut(r, "a", args.out)
        d.url = ""
        stack.callback(d.close)
        wifi = r.wifi()
        if not wifi:
            raise SystemExit("[bridge_mesh_join] the rig serves no AP")
        ssid, psk = wifi

        @contextmanager
        def phase(name: str):
            t0 = time.monotonic()
            mark = d.mark()
            p = phases.setdefault(name, {})
            try:
                yield p
            except Exception as e:  # noqa: BLE001 — recorded, judged by verdict()
                record.setdefault("errors", {})[name] = repr(e)
                _log(f"{name}: FAILED {e!r}")
            p["seconds"] = round(time.monotonic() - t0, 1)
            p["resets"] = sum(1 for t in d.since(mark) if is_reset(t))
            p["render"] = render(d.since(mark))
            _log(f"{name}: {json.dumps(p, default=str)[:1500]}")

        def info() -> tuple[dict, list[str]]:
            for _ in (1, 2):
                m = d.mark()
                d.send("MESH INFO")
                try:
                    d.wait_raw(r"\[mesh\] infoend", 8.0, m)
                    return membership(d.since(m)), d.since(m)
                except TimeoutError:
                    continue
            return {}, []

        def wait_bridge(cond, timeout: float) -> dict:
            end = time.monotonic() + timeout
            s: dict = {}
            while time.monotonic() < end:
                s = br.mesh()
                if cond(s):
                    return s
                time.sleep(1.0)
            return s

        # The bridge as found: out of any mesh, its agent stopped (see the docstring).
        stack.callback(
            lambda: br.sh(
                "nmcli con delete hitl-ap >/dev/null 2>&1; systemctl start splanc-bridge.service",
                timeout=60,
            )
        )
        br.sh("systemctl stop splanc-bridge.service", timeout=60)
        # A fresh pimesh, as at boot (wlan0 not on the rig AP yet). It also drops the replay
        # windows an earlier run left: the C6s are flashed with their storage erased, so a
        # C6 the bridge met before restarts its frame counter and would read as a replay
        # ("too_old") until it caught up. A field lamp never rewinds its counter.
        br.sh("systemctl restart splanc-mesh.service", timeout=60)
        time.sleep(5.0)
        # A run that died mid-way leaves the bridge in its mesh, locked by the provisioner
        # token (it holds the admin key once synced): the token is kept on the bridge.
        st0 = br.mesh()
        if st0.get("mesh_id"):
            tok = br.sh(f"cat {TOKEN} 2>/dev/null", timeout=30).stdout.strip()
            record["stale_leave"] = br.mesh(f"leave {tok}".strip())
        record["bridge_before"] = {k: st0.get(k) for k in ("node", "phase", "mesh_id", "via")}

        # ---- the C6: flash (littlefs erased: no mesh state) + boot + AP + effect -------
        boot = _flash(r, bundle, "a")
        for _ in range(2):
            if ble_advertising(boot):
                break
            p = r.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
            boot = (p.stdout or "") + (p.stderr or "")
        with open(os.path.join(args.out, "flash-a.log"), "w") as f:
            f.write(boot)
        if not ble_advertising(boot):
            raise SystemExit("[bridge_mesh_join] the C6's app never came up")
        r.scp_to([os.path.join(_HERE, "mesh_serial_bridge.py")])
        d.proc = None
        d.start(args.bridge_seconds)

        def lease(since: int) -> None:
            d.ip = _wait_lease(d, since, args.lease_timeout)
            port = stack.enter_context(r.forward(d.ip, 443))
            d.url = f"wss://localhost:{port}/ws"
            _log(f"a ({r._unit}) leased {d.ip} (wss {d.url})")

        m0 = d.mark()
        d.send(f"PROV {ssid} {psk}", secret=True)
        lease(m0)
        asyncio.run(_load_effect(d.url, fxb, args.leds))
        if not d.alive():  # resized its LED buffers: a reboot before any mesh state
            m0 = d.mark()
            d.proc = None
            d.start(args.bridge_seconds)
            d.send(f"PROV {ssid} {psk}", secret=True)
            lease(m0)
        time.sleep(args.settle)
        record["unit"] = {"unit": r._unit, "ip": d.ip, "bridge": rb._unit}
        d.alone()
        st: dict = {"session": secrets.randbits(31) | 1}

        async def ws() -> Gw:
            return Gw(await _hello(d.url))

        try:

            async def form(p: dict) -> None:
                gw = await ws()
                _, rep = await gw.request(
                    admin_msg(
                        "provision",
                        mesh_id=tool.mesh_id,
                        site_secret=_b64(tool.new["site_secret"]),
                        admin_key=_b64(tool.new["admin_key"]),
                    )
                )
                p["error"] = admin_error(rep)
                await gw.close()
                end = time.monotonic() + args.form_timeout
                m: dict = {}
                while time.monotonic() < end:
                    m, _ = info()
                    if m.get("phase") == "member":
                        break
                    time.sleep(1.0)
                p["info"] = {k: m.get(k) for k in ("phase", "id", "epoch", "persist")}
                p["formed"] = p["error"] == "MESH_ADMIN_OK" and m.get("phase") == "member"
                st["gw_id"] = int(m.get("id", "0"), 16)
                d.paths_on()

            with phase("form") as p:
                asyncio.run(form(p))

            with phase("wifi") as p:
                q = shlex.quote
                br.sh(
                    "nmcli con delete hitl-ap >/dev/null 2>&1; "
                    f"nmcli con add type wifi ifname wlan0 con-name hitl-ap ssid {q(ssid)} "
                    f"wifi-sec.key-mgmt wpa-psk wifi-sec.psk {q(psk)} connection.autoconnect no "
                    "802-11-wireless.powersave 2 "
                    "ipv4.never-default yes ipv6.method disabled >/dev/null && "
                    "nmcli --wait 60 con up hitl-ap >/dev/null",
                    timeout=90,
                )
                s = br.sh("nmcli -t -f GENERAL.STATE dev show wlan0", timeout=30).stdout.strip()
                p["state"] = s
                p["associated"] = s.split(":", 1)[-1].startswith("100")
                p["ip"] = br.sh(
                    "ip -4 -o addr show dev wlan0 | awk '{print $4}'", timeout=30
                ).stdout.strip()
                if args.restart_mesh:
                    # Diagnostic: pimesh started before wlan0 associated (as at every boot);
                    # a restart registers its frames on the associated interface.
                    br.sh("systemctl restart splanc-mesh.service", timeout=60)
                    time.sleep(5.0)
                    p["mesh_restarted"] = True
                s0 = br.mesh()
                p["mesh"] = {k: s0.get(k) for k in ("via", "channel", "heard_channel", "phase")}

            with phase("found") as p:
                rep = br.mesh(f"provision {tool.mesh_id:08x} - 0")
                p["reply"] = {k: rep.get(k) for k in ("ok", "error", "node")}
                st["token"] = rep.get("token", "")
                br.sh(
                    f"mkdir -p {os.path.dirname(TOKEN)} && echo {st['token']} > {TOKEN}", timeout=30
                )
                s = wait_bridge(
                    lambda s: s.get("phase") in ("joining", "member"), args.found_timeout
                )
                p["bridge"] = {
                    k: s.get(k)
                    for k in ("node", "phase", "mesh_id", "firmware", "key_hash", "channel", "via")
                }
                p["asked"] = s.get("phase") == "joining" and s.get("mesh_id") == tool.mesh_id
                st["host_id"], st["host_key"] = s.get("node"), s.get("key_hash", "")
                end = time.monotonic() + args.found_timeout
                m: dict = {}
                hid = f"{st['host_id'] or 0:04x}"
                while time.monotonic() < end:
                    m, _ = info()
                    if hid in m.get("pending_keys", {}):
                        break
                    time.sleep(1.0)
                p["pending"] = m.get("pending_keys")
                pend = m.get("pending_keys", {}).get(hid, "")
                p["listed"] = bool(pend) and st["host_key"].startswith(pend)
                st["pend_key"] = pend
                time.sleep(args.unapproved_s)
                p["member_early"] = br.mesh().get("member") is True

            async def admit(p: dict) -> None:
                gw = await ws()
                st["gw"] = gw
                _, msg = await gw.request({"type": "get_mesh"})
                s = msg.get("state") or {}
                node, key = int(s.get("node", 0)), _unb64(s.get("deviceKey"))
                g = tool.grant(st["session"], node, key, int(s.get("meshS", 0)) + args.grant_ttl_s)
                _, rep = await gw.request(admin_msg("unlock", grant=base64.b64encode(g).decode()))
                p["unlock_error"] = admin_error(rep)
                _, rep = await gw.request(
                    admin_msg("admit", node=st["host_id"], key_hash=_b64(st["pend_key"]))
                )
                p["error"] = admin_error(rep)
                bs = wait_bridge(lambda s: s.get("member") is True, args.join_timeout)
                p["member"] = bs.get("member") is True
                end = time.monotonic() + args.sync_timeout
                p["synced"] = False
                op = 300
                while time.monotonic() < end and p["member"]:
                    op += 1
                    await gw.request(mesh_send(BRIGHT[0], op, timeout_ms=3000))
                    res = await gw.result(op, 6.0)
                    if (
                        member_status(res[1] if res else None).get(st["host_id"])
                        == "MESH_MEMBER_OK"
                    ):
                        p["synced"] = True
                        break
                    await asyncio.sleep(2.0)
                p["bridge"] = {k: bs.get(k) for k in ("phase", "member", "sync", "firmware")}

            async def control(p: dict) -> None:
                gw: Gw = st["gw"]
                hid = f"{st['host_id'] or 0:04x}"

                def c6_link() -> list[str]:
                    # The gateway's view of the bridge's link: its neighbour row (rx, tx_ok,
                    # tx_fail, retries; MESH NB) and the link and envelope totals (MESH
                    # STATS).
                    out: list[str] = []
                    for cmd, end in (("MESH NB", "nbend"), ("MESH STATS", "statsend")):
                        m = d.mark()
                        d.send(cmd)
                        try:
                            d.wait_raw(rf"\[mesh\] {end}", 8.0, m)
                        except TimeoutError:
                            out.append(f"{cmd}: no {end}")
                            continue
                        out += [
                            t.strip()
                            for t in d.since(m)
                            if f"[mesh] nb id={hid}" in t
                            or "[mesh] link " in t
                            or "[mesh] env " in t
                        ]
                    return out

                p["c6_link_before"] = c6_link()
                b0 = br.mesh()
                p["bridge_link_before"] = {k: b0.get(k) for k in ("link", "env", "mac", "id_mac")}
                hb = b0.get("stats", {})
                sends = []
                for i in range(args.rounds):
                    op = 400 + i
                    t0 = time.monotonic()
                    _, rep = await gw.request(mesh_send(BRIGHT[i % 2], op, timeout_ms=3000))
                    res = await gw.result(op, 6.0)
                    ms = member_status(res[1] if res else None)
                    # The bridge's own count of controls received, after each round: tells
                    # a request lost on the way to the bridge from a reply lost on the way
                    # back.
                    seen = br.mesh().get("stats", {}).get("controls")
                    sends.append(
                        {
                            "op": op,
                            "error": send_error(rep),
                            "bridge": ms.get(st["host_id"]),
                            "result_ms": round((res[0] - t0) * 1000, 1) if res else None,
                            "bridge_controls": seen,
                        }
                    )
                    await asyncio.sleep(max(0.0, args.round_gap - (time.monotonic() - t0)))
                p["sends"] = sends
                ok = sum(1 for s in sends if s["bridge"] == "MESH_MEMBER_OK")
                p["rounds"] = {"sent": len(sends), "ok": ok}
                b1 = br.mesh()
                p["bridge_link_after"] = {k: b1.get(k) for k in ("link", "env", "mac", "id_mac")}
                ha = b1.get("stats", {})
                p["applied"] = ha.get("controls", 0) - hb.get("controls", 0)
                p["refused"] = ha.get("refused", 0) - hb.get("refused", 0)
                p["c6_link_after"] = c6_link()

            async def flow() -> None:
                with phase("admit") as p:
                    await admit(p)
                with phase("control") as p:
                    await control(p)
                await st["gw"].close()

            asyncio.run(flow())
            with phase("radio") as p:
                s = br.mesh()
                p["neighbours"] = s.get("neighbours")
                p["neighbour"] = bridge_neighbour(s, st.get("gw_id", -1))
                p["channel"], p["heard_channel"] = s.get("channel"), s.get("heard_channel")
                p["channel_ok"] = s.get("channel_ok")
                p["members_heard"] = s.get("members_heard")
                record["bridge_status"] = s
        finally:
            with phase("leave") as p:
                rep = br.mesh(f"leave {st.get('token', '')}".strip())
                if rep.get("ok"):
                    br.sh(f"rm -f {TOKEN}", timeout=30)
                p["reply"] = rep
                p["left"] = rep.get("ok") is True
                log = br.sh("journalctl -u splanc-mesh -b --no-pager -n 400", timeout=60)
                with open(os.path.join(args.out, "bridge-mesh.log"), "w") as f:
                    f.write(log.stdout or "")
                try:
                    if not d.alive():
                        d.start(args.bridge_seconds)
                    p["gw_left"] = d.cmd("MESH LEAVE", "ok", 6.0) is not None
                    time.sleep(1.5)
                except Exception as e:  # noqa: BLE001
                    p["gw_left"] = repr(e)

        ok, why = verdict(phases)
        if record.get("errors"):
            ok, why = False, why + [f"phase {k} raised {v}" for k, v in record["errors"].items()]
        record.update({"phases": phases, "verdict": {"pass": ok, "reasons": why}})
        record["elapsed_s"] = round(time.time() - t_start)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = ["# bridge_mesh_join", "", f"verdict: {'PASS' if ok else 'FAIL'} {why}", ""]
        for name, p in phases.items():
            lines.append(f"- {name}: {json.dumps(p, default=str)[:600]}")
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        if not ok:
            _log(f"serial log (a, {r._unit}): {d.log.name}")
            _log(f"bridge mesh log: {os.path.join(args.out, 'bridge-mesh.log')}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "bridge_mesh_join"))
    ap.add_argument("--unit", default=None, help="the C6 unit (any free one by default)")
    ap.add_argument("--bridge-unit", default="pi-bridge-1")
    ap.add_argument(
        "--bridge-wait-s",
        type=float,
        default=900.0,
        help="without shaped reservations: how long to wait for the bridge once the C6 is held",
    )
    ap.add_argument(
        "--restart-mesh",
        action="store_true",
        help="restart splanc-mesh after the bridge joins the AP (diagnostic)",
    )
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "MESH_BUNDLE_RUNFILE",
            "_main/firmware/player_app/esp32c6_netstack_meshdev_flashbundle.tar",
        ),
    )
    ap.add_argument(
        "--tool",
        default=os.environ.get("MESH_ADMIN_TOOL_RUNFILE", "_main/firmware/mesh/mesh_admin_tool"),
    )
    ap.add_argument(
        "--fxb", default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTint.fxb")
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=40.0)
    ap.add_argument("--found-timeout", type=float, default=60.0)
    ap.add_argument("--unapproved-s", type=float, default=8.0)
    ap.add_argument("--join-timeout", type=float, default=60.0)
    ap.add_argument("--sync-timeout", type=float, default=60.0)
    ap.add_argument("--grant-ttl-s", type=int, default=12 * 3600)
    ap.add_argument("--rounds", type=int, default=8)
    ap.add_argument("--round-gap", type=float, default=1.2)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3000.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/bridge_mesh_join")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
