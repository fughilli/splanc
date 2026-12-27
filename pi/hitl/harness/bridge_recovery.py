"""Bring the bridge DUT (pi-bridge-1) back without hands (docs/design/hitl-bridge-unit.md
§4.4). The ladder, cheapest first:

  1. rollback  the bridge's own tryboot trial and health check roll a bad system back by
               themselves (up to ~7 min: 300 s health timeout, then a reboot). Wait for SSH.
  2. netboot   a card that no longer boots netboots from rig-1, which rewrites it with the
               known-good image (§2.4). That only happens on a boot, by itself; the sign of it
               is a bridge that answers ping (the recovery stage 1 has the LAN) but not SSH.
               While that holds, wait for the rewrite and the reboot.
  3. poe       still down: power-cycle its PoE port (poe_switch, port 1 only). A cold boot
               re-enters 1 and 2: a firmware or kernel hang gets another boot, a card that
               can't be read netboots. Wait again.

Still down after 3 means hands: the caller fails the test as rig-down (owner rule) and names
the unit. Every probe runs from the reservation's container on rig-1 (the bridge and the
switch are on the rack LAN).

    bazel run //pi/hitl/harness:bridge_recover -- --server http://hitl-rig-1:8087 [--poe-now]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass

import poe_switch

ROLLBACK_S = 480.0
NETBOOT_S = 900.0
POE_OFF_S = 10.0


@dataclass
class Probe:
    ping: bool
    ssh: bool


def next_step(done: list[str], p: Probe) -> str:
    """What to do next, given the steps already taken and what the bridge answers now:
    'up', a step name ('rollback' | 'netboot' | 'poe') or 'hands'."""
    if p.ssh:
        return "up"
    if "rollback" not in done:
        return "rollback"
    if "netboot" not in done and "poe" not in done and p.ping:
        return "netboot"
    if "poe" not in done:
        return "poe"
    return "hands"


def _log(msg: str) -> None:
    print(f"[bridge_recovery] {msg}", flush=True)


def probe(res, addr: str) -> Probe:
    """The recovery stage 1's mark and the sshd banner, from the reservation's container.
    The container has no ping. `ping` here means a TCP connect to a closed port answered with
    a reset: the recovery stage 1 has an address and no firewall, so it resets; the booted
    bridge's firewall drops the probe (silence), and a dead one has no route."""
    if not all(c.isalnum() or c in ".:-" for c in addr):
        raise ValueError(f"bad address {addr!r}")
    cmd = (
        f"timeout 4 bash -c 'exec 3<>/dev/tcp/{addr}/1' 2>&1 | grep -q refused && echo PING; "
        f"timeout 6 bash -c 'exec 3<>/dev/tcp/{addr}/22; head -c4 <&3' 2>/dev/null; true"
    )
    try:
        out = res.ssh(cmd, capture=True, timeout=30).stdout or ""
    except Exception:  # noqa: BLE001 — the rig itself; the caller's wait judges it
        out = ""
    return Probe(ping="PING" in out, ssh="SSH-" in out)


def wait_ssh(
    res, addr: str, timeout: float, every: float = 10.0, while_ping: bool = False
) -> Probe:
    """Poll until SSH answers or timeout; with while_ping, also stop as soon as ping stops."""
    end = time.monotonic() + timeout
    p = probe(res, addr)
    while not p.ssh and time.monotonic() < end:
        if while_ping and not p.ping:
            break
        time.sleep(every)
        p = probe(res, addr)
    return p


def poe_cycle(res, off_s: float = POE_OFF_S, env_file: str | None = None) -> dict:
    """One PoE cycle of the bridge's port, through a forward to the switch."""
    user, pw = poe_switch.load_creds(env_file)
    with res.forward(poe_switch.SWITCH_ADDR, 80) as port:
        with poe_switch.Switch(f"http://127.0.0.1:{port}", user, pw) as sw:
            return poe_switch.cycle(sw, off_s, log=_log)


