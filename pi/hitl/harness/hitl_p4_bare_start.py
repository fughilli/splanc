"""P4 bare start (#2435) on one rig `esp32p4-c6` unit, in ONE reservation.

  setup    USB-flash this branch's normal bundle (--erase-fs), Improv-provision, turn the
           kiosk on with a throwaway owner secret (it must still hold after the update).
  usb      USB-flash the CRASH image (crashes in normal and safe starts, never in the bare
           one; --keep-fs so kiosk.cfg stays), watch it restart-loop, then USB-flash it again
           while it loops: USB flashing must work on a looping P4. If this fails, nothing
           after it runs (the board is cleaned up).
  bare     after 3 + 3 crashes the P4 is in its bare start: the console says so, Welcome
           carries safe_start.waiting_for_update, set_brightness / kiosk_unlock / ota_reboot /
           a rename come back Error "bare_start", get_ota_status answers, and over Wi-Fi (the
           C6's) a signed update begins and takes 4 chunks, then is aborted.
  ble      the whole signed update over Bluetooth (the way in with no router): hello, the
           update status, a refused setting, begin, every chunk, finish; then a normal start,
           healthy, and the kiosk still locked (a rename is refused "kiosk_locked").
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
    EFFECT_SRC,
    Conn,
    Gate,
    IdentityMismatch,
    Phase,
    WssLink,
    _b64,
    compile_fx,
    crashes,
    log,
)
from p4_eth_runtime_core import ble_address
from provision import HarnessError, dut_target, ensure_booted, provision_dut

# Both spellings: "... up over SDIO (image 769e919c)" and "... up over SDIO, image 769e919c (matches)".
C6_UP_RE = re.compile(r"C6 front end up over SDIO\W+image ([0-9a-f]{8})")
KIOSK_LEDS = 16

SECRET = "bare-start-test-0"  # a throwaway kiosk owner secret, only on this board for this run
BARE_RE = re.compile(r"\[safe\] bare start \(try (\d+)\)")
CRASH_RE = re.compile(r"\[safe\] test image: crashing on purpose")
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
        # The kiosk captures deck A as its attract show: load a small map and an effect first.
        self._c = None
        try:
            await self._ask(
                {"type": "set_led_count", "led_count": KIOSK_LEDS, "channel": 0},
                "led_count_state",
                15,
            )
        finally:
            await self._drop()
        await asyncio.sleep(15.0)  # a new LED count restarts the player to size its buffers
        leds = [{"id": i, "xyz": [i / (KIOSK_LEDS - 1), 0.0, 0.0]} for i in range(KIOSK_LEDS)]
        try:
            # _ask opens the session (and rides out the restart); _submit_map uses it as is.
            hw = await self._ask(
                {"type": "get_hardware_config"}, "hardware_config_state", 15, tries=8
            )
            log(f"[setup] hardware_config {json.dumps(hw)[:200]}")
            r = await self._submit_map(
                {
                    "type": "submit_map",
                    "map": {"map_id": "__bare", "led_count": KIOSK_LEDS, "leds": leds},
                }
            )
            log(f"[setup] map: {str(r)[:160]}")
            r = await self._ask(
                {
                    "type": "submit_effect",
                    "effect_id": "__bare_attract",
                    "name": "bare start test",
                    "fxb": _b64(compile_fx(self.args.fx_compile, EFFECT_SRC)),
                    "activate": True,
                },
                "result_ready",
                30,
            )
            log(f"[setup] effect: {str(r)[:160]}")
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
        rc, flog = self.flash_tar(ph, self.args.crash_tar, "crash", erase_fs=False, seconds=25)
        if rc != 0:
            return ph
        n = len(CRASH_RE.findall(flog))
        ph.check("loops", n >= 2, f"{n} test-image crashes in the 25 s after the flash")
        # The second flash starts while it still loops (6 crashes, ~8 s each, before the bare
        # start; the image stops crashing by itself after 16 in any case).
        rc, flog2 = self.flash_tar(
            ph, self.args.crash_tar, "crash-again", erase_fs=False, seconds=20
        )
        ph.note(f"after the second flash: {len(CRASH_RE.findall(flog2))} crashes in 20 s")
        ph.check("usb_flash_while_looping", rc == 0, f"rc={rc}")
        return ph

    # --- the bare start ------------------------------------------------------------
    def bare(self) -> Phase:
        ph = Phase("bare")
        text, deadline = "", time.monotonic() + 300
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
        # Over Wi-Fi too: the start of the signed update (begin + 4 chunks), then aborted. The
        # whole install runs over Bluetooth next (one install writes the slot once).
        pkg = open(self.args.update_pkg, "rb").read()
        manifest, image, _m = oc.split_package(pkg)
        link = WssLink(self)
        await link.open(time.monotonic() + 120)
        try:
            if self.args.older_pkg:
                # Below the version the image was built as: refused, allow_downgrade or not.
                old_manifest, _i, _m2 = oc.split_package(open(self.args.older_pkg, "rb").read())
                try:
                    st = await oc.rpc(
                        link,
                        oc.client(
                            ota_begin=oc.pb.OtaBegin(manifest=old_manifest, allow_downgrade=True)
                        ),
                    )
                    out["wifi_older_refused"] = (False, f"accepted: {oc.status_dict(st)}")
                    await oc.rpc(link, oc.client(ota_abort=oc.pb.OtaAbort()))
                except oc.OtaError as e:
                    out["wifi_older_refused"] = ("downgrade" in str(e), str(e)[:200])
            st = await oc.rpc(
                link, oc.client(ota_begin=oc.pb.OtaBegin(manifest=manifest, allow_downgrade=False))
            )
            out["wifi_begin_accepted"] = (st.state == oc.RECEIVING, str(oc.status_dict(st)))
            off = st.offset
            for _ in range(4):
                st = await oc.rpc(
                    link,
                    oc.client(ota_chunk=oc.pb.OtaChunk(offset=off, data=image[off : off + 4096])),
                )
                off = st.offset
            out["wifi_chunks_taken"] = (off >= 4 * 4096, f"offset {off}")
            st = await oc.rpc(link, oc.client(ota_abort=oc.pb.OtaAbort()))
            out["wifi_abort"] = (st.state != oc.RECEIVING, str(oc.status_dict(st)))
        finally:
            await link.close()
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

    # --- the update over Bluetooth, out of the bare start ------------------------------------
    def ble(self) -> Phase:
        """The app's offline path (no router needed): over Bluetooth, the bare start answers
        hello and the update status, refuses a setting with "bare_start", and takes the whole
        signed update (this branch's normal image, test-signed). Then a normal start, healthy,
        with the kiosk lock still in force."""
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
        first_chunk = len(frames)
        for off in range(0, m.size, 4096):
            frames.append(
                oc.client(ota_chunk=oc.pb.OtaChunk(offset=off, data=image[off : off + 4096]))
            )
        frames.append(oc.client(ota_finish=oc.pb.OtaFinish()))
        here = os.path.dirname(os.path.abspath(__file__))
        local = os.path.join(self.args.log_dir, "ble-frames.txt")
        os.makedirs(self.args.log_dir, exist_ok=True)
        with open(local, "w", encoding="ascii") as f:
            f.write("\n".join(base64.b64encode(x).decode("ascii") for x in frames))
        self.res.scp_to(
            [os.path.join(here, f) for f in ("hitl_ble_player.py", "hitl_improv.py", "improv.py")]
            + [local]
        )
        cmd = (
            f"PYTHONPATH={self.res.tmp} python3 {self.res.tmp}/hitl_ble_player.py exchange "
            f"--frames-file {self.res.tmp}/ble-frames.txt --timeout 120 "
            f"--lock-wait {PROVISION_LOCK_WAIT_S:g} --max-link-losses {MAX_LINK_LOSSES} "
            f"--address {self.ble_addr}"
        )
        log(f"[ble] {len(frames)} frames ({m.size} B image) over Bluetooth")
        t0 = time.monotonic()
        p = self.res.ssh(cmd, capture=True, timeout=1500 + PROVISION_LOCK_WAIT_S)
        out = (p.stdout or "").strip()
        self.save("ble-exchange.log", out[-20000:] + "\n" + (p.stderr or "")[-20000:])
        took = time.monotonic() - t0
        ph.note(f"Bluetooth exchange took {took:.0f} s")
        # A real update must fit well inside the 60 min an update may hold off the trial.
        ph.check("ble_update_time", took * 3 < 3600, f"{took:.0f} s for {m.size} B, x3 < 3600 s")
        try:
            r = json.loads(out.splitlines()[-1])
        except (ValueError, IndexError):
            ph.check("exchange", False, f"no JSON result (rc={p.returncode})")
            return ph
        replies = [base64.b64decode(x) for x in r.get("replies_b64") or []]
        ph.note(f"link losses ridden out: {len(r.get('link_losses') or [])}")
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
        last = dec[-1] if len(dec) == len(frames) else ("", None)
        ph.check(
            "installed",
            bool(r.get("ok")) and last[0] == "ota_status" and last[1].state == oc.INSTALLED,
            f"{len(replies)}/{len(frames)} replies (chunks from {first_chunk}); "
            f"{r.get('error')}; last {last[0]} {oc.status_dict(last[1]) if last[0] == 'ota_status' else ''}",
        )
        if ph.verdict != "PASS":
            return ph
        res = asyncio.run(self._locked_checks())
        for k, (ok, detail) in res.items():
            ph.check(k, ok, detail)
        txt = self.console_since("after-update")
        ph.check("no_crash_after_update", not crashes(txt), str(crashes(txt)))
        return ph

    async def _locked_checks(self) -> dict:
        """After the install: the new image's trial start (healthy, so confirmed), no bare
        start any more, and the kiosk lock still in force."""
        out: dict = {}
        self._c = None
        end = time.monotonic() + 420
        w: dict = {}
        while time.monotonic() < end:
            try:
                port = await asyncio.to_thread(self._port_wait, 60)
                self._c, w = await Conn.open(port, 60, self.verify)
            except Exception:  # noqa: BLE001 -- restarting into the new image
                await asyncio.sleep(10)
                continue
            if not (w.get("safeStart") or {}).get("waitingForUpdate"):
                break
            await self._drop()
            await asyncio.sleep(10)
        if self._c is None:
            out["back_after_update"] = (False, "no welcome within 420 s")
            return out
        try:
            out["no_bare_start"] = (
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
        flog = ensure_booted(self.res, flog, 60)
        ok = f"build {self.args.cleanup_commit[:8]}" in flog or self.args.cleanup_commit[:8] in flog
        ph.check("read_back_p4", ok, f"want build {self.args.cleanup_commit[:8]} on the console")
        fe = C6_UP_RE.findall(flog)
        ph.check("read_back_c6", bool(fe), f"C6 front end up, image {fe[-1:] or '?'}")
        # The update recorded 999.0.0 as the installed version; the whole-chip erase above takes
        # NVS with it. Read back that no version is recorded (app_version 0, USB-flashed).
        if self.ble_addr:
            st = self._ble_ota_status()
            ph.check(
                "read_back_no_recorded_version",
                st is not None and st.app_version == 0,
                f"app_version {st.app_version if st is not None else '?'}",
            )
        return ph

    def _ble_ota_status(self):
        from server import proto_wire

        here = os.path.dirname(os.path.abspath(__file__))
        self.res.scp_to(
            [os.path.join(here, f) for f in ("hitl_ble_player.py", "hitl_improv.py", "improv.py")]
        )

        frames = [
            proto_wire.encode_client(
                {"type": "hello", "client": "hitl-p4-bare", "appVersion": "1"}
            ),
            oc.client(get_ota_status=oc.pb.GetOtaStatus()),
        ]
        b64 = ",".join(base64.b64encode(x).decode("ascii") for x in frames)
        p = self.res.ssh(
            f"PYTHONPATH={self.res.tmp} python3 {self.res.tmp}/hitl_ble_player.py exchange "
            f"--frames-b64 {b64} --timeout 60 --lock-wait {PROVISION_LOCK_WAIT_S:g} "
            f"--max-link-losses {MAX_LINK_LOSSES} --address {self.ble_addr}",
            capture=True,
            timeout=300 + PROVISION_LOCK_WAIT_S,
        )
        out = (p.stdout or "").strip()
        self.save("ble-cleanup-status.log", out[-5000:] + "\n" + (p.stderr or "")[-5000:])
        try:
            r = json.loads(out.splitlines()[-1])
            dec = [oc.server(base64.b64decode(x)) for x in r.get("replies_b64") or []]
        except (ValueError, IndexError):
            return None
        return next((m for a, m in dec if a == "ota_status"), None)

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
                for step in (self.setup, self.usb, self.bare, self.ble):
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


def _fx_compile_default() -> str:
    try:
        from python.runfiles import runfiles

        p = runfiles.Create().Rlocation("_main/fx_compiler/fx_compile")
    except Exception:  # noqa: BLE001
        p = None
    return p if p and os.path.exists(p) else "fx_compile"


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-1:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "p4-bare-start")
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--normal-tar", required=True)
    ap.add_argument("--crash-tar", required=True)
    ap.add_argument("--update-pkg", required=True, help="esp32p4_player_c6_ota_test_next.ota")
    ap.add_argument("--older-pkg", help="a package below the build's version (refused in bare)")
    ap.add_argument("--cleanup-tar", required=True)
    ap.add_argument("--cleanup-version", default="1.19.5")
    ap.add_argument("--cleanup-commit", default="5cace5a7c5")
    ap.add_argument("--log-dir", required=True)
    ap.add_argument("--fx-compile", default=_fx_compile_default())
    ap.add_argument("--min-console-lines", type=int, default=10)
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(BareGate(parse_args()).run())
