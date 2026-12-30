"""P4 bare start (#2435) on one rig `esp32p4-c6` unit, in ONE reservation.

  setup    USB-flash this branch's normal bundle (--erase-fs), Improv-provision, turn the
           kiosk on with a throwaway owner secret (it must still hold after the update).
  usb      USB-flash the CRASH image (crashes in normal and safe starts, never in the bare
           one; --keep-fs so kiosk.cfg stays), watch it restart-loop, then USB-flash it again
           while it loops: USB flashing must work on a looping P4. If this fails, nothing
           after it runs (the board is cleaned up).
  bare     after 3 + 3 crashes the P4 is in its bare start: the console says so, Welcome
           carries safe_start.waiting_for_update, set_brightness / kiosk_unlock / ota_reboot
           come back Error "bare_start", get_ota_status answers.
  ble      over Bluetooth (the app's offline path): hello, the update status, a refused
           setting, and the start of the signed update (begin + 4 chunks), then aborted.
  update   the in-app update over the C6's Wi-Fi (a test-signed package of this branch's
           normal image) from the bare start: installed, healthy, a normal start, and the
           kiosk still locked (a rename is refused "kiosk_locked").
  cleanup  kiosk unlock + off, then USB-flash the published 1.19.5 bundle (--erase-fs) and read
           back its version and commit.

Prints one `RESULT phase=<p> verdict=PASS|FAIL ...` per phase and exits 1 on any FAIL.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import sys
import time

import ota_core as oc
from ble_link_core import MAX_LINK_LOSSES
from ble_lock_core import PROVISION_LOCK_WAIT_S
from hitl_client import ReserveError
from hitl_p4_release_gate import (
    Conn,
    Gate,
    IdentityMismatch,
    Phase,
    WssLink,
    crashes,
    log,
    push_inapp,
)
from p4_eth_runtime_core import ble_address
from provision import HarnessError, dut_target, ensure_booted, provision_dut

SECRET = "bare-start-test-0"  # a throwaway kiosk owner secret, only on this board for this run
BARE_RE = re.compile(r"\[safe\] bare start \(try (\d+)\)")
START_RE = re.compile(r"\[safe\] start=(\w+) failed=(\d+)")


class BareGate(Gate):
    def __init__(self, args, res=None) -> None:
        super().__init__(args, res)

    def flash_tar(
        self, ph: Phase, tar: str, tag: str, erase_fs: bool, seconds: int = 75
    ) -> tuple[int, str]:
        remote = f"{self.res.tmp}/{os.path.basename(tar)}"
        self.res.scp_to([tar])
        flags = "--erase-fs " if erase_fs else ""
        p = self.res.ssh_serialized(
            f"hitl-flash {remote} {flags}--monitor --monitor-seconds {seconds}",
            capture=True,
            timeout=600,
        )
        flog = (p.stdout or "") + (p.stderr or "")
        self.save(f"console-{tag}.log", flog)
        ph.check(f"usb_flash_{tag}", p.returncode == 0, f"hitl-flash rc={p.returncode}")
        return p.returncode, flog

    # --- setup -----------------------------------------------------------------
    def setup(self) -> Phase:
        ph = Phase("setup")
        rc, flog = self.flash_tar(ph, self.args.normal_tar, "normal", erase_fs=True, seconds=60)
        if rc != 0:
            return ph
        ph.check("boot_clean", not crashes(flog), str(crashes(flog)))
        flog = ensure_booted(self.res, flog, 60)
        addr = ble_address(flog) or ble_address(self.console(60, "setup-identity"))
        ph.check("front_end_identity", bool(addr), str(addr))
        self.ble_addr = addr
        self.bind(flog if self.identity_of(flog) else self.console(60, "setup-bind"))
        creds = self.res.wifi()
        redirect = provision_dut(self.res, creds[0], creds[1], 120, address=addr)
        self.host, _ = dut_target(redirect, "wss")
        ph.note(f"provisioned at {self.host}")
        s = asyncio.run(self._kiosk_on())
        ph.check(
            "kiosk_on", s.get("type") == "kiosk_status" and bool(s.get("enabled")), str(s)[:300]
        )
        self.console_since("setup")
        return ph

    async def _kiosk_on(self) -> dict:
        self._c = None
        try:
            return await self._ask(
                {
                    "type": "set_kiosk_config",
                    "enabled": True,
                    "idle_timeout_s": 600,
                    "owner_secret": SECRET,
                },
                "kiosk_status",
            )
        finally:
            await self._drop()

    # --- USB flashing while the P4 loops --------------------------------------------
    def usb(self) -> Phase:
        ph = Phase("usb")
        rc, flog = self.flash_tar(ph, self.args.crash_tar, "crash", erase_fs=False, seconds=20)
        if rc != 0:
            return ph
        starts = START_RE.findall(flog)
        ph.check(
            "loops",
            len(starts) >= 1 or bool(crashes(flog)),
            f"starts {starts} crashes {crashes(flog)}",
        )
        rc, flog2 = self.flash_tar(
            ph, self.args.crash_tar, "crash-again", erase_fs=False, seconds=20
        )
        ph.check("usb_flash_while_looping", rc == 0, f"rc={rc}")
        return ph

    # --- the bare start ------------------------------------------------------------
    def bare(self) -> Phase:
        ph = Phase("bare")
        text, deadline = "", time.monotonic() + 240
        while time.monotonic() < deadline and not BARE_RE.search(text):
            text += self.console(20, f"bare-wait-{int(time.monotonic())}")
        m = BARE_RE.search(text)
        ph.check("bare_start", bool(m), f"starts seen {START_RE.findall(text)[-8:]}")
        self.save("console-bare.log", text)
        if not m:
            return ph
        fs = [
            ln for ln in text[m.start() :].splitlines() if "littlefs" in ln.lower() or "/lfs" in ln
        ]
        ph.note(f"file-system lines after the bare start: {fs[:5] or 'none'}")
        r = asyncio.run(self._bare_checks())
        for k, (ok, detail) in r.items():
            ph.check(k, ok, detail)
        return ph

    async def _bare_checks(self) -> dict:
        out: dict = {}
        self._c = None
        port = await asyncio.to_thread(self._port_wait, 180)
        self._c, w = await Conn.open(port, 60, self.verify)
        try:
            ss = w.get("safeStart") or {}
            out["welcome_waiting_for_update"] = (bool(ss.get("waitingForUpdate")), json.dumps(ss))
            for name, flat, expect in [
                ("refuse_brightness", {"type": "set_brightness", "brightness": 0.5}, None),
                ("refuse_kiosk_unlock", {"type": "kiosk_unlock", "secret": SECRET}, None),
                ("refuse_ota_reboot", {"type": "ota_reboot", "target": 0}, None),
                ("refuse_rename", {"type": "set_device_name", "name": "bare-renamed"}, None),
            ]:
                r = await self._c.call(flat, "error", 15)
                out[name] = (
                    r.get("type") == "error" and r.get("code") == "bare_start",
                    str(r)[:200],
                )
            st = await self._c.call({"type": "get_ota_status"}, "ota_status", 15)
            out["ota_status_answers"] = (st.get("type") == "ota_status", str(st)[:200])
        finally:
            await self._drop()
        return out

    def _port_wait(self, seconds: float) -> int:
        end = time.monotonic() + seconds
        while True:
            try:
                return self.port()
            except ConnectionError:
                if time.monotonic() > end:
                    raise
                time.sleep(5)

    # --- Bluetooth in the bare start ------------------------------------------------------
    def ble(self) -> Phase:
        """The app's offline path: over Bluetooth, the bare start answers hello and the
        update status, refuses a setting with "bare_start", and takes the start of a signed
        update (begin + four chunks), which is then aborted. The whole install runs over
        Wi-Fi in the next phase: one update writes the slot once."""
        from server import proto_wire

        ph = Phase("ble")
        pkg = open(self.args.update_pkg, "rb").read()
        manifest, image, m = oc.split_package(pkg)
        frames = [
            proto_wire.encode_client(
                {"type": "hello", "client": "hitl-p4-bare", "appVersion": "1"}
            ),
            proto_wire.encode_client({"type": "set_brightness", "brightness": 0.5}),
            oc.client(get_ota_status=oc.pb.GetOtaStatus()),
            oc.client(ota_begin=oc.pb.OtaBegin(manifest=manifest, allow_downgrade=False)),
        ]
        off = 0
        for _ in range(4):
            frames.append(
                oc.client(ota_chunk=oc.pb.OtaChunk(offset=off, data=image[off : off + 4096]))
            )
            off += 4096
        frames.append(oc.client(ota_abort=oc.pb.OtaAbort()))
        here = os.path.dirname(os.path.abspath(__file__))
        self.res.scp_to(
            [os.path.join(here, f) for f in ("hitl_ble_player.py", "hitl_improv.py", "improv.py")]
        )
        b64 = ",".join(base64.b64encode(f).decode("ascii") for f in frames)
        cmd = (
            f"PYTHONPATH={self.res.tmp} python3 {self.res.tmp}/hitl_ble_player.py exchange "
            f"--frames-b64 {b64} --timeout 40 --lock-wait {PROVISION_LOCK_WAIT_S:g} "
            f"--max-link-losses {MAX_LINK_LOSSES} --address {self.ble_addr}"
        )
        p = self.res.ssh(cmd, capture=True, timeout=40 * len(frames) + 300 + PROVISION_LOCK_WAIT_S)
        out = (p.stdout or "").strip()
        self.save("ble-exchange.log", out + "\n" + (p.stderr or ""))
        try:
            r = json.loads(out.splitlines()[-1])
        except (ValueError, IndexError):
            ph.check("exchange", False, f"no JSON result (rc={p.returncode})")
            return ph
        replies = [base64.b64decode(x) for x in r.get("replies_b64") or []]
        ph.check(
            "exchange",
            bool(r.get("ok")) and len(replies) == len(frames),
            f"{len(replies)}/{len(frames)} replies; {r.get('error')}",
        )
        dec = [oc.server(x) for x in replies]
        if len(dec) >= 1:
            arm, w = dec[0]
            ph.check(
                "hello",
                arm == "welcome" and w.safe_start.waiting_for_update,
                f"{arm} safe_start={w.safe_start if arm == 'welcome' else ''}",
            )
        if len(dec) >= 2:
            arm, e = dec[1]
            ph.check(
                "refuse_brightness",
                arm == "error" and e.code == "bare_start",
                f"{arm} {getattr(e, 'code', '')}",
            )
        if len(dec) >= 3:
            ph.check("ota_status", dec[2][0] == "ota_status", dec[2][0])
        if len(dec) >= 4:
            arm, st = dec[3]
            ph.check(
                "begin_accepted",
                arm == "ota_status" and st.state == oc.RECEIVING,
                f"{arm} {oc.status_dict(st) if arm == 'ota_status' else ''}",
            )
        if len(dec) >= 8:
            arm, st = dec[7]
            ph.check(
                "chunks_taken",
                arm == "ota_status" and st.offset == 4 * 4096,
                f"{arm} offset {getattr(st, 'offset', '?')}",
            )
        return ph

    # --- the update from the bare start ---------------------------------------------------
    def update(self) -> Phase:
        ph = Phase("update")
        pkg = open(self.args.update_pkg, "rb").read()
        r = asyncio.run(push_inapp(WssLink(self), pkg, allow_downgrade=False))
        self.save("ota-update.json", json.dumps(r, indent=1))
        ph.check(
            "outcome",
            r.get("outcome") == "ok",
            f"{r.get('outcome')} transfer {r.get('transfer_s')}s",
        )
        txt = self.console_since("update")
        ph.check(
            "normal_start_after",
            "bare start" not in txt.split("[ota]")[-1],
            "no bare start after the install",
        )
        res = asyncio.run(self._locked_checks())
        for k, (ok, detail) in res.items():
            ph.check(k, ok, detail)
        return ph

    async def _locked_checks(self) -> dict:
        out: dict = {}
        self._c = None
        port = await asyncio.to_thread(self._port_wait, 180)
        self._c, w = await Conn.open(port, 60, self.verify)
        try:
            out["no_safe_start"] = (
                not (w.get("safeStart") or {}).get("waitingForUpdate"),
                str(w.get("safeStart")),
            )
            s = await self._c.call({"type": "get_kiosk_status"}, "kiosk_status", 15)
            out["kiosk_still_on"] = (
                bool(s.get("enabled")) and not s.get("ownerUnlocked"),
                str(s)[:200],
            )
            r = await self._c.call({"type": "set_device_name", "name": "bare-renamed"}, "error", 15)
            out["kiosk_still_locks"] = (r.get("code") == "kiosk_locked", str(r)[:200])
        finally:
            await self._drop()
        return out

    # --- clean-up ----------------------------------------------------------------------
    def cleanup(self) -> Phase:
        ph = Phase("cleanup")
        try:
            asyncio.run(self._kiosk_off())
        except Exception as e:  # noqa: BLE001
            ph.note(f"kiosk off over the network failed ({type(e).__name__}); --erase-fs clears it")
        rc, flog = self.flash_tar(ph, self.args.cleanup_tar, "cleanup", erase_fs=True, seconds=60)
        ok = self.args.cleanup_version in flog and self.args.cleanup_commit[:10] in flog
        ph.check(
            "read_back",
            ok,
            f"want {self.args.cleanup_version} {self.args.cleanup_commit[:10]} on the console",
        )
        return ph

    async def _kiosk_off(self) -> None:
        self._c = None
        try:
            await self._ask({"type": "kiosk_unlock", "secret": SECRET}, "kiosk_status")
            await self._ask({"type": "set_kiosk_config", "enabled": False}, "kiosk_status")
        finally:
            await self._drop()

    def run(self) -> int:
        a = self.args
        try:
            self.res.acquire()
            log(f"[bare] reserved {self.res.id} on {self.res.host} unit {self.res._unit}")
            try:
                for step in (self.setup, self.usb, self.bare, self.ble, self.update):
                    ph = step()
                    self.phases.append(ph)
                    if ph.verdict != "PASS":
                        log(f"[bare] {ph.name} did not pass: stopping before the next phase")
                        break
            except IdentityMismatch as e:
                ph = Phase("identity")
                ph.check("same_board", False, str(e))
                self.phases.append(ph)
            except (HarnessError, ReserveError, Exception) as e:  # noqa: BLE001
                ph = Phase("harness")
                ph.check("ran", False, f"{type(e).__name__}: {e}")
                self.phases.append(ph)
            self.phases.append(self.cleanup())
        finally:
            self._close_forward()
            os.environ.setdefault("HITL_SERIAL_LOG_DIR", a.log_dir)
            self.res.release()
        for ph in self.phases:
            log(ph.line())
            for n in ph.notes:
                log(f"    {n}")
        self.save(
            "results.json",
            json.dumps(
                [{"phase": p.name, "verdict": p.verdict, "checks": p.checks} for p in self.phases],
                indent=1,
            ),
        )
        return 0 if all(p.verdict == "PASS" for p in self.phases) else 1


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-1:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "p4-bare-start")
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--normal-tar", required=True)
    ap.add_argument("--crash-tar", required=True)
    ap.add_argument("--update-pkg", required=True)
    ap.add_argument("--cleanup-tar", required=True)
    ap.add_argument("--cleanup-version", default="1.19.5")
    ap.add_argument("--cleanup-commit", default="5cace5a7c5")
    ap.add_argument("--log-dir", required=True)
    ap.add_argument("--min-console-lines", type=int, default=10)
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(BareGate(parse_args()).run())