def recover(
    res,
    addr: str,
    rollback_s: float = ROLLBACK_S,
    netboot_s: float = NETBOOT_S,
    env_file: str | None = None,
    start: list[str] | None = None,
) -> dict:
    """Walk the ladder until the bridge answers SSH. Returns {"up": bool, "steps": [...]}."""
    done: list[str] = list(start or [])
    steps: list[dict] = []
    t0 = time.monotonic()
    p = probe(res, addr)
    while True:
        step = next_step(done, p)
        if step in ("up", "hands"):
            break
        rec: dict = {"step": step, "t": round(time.monotonic() - t0)}
        _log(f"{addr}: {step} (ping={p.ping} ssh={p.ssh})")
        if step == "rollback":
            p = wait_ssh(res, addr, rollback_s)
        elif step == "netboot":
            p = wait_ssh(res, addr, netboot_s, while_ping=True)
        else:
            try:
                rec["poe"] = poe_cycle(res, env_file=env_file)
                p = wait_ssh(res, addr, rollback_s + netboot_s)
            except Exception as e:  # noqa: BLE001 — recorded; the ladder ends in hands
                # No credentials (CI today), the switch refused or is unreachable: nothing
                # was power-cycled, so there is nothing to wait for.
                rec["error"] = repr(e)
                _log(f"poe cycle failed: {e!r}")
                p = probe(res, addr)
        rec.update({"ping": p.ping, "ssh": p.ssh, "s": round(time.monotonic() - t0)})
        steps.append(rec)
        done.append(step)
    out = {"up": p.ssh, "steps": steps, "seconds": round(time.monotonic() - t0)}
    _log(json.dumps(out, default=str))
    return out


# ---- precheck: every bridge HITL test starts here ------------------------------------------

# What a usable bridge DUT runs (the HITL image's health units and the mesh and agent).
REQUIRED_UNITS = (
    "sshd.service",
    "NetworkManager.service",
    "splanc-hitl-reach.service",
    "splanc-mesh.service",
    "splanc-bridge.service",
)
REBOOT_SETTLE_S = 20.0
REBOOT_S = 240.0  # a Pi 3 is back on SSH in about 45 s; a cold PoE boot took 55 s


class BridgeDown(SystemExit):
    """The bridge DUT is down after its whole recovery ladder: a rig-down failure (owner
    rule), named so the CI verdict reports RIG_DOWN (verdict_core `bridge_down`)."""


class BridgeKeyMissing(SystemExit):
    """The bridge's deploy key isn't where this run looks for it: a setup error in the
    run, not a down bridge. Raised before any recovery step, which would all need the key."""


class BridgeKeyRefused(SystemExit):
    """The bridge answers SSH but refuses this run's key: a key setup problem, not a down
    bridge. No recovery runs (a reboot can't change it, and a netboot puts back the golden
    card, which may predate the key); the message says how to put the key back."""


def key_refused_message(unit: str, key: str, rung: str | None = None) -> str:
    after = f" after its recovery ({rung})" if rung else ""
    return (
        f"[bridge_recovery] FAIL: {unit} answers SSH{after} but refuses the key {key}. "
        "Its root logins come from /var/lib/splanc-ssh/authorized_keys (kept across reboots "
        "and updates) and from the -hitl image; a bridge put back from rig-1's netboot "
        "recovery image has the golden card, which may predate the bridge test key (D-967). "
        f"Put it back: in a reservation of {unit}, log in with the rig deploy key and append "
        "pi/bridge/image/hitl/bridge_test_key.pub to /var/lib/splanc-ssh/authorized_keys "
        "(install -d -m 700 /var/lib/splanc-ssh first). For good: re-seed rig-1's recovery "
        "image from a commit that has that .pub (pi/hitl/scripts/seed-bridge-recovery.sh; a "
        "rig host change, owner approval). Not checking or recovering it further."
    )


def key_refused(res, addr: str, key: str) -> bool:
    """True when the bridge's sshd answers and turns this key down (publickey refused)."""
    import subprocess

    try:
        with res.forward(addr, 22) as port:
            argv = ["ssh", "-i", key, "-p", str(port)]
            for o in (
                "IdentitiesOnly=yes",
                "StrictHostKeyChecking=no",
                "UserKnownHostsFile=/dev/null",
                "ConnectTimeout=10",
                "BatchMode=yes",
                "PasswordAuthentication=no",
            ):
                argv += ["-o", o]
            p = subprocess.run(
                argv + ["root@127.0.0.1", "true"], capture_output=True, text=True, timeout=40
            )
            return p.returncode != 0 and "Permission denied" in (p.stderr or "")
    except Exception:  # noqa: BLE001 — unreachable: not a refusal
        return False


