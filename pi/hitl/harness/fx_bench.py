"""HITL FX benchmark harness (FUG-11): measure the effects VM on the REAL C6 and
emit a device-measurement bundle that the web builder fits + validates into an
authoritative execution-cost profile.

Kevin's point: the host VM has too much compute to predict the C6 — the
authoritative measurement must come from the actual hardware. This is fully
self-contained: it reaches the board the same proven way the e2e does (reserve →
flash → ImprovBLE-provision → tunnel), so from a checkout it is ONE command:

  1. reserve a free rig from the pool (hitl_client.Reservation),
  2. flash the firmware flash-bundle with a clean FS (default: the one in runfiles),
  3. ImprovBLE-provision the DUT onto the rig's own AP (provision.provision_dut),
  4. forward-tunnel to the DUT's player WebSocket via the rig (the DUT is on the
     rig's WiFi LAN, not this host's network),
  5. for each calibration micro-program: compile it (fx_compile), set the strip
     length (set_led_count, from the program's Intended-LED-count header — the
     per-LED / transmit sweep), submit_effect, set_perf(FULL), drain a settled
     PerfReport,
  6. write a device-measurement bundle (fx_bench_core.assemble_bundle) — base64
     `.fxb` + cycle-accurate measured cycles per program.

The bundle is then fed to web/src/effects/deviceProfile.ts `buildDeviceProfile`
(via the app's "Import measurement bundle" action, or tools/fx_profile_fit.py),
which reuses the calibration fit and VALIDATES it on the held-out programs,
stamping measuredError.

Requires a reachable rig + a board wired to it, so it is `bazel run`, never
`bazel test`. The pure logic (perf→sample, bundle schema, LED-hint parse) lives
in fx_bench_core.py / this module and IS unit-tested (//pi/hitl/tests). A --replay
path rebuilds a bundle from a recorded session with no hardware.

The calibration `.fx` programs, the fx_compile CLI, the `hitl` CLI, and the
firmware flash-bundle all ride in runfiles, so a real run is just:

  bazel run //pi/hitl/harness:fx_bench -- \
    --device-key <mac> --device-label "C6 #1" --out /tmp/device-bundle.json

Useful overrides: --no-bundle (measure what's already flashed), --device-ws
wss://<ip>/ws (skip the rig, device already reachable), --wifi-ssid/--wifi-pass
(a real AP instead of the rig's), --ws-scheme wss, --benchmarks-dir.

LED groups mode (docs/design/led-groups.md §10.7, :fx_bench_groups_netstack):
--groups <groups.json> runs benchmarks_groups/ (the JSON's directory) compiled with
the optimizer on, stores the groups after each program's map and sends its group
module before it, then judges the run by led_groups_core.groups_acceptance (G1 memo,
G2 lane path) instead of the calibration golden.

Offline (rebuild a bundle from a recorded session, no rig):
  bazel run //pi/hitl/harness:fx_bench -- --replay session.json --out bundle.json
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import glob
import json
import os
import ssl
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from functools import partial
from typing import Any

import hitl_ws
from fx_bench_core import (
    DEFAULT_FLOOR_CYCLES,
    assemble_bundle,
    bundle_to_golden,
    compare_to_golden,
    cpu_hz_of,
    golden_report_lines,
    intended_led_count,
    lock_by_program,
    lock_summary,
    lock_summary_line,
    off_golden,
    run_health_failure,
    sample_from,
    second_reading,
)


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


# The calibration `.fx` programs and the fx_compile CLI are data deps of the
# fx_bench target, so `bazel run` ships them in runfiles — no workspace-relative
# path needed. These resolve the defaults so a rig run is just `--device-ws`.
_FXC_RUNFILE = "_main/fx_compiler/fx_compile"
_BENCH_RUNFILE = "_main/pi/hitl/harness/benchmarks/empty.fx"
# HITL_BUNDLE_RUNFILE lets a variant target (fx_bench_netstack) point at a different
# firmware bundle in its runfiles without a code change.
_BUNDLE_RUNFILE = os.environ.get(
    "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_flashbundle.tar"
)
# The unified golden — a full device-measurement bundle + fxBenchMargins, shared
# with the web estimator test (web/tests/testdata/device-bench-<soc>.json). One
# per SoC; regenerate with `fx_bench --emit-golden <that path>`.
_GOLDEN_RUNFILE = "_main/web/tests/testdata/device-bench-{soc}.json"
# Blanket 10% default margin for now — a deliberately safe band until we do a
# comprehensive run-to-run variance measurement per effect and tighten it back
# down (sweep256, e.g., swung +6.1% in CI under the old 5%). sweep16 keeps its
# even-looser 15%: the tiniest programs have higher RELATIVE measurement noise
# (a fixed absolute jitter is a big % of a ~100 K-cycle program).
_GOLDEN_PER_LABEL_MARGIN = {"sweep16": 0.15}
_GOLDEN_DEFAULT_MARGIN = 0.10
# ...OR within an absolute floor of 8,000 frame cycles (50 us at 160 MHz) of the
# golden, whichever is looser. The floor absorbs the fixed per-FRAME cold-flash-cache
# cost that moves with code layout alone (~7-8 K cycles measured on #371/#382); it
# is what keeps the 16-LED sweep16 from failing on PRs that only move memory
# around, without widening any percentage. Rationale + data: fx_bench_core
# DEFAULT_FLOOR_CYCLES. Like the margins, it is stamped into the golden's
# fxBenchMargins.floorCycles (the ACTIVE gate) on --emit-golden.
_GOLDEN_FLOOR_CYCLES = DEFAULT_FLOOR_CYCLES


def _rlocation(rloc: str) -> str | None:
    try:
        from python.runfiles import runfiles

        path = runfiles.Create().Rlocation(rloc)
    except Exception:
        return None
    return path if path and os.path.exists(path) else None


def default_fx_compile() -> str:
    """The fx_compile CLI from runfiles, falling back to $PATH's `fx_compile`."""
    return _rlocation(_FXC_RUNFILE) or "fx_compile"


