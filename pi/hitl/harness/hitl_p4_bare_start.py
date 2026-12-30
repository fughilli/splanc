"""P4 bare start (#2435) on one rig `esp32p4-c6` unit, in ONE reservation.

  setup    USB-flash this branch's normal bundle (--erase-fs), Improv-provision, turn the
           kiosk on with a throwaway owner secret (it must still hold after the update).
  usb      USB-flash the CRASH image (crashes in normal and safe starts, never in the bare
           one; --keep-fs so kiosk.cfg stays) and watch it restart-loop on the flash's own
           console read (no --monitor: hitl-monitor reopens the port, which pulses EN, a
           POWERON that clears the start streak). Then ONE deliberate EN pulse (a fresh
           loop) and at once the second USB flash while it loops: USB flashing must work on
           a looping P4.
  bare     from the second flash on, nothing touches the port or EN: the console is read
           only from the reservation's capture (which never resets). After 3 + 3 crashes
           the P4 is in its bare start: the console says so, Welcome
           carries safe_start.waiting_for_update, set_brightness / kiosk_unlock / ota_reboot /
           a rename come back Error "bare_start", get_ota_status answers, and over Wi-Fi (the
           C6's) a signed update begins and takes 4 chunks, then is aborted.
  ble      the whole signed update over Bluetooth (the way in with no router): hello, the
           update status, a refused setting, begin, every chunk, finish; then a normal start,
           healthy, and the kiosk still locked (a rename is refused "kiosk_locked").
  cleanup  kiosk unlock + off, then USB-flash the published 1.19.5 bundle (--erase-fs) and read
           back its version and commit.

Every phase runs, whatever the one before it found (a failed check is recorded and the
next independent phase still runs: usb failing does not stop ble); only a welcome from
another board stops the run (straight to clean-up). Every start the console shows is noted
with its reset reason. Prints one `RESULT phase=<p> verdict=PASS|FAIL ...` per phase and
exits 1 on any FAIL.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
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
BOOT_RE = re.compile(r"\[boot\] reset_reason=(\w+)")
# The start kind only: the C6's own lines can land in the middle of the P4's line.
KIND_RE = re.compile(r"\[safe\] start=(\w+)")


# The ROM's reset line: every start has it, except one whose first output went by before
# the port was open (the start right after hitl-flash's reset).
ROM_RE = re.compile(r"rst:0x[0-9a-f]+ \((\w+)\)")
ROM_REASON = {"POWERON": "POWERON", "SW_CPU_RESET": "PANIC"}  # what the app's line says
ROM_TO_APP_CHARS = 3000  # the app's reset_reason line follows the ROM's within this


def starts(text: str) -> list[tuple[str, str]]:
    """(reset reason, start kind) for every start on a console, in order. A start is the
    ROM's reset line, or the app's "[boot] reset_reason=" line with no ROM line just
    before it; the app's reason wins when its line is whole (a C6 line can land in the
    middle of it: "[boot] res[c6] ..."). The kind is normal / safe / bare from the
    "[safe] start=" line (none on a fresh start: "first"), "+crash" when the test image
    crashed in it."""
    text = text or ""
    marks: list[tuple[int, str]] = []  # (where the start begins, its reason)
    rom_at = -(10**9)
    app = {m.start(): m.group(1) for m in BOOT_RE.finditer(text)}
    for m in sorted(
        list(ROM_RE.finditer(text)) + list(BOOT_RE.finditer(text)), key=lambda m: m.start()
    ):
        if m.re is ROM_RE:
            rom_at = m.start()
            marks.append((m.start(), ROM_REASON.get(m.group(1), m.group(1))))
        elif m.start() - rom_at <= ROM_TO_APP_CHARS and marks and marks[-1][0] == rom_at:
            marks[-1] = (rom_at, app[m.start()])  # the same start: the app's own word
        else:
            marks.append((m.start(), m.group(1)))
    out = []
    for i, (at, reason) in enumerate(marks):
        seg = text[at : marks[i + 1][0] if i + 1 < len(marks) else len(text)]
        k = KIND_RE.search(seg)
        kind = "bare" if BARE_RE.search(seg) else (k.group(1) if k else "first")
        if CRASH_RE.search(seg):
            kind += "+crash"
        out.append((reason, kind))
    return out


# The OTA keyring the P4 app trusts is chosen at build time (--//firmware/ota:trust): the
# update packages here are test-signed, so the images must trust the TEST ring. Both public
# keys (firmware/ota/keys/*.pub) sit in the app image as raw SEC1 bytes; a release-trust
# build carries release.pub (hold 4: every update refused "bad_signature").
TEST_PUB = bytes.fromhex(
    "0441aab9c6c47e247f73c98e1c356ab1166f5674bca117896755cb7ec42c63fb"
    "d17c0f701df8e3ec99322b2a27db01aa62c6078b04d8ba7eb939f77744d602060d"
)
RELEASE_PUB = bytes.fromhex(
    "04f746f3c2e2ddbd47de75ca4affed3f6a896294fa2198e14aee3c828872cce8"
    "3d9da32103af68e80a19839669e128d950f5accb8fca402814953c4851d31c6d2e"
)


# The other public halves (firmware/ota/keys): only to name what an image's ring holds.
KEYS = {
    "release": RELEASE_PUB,
    "backup": bytes.fromhex(
        "04f275ed59bd1275249f2eca20759b9e6a36e4703309e9be7458230d8ddf613d"
        "5be079d668ac64fd7d3153b0b1996479c04c2163273ea9a1c1d0c15f35ee387c2d"
    ),
    "test": TEST_PUB,
    "test_backup": bytes.fromhex(
        "0484d1e9c76168eca43e234d280b61b41fb487c34a997bd165f61f69b82dd51f"
        "cd298e77824a111432b228ac07c6b49534911c3f9c474ba1b42009ad7f7de3afb8"
    ),
}


def tar_file(tar: str, pred) -> tuple[str, bytes]:
    import tarfile

    with tarfile.open(tar) as t:
        for m in t.getmembers():
            if m.isfile() and pred(m.name):
                return m.name, t.extractfile(m).read()
    raise HarnessError(f"{os.path.basename(tar)}: no such file in it")


def p4_app(tar: str) -> tuple[str, bytes]:
    return tar_file(tar, lambda n: n.startswith("esp32p4_player") and n.endswith(".bin"))


def image_ring(app: bytes) -> dict[int, str]:
    """The OTA keyring compiled into a P4 app image: ota_key::kRing's entries are
    {uint8 id; const char *name; bool has; uint8 pub[65]} (RISC-V 32: id, 3 pad bytes,
    the name pointer, has = 1, then the key). The signature self-test's key (ota_kat.h)
    sits elsewhere, without that frame, so it does not count."""
    ring = {}
    for name, k in KEYS.items():
        i = app.find(k)
        while i >= 9:
            if app[i - 1] == 1 and app[i - 8 : i - 5] == b"\0\0\0":
                ring[app[i - 9]] = name
            i = app.find(k, i + 1)
    return ring


def trust_problems(tar: str) -> list[str]:
    """Why this bundle's P4 app would refuse a test-signed update (empty: it would not)."""
    try:
        name, app = p4_app(tar)
    except HarnessError as e:
        return [str(e)]
    ring = image_ring(app)
    if "release" in ring.values():
        return [f"{name}: trusts the RELEASE ring {ring} (build with --//firmware/ota:trust=test)"]
    if "test" not in ring.values():
        return [f"{name}: no TEST key in its ring {ring}"]
    return []