def key_problem(key: str) -> str:
    """Why `key` can't be used to log in to the bridge, or "" if it can (it is a readable
    file). The default is pi/provisioning/secrets/deploy_key under the workspace, which is
    gitignored: a fresh worktree has none."""
    if not key or not os.path.isfile(key):
        return f"the bridge deploy key is not at {key or '(empty path)'}"
    if not os.access(key, os.R_OK):
        return f"the bridge deploy key at {key} is not readable"
    return ""


def health(ssh_up: bool, units: dict[str, str] | None) -> tuple[str, list[str]]:
    """'healthy' | 'unhealthy' (SSH answers, a required unit isn't active, or its state
    couldn't be read) | 'unreachable' (no SSH), with the reasons."""
    if not ssh_up:
        return "unreachable", ["no SSH banner on port 22"]
    if units is None:
        return "unhealthy", ["SSH answers but the unit states couldn't be read"]
    bad = [f"{u} {units.get(u, 'unknown')}" for u in REQUIRED_UNITS if units.get(u) != "active"]
    return ("unhealthy", bad) if bad else ("healthy", [])


def precheck_plan(state: str) -> list[str]:
    """What the precheck does before the test: nothing for a healthy bridge; the ladder for
    an unreachable one; a reboot first for a reachable but unhealthy one (it re-enters the
    boot path: a pending trial resolves, failed units start again), then the ladder."""
    return {"healthy": [], "unreachable": ["ladder"], "unhealthy": ["reboot", "ladder"]}[state]


def recovered_by(after: str, steps: list[dict]) -> str:
    """The rung that made the bridge healthy: 'reboot' when the reboot did; after the
    ladder, its first step that ended with SSH up, or 'transient' when SSH was back
    before the ladder waited at all."""
    if after == "reboot":
        return "reboot"
    for s in steps:
        if s.get("ssh"):
            return s["step"]
    return "transient"


def _units_cmd() -> str:
    return "systemctl is-active " + " ".join(REQUIRED_UNITS) + "; true"


def parse_units(out: str) -> dict[str, str] | None:
    """`systemctl is-active A B ...` (one state per line, in order) as {unit: state}."""
    lines = [x.strip() for x in (out or "").splitlines() if x.strip()]
    if len(lines) != len(REQUIRED_UNITS):
        return None
    return dict(zip(REQUIRED_UNITS, lines))


def bridge_ssh(res, addr: str, cmd: str, key: str, timeout: float = 60.0) -> str | None:
    """Run cmd on the bridge as root (deploy key), through a forward from the reservation;
    None when it can't."""
    import subprocess

    try:
        with res.forward(addr, 22) as port:
            argv = ["ssh", "-i", key, "-p", str(port)]
            for o in (
                "IdentitiesOnly=yes",
                "StrictHostKeyChecking=no",
                "UserKnownHostsFile=/dev/null",
                "LogLevel=ERROR",
                "ConnectTimeout=10",
                "BatchMode=yes",
            ):
                argv += ["-o", o]
            p = subprocess.run(
                argv + ["root@127.0.0.1", cmd], capture_output=True, text=True, timeout=timeout
            )
            return p.stdout if p.returncode == 0 else None
    except Exception:  # noqa: BLE001 — unreachable or the rig: judged by the caller
        return None


def check(res, addr: str, key: str) -> tuple[str, list[str]]:
    """The bridge's health now; 'key_refused' when sshd answers but turns the key down."""
    if not probe(res, addr).ssh:
        return health(False, None)
    out = bridge_ssh(res, addr, _units_cmd(), key)
    if out is None and key_refused(res, addr, key):
        return "key_refused", ["sshd refuses this key"]
    return health(True, parse_units(out or ""))


