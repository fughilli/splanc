#!/usr/bin/env python3
"""hitl-rig-mac-2 station keeper: a calm COIL between jobs, and demo runs while idle.

Two jobs, both through the reservation daemon so they never collide with real work:

* Ambient. Whenever no reservation holds the COIL (any unit that includes it), and it
  was held since the last time this ran, take the pin-only `coil` unit for a few
  seconds, put the reference map (./coil_reference.binpb, the cleaned CoilLamp map)
  back on the player if a run left another one there (./restore_map.py), and deploy
  ./ambient.fx (a slow, gentle breathing glow) with the Splanc
  agent CLI, so a released COIL rests on something calm instead of the last mapping
  pattern. Also on start-up.

* Demos. Within --demo-hours, when every unit has been free and the queue empty for
  --idle-min minutes and the last demo was at least --demo-every minutes ago, run a
  short real-camera mapping journey on the next phone+COIL unit in rotation, so people
  passing the bench see it working (the dashboard shows each phone live). Demos
  reserve at the lowest class (dev) as owner "station-demo", and yield: if anything
  else queues while one runs, the demo is stopped (SIGTERM, which releases its unit).
  iPhone demos need the iOS build server (--ios-build-port) and are skipped when it
  isn't answering.

Every action goes to ~/Library/Logs/hitl-station.jsonl.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")

ap = argparse.ArgumentParser()
ap.add_argument("--daemon", default="http://127.0.0.1:8087")
ap.add_argument("--coil-host", default="192.168.100.184")
# The agent targets EVERY player it has seen (its hub.json registry, mDNS) unless told
# otherwise; other people's lamps share this LAN. Always name the COIL explicitly.
ap.add_argument(
    "--coil-player", required=True, help="the COIL's player id (name or MAC) for --players"
)
ap.add_argument(
    "--checkout", default=f"{HOME}/splanc-demo", help="built splanc checkout (web, solver, agent)"
)
ap.add_argument("--node", default="node")
ap.add_argument("--bazelisk", default="bazelisk")
ap.add_argument("--ambient", default=os.path.join(HERE, "ambient.fx"))
ap.add_argument(
    "--reference-map",
    default=os.path.join(HERE, "coil_reference.binpb"),
    help="MappingBundle put back on the COIL when it goes idle; '' disables",
)
ap.add_argument("--idle-min", type=float, default=10.0)
ap.add_argument("--demo-every", type=float, default=20.0, help="minutes between demo starts")
ap.add_argument(
    "--demo-hours", default="8-20", help="local hours demos may start in, e.g. 8-20; 'off' disables"
)
ap.add_argument("--demo-timeout", type=float, default=600.0)
ap.add_argument("--demo-units", default="android-qr+coil,ios-16e+coil,android-2m+coil,ios-15+coil")
ap.add_argument("--ios-build-port", type=int, default=8098)
ap.add_argument("--poll", type=float, default=10.0)
args = ap.parse_args()

LOG = f"{HOME}/Library/Logs/hitl-station.jsonl"
DEMO_LOG = f"{HOME}/Library/Logs/hitl-station-demo.log"
OWNER_DEMO, OWNER_AMBIENT = "station-demo", "station-ambient"


def log(**kw):
    kw["t"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    with open(LOG, "a") as f:
        f.write(json.dumps(kw) + "\n")


def http(method: str, path: str, body: dict | None = None, timeout: float = 15.0):
    req = urllib.request.Request(
        args.daemon + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw) if raw.strip() else {}


def has_coil(u: dict) -> bool:
    return any(c.get("name") == "coil" for c in u.get("components", []))


def throwaway_key() -> str:
    d = tempfile.mkdtemp(prefix="station-key-")
    k = os.path.join(d, "k")
    subprocess.run(
        ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "station", "-f", k], check=True
    )
    pub = open(k + ".pub").read().strip()
    for f in (k, k + ".pub"):
        os.remove(f)
    os.rmdir(d)
    return pub


def apply_ambient() -> bool:
    """Hold the `coil` unit while the agent deploys the ambient effect."""
    try:
        r = http(
            "POST",
            "/reserve",
            {
                "owner": OWNER_AMBIENT,
                "ssh_public_key": throwaway_key(),
                "unit": "coil",
                "priority": "dev",
                "actor": "agent",
            },
        )
    except Exception as e:  # noqa: BLE001
        log(event="ambient-reserve-failed", error=str(e)[:200])
        return False
    rid = r.get("id")
    try:
        # Pin-only units start at once when free; give a queued one a short while.
        for _ in range(30):
            if http("GET", f"/reservation/{rid}").get("state") == "active":
                break
            time.sleep(1)
        else:
            log(event="ambient-not-started")
            return False
        map_ok = restore_map()
        agent = os.path.join(args.checkout, "bazel-bin/agent/dist-mcp/splanc-agent.mjs")
        # The player serves one TLS handshake at a time and its listener takes a moment
        # to re-arm after a client leaves (a phone that just let go): retry a refusal.
        for attempt in range(4):
            p = subprocess.run(
                [
                    args.node,
                    agent,
                    "--bundle-root",
                    os.path.join(args.checkout, "bazel-bin/agent/wasm"),
                    "--host",
                    args.coil_host,
                    "--no-mdns",
                    "--players",
                    args.coil_player,
                    "--quiet",
                    "deploy-effect",
                    "bench-idle",
                    "--file",
                    args.ambient,
                ],
                capture_output=True,
                text=True,
                timeout=120,
                env={**os.environ, "SPLANC_CONFIG_DIR": f"{HOME}/.config/splanc-station"},
            )
            ok = p.returncode == 0
            if ok or "can't reach" not in p.stdout + p.stderr:
                break
            time.sleep(5)
        log(
            event="ambient-applied" if ok else "ambient-failed",
            rc=p.returncode,
            out=(p.stdout + p.stderr)[-400:],
        )
        return ok and map_ok
    except Exception as e:  # noqa: BLE001
        log(event="ambient-failed", error=str(e)[:200])
        return False
    finally:
        try:
            http("POST", f"/reservation/{rid}/release")
        except Exception:  # noqa: BLE001
            pass


def restore_map() -> bool:
    """Put the reference map back if the player holds another (caller holds `coil`)."""
    if not args.reference_map:
        return True
    for attempt in range(4):
        p = subprocess.run(
            [
                os.environ.get("STATION_PYTHON", "python3"),
                os.path.join(HERE, "restore_map.py"),
                "--ws",
                f"wss://{args.coil_host}/ws",
                "--bundle",
                args.reference_map,
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if p.returncode == 0:
            break
        time.sleep(5)  # the listener re-arming after a client left: retry
    out = (p.stdout + p.stderr).strip()
    if p.returncode != 0 or "uploaded" in out:
        log(event="map-restored" if p.returncode == 0 else "map-restore-failed", out=out[-400:])
    return p.returncode == 0


def in_demo_hours(now: dt.datetime) -> bool:
    if args.demo_hours == "off":
        return False
    a, b = (int(x) for x in args.demo_hours.split("-"))
    return a <= now.hour < b


def ios_build_up() -> bool:
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{args.ios_build_port}/", timeout=3)
        return True
    except urllib.error.HTTPError:
        return True  # answering, just not at /
    except Exception:  # noqa: BLE001
        return False


def demo_cmd(unit: str) -> tuple[list[str], dict, str]:
    co = args.checkout
    if unit.startswith("android"):
        env = {
            **os.environ,
            "PYTHONPATH": f"{co}/pi/hitl/phone:{co}/pi/hitl/harness",
            "HITL_WEB_DIST_SRC": f"{co}/bazel-bin/web/dist",
            "HITL_SOLVER_WEB_SRC": f"{co}/bazel-bin/solver/solver_web",
        }
        return (
            [
                os.environ.get("STATION_PYTHON", "python3"),
                os.path.join(HERE, "demo_android.py"),
                "--server",
                args.daemon,
                "--unit",
                unit,
                "--owner",
                OWNER_DEMO,
                "--fixture-ws",
                f"wss://{args.coil_host}/ws",
            ],
            env,
            HERE,
        )
    return (
        [
            args.bazelisk,
            "run",
            "--host_compilation_mode=fastbuild",
            "//pi/hitl/phone:ios_reservation",
            "--",
            "--server",
            args.daemon,
            "--unit",
            unit,
            "--owner",
            OWNER_DEMO,
            # The repo's journey (iPhone IMU works, so its solve step is fine).
            "--journeys",
            "mapping_real",
            "--ble-mode",
            "virtual",
            "--device-ws",
            f"wss://{args.coil_host}/ws",
            "--build-port",
            str(args.ios_build_port),
            "--timeout",
            str(int(args.demo_timeout)),
        ],
        dict(os.environ),
        co,
    )


def main():
    units = [u for u in args.demo_units.split(",") if u]
    nxt = 0
    dirty = True  # apply the ambient look at start-up
    coil_free_since = time.time()
    ambient_retry_at = 0.0
    last_activity = time.time()  # don't demo the moment the service starts
    last_demo = 0.0
    demo: subprocess.Popen | None = None
    demo_unit, demo_t0 = "", 0.0
    # launchd stops us with SIGTERM: exit through the finally blocks, so a held `coil`
    # reservation is released rather than left holding the COIL.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    log(event="start", units=units, demo_hours=args.demo_hours)
    while True:
        now = time.time()
        try:
            st = http("GET", "/status", timeout=10)
        except Exception as e:  # noqa: BLE001
            log(event="daemon-unreachable", error=str(e)[:200])
            time.sleep(args.poll)
            continue
        active = [u for u in st.get("units", []) if u.get("active")]
        queued = st.get("queue_length", 0) or 0
        coil_held = [u for u in active if has_coil(u)]
        others = [u for u in active if u["active"].get("owner") not in (OWNER_DEMO, OWNER_AMBIENT)]

        if coil_held and not all(u["active"].get("owner") == OWNER_AMBIENT for u in coil_held):
            dirty, coil_free_since = True, now
        if others or queued:
            last_activity = now

        # A demo yields to anything else that wants the bench, and is bounded in time.
        if demo is not None:
            rc = demo.poll()
            if rc is not None:
                log(event="demo-done", unit=demo_unit, rc=rc, seconds=round(now - demo_t0))
                demo = None
            elif queued or others or now - demo_t0 > args.demo_timeout + 120:
                why = "yield" if (queued or others) else "timeout"
                log(event="demo-stopping", unit=demo_unit, why=why)
                try:
                    os.killpg(demo.pid, signal.SIGTERM)
                    demo.wait(timeout=60)
                except Exception:  # noqa: BLE001
                    try:
                        os.killpg(demo.pid, signal.SIGKILL)
                    except Exception:  # noqa: BLE001
                        pass
                demo = None
                last_activity = now

        if not coil_held and dirty and now - coil_free_since >= 5 and now >= ambient_retry_at:
            if apply_ambient():
                dirty = False
            else:
                ambient_retry_at = now + 120

        if (
            demo is None
            and units
            and in_demo_hours(dt.datetime.now())
            and not active
            and not queued
            and now - last_activity >= args.idle_min * 60
            and now - last_demo >= args.demo_every * 60
        ):
            for _ in range(len(units)):
                unit = units[nxt % len(units)]
                nxt += 1
                if unit.startswith("ios") and not ios_build_up():
                    log(event="demo-skipped", unit=unit, why="ios build server not answering")
                    continue
                argv, env, cwd = demo_cmd(unit)
                out = open(DEMO_LOG, "a")
                out.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} demo {unit}\n")
                out.flush()
                demo = subprocess.Popen(
                    argv,
                    env=env,
                    cwd=cwd,
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL,
                    start_new_session=True,
                )
                demo_unit, demo_t0, last_demo = unit, now, now
                log(event="demo-start", unit=unit)
                break
        time.sleep(args.poll)


if __name__ == "__main__":
    main()