def app_version_string(app: bytes) -> str:
    """The image's LM_VERSION (build_info.h: the stamped `git describe`, e.g.
    "1.19.4-405-gc9449a5c93"); esp_app_desc's version is the short commit, not it."""
    m = re.search(rb"(\d{1,4}\.\d{1,4}\.\d{1,4}-\d+-g[0-9a-f]{7,40})\0", app)
    return m.group(1).decode() if m else ""


def bare_floor(nvs_version: int, built: str) -> int:
    """lm_safestart::bare_floor (safe_start_core.h), line for line."""
    if nvs_version:
        return nvs_version
    c = built[1:] if built.startswith("v") else built
    part, i = [0, 0, 0], 0
    for k in range(3):
        digits = 0
        while i < len(c) and c[i].isdigit():
            digits += 1
            if digits > 4:
                return 0
            part[k] = part[k] * 10 + int(c[i])
            i += 1
        if not digits:
            return 0
        if k < 2:
            if i >= len(c) or c[i] != ".":
                return 0
            i += 1
    return part[0] * 1000000 + part[1] * 1000 + part[2]


# frontend_area.h: the slot's area for the C6 bundle that follows the image in a payload.
AREA_LO, AREA_HI, AREA_SIZE, AREA_ALIGN = 0x700000, 0xB00000, 0x200000, 0x1000


