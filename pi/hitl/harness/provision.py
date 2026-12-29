"""Shared HITL provisioning helpers: get a freshly-flashed DUT onto WiFi over
ImprovBLE and work out its player-WebSocket address.

Extracted from hitl_e2e.py so the on-hardware FX benchmark (fx_bench.py) reaches
the board the SAME way the e2e does — one implementation of the fragile
provision/retry/reset dance, not two that can drift. Both the e2e driver and the
fx_bench harness import from here.

The BLE provisioner (hitl_improv.py) + its wire codec (improv.py) run in the
reservation's container (which has bleak and the host bluetoothd); we ship them
per-reservation rather than baking them into the image so a run doesn't depend on
the rig image being redeployed in lockstep. Both live next to this file.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import sys
import time
from urllib.parse import urlparse

import hitl_metrics
import phase_timer
from ble_lock_core import PROVISION_LOCK_WAIT_S


class HarnessError(RuntimeError):
    """A HITL step failed in a way worth reporting with a diagnostic."""


# The firmware prints this once it's running the app (not sitting in the ROM
# USB downloader); the ROM prints one of the download-mode markers instead when
# a reset lands in `wait usb download`. See pi/hitl/AGENTS.md "A typical E2E test".
BOOT_MARKER = "SPI_FAST_FLASH_BOOT"
# The app's own first line. It proves the same (the ROM downloader never runs the app),
# and it is there when a port opened just after a flash missed the ROM's banner.
APP_MARKER = "[boot] reset_reason="
_DOWNLOAD_MODE_MARKERS = ("wait usb download", "USB_BOOT", "DOWNLOAD(USB")
BOOT_ATTEMPTS = 3


def in_download_mode(log: str) -> bool:
    """True if the DUT reset into the ROM USB downloader instead of the app."""
    return any(marker in log for marker in _DOWNLOAD_MODE_MARKERS)


# The DUT's Improv/BLE service is up. The netstack firmware writes its serial log
# non-blocking (dropped, not stalled, when the USB-CDC FIFO is full), so the one-shot
# "[ble] advertising" line can be lost in the boot burst (e.g. while the first-boot
# littlefs format has the flash cache off); the periodic "[ble] link state=N" status
# line, N = 6 advertising / 7 connected, carries the same fact.
BLE_UP_RE = re.compile(r"\[ble\] advertising|\[ble\] link state=[67] ")


# Before a silent board is reset: is the reservation's serial node still the board? A C6
# reset that re-enumerates the USB device while the old tty is held open comes back under
# the next free name (ttyACM6 -> ttyACM5); the container keeps the old node, whose open
# then fails (ENXIO/ENODEV), so every reader (hitl-flash, the recorder, hitl-monitor, which
# retries quietly) sees silence from a board that runs. One line decides it: "open ok"
# with no output is a silent board, "open failed" a renamed port (rig-5 12-28 18:40, #2012).
TTY_PROBE = (
    "ls -la /dev/ttyACM* 2>&1; python3 -c 'import os\n"
    'p = os.environ.get("HITL_TTY", "/dev/ttyACM0")\n'
    'try:\n    os.close(os.open(p, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY)); print("[tty-probe]", p, "open ok")\n'
    'except OSError as e:\n    print("[tty-probe]", p, "open failed errno", e.errno, e.strerror)\''
)
# The reset after a silent boot, with the probe first (it must run before anything resets).
SILENT_RESET = TTY_PROBE + "; hitl-monitor --reset --seconds 12"


def ble_advertising(log: str) -> bool:
    """Whether the serial log shows the DUT's BLE (Improv) service up."""
    return BLE_UP_RE.search(log or "") is not None


