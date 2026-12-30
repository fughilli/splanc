"""HITL gate: a lamp whose saved settings stop it from starting comes back by itself
(docs/design/safe-start.md).

One C6 with the update loader, in one reservation. The dev image can arm one fault that stays
over restarts and is tied to the stored LED count, as a real setting's fault would be. For each
kind of failed start:

  1. arm it and restart; touch nothing. The lamp must reach a safe start on its own.
  2. over wss: Welcome.safe_start says why and what is off; name, map and LED count are kept.
  3. forget the count (what a power cut does) and restart: a safe start at once.
  4. correct the setting over BLUETOOTH: the lamp restarts normally, with its map.

Faults: a crash before anything is up, a crash 8 s after boot (reachable by then), a hang until
the watchdog, and a start with neither Bluetooth nor the network stack. Last, a crash that
safe settings don't cure: the lamp must end in its update loader, still on Wi-Fi.

And it must never trigger on a healthy lamp: planned restarts in quick succession, resets from
outside, and two minutes with Wi-Fi off.

    bazel test //pi/hitl/harness:safe_start_gate
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from contextlib import ExitStack

import safe_start_gate_core as core
from ble_lock_core import PROVISION_LOCK_WAIT_S

HERE = os.path.dirname(os.path.abspath(__file__))
LEDS = 300  # more than a safe start drives
NAME = "Safe start gate"


def _log(s: str) -> None:
    print(f"[safe-gate] {s}", flush=True)


def _runfile(path: str) -> str | None:
    if os.path.exists(path):
        return path
    from python.runfiles import runfiles

    return runfiles.Create().Rlocation(path)


class Console:
    """The DUT's console, across its restarts: the bridge ends when the port re-enumerates, so
    the rig starts it again until our end closes. Closing must end that rig-side loop too:
    killing only our ssh left it restarting the bridge ~400 times, each one reopening the
    port (and toggling DTR/RTS) under the restore flash that followed, which then ran out
    its 300 s (train 1227-503, rig-1)."""

    def __init__(self, res, out: str | None) -> None:
        self.res = res
        self.lines: list[tuple[float, str]] = []
        self.lock = threading.Lock()
        self.log = open(os.path.join(out, "safe-start-serial.log"), "w") if out else None
        # A bridge exits 0 at --seconds and when the port goes away, 2 if it never came back:
        # restart on those. Anything else (3: our end closed, 1: stdout gone) ends the loop.
        self.pidfile = f"{res.tmp}/safe-start-console.pid"
        loop = (
            f"echo $$ > {self.pidfile}; for i in $(seq 400); do "
            f"python3 -u {res.tmp}/mesh_serial_bridge.py --seconds 7200 --eof-rc 3; rc=$?; "
            '[ "$rc" -eq 0 ] || [ "$rc" -eq 2 ] || break; sleep 0.3; done'
        )
        argv = res._ssh_base() + [f"{res.user}@{res.host}", "sh", "-c", shlex.quote(loop)]
        self.proc = subprocess.Popen(
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
        )
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        for raw in self.proc.stdout:
            text = raw.rstrip("\n").partition(" ")[2]
            with self.lock:
                self.lines.append((time.monotonic(), text))
            if self.log:
                self.log.write(raw)
                self.log.flush()

    def since(self, t: float) -> list[str]:
        with self.lock:
            return [x for at, x in self.lines if at >= t]

    def send(self, line: str) -> None:
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()

    def ask(
        self, line: str, pattern: str, timeout: float, since: float | None = None
    ) -> re.Match | None:
        """Send `line` until something matches: a restart can swallow either."""
        end, sent = time.monotonic() + timeout, 0.0
        t0 = time.monotonic() if since is None else since
        while time.monotonic() < end:
            if time.monotonic() - sent > 4:
                self.send(line)
                sent = time.monotonic()
            for x in self.since(t0):
                if m := re.search(pattern, x):
                    return m
            time.sleep(0.3)
        return None

    def close(self) -> None:
        """End the bridge and its rig-side loop, so nothing holds the port after us."""
        if self.proc.poll() is None:
            try:
                self.proc.stdin.close()  # the bridge sees EOF and exits 3: the loop stops
            except OSError:
                pass
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        # Whatever our ssh's end did, the loop must not outlive it. (A rig gone by now is the
        # restore flash's to report, not this.)
        try:
            self.res.ssh(f"kill $(cat {self.pidfile}) 2>/dev/null; true", capture=True, timeout=30)
        except Exception as e:  # noqa: BLE001
            _log(f"[console] could not stop the rig-side bridge loop: {e!r}")
        if self.log:
            self.log.close()
            self.log = None


class Gate:
    def __init__(self, res, stack: ExitStack, con: Console) -> None:
        self.res, self.stack, self.con = res, stack, con
        self.ip, self.port, self.ble = "", 0, ""
        self.fails: list[str] = []

    def check(self, ok: bool, what: str) -> bool:
        _log(f"{'ok  ' if ok else 'FAIL'} {what}")
        if not ok:
            self.fails.append(what)
        return ok

    def tunnel(self) -> int:
        """Where the lamp is now: an unplanned restart can move it to another address."""
        ip = core.last_lease(self.con.since(0))
        if ip and ip != self.ip:
            self.ip, self.port = ip, self.stack.enter_context(self.res.forward(ip, 443))
        return self.port

    def welcome(self, timeout: float = 90) -> dict:
        import hitl_ota
        import ota_core as oc

        async def go() -> dict:
            link = hitl_ota.WssLink(self.tunnel)
            try:
                w = await link.open(time.monotonic() + timeout)
                hw = None
                if not oc.in_loader(w):
                    hw = await oc.rpc(
                        link,
                        oc.client(get_hardware_config=oc.pb.GetHardwareConfig()),
                        "hardware_config_state",
                    )
                return core.welcome_dict(w, hw, oc.in_loader(w))
            finally:
                await link.close()

        return asyncio.run(go())

    def stored_map(self) -> bytes:
        import hitl_ota
        import ota_core as oc

        self.tunnel()

        async def go() -> bytes:
            link, _ = await hitl_ota._session(self.port)
            data = b""
            try:
                while True:
                    ask = oc.pb.GetStoredMap(offset=len(data), max_len=1024)
                    c = await oc.rpc(link, oc.client(get_stored_map=ask), "stored_map_chunk")
                    data += c.data
                    if not c.data or len(data) >= c.total_len:
                        return data
            finally:
                await link.close()

        return asyncio.run(go())

    def same_map(self, want: bytes, what: str) -> None:
        got = self.stored_map()
        if not self.check(got == want, what):
            import ota_core as oc

            for n, d in (("before", want), ("now", got)):
                b = oc.pb.MappingBundle.FromString(d)
                parts = {
                    f.name: len(v) if hasattr(v, "__len__") else str(v)[:120]
                    for f, v in b.ListFields()
                }
                _log(f"map {n}: {len(d)} B, {len(b.map.leds)} LEDs, {parts}")
            at = next(
                (i for i, (a, b) in enumerate(zip(want, got)) if a != b), min(len(want), len(got))
            )
            _log(f"first difference at {at}: {want[at:at+16].hex()} / {got[at:at+16].hex()}")

    def ble_led_count(self, n: int) -> dict:
        import ota_core as oc

        frame = oc.client(set_hardware_config=oc.pb.SetHardwareConfig(channel=0, led_count=n))
        rt = self.res.tmp
        # Not under the USB lock: this may wait minutes for the BLE adapter.
        p = self.res.ssh(
            f"PYTHONPATH={rt} python3 {rt}/hitl_ble_player.py exchange "
            f"--frames-b64 {base64.b64encode(frame).decode()} --address {shlex.quote(self.ble)} "
            f"--lock-wait {PROVISION_LOCK_WAIT_S:g}",
            capture=True,
            timeout=240 + PROVISION_LOCK_WAIT_S,
        )
        for line in reversed((p.stdout or "").splitlines()):
            if line.startswith("{"):
                return json.loads(line)
        return {"ok": False, "error": (p.stderr or "")[-300:]}

    def active(self, want: int, timeout: float) -> bool:
        return self.con.ask("SAFE", rf"\[safe\] active={want} ", timeout) is not None

    def restart(self) -> None:
        self.con.send("CLOCK RESTART")
        time.sleep(3)

    def fault(self, kind: int, want_map: bytes) -> None:
        name = core.FAULTS[kind]
        _log(f"--- {name}")
        self.check(
            self.con.ask(f"SAFE FAULT {kind}", rf"\[safe\] active=0 fault={kind}", 30) is not None,
            f"{name}: armed",
        )
        t0 = time.monotonic()
        self.restart()
        if not self.check(self.active(1, core.LIMIT_S), f"{name}: a safe start by itself"):
            return
        _log(f"{name}: back after {time.monotonic() - t0:.0f} s")
        w = self.welcome()
        for why in core.judge_safe(w, kind, NAME, LEDS):
            self.check(False, f"{name}: {why}")
        # The map isn't loaded in a safe start, but the app must still get the whole stored
        # map (never "no_map", never only the LEDs a safe start drives: #1964).
        try:
            self.same_map(want_map, f"{name}: the whole stored map in the safe start")
        except Exception as e:  # an error reply (no_map / map_unreadable) raises in the rpc
            self.check(False, f"{name}: the stored map in the safe start ({e})")
        # It is remembered once it has proved itself: a minute after a crash (kStableMs).
        self.check(
            self.con.ask("SAFE", r"safe starts until a setting changes", 90, since=t0) is not None,
            f"{name}: remembered",
        )
        self.con.ask("SAFE CUT", r"\[safe\] active=1", 20)
        time.sleep(1)
        self.restart()
        t0 = time.monotonic()
        self.check(
            self.active(1, 40) and core.starts(self.con.since(t0 - 3)) <= 1,
            f"{name}: safe at once after a power cut",
        )
        r = self.ble_led_count(LEDS - 1)
        self.check(bool(r.get("ok")), f"{name}: corrected over Bluetooth ({r.get('error', 'ok')})")
        time.sleep(5)
        if self.check(self.active(0, 60), f"{name}: a normal start after the correction"):
            w = self.welcome()
            self.check(not w["safe"], f"{name}: the app is told nothing any more")
        self.con.ask("SAFE FAULT 0", r"\[safe\] active=0 fault=0", 30)
        # And with all LEDs driven again, after a normal start.
        self.ble_led_count(LEDS)
        time.sleep(3)
        self.restart()
        if self.check(self.active(0, 60), f"{name}: a normal start with all LEDs"):
            self.same_map(want_map, f"{name}: the map is back")

    def healthy(self) -> None:
        _log("--- a healthy lamp")
        for _ in range(6):
            self.restart()
            self.con.ask("SAFE", r"\[safe\] active=", 20)
        self.check(self.active(0, 40), "planned restarts in quick succession: normal")
        t0 = time.monotonic()
        self.con.ask("WIFI MODE offline force", r"\[wifi\] policy -> offline", 20)
        time.sleep(130)
        self.check(core.starts(self.con.since(t0)) == 0, "two minutes with Wi-Fi off: no restart")
        self.check(self.active(0, 20), "Wi-Fi off: normal")
        self.con.ask("WIFI MODE auto", r"\[wifi\] policy -> auto", 20)
        self.con.ask("WIFI", core.LEASE.pattern, 90)

    def loader(self) -> None:
        _log("--- a crash that safe settings don't cure")
        self.con.ask("SAFE FAULT 5", r"fault=5", 30)
        t0 = time.monotonic()
        self.restart()
        # The app's own line says why (#1974: the hand-over itself is an "update" one, so the
        # loader returns by itself); the loader's start after it says that it took over.
        why = self.con.ask("", r"\[ota\] crash loop: handing over to the loader", core.LIMIT_S)
        self.check(why is not None, "the crash loop hands the lamp to the loader")
        got = (
            self.con.ask("", r"recovery: reason=(update|crash_loop)", 60, since=t0) if why else None
        )
        self.check(got is not None, "it ends in the update loader")
        self.check(core.starts(self.con.since(t0)) >= 6, "after three safe starts were tried")
        try:
            w = self.welcome(120)
            self.check(w["loader"], "the loader answers over Wi-Fi")
        except Exception as e:  # noqa: BLE001
            self.check(False, f"the loader answers over Wi-Fi ({e})")


def run(args) -> int:
    import hitl_ota
    from hitl_client import Reservation
    from provision import wire_provision_dut

    os.environ["HITL_SERIAL_CAPTURE"] = "0"  # the console bridge owns the tty and logs it all
    bundle = _runfile(args.bundle)
    with ExitStack() as stack:
        r = Reservation(server=args.server or None, owner=args.owner, device=args.unit or None)
        r.acquire()
        stack.callback(r.release)
        helpers = ("mesh_serial_bridge.py", "hitl_ble_player.py", "hitl_improv.py", "improv.py")
        r.scp_to([bundle, *(os.path.join(HERE, f) for f in helpers)])
        flash = (
            f"HITL_FLASH_MONITOR=full hitl-flash {r.tmp}/{os.path.basename(bundle)} "
            "--erase-fs --monitor --monitor-seconds 25"
        )
        fp = r.ssh_serialized(flash, capture=True, timeout=300)
        boot = fp.stdout or ""
        if fp.returncode != 0:
            _log(boot[-3000:])
            raise SystemExit(f"[safe-gate] FAIL: flash rc={fp.returncode}")
        wire_provision_dut(r, *r.wifi(), 60)
        con = Console(r, args.out)
        stack.callback(con.close)
        g = Gate(r, stack, con)
        g.ble = core.ble_address(boot)
        assert g.ble, "no Bluetooth address in the boot log"
        try:
            # Its settings: a map, a name and an LED count that a safe start doesn't drive.
            g.restart()
            assert con.ask("SAFE", r"\[safe\] active=0", 60), "no console"
            deadline = time.monotonic() + 60
            while not core.last_lease(con.since(0)) and time.monotonic() < deadline:
                time.sleep(1)
            g.tunnel()
            asyncio.run(hitl_ota._upload_map(g.port, LEDS))
            r0 = g.ble_led_count(LEDS)
            assert r0.get("ok"), f"set-up over Bluetooth failed: {r0}"
            asyncio.run(core.rename(hitl_ota.WssLink(g.tunnel), NAME))
            time.sleep(35)  # fresh installs prove themselves; writes land
            want = g.stored_map()
            assert want, "no map stored"
            if "healthy" in args.phases:
                g.healthy()
                g.same_map(want, "the map after plain restarts")
            for kind in (1, 2, 3, 4):
                if str(kind) in args.phases:
                    g.fault(kind, want)
            if "loader" in args.phases:
                g.loader()
        finally:
            con.close()
            # The next user of this board gets a lamp without the fault.
            restored = restore(r, flash.replace("25", "5"))
        _log(f"RESULT {'FAIL ' + '; '.join(g.fails) if g.fails else 'PASS'}")
        if restored:
            # After RESULT, so a passed gate still reads as one, but never a green run: the
            # board is left with a fault image (verdict_core: a rig fault, rig down).
            print(f"rig could not restore DUT {r._unit} after the test: {restored}", flush=True)
            return 1
        return 1 if g.fails else 0


def restore(r, cmd: str) -> str:
    """Flash the board back to a plain image: "" if that worked, else why not (the flash's
    output tail is logged either way it fails)."""
    try:
        fp = r.ssh_serialized(cmd, capture=True, timeout=300)
    except subprocess.TimeoutExpired as e:
        out = e.stdout.decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        _log(f"[restore] flash still running after 300 s; its output so far:\n{out[-3000:]}")
        return "the restore flash ran out of time (300 s)"
    if fp.returncode != 0:
        _log(f"[restore] flash rc={fp.returncode}:\n{(fp.stdout or '')[-3000:]}")
        return f"the restore flash failed (rc={fp.returncode})"
    return ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "safe_start"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"), help="pin a DUT by name")
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE_RUNFILE", core.BUNDLE))
    ap.add_argument("--phases", nargs="+", default=["healthy", "1", "2", "3", "4", "loader"])
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