def image_len(app: bytes) -> int:
    """fe_area::ImageEnd's answer (as firmware/p4/frontend_area/payload.py has it)."""
    segments, pos = app[1], 24
    for _ in range(segments):
        (n,) = struct.unpack_from("<I", app, pos + 4)
        pos += 8 + n
    pos = (pos + 1 + 15) & ~15
    return pos + (32 if app[23] == 1 else 0)


def slot_room(tar: str) -> tuple[int, bool]:
    """(app1's size, whether the areas are usable) from the bundle's partition table."""
    _n, tbl = tar_file(tar, lambda n: n.startswith("partitions") and n.endswith(".bin"))
    parts = {}
    for i in range(0, len(tbl), 32):
        e = tbl[i : i + 32]
        if e[:2] != b"\xaa\x50":
            break
        addr, size = struct.unpack_from("<II", e, 4)
        parts[e[12:28].rstrip(b"\0").decode()] = (addr, size)
    usable = all(not (a < AREA_HI and a + s > AREA_LO) for a, s in parts.values())
    return parts["app1"][1], usable


def layout_problems(payload: bytes, slot: int, area_ok: bool) -> list[str]:
    """What on_chunk / on_finish / the next start would refuse in a P4 payload: the image
    (its appended SHA-256, as esp_image_verify), the slot, and the C6 bundle after it in
    the area, known by its SHA-256 in the new image (carried_bundle.cpp)."""
    n = image_len(payload)
    img, out = payload[:n], []
    if n > len(payload) or hashlib.sha256(img[:-32]).digest() != img[-32:]:
        out.append("the P4 image's appended SHA-256 does not match")
    if n > slot:
        out.append(f"the P4 image ({n} B) does not fit the slot ({slot} B)")
    bundle = payload[(n + AREA_ALIGN - 1) & ~(AREA_ALIGN - 1) :]
    if bundle:
        if not area_ok:
            out.append("a C6 bundle follows the image but the areas are not usable")
        if bundle[:4] != b"C6B1":
            out.append("what follows the image is not a C6 bundle")
        if len(bundle) > AREA_SIZE:
            out.append(f"the C6 bundle ({len(bundle)} B) does not fit its area")
        if hashlib.sha256(bundle).digest() not in img:
            out.append("the new image does not carry this C6 bundle's SHA-256")
    return out