def default_benchmarks_dir() -> str | None:
    """The bundled calibration `.fx` directory from runfiles, if present."""
    empty = _rlocation(_BENCH_RUNFILE)
    return os.path.dirname(empty) if empty else None


def default_flashbundle() -> str | None:
    """The firmware flash-bundle tar from runfiles, if present (so a run is one
    command); --bundle overrides it and --no-bundle skips flashing."""
    return _rlocation(_BUNDLE_RUNFILE)


def default_golden(soc: str, jit: bool = False) -> str | None:
    """The committed golden reference for this SoC from runfiles, if present.

    The JIT and interpreter goldens are SEPARATE files (device-bench-<soc>.json vs
    device-bench-<soc>-jit.json): the shipped firmware runs the JIT by default, so
    the interpreter lane pins it OFF (set_jit false) and checks the original
    golden, while the JIT lane pins it ON and checks the -jit golden."""
    soc_key = f"{soc}-jit" if jit else soc
    return _rlocation(_GOLDEN_RUNFILE.format(soc=soc_key))


def resolve_out(explicit: str | None) -> str:
    """Where to write the bundle. An explicit --out goes to the user's path; with
    none, dump into the test sandbox ($TEST_UNDECLARED_OUTPUTS_DIR under `bazel
    test`, so it's captured as a test output) or a tempdir."""
    if explicit:
        return explicit
    outdir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or tempfile.gettempdir()
    return os.path.join(outdir, "fx_bench_bundle.json")


def compile_fx(fx_compile: str, src_path: str, optimize: bool = False) -> bytes:
    """Compile a `.fx` source file to `.fxb` bytes via the fx_compile CLI. Writes
    the artifact to a temp file (not next to the source — the benchmarks ride in
    read-only-ish runfiles and we don't want to litter the tree).

    Calibration compiles with `--no-opt` (FUG-125): the golden device profile is
    the INTERPRETER's per-opcode cost model on canonical (unoptimized) bytecode,
    so the micro-benchmarks must isolate raw opcodes without the bytecode
    optimizer fusing/eliding them. The optimizer's win is measured separately
    (fx_compiler's hill-climb test + the on-device fxjitbench), and its output is
    what the app ships — but this regression gate tracks the VM/interpreter, not
    the compiler pass."""
    fd, out = tempfile.mkstemp(suffix=".fxb")
    os.close(fd)
    try:
        opt = [] if optimize else ["--no-opt"]
        subprocess.run([fx_compile, *opt, src_path, out], check=True)
        with open(out, "rb") as f:
            return f.read()
    finally:
        try:
            os.unlink(out)
        except OSError:
            pass


def compile_group_module(
    fx_compile: str, src_path: str, groups_json: str, leds: int, groups_hash: int
) -> bytes:
    """The group module (LED groups, docs/design/led-groups.md) of `src_path` for the
    fixture's groups `groups_json` on `leds` LEDs, bound to the device's `groups_hash`.
    Empty when nothing the effect asks for resolves (then nothing is sent)."""
    fd, fxb = tempfile.mkstemp(suffix=".fxb")
    os.close(fd)
    fd, fxm = tempfile.mkstemp(suffix=".fxm")
    os.close(fd)
    try:
        subprocess.run(
            [
                fx_compile,
                src_path,
                fxb,
                "--groups",
                groups_json,
                "--leds",
                str(leds),
                "--groups-hash",
                str(groups_hash),
                "--module-out",
                fxm,
            ],
            check=True,
        )
        with open(fxm, "rb") as f:
            return f.read()
    finally:
        for p in (fxb, fxm):
            try:
                os.unlink(p)
            except OSError:
                pass


async def _submit_groups_and_module(sock, groups_doc: dict, module_for) -> int:
    """fx_bench --groups: store the fixture's groups (after the map, which drops them),
    read the device's groups hash back, then send the effect's group module for it before
    the effect, so its load links on the first frame. Returns the groups hash."""
    r = await _rpc_any(sock, {"type": "submit_groups", "groups": groups_doc}, "result_ready")
    if r.get("type") != "result_ready":
        raise SystemExit(f"FAIL: submit_groups refused: {r}")
    s = await _rpc(sock, {"type": "get_stored_map", "offset": 0, "max_len": 1}, "stored_map_chunk")
    gh = int(s.get("groupsHash", 0) or 0)
    fxm = module_for(gh)
    if fxm:
        r = await _rpc_any(
            sock,
            {"type": "submit_module", "fxm": base64.b64encode(fxm).decode("ascii")},
            "result_ready",
        )
        if r.get("type") != "result_ready":
            raise SystemExit(f"FAIL: submit_module refused: {r}")
    return gh


async def _rpc_any(sock, flat: dict[str, Any], expect: str) -> dict[str, Any]:
    """_rpc that also returns an error reply instead of waiting past it."""
    from server import proto_wire

    await sock.send(proto_wire.encode_client(flat))
    while True:
        raw = await asyncio.wait_for(sock.recv(), timeout=hitl_ws.RPC_TIMEOUT)
        msg = proto_wire.decode_server(raw)
        if msg.get("type") in (expect, "error"):
            return msg


