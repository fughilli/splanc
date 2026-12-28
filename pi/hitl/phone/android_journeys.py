"""Automated Android phone-HITL journeys — the CI rep that drives the REAL reserved
Samsung phone against a REAL ESP32-C6 end to end, with NO human.

This is the committed, unattended form of the ad-hoc bench scenario that first went
green by hand (flash → provision the C6 → put the phone on the C6's network → run the
user journeys over real Web Bluetooth + a real wss). It reserves a free unit of type
`android-phone` on any rig (phone_pool.py): the tailnet-discovered rigs plus amd-rig's
PHONE daemon on :8088 (a second hitl-reserved instance, which discovery doesn't reach;
$HITL_EXTRA_SERVERS), and hitl-rig-mac-2's android-qr / android-2m. The harness runs
in-env: in a Linux rig container (hitl-flash, /dev/ttyACM0) on amd-rig, or in the Mac's
darwin-runner session (no container: esptool + pyserial on the port HITL_ADAPTER_SERIAL
names, mac_dut.py; the phones on the Mac's own adb server) on hitl-rig-mac-2. The CI
runner itself stays Linux either way: it only orchestrates over ssh.

Topology (why the journey runs IN the reservation env, not here):
  On amd-rig, the phone is driven by a HOST adb server (--net-host) and sits on the
  amd-rig controlled AP (`amd-rig-ap`, hitl-amd-ap.nix); the C6 is provisioned onto
  the same AP, so the phone reaches it at the IP in its self-signed cert (intra-BSS
  forwarding is open). On hitl-rig-mac-2 the same holds for the Mac's bench AP
  (`hitl-rig-mac-2`, hitl-darwin.nix benchAp; HITL_ANDROID_WIFI_* in the session env)
  and the Mac's adb server (:5037, the phones on its USB). The app's http + driver-WS
  ports are `adb reverse`d to the phone. All of that must be co-located with the
  phone — so `phone_e2e` runs in the reservation env over ssh; THIS process only
  orchestrates (reserve, flash, provision, kick the in-env run, parse, release).

Flow:
  1. Reserve an `android-phone` unit (a phone + its C6), e.g. amd-rig's c6-a + Samsung.
  2. Ship the phone harness + web app + solver + netstack flash bundle into the env.
  3. hitl-flash the C6 with the netstack player (unless --no-flash), with strap-retry.
  4. wire_provision_dut: serial-provision the C6 onto the rig's network (amd-rig-ap
     on amd-rig; phone_pool.resolve_wifi) (reliable baseline —
     a deterministic DHCP IP for --device-ws, independent of the phone chooser).
  5. Put the phone on the same network (join_wifi over the Settings UI).
  6. Run phone_e2e in-env (--phone-target android-phone --ble-mode real): the journey
     does the REAL Web-Bluetooth provision + cert-trust via adb/uiautomator taps and
     then connect/config/mapping over the real wss. A flaky chooser can't fail the rep
     (provision_ble never raises; the DUT is already wire-provisioned + reachable).
  7. Parse the per-journey PASS lines; non-zero exit fails the test.

Run it:
  bazel test //pi/hitl/phone:android_journeys           # any free android-phone unit
  bazel run  //pi/hitl/phone:android_journeys -- \
      --server http://amd-rig:8088 --journeys connect,config --no-flash   # pinned
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass

# The network the C6 and the phone share comes from the rig (phone_pool.resolve_wifi:
# the session's HITL_WIFI_SSID/PASS, else the rig's lab AP, e.g. amd-rig-ap); these
# override it for a different AP.
DEFAULT_SSID = os.environ.get("HITL_WIFI_SSID") or ""
DEFAULT_PSK = os.environ.get("HITL_WIFI_PASS") or ""
# connect → config → the two deep (synthetic-camera) mapping journeys. config +
# mapping_* each runFlow connect, so connect is exercised several times per run.
DEFAULT_JOURNEYS = "connect,config,mapping_capture,mapping_renegotiate,mapping_solve"

REMOTE_ROOT = "/tmp/hitl-android"  # where the shipped bundle lands in the env
# The in-env DUT console capture taken while the journeys run (see _run_journeys).
REMOTE_DUT_LOG = "/tmp/android-dut.log"
# Longest the in-run DUT console capture runs (the journeys' own ssh bound is 600 s).
DUT_CAPTURE_S = 590


@dataclass(frozen=True)
class Session:
    """Where the in-env half runs. A Linux rig container (the default) has a private
    /tmp, the console tools and /dev/ttyACM0. A Mac (darwin runner) session shares one
    user and one /tmp across every unit on the bench (hitl-rig-mac-2 runs two Android
    units at once), so it works under the reservation's own scratch dir and drives
    the C6 through mac_dut.py."""

    root: str = REMOTE_ROOT
    darwin: bool = False

    @property
    def dut_log(self) -> str:
        return f"{self.root}/android-dut.log" if self.darwin else REMOTE_DUT_LOG

    @property
    def phone_dir(self) -> str:
        return f"{self.root}/phone"


LINUX = Session()


def session_for(res, facts: dict) -> Session:
    """The Session for a reservation the phone pool probed (facts["os"])."""
    import phone_pool

    if phone_pool.darwin(facts):
        return Session(root=f"{res.tmp}/android", darwin=True)
    return LINUX


# Inline DUT console excerpt: first/last lines of a passing run; on a failure the
# last DUT_FAIL_LINES plus the DUT_FAIL_HEAD boot lines. The whole log always lands
# in $TEST_UNDECLARED_OUTPUTS_DIR/android_dut_serial.log (CI: hitl-test-outputs), the
# phone's logcat for the run next to it (PHONE_LOGCAT).
DUT_PASS_LINES = 100
DUT_FAIL_HEAD = 200
DUT_FAIL_LINES = 5000
# Launch the app EXPLICITLY in Chrome. The bench phone is debloated (Samsung Internet
# removed), so it has no default browser for an http VIEW intent — a bare `am start -d
# <url>` returns "unable to resolve Intent" and the app never loads. phone_target's
# _launch_argv adds `-n <component>` when HITL_ANDROID_BROWSER is set; point it at
# Chrome's IntentDispatcher (the same component android_ble_provision.accept_cert uses).
DEFAULT_BROWSER = (
    os.environ.get("HITL_ANDROID_BROWSER")
    or "com.android.chrome/com.google.android.apps.chrome.IntentDispatcher"
)


def _log(msg: str) -> None:
    print(msg, flush=True)


def _phone_src_dir() -> str:
    """The phone harness source dir (this file's dir in the runfiles tree) — carries
    phone_e2e.py + the driver/journey/target modules + journeys/."""
    return os.path.dirname(os.path.abspath(__file__))


def _runfile(path: str) -> str | None:
    try:
        from python.runfiles import runfiles  # type: ignore

        p = runfiles.Create().Rlocation(path)
        return p if p and os.path.exists(p) else None
    except Exception:  # noqa: BLE001
        return None


def _stage_bundle(include_flash: bool) -> str:
    """Assemble the in-env payload (phone harness + web app + solver + flash bundle)
    into a tar and return its local path. Shipped as one tar because scp(1) here has
    no -r and the phone image has no tar(1) (we extract with python in-env)."""
    stage = tempfile.mkdtemp(prefix="hitl-android-stage-")
    # phone harness (all of pi/hitl/phone, including journeys/)
    shutil.copytree(_phone_src_dir(), os.path.join(stage, "phone"))
    # mac_dut.py (the Mac session's C6 console tools) finds the reserved board's port
    # with the harness's serial_discovery.
    disc = _runfile("_main/pi/hitl/harness/serial_discovery.py")
    if disc:
        shutil.copy(disc, os.path.join(stage, "phone", "serial_discovery.py"))
    # ...and decodes the console's deferred-log records with deflog_live + logstrings.
    import serial_capture

    for name, path in serial_capture.decoder_paths().items():
        if os.path.exists(path):
            shutil.copy(path, os.path.join(stage, "phone", name))
    # web app + solver bundle (served to the phone's Chrome). The *_SRC env overrides
    # let the test run outside `bazel test` (point them at bazel-bin/… dirs) for a
    # local verification loop without building every data dep.
    web = os.environ.get("HITL_WEB_DIST_SRC") or _runfile("_main/web/dist")
    solver = os.environ.get("HITL_SOLVER_WEB_SRC") or _runfile("_main/solver/solver_web")
    if not web:
        raise SystemExit("web app not found in runfiles (//web:dist data dep missing)")
    shutil.copytree(web, os.path.join(stage, "web", "dist"))
    if solver:
        shutil.copytree(solver, os.path.join(stage, "solver", "solver_web"))
    else:
        _log("[stage] note: no //solver:solver_web — deep mapping on-device solve will 404")
    if include_flash:
        bundle = os.environ.get("HITL_BUNDLE_SRC") or _runfile(
            "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
        )
        if not bundle:
            raise SystemExit("netstack flash bundle not found in runfiles")
        os.makedirs(os.path.join(stage, "fw"))
        shutil.copy(bundle, os.path.join(stage, "fw", "bundle.tar"))
    tar = tempfile.mktemp(prefix="hitl-android-", suffix=".tar")
    # COPYFILE_DISABLE: macOS bsdtar otherwise packs an AppleDouble `._<name>` sidecar
    # for every file with xattrs, which the in-env loader then tries to parse.
    subprocess.run(
        ["tar", "cf", tar, "-C", stage, "."],
        check=True,
        env={**os.environ, "COPYFILE_DISABLE": "1"},
    )
    shutil.rmtree(stage, ignore_errors=True)
    return tar


def _ship(res, include_flash: bool, sess: Session = LINUX) -> None:
    tar = _stage_bundle(include_flash)
    root = sess.root
    try:
        _log(f"[ship] staging bundle -> {res.host}:{root}")
        # chmod first: the bundle comes from read-only bazel runfiles, so an earlier
        # extraction's dirs can't be emptied by a plain rm -rf.
        res.ssh(f"chmod -R u+w {root} 2>/dev/null; rm -rf {root} && mkdir -p {root}")
        remote_tar = res.put(tar, "hitl-android-bundle.tar")
        # The phone image has python3 but no tar(1) — extract with python.
        res.ssh(
            'python3 -c "import tarfile; '
            f"tarfile.open('{remote_tar}').extractall('{root}')\" && chmod -R u+w {root}"
        )
    finally:
        try:
            os.unlink(tar)
        except OSError:
            pass


def _flash(res, monitor_seconds: float, attempts: int = 3, sess: Session = LINUX) -> str:
    """hitl-flash the unit's C6 with the shipped netstack bundle, retrying the C6's GPIO9
    USB_BOOT strap flake (mirrors reservation_backend._flash_dut). Returns the boot log."""
    if sess.darwin:
        return _flash_mac(res, monitor_seconds, sess)
    from provision import ensure_booted

    remote = f"{REMOTE_ROOT}/fw/bundle.tar"
    last = ""
    for attempt in range(1, attempts + 1):
        proc = res.ssh(
            f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds {monitor_seconds:g}",
            capture=True,
            timeout=monitor_seconds + 180,
        )
        log = (proc.stdout or "") + (proc.stderr or "")
        if proc.returncode == 0:
            try:
                log = ensure_booted(res, log, monitor_seconds)
                _log(f"[flash] the C6 booted the netstack player (attempt {attempt})")
                return log
            except Exception as e:  # noqa: BLE001 — a boot flake is retryable
                last = f"boot check: {e}"
        else:
            lines = log.strip().splitlines()
            last = lines[-1] if lines else f"exit {proc.returncode}"
        _log(f"[flash] attempt {attempt}/{attempts} failed ({last}) — retrying")
    raise SystemExit(f"hitl-flash failed after {attempts} attempts: {last}")


def _flash_mac(res, monitor_seconds: float, sess: Session) -> str:
    """The Mac session's flash (mac_dut.py flash: esptool full-chip erase + write, the
    host's TX attenuation, then app resets until the boot log shows the app)."""
    cmd = (
        f"cd {sess.phone_dir} && python3 mac_dut.py flash {sess.root}/fw/bundle.tar "
        f"--monitor-seconds {monitor_seconds:g} --workdir {sess.root}"
    )
    proc = res.ssh(cmd, capture=True, timeout=3 * monitor_seconds + 300)
    log = (proc.stdout or "") + (proc.stderr or "")
    for line in log.splitlines()[-60:]:
        _log(f"[flash] {line}")
    if proc.returncode != 0:
        raise SystemExit(f"mac_dut flash failed (exit {proc.returncode}); see [flash] above")
    _log("[flash] the C6 booted the netstack player")
    return log


def improv_name(boot_log: str) -> str:
    """The board's advertised Improv name from its boot banner (`[ble] advertising
    "<name>"`), the LAST one if it rebooted; "" if absent. Pins the phone's chooser
    pick to the reserved board on a bench with several C6s in BLE range."""
    names = re.findall(r'\[ble\] advertising "([^"]+)"', boot_log)
    return names[-1] if names else ""


def _provision(res, ssid: str, psk: str, timeout: float, sess: Session = LINUX) -> str:
    """Wire-provision the C6 onto `ssid`; returns its redirect URL (provision's)."""
    from provision import parse_wire_log, wire_provision_dut

    if not sess.darwin:
        return wire_provision_dut(res, ssid, psk, timeout=timeout)
    # The PSK goes over as a file in the reservation's 0700 scratch dir, never on the
    # command line: the always-on serial capture logs the start of every command that
    # uses the port ("paused for: ..."), and that log is a CI artifact.
    with tempfile.NamedTemporaryFile("w", prefix="hitl-psk-", delete=False) as f:
        f.write(psk)
    try:
        remote_psk = res.put(f.name, "wifi.psk")
    finally:
        os.unlink(f.name)
    cmd = (
        f"cd {sess.phone_dir} && python3 mac_dut.py prov --ssid {shlex.quote(ssid)} "
        f"--pass-file {remote_psk} --timeout {timeout:g}; rc=$?; rm -f {remote_psk}; exit $rc"
    )
    proc = res.ssh(cmd, capture=True, timeout=timeout + 60)
    log = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(log)
    return parse_wire_log(log)


def _join_wifi(res, ssid: str, psk: str, pin: str = "", sess: Session = LINUX) -> None:
    """Put the phone on the C6's AP (in-env where adb lives): ensure_phone_on_ap.

    It checks the current network first, so the usual case (the phone stayed on the
    AP between runs) is a no-op. Otherwise it joins over adb (a shell network
    suggestion, with the captive-portal check off so an internet-less bench AP isn't
    dropped as "no internet"), falling back to the Settings-UI join, which needs the
    phone UNLOCKED, hence the PIN. A failed join is fatal: the phone can't reach the
    C6's cert IP from any other network, and continuing only surfaces later as a
    misleading "Chrome did not accept the device certificate"."""
    _log(f"[wifi] putting the phone on {ssid!r}")
    env = f"PYTHONPATH={sess.phone_dir} HITL_WIFI_PASS={shlex.quote(psk)} "
    if pin:
        env += f"HITL_ANDROID_PIN={shlex.quote(pin)} "
    cmd = (
        f"cd {sess.phone_dir} && {env}"
        f"python3 ensure_phone_on_ap.py --ensure --ssid {shlex.quote(ssid)} --wait 45"
    )
    proc = res.ssh(cmd, capture=True, timeout=360)
    out = (proc.stdout or "") + (proc.stderr or "")
    for line in out.splitlines():
        _log(f"[wifi] {line}")
    if not joined(out, ssid):
        raise SystemExit(
            f"the bench phone is not on {ssid!r} and could not be joined to it "
            "(see the [wifi] lines above) — it cannot reach the C6 from another network"
        )


def joined(out: str, ssid: str) -> bool:
    """Whether ensure_phone_on_ap's output says the phone ended on `ssid`."""
    for line in out.splitlines():
        line = line.strip()
        if line == f"after: ssid={ssid}":
            return True
        if line.startswith(f"after: ssid={ssid} (") and "could not join" not in line:
            return True
    return False


def capture_start(sess: Session) -> str:
    """Shell that starts the in-run DUT console capture in the background (its pid in
    $serial_pid), without resetting the board."""
    if sess.darwin:
        # mac_dut opens the port DTR-first, which never resets the native-USB C6.
        return (
            f"rm -f {sess.dut_log}\n"
            f"(cd {sess.phone_dir} && exec python3 mac_dut.py capture --out {sess.dut_log} "
            f"--seconds {DUT_CAPTURE_S}) &\n"
            "serial_pid=$!\n"
        )
    # dut_console reads the stream without resetting the board (RTS dropped before
    # DTR) and decodes its deferred-log records; its reader's pid lands in
    # <dut_log>.pid, which capture_stop() signals (the decoded tail still comes out).
    import dut_console

    reader = dut_console.exchange_cmd(
        None, DUT_CAPTURE_S, lead=0, port="/dev/ttyACM0", pidfile=f"{sess.dut_log}.pid"
    )
    return (
        f"rm -f {sess.dut_log} {sess.dut_log}.pid\n"
        f"( {reader} ) > {sess.dut_log} 2>&1 &\n"
        "serial_pid=$!\n"
    )


def capture_stop(sess: Session) -> str:
    """Shell that ends capture_start's capture: the background job, and on a Linux
    rig the dut_console reader inside it (its pid file)."""
    return f'kill "$serial_pid" $(cat {sess.dut_log}.pid 2>/dev/null) 2>/dev/null || true\n'


def _run_journeys(
    res,
    device_ws: str,
    journeys: str,
    ble_mode: str,
    pin: str,
    ssid: str,
    psk: str,
    sess: Session = LINUX,
    improv: str = "",
) -> list[str]:
    """Run phone_e2e in-env; return the list of journeys that PASSED (parsed from its
    '[phone] PASS <name>' lines). Raises SystemExit if the run errored."""
    env = (
        f"PYTHONPATH={sess.phone_dir} "
        f"HITL_WEB_DIST={sess.root}/web/dist "
        f"HITL_SOLVER_WEB={sess.root}/solver/solver_web "
        f"HITL_ANDROID_BROWSER={shlex.quote(DEFAULT_BROWSER)} "
    )
    if pin:
        env += f"HITL_ANDROID_PIN={shlex.quote(pin)} "
    cmd = (
        f"cd {sess.phone_dir} && {env}"
        f"python3 phone_e2e.py --phone-target android-phone --ble-mode {ble_mode} "
        f"--device-ws {shlex.quote(device_ws)} "
        f"--wifi-ssid {shlex.quote(ssid)} --wifi-pass {shlex.quote(psk)} "
        f"--journeys {shlex.quote(journeys)}"
    )
    if improv:
        cmd += f" --improv-name {shlex.quote(improv)}"
    _log(
        f"[journeys] running in-env: {journeys} (ble={ble_mode}) against {device_ws}"
        + (f", Improv pick pinned to {improv!r}" if improv else "")
    )
    # Keep firmware faults alongside the phone failure: the whole log is fetched
    # afterwards (_fetch_dut_log), also when the run times out.
    cmd = f"""
{capture_start(sess)}{cmd}
journey_status=$?
{capture_stop(sess)}exit "$journey_status"
"""
    proc: subprocess.CompletedProcess | None = None
    try:
        proc = res.ssh(cmd, capture=True, timeout=600)
    finally:
        failed = proc is None or proc.returncode != 0
        _report_dut_log(_fetch_dut_log(res, sess), failed)
    assert proc is not None
    out = (proc.stdout or "") + (proc.stderr or "")
    passed: list[str] = []
    for line in out.splitlines():
        _log(f"[e2e] {line}")
        if line.startswith("[phone] PASS "):
            passed.append(line.split("[phone] PASS ", 1)[1].strip())
    if proc.returncode != 0:
        raise SystemExit(
            f"phone_e2e exited {proc.returncode}; journeys passed before failure: {passed}"
        )
    return passed


def dut_excerpt(lines: list[str], failed: bool) -> list[str]:
    """The DUT console lines to print inline. A passing run prints the first and last
    DUT_PASS_LINES; a failing one prints the last DUT_FAIL_LINES (plus the boot head
    when that is truncated). The whole log is always saved to the test outputs."""
    head, tail = (DUT_FAIL_HEAD, DUT_FAIL_LINES) if failed else (DUT_PASS_LINES, DUT_PASS_LINES)
    if len(lines) <= head + tail:
        return list(lines)
    cut = len(lines) - head - tail
    note = f"... {cut} DUT lines omitted here; the full log is in the test outputs ..."
    return lines[:head] + [note] + lines[-tail:]


def _fetch_dut_log(res, sess: Session = LINUX) -> str:
    """The in-env DUT console capture, read back over a fresh ssh (so a journey run
    that timed out or crashed still yields it)."""
    try:
        proc = res.ssh(f"cat {sess.dut_log}", capture=True, timeout=120)
    except Exception as e:  # noqa: BLE001 — the log is diagnostics, never the verdict
        _log(f"[dut] could not read {sess.dut_log}: {e!r}")
        return ""
    if proc.returncode != 0:
        _log(f"[dut] could not read {sess.dut_log}: {(proc.stderr or '').strip()}")
    return proc.stdout or ""


def _report_dut_log(text: str, failed: bool) -> None:
    """Save the whole DUT log to $TEST_UNDECLARED_OUTPUTS_DIR and print an excerpt."""
    out_dir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, "android_dut_serial.log")
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        _log(f"[dut] full DUT console ({len(text)} bytes) saved to {path}")
    lines = text.splitlines()
    for line in dut_excerpt(lines, failed):
        _log(f"[dut] {line}")


