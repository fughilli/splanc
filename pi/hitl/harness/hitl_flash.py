"""hitl-flash: flash a bundle (flash.json + bins) onto a reserved DUT with esptool, then
tell the app the rig's board and TX attenuation, and (--monitor) read its console.

ONE source for both copies: the rig image's /bin/hitl-flash (pi/hitl/nix/container.nix
reads this file, prepends its python and fills in the two tool paths below), and the
harness's copy, which hitl_client ships into every reservation and puts first on PATH
(harness/toolbox.py), so a fix here reaches every rig when it merges, before any image
update. Runs in the reservation container: stdlib + pyserial only.
"""

import argparse  # noqa: E401
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

# Filled in by container.nix (replaceStrings); the harness copy keeps the markers and
# finds the tools on the toolbox PATH instead.
HITL_MONITOR = "@hitlMonitor@"
ESPTOOL5 = "@esptool5@"


def tool_path(filled, name):
    return filled if os.path.isabs(filled) else (shutil.which(name) or name)


def flasher(chip):
    # esptool 5 for the ESP32-P4 (4.8.1 cannot sync with its rev 3.x ROM).
    return tool_path(ESPTOOL5, "esptool5") if chip == "esp32p4" else "esptool"


def syntax(tool="esptool"):
    v = subprocess.run([tool, "version"], capture_output=True, text=True)
    m = re.search(r"v?(\d+)\.", (v.stdout or "") + (v.stderr or ""))
    major = int(m.group(1)) if m else 4
    return (
        ("write-flash", "--flash-mode", "--flash-freq", "--flash-size")
        if major >= 5
        else ("write_flash", "--flash_mode", "--flash_freq", "--flash_size")
    )


# --before from the DUT's catalog identity, never esptool's auto-detection:
# esptool looks the port up in sysfs BY NAME, and this container's renamed
# /dev/ttyACM0 is the host's ttyACM0 there (rig-5: a CH343 bridge), so it
# would pick the classic DTR/RTS reset and miss download mode on a native
# USB-JTAG C6. Mirrors pi/hitl/harness/esptool_reset.py (kept in step by
# pi/hitl/tests/test_esptool_reset.py).
def esptool_before(dut):
    suf = "" if str(dut) == "0" else "_" + str(dut)
    explicit = os.environ.get("HITL_ESPTOOL_BEFORE" + suf, "").strip()
    if explicit:
        return explicit.lower().replace("-", "_")
    if os.environ.get("HITL_UNIT_TYPE", "").strip() in ("esp32c6", "esp32c3"):
        return "usb_reset"
    if re.match(
        r"^[0-9A-Fa-f]{2}([:-]?[0-9A-Fa-f]{2}){5}$",
        os.environ.get("HITL_ADAPTER_SERIAL" + suf, "").strip(),
    ):
        return "usb_reset"
    return "default_reset"


def dut_port(dut, explicit):
    # Resolve the serial port for a reserved DUT: --port wins; else the
    # daemon-set HITL_TTY[_N] for DUT N; else the ttyACMN positional default.
    if explicit:
        return explicit
    suf = "" if str(dut) == "0" else "_" + str(dut)
    return os.environ.get("HITL_TTY" + suf, "/dev/ttyACM" + ("0" if suf == "" else str(dut)))


# The DUT's board identity (hitl-app.nix dutBoards -> /run/hitl/dut/board-<unit>),
# for boards whose wiring the firmware must know (firmware "BOARD <name>"; the XIAO
# C6's RF switch). Keyed by the reserved unit's name ($HITL_UNIT[_N]); "" = none.
def dut_board(dut):
    suf = "" if str(dut) == "0" else "_" + str(dut)
    # $HITL_FLASH_BOARD[_N] forces the board step on any unit (board_apply_gate).
    forced = os.environ.get("HITL_FLASH_BOARD" + suf, "").strip()
    if re.match(r"^[a-z0-9-]{1,15}$", forced):
        return forced
    unit = os.environ.get("HITL_UNIT" + suf, "").strip()
    if not re.match(r"^[A-Za-z0-9._-]{1,64}$", unit):
        return ""
    try:
        v = open("/run/hitl/dut/board-" + unit).read().strip()
    except OSError:
        return ""
    return v if re.match(r"^[a-z0-9-]{1,15}$", v) else ""