def discover_benchmarks(bench_dir: str) -> tuple[list[str], list[str]]:
    """Split a benchmark directory into (fit, held-out) `.fx` paths. Files named
    `*.heldout.fx` are the validation set; the rest are fit isolation programs."""
    fit, held = [], []
    for p in sorted(glob.glob(os.path.join(bench_dir, "*.fx"))):
        (held if p.endswith(".heldout.fx") else fit).append(p)
    return fit, held


async def _rpc(
    sock, flat: dict[str, Any], expect: str, timeout: float = hitl_ws.RPC_TIMEOUT
) -> dict[str, Any]:
    from server import proto_wire

    await sock.send(proto_wire.encode_client(flat))
    while True:
        raw = await asyncio.wait_for(sock.recv(), timeout=timeout)
        msg = proto_wire.decode_server(raw)
        if msg.get("type") == expect:
            return msg
        # ignore unsolicited frames (e.g. status/frame_tick) until the reply.


def _linear_map(n: int) -> dict[str, Any]:
    """A synthetic linear fixture map of `n` LEDs (x spread 0..1, y=z=0). The
    firmware's shade loop iterates over the MAP (lm_map_len), reading each LED's
    stored position — a fresh --erase-fs board has none, so nothing renders and
    perf stays empty. A real user device already has a map; the bench must supply
    one. `led.pos.x` is what the calibration shaders read."""
    denom = max(1, n - 1)
    leds = [{"id": i, "xyz": [i / denom, 0.0, 0.0]} for i in range(n)]
    return {"type": "submit_map", "map": {"map_id": "__bench", "led_count": n, "leds": leds}}


_map_upload_id = 0


async def _submit_map(sock, led_count: int) -> None:
    """Submit the fixture map, ALWAYS chunked like the web client (client.ts sendChunked)
    and map_upload — a large 256-LED map (~4.6 KB encoded) is never sent as one oversized
    TLS record, which the heapless-netstack player can't buffer. Small maps still go as a
    single window. HITL_CHUNK_BYTES sizes the windows (1024 for the netstack variant)."""
    global _map_upload_id
    from map_upload_core import window_plan
    from server import proto_wire

    flat = _linear_map(led_count)
    frame = proto_wire.encode_client(flat)
    windows = window_plan(len(frame))
    if len(windows) <= 1:
        await _rpc(sock, flat, "result_ready")
        return
    _map_upload_id += 1
    uid = _map_upload_id
    for seq, off, end, last in windows:
        chunk = {
            "type": "upload_chunk",
            "upload_id": uid,
            "seq": seq,
            "last": last,
            "kind": "MAP",
            "payload": base64.b64encode(frame[off:end]).decode("ascii"),
        }
        await _rpc(sock, chunk, "result_ready" if last else "chunk_ack")


def _golden_path(args) -> str | None:
    return args.golden or default_golden(args.soc, args.jit)


# The C6 decides on its cache lock (cachelock.h) up to ~4 s after an effect is loaded, and
# until then it draws single, much slower frames. The first reading comes after --settle-ms.
LOCK_DECIDED_S = 5.0


