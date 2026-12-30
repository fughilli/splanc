"""End-to-end HITL test: ImprovBLE setup + rename + time sync on a real board.

Runs against a pool of HITL rigs (the checkout mechanism, pi/hitl/DESIGN.md).
Given a firmware flash-bundle it:

  1. picks a free runner from the pool (via `hitl`) and reserves it;
  2. flashes the bundle and asserts the board boots the app and brings BLE up;
  3. ImprovBLE SETUP — provisions the board onto WiFi over the Improv GATT
     (the rig's Bluetooth adapter; the harness ships hitl_improv.py into the
     reservation and runs it there), capturing the device's redirect URL;
  4. checks TIME SYNC (sane offset/rtt), RENAME (set_device_name -> welcome
     echoes the new name), and BOARD CAPS (get_hardware_config reports the static
     GPIO/LED descriptor embedded in the image, matching board_caps.textproto)
     over the player's WebSocket — tunneled through the reservation's ssh so the
     DUT is reached FROM the rig (which shares its WiFi LAN), not from the harness
     host;
  5. releases the reservation.

Usage:
    bazel run //pi/hitl/harness:e2e -- \
        --bundle bazel-bin/firmware/player_app/esp32c6_flashbundle.tar \
        --wifi-ssid BigVibes --wifi-pass SECRET

Selection is delegated to the `hitl` CLI: --server picks a specific rig; otherwise
`hitl` chooses the shortest-queue rig among the tailnet nodes tagged
tag:splanc-hitl (or an explicit $HITL_SERVERS list). WiFi defaults to the rig's own
provisioning AP (creds served by the daemon, `hitl wifi`), so no external network
is needed; --wifi-ssid / $HITL_WIFI_SSID override it.

The BLE + WebSocket phases run against the DUT FROM the rig — BLE over the rig's
Bluetooth adapter, the WebSocket over an ssh tunnel whose far end dials the DUT
from the rig's container — so the harness host only needs to reach the rig, not
the DUT's WiFi LAN. Each phase fails loudly with a diagnostic if it can't reach
the board; --skip-* narrows a run while iterating.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request

import board_caps
import device_cert_core
import hitl_ws
from e2e_phases import SetupError, plan_for, planned
from hitl_client import Reservation, ReserveError
from provision import HarnessError as E2EFailure
from provision import ble_advertising, dut_target, ensure_booted, provision_dut, wire_provision_dut
from rules_requirements.hooks.junit_writer import JUnitWriter
from sync import best_sample, is_sane, sync_sample

# Boot markers the firmware prints (see pi/hitl/AGENTS.md "A typical E2E test").
# The SPI_FAST_FLASH_BOOT check + its strap-race retry live in provision.ensure_booted.
BLE_MARKER = "[ble] advertising"  # Improv service is up


# --- steps and checks ------------------------------------------------------


def _check(plan, name: str):
    """``plan.check(name)`` when the run records checks (e2e), else a no-op:
    flash() and ws_checks() are also used by harnesses that keep their own report."""
    return plan.check(name) if plan is not None else contextlib.nullcontext()


def flash(res: Reservation, bundle: str, monitor_seconds: float, plan=None) -> str:
    """scp the bundle, flash + monitor, return the serial log; assert boot + BLE.

    With a CheckPlan, the BLE assertion is the ``ble_advertising`` check; a
    failure of the flash itself (hitl-flash's exit, the app never booting) is a
    device failure of the step."""
    remote = f"{res.tmp}/{os.path.basename(bundle)}"
    print(f"[flash] copying {os.path.basename(bundle)} -> {res.host}:{remote}", flush=True)
    res.scp_to([bundle])
    # --erase-fs: full chip erase so the DUT boots with no stored WiFi creds and
    # exercises the real first-provision path (no auto-join short-circuit) on a
    # clean littlefs. This is the HITL rig; live-device updates keep their state.
    cmd = f"hitl-flash {remote} --erase-fs --monitor --monitor-seconds {monitor_seconds:g}"
    print(f"[flash] {cmd}", flush=True)
    # ssh_serialized: on a rig that can't run two DUTs' USB-serial ops at once (a Pi 3,
    # one shared USB bus) this holds a per-rig flock so concurrent flashes don't corrupt
    # each other; on a capable rig (no lock mount) it's a plain ssh. See hitl_client.
    proc = res.ssh_serialized(cmd, capture=True, timeout=monitor_seconds + 120)
    log = (proc.stdout or "") + (proc.stderr or "")
    sys.stdout.write(log)
    if proc.returncode != 0:
        raise E2EFailure(f"hitl-flash exited {proc.returncode}")
    # A C6 occasionally latches USB download mode instead of booting the app (a
    # post-flash reset / GPIO9-strap race); re-reset and re-read a few times
    # before calling it a boot failure. Returns the log of the successful boot.
    log = ensure_booted(res, log, monitor_seconds)
    with _check(plan, "ble_advertising"):
        if not ble_advertising(log):
            raise E2EFailure(f"BLE never came up (no {BLE_MARKER!r} in serial)")
    print("[flash] OK — booted the app and BLE is advertising", flush=True)
    return log


async def _ws_checks(
    ws_url: str, new_name: str, insecure: bool, expected_caps: dict | None, plan=None
) -> dict:
    import websockets
    from server import proto_wire

    ssl_ctx = None
    if ws_url.startswith("wss:"):
        ssl_ctx = ssl.create_default_context()
        if insecure:  # the device presents a self-signed cert
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE

    async def rpc(sock, flat: dict, expect: str) -> dict:
        await sock.send(proto_wire.encode_client(flat))
        reply = proto_wire.decode_server(
            await asyncio.wait_for(sock.recv(), timeout=hitl_ws.RPC_TIMEOUT)
        )
        if reply.get("type") != expect:
            raise E2EFailure(f"{flat['type']}: expected {expect}, got {reply}")
        return reply

    # A freshly-provisioned board is still settling its servers: right after it
    # reports PROVISIONED it drops the soft-AP, goes STA-only and re-signs the wss
    # cert, and the LAN/tunnel path is just coming up. After a cold --erase-fs
    # flash it also reformats littlefs first, so this can run well past the old
    # 25s window (that race reddened map_upload in CI). Retry the initial open
    # rather than fail the whole run on that transient; 60s is pure slack.
    print(f"[ws] connecting {ws_url}", flush=True)
    deadline = time.monotonic() + hitl_ws.CONNECT_SETTLE
    sock = None
    try:
        # WS CONNECT — the TLS session opens and the device answers hello.
        with _check(plan, "ws_connect"):
            while True:
                try:
                    sock = await websockets.connect(
                        ws_url, max_size=2**22, ssl=ssl_ctx, open_timeout=hitl_ws.OPEN_TIMEOUT
                    )
                    break
                except (OSError, TimeoutError, websockets.exceptions.WebSocketException) as e:
                    if time.monotonic() >= deadline:
                        raise E2EFailure(f"ws never opened at {ws_url}: {type(e).__name__}: {e}")
                    print(f"[ws] not up yet ({type(e).__name__}); retrying…", flush=True)
                    await asyncio.sleep(1.5)
            welcome = await rpc(
                sock, {"type": "hello", "client": "hitl-e2e", "appVersion": "0"}, "welcome"
            )
        print(f"[ws] welcome: device_name={welcome.get('deviceName')!r}", flush=True)

        # BUILD INFO (FUG-126) — the firmware must report the git commit it was
        # built from (stamped via Bazel --stamp) so the app's device card can show
        # + link it. The CI flash-bundle is built from a real checkout, so the
        # commit is a 40-char hex hash; assert the device echoes it (this catches a
        # firmware that silently drops the field, which is what a plain
        # welcome.get() on the app side would render as "unknown").
        with _check(plan, "build_info"):
            fw_commit = welcome.get("fwGitCommit")
            fw_dirty = welcome.get("fwGitDirty")
            if not isinstance(fw_commit, str) or not re.fullmatch(r"[0-9a-f]{40}", fw_commit):
                raise E2EFailure(
                    f"welcome build info missing/malformed: fwGitCommit={fw_commit!r} "
                    "(expected the 40-char git hash the firmware was built from)"
                )
            if not isinstance(fw_dirty, bool):
                raise E2EFailure(f"welcome fwGitDirty not a bool: {fw_dirty!r}")
            # …and the release version (nearest firmware-v* tag, "0.0.0-dev" on an
            # untagged build). The app shows this on the device card as "Firmware
            # version"; the firmware must always report a concrete, non-empty value
            # (a blank one renders as "unknown"). Accept a semver-ish string with an
            # optional -dev / -<n>-g<sha> suffix; reject empty/missing.
            fw_version = welcome.get("fwVersion")
            if not isinstance(fw_version, str) or not re.fullmatch(
                r"\d+\.\d+\.\d+(-[0-9A-Za-z.\-]+)?", fw_version
            ):
                raise E2EFailure(
                    f"welcome fwVersion missing/malformed: {fw_version!r} "
                    "(expected a release version like '1.2.0' or '0.0.0-dev')"
                )
            print(
                f"[ws] BUILD INFO OK — fwGitCommit={fw_commit[:8]} dirty={fw_dirty} version={fw_version}",
                flush=True,
            )

        # TIME SYNC — three pings, keep the min-RTT sample, assert it's sane.
        with _check(plan, "time_sync"):
            samples = []
            for _ in range(3):
                t0 = time.monotonic() * 1000.0
                pong = await rpc(sock, {"type": "time_sync_ping", "t0": t0}, "time_sync_pong")
                t3 = time.monotonic() * 1000.0
                samples.append(sync_sample(t0, pong["t1"], pong["t2"], t3))
            best = best_sample(samples)
            if not is_sane(best):
                raise E2EFailure(f"time sync produced an implausible sample: {best}")
            print(
                f"[ws] TIME SYNC OK — offset~{best.offset_ms:.1f}ms rtt={best.rtt_ms:.1f}ms",
                flush=True,
            )

        # RENAME — set_device_name replies with a welcome echoing the new name.
        with _check(plan, "rename"):
            echo = await rpc(sock, {"type": "set_device_name", "name": new_name}, "welcome")
            got = echo.get("deviceName")
            if got != new_name:
                raise E2EFailure(f"rename not echoed: asked {new_name!r}, welcome says {got!r}")
            print(f"[ws] RENAME OK — device reports name={got!r}", flush=True)

        # BOARD CAPS (FUG-123) — the device reports the static GPIO/LED descriptor
        # embedded in its image. Assert it matches the checked-in
        # board_caps.textproto EXACTLY: proves the binaryproto embed -> FFI decode
        # -> hardware_config_state round-trip on real hardware (the host build only
        # proves it compiles + links). Skipped only if the descriptor isn't in
        # runfiles (a bare local run); CI always has it.
        with _check(plan, "board_caps"):
            if expected_caps is None:
                print("[ws] BOARD CAPS skipped — no descriptor in runfiles", flush=True)
                if plan is not None:
                    plan.skipped("board_caps", "no board_caps descriptor in runfiles")
            else:
                hw = await rpc(sock, {"type": "get_hardware_config"}, "hardware_config_state")
                diffs = board_caps.diff_board_caps(expected_caps, hw.get("board"))
                if diffs:
                    raise E2EFailure("board capabilities mismatch:\n  " + "\n  ".join(diffs))
                board = hw.get("board") or {}
                print(
                    f"[ws] BOARD CAPS OK — device reports {board.get('board')!r} "
                    f"({len(board.get('gpioPins', []))} pins, "
                    f"{len(board.get('ledModes', []))} LED modes)",
                    flush=True,
                )
        # The latest welcome (the rename echo: a full welcome carrying the new name),
        # for the manifest check to mirror.
        return echo
    finally:
        if sock is not None:
            await sock.close()


def _https_get(host: str, port: int, path: str) -> tuple[int, dict, bytes, bytes]:
    """One raw HTTPS GET; returns (status, lowercased headers, body, peer cert DER)."""
    import socket

    ctx = ssl.create_default_context()
    ctx.check_hostname = False  # self-signed device cert, reached via a localhost tunnel
    ctx.verify_mode = ssl.CERT_NONE
    with socket.create_connection((host, port), timeout=15) as raw:
        with ctx.wrap_socket(raw, server_hostname=host) as tls:
            der = tls.getpeercert(binary_form=True) or b""
            tls.sendall(
                f"GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode()
            )
            data = b""
            while True:
                try:
                    chunk = tls.recv(4096)
                except (ssl.SSLEOFError, ConnectionResetError):
                    break
                if not chunk:
                    break
                data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    status = int(lines[0].split()[1]) if lines and len(lines[0].split()) > 1 else 0
    headers = {}
    for ln in lines[1:]:
        k, _, v = ln.partition(":")
        headers[k.strip().lower()] = v.strip()
    return status, headers, body, der


def agent_manifest_check(ws_url: str, welcome: dict) -> dict | None:
    """Assert GET /.well-known/splanc.json serves the agent discovery manifest.

    The agent bridge discovers a device (mDNS _splanc._tcp or a typed host), fetches
    this manifest, and pins the TLS cert by tls.cert_sha256 before opening /ws. So
    on real hardware: 200 application/json, schema splanc-agent/1, device/firmware/
    protocol mirroring the welcome just received, and cert_sha256 equal to the
    SHA-256 of the certificate this very TLS handshake presented.
    """
    if not ws_url.startswith("wss:"):
        print("[manifest] AGENT MANIFEST skipped — plain-ws target has no TLS", flush=True)
        return None
    import json

    u = urllib.parse.urlparse(ws_url)
    host, port = u.hostname or "localhost", u.port or 443
    deadline = time.monotonic() + hitl_ws.CONNECT_SETTLE
    while True:
        try:
            status, headers, body, der = _https_get(host, port, "/.well-known/splanc.json")
            break
        except OSError as e:
            if time.monotonic() >= deadline:
                raise E2EFailure(f"GET /.well-known/splanc.json failed ({type(e).__name__}: {e})")
            print(f"[manifest] GET not ready ({type(e).__name__}); retrying…", flush=True)
            time.sleep(1.5)
    if status != 200 or "application/json" not in headers.get("content-type", ""):
        raise E2EFailure(
            f"/.well-known/splanc.json: expected 200 application/json, got {status} "
            f"{headers.get('content-type')!r} body[:200]={body[:200]!r}"
        )
    try:
        m = json.loads(body)
    except ValueError as e:
        raise E2EFailure(f"/.well-known/splanc.json is not JSON ({e}): {body[:300]!r}")
    problems = []

    def want(path: str, got, expected) -> None:
        if got != expected:
            problems.append(f"{path}: manifest {got!r} != expected {expected!r}")

    want("schema", m.get("schema"), "splanc-agent/1")
    dev, fw, pr = m.get("device") or {}, m.get("firmware") or {}, m.get("protocol") or {}
    want("device.id", dev.get("id"), welcome.get("mac"))
    want("device.name", dev.get("name"), welcome.get("deviceName"))
    want("firmware.version", fw.get("version"), welcome.get("fwVersion"))
    want("firmware.commit", fw.get("commit"), welcome.get("fwGitCommit"))
    want("firmware.dirty", fw.get("dirty"), bool(welcome.get("fwGitDirty")))
    want("protocol.ws_path", pr.get("ws_path"), "/ws")
    want("protocol.features", pr.get("features"), list(welcome.get("features") or []))
    want("protocol.fxb_format", pr.get("fxb_format"), int(welcome.get("fxbFormat") or 0))
    if not welcome.get("features"):
        problems.append("welcome.features is empty (firmware should advertise its features)")
    want(
        "tls.cert_sha256", (m.get("tls") or {}).get("cert_sha256"), hashlib.sha256(der).hexdigest()
    )
    # Per-device identity (docs/design/per-device-cert.md): the device serves its OWN
    # first-boot-generated cert (persisted), never the legacy shared CN=heapless one.
    tls = m.get("tls") or {}
    want("tls.state", tls.get("state"), "ready")
    want("tls.persisted", tls.get("persisted"), True)
    if hashlib.sha256(der).hexdigest() == device_cert_core.LEGACY_SHA256:
        problems.append("the device serves the LEGACY shared certificate (CN=heapless)")
    if "bundle" not in m:
        problems.append("bundle key missing (null for a dev/dirty build)")
    if problems:
        raise E2EFailure("agent manifest mismatch:\n  " + "\n  ".join(problems))
    print(
        f"[manifest] AGENT MANIFEST OK — {len(body)} B, features={pr.get('features')}, "
        f"cert pin matches, bundle={'null' if m.get('bundle') is None else m['bundle'].get('url')}",
        flush=True,
    )
    return m


def cert_page_check(ws_url: str, insecure: bool) -> None:
    """Assert the device serves the self-signed-cert TRUST page on a plain GET /.

    The webapp's trust flow (net/client.ts certApprovalUrl → https://<host>/) opens
    the device's https root as a popup so the browser offers the cert interstitial;
    the device must answer that plain (non-WebSocket) GET with a one-shot page that
    postMessages 'ledmapper-cert-ok' to window.opener (deviceSheet.ts trustCert waits
    for it) so the popup closes and the app reconnects over the now-trusted cert. The
    netstack TLS server once served NOTHING on a non-WS GET — the browser got
    ERR_EMPTY_RESPONSE and the trust flow dead-ended. Guard that regression on both
    firmware variants. (Reached over the same wss tunnel, GET / instead of /ws.)
    """
    if not ws_url.startswith("wss:"):
        print("[cert] CERT PAGE skipped — plain-ws target has no TLS cert page", flush=True)
        return
    u = urllib.parse.urlparse(ws_url)
    page_url = f"https://{u.hostname}:{u.port or 443}/"
    ctx = ssl.create_default_context()
    if insecure:  # self-signed device cert (and the localhost tunnel host won't match)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    # Retry the GET on transient network/timeout errors within a settle deadline,
    # mirroring the ws-open path above. On a shared-bus rig (e.g. a Pi 3 whose one
    # USB2 controller carries the AP dongle + NIC + every DUT serial) a heavy transfer
    # can starve this single GET past its timeout even though the device is serving the
    # page fine — that transient shouldn't red the run. A wrong status / empty body /
    # missing postMessage IS the regression and still fails fast (checked below).
    deadline = time.monotonic() + hitl_ws.CONNECT_SETTLE
    while True:
        try:
            with urllib.request.urlopen(page_url, context=ctx, timeout=15) as r:
                status, ctype = r.status, r.headers.get("Content-Type", "")
                body = r.read(4096).decode("utf-8", "replace")
            break
        except OSError as e:  # URLError/HTTPError/TimeoutError/socket errors all subclass OSError
            if time.monotonic() >= deadline:
                raise E2EFailure(
                    f"cert-trust page GET {page_url} failed ({type(e).__name__}: {e}) — a plain "
                    "GET / must serve the trust page, not close empty (ERR_EMPTY_RESPONSE)"
                )
            print(f"[cert] GET not ready ({type(e).__name__}); retrying…", flush=True)
            time.sleep(1.5)
    if status != 200 or "text/html" not in ctype:
        raise E2EFailure(
            f"cert-trust page GET {page_url}: expected 200 text/html, got {status} {ctype!r}"
        )
    if "ledmapper-cert-ok" not in body:
        raise E2EFailure(
            "cert-trust page served but missing the postMessage('ledmapper-cert-ok') the "
            f"app's trust popup waits for; body[:200]={body[:200]!r}"
        )
    print(
        f"[cert] CERT PAGE OK — GET / -> {status} {ctype}, postMessages ledmapper-cert-ok",
        flush=True,
    )


def ws_checks(
    ws_url: str, new_name: str, insecure: bool, expected_caps: dict | None, plan=None
) -> None:
    welcome = asyncio.run(_ws_checks(ws_url, new_name, insecure, expected_caps, plan))
    tls = ws_url.startswith("wss:")
    # After the WS session closes (slot freed), assert the cert-trust landing page —
    # the one-shot GET / the webapp's popup trust flow depends on (FUG: netstack
    # ERR_EMPTY_RESPONSE regression). Uses the same tunnel, root path instead of /ws.
    with _check(plan, "cert_page"):
        cert_page_check(ws_url, insecure)
        if not tls and plan is not None:
            plan.skipped("cert_page", "plain-ws target has no TLS cert page")
    # The agent discovery manifest (MCP spec): same tunnel, /.well-known/splanc.json.
    with _check(plan, "agent_manifest"):
        agent_manifest_check(ws_url, welcome)
        if not tls and plan is not None:
            plan.skipped("agent_manifest", "plain-ws target has no TLS")


# --- driver ----------------------------------------------------------------

# The flash-bundle is a data dep of this target, so `bazel run` ships it in
# runfiles (no separate build / workspace-relative path needed). $HITL_BUNDLE_RUNFILE
# lets a sibling target (e.g. :e2e_netstack) point at a different bundle in its own
# runfiles without a second copy of this driver.
_BUNDLE_RUNFILE = os.environ.get(
    "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_flashbundle.tar"
)


def default_bundle() -> str | None:
    """Locate the flash-bundle in this binary's runfiles, if present."""
    try:
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(_BUNDLE_RUNFILE)
    except Exception:
        return None
    return path if path and os.path.exists(path) else None


# The board-caps descriptors (single source of truth for the BOARD CAPS phase),
# shipped in runfiles as data deps so the check pins what the image embeds. Which
# one applies is the board the rig declares for the reserved unit (board_caps.
# descriptor_for_board): a SuperMini reports board_caps.textproto, a XIAO the XIAO
# descriptor, each checked pin by pin.
_CAPS_RUNFILE_DIR = "_main/firmware/player_app/"


def board_caps_for(board: str) -> dict | None:
    """Parse the descriptor the declared `board` reports, from runfiles. None when
    the file is not in runfiles (the check is skipped, as before). A board name no
    descriptor covers is a SetupError: the harness can't tell what it should report,
    and comparing it against another board's descriptor would fail the device."""
    name = board_caps.descriptor_for_board(board)
    if name is None:
        raise SetupError(
            f"the rig declares board {board!r} for this unit, but no board-caps descriptor "
            "covers it (pi/hitl/harness/board_caps.py DESCRIPTOR_FOR_BOARD)"
        )
    try:
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(_CAPS_RUNFILE_DIR + name)
        if not path or not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            return board_caps.parse_expected(f.read())
    except Exception:
        return None


def _dut_identity(args: argparse.Namespace) -> dict:
    """Identity of the artifact this run exercises, for evidence-freshness.

    Stamped on every jUnit case so the aggregator can tell a result about the
    current firmware from a stale one (see docs/requirements-driven-development.md).
    Uses the flash bundle (its name and a hash of its content, so two builds never
    share an id) plus the CI commit / board revision from the environment when
    present; missing keys are simply omitted.
    """
    identity: dict = {}
    bundle = None if args.skip_flash else args.bundle or default_bundle()
    if bundle:  # with --skip-flash the DUT runs whatever it has: no firmware id
        identity["firmware_build_id"] = os.path.basename(bundle)
        try:
            digest = hashlib.sha256()
            with open(bundle, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    digest.update(chunk)
            identity["firmware_build_id"] += "@sha256:" + digest.hexdigest()[:16]
        except OSError:
            pass  # not readable here: the name alone
    sha = os.environ.get("GIT_COMMIT") or os.environ.get("GITHUB_SHA")
    if sha:
        # With --skip-flash this run does not know what the DUT runs: an identity
        # that matches no commit, so the evidence reads STALE.
        identity["dut_git_sha"] = "unknown (not flashed by this run)" if args.skip_flash else sha
    board = os.environ.get("HITL_BOARD_REV") or args.device
    if board:
        identity["board_rev"] = board
    return identity


def run(args: argparse.Namespace) -> int:
    # server=None lets `hitl` pick a free rig from the pool (tailnet tag discovery
    # or $HITL_SERVERS); --server pins a specific one.
    res = Reservation(
        server=args.server or None,
        owner=args.owner,
        sku=args.sku or None,
        device=args.device or None,
    )
    # Traceability: each check is a JUnit testcase tagged with the ONE requirement
    # it verifies and the identity of the firmware it exercised, so the on-hardware
    # HITL run feeds the same requirements report as the software suites — and stale
    # results are detectable. A run that stops early is recorded too (e2e_phases:
    # a device failure fails the checks that never ran; rig/setup trouble fails
    # none). See docs/requirements-driven-development.md.
    report = JUnitWriter("hitl_e2e", default_level="hitl", artifact=_dut_identity(args))
    plan = plan_for(
        report, planned(args.skip_flash, args.skip_improv, args.wire_provision, args.skip_ws)
    )
    try:
        with plan.run():
            # Check the invocation before reserving a rig for it.
            if args.skip_improv and not args.wire_provision and not args.skip_ws:
                if not (args.device_url or args.device_ws):
                    raise SetupError(
                        "--skip-improv needs --device-url or --device-ws (or --skip-ws): "
                        "nothing provisions the DUT, so there is no URL to connect to"
                    )
            if args.wire_provision and args.wifi_ssid and " " in args.wifi_ssid:
                raise SetupError(
                    f"wired provisioning can't carry an SSID with a space: {args.wifi_ssid!r}"
                )
            if not args.skip_flash and args.bundle and not os.path.isfile(args.bundle):
                raise SetupError(f"--bundle {args.bundle!r} is not a file")
            res.acquire()
            # Default WiFi to the rig's own provisioning AP (creds served by the
            # daemon), so a run needs no external network. Explicit --wifi-ssid wins.
            # Both provisioning paths (BLE Improv + wired serial) need the creds.
            want_provision = not args.skip_improv or args.wire_provision
            if not args.wifi_ssid and want_provision:
                creds = res.wifi()
                if not creds:
                    raise SetupError(
                        "no WiFi credentials for provisioning: pass --wifi-ssid (or "
                        "$HITL_WIFI_SSID); the rig offered none (its /status failed, or it "
                        "runs no provisioning AP)"
                    )
                args.wifi_ssid, args.wifi_pass = creds
                print(f"[provision] onto the rig AP {args.wifi_ssid!r}", flush=True)
            if args.wire_provision and " " in args.wifi_ssid:
                raise SetupError(
                    f"wired provisioning can't carry an SSID with a space: {args.wifi_ssid!r}"
                )
            bundle = None
            if not args.skip_flash:
                bundle = args.bundle or default_bundle()
                if not bundle:
                    raise SetupError("no flash-bundle in runfiles; pass --bundle or --skip-flash")
            # Setup is done: from here on a stop is the device's unless it is
            # identifiable rig trouble (e2e_phases).
            plan.setup_done()
            if bundle:
                # Boots the app and brings the Improv BLE service up (heap not starved).
                with plan.step("flash_boot"):
                    flash(res, bundle, args.monitor_seconds, plan)

            redirect = args.device_url
            # --wire-provision drives creds over the DUT's serial console (no BLE);
            # otherwise provision over BLE Improv unless --skip-improv (device already
            # on the network).
            if args.wire_provision:
                redirect = wire_provision_dut(
                    res, args.wifi_ssid, args.wifi_pass, args.improv_timeout
                )
            elif not args.skip_improv:
                with plan.step("improv_provision"), plan.check("provisioned"):
                    redirect = provision_dut(
                        res, args.wifi_ssid, args.wifi_pass, args.improv_timeout
                    )

            if not args.skip_ws:
                board = res.dut_board()
                if board:
                    print(f"[ws] rig declares board {board!r} for {res.unit}", flush=True)
                expected_caps = board_caps_for(board)
                # WS connect (TLS heap) + time sync + rename over the §7 protobuf protocol.
                if args.device_ws:
                    # Explicit override: connect straight to a reachable ws(s) URL.
                    with plan.step("websocket_checks"):
                        ws_checks(
                            args.device_ws, args.rename_to, not args.ws_verify, expected_caps, plan
                        )
                else:
                    if not redirect:
                        raise E2EFailure(
                            "no device URL: provision the DUT or pass --device-url/--device-ws"
                        )
                    host, port = dut_target(redirect, args.ws_scheme)
                    # The DUT is on the rig's WiFi LAN, not the harness host's network,
                    # so reach it FROM the rig: tunnel the WS through the reservation's
                    # ssh (the far end dials the DUT from the Pi's container). An
                    # unreachable DUT (DutUnreachable) is a device failure.
                    with res.forward(host, port) as local_port:
                        ws_url = f"{args.ws_scheme}://localhost:{local_port}/ws"
                        with plan.step("websocket_checks"):
                            ws_checks(
                                ws_url, args.rename_to, not args.ws_verify, expected_caps, plan
                            )
            with plan.step("run"):
                plan.passed("completed")
    except (E2EFailure, ReserveError, SetupError) as e:
        print(f"\nFAIL: {e}", file=sys.stderr)
        return 1
    finally:
        # Write the evidence first: releasing the rig can itself fail (or be
        # interrupted), and the report must not be lost with it; and release
        # the rig whatever happens to the report.
        try:
            _write_report(report, args)
        finally:
            res.release()
    print(
        "\nPASS — ImprovBLE setup, rename, time sync, and board caps all checked out",
        flush=True,
    )
    return 0


def _write_report(report: JUnitWriter, args: argparse.Namespace) -> None:
    """Write the checks' JUnit (one requirement tag each) if a destination is set.

    Defaults to Bazel's ``$XML_OUTPUT_FILE`` so ``bazel run`` / ``bazel test``
    captures it; ``--junit-xml`` overrides.
    """
    path = args.junit_xml or os.environ.get("XML_OUTPUT_FILE")
    if not path or not report.cases:
        return
    try:
        # Whole or not at all: the report step must never ingest a truncated file.
        report.write(path + ".tmp")
        os.replace(path + ".tmp", path)
        print(f"[junit] wrote {len(report.cases)} check result(s) -> {path}", flush=True)
    except OSError as e:
        print(f"[junit] could not write {path}: {e}", file=sys.stderr)


def main() -> int:
    return run(parse_args())


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--server", help="target a specific rig base URL (else `hitl` picks a free one)"
    )
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"), help="reservation owner id")
    ap.add_argument(
        "--device",
        default=os.environ.get("HITL_DEVICE"),
        help="pin a specific DUT by name (e.g. c6-003f08); default: any free DUT on the rig",
    )
    ap.add_argument(
        "--sku",
        default=os.environ.get("HITL_SKU"),
        help="reserve only DUTs of this hardware type/SoC (e.g. esp32c6), so a c6 test "
        "skips a same-rig esp32c3; default $HITL_SKU. Filters by unit type, not a cap.",
    )
    ap.add_argument(
        "--bundle", default=os.environ.get("HITL_BUNDLE"), help="firmware flash-bundle .tar"
    )
    ap.add_argument(
        "--monitor-seconds", type=float, default=12.0, help="serial capture after flashing"
    )
    ap.add_argument(
        "--wifi-ssid",
        default=os.environ.get("HITL_WIFI_SSID"),
        help="WiFi SSID to provision (default: the rig's own AP, via `hitl wifi`)",
    )
    ap.add_argument(
        "--wifi-pass", default=os.environ.get("HITL_WIFI_PASS", ""), help="WiFi password"
    )
    ap.add_argument("--improv-timeout", type=float, default=60.0, help="seconds to await the join")
    ap.add_argument(
        "--device-url", help="skip provisioning; use this http://<ip>/ redirect directly"
    )
    ap.add_argument("--device-ws", help="override the derived WS URL entirely (e.g. ws://ip:81/ws)")
    ap.add_argument(
        "--ws-scheme",
        choices=["ws", "wss"],
        default="wss",
        help="derive wss:443 (the device's real TLS player socket) or ws:81",
    )
    ap.add_argument(
        "--ws-verify",
        action="store_true",
        help="verify the DUT's TLS cert (default: accept self-signed)",
    )
    ap.add_argument(
        "--rename-to", default=f"HITL Test {int(time.time()) % 100000}", help="name to set"
    )
    ap.add_argument("--skip-flash", action="store_true")
    ap.add_argument("--skip-improv", action="store_true")
    ap.add_argument(
        "--wire-provision",
        action="store_true",
        help="provision WiFi over the DUT's serial console (PROV command) instead of BLE Improv",
    )
    ap.add_argument("--skip-ws", action="store_true")
    ap.add_argument(
        "--junit-xml",
        default=None,
        help="write the per-check jUnit (one requirement tag each) here (default: $XML_OUTPUT_FILE)",
    )
    return ap.parse_args(argv)


if __name__ == "__main__":
    sys.exit(main())
