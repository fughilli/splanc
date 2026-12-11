"""On-hardware agent deploy in step (D-650): the MCP bridge's deploy_effect on TWO
real C6s starts the new effect on both on the same frame, with no dark frame or
flicker, read off both LED wires by ONE two-channel analyzer capture.

Holds BOTH analyzer-tapped DUTs of a rig (as time_base_skew does), flashes the
netstack bundle on each, wire-provisions them onto the rig AP, tunnels their wss,
gives each a 12-LED linear map, then drives the agent bundle's MCP server
(dist-mcp/splanc-agent.mjs, stdio, one session, both players) through:

  1. deploy_effect "red" on both                        -> wire: red on both
  2. deploy_effect "green" (no state) on both, captured -> one switch frame on both
     (|skew| <= one frame + 20 ms), red before and green after on every frame;
     the result: scheduled on both, deck A (moved off deck B)
  3. deploy_effect "blue" (with state) on both, captured -> the same, deck B
  4. rollback_effect                                     -> wire: green on both

Firmware with "fx_hold" (D-680) holds each upload for its start and loads it onto deck
A on the shared frame: green AND blue then land on deck A ("loaded": "at the start"),
and a last step checks the held load persisted:

  5. deploy_effect "blue" again, reset the first DUT     -> wire: blue after the boot

Every check prints `[ds] PASS|FAIL ...`; the DUT serial logs are captured by the
Reservations (and dumped on failure).

Usage:
    bazel run //pi/hitl/harness:agent_deploy_sync -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import tempfile
import threading
import time
from contextlib import ExitStack

import hitl_agent_crossfade as xf
import hitl_fx_keypoints as kp
from deploy_sync_core import verdict
from hitl_led_capture import _linear_map
from hitl_time_base_skew import _broker
from time_base_skew_core import frames_by_channel

FAILS: list = []
RED = "uniform float level : 0.0 .. 1.0 = 1.0;\nvec3 shade(Led led) { return vec3(level, 0.0, 0.0); }\n"
GREEN = "uniform float level : 0.0 .. 1.0 = 1.0;\nvec3 shade(Led led) { return vec3(0.0, level, 0.0); }\n"
# Blue with an integrated phase (state): it starts on deck B and stays there.
BLUE = (
    "uniform float speed : 0.0 .. 2.0 = 0.5;\nstate float ph;\n"
    "void update() { ph = fract(ph + dt * speed); }\n"
    "vec3 shade(Led led) { return vec3(0.0, 0.02 * ph, 1.0); }\n"
)


def _log(msg: str) -> None:
    print(msg, flush=True)


def check(ok: bool, what: str) -> None:
    _log(f"[ds] {'PASS' if ok else 'FAIL'} {what}")
    if not ok:
        FAILS.append(what)


def _capture(server: str, unit: str, pins: list, ms: int, out: dict, save: str | None) -> None:
    try:
        res = _broker(
            server,
            {
                "op": "timing",
                "unit": unit,
                "channels": pins,
                "duration_ms": ms,
                "include_frames": True,
                "include_pixels": True,
                "max_pixel_frames": 4000,
            },
            timeout=120 + ms / 1000.0,
        )
        if save:
            with open(save, "w") as f:
                json.dump(res, f)
        out["by"] = frames_by_channel(res)
    except Exception as e:  # noqa: BLE001 - reported as a failed check
        out["error"] = repr(e)


def deploy_captured(
    args, m: "xf.Mcp", pins: list, name: str, source: str, old: str, new: str
) -> dict:
    """deploy_effect on both while one two-channel capture runs across the switch."""
    out: dict = {}
    save = os.path.join(args.save_dir, f"capture-{name}.json") if args.save_dir else None
    t = threading.Thread(
        target=_capture, args=(args.server, args.units[0], pins, args.capture_ms, out, save)
    )
    t.start()
    time.sleep(args.pre_s)  # the capture is armed before the deploy starts
    r = m.tool("deploy_effect", {"effect_id": name, "source": source, "players": "all"})
    t.join()
    if "error" in out:
        check(False, f"{name}: the analyzer capture failed: {out['error']}")
        return r
    by = out["by"]
    if not all(p in by for p in pins):
        check(False, f"{name}: the capture has channels {sorted(by)}, wanted {pins}")
        return r
    a, b = by[pins[0]], by[pins[1]]
    v = verdict(a, b, old, new)
    _log(
        f"[ds] {name}: {len(a)}/{len(b)} frames; switch skew "
        f"{'n/a' if v.skew_ms is None else f'{v.skew_ms:+.1f} ms'} (limit {v.limit_ms:.1f} ms)"
    )
    for p in v.problems:
        _log(f"[ds]   {p}")
    check(v.ok, f"{name}: {old}->{new} on one frame on both, no dark or flicker frame")
    _log(f"RESULT {name} skew_ms={v.skew_ms} limit_ms={v.limit_ms:.1f} ok={v.ok}")
    return r


def _not_ok(text: str) -> str:
    """A tool result's entries that weren't ok (the whole text when it isn't JSON): what a
    failed deploy needs to show, which a prefix of the pretty-printed result cut off."""
    try:
        res = json.loads(text)
    except ValueError:
        return text[:2000]
    bad = [r for r in res.get("results", []) if not r.get("ok")]
    return json.dumps({"summary": res.get("summary"), "not_ok": bad})[:2000]


def run(args: argparse.Namespace) -> int:
    bundle = kp._runfile(args.bundle)
    mcp_js = kp._runfile(args.mcp)
    wasm_root = kp._runfile(args.wasm_root)
    if args.save_dir:
        os.makedirs(args.save_dir, exist_ok=True)
    taps = _broker(args.server, {"op": "map.get"})
    pins = [(taps.get(u) or {}).get("channels", [None])[0] for u in args.units]
    _log(f"[ds] units {args.units}, analyzer taps {pins}")
    if None in pins:
        raise SystemExit(f"[ds] a unit has no analyzer tap: {taps}")
    with ExitStack() as stack:
        ports = []
        rs = []
        held = {}
        for unit in args.units:
            r = stack.enter_context(
                kp.PatientReservation(server=args.server, owner=args.owner, device=unit)
            )
            rs.append(r)
            ssid, pw = r.wifi()
            r.scp_to([bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(bundle)} --erase-fs --monitor --monitor-seconds 10",
                capture=True,
                timeout=180,
            )
            if fp.returncode != 0:
                raise SystemExit(f"[ds] {unit}: flash failed rc={fp.returncode}")
            url = kp.provision(r, stack, ssid, pw)
            ports.append(url.split(":")[2].split("/")[0])
            _log(f"[ds] {unit} up ({url})")

            async def map_it(u: str = url) -> None:
                async with kp.Session(u) as s:
                    feats = s.welcome.get("features") or []
                    check(
                        all(f in feats for f in ("decks", "crossfade", "apply_at", "time_base")),
                        f"{unit} features {feats}",
                    )
                    held[unit] = "fx_hold" in feats
                    await s.rpc(_linear_map(kp.LEDS), "result_ready")
                    await s.rpc({"type": "set_led_count", "led_count": kp.LEDS}, "led_count_state")

            asyncio.run(map_it())

        scratch = tempfile.mkdtemp(prefix="hitl-agent-ds-")
        env = dict(
            os.environ, SPLANC_CONFIG_DIR=f"{scratch}/config", SPLANC_CACHE_DIR=f"{scratch}/cache"
        )
        cmd = [args.node, mcp_js, "--no-mdns", "--bundle-root", wasm_root]
        for p in ports:
            cmd += ["--host", f"localhost:{p}"]
        m = xf.Mcp(cmd, env)
        stack.callback(m.close)

        # The harness's own wss sessions just closed: give the C6s a moment to free
        # their TLS slot, and retry a refused first connect (infra, not the feature).
        for attempt in range(4):
            time.sleep(3.0)
            r0 = m.rpc(
                "tools/call",
                {
                    "name": "deploy_effect",
                    "arguments": {"effect_id": "red", "source": RED, "players": "all"},
                },
            )
            text = next((c["text"] for c in r0.get("content", []) if c.get("type") == "text"), "")
            if not r0.get("isError") and '"summary":"ok on all 2"' in text.replace(" ", ""):
                break
            _log(f"[ds] first deploy incomplete (attempt {attempt + 1}): {_not_ok(text)}")
        else:
            raise SystemExit("[ds] the agent could not reach both DUTs")
        time.sleep(1.0)
        for unit in args.units:
            kp.wire(kp.pixel(args.server, unit), "r", f"{unit}: deploy_effect red: red on the wire")

        hold = all(held.get(u) for u in args.units)
        _log(f"[ds] fx_hold on both: {hold} ({held})")
        # Held (fx_hold): loaded onto deck A at the start; else through deck B (and moved).
        how = {"loaded": "at the start"} if hold else {}

        g = deploy_captured(args, m, pins, "green", GREEN, "r", "g")
        st = g.get("start", {})
        check(st.get("scheduled") and len(st["scheduled"]) == 2, f"green: scheduled on both: {st}")
        for x in g.get("results", []):
            res = x.get("result") or {}
            check(
                x.get("ok")
                and res.get("deck") == "A"
                and res.get("persists_reboot") is True
                and all(res.get(k) == v for k, v in how.items()),
                f"green on {x['player']['name']}: deck A, persisted {how} ({res})",
            )

        b = deploy_captured(args, m, pins, "blue", BLUE, "g", "b")
        for x in b.get("results", []):
            res = x.get("result") or {}
            if hold:
                check(
                    x.get("ok")
                    and res.get("deck") == "A"
                    and res.get("started") == "scheduled"
                    and res.get("loaded") == "at the start"
                    and res.get("persists_reboot") is True,
                    f"blue (with state) on {x['player']['name']}: held, loaded on deck A at the "
                    f"start ({res})",
                )
            else:
                check(
                    x.get("ok") and res.get("deck") == "B" and res.get("started") == "scheduled",
                    f"blue (with state) on {x['player']['name']}: scheduled, stays on deck B ({res})",
                )

        back = m.tool("rollback_effect", {"players": "all"})
        check(
            all(
                (x.get("result") or {}).get("restored") == "green" for x in back.get("results", [])
            ),
            f"rollback restores green: {back}",
        )
        time.sleep(1.0)
        for unit in args.units:
            c = kp.pixel(args.server, unit)
            kp.wire(c, "g", f"{unit}: after rollback: green on the wire")

        if hold:
            # The held load is what a reboot brings back: blue again (held, deck A), then a
            # real reset of the first DUT. Green on the wire after the boot = not persisted.
            b2 = deploy_captured(args, m, pins, "blue2", BLUE, "g", "b")
            check(
                all(
                    (x.get("result") or {}).get("loaded") == "at the start"
                    for x in b2.get("results", [])
                ),
                f"blue again: held on both ({b2.get('results')})",
            )
            time.sleep(1.5)  # loopTask persists it right after the load
            unit = args.units[0]
            _log(f"[ds] resetting {unit}: the held deck-A load must come back")
            rs[0].ssh("hitl-monitor --reset --seconds 3", capture=True, timeout=30)
            time.sleep(5.0)
            kp.wire(
                kp.pixel(args.server, unit),
                "b",
                f"{unit}: after a reboot: blue (the held load persisted)",
            )
    FAILS.extend(kp.FAILS)
    _log(f"[ds] {'FAILED: ' + '; '.join(FAILS) if FAILS else 'ALL PASS'}")
    return 1 if FAILS else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", "http://hitl-rig-2:8087"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "agent_deploy_sync"))
    ap.add_argument("--units", nargs=2, default=["c6-fa0324", "c6-003f08"])
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
        ),
    )
    ap.add_argument("--mcp", default="_main/agent/dist-mcp/splanc-agent.mjs")
    ap.add_argument(
        "--wasm-root", default="_main/agent/wasm", help="compiler/ + simulator/ (runfile)"
    )
    ap.add_argument("--node", default="node")
    ap.add_argument("--capture-ms", type=int, default=7000)
    ap.add_argument("--pre-s", type=float, default=1.0, help="capture lead before the deploy call")
    ap.add_argument("--save-dir", default=os.environ.get("HITL_DS_SAVE_DIR"))
    ap.add_argument("--queue-s", type=float, default=kp.QUEUE_S)
    args = ap.parse_args()
    kp.QUEUE_S = args.queue_s
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
