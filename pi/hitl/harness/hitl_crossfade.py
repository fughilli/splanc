"""On-hardware agent crossfade gate: `crossfade_to` returns, lands both decks where
it says, and blends on the LED wire over the requested seconds, on one player and
on several, with and without `lead_ms`; `set_uniforms` still works afterwards.

Reserves the analyzer-tapped C6s (hitl-rig-2: c6-fa0324 on D7, c6-003f08 on D6),
flashes the netstack bundle, wire-provisions each onto the rig AP and tunnels its
wss, gives each a 12-LED linear map, then drives the agent bundle's MCP server
(dist-mcp/splanc-agent.mjs over stdio, ONE session for the whole run, as an app
would) through the scenarios below. During each crossfade the shared analyzer
records every frame of every tapped channel on one clock (the `timing` op with
decoded pixels), so the fade is read off the wire frame by frame.

  baseline   deploy_effect red on every player                      (wire: red)
  single     crossfade_to green, one player, default lead           (the other stays red)
  single0    crossfade_to red by id alone (no upload), lead_ms 0
  multi      crossfade_to green with source, every player, default lead (apply_at)
  multi0     crossfade_to red by id alone, every player, lead_ms 0
  multi400   compile_effect, then crossfade_to that id, lead_ms 400
  wide       crossfade_to an effect with a show-sized uniform manifest (12 uniforms,
             ~1.9 KB, like the show's ball) and pass `uniforms`; every player
  wideback   then a small effect on one player (a hang in `wide` must not leave the
             player unwritable for a fresh agent)

Per scenario: the call returns within --call-bound-s (a hang is a FAIL, the agent
is restarted, and the next scenario says whether a FRESH agent can still write);
list_decks shows the incoming effect live (crossfade 0 / 1 on its deck) with the
outgoing one still loaded on the other deck; the wire fades start -> end over about
--fade-s (not a cut, not stalled; several players pass the midpoint together);
set_uniforms level=0.5 then 1.0 returns and dims / restores the wire.

The agent never sweeps the bench host's LAN: it gets --no-mdns, explicit --host
tunnels, a scratch config dir, and a preload that hides every network interface
but loopback (a lost player's /24 sweep would otherwise probe whatever shares the
laptop's LAN, show fixtures included).

Usage:
    bazel run //pi/hitl/harness:crossfade -- --server http://hitl-rig-2:8087
    bazel run //pi/hitl/harness:crossfade -- --units c6-fa0324 --scenarios single,wide
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from contextlib import ExitStack

import crossfade_core as core
import hitl_fx_keypoints as kp
from hitl_led_capture import _linear_map

LEDS = kp.LEDS
FAILS: list[str] = []
ALL = ["single", "single0", "multi", "multi0", "multi400", "wide", "wideback"]

# Make the agent blind to every interface but loopback (see the module doc).
_LOOPBACK_ONLY = """
const os = require("os");
const real = os.networkInterfaces;
os.networkInterfaces = () => {
  const out = {};
  for (const [k, v] of Object.entries(real())) {
    const lo = (v || []).filter((a) => a.internal);
    if (lo.length) out[k] = lo;
  }
  return out;
};
require("module").syncBuiltinESMExports();
"""


def _log(msg: str) -> None:
    print(msg, flush=True)


class Hung(Exception):
    pass


def _all_ok(r) -> bool:
    """A tool result with a selector: every player's entry ok."""
    if isinstance(r, dict) and isinstance(r.get("results"), list):
        return all(x.get("ok") for x in r["results"])
    return True