async def measure_program(
    sock,
    label: str,
    fxb: bytes,
    led_count: int,
    settle_ms: int,
    debug: bool = False,
    groups: tuple[dict, Any] | None = None,
    off: Callable[[dict[str, Any]], str | None] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Load a map + strip length, submit a compiled program, enable FULL perf,
    settle, drain a PerfReport, and return (bundle sample or None if no usable
    window, raw report). The per-program `led_count` (from the benchmark's
    Intended-LED-count header) drives the per-LED / transmit sweep the same way
    the browser calibration does — the shade loop runs once per mapped LED, so the
    fit can only separate fixed overhead from per-LED cost if the count varies.

    `off(sample)` says how far a sample is off its golden, None if it is within: see
    second_reading."""
    if led_count > 0:
        # Submit a fixture map of led_count LEDs (the shade loop's iteration
        # domain), then persist the matching strip length (the show path). Chunked so
        # a big map never becomes one oversized TLS record (see _submit_map).
        await _submit_map(sock, led_count)
        await _rpc(sock, {"type": "set_led_count", "led_count": led_count}, "led_count_state")
    if groups is not None:
        # LED groups (fx_bench --groups): groups + this effect's module before the effect.
        await _submit_groups_and_module(sock, groups[0], groups[1])
    # submit_effect validates + persists the .fxb and replies result_ready; wait
    # for it so the effect is actually loaded before we start timing it.
    await _rpc(
        sock,
        {
            "type": "submit_effect",
            "effect_id": f"__bench_{label}",
            # proto_wire encodes via protobuf json_format, which expects a `bytes`
            # field as a base64 string (not raw bytes).
            "fxb": base64.b64encode(fxb).decode("ascii"),
            "activate": True,
        },
        "result_ready",
    )
    loaded = time.monotonic()
    # FULL perf, POLL-ONLY (interval_ms=0): with no periodic push draining the
    # tick ring, get_perf_report returns a settled window with the rolling means
    # populated (a single tick is noisy — a stray WiFi IRQ skews one frame). The
    # set_perf reply is an immediate perf_report; then settle and drain the window.
    await _rpc(sock, {"type": "set_perf", "mode": "FULL", "interval_ms": 0}, "perf_report")
    await asyncio.sleep(settle_ms / 1000.0)
    report = await _rpc(sock, {"type": "get_perf_report"}, "perf_report")
    if debug:
        keys = ("frameCyclesMean", "updateCyclesMean", "showCyclesMean", "cpuHz")
        summ = {k: report.get(k) for k in keys}
        summ["ticks"] = len(report.get("ticks") or [])
        summ["last_tick"] = (report.get("ticks") or [{}])[-1]
        _log(f"  [debug] report: {summ}")
    # Fall back to the requested count if the report omits it (proto3 drops zeros).
    sample = sample_from(label, fxb, led_count, report)
    if off is None:
        return sample, report

    async def read_again() -> dict[str, Any] | None:
        await asyncio.sleep(max(0.0, loaded + LOCK_DECIDED_S - time.monotonic()))
        again = await _rpc(sock, {"type": "get_perf_report"}, "perf_report")
        return sample_from(label, fxb, led_count, again)

    return await second_reading(sample, off, read_again, _log), report


class WsUnavailable(RuntimeError):
    """The player socket did not come up within the settle window."""


# A run only ever escalates to a full cold re-bring-up (re-flash + re-provision +
# re-forward) this many times before it gives up and records an aborted run —
# bounded so a board that reboots on EVERY heavy program can't loop forever
# re-flashing. Each escalation is ~1–2 min, so a couple is plenty of slack.
_MAX_REPROVISIONS = 2


class RunHealth:
    """First-class record of a sweep's reliability (FUG-137). A heavy calibration
    program under FULL perf can watchdog-reboot the DUT mid-sweep; recovering from
    that used to be a quiet "recovered from N drops" log, which let a flaky red — or
    a real regression hiding behind one — pass unnoticed. This tallies the drops,
    the reconnect/re-provision recoveries, whether the DUT's IP moved (DHCP re-lease
    after a reboot), and whether the run ultimately aborted incomplete, so the
    bundle carries an inspectable health block and the run can fail loudly."""

    def __init__(self) -> None:
        self.drops = 0
        self.reconnect_failures = 0
        self.reprovisions = 0
        self.ip_changes = 0
        self.reboot_programs: list[str] = []
        self.aborted = False

    def record_drop(self, label: str) -> None:
        self.drops += 1
        if label not in self.reboot_programs:
            self.reboot_programs.append(label)

    def to_dict(self) -> dict[str, Any]:
        return {
            "drops": self.drops,
            "reconnectFailures": self.reconnect_failures,
            "reprovisions": self.reprovisions,
            "ipChanges": self.ip_changes,
            "rebootPrograms": list(self.reboot_programs),
            "aborted": self.aborted,
        }


class DutLink:
    """How `_measure` (re)opens the player WebSocket — and, crucially, how it
    RECOVERS the connection after a mid-sweep reboot. The base link is the trivial
    fixed-URL case (`--device-ws`, or any externally-managed socket): it can retry
    the same URL but can't re-resolve the DUT, since the address is not ours to
    move."""

    def __init__(self, ws_url: str, args: Any) -> None:
        self._ws_url = ws_url
        self.args = args

    @property
    def ws_url(self) -> str:
        return self._ws_url

    async def open(self, settle_s: float):
        """Open the socket, retrying within `settle_s` (a rebooted board settles)."""
        return await _open_ws(self._ws_url, self.args, time.monotonic() + settle_s)

    async def recover(self) -> bool:
        """Re-resolve the DUT and rebuild any tunnel after a reboot stranded the
        socket; return True if the DUT's address changed. The fixed-URL link can't:
        the URL is user-managed, so recovery is limited to plain reconnects."""
        return False

    def close(self) -> None:  # nothing to tear down for a fixed URL
        pass


class RigLink(DutLink):
    """The rig-tunnelled link: the DUT lives on the rig's WiFi LAN, reached through
    a `hitl forward` tunnel to a specific DUT IP. A watchdog reboot can hand the DUT
    a fresh DHCP lease, stranding that tunnel on a dead IP (the InvalidMessage /
    unable_to_connect reconnect loop this hardens). `recover()` does a full cold
    re-bring-up — erase-fs re-flash → ImprovBLE re-provision → fresh redirect →
    rebuilt forward — which both re-resolves the (possibly new) IP AND clears a
    persisted, crash-looping effect that auto-resume would keep rebooting on."""

    def __init__(self, res: Any, ssid: str, password: str, args: Any) -> None:
        super().__init__("", args)
        self.res = res
        self.ssid = ssid
        self.password = password
        self._fwd = None  # the active `res.forward(...)` context manager, driven by hand
        self._host: str | None = None

    def _teardown_forward(self) -> None:
        if self._fwd is not None:
            try:
                self._fwd.__exit__(None, None, None)
            except Exception:  # noqa: BLE001 — best-effort tunnel teardown
                pass
            self._fwd = None

    def _flash(self) -> None:
        from provision import check_flash

        args, res = self.args, self.res
        _log(f"[flash] {os.path.basename(args.bundle)} → {res.host}")
        # Into the reservation's own scratch dir, never a fixed /tmp/<basename>: an
        # earlier copy (this reservation's, or a neighbour's on a shared host) leaves
        # that path present and read-only, so scp'ing over it failed "dest open …
        # Permission denied" and every cold recovery re-bring-up died — the mid-sweep
        # "board unreachable — bundle incomplete" flake. put() replaces its own copies.
        remote = res.put(args.bundle)
        # --erase-fs boots the DUT into a clean first-provision state (empty NVS, no
        # auto-join short-circuit, no persisted effect) — the reliably-provisionable
        # path, and the one that breaks a crash-looping persisted effect on recover.
        check_flash(
            res.ssh(
                f"hitl-flash {remote} --erase-fs "
                f"--monitor --monitor-seconds {args.monitor_seconds:g}",
                capture=True,
                timeout=args.monitor_seconds + 120,
            )
        )

    def bring_up(self, flash: bool) -> bool:
        """(Re)provision the DUT over ImprovBLE and (re)build the forward tunnel to
        its player socket. `flash` erase-fs-reflashes first (the cold path). Returns
        True if the DUT's IP changed from the previous bring-up."""
        from provision import dut_target, provision_dut

        if flash:
            self._flash()
        redirect = provision_dut(
            self.res, self.ssid, self.password, self.args.improv_timeout, self.args.improv_attempts
        )
        host, port = dut_target(redirect, self.args.ws_scheme)
        moved = self._host is not None and host != self._host
        self._teardown_forward()
        self._fwd = self.res.forward(host, port)
        local_port = self._fwd.__enter__()
        self._host = host
        self._ws_url = f"{self.args.ws_scheme}://localhost:{local_port}/ws"
        if moved:
            _log(f"[recover] DUT IP moved to {host}; rebuilt tunnel → {self._ws_url}")
        return moved

    async def recover(self) -> bool:
        # bring_up is blocking (ssh/scp subprocesses); keep the event loop free. A
        # cold re-bring-up erase-fs-reflashes only when we have a bundle to flash;
        # under --no-bundle the best we can do is reset+re-provision what's there.
        return await asyncio.to_thread(self.bring_up, bool(self.args.bundle))

    def close(self) -> None:
        self._teardown_forward()


