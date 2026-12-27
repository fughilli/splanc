"""HITL: a provisioned netstack player is back on the control link (wss) fast after a
reset, planned or not.

One DUT, one reservation: flash (--erase-fs) and wire-provision once, then reset it
`--rounds` times per mode and time, from the rig, reset -> DHCP lease and reset -> wss
welcome (rejoin_probe.py, shipped into the reservation):

  soft  `CLOCK RESTART` on the console: a firmware-initiated restart, which says goodbye
        to the AP first (the OTA handoff / resize / settings reboots take the same path);
  hard  the rig's chip reset (esptool): a crash or watchdog (RTC memory survives);
  cold  `WIFI COLD` then the chip reset: the stand-in for a power cut (nothing carried);
  gap   like cold, after --gap s held in ROM download mode (radio off): a lamp switched
        off for a while, or reflashed;
  deaf  like cold, with the next boot deaf to auth answers on its factory MAC (injected:
        the AP that holds a stale station): times the MAC-ladder fallback;
  improv  like cold, then the same network re-provisioned over BLE Improv (a central
        connected through the join): the field incident's path (relay_churn on rig-2).
        Timed from the reset to the Improv redirect, plus the first wss welcome after.

Modes alternate (soft, hard, cold, soft, ...) so each reset starts from the association the
previous one left behind. Each round's probe output (with the boot's serial) is printed
and saved under --log-dir. The verdict policy is fast_rejoin_core.grade.

Bounds (fast_rejoin_core.DEFAULT_BOUNDS) come from measurements on hitl-rig-2 (Pi 5
onboard brcmfmac AP) and hitl-rig-4 (USB dongle AP); see the PR / ctrldrop FINDINGS.

    bazel run //pi/hitl/harness:fast_rejoin -- --server http://hitl-rig-2:8087 --rounds 4
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import sys

import dut_console
import fast_rejoin_core as core


def _log(msg: str) -> None:
    print(msg, flush=True)


def _runfile(env_key: str) -> str | None:
    rel = os.environ.get(env_key)
    if not rel:
        return None
    try:
        from python.runfiles import runfiles

        return runfiles.Create().Rlocation(rel)
    except Exception:
        return None


def _ip_from_url(url: str) -> str | None:
    import re

    m = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", url or "")
    return m.group(1) if m else None


def _improv_round(res, probe, ip, ssid, password, args, provision_dut) -> dict:
    """Reset the DUT (nothing carried), then re-provision it over BLE Improv; time the
    reset -> redirect and the first wss welcome after it."""
    import time

    tty = '"${HITL_TTY:-/dev/ttyACM0}"'
    before = '"${HITL_ESPTOOL_BEFORE:-usb_reset}"'
    r: dict = {"mode": "improv", "ip_before": ip, "baseline": "ok"}
    t0 = time.monotonic()
    proc = res.ssh_serialized(
        f"{dut_console.raw_cmd(tty)}; {dut_console.write_cmd('WIFI COLD', tty)}; sleep 0.3; "
        f"esptool --port {tty} --before {before} --after hard_reset run",
        capture=True,
        timeout=60,
    )
    r["trigger_ok"] = proc.returncode == 0
    try:
        url = provision_dut(res, ssid, password, args.window, attempts=1)
    except Exception as e:  # HarnessError: the join never finished in the window
        r["improv_error"] = str(e)[:200]
        r["wss_s"] = None
        return r
    r["lease_s"] = round(time.monotonic() - t0, 3)
    r["lease_ip"] = _ip_from_url(url) or ip
    proc = res.ssh_serialized(
        f"python3 {shlex.quote(probe)} --mode check --ip {r['lease_ip']} --seconds 30",
        capture=True,
        timeout=60,
    )
    chk = core.parse_probe((proc.stdout or "") + (proc.stderr or ""))
    r["wss_s"] = None if chk.get("wss_s") is None else round(time.monotonic() - t0, 3)
    r["wss_after_improv_s"] = chk.get("wss_s")
    return r


def run(args) -> int:
    from hitl_client import Reservation
    from provision import (
        HarnessError,
        ensure_booted,
        provision_dut,
        setup_failed,
        wire_provision_dut,
    )

    bounds = dict(core.DEFAULT_BOUNDS)
    if args.soft_bound:
        bounds["soft"] = args.soft_bound
    if args.hard_bound:
        bounds["hard"] = args.hard_bound
        bounds["cold"] = args.hard_bound
        bounds["gap"] = args.hard_bound
    modes = [m for m in args.modes.split(",") if m]
    bounds = {m: bounds[m] for m in modes}
    res = Reservation(server=args.server, owner=args.owner, device=args.device)
    res.acquire()
    rounds: list[dict] = []
    try:
        creds = (args.wifi_ssid, args.wifi_pass) if args.wifi_ssid else res.wifi()
        if not creds:
            raise SystemExit("rig serves no AP (pass --wifi-ssid/--wifi-pass)")
        ssid, password = creds
        if not args.no_flash:
            res.scp_to([args.bundle])
            remote = f"{res.tmp}/{os.path.basename(args.bundle)}"
            proc = res.ssh_serialized(
                f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds 12",
                capture=True,
                timeout=400,
            )
            if proc.returncode != 0:
                return setup_failed(
                    "fast_rejoin",
                    f"flash failed rc={proc.returncode}",
                    (proc.stdout or "") + (proc.stderr or ""),
                )
            ensure_booted(res, (proc.stdout or "") + (proc.stderr or ""), 12)
        try:
            url = wire_provision_dut(res, ssid, password, args.prov_timeout)
        except HarnessError as e:
            return setup_failed("fast_rejoin", f"provisioning failed: {e}")
        ip = _ip_from_url(url)
        if not ip:
            return setup_failed("fast_rejoin", f"no DUT IP in the provisioning result {url!r}")
        _log(f"[fast_rejoin] provisioned at {ip}; {args.rounds} round(s) of {modes}")
        res.scp_to([args.probe])
        probe = f"{res.tmp}/{os.path.basename(args.probe)}"
        for i in range(args.rounds):
            for mode in modes:
                if mode == "improv":
                    r = _improv_round(res, probe, ip, ssid, password, args, provision_dut)
                    r["i"] = i
                    rounds.append(r)
                    _log("ROUND_JSON " + json.dumps(r))
                    ip = r.get("lease_ip") or ip
                    continue
                cmd = (
                    f"python3 {shlex.quote(probe)} --mode {mode} --ip {ip} "
                    f'--seconds {args.window:g} --port "${{HITL_TTY:-/dev/ttyACM0}}" '
                    f'--before "${{HITL_ESPTOOL_BEFORE:-usb_reset}}"'
                )
                proc = res.ssh_serialized(cmd, capture=True, timeout=args.window + args.gap + 90)
                out = (proc.stdout or "") + (proc.stderr or "")
                r = core.parse_probe(out)
                r["i"] = i
                rounds.append(r)
                serial = r.pop("serial", "")
                _log("ROUND_JSON " + json.dumps(r))
                if r.get("resends"):
                    _log(
                        f"[fast_rejoin] round {i} {mode}: the console missed a command, re-sent"
                        f" {r['resends']}x ({'lost' if r.get('injection_lost') else 'then acknowledged'})"
                    )
                if args.log_dir:
                    os.makedirs(args.log_dir, exist_ok=True)
                    with open(os.path.join(args.log_dir, f"round{i:02d}-{mode}.log"), "w") as f:
                        f.write(out)
                if r.get("wss_s") is None or r["wss_s"] > bounds[mode]:
                    _log(f"----- round {i} {mode} serial (slow or never back) -----")
                    _log(serial[-6000:])
                ip = r.get("wss_ip") or r.get("lease_ip") or ip
    finally:
        res.release()
    g = core.grade(rounds, bounds, min(args.rounds, args.min_rounds))
    # verdict_core judges the failure markers (the RESULT line's verdict=FAIL) only before
    # the first bench line: a lost console command alone is the bench's failure, but one
    # next to a real problem must not hide it, so then the bench lines come last.
    bench = [core.BENCH_PREFIX + b for b in g["bench"]]
    if not g["problems"]:
        for b in bench:
            _log(b)
    _log("FAST_REJOIN_JSON " + json.dumps(g))
    _log(core.result_line(res._unit, g))
    for p in g["problems"]:
        _log(f"  PROBLEM: {p}")
    if g["problems"]:
        for b in bench:
            _log(b)
    return 0 if g["verdict"] == "PASS" else 1


def main() -> None:
    ap = argparse.ArgumentParser(description="HITL: time to rejoin + wss after a reset")
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device")
    ap.add_argument("--bundle", default=_runfile("HITL_BUNDLE_RUNFILE"))
    ap.add_argument(
        "--probe",
        default=_runfile("REJOIN_PROBE_RUNFILE")
        or os.path.join(os.path.dirname(os.path.abspath(__file__)), "rejoin_probe.py"),
    )
    ap.add_argument("--no-flash", action="store_true")
    ap.add_argument("--wifi-ssid")
    ap.add_argument("--wifi-pass", default="")
    ap.add_argument("--modes", default="soft,hard,cold,gap,deaf,m4loss")
    ap.add_argument("--gap", type=float, default=40.0, help="gap mode: seconds off the air")
    ap.add_argument("--rounds", type=int, default=4, help="rounds per mode")
    ap.add_argument("--min-rounds", type=int, default=3, help="fewer graded rounds = FAIL")
    ap.add_argument("--window", type=float, default=90.0, help="per-round deadline (s)")
    ap.add_argument("--soft-bound", type=float, help="override the soft-reset wss bound (s)")
    ap.add_argument("--hard-bound", type=float, help="override the hard-reset wss bound (s)")
    ap.add_argument("--prov-timeout", type=float, default=240.0)
    ap.add_argument("--log-dir", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    args = ap.parse_args()
    if not args.bundle and not args.no_flash:
        raise SystemExit("no flash bundle (run via bazel run, or pass --bundle)")
    raise SystemExit(run(args))


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
