"""Android kiosk visitor journey (loop/kiosk spec PR 6): a visitor scans the kiosk QR
on the REAL bench phone and plays with a REAL kiosk-v2 C6, no human.

  1. Reserve any `android-phone` unit (amd-rig's c6-a + Samsung, or a hitl-rig-mac-2
     Motorola + its C6), ship the phone harness + web app (+ the netstack flash
     bundle), flash the C6 and wire-provision it onto the rig's AP (android_journeys.py's
     steps, in a Linux rig container or a Mac session).
  2. Owner side, over a tunnelled wss from here: two stored effects (__calm, __warm),
     the attract effect on deck A, then set_kiosk_config{enabled, rotate_guest_pass,
     kiosk_effects [__calm, __warm]}: the reply carries the guest pass + generation.
  3. Visitor side, on the phone (android_kiosk_visitor.py over ssh): the kiosk link opens
     in Chrome as a VIEW intent (what the QR scan does), "Tap to connect", the DUT is
     picked in the OS Bluetooth chooser, the visitor controls show.
  4. Tap the "__warm" tile -> the owner connection sees deck B load __warm and the
     crossfade glide to B (the 1.5 s visitor fade).
  5. Tap "Back to the show" -> the crossfade returns to the attract deck.
  6. "Exit to the full app".

The DUT serial console is captured by the reservation (hitl_client's non-resetting
serial capture) for the whole run, saved with the test outputs (or $HITL_SERIAL_LOG_DIR)
at release, and its tail printed on a FAIL. The phone's logcat for the run (every
buffer) lands next to it as android_phone_logcat.log. A missing `kiosk_pass`
feature (firmware without kiosk v2) is a FAIL, never a skip.

    bazel run //pi/hitl/phone:android_kiosk_journey
    bazel run //pi/hitl/phone:android_kiosk_journey -- --no-flash
"""

from __future__ import annotations

import argparse
import asyncio
import os
import shlex
import ssl
import subprocess
import sys
import tempfile
import time

import android_journeys as aj

SECRET = "hitl-kiosk-owner"
CALM = """uniform float level : 0.0 .. 1.0 = 0.4;
void update() {}
vec3 shade(Led led) { return vec3(0.0, 0.0, level); }
"""
WARM = """uniform float level : 0.0 .. 1.0 = 0.5;
void update() {}
vec3 shade(Led led) { return vec3(level, level * 0.4, 0.0); }
"""
ATTRACT = """void update() {}
vec3 shade(Led led) { return vec3(0.0, 0.3, 0.0); }
"""
LEDS = 30


def _log(msg: str) -> None:
    print(msg, flush=True)


def compile_fx(src: str) -> bytes:
    exe = os.environ.get("HITL_FX_COMPILE") or aj._runfile("_main/fx_compiler/fx_compile")
    if not exe:
        raise SystemExit("fx_compile not found in runfiles (//fx_compiler:fx_compile data dep)")
    with tempfile.TemporaryDirectory() as d:
        sp, op = os.path.join(d, "e.fx"), os.path.join(d, "e.fxb")
        with open(sp, "w") as f:
            f.write(src)
        subprocess.run([exe, sp, op], check=True)
        with open(op, "rb") as f:
            return f.read()


