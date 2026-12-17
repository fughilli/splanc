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
    ap.add_argument("--rollback-s", type=float, default=ROLLBACK_S)
    ap.add_argument("--netboot-s", type=float, default=NETBOOT_S)
    a = ap.parse_args()
    with Reservation(server=a.server, owner=a.owner, device=a.unit, sku="pi-bridge") as res:
        addr = res.ssh(
            'printf %s "${HITL_ADDRESS:-$HITL_DUT_ADDR}"', capture=True, timeout=30
        ).stdout.strip()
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