class Mcp:
    """The agent's MCP server over stdio, every call with a deadline."""

    def __init__(self, cmd: list[str], env: dict):
        self.p = subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=sys.stderr, env=env, text=True
        )
        self.q: queue.Queue = queue.Queue()
        self.n = 0
        self.t0 = time.monotonic()
        self.fading = threading.Event()
        threading.Thread(target=self._read, daemon=True).start()
        self.rpc(
            "initialize",
            {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "hitl-crossfade", "version": "1"},
            },
            30,
        )
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _read(self) -> None:
        for line in self.p.stdout:
            try:
                self.q.put(json.loads(line))
            except ValueError:
                continue
        self.q.put(None)

    def _send(self, msg: dict) -> None:
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()

    def rpc(self, method: str, params: dict, timeout: float) -> dict:
        self.n += 1
        mid = self.n
        self._send({"jsonrpc": "2.0", "id": mid, "method": method, "params": params})
        end = time.monotonic() + timeout
        while True:
            left = end - time.monotonic()
            if left <= 0:
                raise Hung(f"{method} gave no answer in {timeout:.0f} s")
            try:
                msg = self.q.get(timeout=left)
            except queue.Empty:
                continue
            if msg is None:
                raise SystemExit("[xf] the agent's MCP server exited")
            note = str((msg.get("params") or {}).get("data", ""))
            if msg.get("method") == "notifications/message" and note:
                _log(f"[xf] +{time.monotonic() - self.t0:6.2f}s bridge: {note}")
                if note.startswith("crossfading"):
                    self.fading.set()
            if msg.get("id") == mid:
                if "error" in msg:
                    raise SystemExit(f"[xf] {method}: {msg['error']}")
                return msg["result"]

    def tool(self, name: str, args: dict, timeout: float = 60.0) -> tuple[bool, dict | str]:
        r = self.rpc("tools/call", {"name": name, "arguments": args}, timeout)
        text = next((c["text"] for c in r.get("content", []) if c.get("type") == "text"), "")
        _log(f"[xf] {name} -> {text[:500]}")
        if r.get("isError"):
            return False, text
        try:
            return True, json.loads(text)
        except ValueError:
            return True, text

    def close(self) -> None:
        try:
            self.p.stdin.close()
            self.p.wait(timeout=5)
        except Exception:  # noqa: BLE001
            pass
        if self.p.poll() is None:
            self.p.kill()