class Owner:
    """The owner's wss connection to the DUT (flat dicts via pi/server proto_wire)."""

    def __init__(self, sock) -> None:
        from server import proto_wire

        self.pw = proto_wire
        self.sock = sock

    @classmethod
    async def open(cls, url: str, settle_s: float = 60) -> "Owner":
        """Dial the DUT's wss (self-signed), retrying while a just-provisioned netstack
        re-LISTENs after its lease."""
        import websockets

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        deadline = time.monotonic() + settle_s
        while True:
            try:
                # max_queue=None: held open across the visit, so unread pushes must never
                # pause reading (which would also starve the keepalive pongs).
                return cls(
                    await websockets.connect(
                        url, max_size=2**22, max_queue=None, ssl=ctx, open_timeout=20
                    )
                )
            except (OSError, asyncio.TimeoutError, websockets.exceptions.WebSocketException) as e:
                if time.monotonic() >= deadline:
                    raise SystemExit(f"FAIL: the DUT wss never answered: {e!r}")
                _log(f"[owner] wss not up yet ({type(e).__name__}); retrying")
                await asyncio.sleep(1.5)

    async def call(self, flat: dict, expect: str | None, timeout: float = 15) -> dict:
        await self.sock.send(self.pw.encode_client(flat))
        t_end = time.monotonic() + timeout
        while True:
            raw = await asyncio.wait_for(self.sock.recv(), max(0.1, t_end - time.monotonic()))
            msg = self.pw.decode_server(raw)
            t = msg.get("type")
            if t == "kiosk_status" and msg.get("event", "KIOSK_EVENT_NONE") != "KIOSK_EVENT_NONE":
                continue  # a push, not our reply
            if expect is None or t == expect or t == "error":
                return msg

    async def crossfade(self) -> float:
        w = await self.call(
            {"type": "hello", "client": "kiosk-owner", "app_version": "1"}, "welcome"
        )
        return float(w.get("crossfade") or 0.0)

    async def deck_effect(self, deck: int) -> str:
        r = await self.call({"type": "get_effect_uniforms", "deck": deck}, "effect_uniforms")
        return str(r.get("effectId") or "")


async def owner_setup(url: str, fxb: dict[str, bytes]) -> dict:
    """Stored effects + attract + kiosk on with a fresh guest pass. Returns
    {fixture, mac, pass, gen} or raises SystemExit with why."""
    import base64

    o = await Owner.open(url)
    try:
        w = await o.call({"type": "hello", "client": "kiosk-owner", "app_version": "1"}, "welcome")
        feats = w.get("features") or []
        if "kiosk_pass" not in feats:
            raise SystemExit(
                f"FAIL: the DUT firmware has no kiosk v2 visitors ('kiosk_pass' not in {feats}); "
                "flash a bundle with the kiosk firmware (loop/kiosk PR 3)"
            )
        leds = [{"id": i, "xyz": [i / (LEDS - 1), 0.0, 0.0]} for i in range(LEDS)]
        await o.call(
            {"type": "submit_map", "map": {"map_id": "__kiosk", "led_count": LEDS, "leds": leds}},
            "result_ready",
        )
        for eid in ("__calm", "__warm"):
            r = await o.call(
                {
                    "type": "submit_effect",
                    "effect_id": eid,
                    "fxb": base64.b64encode(fxb[eid]).decode(),
                    "store": True,
                },
                None,
            )
            if r.get("type") == "error":
                raise SystemExit(f"FAIL: storing {eid}: {r}")
        r = await o.call(
            {
                "type": "submit_effect",
                "effect_id": "__attract",
                "fxb": base64.b64encode(fxb["attract"]).decode(),
                "activate": True,
            },
            "result_ready",
        )
        if r.get("type") != "result_ready":
            raise SystemExit(f"FAIL: attract effect: {r}")
        s = await o.call(
            {
                "type": "set_kiosk_config",
                "enabled": True,
                "idle_timeout_s": 120,
                "owner_secret": SECRET,
                "rotate_guest_pass": True,
                "visitor_ai": False,
                "kiosk_effects": {"effect_ids": ["__calm", "__warm"]},
            },
            "kiosk_status",
        )
        pass_b64 = s.get("guestPass") or ""
        if s.get("type") != "kiosk_status" or not pass_b64:
            raise SystemExit(f"FAIL: set_kiosk_config gave no guest pass: {s}")
        return {
            "fixture": w.get("deviceName") or "",
            "mac": w.get("mac") or "",
            "pass": pass_b64,
            "gen": int(s.get("guestPassGen") or 0),
        }
    finally:
        try:
            await asyncio.wait_for(o.sock.close(), 10)
        except Exception:  # noqa: BLE001
            pass


async def wait_for(check, want: str, timeout: float) -> str:
    """Poll `check()` (a coroutine returning (ok, seen)) until ok; '' or the last seen."""
    t_end = time.monotonic() + timeout
    seen = ""
    while time.monotonic() < t_end:
        ok, seen = await check()
        if ok:
            return ""
        await asyncio.sleep(0.5)
    return f"{want} (last seen: {seen})"