async def _reconnect(link: DutLink, health: RunHealth, label: str):
    """Bring the socket back after a mid-sweep drop. First a plain reconnect to the
    same URL — a quick watchdog reboot usually keeps the DUT's IP, so this is the
    common, cheap path. If it keeps failing, the tunnel is likely stranded on a
    moved IP (or a persisted effect is crash-looping the board): escalate, bounded,
    to a full re-resolve (`link.recover()`) and reconnect. Returns a live socket, or
    None if the board never came back."""
    try:
        return await link.open(hitl_ws.RECONNECT_SETTLE)
    except WsUnavailable:
        health.reconnect_failures += 1
        _log(f"  [ws] plain reconnect failed after {label}; re-resolving the DUT…")
    if health.reprovisions >= _MAX_REPROVISIONS:
        _log(f"  [recover] re-resolve budget ({_MAX_REPROVISIONS}) spent; giving up")
        return None
    try:
        moved = await link.recover()
    except Exception as e:  # noqa: BLE001 — recovery is best-effort; a failure aborts
        _log(f"  [recover] re-bring-up failed ({type(e).__name__}: {e}); giving up")
        return None
    health.reprovisions += 1
    if moved:
        health.ip_changes += 1
    try:
        return await link.open(hitl_ws.RECONNECT_SETTLE)
    except WsUnavailable:
        _log(f"  [recover] socket still down after re-bring-up ({label}); giving up")
        return None


async def _open_ws(ws_url: str, args, settle_deadline: float):
    """Open the player socket + say hello, retrying until settle_deadline. A
    freshly-provisioned (or just-rebooted) board is still settling its servers
    (soft-AP teardown, wss cert re-sign, listener rebind on GOT_IP)."""
    import websockets

    ssl_ctx = None
    if ws_url.startswith("wss:"):
        ssl_ctx = ssl.create_default_context()
        if not args.ws_verify:  # the device presents a self-signed cert (default)
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE
    while True:
        try:
            sock = await websockets.connect(
                ws_url, max_size=2**22, ssl=ssl_ctx, open_timeout=hitl_ws.OPEN_TIMEOUT
            )
            welcome = await _rpc(
                sock, {"type": "hello", "client": "fx_bench", "app_version": "1"}, "welcome"
            )
            # Pin the JIT state for this run BEFORE any submit_effect (it takes
            # effect on the next load). Fire-and-forget; re-sent on every reconnect
            # (a heavy program under FULL perf can reboot the DUT mid-sweep) so the
            # pin never silently reverts to the firmware default. The shipped
            # firmware defaults the JIT ON, so the interpreter lane MUST send this.
            from server import proto_wire

            await sock.send(
                proto_wire.encode_client({"type": "set_jit", "enabled": bool(args.jit)})
            )
            _log(f"[jit] pinned {'ON' if args.jit else 'OFF'} for this run")
            # FUG-82 framerate autoscaler: pin the golden's historical 30-fps cadence
            # — a fixed cadence keeps the numbers comparable with the golden and
            # across firmware. Current firmware never parks a slow effect (the
            # sweep's heavy programs, up to ~130 ms/frame, just lag below the pin and
            # are still measured) and ignores no_abort; it is sent only for pre-lag
            # firmware, which would otherwise park those programs instead of holding
            # the rung. Runtime-only, so it is re-sent on every reconnect like the JIT
            # pin. Older firmware lacks the "fps" feature and runs a fixed ~30 fps.
            if "fps" in (welcome.get("features") or []):
                st = await _rpc(
                    sock, {"type": "set_fps", "target_fps": 30, "no_abort": True}, "fps_state"
                )
                _log(f"[fps] pinned {st.get('currentFps')} fps")
            # Emit the chip (SoC) for this run symmetrically with the JIT pin so the
            # ingest can attribute the chip per measurement block, the same way it
            # attributes the build. Legacy logs without this line default to esp32c6.
            _log(f"[chip] {args.soc}")
            return sock
        except (OSError, TimeoutError, websockets.exceptions.WebSocketException) as e:
            if time.monotonic() >= settle_deadline:
                raise WsUnavailable(f"ws never came up at {ws_url}: {type(e).__name__}: {e}")
            _log(f"[ws] not up yet ({type(e).__name__}); retrying…")
            await asyncio.sleep(1.5)