def ensure_healthy(
    res,
    addr: str,
    key: str,
    unit: str = "pi-bridge-1",
    rollback_s: float = ROLLBACK_S,
    netboot_s: float = NETBOOT_S,
    env_file: str | None = None,
) -> dict:
    """The precheck every bridge HITL test starts with: healthy, go on; else recover it
    (precheck_plan) and check again. Still not healthy: BridgeDown, a rig-down failure.
    Logs which rung recovered it.

    A missing deploy key fails at once (BridgeKeyMissing), with no recovery: without it
    every unit check, and the reboot, fail, so the bridge would look unhealthy and end up
    reported RIG DOWN while it was fine (a run from a worktree, 2026-12-19)."""
    problem = key_problem(key)
    if problem:
        raise BridgeKeyMissing(
            f"[bridge_recovery] FAIL: {problem}; set BRIDGE_DEPLOY_KEY (or --key) to the "
            f"deploy key. Not checking or recovering {unit}: every step needs the key."
        )
    state, why = check(res, addr, key)
    if state == "key_refused":
        _log(f"precheck {unit} at {addr}: key refused")
        raise BridgeKeyRefused(key_refused_message(unit, key))
    plan = precheck_plan(state)
    rec: dict = {"initial": state, "reasons": why, "plan": plan}
    _log(f"precheck {unit} at {addr}: {state} {why}")
    if not plan:
        rec.update({"final": state, "recovered_by": None})
        return rec
    steps: list[dict] = []
    final, fwhy, rung = state, why, None
    for action in plan:
        # Each action, then check again: the first that leaves the bridge healthy is the
        # rung that recovered it, and nothing after it runs.
        if action == "reboot":
            bridge_ssh(res, addr, "systemctl reboot", key, timeout=30)
            time.sleep(REBOOT_SETTLE_S)
            wait_ssh(res, addr, REBOOT_S)
        else:
            out = recover(res, addr, rollback_s, netboot_s, env_file)
            steps = out["steps"]
            rec["ladder"] = out
        final, fwhy = check(res, addr, key)
        _log(f"precheck {unit}: after {action}: {final} {fwhy}")
        if final == "key_refused":
            raise BridgeKeyRefused(key_refused_message(unit, key, recovered_by(action, steps)))
        if final == "healthy":
            rung = recovered_by(action, steps)
            break
    rec.update({"final": final, "final_reasons": fwhy, "recovered_by": rung})
    if final != "healthy":
        _log(json.dumps(rec, default=str))
        raise BridgeDown(
            f"[bridge_recovery] RIG DOWN: bridge DUT {unit} is down after its recovery ladder "
            f"({final}: {'; '.join(fwhy)}; steps {[s['step'] for s in steps]}). Needs hands."
        )
    _log(f"precheck {unit}: recovered by {rung} ({state} -> healthy)")
    return rec


def main() -> int:
    from hitl_client import Reservation

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "bridge_recover"))
    ap.add_argument("--unit", default="pi-bridge-1")
    ap.add_argument("--env-file", default=None)
    ap.add_argument(
        "--poe-now",
        action="store_true",
        help="skip the waits: one PoE cycle, then wait for SSH (the hardware check of the cycle)",
    )
    ap.add_argument(
        "--precheck",
        action="store_true",
        help="what every bridge HITL test starts with: check, recover if needed, log the rung",
    )
    ap.add_argument(
        "--key",
        default=os.environ.get("BRIDGE_DEPLOY_KEY")
        or os.path.join(
            os.environ.get("BUILD_WORKSPACE_DIRECTORY", "."), "pi/provisioning/secrets/deploy_key"
        ),
    )
    ap.add_argument("--rollback-s", type=float, default=ROLLBACK_S)
    ap.add_argument("--netboot-s", type=float, default=NETBOOT_S)
    a = ap.parse_args()
    with Reservation(server=a.server, owner=a.owner, device=a.unit, sku="pi-bridge") as res:
        addr = res.ssh(
            'printf %s "${HITL_ADDRESS:-$HITL_DUT_ADDR}"', capture=True, timeout=30
        ).stdout.strip()
        if a.precheck:
            rec = ensure_healthy(res, addr, a.key, a.unit, a.rollback_s, a.netboot_s, a.env_file)
            print(json.dumps(rec, default=str))
            return 0
        if a.poe_now:
            before = probe(res, addr)
            _log(f"{addr} before: ping={before.ping} ssh={before.ssh}")
            t0 = time.monotonic()
            rec = poe_cycle(res, env_file=a.env_file)
            # The bridge must drop (proof the port is the bridge's), then come back.
            gone = wait_ssh(res, addr, 0)
            _log(f"right after the cycle: ping={gone.ping} ssh={gone.ssh}")
            out = recover(res, addr, a.rollback_s, a.netboot_s, a.env_file, start=["poe"])
            out.update(
                {"poe": rec, "dropped": not gone.ssh, "total_s": round(time.monotonic() - t0)}
            )
            print(json.dumps(out, default=str))
            return 0 if out["up"] and out["dropped"] else 1
        out = recover(res, addr, a.rollback_s, a.netboot_s, a.env_file)
        print(json.dumps(out, default=str))
        return 0 if out["up"] else 1


if __name__ == "__main__":
    sys.exit(main())