def offer_result(tool, pkg, ring, floor, room, downgrade, chunk=4096) -> str:
    """The receiver's answer to `pkg` (ota_sign offer: the OTA core's C ABI, as the P4
    calls it): "ok" or its refusal code."""
    with tempfile.TemporaryDirectory() as d:
        specs = []
        for kid, name in sorted(ring.items()):
            p = os.path.join(d, f"{name}.pub")
            with open(p, "w") as f:
                f.write(KEYS[name].hex() + "\n")
            specs.append(f"{kid}={p}")
        cmd = [tool, "offer", "--package", pkg, "--ring", ",".join(specs) or "0=/nonexistent"]
        cmd += [
            "--chip",
            "esp32p4",
            "--room",
            str(room),
            "--floor",
            str(floor),
            "--chunk",
            str(chunk),
        ]
        if downgrade:
            cmd.append("--allow-downgrade")
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        return f"tool failed: {(r.stderr or r.stdout).strip()[:200]}"
    j = json.loads(r.stdout.strip().splitlines()[-1])
    return j["result"] if j["result"] == "ok" else f"{j['result']} ({j['stage']})"


def split_at_pause(text: str, tool: str) -> tuple[str, str]:
    """The capture around the LAST time `tool` took the port: (what it read before the pause,
    what it read after it started again). Without such a pause: ("", text)."""
    at = text.rfind(f"[capture] paused for: {tool}")
    if at < 0:
        return "", text
    back = text.find("[capture] started on", at)
    after = (
        ""
        if back < 0
        else text[text.find("\n", back) + 1 if text.find("\n", back) >= 0 else len(text) :]
    )
    return text[:at], after


ABORT_RE = re.compile(r"abort\(\) was called")


def starts_text(st: list[tuple[str, str]]) -> str:
    return ", ".join(f"{r}:{k}" for r, k in st) or "none"


def poweron_count(st: list[tuple[str, str]]) -> int:
    return sum(1 for r, _ in st if r == "POWERON")