async def _measure(
    link: DutLink, fit_src, held_src, args
) -> tuple[list, list, int, dict[str, Any]]:
    """Drive the calibration programs over the player WebSocket; return
    (fit_samples, held_samples, cpu_hz, run_health). Resilient to the DUT dropping
    the socket mid-sweep (a heavy program under FULL perf can trip the watchdog and
    reboot): each program is retried on a recovered connection a bounded number of
    times — a plain reconnect first, escalating to a full re-resolve/re-provision if
    the DUT's IP moved — and a persistently-failing program is skipped rather than
    sinking the whole run. Every drop/recovery is tallied into `run_health` so a
    flaky run is a visible signal, not a silently short bundle (FUG-137)."""
    import websockets

    health = RunHealth()
    _log(f"[ws] connecting {link.ws_url}")
    try:
        # 60s: a cold --erase-fs flash + LAN-cert reissue can be slow to bring
        # up the socket. Slack only — a warm DUT answers on the first attempt.
        sock = await link.open(hitl_ws.CONNECT_SETTLE)
    except WsUnavailable as e:
        raise SystemExit(str(e))  # nothing measured yet — a hard failure

    # Measure the lightest programs first (empty / sweeps / single-op) so the fit's
    # fixed-overhead + per-LED anchors land even if a heavy program later wedges
    # the board.
    grp = getattr(args, "groups", None)
    groups_doc = None
    if grp:
        with open(grp) as f:
            groups_doc = json.load(f)

    # An effect off its golden is read a second time (measure_program): only where the golden
    # is checked at the end.
    off = None
    golden_path = None if grp or args.emit_golden or args.no_golden_check else _golden_path(args)
    if golden_path:
        with open(golden_path) as f:
            golden = json.load(f)
        off = partial(off_golden, golden=golden, margin=args.margin, floor_cycles=args.floor_cycles)

    def order(src: str) -> int:
        return len(compile_fx(args.fx_compile, src, optimize=bool(grp)))

    cpu_hz = 0
    fit_samples: list[dict[str, Any]] = []
    held_samples: list[dict[str, Any]] = []
    for kind, srcs, dest in (
        ("fit", sorted(fit_src, key=order), fit_samples),
        ("heldout", held_src, held_samples),
    ):
        if health.aborted:
            break
        for src in srcs:
            label = os.path.basename(src).removesuffix(".heldout.fx").removesuffix(".fx")
            # The groups mode measures what the app ships: optimized (memo on).
            fxb = compile_fx(args.fx_compile, src, optimize=bool(grp))
            leds = intended_led_count(src)
            gctx = None
            if groups_doc is not None:
                gctx = (
                    groups_doc,
                    lambda gh, src=src, leds=leds: compile_group_module(
                        args.fx_compile, src, grp, leds, gh
                    ),
                )
            _log(f"measuring [{kind}] {label} ({len(fxb)} B) @ {leds or '?'} LEDs…")
            for attempt in range(1, 4):
                try:
                    sample, report = await measure_program(
                        sock, label, fxb, leds, args.settle_ms, args.debug, gctx, off
                    )
                    cpu_hz = cpu_hz or cpu_hz_of(report)
                    if sample is None:
                        _log(f"  skipped {label}: no perf window")
                    else:
                        _log(
                            f"  {label}: frame={sample['measuredFrameCycles']} "
                            f"show={sample['measuredShowCycles']} @ {sample['ledCount']} LEDs"
                        )
                        dest.append(sample)
                    break
                except (
                    websockets.exceptions.WebSocketException,  # incl. InvalidMessage on a stale IP
                    OSError,
                    TimeoutError,
                    asyncio.IncompleteReadError,
                ) as e:
                    health.record_drop(label)
                    _log(f"  [ws] dropped during {label} ({type(e).__name__}); reconnecting…")
                    try:
                        await sock.close()
                    except OSError:
                        pass
                    recovered = await _reconnect(link, health, label)
                    if recovered is None:
                        # Board isn't coming back (IP moved past recovery, or a
                        # program is crash-looping via auto-resume). Keep what we
                        # measured, but mark the run aborted — an incomplete bundle
                        # is a loud failure, not a silent pass.
                        _log(f"  [ws] board unreachable after {label}; stopping with what we have")
                        health.aborted = True
                        break
                    sock = recovered
                    if attempt == 3:
                        _log(f"  giving up on {label} after {attempt} drops")
            if health.aborted:
                break
    if not health.aborted:
        try:
            from server import proto_wire

            await sock.send(
                proto_wire.encode_client({"type": "set_perf", "mode": "OFF", "interval_ms": 0})
            )
            await sock.close()
        except (OSError, websockets.exceptions.WebSocketException):
            pass
    if health.drops:
        _log(
            f"[health] {health.drops} mid-sweep drop(s), {health.reprovisions} re-provision(s), "
            f"{health.ip_changes} IP change(s) during {', '.join(health.reboot_programs)}"
            + ("; run ABORTED incomplete" if health.aborted else "; recovered")
        )
    return fit_samples, held_samples, cpu_hz, health.to_dict()