# The phone's own log for the run, saved next to the DUT serial log (owner rule: every
# HITL failure comes with the logs of every device in it, and the phone is a device).
PHONE_LOGCAT = "android_phone_logcat.log"


def phone_clock(res) -> str:
    """The phone's clock as `logcat -T` takes it ('MM-DD hh:mm:ss.000'), read at the
    start of the run so the dump covers this run only; '' if the phone can't be asked."""
    try:
        proc = res.ssh(
            'adb -s "$HITL_ANDROID_SERIAL" shell "date \'+%m-%d %H:%M:%S.000\'"',
            capture=True,
            timeout=30,
        )
    except Exception:  # noqa: BLE001 — diagnostics, never the verdict
        return ""
    lines = (proc.stdout or "").strip().splitlines()
    stamp = lines[-1].strip() if lines else ""
    return stamp if re.fullmatch(r"\d\d-\d\d \d\d:\d\d:\d\d\.000", stamp) else ""


def logcat_command(since: str) -> str:
    """The in-env command dumping every logcat buffer since `since` (phone_clock), or
    the last 20000 lines when the start time is unknown."""
    window = f"-T {shlex.quote(since)}" if since else "-t 20000"
    return f'adb -s "$HITL_ANDROID_SERIAL" logcat -d -b all -v threadtime {window}'