def _broker(server: str, body: dict, timeout: float) -> dict:
    req = urllib.request.Request(
        server.rstrip("/") + "/shared/logic-analyzer",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


class Capture:
    """One timing capture of every tapped channel, in a thread (started just
    before a call, joined after it)."""

    def __init__(self, server: str, unit: str, channels: list[str], seconds: float):
        self.res: dict | None = None
        self.err: str | None = None
        body = {
            "op": "timing",
            "unit": unit,
            "duration_ms": int(min(60.0, seconds) * 1000),
            "include_frames": True,
            "include_pixels": True,
            "max_pixel_frames": 100000,
        }
        if len(channels) > 1:
            body["channels"] = channels

        def go() -> None:
            try:
                self.res = _broker(server, body, 120 + seconds)
            except Exception as e:  # noqa: BLE001
                self.err = str(getattr(e, "read", lambda: b"")()[:300] or e)

        self.t = threading.Thread(target=go, daemon=True)
        self.t.start()
        time.sleep(1.0)  # sigrok's start-up: the capture is running before the call

    def series(self) -> dict[str, list]:
        self.t.join()
        if self.res is None:
            _log(f"[xf] analyzer capture failed: {self.err}")
            return {}
        cap = self.res.get("capture") or {}
        if cap.get("short_capture") or cap.get("drop_suspected"):
            _log(f"[xf] analyzer: {cap.get('notes')}")
        return {ch: core.share_series(fr, LEDS) for ch, fr in core.split_channels(self.res).items()}


class Bench:
    def __init__(self, args: argparse.Namespace, stack: ExitStack):
        self.a = args
        self.stack = stack
        self.units: list[str] = [u for u in args.units.split(",") if u]
        self.ports: dict[str, str] = {}
        self.names: dict[str, str] = {}
        self.channel: dict[str, str] = {}
        self.mcp: Mcp | None = None
        self.scratch = tempfile.mkdtemp(prefix="hitl-crossfade-")
        self.share: dict[str, float] = {}  # each unit's colour now (0 red, 1 green)

    # -- bring-up ------------------------------------------------------------------

    def up(self) -> None:
        cmap = _broker(self.a.server, {"op": "map.get"}, 30)
        bundle = kp._runfile(self.a.bundle)
        for u in self.units:
            ch = (cmap.get(u) or {}).get("channels") or []
            if not ch and not self.a.no_capture:
                raise SystemExit(f"[xf] {u} has no analyzer channel on this rig ({cmap})")
            self.channel[u] = ch[0] if ch else ""
            r = self.stack.enter_context(
                kp.PatientReservation(server=self.a.server, owner=self.a.owner, device=u)
            )
            ssid, pw = r.wifi()
            if not self.a.no_flash:
                r.scp_to([bundle], "/tmp/")
                fp = r.ssh_serialized(
                    f"hitl-flash /tmp/{os.path.basename(bundle)} --erase-fs --monitor --monitor-seconds 10",
                    capture=True,
                    timeout=240,
                )
                if fp.returncode != 0:
                    raise SystemExit(f"[xf] flash {u} failed rc={fp.returncode}")
            url = kp.provision(r, self.stack, ssid, pw)
            self.ports[u] = url.split(":")[2].split("/")[0]
            _log(f"[xf] {u} up at {url} (analyzer {self.channel[u] or '-'})")

            async def map_it() -> None:
                async with kp.Session(url) as s:
                    feats = s.welcome.get("features") or []
                    _log(f"[xf] {u} firmware {s.welcome.get('firmwareVersion') or s.welcome.get('version')}")
                    if not all(f in feats for f in ("decks", "crossfade", "list_effects")):
                        raise SystemExit(f"[xf] {u} has no decks/crossfade: {feats}")
                    await s.rpc(_linear_map(LEDS), "result_ready")
                    await s.rpc({"type": "set_led_count", "led_count": LEDS}, "led_count_state")
                    # Start from deck A at crossfade 0 with both decks parked: a unit kept
                    # (--no-flash) after a run that hung may still show a big effect on B.
                    await s.rpc({"type": "set_crossfade", "position": 0.0, "mode": 0}, "welcome")
                    for deck in (1, 0):
                        await s.rpc({"type": "set_effect", "effect_id": "", "deck": deck}, "playback_state")

            asyncio.run(map_it())
        time.sleep(3.0)  # the harness sessions just closed: let the C6s free their TLS slots

    def start_agent(self) -> Mcp:
        if self.mcp:
            self.mcp.close()
        pre = os.path.join(self.scratch, "loopback_only.cjs")
        with open(pre, "w") as f:
            f.write(_LOOPBACK_ONLY)
        env = dict(
            os.environ,
            SPLANC_CONFIG_DIR=f"{self.scratch}/config",
            SPLANC_CACHE_DIR=f"{self.scratch}/cache",
        )
        cmd = [self.a.node, "-r", pre, kp._runfile(self.a.mcp), "--no-mdns"]
        for u in self.units:
            cmd += ["--host", f"localhost:{self.ports[u]}"]
        cmd += ["--bundle-root", kp._runfile(self.a.wasm_root)]
        self.mcp = Mcp(cmd, env)
        ok, players = self.mcp.tool("list_players", {}, 90)
        if not ok:
            raise SystemExit(f"[xf] list_players failed: {players}")
        rows = players.get("players", players) if isinstance(players, dict) else players
        for u in self.units:
            hit = [p for p in rows if str(p.get("host", "")).endswith(f":{self.ports[u]}")]
            if not hit:
                raise SystemExit(f"[xf] {u} (localhost:{self.ports[u]}) not among {rows}")
            self.names[u] = hit[0]["name"] if "name" in hit[0] else hit[0]["id"]
        return self.mcp

    # -- checks --------------------------------------------------------------------

    def wire_now(self, units: list[str]) -> dict[str, tuple]:
        """Each unit's median wire colour (None without an analyzer; a broker error
        is retried, then reported as None rather than ending the run)."""
        out = {}
        for u in units:
            out[u] = None
            if self.a.no_capture:
                continue
            for attempt in range(3):
                try:
                    out[u] = kp.pixel(self.a.server, u)
                    break
                except Exception as e:  # noqa: BLE001 (the shared analyzer is busy / hiccuped)
                    _log(f"[xf] analyzer capture of {u} failed ({e}); retry {attempt + 1}")
                    time.sleep(2.0)
        return out

    def decks(self, sc: core.Scenario, u: str, incoming: str, outgoing: str | None) -> None:
        ok, d = self.mcp.tool("list_decks", {"players": self.names[u]}, 30)
        if not ok:
            sc.check(False, f"{u} list_decks: {d}")
            return
        d = d.get("results", [{}])[0].get("result", d) if "results" in d else d
        decks = {k["name"]: k for k in d.get("decks", [])}
        live = "B" if d.get("live") == 1 else "A"
        other = "A" if live == "B" else "B"
        xf = d.get("crossfade")
        sc.check(
            decks.get(live, {}).get("effect_id") == incoming and xf == (1 if live == "B" else 0),
            f"{u} decks: {incoming} live on {live} at crossfade {xf}",
        )
        if outgoing and outgoing != incoming:
            sc.check(
                decks.get(other, {}).get("effect_id") == outgoing,
                f"{u} decks: {outgoing} still loaded on {other} (rollback target): "
                f"{decks.get(other, {}).get('effect_id')}",
            )

    def uniforms_still_work(self, sc: core.Scenario, units: list[str]) -> None:
        sel = [self.names[u] for u in units]
        before = self.wire_now(units)
        t = time.monotonic()
        try:
            ok, r = self.mcp.tool("set_uniforms", {"players": sel, "values": {"level": 0.5}}, self.a.write_bound_s)
        except Hung as e:
            sc.check(False, f"set_uniforms after the crossfade: {e}")
            raise
        took = time.monotonic() - t
        sc.check(ok and _all_ok(r), f"set_uniforms level=0.5 returned in {took:.1f} s: {str(r)[:200]}")
        time.sleep(0.6)
        dim = self.wire_now(units)
        for u in units:
            if before[u] is None or dim[u] is None:
                sc.check(self.a.no_capture, f"{u} wire read around set_uniforms")
                continue
            b, a = max(before[u]), max(dim[u])
            sc.check(a < b * 0.85, f"{u} wire dims at level 0.5: {before[u]} -> {dim[u]}")
        ok, _ = self.mcp.tool("set_uniforms", {"players": sel, "values": {"level": 1.0}}, self.a.write_bound_s)
        sc.check(ok, "set_uniforms level=1.0 returned")
        time.sleep(0.4)

    # -- one crossfade -------------------------------------------------------------

    def crossfade(
        self,
        name: str,
        units: list[str],
        effect_id: str,
        end_share: float,
        *,
        source: str | None = None,
        lead_ms: int | None = None,
        uniforms: dict | None = None,
        outgoing: str | None = None,
    ) -> core.Scenario:
        S = self.a.fade_s
        sc = core.Scenario(name, units, lead_ms, S)
        _log(f"[xf] === {name}: {effect_id} on {units} lead_ms={lead_ms} over {S:g} s")
        args: dict = {
            "effect_id": effect_id,
            "seconds": S,
            "curve": "linear",
            "players": [self.names[u] for u in units],
        }
        if source is not None:
            args["source"] = source
        if lead_ms is not None:
            args["lead_ms"] = lead_ms
        if uniforms:
            args["uniforms"] = uniforms
        tapped = [u for u in self.units if self.channel.get(u)]
        cap = None
        if not self.a.no_capture:
            cap = Capture(
                self.a.server, tapped[0], [self.channel[u] for u in tapped], self.a.call_bound_s + 2
            )
        t = time.monotonic()
        try:
            ok, x = self.mcp.tool("crossfade_to", args, self.a.call_bound_s)
            sc.call_s = time.monotonic() - t
        except Hung as e:
            sc.hung = True
            sc.check(False, f"crossfade_to: {e}")
            _log(f"[xf] FAIL {name}: crossfade_to hung; restarting the agent")
            if cap:
                self._grade_wire(sc, cap, units, end_share)
            self.start_agent()
            return sc
        ok = ok and _all_ok(x)
        sc.check(ok, f"crossfade_to ok: {str(x)[:300]}")
        sc.check(
            sc.call_s >= S * 0.9 and sc.call_s <= self.a.call_bound_s,
            f"returns after the fade, within the bound ({sc.call_s:.1f} s for {S:g} s, bound {self.a.call_bound_s:g} s)",
        )
        if cap:
            self._grade_wire(sc, cap, units, end_share)
        for u in units:
            self.share[u] = end_share
        if ok:
            for u in units:
                self.decks(sc, u, effect_id, outgoing)
            try:
                self.uniforms_still_work(sc, units)
            except Hung:
                sc.hung = True
                self.start_agent()
        return sc

    def effect_file(self, path: str) -> core.Scenario:
        """A real show effect (--effect-file): crossfade every player to it and read its
        uniforms back (list_uniforms: get_effect_uniforms), each within its bound, then
        fade back to red. No wire grading (its colours are its own)."""
        name = "file:" + os.path.basename(path)
        sc = core.Scenario(name, self.units, None, self.a.fade_s)
        with open(path) as f:
            src = f.read()
        eid = "xf_" + os.path.splitext(os.path.basename(path))[0][:20]
        sel = [self.names[u] for u in self.units]
        _log(f"[xf] === {name}: crossfade_to {eid} on {self.units}")
        t = time.monotonic()
        try:
            ok, x = self.mcp.tool(
                "crossfade_to",
                {"effect_id": eid, "source": src, "seconds": self.a.fade_s, "players": sel},
                self.a.call_bound_s,
            )
            sc.call_s = time.monotonic() - t
            sc.check(ok and _all_ok(x), f"crossfade_to {eid} returned in {sc.call_s:.1f} s")
            t = time.monotonic()
            ok, x = self.mcp.tool("list_uniforms", {"players": sel}, self.a.write_bound_s)
            sc.check(ok and _all_ok(x), f"list_uniforms on {eid} returned in {time.monotonic() - t:.1f} s")
            ok, x = self.mcp.tool(
                "crossfade_to", {"effect_id": "red", "source": core.RED, "seconds": 1, "players": sel}, self.a.call_bound_s
            )
            sc.check(ok and _all_ok(x), "crossfade back to red from it")
        except Hung as e:
            sc.hung = True
            sc.check(False, str(e))
            self.start_agent()
        for u in self.units:
            self.share[u] = 0.0
        return sc

    def _grade_wire(self, sc: core.Scenario, cap: Capture, units: list[str], end_share: float) -> None:
        series = cap.series()
        fades = {}
        for u in self.units:
            ch = self.channel.get(u)
            if not ch:
                continue
            s = series.get(ch, [])
            start = self.share.get(u, 0.0)
            if u in units:
                fd = core.read_fade(s, start, end_share)
                ok, why = core.grade_fade(fd, sc.seconds)
                sc.check(ok, f"{u} wire fade: {why}")
                fades[u] = fd
            else:
                ok, why = core.still(s, start)
                sc.check(ok, f"{u} (not targeted) holds its colour: {why}")
        if len(fades) > 1:
            a, b = list(fades.values())[:2]
            k = core.skew_ms(a, b)
            bound = core.SKEW_UNSCHEDULED_MS if sc.lead_ms == 0 else core.SKEW_SCHEDULED_MS
            sc.check(k is not None and k <= bound, f"players pass the midpoint together: {k} ms (<= {bound:g})")


def run(args: argparse.Namespace) -> int:
    kp.CAPTURE = not args.no_capture
    want = [s for s in args.scenarios.split(",") if s] if args.scenarios else ALL
    scenarios: list[core.Scenario] = []
    baseline_ok = False
    with ExitStack() as stack:
        b = Bench(args, stack)
        b.up()
        b.start_agent()
        stack.callback(lambda: b.mcp and b.mcp.close())
        allp = [b.names[u] for u in b.units]
        # Baseline: a plain deploy lights every wire red.
        try:
            ok, r = b.mcp.tool("deploy_effect", {"effect_id": "red", "source": core.RED, "players": allp}, 120)
            ok = ok and _all_ok(r)
        except Hung as e:
            _log(f"[xf] baseline deploy_effect: {e}")
            ok = False
        time.sleep(1.0)
        px = b.wire_now(b.units)
        baseline_ok = ok and all(p is None or kp.lit(p) == "r" for p in px.values())
        _log(f"[xf] baseline red: {px}")
        for u in b.units:
            b.share[u] = 0.0
        one = [b.units[0]]
        multi = b.units
        for name in want:
            if name == "single":
                scenarios.append(b.crossfade(name, one, "green", 1.0, source=core.GREEN, outgoing="red"))
            elif name == "single0":
                scenarios.append(b.crossfade(name, one, "red", 0.0, lead_ms=0, outgoing="green"))
            elif name == "multi":
                fresh = [u for u in multi if b.share[u] != 0.0]
                if fresh:  # bring everyone back to red first
                    b.crossfade("multi-prep", fresh, "red", 0.0, source=core.RED)
                scenarios.append(b.crossfade(name, multi, "green", 1.0, source=core.GREEN, outgoing="red"))
            elif name == "multi0":
                scenarios.append(b.crossfade(name, multi, "red", 0.0, source=core.RED, lead_ms=0, outgoing="green"))
            elif name == "multi400":
                ok, _ = b.mcp.tool(
                    "compile_effect", {"effect_id": "green2", "source": core.GREEN, "players": allp}, 120
                )
                start = {u: b.share[u] for u in multi}
                if any(v != 0.0 for v in start.values()):
                    b.crossfade("multi400-prep", multi, "red", 0.0, source=core.RED)
                scenarios.append(b.crossfade(name, multi, "green2", 1.0, lead_ms=400))
            elif name == "wide":
                if any(b.share[u] != 0.0 for u in multi):
                    b.crossfade("wide-prep", multi, "red", 0.0, source=core.RED)
                scenarios.append(
                    b.crossfade(
                        name, multi, "xf_wide", 1.0, source=core.WIDE_GREEN, uniforms={"level": 1.0}, outgoing="red"
                    )
                )
            elif name == "wideback":
                # After `wide` (hung or not): the same player, a fresh small effect.
                end = 0.0 if b.share[b.units[0]] == 1.0 else 1.0
                scenarios.append(
                    b.crossfade(name, one, "xf_back", end, source=core.RED if end == 0.0 else core.GREEN)
                )
            else:
                raise SystemExit(f"[xf] unknown scenario {name} (known: {','.join(ALL)})")
        for path in args.effect_file:
            scenarios.append(b.effect_file(path))
    status, why = core.verdict(scenarios, baseline_ok)
    _log(core.result_line(scenarios, status))
    _log(f"[xf] {status.upper()}: {why}")
    return 0 if status in (core.PASS, core.SKIP) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", "http://hitl-rig-2:8087"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "crossfade"))
    ap.add_argument("--units", default="c6-fa0324,c6-003f08", help="analyzer-tapped units, comma-separated")
    ap.add_argument("--scenarios", default="", help=f"comma-separated subset of {','.join(ALL)}")
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
        ),
    )
    ap.add_argument("--no-flash", action="store_true", help="keep the firmware already on the units")
    ap.add_argument("--mcp", default="_main/agent/dist-mcp/splanc-agent.mjs")
    ap.add_argument("--wasm-root", default="_main/agent/wasm", help="compiler/ + simulator/ (runfile)")
    ap.add_argument("--node", default="node")
    ap.add_argument("--fade-s", type=float, default=3.0)
    ap.add_argument(
        "--call-bound-s", type=float, default=0.0, help="crossfade_to must return within (default fade + 20 s)"
    )
    ap.add_argument("--write-bound-s", type=float, default=20.0, help="set_uniforms must return within")
    ap.add_argument("--no-capture", action="store_true", help="no analyzer: device-side checks only")
    ap.add_argument(
        "--effect-file",
        action="append",
        default=[],
        help="also crossfade to this real effect and read its uniforms back (bounded; repeatable)",
    )
    ap.add_argument("--queue-s", type=float, default=kp.QUEUE_S)
    args = ap.parse_args()
    if args.call_bound_s <= 0:
        args.call_bound_s = args.fade_s + 20.0
    kp.QUEUE_S = args.queue_s
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