def run_on_hardware(args) -> dict[str, Any]:
    """Reserve a rig, (optionally) flash + ImprovBLE-provision the DUT, tunnel to
    its player socket through the rig, and drive the calibration sweep on the real
    board. Mirrors the proven hitl_e2e path so the FX benchmark reaches the board
    the same way — the DUT lives on the rig's WiFi LAN, not this host's network."""
    from hitl_client import Reservation

    fit_src, held_src = discover_benchmarks(args.benchmarks_dir)
    if not fit_src:
        raise SystemExit(f"no .fx benchmarks in {args.benchmarks_dir}")
    _log(f"benchmarks: {len(fit_src)} fit, {len(held_src)} held-out")

    def bundle_from(fit_samples, held_samples, cpu_hz, run_health) -> dict[str, Any]:
        return assemble_bundle(
            soc=args.soc,
            cpu_hz=cpu_hz or 160_000_000,
            fit=fit_samples,
            heldout=held_samples,
            device_key=args.device_key,
            device_label=args.device_label,
            firmware_build=args.firmware_build,
            timestamp=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            run_health=run_health,
        )

    # An explicit --device-ws that's reachable from here skips the rig entirely.
    if args.device_ws:
        link = DutLink(args.device_ws, args)
        return bundle_from(*asyncio.run(_measure(link, fit_src, held_src, args)))

    res = Reservation(server=args.server, owner=args.owner)
    res.acquire()
    bundle: dict[str, Any] | None = None
    try:
        # WiFi: default to the rig's own provisioning AP so no external net is
        # needed (the daemon serves the creds); explicit --wifi-ssid overrides.
        ssid, password = args.wifi_ssid, args.wifi_pass
        if not ssid:
            creds = res.wifi()
            if creds:
                ssid, password = creds
                _log(f"[improv] provisioning onto the rig AP {ssid!r}")
        if not ssid:
            raise SystemExit("no WiFi: rig serves no AP; pass --wifi-ssid or --device-ws")

        # The RigLink owns the flash → ImprovBLE-provision → tunnel bring-up (the
        # rig shares the DUT's LAN; this host only reaches the rig), and knows how
        # to re-run it to recover the socket if a mid-sweep reboot moves the DUT.
        link = RigLink(res, ssid, password, args)
        link.bring_up(flash=bool(args.bundle))
        try:
            bundle = bundle_from(*asyncio.run(_measure(link, fit_src, held_src, args)))
        finally:
            link.close()
    finally:
        res.release()  # fetches the DUT serial log
        serial = "\n".join(res.serial_logs.values())
        _log(lock_summary_line(lock_summary(serial)))
    if args.groups:
        samples = list(bundle["fit"]) + list(bundle["heldout"])
        locks = None
        if not bundle["runHealth"].get("drops"):  # a reconnect loads a program again
            locks = lock_by_program(serial, [int(x["measuredFrameCycles"]) for x in samples])
        if locks is None:
            _log("[groups] cache-lock lines do not match the programs: frames compared as measured")
        for sample, lock in zip(samples, locks or []):
            _log(f"[groups] {sample['label']}: {sample['measuredFrameCycles']} cycles, lock {lock}")
            sample.update(
                lockKept=lock["kept"],
                lockedFrameCycles=lock["locked"],
                unlockedFrameCycles=lock["unlocked"],
            )
    return bundle