# After the flash, everything the rig tells the app (the board, the TX attenuation)
# goes over ONE port open, and on a loader-layout bundle that open stays up until
# the app has marked itself valid. Every open of a native-USB C6's port resets the
# chip, and a fresh loader+app install boots on probation ("[ota] ... pending=1")
# until it has run healthy for 20 s: the first reset in that window costs the
# loader's one power-loss retry, the second rolls the install back into the update
# loader. One open per step (board, then TX attenuation, then hitl-monitor) did
# exactly that to rig-4's XIAOs, the only units with a board step (trains
# 1226-455/457, "the device is in its update loader").
def boot_state(buf):
    # The DUT's state from its console so far, the latest line deciding:
    # ("loader", reason) once the update loader is serving (recovery / status
    # lines; the one-retry line is not one), ("valid", "") once a probation boot
    # was marked valid or the app booted already valid, ("pending", "") while an
    # install is on probation, ("", "") before any of it. Only pending=1 is probation:
    # pending=2 and 3 are the app's own trial (trial.h), valid since its first moments,
    # and it never prints "healthy after ... marked valid".
    state = ("", "")
    for ln in buf.decode("utf-8", "replace").splitlines():
        m = re.search(r"\[loader\] (?:recovery: reason=|status reason=)([a-z_]+)", ln)
        if m:
            state = ("loader", m.group(1))
            continue
        if re.search(r"\[ota\] healthy after \d+ ms: marked valid", ln):
            state = ("valid", "")
            continue
        m = re.search(r"\[ota\] layout=loader\+app\b.*\bpending=(\d)", ln)
        if m:
            state = ("pending", "") if m.group(1) == "1" else ("valid", "")
    return state


def loader_layout(manifest):
    # A loader+app bundle (firmware/player_app BUILD: flash.json "ota" block, the
    # loader image at the factory slot).
    if str((manifest.get("ota") or {}).get("layout", "")).startswith("loader"):
        return True
    # By image name: the loader image (esp32c6_loader*.bin). Not the ROM's second-stage
    # "bootloader" every bundle carries at 0x0: matching that sent every app-only
    # bundle into the valid-install wait (90 s, then a warning) on each flash.
    return any(
        _is_loader_image(os.path.basename(str(img.get("file", ""))))
        for img in manifest.get("images", [])
    )


def _is_loader_image(name):
    return "loader" in name.replace("bootloader", "")


def bundle_has_app(manifest):
    # Whether the bundle writes an app. A loader-layout manifest says where the app
    # slot starts ("ota" app_offset): the bundle has an app iff an image lands at or
    # past it. hitl_ota's migrate_phase1 (table + erased otadata + loader, nothing at
    # the app slot) has none, and the update loader serving after it is the expected
    # result (reason=no_app), not a fault. Without that block, assume an app.
    off = (manifest.get("ota") or {}).get("app_offset")
    if not off:
        return True
    try:
        app = int(str(off), 16)
        return any(int(str(img.get("offset", "0")), 16) >= app for img in manifest["images"])
    except (KeyError, TypeError, ValueError):
        return True


# esp_reset_reason_t of a reset the HOST caused (USB-Serial-JTAG / JTAG): a port
# open, a monitor, a debugger. Anything else that ended a boot on probation (panic,
# watchdog, software restart, a failed health check with no reset line at all) is
# the firmware's.
HOST_RESETS = (11, 12)


def last_boot_died_reset(buf):
    # The reset reason on the latest "[loader] app boot died ... reset=N" line (the
    # boot-mark report the loader prints when a boot on probation ended), else None.
    found = None
    for m in re.finditer(
        r"\[loader\] app boot died at step \d+.*?\breset=(\d+)", buf.decode("utf-8", "replace")
    ):
        found = int(m.group(1))
    return found


def loader_verdict(state, reason, buf, has_app):
    """What the update loader serving after the flash means (pure):
    ("ok", "") when the app runs, or the bundle has no app (the loader is expected);
    ("rig", why) when the flash did not land (reason no_app / incomplete after writing
    an app) or the host reset the new app out of its verify window (the last boot
    died on a USB/JTAG reset); ("fail", why) otherwise: the new firmware itself fell
    back to the loader (crashed, hung, failed its health check, crash-looped), which
    must fail its PR, never be rerun as rig trouble."""
    if state != "loader" or not has_app:
        return "ok", ""
    if reason in ("no_app", "incomplete"):
        return "rig", "the app written by the flash is not there (reason=%s)" % reason
    rst = last_boot_died_reset(buf)
    if reason == "rolled_back" and rst in HOST_RESETS:
        return "rig", "the host reset it during its verify window (reset=%d)" % rst
    died = "" if rst is None else ", last boot died with reset=%d" % rst
    return "fail", "reason=%s%s" % (reason, died)


