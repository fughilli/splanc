"""BLE upload throughput on a REAL phone: how long a map and an effect take to reach a
REAL C6 over Bluetooth from the app, with a throughput floor.

  1. Reserve an `android-phone` unit (amd-rig's c6-a + Samsung, or a hitl-rig-mac-2
     Motorola + its C6), ship the phone harness + web app + the netstack flash bundle,
     flash the C6 and (unless --no-wifi) wire-provision it onto the rig's AP, so the
     upload runs with Wi-Fi up, as on a lamp in a home (BLE and Wi-Fi share the radio).
  2. On the phone (android_ble_perf_phone.py over ssh): open the app's `?blebench`
     page, tap start, pick the DUT in the OS chooser. The page connects over the app's
     own BLE transport and times get_clock round trips, map uploads (--maps LED counts),
     and the effect: compiled on the phone, then sent three times.
  3. Assert each map / effect upload's throughput floor and that control round trips
     (get_clock probes alongside the map uploads) stayed answered. Results (plus the
     DUT's own `[ble] link` / `[upload]` lines: interval, MTU, DLE, PHY, device time)
     are printed and saved to $TEST_UNDECLARED_OUTPUTS_DIR/ble_perf.json.

The DUT serial console is captured by the reservation for the whole run and saved with
the test outputs; its tail is printed on a FAIL.

    bazel run //pi/hitl/phone:android_ble_perf -- --unit android-qr
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import sys
import tempfile

import android_journeys as aj

# The effect the page compiles and sends: a library example (value noise, two colours,
# lattice state), a typical user effect. $HITL_BLEBENCH_FX overrides it.
EFFECT_RUNFILE = "_main/agent/skill/examples/noise_field.fx"


def effect_source() -> str:
    path = os.environ.get("HITL_BLEBENCH_FX") or aj._runfile(EFFECT_RUNFILE)
    if not path:
        raise SystemExit(f"benchmark effect not found ({EFFECT_RUNFILE} data dep)")
    with open(path) as f:
        return f.read()


# Floors. Maps: kB/s of encoded upload frame per wall-clock second (before the fix ~1.2;
# after, 14-17 on the slowest bench phone, a BT 4.2 one with no DLE or 2M PHY). An
# effect is a few hundred bytes to a few KB, so its time is round trips, not bandwidth:
# the floor is a wall-clock ceiling. Headroom for a busy bench; --min-map-kbps /
# --max-effect-ms override.
MIN_MAP_KBPS = 8.0
MAX_EFFECT_MS = 1500
# A control round trip during an upload slower than this means uploads starve control.
MAX_PROBE_MS = 1500


def _log(msg: str) -> None:
    print(msg, flush=True)


def phone_bench(
    res, sess: aj.Session, fixture: str, maps: str, port: int, timeout: float
) -> tuple[dict, str]:
    """Run the page; returns (the page's result state, '' or why it failed)."""
    with tempfile.NamedTemporaryFile("w", suffix=".fx", delete=False) as f:
        f.write(effect_source())
    try:
        remote_fx = res.put(f.name, "blebench-effect.fx")
    finally:
        os.unlink(f.name)
    env = (
        f"PYTHONPATH={sess.phone_dir} HITL_WEB_DIST={sess.root}/web/dist "
        f"HITL_ANDROID_BROWSER={shlex.quote(aj.DEFAULT_BROWSER)} "
    )
    pin = os.environ.get("HITL_ANDROID_PIN", "") or aj._dotenv_value("HITL_ANDROID_PIN")
    if pin:
        env += f"HITL_ANDROID_PIN={shlex.quote(pin)} "
    cmd = (
        f"cd {sess.phone_dir} && {env}python3 android_ble_perf_phone.py --fixture {shlex.quote(fixture)} "
        f"--effect {remote_fx} --maps {shlex.quote(maps)} --port {port} "
        f"--pidfile {sess.root}/blebench-http.pid --timeout {timeout:g} --shot {sess.root}/blebench.png"
    )
    proc = res.ssh(cmd, capture=True, timeout=timeout + 240)
    out = (proc.stdout or "") + (proc.stderr or "")
    st: dict = {}
    why = ""
    for line in out.splitlines():
        if line.startswith("[blebench] RESULT "):
            try:
                st = json.loads(line[len("[blebench] RESULT ") :]) or {}
            except ValueError:
                pass
            continue
        _log(f"[phone] {line}")
        if line.startswith("[blebench] FAIL "):
            why = line[len("[blebench] FAIL ") :]
    if not why and (proc.returncode != 0 or "[blebench] OK" not in out):
        why = f"phone step exit {proc.returncode}"
    return st, why


def device_lines(serial: str) -> list[str]:
    """The DUT's link + upload telemetry lines (`[ble] link ...`, `[upload] ... done`)."""
    keep = re.compile(r"\[ble\] link |\[upload\] kind \d+ id \d+ (done|FAILED)")
    return [ln.strip() for ln in serial.splitlines() if keep.search(ln)]


def check(st: dict, min_map: float, max_effect_ms: int, max_probe_ms: int) -> list[str]:
    """The floors (pure; unit-tested). Returns the failures."""
    fails = []
    results = st.get("results") or []
    if not any(r["name"].startswith("map") for r in results):
        fails.append("no map upload result")
    if not any(r["name"].startswith("effect") for r in results):
        fails.append("no effect upload result")
    for r in results:
        if r["name"].startswith("map") and r["kBps"] < min_map:
            fails.append(
                f"{r['name']}: {r['bytes']} B in {r['ms']} ms = {r['kBps']} kB/s < floor {min_map}"
            )
        if r["name"].startswith("effect") and r["ms"] > max_effect_ms:
            fails.append(f"{r['name']}: {r['bytes']} B took {r['ms']} ms > {max_effect_ms} ms")
        probes = r.get("probeMs") or []
        bad = [p for p in probes if p < 0 or p > max_probe_ms]
        if bad:
            fails.append(
                f"{r['name']}: control round trips during the upload {bad} (limit {max_probe_ms} ms)"
            )
    return fails


def summary(st: dict) -> list[str]:
    out = [f"firmware {st.get('firmware', '?')}, welcome in {st.get('welcomeMs')} ms"]
    rtt = st.get("rttMs") or []
    if rtt:
        out.append(f"idle get_clock round trip: median {sorted(rtt)[len(rtt) // 2]} ms ({rtt})")
    if st.get("compileMs") is not None:
        out.append(f"effect compile on the phone (warm): {st['compileMs']} ms")
    for r in st.get("results") or []:
        line = f"{r['name']:>9}: {r['bytes']:>7} B {r['ms']:>7} ms {r['kBps']:>7} kB/s ({r['writes']} GATT writes)"
        if r.get("probeMs"):
            p = r["probeMs"]
            line += f"; control rtt during upload max {max(p)} ms over {len(p)} probes"
        out.append(line)
    return out


def _web_with_compiler() -> None:
    """The page compiles the effect on the phone, with the wasm compiler the app loads
    from <root>/fx-compiler/ (staged there in a deploy, not in //web:dist): stage the
    dist plus //fx_compiler:fx_compiler_web into one tree and point the shipper at it."""
    web = os.environ.get("HITL_WEB_DIST_SRC") or aj._runfile("_main/web/dist")
    fxc = os.environ.get("HITL_FX_COMPILER_SRC") or aj._runfile("_main/fx_compiler/fx_compiler_web")
    if not web or not fxc or os.path.isdir(os.path.join(web, "fx-compiler")):
        return
    tree = os.path.join(tempfile.mkdtemp(prefix="blebench-web-"), "dist")
    shutil.copytree(web, tree)
    shutil.copytree(fxc, os.path.join(tree, "fx-compiler"))
    os.environ["HITL_WEB_DIST_SRC"] = tree


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--server", default="", help="pin one daemon (else any rig with a free android-phone unit)"
    )
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "android-ble-perf")
    ap.add_argument("--unit", default="", help="pin a unit by name (else any android-phone unit)")
    ap.add_argument("--wifi-ssid", default=aj.DEFAULT_SSID)
    ap.add_argument("--wifi-pass", default=aj.DEFAULT_PSK)
    ap.add_argument("--no-wifi", action="store_true", help="BLE only: don't put the C6 on Wi-Fi")
    ap.add_argument("--no-flash", action="store_true", help="keep the C6's firmware")
    ap.add_argument("--maps", default="512,2048", help="map sizes (LED counts) to upload")
    ap.add_argument("--min-map-kbps", type=float, default=MIN_MAP_KBPS)
    ap.add_argument("--max-effect-ms", type=int, default=MAX_EFFECT_MS)
    ap.add_argument("--max-probe-ms", type=int, default=MAX_PROBE_MS)
    ap.add_argument("--no-assert", action="store_true", help="measure only (the 'before' numbers)")
    ap.add_argument("--monitor-seconds", type=float, default=8.0)
    ap.add_argument("--prov-timeout", type=float, default=240.0)
    ap.add_argument("--bench-timeout", type=float, default=900.0)
    args = ap.parse_args()

    import phone_pool
    from hitl_client import _host_of

    kwargs = phone_pool.reservation_kwargs(
        phone_pool.ANDROID, dict(os.environ), server=args.server, unit=args.unit, owner=args.owner
    )
    _log(
        "[reserve] "
        + (f"{kwargs['device']!r}" if kwargs.get("device") else "an android-phone unit")
    )
    res, facts = phone_pool.acquire(
        phone_pool.ANDROID, kwargs, needs_wifi=not args.no_wifi, ssid=args.wifi_ssid
    )
    fails: list[str] = []
    st: dict = {}
    sess = aj.LINUX
    try:
        sess = aj.session_for(res, facts)
        _web_with_compiler()
        aj._ship(res, include_flash=not args.no_flash, sess=sess)
        boot = aj._flash(res, args.monitor_seconds, sess=sess) if not args.no_flash else ""
        fixture = aj.improv_name(boot)
        if not args.no_wifi:
            args.wifi_ssid, args.wifi_pass = phone_pool.resolve_wifi(
                _host_of(res.server or ""),
                facts,
                args.wifi_ssid,
                args.wifi_pass,
                phone_pool.read_session_psk(res),
                lane=phone_pool.ANDROID,
            )
            aj._provision(res, args.wifi_ssid, args.wifi_pass, args.prov_timeout, sess)
        if not fixture:
            raise SystemExit(
                "the DUT's advertised name is not in its boot log (needed for the chooser)"
            )
        _log(f"[bench] DUT advertises {fixture!r}")
        from android_kiosk_journey import app_port

        st, why = phone_bench(
            res, sess, fixture, args.maps, app_port(res, sess), args.bench_timeout
        )
        if why:
            fails.append(why)
    except SystemExit as e:
        fails = [str(e)]
    finally:
        res.release()  # fetches + saves the DUT serial log
    serial = "\n".join(str(v) for v in (getattr(res, "serial_logs", None) or {}).values())
    dev = device_lines(serial)
    st["device"] = dev
    st["unit"] = getattr(res, "unit", "") or args.unit
    if not fails and not args.no_assert:
        fails = check(st, args.min_map_kbps, args.max_effect_ms, args.max_probe_ms)
    for line in summary(st):
        _log(f"[bench] {line}")
    for line in dev:
        _log(f"[bench] dut: {line}")
    out_dir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
    if out_dir:
        with open(os.path.join(out_dir, "ble_perf.json"), "w") as f:
            json.dump(st, f, indent=1)
    if fails:
        for line in (res.serial_tail() or "").splitlines():
            _log(f"[dut] {line}")
        for f in fails:
            _log(f"[bench] FAIL {f}")
        return 1
    _log("[bench] PASS BLE upload throughput")
    return 0


if __name__ == "__main__":
    sys.exit(main())