def run_replay(args) -> dict[str, Any]:
    """Rebuild a bundle from a recorded session JSON (no hardware): a list of
    {label, fxb_hex, kind, report} entries. Exercises the same pure mapping."""
    with open(args.replay) as f:
        session = json.load(f)
    fit, held = [], []
    cpu_hz = 0
    for entry in session.get("programs", []):
        fxb = bytes.fromhex(entry["fxb_hex"])
        report = entry["report"]
        cpu_hz = cpu_hz or cpu_hz_of(report)
        sample = sample_from(entry["label"], fxb, int(entry.get("led_count", 0)), report)
        if sample is None:
            continue
        (held if entry.get("kind") == "heldout" else fit).append(sample)
    return assemble_bundle(
        soc=session.get("soc", "esp32c6"),
        cpu_hz=cpu_hz or 160_000_000,
        fit=fit,
        heldout=held,
        device_key=session.get("device_key"),
        device_label=session.get("device_label"),
        firmware_build=session.get("firmware_build"),
        timestamp=session.get("timestamp"),
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="HITL FX benchmark harness (FUG-11)")
    ap.add_argument(
        "--out",
        default=None,
        help="write the device-measurement bundle JSON here (default: the test "
        "sandbox — $TEST_UNDECLARED_OUTPUTS_DIR or a tempdir)",
    )
    ap.add_argument("--replay", help="rebuild from a recorded session JSON (no hardware)")
    ap.add_argument(
        "--benchmarks-dir",
        default=None,
        help="directory of .fx programs (*.heldout.fx = validation); "
        "defaults to the bundled calibration set in runfiles (with --groups: the "
        "groups JSON's directory)",
    )
    ap.add_argument(
        "--fx-compile",
        default=default_fx_compile(),
        help="fx_compile CLI path; defaults to the one bundled in runfiles",
    )
    ap.add_argument(
        "--device-ws",
        help="connect straight to a reachable player WebSocket (skip reserve/flash/provision)",
    )
    ap.add_argument("--server", help="pin a specific rig (else pool discovery)")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"), help="reservation owner id")
    ap.add_argument(
        "--bundle",
        default=default_flashbundle(),
        help="firmware flash-bundle tar to flash first (default: the one in runfiles); "
        "pass --no-bundle to measure whatever is already flashed",
    )
    ap.add_argument(
        "--no-bundle",
        dest="bundle",
        action="store_const",
        const=None,
        help="don't flash; measure the firmware already on the board",
    )
    ap.add_argument(
        "--wifi-ssid",
        default=os.environ.get("HITL_WIFI_SSID"),
        help="WiFi SSID to provision the DUT onto (default: the rig's own AP)",
    )
    ap.add_argument(
        "--wifi-pass", default=os.environ.get("HITL_WIFI_PASS", ""), help="WiFi password"
    )
    ap.add_argument("--improv-timeout", type=float, default=75.0, help="seconds to await the join")
    ap.add_argument(
        "--improv-attempts",
        type=int,
        default=4,
        help="ImprovBLE provisioning attempts (WiFi join is flaky on the single-core C6)",
    )
    ap.add_argument(
        "--ws-scheme",
        choices=["ws", "wss"],
        default="ws",
        help="tunnel to the DUT's plain ws:81 (default) or TLS wss:443 player socket",
    )
    ap.add_argument("--monitor-seconds", type=float, default=8.0, help="serial capture after flash")
    ap.add_argument("--soc", default="esp32c6")
    ap.add_argument("--device-key", help="stable device identity (MAC/id) for a per-device profile")
    ap.add_argument("--device-label", help="human label for the device")
    ap.add_argument("--firmware-build", help="firmware build id")
    ap.add_argument("--settle-ms", type=int, default=1500)
    ap.add_argument(
        "--ws-verify",
        action="store_true",
        help="verify the device's TLS cert (default: accept the self-signed cert)",
    )
    ap.add_argument(
        "--golden",
        default=None,
        help="golden reference JSON for the pass/fail margin check "
        "(default: the committed goldens/fx_bench.<soc>.json in runfiles)",
    )
    ap.add_argument(
        "--margin",
        type=float,
        default=None,
        help="override the golden's default per-effect frame-cycle margin "
        "(per-label margins in the golden still win)",
    )
    ap.add_argument(
        "--floor-cycles",
        type=int,
        default=None,
        help="override the golden's absolute frame-cycle floor: an effect within "
        "this many cycles of its golden passes regardless of the percentage margin "
        f"(default: the golden's fxBenchMargins.floorCycles, else {DEFAULT_FLOOR_CYCLES})",
    )
    ap.add_argument(
        "--no-golden-check",
        action="store_true",
        help="just measure + write the bundle; skip the golden margin check",
    )
    ap.add_argument(
        "--emit-golden",
        default=None,
        help="write a golden reference (from this run) to PATH instead of checking",
    )
    ap.add_argument("--debug", action="store_true", help="log each raw PerfReport summary")
    ap.add_argument(
        "--groups",
        default=None,
        help="LED groups mode (docs/design/led-groups.md §10.7): the fixture's groups JSON. "
        "Each program is compiled optimized, the groups are stored after its map and its "
        "group module sent before it; the run is judged by the groups acceptance "
        "(led_groups_core.groups_acceptance), not the calibration golden",
    )
    ap.add_argument(
        "--fail-on-reboot",
        action="store_true",
        help="strict gate: fail the run if the DUT dropped the socket mid-sweep at "
        "all, even if recovered (an aborted/incomplete run always fails regardless)",
    )
    ap.add_argument(
        "--jit",
        action="store_true",
        help="pin the on-device JIT ON for this run (set_jit) and check the "
        "device-bench-<soc>-jit.json golden; default pins it OFF and checks the "
        "interpreter golden. The shipped firmware runs the JIT by default, so this "
        "flag is what separates the two enforced golden sets.",
    )
    args = ap.parse_args()
    if not args.benchmarks_dir:
        args.benchmarks_dir = (
            os.path.dirname(os.path.abspath(args.groups))
            if args.groups
            else default_benchmarks_dir()
        )

    if args.replay:
        bundle = run_replay(args)
    else:
        if not args.benchmarks_dir:
            ap.error("no --benchmarks-dir (and none in runfiles); pass one or use --replay")
        bundle = run_on_hardware(args)

    out = resolve_out(args.out)
    with open(out, "w") as f:
        json.dump(bundle, f, indent=2)
    _log(f"wrote {out}: {len(bundle['fit'])} fit, {len(bundle['heldout'])} held-out samples")

    # First-class run-health gate (FUG-137): a run that went unreachable mid-sweep
    # (incomplete bundle) always fails loudly here — BEFORE emitting a golden or
    # skipping the margin check — so a flaky sweep can't quietly pass as a clean
    # run. --fail-on-reboot additionally fails a recovered-but-rebooted run.
    reason = run_health_failure(bundle.get("runHealth"), args.fail_on_reboot)
    if reason:
        raise SystemExit(f"FAIL: unstable HITL run — {reason}")

    # LED groups mode: its own acceptance (G1 memo, G2 lane path), no calibration golden.
    if args.groups:
        from led_groups_core import acceptance_lines, groups_acceptance

        acc = groups_acceptance(list(bundle["fit"]) + list(bundle["heldout"]))
        for line in acceptance_lines(acc):
            _log(line)
        if not acc["ok"]:
            raise SystemExit("FAIL: LED groups bench over its thresholds")
        return

    # Regenerate the golden from this run instead of checking against it.
    if args.emit_golden:
        golden = bundle_to_golden(
            bundle,
            default_margin=_GOLDEN_DEFAULT_MARGIN,
            per_label_margin=_GOLDEN_PER_LABEL_MARGIN,
            floor_cycles=_GOLDEN_FLOOR_CYCLES,
        )
        with open(args.emit_golden, "w") as f:
            json.dump(golden, f, indent=2)
            f.write("\n")
        _log(
            f"wrote golden {args.emit_golden}: "
            f"{len(golden.get('fit') or [])} fit + {len(golden.get('heldout') or [])} held-out samples"
        )
        return

    # Pass/fail check: a profiling run on known hardware must match the golden
    # per-effect frame cycles within margin (else the FX VM / firmware perf, or
    # the run itself, regressed).
    if args.no_golden_check:
        return
    golden_path = _golden_path(args)
    if not golden_path:
        _log(
            f"[golden] no {'JIT ' if args.jit else ''}golden for soc={args.soc!r}; "
            "skipping the margin check"
        )
        return
    with open(golden_path) as f:
        golden = json.load(f)
    result = compare_to_golden(bundle, golden, args.margin, args.floor_cycles)
    for line in golden_report_lines(golden_path, result):
        _log(line)
    if not result["ok"]:
        raise SystemExit(
            f"FAIL: {len(result['offenders'])} effect(s) off-margin, "
            f"{len(result['missing'])} missing vs golden"
        )


if __name__ == "__main__":
    main()
