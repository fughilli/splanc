"""A host member through a C6 gateway's IP leg, on hardware (docs/design/mesh-pi-transport.md
§2.6): what the host player on a Mac does with `--mesh-gateway`, with the rig's reservation
container standing in for the Mac. `--host player` (default): a static aarch64
`player_host --engine firmware` (what the voxel cube runs), checked over its own wss
(brightness, deck A's effect, the time base). `--host pimesh`: `pimesh serve --gateway`
(the same member code, `splanc_mesh_linux::bridge::IpMember`, with a logging fixture,
checked over its control socket).

Holds one C6 DUT, flashes `:esp32c6_netstack_meshdev`, wire-provisions it onto the rig AP,
loads `meshTint`, and drives its console through the non-resetting bridge (every line logged
under --out: a failure comes with the DUT's serial log). The admin side is
//firmware/mesh:mesh_admin_tool (as in mesh_join_admin); everything reaches the gateway over
wss as the app's messages:

  form     the DUT gets the mesh id, the site secret and the admin key: a mesh of one
  found    the host member starts in the container (static aarch64) pointed at the
           DUT's address: it asks for the mesh (the IP hello), asks to join by approval,
           and is not a member; the gateway lists it as pending under the host's key hash
  admit    the admin's grant unlocks the gateway's connection and it admits the host: the
           host joins, gets the keys, syncs the admin session
  control  rounds of mesh_send{set_brightness}: the host answers OK and applied each
  effect   mesh_send{submit_effect: meshTint}: the host answers OK, its fixture got it
  epoch    set_time_base on the gateway's session: the host's fixture gets the time base
  leave    the host stops; the DUT leaves its mesh (the rig as found)

Writes results.json + results.md; exit 0 iff mesh_host_member_core.verdict passes.

    bazel run //pi/hitl/harness:mesh_host_member -- --server http://<rig>:8087 \\
        --out /tmp/mesh_host_member
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import secrets
import shlex
import sys
import time
from contextlib import ExitStack, contextmanager

from hitl_client import Reservation
from hitl_mesh_apply_at_skew import TimeDut, _hello, _rpc
from hitl_mesh_gateway import Gw, mesh_send
from hitl_mesh_join_admin import Tool, _b64, _unb64, admin_msg
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_host_member_core import host_log_status, host_status, ip_leg, ip_peers, verdict
from mesh_join_admin_core import admin_error, member_status, membership, send_error
from mesh_smoke_core import is_reset, render
from provision import ble_advertising
from sync import best_sample, sync_sample

_HERE = os.path.dirname(os.path.abspath(__file__))
HM = "/tmp/hostmesh"
HOST_PORT = 8443
BRIGHT = (
    {"type": "set_brightness", "brightness": 0.55},
    {"type": "set_brightness", "brightness": 0.45},
)


def submit(effect_id: str, fxb: bytes) -> dict:
    """A submit_effect (as hitl_mesh_effect sends it)."""
    return {
        "type": "submit_effect",
        "effect_id": effect_id,
        "fxb": base64.b64encode(fxb).decode("ascii"),
        "activate": True,
        "deck": 0,
    }


def _log(msg: str) -> None:
    print(f"[mesh_host_member] {msg}", flush=True)


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the bridge owns the tty and logs every line
    bundle = _runfile(args.bundle)
    player = args.host == "player"
    host_bin = _runfile(args.player_host if player else args.pimesh)
    tool = Tool(_runfile(args.tool))
    with open(_runfile(args.fxb), "rb") as fh:
        fxb = fh.read()
    record: dict = {"args": dict(vars(args)), "mesh_id": tool.new["mesh_id"]}
    phases: dict[str, dict] = {}
    t_start = time.time()

    with ExitStack() as stack:
        r = Reservation(server=args.server, owner=args.owner, device=args.unit, sku="esp32c6")
        stack.enter_context(r)
        _log(f"reserved {r._unit} ({r.id})")
        d = TimeDut(r, "a", args.out)
        d.url = ""
        stack.callback(d.close)
        wifi = r.wifi()
        if not wifi:
            raise SystemExit("[mesh_host_member] the rig serves no AP")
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

        def host(cmd: str = "status") -> dict:
            if player:
                return host_log_status(
                    r.ssh(f"cat {HM}/host.log", capture=True, timeout=30).stdout or ""
                )
            py = (
                "import socket;s=socket.socket(socket.AF_UNIX);s.settimeout(5);"
                f"s.connect('{HM}/mesh.sock');s.sendall({cmd!r}.encode()+b'\\n');b=b''\n"
                "while not b.endswith(b'\\n'):\n c=s.recv(65536)\n if not c: break\n b+=c\n"
                "print(b.decode())"
            )
            p = r.ssh(f"python3 -c {shlex.quote(py)}", capture=True, timeout=30)
            return host_status(p.stdout or "")

        def wait_host(cond, timeout: float) -> dict:
            end = time.monotonic() + timeout
            s: dict = {}
            while time.monotonic() < end:
                s = host()
                if cond(s):
                    return s
                time.sleep(1.0)
            return s

        # ---- flash (littlefs erased: no mesh state) + boot + AP + effect ------------------
        boot = _flash(r, bundle, "a")
        for _ in range(2):
            if ble_advertising(boot):
                break
            p = r.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
            boot = (p.stdout or "") + (p.stderr or "")
        with open(os.path.join(args.out, "flash-a.log"), "w") as f:
            f.write(boot)
        if not ble_advertising(boot):
            raise SystemExit("[mesh_host_member] the DUT's app never came up")
        r.scp_to([os.path.join(_HERE, "mesh_serial_bridge.py")])
        r.ssh(f"mkdir -p {HM}", timeout=30)
        r.scp_to([host_bin], f"{HM}/")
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
        record["unit"] = {"unit": r._unit, "ip": d.ip}
        d.alone()
        st: dict = {"session": secrets.randbits(31) | 1}

        async def engine_state() -> dict:
            """The host player's engine, over its own wss (player mode): the welcome's
            brightness and time base, and deck A's effect."""
            sock = await _hello(st["host_url"])
            async with sock:
                w = await _rpc(
                    sock, {"type": "hello", "client": "hitl", "app_version": "1"}, ("welcome",)
                )
                e = await _rpc(
                    sock, {"type": "get_effect_uniforms", "deck": 0}, ("effect_uniforms",), 8.0
                )
            return {
                "brightness": w.get("brightness"),
                "time_base_ms": w.get("time_base_ms", w.get("timeBaseMs")),
                "effect_id": e.get("effect_id") or e.get("effectId"),
            }

        async def ws() -> Gw:
            return Gw(await _hello(d.url))

        async def get_state(gw: Gw) -> dict:
            _, msg = await gw.request({"type": "get_mesh"})
            return msg.get("state") or {}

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

            with phase("found") as p:
                # The host member: our own address (a host player uses its welcome MAC).
                mac = "02:" + ":".join(f"{b:02x}" for b in secrets.token_bytes(5))
                if player:
                    # The host player itself, on the firmware engine (what the cube runs).
                    argv = [f"{HM}/player_host", "--engine", "firmware", "--output", "null"]
                    argv += ["--leds", str(args.leds), "--serve-port", str(HOST_PORT), "--no-mdns"]
                    argv += [
                        "--name",
                        "hitl-host",
                        "--state-dir",
                        f"{HM}/state",
                        "--mesh-gateway",
                        d.ip,
                    ]
                else:
                    argv = [f"{HM}/pimesh", "serve", "none", "--gateway", d.ip, "--state-dir"]
                    argv += [f"{HM}/state", "--socket", f"{HM}/mesh.sock", "--mac", mac]
                # Detached (its own session: it outlives this ssh), stderr to the log.
                py = (
                    f"import os,subprocess;os.chmod({argv[0]!r},0o755);"
                    f"p=subprocess.Popen({argv!r},stdout=open('{HM}/host.log','w'),"
                    "stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL,start_new_session=True);"
                    f"open('{HM}/pid','w').write(str(p.pid))"
                )
                r.ssh(f"python3 -c {shlex.quote(py)}", timeout=30)
                if player:
                    port = stack.enter_context(r.forward("127.0.0.1", HOST_PORT))
                    st["host_url"] = f"wss://localhost:{port}/ws"
                s = wait_host(lambda s: s.get("phase") in ("joining", "member"), args.found_timeout)
                p["host"] = {
                    k: s.get(k) for k in ("node", "phase", "mesh_id", "firmware", "key_hash")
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
                # The host player logs no key hash: there, its node id stands for it.
                p["listed"] = bool(pend) and (player or st["host_key"].startswith(pend))
                st["pend_key"] = pend
                time.sleep(args.unapproved_s)
                p["member_early"] = host().get("member") is True

            async def admit(p: dict) -> None:
                gw = await ws()
                st["gw"] = gw
                s = await get_state(gw)
                node, key = int(s.get("node", 0)), _unb64(s.get("deviceKey"))
                g = tool.grant(st["session"], node, key, int(s.get("meshS", 0)) + args.grant_ttl_s)
                _, rep = await gw.request(admin_msg("unlock", grant=base64.b64encode(g).decode()))
                p["unlock_error"] = admin_error(rep)
                _, rep = await gw.request(
                    admin_msg("admit", node=st["host_id"], key_hash=_b64(st["pend_key"]))
                )
                p["error"] = admin_error(rep)
                hs = wait_host(lambda s: s.get("member") is True, args.join_timeout)
                p["member"] = hs.get("member") is True
                # Synced: the gateway's relayed control is answered (control proves it); a
                # first round here, retried until the session is synced.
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
                p["host"] = {k: hs.get(k) for k in ("phase", "member", "sync", "neighbours")}

            async def control(p: dict) -> None:
                gw: Gw = st["gw"]
                hb = host().get("stats", {})
                sends = []
                for i in range(args.rounds):
                    op = 400 + i
                    t0 = time.monotonic()
                    _, rep = await gw.request(mesh_send(BRIGHT[i % 2], op, timeout_ms=3000))
                    res = await gw.result(op, 6.0)
                    ms = member_status(res[1] if res else None)
                    sends.append(
                        {
                            "op": op,
                            "error": send_error(rep),
                            "host": ms.get(st["host_id"]),
                            "result_ms": round((res[0] - t0) * 1000, 1) if res else None,
                        }
                    )
                    await asyncio.sleep(max(0.0, args.round_gap - (time.monotonic() - t0)))
                p["sends"] = sends
                ok = sum(1 for s in sends if s["host"] == "MESH_MEMBER_OK")
                p["rounds"] = {"sent": len(sends), "ok": ok}
                if player:
                    es = await engine_state()
                    p["engine"] = es
                    want = BRIGHT[(len(sends) - 1) % 2]["brightness"]
                    hit = abs(float(es.get("brightness") or -1) - want) < 1e-3
                    p["applied"], p["refused"] = (ok if hit else 0), 0
                else:
                    ha = host().get("stats", {})
                    p["applied"] = ha.get("controls", 0) - hb.get("controls", 0)
                    p["refused"] = ha.get("refused", 0) - hb.get("refused", 0)

            async def effect(p: dict) -> None:
                gw: Gw = st["gw"]
                before = host().get("stats", {}).get("applied", 0)
                op = 0x600
                _, rep = await gw.request(
                    mesh_send(submit("hosttint", fxb), op, timeout_ms=12000), 10.0
                )
                res = await gw.result(op, 25.0)
                p["error"] = send_error(rep)
                p["members"] = {
                    str(k): v for k, v in member_status(res[1] if res else None).items()
                }
                p["host_status"] = member_status(res[1] if res else None).get(st["host_id"])
                await asyncio.sleep(2.0)
                if player:
                    es = await engine_state()
                    p["engine"] = es
                    p["applied"] = int(es.get("effect_id") == "hosttint")
                else:
                    p["applied"] = host().get("stats", {}).get("applied", 0) - before

            async def epoch(p: dict) -> None:
                gw: Gw = st["gw"]
                before = host().get("stats", {}).get("time_base", 0)
                tb0 = (await engine_state()).get("time_base_ms") if player else None
                samples = []
                for _ in range(args.pings):
                    t0 = time.time() * 1000.0
                    _, pong = await gw.request({"type": "time_sync_ping", "t0": t0})
                    samples.append(sync_sample(t0, pong["t1"], pong["t2"], time.time() * 1000.0))
                best = best_sample(samples)
                dev_epoch = int(round(time.time() * 1000.0 + best.offset_ms + 1500))
                await gw.request({"type": "set_time_base", "epoch_ms": dev_epoch})
                if not player:
                    hs = wait_host(lambda s: s.get("stats", {}).get("time_base", 0) > before, 20.0)
                    p["time_base"] = hs.get("stats", {}).get("time_base", 0) - before
                if player:
                    # The engine's time base moves to the new epoch (the log notes only
                    # the first one).
                    end = time.monotonic() + 20.0
                    es = await engine_state()
                    while es.get("time_base_ms") in (None, tb0) and time.monotonic() < end:
                        await asyncio.sleep(1.0)
                        es = await engine_state()
                    p["engine"], p["engine_before"] = es, tb0
                    p["time_base"] = int(es.get("time_base_ms") not in (None, tb0))

            async def flow() -> None:
                with phase("admit") as p:
                    await admit(p)
                with phase("control") as p:
                    await control(p)
                with phase("effect") as p:
                    await effect(p)
                with phase("epoch") as p:
                    await epoch(p)
                await st["gw"].close()

            asyncio.run(flow())
            with phase("ip") as p:
                m, lines = info()
                p.update({k: v for k, v in ip_leg(lines).items()})
                p["peer"] = ip_peers(lines)
                p["stack"] = {k: v for k, v in m.items() if k.startswith(("stack_", "heap_"))}
        finally:
            # Leave the rig as found: the host stopped, the DUT out of its mesh.
            with phase("leave") as p:
                r.ssh(f"kill $(cat {HM}/pid) 2>/dev/null", timeout=30)
                hl = r.ssh(f"cat {HM}/host.log", capture=True, timeout=30)
                with open(os.path.join(args.out, "host-member.log"), "w") as f:
                    f.write(hl.stdout or "")
                try:
                    if not d.alive():
                        d.start(args.bridge_seconds)
                    p["left"] = d.cmd("MESH LEAVE", "ok", 6.0) is not None
                    time.sleep(1.5)
                except Exception as e:  # noqa: BLE001
                    p["left"] = repr(e)

        ok, why = verdict(phases)
        if record.get("errors"):
            ok, why = False, why + [f"phase {k} raised {v}" for k, v in record["errors"].items()]
        record.update({"phases": phases, "verdict": {"pass": ok, "reasons": why}})
        record["elapsed_s"] = round(time.time() - t_start)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        lines = ["# mesh_host_member", "", f"verdict: {'PASS' if ok else 'FAIL'} {why}", ""]
        for name, p in phases.items():
            lines.append(f"- {name}: {json.dumps(p, default=str)[:600]}")
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write("\n".join(lines) + "\n")
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        if not ok:
            _log(f"serial log (a, {r._unit}): {d.log.name}")
            _log(f"host member log: {os.path.join(args.out, 'host-member.log')}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_host_member"))
    ap.add_argument("--unit", default=None, help="the C6 unit (any free one by default)")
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
        "--host",
        choices=("pimesh", "player"),
        default=os.environ.get("MESH_HOST", "player"),
        help="the host member: pimesh serve --gateway, or player_host --engine firmware",
    )
    ap.add_argument(
        "--player-host",
        default=os.environ.get("PLAYER_HOST_RUNFILE", "_main/pi/player_rs/musl/player_host"),
    )
    ap.add_argument(
        "--pimesh", default=os.environ.get("PIMESH_RUNFILE", "_main/pi/mesh_radio/pimesh")
    )
    ap.add_argument(
        "--fxb", default=os.environ.get("MESH_FXB_RUNFILE", "_main/pi/hitl/harness/meshTint.fxb")
    )
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument("--form-timeout", type=float, default=40.0)
    ap.add_argument("--found-timeout", type=float, default=40.0)
    ap.add_argument("--unapproved-s", type=float, default=8.0)
    ap.add_argument("--join-timeout", type=float, default=40.0)
    ap.add_argument("--sync-timeout", type=float, default=40.0)
    ap.add_argument("--grant-ttl-s", type=int, default=12 * 3600)
    ap.add_argument("--rounds", type=int, default=8)
    ap.add_argument("--round-gap", type=float, default=1.2)
    ap.add_argument("--pings", type=int, default=15)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3000.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_host_member")
    )
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