def ensure_booted(res, log: str, monitor_seconds: float, attempts: int = BOOT_ATTEMPTS) -> str:
    """Ensure the freshly-flashed DUT booted the app; retry the *boot* if not.

    `log` is the serial captured by the initial flash+monitor. A C6 intermittently
    latches USB download mode after a flash: esptool's post-flash reset races the
    GPIO9/BOOT strap release over the native USB-Serial-JTAG, so the ROM samples
    the strap low and sits in `wait usb download` (rst:…, boot:0x0 USB_BOOT)
    instead of running the app — and SPI_FAST_FLASH_BOOT never prints. The flash
    write itself is fine; only the reset latched the wrong boot mode, and a clean
    re-reset (which re-samples the now-released strap) recovers it. So retry the
    boot — a bare reset, NOT a re-flash: the firmware is already written, and a
    re-flash would needlessly re-erase NVS/littlefs and cost ~30s. `hitl-monitor
    --reset` is the same already-deployed native-USB reset used between provision
    attempts. Returns the serial log that shows the successful boot; raises
    HarnessError once `attempts` boot observations are spent. A *persistent*
    download-mode (every reset lands there) is instead a real stuck-strap hardware
    fault (a held BOOT button), surfaced with a distinct human-actionable message.
    """
    for attempt in range(1, attempts + 1):
        if BOOT_MARKER in log or APP_MARKER in log:
            return log
        if attempt == attempts:
            if in_download_mode(log):
                raise HarnessError(
                    f"board stuck in USB download mode after {attempts} resets "
                    f"(no {BOOT_MARKER!r} in serial) — the GPIO9/BOOT strap is "
                    "likely held/stuck; a human must release BOOT and tap RESET"
                )
            raise HarnessError(f"board did not boot from flash (no {BOOT_MARKER!r} in serial)")
        why = "USB download mode" if in_download_mode(log) else "no boot banner"
        print(
            f"[flash] did not boot ({why}); re-resetting the DUT "
            f"(attempt {attempt + 1}/{attempts})…",
            flush=True,
        )
        # ssh_serialized: hitl-monitor drives the DUT's USB-serial, which contends with
        # a concurrent flash/reset on a single-USB-bus rig (Pi 3); serialize it there.
        proc = res.ssh_serialized(
            f"hitl-monitor --reset --seconds {monitor_seconds:g}",
            capture=True,
            timeout=monitor_seconds + 60,
        )
        log = (proc.stdout or "") + (proc.stderr or "")
        sys.stdout.write(log)
        if proc.returncode != 0:
            raise HarnessError(f"hitl-monitor exited {proc.returncode}")
    return log  # unreachable: the loop returns on boot or raises when spent


def setup_failed(tag: str, what: str, output: str = "", lines: int = 40) -> int:
    """Report a failed flash or provisioning of the DUT as a test FAILURE and return
    the exit code (1). It is never a SKIP (owner rule, 2026-12-04; see
    pi/hitl/ci/README.md): the image under test may not flash or join, and a broken
    bench is a failure to fix, not noise to hide.

    Prints `[tag] FAIL: <what>` (a failure marker the CI verdict reads) and the tail of
    the flash / provisioning output. Return it from the driver while the reservation
    is still open: `release()` saves the DUT serial log, and hitl_client's exit hook
    prints its tail when the process exits non-zero."""
    print(f"[{tag}] FAIL: {what}", flush=True)
    tail = "\n".join((output or "").strip().splitlines()[-lines:])
    if tail:
        print(f"[{tag}] flash/provisioning output (last {lines} lines):\n{tail}", flush=True)
    return 1


def ungraded(tag: str, why: str) -> int:
    """The test could not grade a provisioned DUT (no baseline connection, a reset it
    never came back from, a BLE scan that never saw it, ...): report a FAIL and return 1.

    Owner decision D-648: these used to be SKIPs (exit 0), which let a DUT, firmware or
    rig problem pass CI. Prints `[tag] FAIL: <why>` (a failure marker the CI verdict
    reads). Like setup_failed, return it while the reservation is still open, so the DUT
    serial log is saved and its tail printed when the process exits non-zero."""
    print(f"[{tag}] FAIL: {why}", flush=True)
    return 1


def no_ap(tag: str, res) -> int:
    """The reserved rig serves no AP: report a FAIL naming the rig and return 1.

    A broken rig is a CI failure, never a SKIP (owner rule; pi/hitl/ci/README.md), and
    unpinned reservations are routed away from rigs without an AP, so reaching one is a
    rig fault or a routing bug: both must be loud. The `(rig <url>)` suffix lets the
    CI verdict name the rig (verdict_core `no_ap`, a RIG_DOWN)."""
    print(f"[{tag}] FAIL: the rig serves no AP (rig {getattr(res, 'server', None)})", flush=True)
    return 1


class DutInLoaderError(RuntimeError):
    """The flash left the DUT in its update loader, not the app (a rolled-back
    install). Rig trouble, named as such for the CI verdict (verdict_core
    `dut_in_loader`, a RIG_DOWN), not left for a test to meet as "the device is in its
    update loader" (rig-4's XIAOs, trains 1226-455/457)."""


_LOADER_LINE = re.compile(r"\[loader\] (?:recovery: reason=|status reason=)([a-z_]+)")
_VALID_LINE = re.compile(r"\[ota\] healthy after \d+ ms: marked valid")
_RIG_FLASH_LOADER = re.compile(
    r"hitl-flash: RIG: (DUT .*came up in its update loader after the flash.*)"
)
_LAYOUT_LINE = re.compile(r"\[ota\] layout=loader\+app\b.*\bpending=(\d)")


def loader_reason(text: str) -> str | None:
    """The update loader's reason when the latest boot state in a flash/console log is
    the loader serving (its recovery / status lines; the one-retry line is not one),
    else None. A later app boot ("[ota] layout=..." / "marked valid") clears it. The
    rig side's hitl-flash reads the console the same way (nix/container.nix
    boot_state)."""
    reason = None
    for ln in (text or "").splitlines():
        m = _LOADER_LINE.search(ln)
        if m:
            reason = m.group(1)
        elif _VALID_LINE.search(ln) or _LAYOUT_LINE.search(ln):
            reason = None
    return reason