def save_phone_logcat(res, since: str) -> str:
    """Dump the phone's logcat for this run to $TEST_UNDECLARED_OUTPUTS_DIR/PHONE_LOGCAT
    (CI: hitl-test-outputs). Call it before res.release(): the phone is only reachable
    inside the reservation. Returns the path ('' if not saved). Best-effort."""
    out_dir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
    if not out_dir:
        return ""
    try:
        proc = res.ssh(logcat_command(since), capture=True, timeout=120)
    except Exception as e:  # noqa: BLE001 — diagnostics, never the verdict
        _log(f"[phone] could not dump logcat: {e!r}")
        return ""
    text = proc.stdout or ""
    if proc.returncode != 0 and not text:
        _log(f"[phone] could not dump logcat: {(proc.stderr or '').strip()}")
        return ""
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, PHONE_LOGCAT)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    _log(f"[phone] logcat ({len(text.splitlines())} lines) saved to {path}")
    return path


def _dotenv_value(key: str) -> str:
    """`key` from the workspace's gitignored credentials/.env, for local `bazel run`s
    from a shell without it exported (CI sets the env from the HITL secret instead).
    KEY=VALUE lines, '#' comments, optional quotes. Never logs the value."""
    ws = os.environ.get("BUILD_WORKSPACE_DIRECTORY")
    if not ws:
        return ""
    path = os.path.join(ws, "credentials", ".env")
    try:
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
    except OSError:
        return ""
    for raw in lines:
        line = raw.strip()
        if line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        if k.strip().removeprefix("export ").strip() == key:
            return v.strip().strip("'").strip('"')
    return ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--server",
        default="",
        help="pin one daemon, e.g. http://amd-rig:8088 (else $HITL_ANDROID_SERVER / "
        "$HITL_SERVER; unset = any rig with a free android-phone unit)",
    )
    ap.add_argument("--owner", default="")
    ap.add_argument(
        "--unit",
        default="",
        help="pin a unit by name (else $HITL_ANDROID_UNIT / $HITL_DEVICE; unset = any "
        "unit of type android-phone)",
    )
    ap.add_argument(
        "--journeys", default=os.environ.get("HITL_ANDROID_JOURNEYS") or DEFAULT_JOURNEYS
    )
    ap.add_argument("--ble-mode", default="real", choices=["real", "virtual"])
    ap.add_argument("--wifi-ssid", default=DEFAULT_SSID)
    ap.add_argument("--wifi-pass", default=DEFAULT_PSK)
    ap.add_argument(
        "--no-flash", action="store_true", help="skip hitl-flash (use the C6's current firmware)"
    )
    ap.add_argument(
        "--device-ws",
        default="",
        help="skip flash + wire-provision and point the app at an ALREADY-reachable C6 "
        "wss (e.g. wss://192.168.60.141/ws) — a fast local loop on a provisioned DUT",
    )
    ap.add_argument("--monitor-seconds", type=float, default=8.0)
    ap.add_argument(
        "--prov-timeout",
        type=float,
        default=float(os.environ.get("HITL_WIRE_PROV_TIMEOUT") or 240.0),
        help="seconds to wait for the wire-provision DHCP lease (slow lab-RF assoc)",
    )
    # These exist only so `bazel test` can pass the fan-out args the other hitl tests
    # take; this test pins its own server/unit, so they're accepted and ignored.
    ap.add_argument("--sku", default="", help=argparse.SUPPRESS)
    ap.add_argument("--require-caps", default="", help=argparse.SUPPRESS)
    args = ap.parse_args()
    pin = os.environ.get("HITL_ANDROID_PIN", "") or _dotenv_value("HITL_ANDROID_PIN")
    prov_timeout = args.prov_timeout

    import phone_pool
    from hitl_client import _host_of
    from provision import dut_target

    kwargs = phone_pool.reservation_kwargs(
        phone_pool.ANDROID, dict(os.environ), server=args.server, unit=args.unit, owner=args.owner
    )
    _log(
        "[reserve] "
        + (f"{kwargs['device']!r}" if kwargs.get("device") else "an android-phone unit")
        + f" on {kwargs['server'] or 'any rig'}"
    )
    res, facts = phone_pool.acquire(
        phone_pool.ANDROID, kwargs, needs_wifi=True, ssid=args.wifi_ssid
    )
    since = phone_clock(res)
    try:
        ssid, psk = phone_pool.resolve_wifi(
            _host_of(res.server or ""),
            facts,
            args.wifi_ssid,
            args.wifi_pass,
            phone_pool.read_session_psk(res),
            lane=phone_pool.ANDROID,
        )
        sess = session_for(res, facts)
        if sess.darwin:
            _log(f"[env] a Mac session: working under {sess.root}, the C6 via mac_dut.py")
        # --device-ws short-circuits flash + provision (the DUT is already reachable);
        # otherwise flash (unless --no-flash) and wire-provision the C6 onto the AP.
        include_flash = not args.no_flash and not args.device_ws
        _ship(res, include_flash=include_flash, sess=sess)
        boot_log = ""
        if args.device_ws:
            device_ws = args.device_ws
            # A fixture unit (the `+coil` units carry HITL_FIXTURE_IMAGE): the fixture
            # board is also a plain pool unit, so any C6 test may have reflashed it.
            # Write its full-flash image back and wait for its player socket first.
            # A no-op for other units.
            import fixture_restore  # noqa: E402

            fixture_restore.restore_fixture(res, device_ws, log=_log)
            _log(f"[provision] skipped (--device-ws); using {device_ws}")
        else:
            if include_flash:
                boot_log = _flash(res, args.monitor_seconds, sess=sess)
            else:
                _log("[flash] skipped (--no-flash); using the C6's current firmware")
            _log(f"[provision] wire-provisioning the C6 onto {ssid!r} over serial…")
            # The heapless netstack's association to the AP can be slow under lab-RF
            # contention (observed on the bench: auth→assoc→4-way→DHCP taking well over
            # two minutes). The lease line is the authoritative success signal, so give
            # it a generous window — a short timeout spuriously fails an otherwise-good
            # join that simply landed its lease late.
            redirect = _provision(res, ssid, psk, prov_timeout, sess)
            host, _port = dut_target(redirect, "wss")
            device_ws = f"wss://{host}/ws"
            _log(f"[provision] the C6 reachable at {device_ws} (redirect {redirect})")

        _join_wifi(res, ssid, psk, pin, sess)
        # A beat for the phone's association + DHCP before the app dials the C6.
        time.sleep(5)

        # On a Mac bench several C6s are in the phone's BLE range (each unit's own and
        # the COIL), so pin the chooser pick to the reserved board's advertised name.
        improv = improv_name(boot_log) if sess.darwin else ""
        want = [j for j in args.journeys.split(",") if j]
        passed = _run_journeys(
            res, device_ws, args.journeys, args.ble_mode, pin, ssid, psk, sess, improv
        )
        missing = [j for j in want if j not in passed]
        if missing:
            raise SystemExit(f"journeys did not all pass: missing {missing} (passed {passed})")
        _log(f"[android-journeys] ALL PASSED: {passed}")
    finally:
        save_phone_logcat(res, since)
        res.release()
    return 0


if __name__ == "__main__":
    sys.exit(main())