# A P4 lamp's mesh membership (and its admin key) lives on its C6 front end, which the
# P4's chip erase doesn't reach: one left by an earlier test makes the lamp refuse the
# next test's admin (MESH_ADMIN_LOCKED). The P4 passes "MESH ..." on to the front end and
# says so; the front end's own answer to it isn't shown, so that line is the confirmation.
FRONT_END_IMAGE = "c6_bundle.bin"
MESH_LEAVE_TIMEOUT_S = 40.0  # the P4 may first bring its front end up to date (~10 s)


def leave_old_mesh(m, erase_fs):
    """Whether the clean slate includes the front end's mesh (pure): a full erase with a
    bundle for a P4 that has one."""
    return bool(erase_fs) and any(i.get("file") == FRONT_END_IMAGE for i in m.get("images", []))


def post_flash(
    port,
    board,
    att,
    wait_valid,
    board_timeout=20.0,
    att_timeout=30.0,
    valid_timeout=90.0,
    out=None,
    watch_boot=False,
    leave_mesh=False,
):
    # Send "BOARD <name>" once a second until the app answers "[board] <name>" (the
    # app applies it live), then "WIFI TXATTEN <dB>" once a second until "[wifi]
    # TXATTEN <dB> dB" (the console only parses lines once the netstack loop runs),
    # then, when wait_valid, keep reading until the app is marked valid. Before the TX
    # attenuation, with leave_mesh: "MESH LEAVE" until the P4 has passed it on. Stops early
    # once the update loader is serving. Echoes what it reads, so a --monitor caller
    # still sees the boot log. Returns boot_state() of everything read.
    # watch_boot: with the steps done, keep the port open until the boot on it is
    # complete (complete_boot) plus BOOT_GRACE_S, at most BOOT_TIMEOUT_S.
    import time

    import serial

    steps = []
    if board:
        steps.append(
            (
                "board %s" % board,
                b"BOARD %s\n" % board.encode(),
                ("[board] %s" % board).encode(),
                board_timeout,
            )
        )
    if leave_mesh:
        steps.append(
            (
                "front end out of any mesh",
                b"MESH LEAVE\n",
                b"[link] console -> front end: MESH LEAVE",
                MESH_LEAVE_TIMEOUT_S,
            )
        )
    if att:
        steps.append(
            (
                "TX attenuation %d dB" % att,
                b"WIFI TXATTEN %d\n" % att,
                ("[wifi] TXATTEN %d dB" % att).encode(),
                att_timeout,
            )
        )
    ser, buf, seen = None, b"", 0
    t0 = time.time()
    step, step_end, last = 0, t0 + (steps[0][3] if steps else 0), 0.0
    boot_end, whole_at = None, None
    try:
        while True:
            now = time.time()
            if out is not None:
                out[:] = [buf]
            state = boot_state(buf)
            if state[0] == "loader":
                return state
            if step >= len(steps):
                if not wait_valid or state[0] == "valid" or now - t0 > valid_timeout:
                    if not watch_boot:
                        return state
                    if boot_end is None:
                        boot_end = max(t0 + BOOT_TIMEOUT_S, now + BOOT_AFTER_STEPS_S)
                    if not complete_boot(buf):
                        whole_at = None
                    elif whole_at is None:
                        whole_at = now
                    if now > boot_end or (whole_at is not None and now - whole_at >= BOOT_GRACE_S):
                        return state
            elif now > step_end:
                sys.stderr.write("hitl-flash: WARNING: DUT did not confirm %s\n" % steps[step][0])
                step += 1
                seen = len(buf)
                last = 0.0
                if step < len(steps):
                    step_end = now + steps[step][3]
                continue
            if ser is None:
                try:
                    ser = serial.Serial(port, 115200, timeout=0.2)
                    # RTS before DTR: the kernel raised both on open (harmless); DTR first
                    # would pass through RTS-high/DTR-low, which resets the C6
                    # (serial_capture.py has the same rule).
                    ser.rts = False
                    ser.dtr = False
                except Exception:
                    time.sleep(0.2)
                    continue
            try:
                if step < len(steps) and now - last >= 1.0:
                    ser.write(steps[step][1])
                    last = now
                chunk = ser.read(4096)
            except Exception:
                try:
                    ser.close()
                except Exception:
                    pass
                ser = None
                time.sleep(0.2)
                continue
            if not chunk:
                continue
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
            buf += chunk
            if step >= len(steps):
                continue
            name, _, want, _ = steps[step]
            tail = buf[seen:]
            done = want in tail
            if done:
                sys.stderr.write("hitl-flash: DUT %s applied\n" % name)
            elif (
                name.startswith("TX") and b"[wifi] TXATTEN unsupported" in tail
            ):  # an LM_LINK build: no own radio
                sys.stderr.write(
                    "hitl-flash: this build has no radio of its own; TXATTEN unsupported\n"
                )
                done = True
            elif name.startswith("TX") and re.search(
                rb"WIFI SCANMISS <n>\r?\n", tail
            ):  # older firmware's help line
                sys.stderr.write("hitl-flash: this firmware has no WIFI TXATTEN; full power\n")
                done = True
            if done:
                if steps[step][1] == b"MESH LEAVE\n":
                    time.sleep(1.0)  # the front end erases it on its next pass, before any reset
                step += 1
                seen = len(buf)
                last = 0.0
                if step < len(steps):
                    step_end = time.time() + steps[step][3]
    finally:
        if ser is not None:
            ser.close()