_FAIL_FLASH_LOADER = re.compile(r"hitl-flash: FAIL: (the flashed firmware .*fell back to .*)")
_BOOT_DIED_RESET = re.compile(r"\[loader\] app boot died at step \d+.*?\breset=(\d+)")
# esp_reset_reason_t of a host-caused reset (USB-Serial-JTAG, JTAG): hitl_flash.HOST_RESETS.
_HOST_RESETS = (11, 12)


def check_not_in_loader(text: str, res=None, expect_app: bool = True) -> None:
    """When the flash output ends with the DUT in its update loader: raise
    DutInLoaderError (rig trouble) if the flash did not land (reason no_app /
    incomplete) or the host reset the new app out of its verify window (its last boot
    died on a USB/JTAG reset); raise FlashError (a product FAIL, never rerun as rig
    trouble) if the new firmware fell back to the loader by itself. hitl-flash
    classifies the same way (hitl_flash.loader_verdict) and says which; this reads
    its line first and only judges the console itself for an older hitl-flash.
    `expect_app=False` (a bundle with no app): the loader serving is expected."""
    text = text or ""
    m = _RIG_FLASH_LOADER.search(text)
    if m:  # hitl-flash said it itself (rc=4), naming the unit
        raise DutInLoaderError(f"rig trouble: {m.group(1)}")
    m = _FAIL_FLASH_LOADER.search(text)
    if m:  # rc=5: the firmware's own fault
        raise FlashError(f"FAIL: {m.group(1)}")
    reason = loader_reason(text)
    if reason is None or not expect_app:
        return
    unit = getattr(res, "_unit", None) or getattr(res, "unit", None) or "?"
    server = getattr(res, "server", None)
    rig = f" (rig {server})" if server else ""
    resets = [int(x) for x in _BOOT_DIED_RESET.findall(text)]
    host_reset = reason == "rolled_back" and resets and resets[-1] in _HOST_RESETS
    if reason in ("no_app", "incomplete") or host_reset:
        raise DutInLoaderError(
            f"rig trouble: DUT {unit} came up in its update loader after the flash "
            f"(reason={reason}), not the app{rig}"
        )
    died = f", last boot died with reset={resets[-1]}" if resets else ""
    raise FlashError(
        f"FAIL: the flashed firmware on DUT {unit} did not stay up: it fell back to its "
        f"update loader (reason={reason}{died}){rig}"
    )


class FlashError(RuntimeError):
    """hitl-flash failed. Deliberately NOT a HarnessError, so no driver's bench
    handler can turn it into a SKIP: it propagates and fails the test."""


def check_flash(proc, lines: int = 40, res=None):
    """Raise FlashError (with the tail of hitl-flash's output) unless the flash
    succeeded; return `proc`. Wrap every `hitl-flash` call whose result a driver would
    otherwise ignore: a failed flash must FAIL, not test whatever image was already on
    the board (owner rule, 2026-12-04; pi/hitl/ci/README.md). A DUT left in its update
    loader raises DutInLoaderError first (rig trouble; `res` names the unit)."""
    check_not_in_loader((proc.stdout or "") + (proc.stderr or ""), res)
    if proc.returncode != 0:
        out = ((proc.stdout or "") + (proc.stderr or "")).strip().splitlines()[-lines:]
        raise FlashError(f"FAIL: flash failed rc={proc.returncode}\n" + "\n".join(out))
    return proc


def dut_target(redirect: str, scheme: str) -> tuple[str, int]:
    """Device redirect (http://<ip>/) -> (host, ws_port) for the player socket.

    Mirrors web/src/net/improv.ts wsUrlFromRedirect: the TLS app talks
    wss://<ip>:443/ws; the bench path is the plain ws://<ip>:81/ws socket.
    """
    host = urlparse(redirect).hostname
    if not host:
        raise HarnessError(f"could not parse a host from redirect URL {redirect!r}")
    return host, (443 if scheme == "wss" else 81)


# The provisioner + codec live next to this file (harness srcs -> both e2e and
# fx_bench runfiles), shipped into the reservation and run there.
_HERE = os.path.dirname(os.path.abspath(__file__))
_PROVISIONER = os.path.join(_HERE, "hitl_improv.py")
_CODEC = os.path.join(_HERE, "improv.py")


