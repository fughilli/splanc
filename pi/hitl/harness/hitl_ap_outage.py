"""HITL: a fixture comes back on Wi-Fi by itself after its router was off for minutes.

Desk D-646: a home router power-cycled (out 15-45 min) and the fixture never rejoined
until it was unplugged. An AP that loses power sends no deauth, and nothing else used to
take the netstack's join out of "associated": the board never scanned again, and a router
that came back on another channel was never heard. This gate:

  1. flashes + wire-provisions the DUT and plays a light effect at the wire ceiling
     (plasmaHueFixed, ~77 fps: the most sensitive to a delayed frame);
  2. steady: a console window ([ft] cadence lines) as the device-view baseline;
  3. outage: `WIFI APOUT <s> [moved]` — the DUT drops every frame from the AP and
     transmits nothing for <s> seconds (simulated on the DUT; the rig's shared AP and the
     other DUTs are untouched), `moved` = the AP comes back on another channel — and
     captures the console through the outage and the recovery;
  4. requires (ap_outage_core.grade): the loss noticed within ~15 s, background sweeps for
     the whole outage (the auto policy's backoff, capped at 60 s, never giving up), a lease
     within 90 s of the AP's return, no reboot, and a new wss client served afterwards;
  5. and frame timing across the whole outage + rejoin no worse than steady
     (wifi_cadence_core: the device's [ft] view; plus back-to-back logic-analyzer
     captures of the wire where the DUT is tapped, --analyzer).

Every console capture is saved under --out (the DUT serial log) and printed on FAIL.

    bazel run //pi/hitl/harness:ap_outage -- --server http://hitl-rig-1:8087 \\
        --outage 240 --moved --out /tmp/ap_outage
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
from urllib.parse import urlparse

import ap_outage_core as core
import wifi_cadence_core as cad

# Analyzer captures are capped at 60 s by the broker; each also loses its first 2 s
# (wifi_cadence_core.WARMUP_US), so take 55 s ones back to back.
LA_CHUNK_S = 55.0


def _log(msg: str) -> None:
    print(msg, flush=True)


def _runfile(rel: str | None) -> str | None:
    if not rel:
        return None
    try:
        from python.runfiles import runfiles

        got = runfiles.Create().Rlocation(rel)
        return got if got and os.path.exists(got) else None
    except Exception:
        return None


def _window(res, unit, seconds: float, line: str | None, analyzer: bool) -> tuple[str, list[dict]]:
    """A console capture of LEAD_S + `seconds` (writing `line` LEAD_S in) and, with an
    analyzer, back-to-back wire captures over the same span."""
    from hitl_wifi_cadence import ARM_S, LEAD_S, _console_window, _la

    out: dict = {}
    las: list[dict] = []

    def console() -> None:
        out["log"] = _console_window(res, seconds, line)

    def captures() -> None:
        end = time.monotonic() + seconds + LEAD_S - ARM_S
        while True:
            left = end - time.monotonic()
            if left < 5.0:
                return
            try:
                las.append(_la(res.server, unit, int(min(LA_CHUNK_S, left) * 1000)))
            except Exception as e:  # noqa: BLE001 — a missing capture is reported, not fatal
                _log(f"  analyzer: {e!r}")
                return

    cth = threading.Thread(target=console, daemon=True)
    cth.start()
    th = None
    if analyzer and unit:
        time.sleep(ARM_S)
        th = threading.Thread(target=captures, daemon=True)
        th.start()
    cth.join(timeout=seconds + LEAD_S + 180)
    if th:
        th.join(timeout=LA_CHUNK_S + 120)
    return out.get("log", ""), las


def _wire(las: list[dict], base: dict | None) -> dict:
    """Every capture's wire view against the steady baseline, merged (worst of each)."""
    merged = {"frames": 0, "excursions": 0, "damaged": 0, "dev_max_us": 0, "captures": 0}
    if not base:
        return merged
    for la in las:
        frames = (la or {}).get("frames") or []
        if len(frames) < 3:
            continue
        w = cad.phase_wire(cad.wire_periods(frames), frames, base)
        if not w.get("frames"):
            continue
        merged["captures"] += 1
        merged["frames"] += w["frames"]
        merged["excursions"] += w["excursions"]
        merged["damaged"] += w["damaged"]
        merged["dev_max_us"] = max(merged["dev_max_us"], w["dev_max_us"])
        if w["excursions"]:
            merged["worst_excursion_us"] = max(
                merged.get("worst_excursion_us", 0), w["worst_excursion_us"]
            )
            merged["median_us"] = w["median_us"]
    return merged