# What one complete boot of a C6 player shows on its console: the app started, Bluetooth
# (Improv) is up, and setup() ran to its end. The ROM's own banner is not required: the
# first open after a flash often comes too late for it (the USB re-enumerates), and only
# the app can print BOOT_APP. provision.ensure_booted takes either line as proof too.
BOOT_ROM = "SPI_FAST_FLASH_BOOT"
BOOT_APP = "[boot] reset_reason="
BOOT_BLE = "[ble] advertising"
BOOT_DONE = "[heap] boot done:"
# How long post_flash waits for the rest of that boot: until the port has been open this
# long (a boot takes ~5 s) or for this long after the last setting was confirmed (a boot
# is over by then), whichever is later. Then how long it reads on after the last line
# (the settings just sent are written to flash by then).
BOOT_TIMEOUT_S = 10.0
BOOT_AFTER_STEPS_S = 2.0
BOOT_GRACE_S = 1.0


def complete_boot(buf):
    """Whether the LATEST boot on the console `buf` is a complete one (pure). A reset
    after the evidence starts over: only what follows the last start (the ROM's
    banner or the app's first line) counts, and a panic or the update loader in it is
    never a complete boot."""
    text = buf.decode("utf-8", "replace")
    at = max(text.rfind(BOOT_ROM), text.rfind(BOOT_APP))
    if at < 0:
        return False
    boot = text[at:]
    if BOOT_APP not in boot:
        return False
    if "Guru Meditation" in boot or "Backtrace" in boot or "[loader] recovery:" in boot:
        return False
    return BOOT_BLE in boot and BOOT_DONE in boot


def one_boot_enough(chip, erase_fs, monitor, env):
    """Whether --monitor may end on the boot post_flash itself watched, instead of opening
    the port again (which resets the board) to watch a second one (pure). Only after a
    full erase: such a board has no credentials, so nothing follows its boot; without the
    erase the caller wants what comes after (the rejoin). A test about the flash or the
    boot itself asks for the second boot with HITL_FLASH_MONITOR=full."""
    return (
        monitor
        and erase_fs
        and chip == "esp32c6"
        and env.get("HITL_FLASH_MONITOR", "").strip() != "full"
    )


TXATTEN_FILE = "/run/hitl/dut/txatten-db"


def txatten_db():
    try:
        v = int(open(TXATTEN_FILE).read().strip() or 0)
    except (OSError, ValueError):
        return 0
    return max(0, min(v, 25))