def phone(res, args: str, timeout: float = 240, sess: aj.Session = aj.LINUX) -> str:
    """One android_kiosk_visitor.py step in-env; '' or why it failed."""
    env = (
        f"PYTHONPATH={sess.phone_dir} HITL_WEB_DIST={sess.root}/web/dist "
        f"HITL_ANDROID_BROWSER={shlex.quote(aj.DEFAULT_BROWSER)} "
    )
    pin = os.environ.get("HITL_ANDROID_PIN", "") or aj._dotenv_value("HITL_ANDROID_PIN")
    if pin:
        env += f"HITL_ANDROID_PIN={shlex.quote(pin)} "
    proc = res.ssh(
        f"cd {sess.phone_dir} && {env}python3 android_kiosk_visitor.py {args}",
        capture=True,
        timeout=timeout,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    for line in out.splitlines():
        _log(f"[phone] {line}")
    if proc.returncode != 0 or "[kiosk-ui] OK" not in out:
        fails = [line for line in out.splitlines() if "[kiosk-ui] FAIL" in line]
        return fails[-1] if fails else f"exit {proc.returncode}"
    return ""


def journey(
    res, owner_url: str, setup: dict, sess: aj.Session = aj.LINUX, port: int = 8765
) -> list[str]:
    """Steps 3-6; returns the failures (empty = PASS)."""
    return asyncio.run(_journey(res, owner_url, setup, sess, port))


def app_port(res, sess: aj.Session) -> int:
    """The local port the visitor's app is served (and adb-reversed) on. A container
    rig has its own loopback; a Mac session shares the host's with the bench's other
    Android unit, so it takes a free one."""
    if not sess.darwin:
        return 8765
    py = "import socket; s = socket.socket(); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1])"
    out = res.ssh(f"python3 -c {shlex.quote(py)}", capture=True, timeout=30).stdout or ""
    return int(out.strip().splitlines()[-1])


async def _journey(res, owner_url: str, setup: dict, sess: aj.Session, port: int) -> list[str]:
    from android_kiosk_visitor import kiosk_url

    url = kiosk_url(port, setup["fixture"], setup["mac"], setup["pass"], setup["gen"], "HITL kiosk")
    _log(f"[kiosk] visitor link for {setup['fixture']!r} (gen {setup['gen']}, pass not logged)")
    # The app server's port + pidfile, under this reservation's own dir (shared /tmp
    # on a Mac bench).
    where = f"--port {port} --pidfile {sess.root}/kiosk-http.pid"

    async def step(args: str, timeout: float = 240) -> str:
        # In a worker thread, so the owner's socket keeps being serviced meanwhile.
        return await asyncio.to_thread(phone, res, f"{args} {where}", timeout, sess)

    # The owner's wss is opened BEFORE the visitor connects and held for the whole visit.
    # Opening it mid-visit (it used to be dialled just before the tile tap) puts a TLS
    # handshake on the C6 while the phone's BLE link is up, and the C6 drops that link
    # (disc 0x16, or a 0x08 supervision timeout) during the handshake. The page then
    # reconnects and re-runs its visitor hello (~10 s), and the tap landed late or not
    # at all: "deck B '' / crossfade 0.00" with the 8 s window gone.
    o = await Owner.open(owner_url)
    fails: list[str] = []
    try:
        why = await step(
            f"--mode open --fixture {shlex.quote(setup['fixture'])} --url {shlex.quote(url)} "
            f"--timeout 60 --shot {sess.root}/kiosk-open.png"
        )
        if why:
            return [f"connect: {why}"]
        why = await step("--mode tap --text __warm --timeout 30")
        if why:
            return [f"tile: {why}"]

        async def loaded() -> tuple[bool, str]:
            eff, xf = await o.deck_effect(1), await o.crossfade()
            return eff == "__warm" and xf > 0.95, f"deck B {eff!r}, crossfade {xf:.2f}"

        miss = await wait_for(loaded, "deck B = __warm, crossfade at B", 8)
        if miss:
            fails.append(f"tile load + crossfade: {miss}")
        else:
            _log("[kiosk] PASS tile: deck B loaded __warm and the crossfade glided to B")
        why = await step("--mode tap --text 'Back to the show' --timeout 20")
        if why:
            fails.append(f"back: {why}")
        else:

            async def back() -> tuple[bool, str]:
                xf = await o.crossfade()
                return xf < 0.05, f"crossfade {xf:.2f}"

            miss = await wait_for(back, "crossfade back on the show deck", 8)
            if miss:
                fails.append(f"back to the show: {miss}")
            else:
                _log("[kiosk] PASS back: the show is back on deck A")
        why = await step(
            "--mode tap --text 'Exit to the full app' --timeout 20 "
            f"--shot {sess.root}/kiosk-exit.png"
        )
        if why:
            fails.append(f"exit: {why}")
        return fails
    finally:
        # Always close (a failed open too): no live kiosk page left holding the DUT's link.
        await step("--mode close", timeout=60)
        try:
            await asyncio.wait_for(o.sock.close(), 10)
        except Exception:  # noqa: BLE001
            pass


SHOTS = ("kiosk-open.png", "kiosk-exit.png")


def _save_shots(res, sess: aj.Session) -> None:
    """Copy the phone screenshots the steps took (--shot) to $TEST_UNDECLARED_OUTPUTS_DIR,
    so a FAIL comes with what the phone showed. Best-effort, before the release wipes
    the reservation's dir."""
    out_dir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR")
    if not out_dir:
        return
    for name in SHOTS:
        try:
            proc = subprocess.run(
                res._ssh_base() + [f"{res.user}@{res.host}", f"cat {sess.root}/{name}"],
                capture_output=True,
                timeout=60,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if proc.returncode == 0 and proc.stdout.startswith(b"\x89PNG"):
            path = os.path.join(out_dir, f"{res.id}-{name}")
            with open(path, "wb") as f:
                f.write(proc.stdout)
            _log(f"[kiosk] phone screenshot -> {path}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--server",
        default="",
        help="pin one daemon (else $HITL_ANDROID_SERVER / $HITL_SERVER; unset = any rig "
        "with a free android-phone unit)",
    )
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "android-kiosk")
    ap.add_argument(
        "--unit",
        default="",
        help="pin a unit by name (else $HITL_ANDROID_UNIT / $HITL_DEVICE; unset = any "
        "android-phone unit)",
    )
    ap.add_argument("--wifi-ssid", default=aj.DEFAULT_SSID)
    ap.add_argument("--wifi-pass", default=aj.DEFAULT_PSK)
    ap.add_argument("--no-flash", action="store_true", help="keep c6-a's firmware")
    ap.add_argument("--monitor-seconds", type=float, default=8.0)
    ap.add_argument("--prov-timeout", type=float, default=240.0)
    ap.add_argument("--sku", default="", help=argparse.SUPPRESS)
    ap.add_argument("--require-caps", default="", help=argparse.SUPPRESS)
    args = ap.parse_args()
    fxb = {"__calm": compile_fx(CALM), "__warm": compile_fx(WARM), "attract": compile_fx(ATTRACT)}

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
    fails: list[str] = []
    since = aj.phone_clock(res)
    try:
        args.wifi_ssid, args.wifi_pass = phone_pool.resolve_wifi(
            _host_of(res.server or ""),
            facts,
            args.wifi_ssid,
            args.wifi_pass,
            phone_pool.read_session_psk(res),
            lane=phone_pool.ANDROID,
        )
        sess = aj.session_for(res, facts)
        aj._ship(res, include_flash=not args.no_flash, sess=sess)
        if not args.no_flash:
            aj._flash(res, args.monitor_seconds, sess=sess)
        redirect = aj._provision(res, args.wifi_ssid, args.wifi_pass, args.prov_timeout, sess)
        host, _port = dut_target(redirect, "wss")
        with res.forward(host, 443) as port:
            owner_url = f"wss://127.0.0.1:{port}/ws"
            setup = asyncio.run(owner_setup(owner_url, fxb))
            fails = journey(res, owner_url, setup, sess, app_port(res, sess))
    except SystemExit as e:
        fails = [str(e)]
    finally:
        _save_shots(res, sess)
        aj.save_phone_logcat(res, since)
        res.release()  # fetches + saves the DUT serial log
    if fails:
        tail = res.serial_tail()
        for line in tail.splitlines():
            _log(f"[dut] {line}")
    for f in fails:
        _log(f"[kiosk] FAIL {f}")
    if fails:
        return 1
    _log("[kiosk] PASS android kiosk visitor journey")
    return 0


if __name__ == "__main__":
    sys.exit(main())