def _run_provisioner(
    res,
    ssid: str,
    password: str,
    timeout: float,
    address: str | None = None,
    result_out: dict | None = None,
) -> str:
    """One ImprovBLE provisioning attempt; returns the redirect URL or raises.

    When `address` is set, the scan pins that exact BLE MAC — so a stray Improv
    board in RF range (another rig's DUT, a bench spare) can never be provisioned
    in place of the board we actually flashed. Without it, the scan takes whatever
    named Improv device answers first, which is how a renamed stray got picked.
    """
    # Run with the container's python3 (has bleak); PYTHONPATH lets the shipped
    # hitl_improv import the shipped improv codec.
    cmd = (
        f"PYTHONPATH={res.tmp} python3 {res.tmp}/hitl_improv.py provision "
        f"--ssid {json.dumps(ssid)} --pass {json.dumps(password)} --timeout {timeout:g} "
        # Under the ssh limit below, so the provisioner answers with JSON (naming a rig
        # stall as "rig BLE stalled", a RIG_DOWN) instead of being killed mid-wait.
        f"--deadline {timeout + 170:g} --lock-wait {PROVISION_LOCK_WAIT_S:g}"
    )
    if address:
        cmd += f" --address {address}"
    # The provisioner now retries the BLE connect several times WITHIN one call
    # (hitl_improv._connect — the first connect to a freshly-booted C6 fails ~half
    # the time with a per-attempt connect timeout; see FUG-94), so a single call
    # can spend ~scan + N*connect_timeout + join before it reports. Give the ssh a
    # budget that comfortably covers that worst case rather than the old timeout+60.
    # The lock wait (another test holding the rig's AP lock) comes on top of that.
    proc = res.ssh(cmd, capture=True, timeout=timeout + 180 + PROVISION_LOCK_WAIT_S)
    out = (proc.stdout or "").strip()
    if proc.stderr:
        sys.stderr.write(proc.stderr)
    if result_out is not None:  # the provisioner's JSON (join_s etc.), pass or fail
        try:
            result_out.update(json.loads(out.splitlines()[-1]))
        except (ValueError, IndexError):
            pass
    if proc.returncode != 0:
        raise HarnessError(f"provisioner exited {proc.returncode}: {out}")
    try:
        result = json.loads(out.splitlines()[-1])
    except (ValueError, IndexError) as e:
        raise HarnessError(f"provisioner gave no JSON result: {out!r}") from e
    if not result.get("ok"):
        raise HarnessError(f"ImprovBLE provisioning failed: {result.get('error')}")
    urls = result.get("urls") or []
    if not urls:
        raise HarnessError(f"provisioning reported no redirect URL: {result}")
    return urls[0]


# The DUT prints its BLE advertising address on boot, e.g.
#   [ble] advertising "Led Widget CA2BFE" as 8c:fd:49:12:31:72 (Improv service …)
#   [player] identity 8C:FD:49:12:31:72 / "Led Widget CA2BFE" …
_BLE_MAC_RE = re.compile(r"advertising\b.*?\bas\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")
_IDENTITY_MAC_RE = re.compile(r"identity\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")


def reserved_board_ble_mac(res, seconds: float = 6.0, attempts: int = 2) -> str:
    """Reset the reserved DUT and read its BLE advertising MAC off its OWN serial.

    Because `hitl-monitor` reads the specific USB port of the board this
    reservation holds, the MAC we parse is guaranteed to be the board we flashed
    — not some other Improv device in RF range. The reset also drops it to a
    clean soft-AP first-join state (the reliably-provisionable path).

    Raises HarnessError if no read shows a MAC. There is deliberately no fallback to
    a scan by name: the rigs hear each other's boards, so it can take one out of a
    running test on another rig (12-28: loaded_tls, its own USB port gone after the
    reset, joined ap_drop's board on rig 5 to rig 1's AP, and both failed).
    """
    why = ""
    for attempt in range(1, attempts + 1):
        try:
            proc = res.ssh_serialized(  # USB-serial op; serialize on single-USB-bus rigs
                f"hitl-monitor --reset --seconds {seconds:g}", capture=True, timeout=seconds + 40
            )
        except Exception as e:  # noqa: BLE001 — reported below, whatever it was
            why = f"{type(e).__name__}: {e}"
        else:
            text = (proc.stdout or "") + (proc.stderr or "")
            m = _BLE_MAC_RE.search(text) or _IDENTITY_MAC_RE.search(text)
            if m:
                return m.group(1).lower()
            why = f"hitl-monitor exited {proc.returncode}, last output {text.strip()[-200:]!r}"
        print(
            f"[improv] no BLE MAC on the board's serial, read {attempt}/{attempts}: {why}",
            flush=True,
        )
    raise HarnessError(
        f"the reserved board's serial shows no BLE MAC after {attempts} resets ({why}); "
        "not scanning by name, that could take another rig's board"
    )


# Cap the inter-attempt improv backoff: exponential so a transient RF/BLE hiccup
# (GATT `unable_to_connect`, a stalled advertising rebind after a reboot) gets more
# settle time each retry, but bounded so a genuinely-dead board still fails fast.
_PROVISION_BACKOFF_CAP_S = 8.0


def provision_backoff(attempt: int) -> float:
    """Seconds to wait before provisioning `attempt` (2, 3, …), FUG-137. Attempt 1
    never waits (it's the first try); later attempts back off 2, 4, 8, … capped at
    `_PROVISION_BACKOFF_CAP_S`, so BLE/RF (and a rebooted DUT's advertising) settle
    before the reset+retry rather than hammering a board that just NAK'd a connect."""
    if attempt <= 1:
        return 0.0
    return min(2.0 ** (attempt - 1), _PROVISION_BACKOFF_CAP_S)