def flash_cmd(m, d, port, baud, dut, before=None, erase_fs=False, spelling=None):
    """The esptool command line that writes bundle manifest `m` (extracted in `d`)
    and hard-resets into the app. --before is always explicit: the caller's, else the
    DUT's catalog identity (esptool_before), never esptool's auto-detection.
    `spelling` is syntax()'s tuple (default: ask the tool)."""
    tool = flasher(m["chip"])
    wf, fm, ff, fs = spelling or syntax(tool)
    before = (before or esptool_before(dut)).replace("-", "_")
    if wf == "write-flash":  # esptool v5 spells the reset modes with dashes
        before = before.replace("_", "-")
    # Flash and hard-reset into the app; the monitor then reads the boot logs
    # that follow (reopen-on-disconnect survives the native-USB re-enumeration).
    cmd = [tool, "--chip", m["chip"], "--port", port, "--baud", baud, "--before", before]
    cmd += ["--after", "hard-reset" if wf == "write-flash" else "hard_reset"]
    cmd += [wf, fm, m.get("flash_mode", "keep"), ff, m.get("flash_freq", "keep")]
    cmd += [fs, m.get("flash_size", "keep")]
    if erase_fs:
        cmd.append("--erase-all")  # erase whole chip before programming
    for img in m["images"]:
        cmd += [img["offset"], os.path.join(d, img["file"])]
    return cmd


# -- the storage rule (#2041), the same as the web installer's (web/src/flash) ----------
# The firmware never formats a storage area that holds something it can't mount. A board
# that ran other firmware has such an area, so the install clears it first. littlefs keeps
# its name at byte 8 of block 0 or 1, at every moment: named there = a lamp's data, kept.
STORAGE_HEAD = 2 * 4096


def named_superblock(head):
    return any(head[b + 8 : b + 16] == b"littlefs" for b in (0, 4096))


def storage_before_install(first, second):
    """ "erase", or "keep": a named copy in either read, a short read, or two that differ."""
    if len(first) != STORAGE_HEAD or first != second or named_superblock(first):
        return "keep"
    return "keep" if first.count(0xFF) == len(first) else "erase"


def storage_area(table):
    """(offset, size) of the "spiffs" partition in a partition table image, or None."""
    for i in range(0, len(table) - 31, 32):
        e = table[i : i + 32]
        if e[:2] != b"\xaa\x50":
            break
        if e[12:28].rstrip(b"\0") == b"spiffs":
            return int.from_bytes(e[4:8], "little"), int.from_bytes(e[8:12], "little")
    return None


def clear_foreign_storage(base, dashed, area):
    """Read the area's start twice and erase the area when it holds something that is not
    ours. `base`: the esptool command up to its subcommand. False: the erase failed."""
    off, size = area
    read, erase = ("read-flash", "erase-region") if dashed else ("read_flash", "erase_region")
    # No reset in between: the firmware on the board must not run and write its area again.
    base = list(base)
    if "--after" in base:
        at = base.index("--after")
        del base[at : at + 2]
    base += ["--after", "no-reset" if dashed else "no_reset"]
    heads = []
    with tempfile.TemporaryDirectory(prefix="storage-") as d:
        for n in range(2):
            path = os.path.join(d, str(n))
            if subprocess.call(base + [read, hex(off), hex(STORAGE_HEAD), path]):
                sys.stderr.write("flash: could not read the storage area; leaving it as it is\n")
                return True
            with open(path, "rb") as f:
                heads.append(f.read())
    if storage_before_install(*heads) == "keep":
        return True
    sys.stderr.write("flash: the storage area holds no lamp data: erasing %#x+%#x\n" % (off, size))
    return subprocess.call(base + [erase, hex(off), hex(size)]) == 0