class BareGate(Gate):
    def __init__(self, args, res=None) -> None:
        super().__init__(args, res)
        self.ble_addr: str | None = None
        self.usb_loop_text = ""

    def flash_tar(
        self,
        ph: Phase,
        tar: str,
        tag: str,
        erase_fs: bool,
        seconds: int = 75,
        monitor: bool = True,
        copy: bool = True,
    ) -> tuple[int, str]:
        """hitl-flash. monitor=False: only the flash's own console read after its reset
        (hitl-flash reads the boot while it sets the board name; that open never resets),
        no hitl-monitor after it (that open pulses EN: a POWERON)."""
        remote = f"{self.res.tmp}/{os.path.basename(tar)}"
        if copy:
            self.res.scp_to([tar])
        flags = "--erase-fs " if erase_fs else ""
        mon = f"--monitor --monitor-seconds {seconds}" if monitor else ""
        p = self.res.ssh_serialized(
            f"hitl-flash {remote} {flags}{mon}".rstrip(),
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
        self.usb_loop_text = ""
        rc, flog = self.flash_tar(ph, self.args.crash_tar, "crash", erase_fs=False, monitor=False)
        st = starts(flog)
        ph.note(f"starts after the first flash: {starts_text(st)}")
        n = len(CRASH_RE.findall(flog))
        ph.check("loops", rc == 0 and n >= 2, f"{n} test-image crashes on the flash's console")
        # Only the flash's own reset (one POWERON); the loop's restarts are its own panics.
        ph.check(
            "no_reset_but_the_flash_1",
            poweron_count(st) == 1,
            f"{poweron_count(st)} POWERON starts (want 1: the flash's reset)",
        )
        if not self.args.usb_repeat:
            # A flash over a running loop passed in hold 4 (start code unchanged since):
            # the loop this flash started runs on into the bare start.
            ph.note("the pulse + second flash over a running loop: not repeated (hold 4 passed)")
            self.console_since("usb-before-bare")  # bare reads the capture from here on
            self.usb_loop_text = flog
            return ph
        # The loop reaches its bare start ~35 s after a reset, about when hitl-flash ends:
        # one deliberate EN pulse starts a fresh loop, and the second flash follows at once
        # (the bundle is on the rig already), well inside it.
        pulse = self.console(4, "usb-pulse", reset=True)
        t_pulse = time.monotonic()
        pst = starts(pulse)
        ph.note(f"after the deliberate EN pulse: {starts_text(pst)}")
        # The capture since the pulse, up to the flash (bare reads the capture from here on;
        # what came between the pulse's read and the flash taking the port, bare reads).
        _, before = split_at_pause(self.console_since("usb-before-second-flash"), "hitl-monitor")
        t_flash = time.monotonic()
        rc2, flog2 = self.flash_tar(
            ph, self.args.crash_tar, "crash-again", erase_fs=False, monitor=False, copy=False
        )
        seen = pst + starts(before)
        crashes_before = len(CRASH_RE.findall(pulse)) + len(ABORT_RE.findall(before))
        looping = (
            bool(pst)
            and pst[0][0] == "POWERON"
            and not any(k.startswith("bare") for _, k in seen)
            and crashes_before >= 1
        )
        ph.note(
            f"second flash called {t_flash - t_pulse:.0f} s after the pulse, took "
            f"{time.monotonic() - t_flash:.0f} s; before it: {starts_text(seen)}, "
            f"{crashes_before} crash(es), no bare start"
        )
        ph.check(
            "usb_flash_while_looping",
            rc2 == 0 and looping,
            f"rc={rc2}; from the pulse to the flash: {starts_text(seen)}",
        )
        st2 = starts(flog2)
        ph.note(f"starts after the second flash: {starts_text(st2)}")
        self.usb_loop_text = flog2
        return ph

    # --- the bare start ------------------------------------------------------------
    def bare(self) -> Phase:
        """From the second flash's reset on, nothing reopens the port or pulses EN: the
        console comes from the reservation's capture only (it never resets the board)."""
        ph = Phase("bare")
        text = getattr(self, "usb_loop_text", "")
        deadline = time.monotonic() + 300
        first = True
        while time.monotonic() < deadline and not BARE_RE.search(text):
            time.sleep(10)
            got = self.console_since(f"bare-wait-{int(time.monotonic())}")
            if first:
                # Lines from just before the second flash took the port belong to the loop
                # it flashed over, not to the starts after it.
                tail, got = split_at_pause(got, "hitl-flash")
                ph.note(
                    f"until the second flash took the port: {len(ABORT_RE.findall(tail))} more "
                    f"crash(es), starts {starts_text(starts(tail))}"
                )
                first = False
            text += got
        st = starts(text)
        ph.note(f"starts up to the bare start: {starts_text(st)}")
        m = BARE_RE.search(text)
        ph.check("bare_start", bool(m), f"starts {starts_text(st)}")
        ph.check(
            "no_reset_but_the_flash_2",
            poweron_count(st) <= 1,
            f"{poweron_count(st)} POWERON starts since the second flash (want 1: its reset)",
        )
        self.save("console-bare.log", text)
        if not m:
            return ph
        fs = [
            ln for ln in text[m.start() :].splitlines() if "littlefs" in ln.lower() or "/lfs" in ln
        ]
        ph.note(f"file-system lines after the bare start: {fs[:5] or 'none'}")
        if self.host is None:
            ph.check("network_checks", False, "no provisioned address (setup did not provision)")
            return ph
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
        if not self.ble_addr:
            ph.check("ble_address", False, "no Bluetooth address (setup never saw the identity)")
            return ph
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
        if self.host is None:
            ph.check("locked_checks", False, "no provisioned address (setup did not provision)")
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
            if self.host is None:
                raise HarnessError("no provisioned address")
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

    def preflight(self) -> Phase:
        """Offline, before any reservation: every package the hold sends, through the
        receiver's own checks against exactly the image that will get it (the crash image,
        in its bare start), with the answer the board must give."""
        a, ph = self.args, Phase("preflight")
        for tar in (a.normal_tar, a.crash_tar):
            bad = trust_problems(tar)
            ph.check(f"trust_{os.path.basename(tar)}", not bad, "; ".join(bad) or "TEST ring")
        try:
            _n, app = p4_app(a.crash_tar)
            ring = image_ring(app)
            slot, area_ok = slot_room(a.crash_tar)
        except (HarnessError, KeyError, struct.error) as e:
            ph.check("crash_image", False, str(e))
            return ph
        built = app_version_string(app)
        # USB-flashed: NVS records no version (hold 4: app_version 0), so the built one.
        floor = bare_floor(0, built)
        room = slot + (AREA_SIZE if area_ok else 0)
        ph.note(f"crash image: ring {ring}, built {built!r} -> bare floor {floor}, room {room}")
        ph.check("bare_floor", floor > 0, f"LM_VERSION {built!r} -> {floor}")
        cases = [
            ("update_wifi", a.update_pkg, False, "ok"),
            ("update_ble", a.update_pkg, False, "ok"),
        ]
        if a.older_pkg:
            # Sent with allow_downgrade; the bare start ignores it (ota_p4.cpp on_begin).
            cases.insert(0, ("older_wifi", a.older_pkg, False, "downgrade"))
        for name, pkg, downgrade, want in cases:
            try:
                got = offer_result(a.ota_sign, pkg, ring, floor, room, downgrade)
            except (OSError, subprocess.SubprocessError, ValueError, KeyError) as e:
                got = f"{type(e).__name__}: {e}"
            ph.check(f"offer_{name}", got.split(" ")[0] == want, f"want {want}, got {got}")
        try:
            _m, payload, man = oc.split_package(open(a.update_pkg, "rb").read())
            bad = layout_problems(payload, slot, area_ok)
            ph.check(
                "update_layout", not bad, "; ".join(bad) or f"{man.size} B: image + C6 bundle fit"
            )
        except (OSError, oc.OtaError, struct.error, IndexError) as e:
            ph.check("update_layout", False, str(e))
        return ph

    def run(self) -> int:
        a = self.args
        pre = self.preflight()
        log(pre.line())
        for n in pre.notes:
            log(f"    {n}")
        if pre.verdict != "PASS":
            log("[bare] nothing reserved: fix the bundles first")
            return 1
        try:
            self.res.acquire()
            log(f"[bare] reserved {self.res.id} on {self.res.host} unit {self.res._unit}")
            for step in (self.setup, self.usb, self.bare, self.ble):
                try:
                    ph = step()
                except IdentityMismatch as e:
                    ph = Phase("identity")
                    ph.check("same_board", False, str(e))
                    self.phases.append(ph)
                    break  # never talk to another board: straight to clean-up
                except (HarnessError, ReserveError, Exception) as e:  # noqa: BLE001
                    ph = Phase(step.__name__)
                    ph.check("ran", False, f"{type(e).__name__}: {e}")
                self.phases.append(ph)
                if ph.verdict != "PASS":
                    log(f"[bare] {ph.name} did not pass: recorded; the next phase still runs")
            try:
                self.phases.append(self.cleanup())
            except Exception as e:  # noqa: BLE001
                ph = Phase("cleanup")
                ph.check("ran", False, f"{type(e).__name__}: {e}")
                self.phases.append(ph)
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


def _runfile(path: str, fallback: str) -> str:
    try:
        from python.runfiles import runfiles

        p = runfiles.Create().Rlocation(path)
    except Exception:  # noqa: BLE001
        p = None
    return p if p and os.path.exists(p) else fallback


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
    ap.add_argument("--ota-sign", default=_runfile("_main/firmware/ota/ota_sign", "ota_sign"))
    ap.add_argument(
        "--usb-repeat",
        action="store_true",
        help="repeat the EN pulse + flash over a running loop (passed in hold 4)",
    )
    ap.add_argument("--min-console-lines", type=int, default=10)
    ap.add_argument("--scheme", default="wss", help=argparse.SUPPRESS)
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(BareGate(parse_args()).run())