def run(args) -> int:
    from hitl_client import Reservation
    from hitl_led_capture import _reserved_device
    from hitl_wifi_cadence import _load_effect
    from provision import HarnessError, ensure_booted, wire_provision_dut

    with open(args.fxb, "rb") as fh:
        fxb = fh.read()
    os.makedirs(args.out, exist_ok=True)
    kw = {"require": "analyzer"} if args.analyzer else {}
    res = Reservation(server=args.server, owner=args.owner, device=args.device, sku="esp32c6", **kw)
    res.acquire()
    tl: dict = {}
    reachable = None
    results: dict = {}
    skip = None
    try:
        unit = args.device or _reserved_device(res.server, res.id) or None
        ssid, password = res.wifi() or (None, None)
        if not ssid:
            raise SystemExit("rig serves no AP")
        if not args.no_flash:
            res.scp_to([args.bundle], "/tmp/")
            proc = res.ssh_serialized(
                f"hitl-flash /tmp/{os.path.basename(args.bundle)} --erase-fs --monitor --monitor-seconds 10",
                capture=True,
                timeout=320,
            )
            if proc.returncode != 0:
                raise HarnessError(f"hitl-flash exited {proc.returncode}")
            ensure_booted(res, (proc.stdout or "") + (proc.stderr or ""), 10.0)
        try:
            url = wire_provision_dut(res, ssid, password, args.lease_timeout)
        except HarnessError as e:
            skip = f"provisioning never leased (infra): {e}"
            url = None
        if url:
            host = urlparse(url).hostname
            with res.forward(host, 443) as port:
                asyncio.run(_load_effect(f"wss://localhost:{port}/ws", fxb, args.leds))
            time.sleep(args.settle)
            _log(f"[steady] {args.steady_seconds:g} s baseline")
            steady_log, steady_las = _window(res, unit, args.steady_seconds, None, args.analyzer)
            with open(os.path.join(args.out, "steady.log"), "w") as f:
                f.write(steady_log)
            cmd = f"WIFI APOUT {int(args.outage)}" + (" moved" if args.moved else "")
            span = args.outage + args.recover
            _log(f"[outage] {cmd}; capturing {span:g} s")
            log, las = _window(res, unit, span, cmd, args.analyzer)
            with open(os.path.join(args.out, "outage.log"), "w") as f:
                f.write(log)
            for i, la in enumerate(steady_las + las):
                with open(os.path.join(args.out, f"la{i:02d}.json"), "w") as f:
                    json.dump(la, f)
            tl = core.parse(log)
            _log("OUTAGE_TIMELINE " + json.dumps(tl, sort_keys=True))
            ip = tl.get("lease_ip") or host
            try:
                with res.forward(ip, 443) as port:
                    # A new wss client, served end to end: load the effect again.
                    asyncio.run(_load_effect(f"wss://localhost:{port}/ws", fxb, args.leds))
                    reachable = True
            except Exception as e:  # noqa: BLE001
                _log(f"  wss after rejoin: {e!r}")
                reachable = False if tl.get("lease_ms") is not None else None
            base = None
            if steady_las and len((steady_las[0] or {}).get("frames") or []) > 2:
                base = cad.baseline(cad.wire_periods(steady_las[0]["frames"]))
            steady_dev = cad.device_view(steady_log)
            results = {
                "light": {
                    "steady": {"device": steady_dev},
                    "outage": {
                        "wire": _wire(las, base),
                        "device": cad.phase_device(cad.device_view(log), steady_dev),
                    },
                }
            }
            _log("  cadence: " + json.dumps(results["light"]["outage"], sort_keys=True))
    finally:
        res.release()

    if skip:
        _log(f"RESULT unit={res._unit} verdict=SKIP skip={skip!r}")
        return 0
    g = core.grade(tl, reachable)
    cg = cad.grade(results, ("outage",)) if results else {"problems": [], "verdict": "SKIP"}
    problems = g["problems"] + cg.get("problems", [])
    verdict = g["verdict"]
    if verdict != "SKIP" and cg.get("problems"):
        verdict = "FAIL"
    summary = {"timeline": tl, "cadence": results, "reachable": reachable, "problems": problems}
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(summary, f, indent=1, sort_keys=True)
    _log("AP_OUTAGE_JSON " + json.dumps(summary, sort_keys=True))
    for p in problems:
        _log(f"  PROBLEM: {p}")
    _log(
        f"RESULT unit={res._unit} outage_s={int(args.outage)} moved={int(args.moved)} "
        f"lost_s={_s(tl.get('lost_after_start_ms'))} sweeps={tl.get('sweeps_during_outage')} "
        f"rejoin_s={_s(tl.get('rejoin_after_over_ms'))} reachable={reachable} verdict={verdict}"
        + (f" skip={g['skip']!r}" if g.get("skip") else "")
    )
    if verdict == "FAIL":
        _log("----- DUT serial (outage window, tail) -----")
        try:
            with open(os.path.join(args.out, "outage.log")) as f:
                _log(f.read()[-8000:])
        except OSError:
            pass
    return 1 if verdict == "FAIL" else 0


def _s(ms) -> str:
    return "-" if ms is None else f"{ms / 1000:.1f}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE") or None)
    ap.add_argument("--bundle", default=_runfile(os.environ.get("HITL_BUNDLE_RUNFILE")))
    ap.add_argument("--fxb", default=_runfile(os.environ.get("OUTAGE_FXB_RUNFILE")))
    ap.add_argument("--no-flash", action="store_true")
    ap.add_argument("--leds", type=int, default=250)
    ap.add_argument(
        "--outage",
        type=float,
        default=240.0,
        help="simulated AP outage (s); > the old ~90 s belief",
    )
    ap.add_argument(
        "--moved",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="the AP comes back on another channel (the router power-cycle case)",
    )
    ap.add_argument("--recover", type=float, default=120.0, help="capture after the outage (s)")
    ap.add_argument("--steady-seconds", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--lease-timeout", type=float, default=120.0)
    ap.add_argument(
        "--analyzer",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="reserve an analyzer-tapped C6 and grade the wire too",
    )
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or "ap_outage_out"
    )
    args = ap.parse_args()
    if not args.bundle or not args.fxb:
        raise SystemExit("need --bundle and --fxb (run via bazel)")
    raise SystemExit(run(args))


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