def bundle_storage_area(m, d):
    for img in m["images"]:
        if int(str(img["offset"]), 16) == 0x8000:
            with open(os.path.join(d, img["file"]), "rb") as f:
                return storage_area(f.read())
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument(
        "--dut", default="0", help="reserved DUT index (0,1,...); resolves --port from HITL_TTY[_N]"
    )
    ap.add_argument("--port", default=None, help="serial port (overrides --dut)")
    ap.add_argument("--baud", default="460800")
    ap.add_argument(
        "--before",
        default=None,
        help="esptool --before (default: usb_reset for a native USB-JTAG DUT, else default_reset)",
    )
    ap.add_argument("--monitor", action="store_true", help="read serial after flashing")
    ap.add_argument("--monitor-seconds", type=float, default=10.0)
    # HITL clean-slate: full chip erase before writing, so the DUT comes up with
    # an empty NVS (no stored WiFi creds -> it does NOT auto-join, it waits in
    # soft-AP for provisioning) and an empty littlefs (no stale maps). This is a
    # RIG-ONLY knob: live-device firmware updates use a different path and keep
    # their stored maps + WiFi config. write_flash still repopulates the 4 images.
    ap.add_argument(
        "--expect",
        choices=("auto", "app", "loader"),
        default="auto",
        help="what should run after the flash: auto (from flash.json: the loader only when "
        "the bundle writes no app), app, or loader",
    )
    ap.add_argument(
        "--erase-fs",
        action="store_true",
        help="full chip erase first (wipe NVS creds + littlefs) — HITL clean slate",
    )
    a = ap.parse_args()
    a.port = dut_port(a.dut, a.port)
    d = tempfile.mkdtemp(prefix="hitl-flash-")
    with tarfile.open(a.bundle) as t:
        t.extractall(d)
    m = json.load(open(os.path.join(d, "flash.json")))
    cmd = flash_cmd(m, d, a.port, a.baud, a.dut, a.before, a.erase_fs)
    area = None if a.erase_fs else bundle_storage_area(m, d)
    if area:
        sub = next(i for i, c in enumerate(cmd) if c in ("write-flash", "write_flash"))
        if not clear_foreign_storage(cmd[:sub], cmd[sub] == "write-flash", area):
            sys.exit(2)
    sys.stderr.write("+ " + " ".join(cmd) + "\n")
    rc = subprocess.call(cmd)
    if rc:
        sys.exit(rc)
    # The rig's DUT TX attenuation (hitl-app.nix dutTxAttenDb, mounted at
    # TXATTEN_FILE): tell the freshly booted app over the console. The firmware
    # applies it at once and persists it in littlefs, so later resets keep it; an
    # --erase-fs wiped the old copy, hence every flash. Failure only warns.
    # The DUT's board identity first (the app applies it live). Both in one port
    # open (post_flash), held on a loader-layout bundle until the install is valid.
    board = dut_board(a.dut)
    att = txatten_db()
    has_app = bundle_has_app(m) if a.expect == "auto" else a.expect == "app"
    wait_valid = loader_layout(m) and has_app
    seen = [b""]
    one_boot = one_boot_enough(m["chip"], a.erase_fs, a.monitor, os.environ)
    state, reason = post_flash(
        a.port,
        board,
        att,
        wait_valid,
        out=seen,
        watch_boot=one_boot,
        leave_mesh=leave_old_mesh(m, a.erase_fs),
    )
    kind, why = loader_verdict(state, reason, seen[0], has_app)
    unit = os.environ.get("HITL_UNIT" + ("" if str(a.dut) == "0" else "_" + str(a.dut)), "") or "?"
    if state == "loader" and kind == "ok":
        sys.stderr.write(
            "hitl-flash: the update loader is serving (reason=%s), as expected: " % reason
            + "the bundle writes no app\n"
        )
    elif kind == "rig":
        # Rig trouble, not the firmware's: the CI verdict's dut_in_loader (RIG_DOWN).
        sys.stderr.write(
            "hitl-flash: RIG: DUT %s (%s) " % (unit, a.port)
            + "came up in its update loader after the flash"
            + " (reason=%s), not the app: %s\n" % (reason, why)
        )
        sys.exit(4)
    elif kind == "fail":
        # The new firmware fell back to the loader by itself: a product failure that
        # fails the test (and its PR), deliberately NOT worded as the RIG line above.
        sys.stderr.write(
            "hitl-flash: FAIL: the flashed firmware on DUT %s (%s) did not stay up: "
            % (unit, a.port)
            + "it fell back to its update loader (%s)\n" % why
        )
        sys.exit(5)
    if wait_valid and state != "valid":
        sys.stderr.write(
            "hitl-flash: WARNING: the install was not confirmed valid (state=%s)\n"
            % (state or "silent")
        )
    if not a.monitor:
        sys.exit(0)
    if one_boot and complete_boot(seen[0]):
        sys.stderr.write("hitl-flash: watched one complete boot; no second reset\n")
        sys.exit(0)
    # Otherwise the full window, on a second boot.
    # No monitor-side reset: the flash already reset into the app (and this open's
    # reset, after the install is valid, only reboots it).
    os.execv(
        tool_path(HITL_MONITOR, "hitl-monitor"),
        ["hitl-monitor", "--port", a.port, "--seconds", str(a.monitor_seconds)],
    )


if __name__ == "__main__":
    main()