def _provision_dut(
    res,
    ssid: str,
    password: str,
    timeout: float,
    attempts: int = 3,
    address: str | None = None,
    sleep=time.sleep,
) -> str:
    """Provision the DUT onto WiFi over ImprovBLE; return its redirect URL.

    Two distinct flakes are bounded here. (1) The BLE CONNECT itself is
    intermittently unreliable on a freshly-booted C6 — a transient, per-attempt
    connection-establishment failure (NOT WiFi/BLE coexistence: on the erase-fs
    first-provision boot there is no WiFi association at all, only an idle soft-AP;
    measured ~50% first-connect timeouts, independent of advertising-settle time —
    see FUG-94 in WORKLOG.md). That is absorbed by hitl_improv._connect's rapid
    in-attempt retries; the reset+retry loop below is the last-resort backstop.
    (2) The WiFi ASSOCIATION is separately flaky on real RF: the board occasionally
    fails to join within the window. On a join-timeout the firmware clears the
    just-tried credentials and returns to AUTHORIZED, so re-sending them is a clean
    retry — bounded, so a genuinely bad credential / unreachable AP still fails.

    We pin the scan to the reserved board's BLE MAC (read from its own serial)
    so provisioning can never latch onto a stray Improv board in RF range — a
    real failure mode on a multi-rig bench that manifested as flaky wss (we'd
    flash one board and then talk to a different, drifting one). Pass `address`
    to override; None auto-derives it, and a failed read raises HarnessError.
    """
    print("[improv] shipping provisioner + provisioning DUT over BLE…", flush=True)
    res.scp_to([_PROVISIONER, _CODEC])
    if address is None:
        address = reserved_board_ble_mac(res)
        print(f"[improv] pinning provisioning to reserved board {address}", flush=True)
    last: HarnessError | None = None
    t0 = time.monotonic()
    for attempt in range(1, attempts + 1):
        if attempt > 1:
            # Back off first so a transient BLE/RF failure (GATT unable_to_connect,
            # advertising not yet rebound after a reboot) gets settle time that
            # grows each retry — then reset. A failed join also leaves the WiFi
            # stack wedged (re-sending creds on the same boot fares worse — the
            # retry often can't even re-advertise PROVISIONING); a hard reset
            # returns the board to a clean soft-AP first-join state (creds were
            # cleared on the join-timeout), the reliably-provisionable path. The 4s
            # read lets the boot settle.
            backoff = provision_backoff(attempt)
            if backoff:
                print(
                    f"[improv] backing off {backoff:g}s before retry {attempt}/{attempts}…",
                    flush=True,
                )
                sleep(backoff)
            print(f"[improv] resetting DUT for a clean retry {attempt}/{attempts}…", flush=True)
            res.ssh_serialized(  # USB-serial op; serialize on single-USB-bus rigs
                "hitl-monitor --reset --seconds 4", capture=True, timeout=30
            )
        t_try = time.monotonic()
        try:
            url = _run_provisioner(res, ssid, password, timeout, address=address)
            print(f"[improv] OK — DUT joined WiFi, redirect={url}", flush=True)
            # This attempt's provisioner wall time (BLE scan + connect + SendWifi ->
            # PROVISIONED + redirect; `timeout` runs from the write ack inside it), and
            # the whole provisioning incl. resets/back-offs (what a gate waits for).
            hitl_metrics.emit(
                "provision", "improv_attempt_wall_time", time.monotonic() - t_try, "s"
            )
            hitl_metrics.emit("provision", "improv_total_wall_time", time.monotonic() - t0, "s")
            hitl_metrics.emit("provision", "improv_attempts", attempt, "count", limit=attempts)
            return url
        except HarnessError as e:
            last = e
            print(f"[improv] provision attempt {attempt}/{attempts} failed: {e}", flush=True)
    assert last is not None
    raise last


# The DUT prints its IP two ways once the heapless stack is up on a lease
# (netstack_transport.cpp): "DHCP LEASE ACQUIRED … IP <ip>" when it acquires a FRESH
# lease, and "TCP LISTEN on <ip>:443" when the server binds. Either proves the DUT
# joined WiFi and is serving at <ip>; we accept both so an ALREADY-provisioned DUT
# (re-PROV'd while it still holds its lease, so no fresh "LEASE ACQUIRED" line prints)
# is still recognized. Firmware that persists WiFi credentials rejoins on its own after a
# reset/reflash, so a PROV for the network it is already on is a no-op that answers with
# "PROV re-received at IP <ip>" instead. The em-dash etc. is matched loosely so a
# console-encoding quirk can't break the parse.
_LEASE_RE = re.compile(
    r"(?:DHCP LEASE ACQUIRED.*?IP\s+|TCP LISTEN on\s+|PROV re-received.*?IP\s+)(\d{1,3}(?:\.\d{1,3}){3})"
)
_WIRE_ACK = "[wire] PROV received"


