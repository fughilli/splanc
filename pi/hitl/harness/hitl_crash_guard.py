"""HITL check: a lamp in a crash loop that safe settings don't cure stays reachable (#1974).

The update loader answers over Bluetooth and joins the stored Wi-Fi. So (safe_start_core.h,
SafeStart::begin):

  a. no stored Wi-Fi: one loader visit, as in (b). The loader answers over Bluetooth and is
     told over it to give the lamp back; the app is then rescued over Bluetooth, without a
     second visit. If the order can't be given (the rig's Bluetooth adapter stays taken), the
     visit must still end by itself; if it is given, that is left to (b), and the log says so;
  b. stored Wi-Fi out of reach, Bluetooth usable before each crash: one loader visit, back by
     itself after 5 minutes, then the app only, rescued over Bluetooth;
  c. stored Wi-Fi out of reach, a crash before Bluetooth is up: loader visits without end;
     once the network is there, the loader answers over Wi-Fi.

The dev image's fault 6 crashes 30 s after setup in every start (safe ones too) while the
stored LED count is the armed one: a setting no safe start leaves off, so the rescue is the
user's, over Bluetooth, in one window: a new LED count, and the lamp must start cleanly with it
after the crash. Fault 5 crashes before anything is up.

In (c) the network "coming back" is the loader being given the rig's network on its wired
console: the rig's AP can't be switched off for one board.

Two holds, each under 30 minutes:  --phases a b   and   --phases c
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import secrets
import shlex
import sys
import time
from contextlib import ExitStack

import safe_start_gate_core as core
from hitl_safe_start import Console, Gate, _runfile, restore

HERE = os.path.dirname(os.path.abspath(__file__))
HANDOVER = r"\[ota\] crash loop: handing over to the loader"
LOADER_UP = r"serving: fs="
LOADER_ENTRY = r"\[loader\] recovery: reason=(\w+)"
FAULT6 = r"\[safe\] fault 6"
START = r"\[boot\] reset_reason="
LOADER_IDLE_S = 300  # idle_return.h
LOADER_RETURNS = r"\[loader\] nothing going on: returning to the app"
WINDOW_S = 30  # fault 6: the crash this long after setup
# The rig's Bluetooth adapter is shared: other tests hold it for up to a minute or so. In the
# loader there is time to wait for it (each hello gives it another 5 minutes); this is the
# whole time for one step's tries, well inside those 5 minutes.
LOADER_STEP_S = 200
RESCUE_STARTS = 10  # starts that may pass while the adapter is taken by others


def _log(s: str) -> None:
    print(f"[crash-guard] {s}", flush=True)


def count(con: Console, pattern: str, t0: float) -> int:
    return sum(1 for x in con.since(t0) if re.search(pattern, x))


def wait_count(con: Console, pattern: str, n: int, timeout: float, t0: float) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if count(con, pattern, t0) >= n:
            return True
        time.sleep(0.5)
    return False


def adapter_busy(r: dict) -> bool:
    """The exchange never began: another test on the rig held the Bluetooth adapter."""
    return "RigBusy" in str(r.get("error", ""))


class Guard(Gate):
    heal = ""  # an .ota without the fault, for (c)

    def exchange(self, frame: bytes, lock_wait: float = 20) -> dict:
        rt = self.res.tmp
        p = self.res.ssh(
            f"PYTHONPATH={rt} python3 {rt}/hitl_ble_player.py exchange "
            f"--frames-b64 {base64.b64encode(frame).decode()} --address {shlex.quote(self.ble)} "
            f"--timeout 25 --find-seconds 25 --lock-wait {lock_wait:g}",
            capture=True,
            timeout=100 + lock_wait,
        )
        for line in reversed((p.stdout or "").splitlines()):
            if line.startswith("{"):
                return json.loads(line)
        return {"ok": False, "error": (p.stderr or "")[-300:]}

    def rescue(self, what: str, leds: int, tries: int = 3) -> None:
        """Within one start's window: a new LED count over Bluetooth; then the lamp must start
        without the fault, with that count saved."""
        import ota_core as oc

        frame = oc.client(set_hardware_config=oc.pb.SetHardwareConfig(channel=0, led_count=leds))
        done = False
        i = -1
        for _ in range(RESCUE_STARTS):  # a start with the adapter taken is not one of the tries
            if i + 1 >= tries:
                break
            t0 = time.monotonic()
            if not wait_count(self.con, START, 1, 120, t0):
                break
            t_boot = time.monotonic()
            r = self.exchange(frame)
            took = time.monotonic() - t_boot
            if adapter_busy(r):
                _log(f"{what}: rescue not sent, {took:.1f} s after the boot: {r.get('error')}")
                continue
            i += 1
            crashed = count(self.con, FAULT6, t_boot) > 0
            _log(
                f"{what}: rescue try {i + 1}: ok={r.get('ok')} {took:.1f} s after the boot "
                f"(crash in between: {crashed}) {r.get('error', '')}"
            )
            if r.get("ok"):
                done = True
                break
        if not self.check(done, f"{what}: Bluetooth answers and takes the rescue in one window"):
            return
        # Saved: the next start (the fault's crash, or the lamp's own restart for the count)
        # runs past the window without the fault, with the new count.
        t1 = time.monotonic()
        time.sleep(WINDOW_S + 40)
        self.check(count(self.con, FAULT6, t1 + 5) == 0, f"{what}: no crash after the rescue")
        m = self.con.ask("SAFE", r"\[safe\] active=\d fault=\d+ len=(-?\d+)", 20)
        self.check(
            m is not None and int(m.group(1)) == leds,
            f"{what}: the new LED count is saved ({m.group(1) if m else '?'})",
        )

    def arm(self, kind: int, nowhere: bool) -> None:
        if nowhere:  # a stored network that doesn't exist (throwaway name and password)
            ssid = "splanc-nowhere-" + secrets.token_hex(3)
            self.check(
                self.con.ask(f"SAFE WIFI {ssid} {secrets.token_hex(8)}", r"stored network set", 30)
                is not None,
                "a stored network out of reach",
            )
        self.check(
            self.con.ask(f"SAFE FAULT {kind}", rf"fault={kind}", 30) is not None,
            f"fault {kind} armed",
        )

    def no_wifi(self) -> None:
        what = "a: no stored Wi-Fi"
        _log(f"--- {what}")
        self.arm(6, nowhere=False)
        t0 = time.monotonic()
        self.restart()
        if not self.check(
            wait_count(self.con, HANDOVER, 1, 8 * (WINDOW_S + 15), t0),
            f"{what}: one loader visit after 6 failed starts",
        ):
            return
        t_ld = time.monotonic()
        self.check(wait_count(self.con, LOADER_UP, 1, 60, t_ld), f"{what}: the loader runs")
        if not self.loader_over_ble(what):
            return
        t_back = time.monotonic()
        self.rescue(what, 120)
        self.check(count(self.con, HANDOVER, t_back) == 0, f"{what}: no second loader visit")

    def loader_over_ble(self, what: str) -> bool:
        """The loader answers over Bluetooth, and gives the lamp back when asked to."""
        import ota_core as oc

        hello = oc.client(hello=oc.pb.Hello(client="crash_guard", app_version="1"))
        back = oc.client(ota_reboot=oc.pb.OtaReboot(target=oc.pb.OtaReboot.TARGET_APP))
        r = self.loader_tries(hello, f"{what}: hello", lambda r: bool(r.get("ok")))
        arm, w = oc.server(base64.b64decode(r["replies_b64"][0])) if r.get("ok") else ("", None)
        ok = arm == "welcome" and oc.in_loader(w)
        got = arm or r.get("error") or "no reply"
        if not self.check(ok, f"{what}: the loader answers over Bluetooth ({got})"):
            return False
        t0 = time.monotonic()
        # The restart can take the link with it: the console decides, not the reply.
        r = self.loader_tries(
            back,
            f"{what}: back to the app",
            lambda r: not adapter_busy(r) and wait_count(self.con, START, 1, 20, t0),
        )
        started = count(self.con, START, t0) > 0
        by_itself = count(self.con, LOADER_RETURNS, t0) > 0
        why = " (never sent: the rig's Bluetooth adapter was taken)" if adapter_busy(r) else ""
        told = self.check(
            started and not by_itself, f"{what}: back in the app when told so over Bluetooth{why}"
        )
        if told:
            _log(f"{what}: NOT CHECKED here: the loader's own return after 5 minutes (b checks it)")
        elif not started:
            # Whatever kept the order from it, the lamp must not stay in the loader.
            back_by_itself = wait_count(self.con, START, 1, LOADER_IDLE_S + 60, t0)
            self.check(
                back_by_itself,
                f"{what}: back in the app by itself ({time.monotonic() - t0:.0f} s after the hello)",
            )
        return told

    def loader_tries(self, frame: bytes, what: str, done) -> dict:
        """Send one frame to the loader until `done(reply)`: at least once, three times if it
        was really sent, waiting for the rig's adapter within LOADER_STEP_S. Every try is logged."""
        end = time.monotonic() + LOADER_STEP_S
        sent, r = 0, {}
        while sent < 3:
            t = time.monotonic()
            r = self.exchange(frame, lock_wait=max(20, end - t))
            sent += 0 if adapter_busy(r) else 1
            _log(
                f"{what}: ok={r.get('ok')} after {time.monotonic() - t:.1f} s {r.get('error') or ''}"
            )
            if done(r) or time.monotonic() >= end:
                break
        return r

    def nowhere_bt(self) -> None:
        what = "b: stored Wi-Fi out of reach, Bluetooth usable"
        _log(f"--- {what}")
        self.arm(6, nowhere=True)
        self.con.ask("SAFE", r"len=", 20)
        t0 = time.monotonic()
        self.restart()
        if not self.check(
            wait_count(self.con, HANDOVER, 1, 8 * (WINDOW_S + 15), t0),
            f"{what}: one loader visit after 6 failed starts",
        ):
            return
        t_ld = time.monotonic()
        self.check(wait_count(self.con, LOADER_UP, 1, 60, t_ld), f"{what}: the loader runs")
        back = wait_count(self.con, START, 1, LOADER_IDLE_S + 60, t_ld + 5)
        self.check(
            back, f"{what}: back in the app by itself after " f"{time.monotonic() - t_ld:.0f} s"
        )
        t_back = time.monotonic()
        wait_count(self.con, START, 8, 8 * (WINDOW_S + 15), t_back)
        n = count(self.con, START, t_back)
        self.check(
            n >= 7 and count(self.con, HANDOVER, t_back) == 0,
            f"{what}: then the app only ({n} starts, no second visit)",
        )
        self.rescue(what, 140)

    def nowhere_early(self, wifi: tuple[str, str]) -> None:
        what = "c: stored Wi-Fi out of reach, crash before Bluetooth"
        _log(f"--- {what}")
        self.arm(5, nowhere=True)
        t0 = time.monotonic()
        self.restart()
        # Loader entries, whatever brought it there: on main a crash in the app's trial start
        # after a loader visit is the bootloader's to roll back (reason=rolled_back, the
        # loader for good until a power cut, PLAN row 54); with the trial fix it is another
        # crash-loop hand-over. Either way the loader is the way in, and it must answer once
        # the network is back.
        ok = wait_count(self.con, LOADER_ENTRY, 2, 2 * (LOADER_IDLE_S + 180), t0)
        reasons = [m.group(1) for x in self.con.since(t0) if (m := re.search(LOADER_ENTRY, x))]
        if not self.check(
            ok,
            f"{what}: the loader more than once ({len(reasons)}: {', '.join(reasons)}; "
            f"{count(self.con, HANDOVER, t0)} hand-overs; {time.monotonic() - t0:.0f} s)",
        ):
            return
        t_ld = time.monotonic()
        self.check(wait_count(self.con, LOADER_UP, 1, 60, t_ld - 5), f"{what}: the loader runs")
        # The network is back: the loader joins it and answers over Wi-Fi.
        self.con.send(f"PROV {wifi[0]} {wifi[1]}")
        try:
            w = self.welcome(150)
            if not self.check(w["loader"], f"{what}: the loader answers over Wi-Fi"):
                return
        except Exception as e:  # noqa: BLE001
            self.check(False, f"{what}: the loader answers over Wi-Fi ({e})")
            return
        if self.heal:
            self.install(what)

    def install(self, what: str) -> None:
        """A firmware without the fault, installed from the loader the app's way: the lamp
        must come back to an app that keeps running."""
        import asyncio

        import ota_core as oc
        from hitl_ota import WssLink

        pkg = open(self.heal, "rb").read()
        t0 = time.monotonic()
        try:
            r = asyncio.run(oc.push(WssLink(self.tunnel), pkg, allow_downgrade=True))
            _log(
                f"{what}: installed {r.version} in {time.monotonic() - t0:.0f} s "
                f"(transfer {r.transfer_s} s, healthy after {r.healthy_s} s)"
            )
            ok = r.healthy_s is not None
        except Exception as e:  # noqa: BLE001
            _log(f"{what}: install failed: {e!r}")
            ok = False
        if not self.check(ok, f"{what}: an install from the loader is accepted and proves healthy"):
            return
        t1 = time.monotonic()
        time.sleep(70)
        crashes = sum(1 for x in self.con.since(t1) if re.search(r"reset_reason=PANIC", x))
        self.check(
            crashes == 0, f"{what}: the installed app keeps running ({crashes} crashes in 70 s)"
        )


