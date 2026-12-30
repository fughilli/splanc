"""On-hardware gate: get_stored_map hands back the WHOLE stored map on a start with less
capacity than the map has LEDs, so a pulled map saved back never replaces it with part of
it (firmware: ffi.rs lm_stored_map_file, served from map.pb / topo.pb).

Flashes the netstack bundle with a wiped filesystem (an unconfigured lamp: its start holds
512 LEDs), provisions it over the console, tunnels its wss, then:

  1. uploads a 1,024-LED map (every 10th LED unmapped) and a topology with an
     association per LED, as UploadChunk windows;
  2. pulls them back: led_count, every LED id and position (bit for bit, the doubles the
     app sent), the unmapped list and every association must be the uploaded ones;
  3. saves the pulled map and topology back (as the app's "Push" would) and pulls again:
     identical;
  4. raises channel 0 to 1,024 LEDs (the lamp restarts into the larger store) and pulls
     again: identical;
  5. starts a pull, replaces the map, asks for the next window: `map_changed`, never a
     bundle mixed from two maps.

The loop gap (the `[net]` status lines' loop_gap_max) inside every pull must stay within
the 200 ms rule (flash_render_core.LOOP_GAP_BUDGET_US); late frames inside the pulls are
reported. Every result is a `RESULT ...` line.

    bazel run //pi/hitl/harness:stored_map_whole_netstack -- --server http://hitl-rig-1:8087
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import sys
import time

import flash_render_core as frc
import hitl_ws
from hitl_map_upload import _open_ws, _rpc, _submit_chunked
from log_time import stamped
from map_upload_core import window_plan

N = 1024
FAILS: list[str] = []


def _log(msg: str) -> None:
    print(msg, flush=True)


def check(ok: bool, what: str) -> None:
    _log(f"[whole] {'PASS' if ok else 'FAIL'} {what}")
    if not ok:
        FAILS.append(what)


def _runfile(path: str | None) -> str | None:
    if not path:
        return None
    try:
        from python.runfiles import runfiles

        return runfiles.Create().Rlocation(path) or path
    except ImportError:
        return path


def test_map(map_id: str, shift: float = 0.0) -> dict:
    """A 1,024-LED submit_map; positions not exactly representable in the board's 24-bit
    floats, so a copy from its resident store would show."""
    leds = []
    unmapped = []
    for i in range(N):
        if i % 10 == 9:
            unmapped.append(i)
            continue
        leds.append(
            {
                "id": i,
                "xyz": [
                    i * 0.001234567 + shift,
                    1.0 + i * 0.0007654321,
                    -0.5 + (i % 7) * 0.01234567,
                ],
                "confidence": 0.9,
                "n_views": 12,
            }
        )
    return {
        "type": "submit_map",
        "map": {
            "map_id": map_id,
            "units": "meters",
            "frame": "gravity_leveled",
            "led_count": N,
            "leds": leds,
            "unmapped": unmapped,
        },
    }


def test_topology(map_id: str) -> dict:
    return {
        "type": "submit_topology",
        "topology": {
            "map_id": map_id,
            "branch_points": [{"id": 0, "xyz": [0.0, 0.0, 0.0]}, {"id": 1, "xyz": [1.0, 0.0, 0.0]}],
            "segments": [
                {
                    "id": 7,
                    "a": 0,
                    "b": 1,
                    "length": 2.0,
                    "polyline": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
                }
            ],
            "associations": [
                {
                    "led_id": i,
                    "segment_id": 7,
                    "foot_arclength": i / N * 2.0,
                    "d_perp": 0.001 * (i % 5),
                }
                for i in range(N)
            ],
        },
    }


def _expected(map_flat: dict, topo_flat: dict):
    """The uploaded map and topology as protobuf messages (what a pull must return)."""
    from ledmapper_pb2 import ClientMessage
    from server import proto_wire

    m = ClientMessage()
    m.ParseFromString(proto_wire.encode_client(map_flat))
    t = ClientMessage()
    t.ParseFromString(proto_wire.encode_client(topo_flat))
    return m.submit_map.map, t.submit_topology.topology


class Pulls:
    """Every pull's (start, end) wall-clock span, for the serial log's loop gaps."""

    def __init__(self) -> None:
        self.spans: list[tuple[str, float, float]] = []
        self.rtt_ms: list[float] = []


async def pull(sock, pulls: Pulls, label: str):
    """A whole get_stored_map pull (as the app's pullStoredMap): the MappingBundle."""
    from ledmapper_pb2 import MappingBundle

    t0 = time.time()
    got = b""
    while True:
        a = time.monotonic()
        reply = await _rpc(
            sock,
            {"type": "get_stored_map", "offset": len(got), "max_len": 1024},
            "stored_map_chunk",
        )
        pulls.rtt_ms.append((time.monotonic() - a) * 1000.0)
        data = base64.b64decode(reply.get("data", "") or "")
        if not data:
            break
        got += data
        if len(got) >= int(reply.get("totalLen", 0)):
            break
    pulls.spans.append((label, t0, time.time()))
    b = MappingBundle()
    b.ParseFromString(got)
    _log(f"RESULT pull {label}: {len(got)} B, led_count={b.map.led_count} leds={len(b.map.leds)}")
    return b


def same(b, want_map, want_topo, label: str) -> None:
    m = b.map
    pos_ok = len(m.leds) == len(want_map.leds) and all(
        a.id == w.id and list(a.xyz) == list(w.xyz) for a, w in zip(m.leds, want_map.leds)
    )
    check(
        m.map_id == want_map.map_id and m.led_count == want_map.led_count and pos_ok,
        f"{label}: {len(m.leds)} of {len(want_map.leds)} positions identical, led_count {m.led_count}",
    )
    check(list(m.unmapped) == list(want_map.unmapped), f"{label}: {len(m.unmapped)} unmapped ids")
    got_a = [(a.led_id, a.segment_id, a.foot_arclength, a.d_perp) for a in b.topology.associations]
    want_a = [(a.led_id, a.segment_id, a.foot_arclength, a.d_perp) for a in want_topo.associations]
    check(got_a == want_a, f"{label}: {len(got_a)} of {len(want_a)} associations identical")


async def submit_frame(sock, frame: bytes, kind: str, upload_id: int) -> str:
    """An encoded submit_map / submit_topology frame as UploadChunk windows (as
    hitl_map_upload._submit_chunked, from bytes): the reply's map_id."""
    from server import proto_wire

    windows = window_plan(len(frame))
    _log(f"[{kind.lower()} back] {len(frame)} B -> {len(windows)} window(s)")
    if len(windows) <= 1:
        await sock.send(frame)
        while True:
            msg = proto_wire.decode_server(
                await asyncio.wait_for(sock.recv(), timeout=hitl_ws.RPC_TIMEOUT)
            )
            if msg.get("type") in ("result_ready", "error"):
                return msg.get("mapId", "") if msg.get("type") == "result_ready" else ""
    for seq, off, end, last in windows:
        chunk = {
            "type": "upload_chunk",
            "upload_id": upload_id,
            "seq": seq,
            "last": last,
            "kind": kind,
            "payload": base64.b64encode(frame[off:end]).decode("ascii"),
        }
        if last:
            return (await _rpc(sock, chunk, "result_ready")).get("mapId", "")
        await _rpc(sock, chunk, "chunk_ack")
    return ""


async def _hw(sock, channel: int, led_count: int) -> dict:
    from server import proto_wire

    await sock.send(
        proto_wire.encode_client(
            {"type": "set_hardware_config", "channel": channel, "led_count": led_count}
        )
    )
    while True:
        msg = proto_wire.decode_server(
            await asyncio.wait_for(sock.recv(), timeout=hitl_ws.RPC_TIMEOUT)
        )
        if msg.get("type") in ("hardware_config_state", "error"):
            return msg


async def drive(url: str, args, pulls: Pulls) -> None:
    from server import proto_wire

    want_map_flat, want_topo_flat = test_map("__whole"), test_topology("__whole")
    want_map, want_topo = _expected(want_map_flat, want_topo_flat)
    sock = await _open_ws(url, True, time.monotonic() + hitl_ws.CONNECT_SETTLE)
    try:
        hw = await _rpc(sock, {"type": "get_hardware_config"}, "hardware_config_state")
        cap = int(hw.get("ledCapacity", 0) or 0)
        _log(f"RESULT capacity at the start {cap}")
        check(0 < cap < N, f"the start holds fewer LEDs ({cap}) than the map ({N})")

        # (1) + (2)
        got = await _submit_chunked(sock, want_map_flat, "MAP", 1, "map")
        check(got == "__whole", f"{N}-LED map accepted ({got!r})")
        got = await _submit_chunked(sock, want_topo_flat, "TOPOLOGY", 2, "topology")
        check(got == "__whole", f"topology accepted ({got!r})")
        b = await pull(sock, pulls, f"capacity {cap}")
        same(b, want_map, want_topo, f"pull at capacity {cap}")

        # (3) saved back as pulled (the app's Push sends the map it holds).
        from ledmapper_pb2 import ClientMessage

        back_map = ClientMessage()
        back_map.submit_map.map.CopyFrom(b.map)
        back_topo = ClientMessage()
        back_topo.submit_topology.topology.CopyFrom(b.topology)
        got = await submit_frame(sock, back_map.SerializeToString(), "MAP", 3)
        check(got == "__whole", f"the pulled map saved back ({got!r})")
        got = await submit_frame(sock, back_topo.SerializeToString(), "TOPOLOGY", 4)
        check(got == "__whole", f"the pulled topology saved back ({got!r})")
        b = await pull(sock, pulls, "after save-back")
        same(b, want_map, want_topo, "pull after save-back")

        # (4) room for the whole map: the lamp restarts into the larger store.
        st = await _hw(sock, 0, N)
        check(st.get("type") == "hardware_config_state", f"channel 0 = {N} accepted")
        reboot = bool(st.get("rebootRequired"))
        _log(f"RESULT reboot_required={reboot}")
    finally:
        try:
            await sock.close()
        except OSError:
            pass
    if reboot:
        _log("[whole] restarting into the larger store; reconnecting…")
        await asyncio.sleep(args.reboot_wait_s)
    sock = await _open_ws(url, True, time.monotonic() + hitl_ws.CONNECT_SETTLE)
    try:
        hw = await _rpc(sock, {"type": "get_hardware_config"}, "hardware_config_state")
        cap2 = int(hw.get("ledCapacity", 0) or 0)
        _log(f"RESULT capacity after the raise {cap2}")
        check(cap2 >= N, f"the store now holds the whole map ({cap2})")
        b = await pull(sock, pulls, f"capacity {cap2}")
        same(b, want_map, want_topo, f"pull at capacity {cap2}")

        # (5) a map replaced during a pull.
        r0 = await _rpc(
            sock, {"type": "get_stored_map", "offset": 0, "max_len": 1024}, "stored_map_chunk"
        )
        check(int(r0.get("totalLen", 0)) > 1024, "a pull of more than one window started")
        await _submit_chunked(sock, test_map("__whole2", shift=0.25), "MAP", 5, "map during pull")
        await sock.send(
            proto_wire.encode_client({"type": "get_stored_map", "offset": 1024, "max_len": 1024})
        )
        while True:
            msg = proto_wire.decode_server(
                await asyncio.wait_for(sock.recv(), timeout=hitl_ws.RPC_TIMEOUT)
            )
            if msg.get("type") in ("stored_map_chunk", "error"):
                break
        check(
            msg.get("type") == "error" and msg.get("code") == "map_changed",
            f"the next window after the map changed: {msg.get('type')} {msg.get('code', '')}",
        )
        b = await pull(sock, pulls, "new pull after the change")
        check(
            b.map.map_id == "__whole2" and len(b.map.leds) == len(want_map.leds),
            "a new pull gets the new map",
        )
    finally:
        try:
            await sock.close()
        except OSError:
            pass


_SLOW_WS = re.compile(r"\[loop\] slow ws (\d+) ms: in (\d+) B dispatch (\d+)")
_SLOW_NS = re.compile(r"\[loop\] slow ns (\d+) ms")


def window_passes(text: str) -> list[int]:
    """ms of each logged loop pass (>= 50 ms) that served a get_stored_map window."""
    out = []
    pending = False
    for line in text.splitlines():
        m = _SLOW_WS.search(line)
        if m:
            pending = 6 <= int(m.group(2)) <= 9
            continue
        m = _SLOW_NS.search(line)
        if m and pending:
            out.append(int(m.group(1)))
            pending = False
    return out


def run(args) -> int:
    from hitl_client import Reservation, ReserveError
    from provision import HarnessError, dut_target, no_ap, setup_failed, wire_provision_dut

    bundle = _runfile(args.bundle)
    r = Reservation(server=args.server or None, owner=args.owner, device=args.device or None)
    try:
        r.acquire()
    except ReserveError as e:
        _log(f"FAIL: no DUT ({e})")
        return 1
    pulls = Pulls()
    reached = False
    bench = ""
    try:
        ssid, pw = r.wifi() or (None, None)
        if not ssid:
            return no_ap("whole", r)
        if bundle:
            r.scp_to([bundle])
            fp = r.ssh_serialized(
                f"hitl-flash {r.tmp}/{os.path.basename(bundle)} --erase-fs --monitor --monitor-seconds 8",
                capture=True,
                timeout=240,
            )
            if fp.returncode != 0:
                return setup_failed(
                    "whole",
                    f"flash failed rc={fp.returncode}",
                    (fp.stdout or "") + (fp.stderr or ""),
                )
        try:
            redirect = wire_provision_dut(r, ssid, pw, 60)
        except HarnessError as e:
            return setup_failed("whole", f"wired provisioning failed ({e})")
        host, port = dut_target(redirect, "wss")
        with r.forward(host, port) as lp:
            reached = True
            with r.ap_lock("stored map whole"):
                asyncio.run(drive(f"wss://localhost:{lp}/ws", args, pulls))
    except Exception as e:  # noqa: BLE001
        bench = f"{type(e).__name__}: {e}"
        _log(f"driver: {bench}")
        FAILS.append(f"driver: {bench}")
    finally:
        r.release()  # fetches the DUT serial log
    if not reached:
        return setup_failed("whole", f"the DUT was never reached ({bench or 'no error recorded'})")
    text = "\n".join(r.serial_logs.values())
    lines = stamped(text, min((a for _, a, _ in pulls.spans), default=None))
    # The loop passes that served a get_stored_map window. The status lines' loop_gap_max
    # covers 5 s and so the uploads next to a pull too (their decode is the map-upload
    # path's, not this one): reported, not judged. A window's own pass is the `[loop] slow
    # ns` line right after its `[loop] slow ws ... in N B` line (a GetStoredMap is 6-9 B;
    # nothing else that small is sent here); passes under 50 ms aren't logged.
    passes = window_passes(text)
    worst = max(passes, default=0)
    _log(
        f"RESULT get_stored_map windows: {len(passes)} loop passes of 50 ms or more, "
        f"worst {worst} ms (shorter ones aren't logged)"
    )
    check(worst <= frc.LOOP_GAP_BUDGET_US // 1000, f"every window's loop pass {worst} ms <= 200 ms")
    gaps, late = [], []
    for label, a, b in pulls.spans:
        g = [w for w in frc.loop_gaps(lines) if w["a"] < b and w["b"] > a]
        lf = [x for x in frc.late_frames(lines) if a <= x["t"] <= b]
        gw = max((w["gap_us"] for w in g), default=None)
        gaps.append({"pull": label, "windows": len(g), "status_gap_us": gw})
        late.append(
            {
                "pull": label,
                "late": sum(x["n"] for x in lf),
                "worst_us": max((x["max_us"] for x in lf), default=0),
            }
        )
        _log(
            f"RESULT pull {label}: status-window loop gap (5 s, uploads included) "
            f"{'none seen' if gw is None else f'{gw / 1000:.0f} ms'}; "
            f"late frames {late[-1]['late']} worst {late[-1]['worst_us']} us"
        )
    rtt = sorted(pulls.rtt_ms)
    if rtt:
        _log(
            f"RESULT window round trip p50 {rtt[len(rtt) // 2]:.0f} ms max {rtt[-1]:.0f} ms over {len(rtt)}"
        )
    _log("RESULT json " + json.dumps({"gaps": gaps, "late": late, "fails": FAILS}))
    verdict = "PASS" if not FAILS else "FAIL"
    _log(f"RESULT verdict={verdict} fails={FAILS}")
    return 0 if not FAILS else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER", ""))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "stored_map_whole"))
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE", ""))
    ap.add_argument(
        "--bundle",
        default=os.environ.get(
            "HITL_BUNDLE_RUNFILE", "_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"
        ),
    )
    ap.add_argument("--reboot-wait-s", type=float, default=12.0)
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