def provision_dut(res, ssid: str, password: str, timeout: float, *args, **kwargs) -> str:
    """Provision the DUT onto WiFi over ImprovBLE; return its redirect URL (timed as
    the `improv-provision` phase; see _provision_dut). A target whose BUILD env sets
    HITL_JOIN=wire joins over the cable instead (_provision_by_wire)."""
    if os.environ.get("HITL_JOIN", "").strip() == "wire":
        return _provision_by_wire(res, ssid, password, timeout, *args, **kwargs)
    with phase_timer.phase("improv-provision"):
        return _provision_dut(res, ssid, password, timeout, *args, **kwargs)


# The firmware's last boot line (setup() done); its console reads a PROV line soon after.
_BOOT_DONE_LINE = r"\[heap\] boot done:"


def _provision_by_wire(
    res, ssid: str, password: str, timeout: float, attempts: int = 3, address: str | None = None
) -> str:
    """provision_dut for a test whose subject is not the join (HITL_JOIN=wire in its
    BUILD env): each attempt resets the DUT, waits for its boot to end and sends the
    credentials over the serial console.

    The Bluetooth path holds the rig's AP lock while it joins, so it waits out every
    other test's exclusive airtime first: 7.3 of the 12.0 h the CI runs of
    2026-12-24..27 spent in it. The reset is the one the Bluetooth path makes too
    (reserved_board_ble_mac): the test body starts from the same second boot. The
    tests that keep the Bluetooth join are pinned in tests/test_ble_join_floor.py."""
    last: HarnessError | None = None
    for attempt in range(1, attempts + 1):
        if attempt > 1:
            print(f"[wire] retrying the join, attempt {attempt}/{attempts}…", flush=True)
        res.ssh_serialized(
            stop_on_match("hitl-monitor --reset --seconds 12", _BOOT_DONE_LINE, 1.0, BOOT_MARKER),
            capture=True,
            timeout=60,
        )
        try:
            return wire_provision_dut(res, ssid, password, timeout)
        except HarnessError as e:
            last = e
            print(f"[wire] provision attempt {attempt}/{attempts} failed: {e}", flush=True)
    assert last is not None
    raise last


# A stop-on-match reader for a rig-side console capture (see stop_on_match). Runs the
# capture under `sh -c` in its own process group, passes its stdout through
# unchanged, and once a line matching `pattern` has been seen (after the optional
# `arm` line), keeps passing lines for `grace` seconds and then terminates the
# group. With no match the capture runs to its own bound and its exit code is passed on;
# nothing is killed then. A capture that ends by itself right after a match may be gone
# before the kill: macOS answers that with EPERM, Linux with nothing.
# Stdlib only: every rig (Linux toolbox, the Mac bench) has a python3, and
# ssh_serialized already runs its lock wrapper with it.
_STOP_ON_MATCH_PY = r"""
import os,re,select,signal,subprocess,sys,time
c,rx,g=sys.argv[1],re.compile(sys.argv[2]),float(sys.argv[3])
arm=re.compile(sys.argv[4]) if len(sys.argv)>4 and sys.argv[4] else None
p=subprocess.Popen(['sh','-c',c],stdout=subprocess.PIPE,start_new_session=True)
fd=p.stdout.fileno();out=sys.stdout.buffer;buf=b'';hit=None;armed=arm is None
while hit is None or time.monotonic()-hit<g:
    if not select.select([fd],[],[],0.2)[0]:
        continue
    d=os.read(fd,4096)
    if not d:
        break
    out.write(d);out.flush();buf+=d
    *lines,buf=buf.split(b'\n')
    for ln in lines:
        t=ln.decode('utf-8','replace')
        armed=armed or bool(arm.search(t))
        if armed and hit is None and rx.search(t):
            hit=time.monotonic()
if hit is None:
    sys.exit(p.wait())
for s in (signal.SIGTERM,signal.SIGKILL):
    try:
        if p.poll() is None:
            os.killpg(p.pid,s)
    except OSError:
        pass
    try:
        p.wait(timeout=5);break
    except subprocess.TimeoutExpired:
        pass
sys.exit(0)
"""


def stop_on_match(cmd: str, pattern: str, grace: float, arm: str | None = None) -> str:
    """Wrap a rig console-capture command so it ends `grace` seconds after the first
    output line matching the Python regex `pattern` (only lines after one matching
    `arm`, if given, count), instead of always running to its fixed bound.

    The capture's own bound (`timeout N cat`, `hitl-monitor --seconds N`) still applies
    when nothing matches, so a board that never gets there fails exactly as before; a
    match only stops the waiting early. The wrapped command stays visible in plain text,
    so serial_capture still sees that it uses the port (and pauses the capture around
    it) and phase timing still classifies it."""
    argv = ["python3", "-c", _STOP_ON_MATCH_PY, cmd, pattern, f"{grace:g}"]
    if arm:
        argv.append(arm)
    return shlex.join(argv)