def run(args) -> int:
    from hitl_client import Reservation
    from provision import wire_provision_dut

    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the console bridge owns the tty and logs it all
    bundle = _runfile(args.bundle)
    g = None
    with ExitStack() as stack:
        r = Reservation(server=args.server or None, owner=args.owner, device=args.unit or None)
        r.acquire()
        stack.callback(r.release)
        helpers = ("mesh_serial_bridge.py", "hitl_ble_player.py", "hitl_improv.py", "improv.py")
        extra = [args.restore_bundle] if args.restore_bundle else []
        r.scp_to([bundle, *extra, *(os.path.join(HERE, f) for f in helpers)])
        image = f"{r.tmp}/{os.path.basename(bundle)}"
        flash = core.flash_cmd(image, 25)
        restored = ""
        try:
            for phase in args.phases:
                fp = r.ssh_serialized(flash, capture=True, timeout=300)  # erases the whole chip
                boot = fp.stdout or ""
                if fp.returncode != 0:
                    _log(core.flash_output(fp.stdout, fp.stderr))
                    raise SystemExit(f"[crash-guard] FAIL: flash rc={fp.returncode}")
                wifi = r.wifi()
                if phase != "a":
                    wire_provision_dut(r, *wifi, 60)
                con = Console(r, None)
                try:
                    g = g or Guard(r, stack, con)
                    g.con, g.ip = con, ""
                    g.heal = args.heal
                    g.ble = core.ble_address(boot)
                    assert g.ble, "no Bluetooth address in the boot log"
                    assert con.ask("SAFE", r"\[safe\] active=0", 60), "no console"
                    if phase == "a":
                        g.no_wifi()
                    elif phase == "b":
                        g.nowhere_bt()
                    elif phase == "c":
                        g.nowhere_early(wifi)
                finally:
                    if args.out:
                        os.makedirs(args.out, exist_ok=True)
                        with open(os.path.join(args.out, f"serial-{phase}.log"), "w") as f:
                            f.write("\n".join(con.since(0)))
                    con.close()
        finally:
            if args.restore_bundle:
                # Back to the release the rig runs, and read its version back.
                rb = os.path.basename(args.restore_bundle)
                fp = r.ssh_serialized(
                    f"HITL_FLASH_MONITOR=full hitl-flash {r.tmp}/{rb} --erase-fs --monitor "
                    "--monitor-seconds 25",
                    capture=True,
                    timeout=300,
                )
                out = fp.stdout or ""
                ver = re.search(r"\[loader\] boot (1\.\d+\.\d+)|\b(1\.\d+\.\d+)\b", out)
                _log(
                    f"[restore] {rb}: rc={fp.returncode}, version {(ver.group(1) or ver.group(2)) if ver else '?'}"
                )
                if fp.returncode != 0:
                    _log(core.flash_output(fp.stdout, fp.stderr))
                    restored = f"the restore flash failed (rc={fp.returncode})"
                elif args.restore_version and args.restore_version not in out:
                    restored = f"{args.restore_version} not read back after the restore"
            else:
                restored = restore(r, core.flash_cmd(image, 5))
    fails = g.fails if g else ["no phase ran"]
    _log(f"RESULT {'FAIL ' + '; '.join(fails) if fails else 'PASS'}")
    if restored:
        print(f"rig could not restore DUT {r._unit} after the test: {restored}", flush=True)
        return 1
    return 1 if fails else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "crash_guard"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE_RUNFILE", core.BUNDLE))
    ap.add_argument("--phases", nargs="+", default=["a", "b"], choices=["a", "b", "c"])
    ap.add_argument("--restore-bundle", default="", help="flash bundle to leave on the DUT")
    ap.add_argument("--restore-version", default="", help="version that must be read back")
    ap.add_argument("--heal", default="", help="(c): an .ota without the dev fault to install")
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
