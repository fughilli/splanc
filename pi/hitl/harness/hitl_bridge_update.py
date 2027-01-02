"""A bridge system update through the real updater, on hardware (D-840; docs/design/
hitl-bridge-unit.md §5): the bridge DUT `pi-bridge-1` installs a given system with
`splanc-hitl-ota` (TEST-signed channel built on the DUT: signature check, tryboot trial,
health check, commit or automatic rollback) and this harness checks the outcome.

  --expect commit    a good system: it commits, the bridge boots it, its agent runs
  --expect rollback  a deliberately broken twin (toplevel-pi3-hitl-bad-*): the bridge comes
                     back by itself on the system it had, which remembers the twin as bad

With --cut-power-at the bridge loses its power at its PoE port in the middle of the update:
  download  --expect intact: it starts the system it had, and the same update installs on
            the next run
  trial     --expect rollback: the new system's first boot was interrupted before it was
            confirmed, so the bridge goes back to the one it had. It also remembers the new
            one as bad, good or not.
  --expect refused   a system the bridge remembers as bad: it is not installed. Two ways out:
                     the same content built from another commit (another store path), or
                     --forget-bad, which removes the updater's state as one can over SSH.

The install runs in a transient unit on the DUT (it reboots into the trial; SSH drops), and
this harness polls the updater state until the result is final. A bridge still unreachable
at the end goes through its recovery ladder (bridge_recovery) and the run fails.

For the 1.5.0 release, from a copy of 1.4.0 with the test key (its image.json names agent
1.8.2, which is what --expect-from looks for), each part ending on a known system:
  1. --install <pi3-hitl-bad-bridge-unit from the 1.5.0 tree> --expect rollback
     (--expect-from 1.8.2): back on 1.4.0 by itself
  2. --install <pi3-hitl 1.5.0> --cut-power-at download --expect intact: still on 1.4.0
  3. --install <pi3-hitl 1.5.0> --cut-power-at trial --expect rollback: back on 1.4.0
  4. --install <pi3-hitl 1.5.0> --expect refused: what the bridge's owner would see now
  5. --install <pi3-hitl 1.5.1: 1.5.0 from another commit> --expect commit: the way out
  6. --install <pi3-hitl 1.4.0 copy> --expect commit, then
     --install <pi3-hitl 1.5.0> --forget-bad --expect commit: the way out over SSH, and the
     system for bridge_mesh_join and bridge_app_e2e
  7. --install <golden pi3-hitl> --expect commit: the bridge as found

    bazel run //pi/hitl/harness:bridge_update -- --server http://hitl-rig-1:8087 \\
        --install /nix/store/...-nixos-system-... --expect commit --out /tmp/bridge_update
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
import time
from contextlib import ExitStack

import bridge_recovery
from bridge_update_core import cut_now, parse_state, refused, settled, verdict
from hitl_bridge_mesh_join import KEY, Bridge
from hitl_client import Reservation

STATE = "/var/lib/splanc-system-update/state.json"
STATUS = "/run/splanc-system-update/status.json"
UNIT = "splanc-hitl-ota-run"
# During a download cut the DUT serves the update to itself this slowly, so that the cut
# lands inside the download (splanc-hitl-ota, nix/hitl.nix).
CUT_RATE = 4_000_000  # bytes/s


def _log(msg: str) -> None:
    print(f"[bridge_update] {msg}", flush=True)


def snapshot(br: Bridge) -> dict:
    """What the bridge runs now and what its updater says ({reachable: False} if down)."""
    try:
        p = br.sh(
            f"readlink -f /run/current-system; echo ---; cat {STATE} 2>/dev/null; echo ---; "
            "cat /etc/splanc-bridge/image.json 2>/dev/null; echo ---; "
            "systemctl is-active splanc-bridge.service; echo ---; "
            f"systemctl is-active {UNIT}.service 2>/dev/null; echo ---; "
            f"cat {STATUS} 2>/dev/null; echo ---; cat /proc/sys/kernel/random/boot_id",
            timeout=30,
        )
    except subprocess.TimeoutExpired:
        return {"reachable": False}
    if p.returncode != 0 and not p.stdout:
        return {"reachable": False}
    parts = (p.stdout or "").split("---\n")
    parts += [""] * (7 - len(parts))
    st = parse_state(parts[1])
    try:
        image = json.loads(parts[2] or "{}")
    except ValueError:
        image = {"raw": parts[2].strip()}
    return {
        "reachable": True,
        "current": parts[0].strip(),
        "state": st,
        "bad": st.get("bad") or [],
        "image": image,
        "agent_active": parts[3].strip() == "active",
        "ota_unit": parts[4].strip(),
        "status": parse_state(parts[5]),
        "boot": parts[6].strip(),
    }


def forget_bad(br: Bridge) -> None:
    """What someone with SSH access can do about a refused version: remove the updater's
    state, its list of bad systems included. The updater starts a new one."""
    p = br.sh(f"rm -f {STATE} && sync", timeout=30)
    if p.returncode != 0:
        raise SystemExit(f"[bridge_update] couldn't remove the updater's state: {p.stderr}")
    _log("the updater's state is removed")


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    version = args.version or f"0.0.{int(time.time())}"
    record: dict = {"args": dict(vars(args)), "version": version}
    t0 = time.monotonic()
    with ExitStack() as stack:
        rb = Reservation(
            server=args.server, owner=args.owner, device=args.bridge_unit, sku="pi-bridge"
        )
        stack.enter_context(rb)
        addr = rb.ssh(
            'printf %s "${HITL_ADDRESS:-$HITL_DUT_ADDR}"', capture=True, timeout=30
        ).stdout.strip()
        # The start may be a system from before the mesh program (1.4.0 has none), and the
        # updater doesn't need it.
        bridge_recovery.REQUIRED_UNITS = tuple(
            u for u in bridge_recovery.REQUIRED_UNITS if u != "splanc-mesh.service"
        )
        record["precheck"] = bridge_recovery.ensure_healthy(rb, addr, KEY, args.bridge_unit)
        br = Bridge(stack.enter_context(rb.forward(addr, 22)))
        if not br.wait_up(120):
            raise SystemExit(f"[bridge_update] can't reach the bridge at {addr} over SSH")
        before = snapshot(br)
        record["before"] = before
        _log(f"before: {before.get('current')} {json.dumps(before.get('image'))[:200]}")
        if args.expect_from and args.expect_from not in json.dumps(before.get("image")):
            raise SystemExit(
                f"[bridge_update] the bridge doesn't run {args.expect_from}: {before.get('image')}"
            )
        top = args.install.rstrip("/")
        if args.forget_bad:
            forget_bad(br)
            before = record["before"] = snapshot(br)
        since = float(((before.get("state") or {}).get("last_result") or {}).get("at") or 0)
        q = shlex.quote
        slow = (
            f"--setenv=SPLANC_HITL_OTA_RATE={CUT_RATE} " if args.cut_power_at == "download" else ""
        )
        p = br.sh(
            f"systemctl reset-failed {UNIT}.service 2>/dev/null; "
            f"systemd-run --unit={UNIT} --collect --property=Type=exec {slow}"
            f"/run/current-system/sw/bin/splanc-hitl-ota {q(args.install)} {q(version)}",
            timeout=60,
        )
        record["start"] = (p.stdout + p.stderr).strip()
        if p.returncode != 0:
            raise SystemExit(f"[bridge_update] couldn't start the install: {record['start']}")
        _log(f"installing {args.install} as {version}")
        result, last, seen, cut = "", {}, [], None
        end = time.monotonic() + args.timeout
        while time.monotonic() < end:
            s = snapshot(br)
            if s.get("reachable"):
                last = s
                phase = ((s["state"].get("last_result") or {}).get("result"), s.get("ota_unit"))
                if not seen or seen[-1] != phase:
                    seen.append(phase)
                    _log(f"state {phase} booted {s['current']}")
                result = settled(s["state"], version, since)
                if args.expect == "refused" and refused(before, s):
                    break
                if result:
                    break
                if (
                    cut
                    and "poe" in cut
                    and args.cut_power_at == "download"
                    and s["boot"] != cut["boot"]
                ):
                    break  # back up; an interrupted download leaves no result to wait for
                if args.cut_power_at and not cut and cut_now(args.cut_power_at, s, top):
                    cut = {"boot": s["boot"], "status": s["status"], "booted": s["current"]}
                    _log(f"cutting the power during the {args.cut_power_at}: {s['status']}")
                    try:
                        cut["poe"] = bridge_recovery.poe_cycle(rb)
                    except Exception as e:  # noqa: BLE001 — the update goes on; the run fails
                        cut["error"] = repr(e)
                        _log(f"the power was not cut: {e!r}")
                    continue
            # The moment to cut at is short; look more often until it has come.
            time.sleep(2.0 if args.cut_power_at and not cut else args.poll)
        # The agent starts a while after boot: give it a moment.
        if result or cut or args.expect == "refused":
            time.sleep(args.settle)
            agent_by = time.monotonic() + 120
            while True:
                s = snapshot(br)
                last = s if s.get("reachable") else last
                if s.get("agent_active") or time.monotonic() > agent_by:
                    break
                time.sleep(args.poll)
        after = dict(last)
        after.update({"result": result, "toplevel": top})
        after.update({"cut_at": args.cut_power_at, "cut": cut})
        after["reachable"] = bool(last.get("reachable")) and br.wait_up(30)
        record["after"] = after
        record["timeline"] = seen
        if not after["reachable"]:
            # The run failed; the bridge must not stay down for the next test.
            record["recovery"] = bridge_recovery.ensure_healthy(rb, addr, KEY, args.bridge_unit)
        try:
            log = br.sh(
                f"journalctl -u {UNIT} -u splanc-system-update-confirm -b -1 --no-pager -n 300; "
                f"journalctl -u {UNIT} -u splanc-system-update-confirm -b --no-pager -n 300",
                timeout=60,
            )
            with open(os.path.join(args.out, "bridge-update.log"), "w") as f:
                f.write(log.stdout or "")
        except subprocess.TimeoutExpired:
            pass
        ok, why = verdict(args.expect, before, after)
        record["verdict"] = {"pass": ok, "reasons": why}
        record["elapsed_s"] = round(time.monotonic() - t0)
        with open(os.path.join(args.out, "results.json"), "w") as f:
            json.dump(record, f, indent=1, default=str)
        with open(os.path.join(args.out, "results.md"), "w") as f:
            f.write(
                f"# bridge_update ({args.expect})\n\nverdict: {'PASS' if ok else 'FAIL'} {why}\n\n"
                f"- before: {before.get('current')}\n- after: {after.get('current')} "
                f"({result or 'no final result'})\n- timeline: {seen}\n"
                f"- elapsed: {record['elapsed_s']} s\n"
            )
        _log(f"RESULT {'PASS' if ok else 'FAIL'} {why}")
        return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "bridge_update"))
    ap.add_argument("--bridge-unit", default="pi-bridge-1")
    ap.add_argument("--install", required=True, help="the system's toplevel store path")
    ap.add_argument("--expect", required=True, choices=("commit", "rollback", "intact", "refused"))
    ap.add_argument(
        "--cut-power-at",
        choices=("download", "trial"),
        help="power-cycle the bridge at its PoE port at this moment of the update",
    )
    ap.add_argument(
        "--forget-bad",
        action="store_true",
        help="first remove the updater's state, with its list of bad systems",
    )
    ap.add_argument("--expect-from", default=None, help="fail unless image.json names this")
    ap.add_argument("--version", default=None, help="the release version (default 0.0.<now>)")
    ap.add_argument("--timeout", type=float, default=40 * 60.0)
    ap.add_argument("--poll", type=float, default=10.0)
    ap.add_argument("--settle", type=float, default=20.0)
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/bridge_update")
    )
    args = ap.parse_args()
    if args.expect == "intact" and args.cut_power_at != "download":
        ap.error("--expect intact goes with --cut-power-at download")
    if args.cut_power_at == "download" and args.expect != "intact":
        ap.error("--cut-power-at download goes with --expect intact")
    if args.cut_power_at == "trial" and args.expect != "rollback":
        ap.error("--cut-power-at trial goes with --expect rollback")
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