# A joined board: its DHCP lease (or the :443 listener the lease opens), or a board that
# was already on this network answering the PROV with its address.
_JOINED_LINE = r"DHCP LEASE ACQUIRED|TCP LISTEN on|PROV re-received"
# After the first joined line, how long the provisioning capture keeps reading: the
# lease banner comes ~10 ms after the DHCP ACK and the :443 listener within ~1 s
# (measured 2026-12-16), so 3 s also catches a listener line printed late.
WIRE_JOINED_GRACE_S = 3.0


def wire_provision_dut(
    res, ssid: str, password: str, timeout: float, stop_when_joined: bool = True
) -> str:
    """Provision the DUT over its wired serial console (timed as the `wire-provision`
    phase; see _wire_provision_dut).

    stop_when_joined=False keeps the old fixed capture: it runs the whole `timeout`
    after the PROV, so the caller starts ~`timeout` s after the join. live_latency
    relies on that: started ~3 s after the join (train 1219-65, rig-4), its first
    window ran p50 125-229 ms against 79-91 ms with the old 60 s wait."""
    with phase_timer.phase("wire-provision"):
        return _wire_provision_dut(res, ssid, password, timeout, stop_when_joined)


# The rig-side wired-provisioning step (runs as `python3 -c` in the reservation
# container; argv: tty ssid password timeout ack_s grace): open the DUT's tty ONCE (each
# open toggles DTR), raw 115200, start reading, write the PROV line, and echo the console.
# It says which device it wrote to (the catalog path, the host node it resolves to, its
# char-dev number, USB serial and port) and how much of the line the kernel still held
# 0.5 s later (TIOCOUTQ: >0 = the lamp isn't taking bytes off USB). With no sign within
# `ack_s` that the lamp read the line (an ack, the scan latch, auth), it prints
# "[wire] NO ACK ..." and exits 3, instead of waiting out the whole capture. It ends
# `grace` s after a joined line, or at `timeout`.
_WIRE_PY = r"""
import errno, fcntl, os, re, select, struct, sys, termios, time
dev, ssid, pw = sys.argv[1], sys.argv[2], sys.argv[3]
timeout, ack_s, grace = float(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])
joined = re.compile(sys.argv[7])
q = re.escape(ssid)
ack = re.compile(r"PROV received|\(ssid=" + q + r"\) (?:->|\u2014)|latched \"" + q + r"\"|auth ok")
def say(m):
    sys.stdout.write("[wire] " + m + "\n"); sys.stdout.flush()
fd, t0 = None, time.time()
while fd is None:
    try:
        fd = os.open(dev, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    except OSError as e:
        if e.errno not in (errno.ENXIO, errno.ENOENT, errno.EIO) or time.time() - t0 > 30:
            say("cannot open %s: %s" % (dev, e)); sys.exit(4)
        time.sleep(0.5)
real = os.path.realpath(dev)
rdev = os.fstat(fd).st_rdev
serial = port = "?"
try:
    d = os.path.realpath("/sys/class/tty/%s/device" % os.path.basename(real))
    while d not in ("/", "") and not os.path.exists(os.path.join(d, "busnum")):
        d = os.path.dirname(d)
    port = os.path.basename(d) or "?"
    serial = open(os.path.join(d, "serial")).read().strip()
except Exception:
    pass
where = "%s -> %s (char dev %d:%d, USB serial %s, port %s)" % (
    dev, real, os.major(rdev), os.minor(rdev), serial, port)
a = termios.tcgetattr(fd)
a[0] = a[1] = a[3] = 0
a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
a[4] = a[5] = termios.B115200
termios.tcsetattr(fd, termios.TCSANOW, a)
buf, acked, joined_at, wrote_at, outq_said = b"", False, None, None, False
# The line end first: it finishes characters already waiting there (dut_console.py).
line = ("\nPROV %s %s\n" % (ssid, pw)).encode()
start = time.time()
while True:
    now = time.time()
    if wrote_at is None and now - start >= 0.5:
        n = 0
        try:
            while n < len(line):
                n += os.write(fd, line[n:])
        except OSError as e:
            say("write to %s failed after %d/%d bytes: %s" % (where, n, len(line), e)); sys.exit(4)
        wrote_at = now
        say("wrote the PROV line (%d bytes) to %s" % (n, where))
    if wrote_at is not None and not outq_said and now - wrote_at >= 0.5:
        outq_said = True
        oq = struct.unpack("i", fcntl.ioctl(fd, termios.TIOCOUTQ, b"\0\0\0\0"))[0]
        say("kernel out-queue 0.5 s after the write: %d bytes" % oq)
    if wrote_at is not None and not acked and now - wrote_at > ack_s:
        oq = struct.unpack("i", fcntl.ioctl(fd, termios.TIOCOUTQ, b"\0\0\0\0"))[0]
        side = ("the host still holds them: the lamp is not taking bytes off USB" if oq
                else "they left the host: the lamp received or dropped them")
        say("NO ACK within %gs of writing the PROV line to %s; kernel out-queue %d bytes (%s)"
            % (ack_s, where, oq, side))
        sys.exit(3)
    if joined_at is not None and now - joined_at >= grace or now - start >= timeout:
        break
    r, _, _ = select.select([fd], [], [], 0.1)
    if not r:
        continue
    try:
        chunk = os.read(fd, 4096)
    except OSError as e:
        if e.errno in (errno.EAGAIN, errno.EINTR):
            continue
        say("read from %s failed: %s" % (where, e)); sys.exit(4)
    if not chunk:
        continue
    sys.stdout.buffer.write(chunk); sys.stdout.flush()
    buf = (buf + chunk)[-8192:]
    *done, buf = buf.split(b"\n")
    for raw in done:
        text = raw.decode("utf-8", "replace")
        if wrote_at is not None and ack.search(text):
            acked = True
        if joined_at is None and joined.search(text):
            joined_at = time.time()
"""

# How long after the PROV write the lamp has to show it read the line. It reads its
# console every loop pass; on CI the ack follows the write within about a second.
WIRE_ACK_S = 8.0


def _wire_provision_dut(
    res, ssid: str, password: str, timeout: float, stop_when_joined: bool = True
) -> str:
    """Provision the DUT onto WiFi over its WIRED serial console; return the redirect URL.

    The firmware bakes no WiFi credentials: with no BLE central it just idles until it
    receives a `PROV <ssid> <pass>` line on its USB-serial console (netstack_transport.cpp).
    The rig writes that line to the reserved DUT's tty (/dev/ttyACM0 in the reservation's
    container) and captures the console until the heapless stack reports a DHCP lease,
    from which we derive the same `http://<ip>/` redirect the BLE path returns.

    The reader is attached before the write, on the same descriptor (_WIRE_PY), so a board
    already on this network answering at once ("PROV re-received at IP <ip>") is not
    missed. A lamp that shows no sign of reading the line within WIRE_ACK_S fails then,
    naming the device written to, not after the whole `timeout` (train 1226-452).

    An SSID may not contain a space (the firmware splits creds on the first space); a
    password may. The whole command is base64'd by ssh_serialized.
    """
    if " " in ssid:
        raise HarnessError(f"wired provisioning can't carry an SSID with a space: {ssid!r}")
    print(f"[wire] provisioning DUT over serial -> ssid={ssid!r}", flush=True)
    # stop_when_joined=False keeps the whole window after the PROV (live_latency): a
    # joined line then never ends it early (an impossible pattern).
    joined = _JOINED_LINE if stop_when_joined else r"(?!)"
    cmd = shlex.join(
        [
            "python3",
            "-c",
            _WIRE_PY,
            "/dev/ttyACM0",
            ssid,
            password,
            f"{timeout:g}",
            f"{WIRE_ACK_S:g}",
            f"{WIRE_JOINED_GRACE_S:g}",
            joined,
        ]
    )
    proc = res.ssh_serialized(cmd, capture=True, timeout=timeout + 45)
    log = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(log)
    return parse_wire_log(log)


def parse_wire_log(log: str) -> str:
    """The redirect URL from a wired-provisioning console capture, or HarnessError
    saying why there is none. Shared by the rig-container path above and the Mac
    bench's (pi/hitl/phone/mac_dut.py prov), which captures the same console."""
    # The DHCP lease line is the AUTHORITATIVE success signal: the heapless stack only
    # prints it after it received the PROV creds, associated, did the 4-way, and got a
    # lease — so a lease proves the PROV was received and acted on. The `[wire] PROV
    # received` ack is emitted in the gap between the `printf PROV` and `cat` attaching
    # to the tty, so it RACES the capture window and is routinely missed even on a fully
    # successful provision (observed: 4-way complete + DHCP LEASE in the serial, no ack
    # line). Gating on it produced false failures; treat its absence as a warning and
    # let the lease decide. Only when there's NO lease do we use the ack to tell "PROV
    # never reached the DUT" apart from "creds accepted but no lease".
    m = _LEASE_RE.search(log)
    if m:
        if _WIRE_ACK not in log:
            print(
                "[wire] note: no '[wire] PROV received' ack in the captured serial "
                "(it races the capture start) — but a DHCP lease confirms success",
                flush=True,
            )
        url = f"http://{m.group(1)}/"
        print(f"[wire] OK — DUT joined WiFi, redirect={url}", flush=True)
        return url
    no_ack = re.search(r"\[wire\] (NO ACK .*|write to .*|cannot open .*)", log)
    if no_ack:
        raise HarnessError("DUT never acked the wired PROV command: " + no_ack.group(1))
    if _WIRE_ACK not in log:
        raise HarnessError(
            "DUT never acked the wired PROV command (no '[wire] PROV received' in serial)"
        )
    raise HarnessError("wired provisioning: DUT accepted creds but never got a DHCP lease")
