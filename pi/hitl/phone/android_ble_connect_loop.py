"""HITL: a REAL phone's Web Bluetooth connects to a Wi-Fi-connected player, N times.

The D-907 phone soak (80 kiosk visits, Samsung + Chrome on amd-rig) saw two BLE faults a
rig BlueZ central never shows:
  * the first connect failing with HCI 0x3E (11/80 visits) while the DUT never logged the
    link: the phone's CONNECT_IND never reached the C6's link layer (the firmware's
    `[ble] connect_ind` accounting), lost over the air on the bench's congested
    advertising channels (graded `air`, separately from a firmware `rejected`);
  * a link dropped with 0x28 (Instant Passed) on the phone's 7.5 ms connection update
    during service discovery (1 of 242 updates).
This gate drives the SAME path as a visitor, many times in one reservation: one chooser
pick (a real tap), then a page loop of gatt.connect() + getPrimaryService (Chrome runs
discovery, so Android's 7.5 ms discovery lock and its release ride every link) +
disconnect, `--count` times. Every attempt is one connectGatt = one CONNECT_IND.

  orchestrator (default): reserve an android-phone unit, flash + wire-provision its C6
    onto the rig AP, upload a map + effect over wss and keep an owner session polling
    (Wi-Fi busy, like a kiosk), run the loop in-env, then grade the attempts against the
    DUT serial capture (harness/ble_connect_core: air / rejected / phone_nosync / dropped) and the phone's
    logcat (HCI reasons 0x3e / 0x28 / 0x08 on the phone, connection-update statuses).
  --mode loop (in-env): serve the loop page (adb-reversed localhost: a secure context),
    tap "Pick device", pick the DUT in the chooser, wait for the loop, print LOOP_JSON.

    bazel run //pi/hitl/phone:android_ble_connect_loop -- --count 40

Exit 0 when no attempt was rejected by the firmware, no link dropped (DUT or phone side),
and over-the-air losses (`air`) stay under the bench's ceiling (--air-ceiling, default
per bench: ble_connect_core.AIR_CEILING_BY_RIG; the app's connect retry covers them).
Links the phone failed to establish although the DUT answered, or lost before setup
(service discovery) finished (`phone_nosync`: HCI 0x3E, or 0x28 / 0x08 in discovery, with
the DUT's link logged; a phone-controller miss the app retries silently) are counted on
their own, under ble_connect_core.NOSYNC_CEILING, and not as phone-side link drops.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shlex
import sys
import tempfile
import threading
import time
from urllib.parse import quote

PORT = 8766
PIDFILE = "/tmp/android-bleloop-http.pid"
IMPROV_SERVICE = "00467768-6228-2272-4663-277478268000"
PLAYER_SERVICE = "9f5b0000-8a2e-4c1d-9b3a-1f0e2d3c4b5a"

PAGE = """<!doctype html><html><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><title>ble loop</title></head>
<body><button id=pick style="font-size:32px;width:100%;height:260px">Pick device</button>
<pre id=out style="font-size:20px"></pre><script>
const P = new URLSearchParams(location.search);
const N = +P.get('n') || 40, HOLD = +P.get('hold') || 1500, GAP = +P.get('gap') || 1500;
const sleep = ms => new Promise(r => setTimeout(r, ms));
window.__loop = {state: 'idle', attempts: []};
const out = s => { document.getElementById('out').textContent = s; };
document.getElementById('pick').onclick = async () => {
  let dev;
  try {
    dev = await navigator.bluetooth.requestDevice(
      {filters: [{name: P.get('name')}], optionalServices: ['%PLAYER%', '%IMPROV%']});
  } catch (e) { window.__loop.state = 'error'; window.__loop.error = String(e); return; }
  window.__loop.state = 'running'; window.__loop.name = dev.name;
  let drops = 0;
  dev.addEventListener('gattserverdisconnected', () => { drops++; });
  for (let i = 1; i <= N; i++) {
    const t0 = Date.now(); let err = null, svc = null, t1 = 0; const d0 = drops;
    try {
      const server = await dev.gatt.connect(); t1 = Date.now();
      await sleep(200);
      const s = await server.getPrimaryService('%PLAYER%');
      svc = s ? 'ok' : 'none';
    } catch (e) { err = String((e && e.message) || e); }
    const t2 = Date.now();
    // lost: the link went down after connect() resolved and before setup (discovery)
    // finished -- the app retries that silently, like a failed establishment.
    const lost = t1 > 0 && !!err && (drops > d0 || /disconnected/i.test(err));
    const a = {i, t0, t1: t1 || t2, t2, conn: t1 > 0, lost, ok: !err, error: err, svc};
    if (!err) { await sleep(HOLD); a.alive = dev.gatt.connected; }
    window.__loop.attempts.push(a);
    out(i + '/' + N + ' ' + (err || 'ok'));
    try { dev.gatt.disconnect(); } catch (e) {}
    await sleep(GAP);
  }
  window.__loop.drops = drops;
  window.__loop.state = 'done';
};
</script></body></html>
"""

# Phone logcat lines that matter for grading (Chrome's GATT client + the BT stack).
_LOGCAT_KEEP = re.compile(
    r"cr_Bluetooth: (connectGatt|onConnectionStateChange)|onConnectionUpdated|"
    r"bta_gattc_conn_cback|btm_ble_read_remote_features_complete|l2cble_process_conn_update_evt|"
    r"GATTC_Discover|onSearchComplete|l2cu_initialize_fixed_ccb"
)


def page_html() -> str:
    return PAGE.replace("%IMPROV%", IMPROV_SERVICE).replace("%PLAYER%", PLAYER_SERVICE)


def _log(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------- phone logcat grading


def logcat_summary(lines: list[str]) -> dict:
    """Counts from the phone's logcat: link reasons (bta_gattc_conn_cback reason=0x..,
    one per client so de-duplicated by timestamp), Chrome connectGatt calls, connection
    updates by status."""
    reasons: dict[str, int] = {}
    seen_ts: set[tuple[str, str]] = set()
    updates: dict[str, int] = {}
    connects = 0
    for line in lines:
        if "cr_Bluetooth: connectGatt" in line:
            connects += 1
        m = re.search(r"bta_gattc_conn_cback: .* connected=0 .*reason=0x([0-9a-f]+)", line)
        if m:
            key = (line[:18], m.group(1))  # "MM-DD HH:MM:SS.mmm"
            if key not in seen_ts:
                seen_ts.add(key)
                r = "0x" + m.group(1)[-2:]
                reasons[r] = reasons.get(r, 0) + 1
        m = re.search(r"onConnectionUpdated\(\) .* interval=(\d+) .* status=(\d+)", line)
        if m:
            k = f"interval={m.group(1)} status={m.group(2)}"
            updates[k] = updates.get(k, 0) + 1
    return {"connect_gatt": connects, "disc_reasons": reasons, "conn_updates": updates}


# ---------------------------------------------------------------- in-env loop


def run_loop(a) -> int:
    from android_kiosk_visitor import KioskPhone, find_chooser_row

    phone = KioskPhone()
    phone.pidfile = a.pidfile
    result: dict = {"ok": False}
    web = tempfile.mkdtemp(prefix="bleloop-")
    with open(os.path.join(web, "loop.html"), "w") as f:
        f.write(page_html())
    # `adb shell` joins its args into one remote command line: quote the format.
    since = phone._shell("date", "'+%m-%d %H:%M:%S.000'", capture=True).strip()
    wifi_was = ""
    try:
        if a.phone_wifi == "off":
            # Diagnostic: the phone's own 2.4 GHz Wi-Fi off for the loop (the app is
            # served over adb reverse, so nothing needs it); restored in `finally`.
            wifi_was = phone._shell("settings", "get", "global", "wifi_on", capture=True).strip()
            phone._shell("svc", "wifi", "disable")
            time.sleep(3)
        print(f"[bleloop] phone wifi_on={wifi_was or '?'} -> {a.phone_wifi}", flush=True)
        phone.unlock()
        phone.reset_browser()
        phone.grant_scan_permissions()
        phone.ensure_bluetooth()
        phone.dismiss_dialogs()
        phone.serve(web, a.port)
        # Filter the chooser by the DUT's name: the bench has dozens of other C6s
        # advertising, and an unfiltered list pushes ours off-screen.
        url = (
            f"http://localhost:{a.port}/loop.html?n={a.count}&hold={int(a.hold * 1000)}"
            f"&gap={int(a.gap * 1000)}&name={quote(a.fixture)}"
        )
        phone.open_kiosk(url, os.environ.get("HITL_ANDROID_BROWSER", ""))
        # The first chooser after a fresh flash sometimes never lists the DUT (seen on
        # the first pass of a reservation, fine on the next): back out and ask again.
        row = None
        for pick in range(1, 4):
            btn = phone.wait_text("Pick device", 30)
            if not btn:
                raise RuntimeError(
                    f"no 'Pick device' button on the loop page; screen: {phone.visible_text()}"
                )
            phone.tap_node(btn)
            time.sleep(5)
            deadline = time.time() + 45
            while time.time() < deadline and not row:
                row = find_chooser_row(phone.dump(), a.fixture)
                if not row:
                    time.sleep(1.5)
            if row:
                break
            print(
                f"[bleloop] pick {pick}: {a.fixture!r} not in the chooser; screen: {phone.visible_text()}",
                flush=True,
            )
            phone._shell("input", "keyevent", "4")  # back out of the chooser
            time.sleep(2)
        if not row:
            raise RuntimeError(f"{a.fixture!r} never appeared in the Bluetooth chooser")
        phone.tap_node(row)
        time.sleep(1.5)
        confirm = next(
            (
                n
                for n in phone.dump()
                if n.clickable and n.text.strip().lower() in ("pair", "connect")
            ),
            None,
        )
        if not confirm:
            raise RuntimeError("no Pair/Connect button in the chooser after picking the DUT")
        phone.tap_node(confirm)
        # Clock offset: the page stamps attempts with the phone's Date.now().
        t_a = time.time()
        ph = phone._devtools("Date.now()", prefer=(f"http://localhost:{a.port}/",))
        t_b = time.time()
        offset = ((t_a + t_b) / 2) - (ph / 1000.0) if isinstance(ph, (int, float)) else None
        deadline = time.time() + a.count * (a.hold + a.gap + 30) + 120
        state: dict = {}
        while time.time() < deadline:
            got = phone._devtools(
                "JSON.stringify(window.__loop || null)", prefer=(f"http://localhost:{a.port}/",)
            )
            if isinstance(got, str) and got != "null":
                state = json.loads(got)
                if state.get("state") in ("done", "error"):
                    break
            time.sleep(5)
        result = {"ok": state.get("state") == "done", "loop": state, "clock_offset_s": offset}
        if state.get("state") != "done":
            result["error"] = state.get("error") or f"loop state {state.get('state')!r} at timeout"
    except Exception as e:  # noqa: BLE001 — always report
        result = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    finally:
        try:
            # `adb logcat` escapes each argument itself (unlike `adb shell`).
            tflag = ["-T", since] if since else ["-t", "20000"]
            raw = phone._adb(
                "logcat", "-d", "-b", "all", "-v", "threadtime", *tflag, capture=True, timeout=60
            )
        except Exception:  # noqa: BLE001
            raw = ""
        keep = [ln for ln in raw.splitlines() if _LOGCAT_KEEP.search(ln)]
        result["logcat"] = keep[-2000:]
        phone.close(a.port)
        if a.phone_wifi == "off" and wifi_was != "0":
            phone._shell("svc", "wifi", "enable")
    print("LOOP_JSON " + json.dumps(result), flush=True)
    return 0 if result.get("ok") else 1


# ---------------------------------------------------------------- orchestrator


class OwnerSession(threading.Thread):
    """An owner wss session polling hello every `period` s for the loop (Wi-Fi busy)."""

    def __init__(self, url: str, period: float) -> None:
        super().__init__(daemon=True)
        self.url, self.period = url, period
        self.stop = threading.Event()
        self.rpcs = 0

    async def _run(self) -> None:
        from android_kiosk_journey import Owner

        while not self.stop.is_set():
            try:
                o = await Owner.open(self.url)
                try:
                    while not self.stop.is_set():
                        await o.call(
                            {"type": "hello", "client": "ble_loop", "app_version": "1"}, "welcome"
                        )
                        self.rpcs += 1
                        await asyncio.sleep(self.period)
                finally:
                    try:
                        await o.sock.close()
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001 — reopen
                await asyncio.sleep(1.0)

    def run(self) -> None:
        asyncio.run(self._run())


async def _owner_setup(url: str, fxb: bytes) -> str:
    """Map + effect over wss; returns the device name (the chooser row)."""
    import base64

    from android_kiosk_journey import Owner

    o = await Owner.open(url)
    try:
        welcome = await o.call(
            {"type": "hello", "client": "ble_loop", "app_version": "1"}, "welcome"
        )
        leds = [{"id": i, "xyz": [i / 60.0, 0.0, 0.0]} for i in range(60)]
        await o.call(
            {"type": "submit_map", "map": {"map_id": "__bleloop", "led_count": 60, "leds": leds}},
            "result_ready",
            timeout=60,
        )
        await o.call(
            {
                "type": "submit_effect",
                "effect_id": "__bleloop",
                "fxb": base64.b64encode(fxb).decode("ascii"),
                "activate": True,
            },
            "result_ready",
            timeout=60,
        )
        return welcome.get("deviceName") or welcome.get("device_name") or ""
    finally:
        try:
            await o.sock.close()
        except Exception:  # noqa: BLE001
            pass


async def _dut_offline(url: str) -> None:
    from android_kiosk_journey import Owner

    o = await Owner.open(url)
    try:
        await o.call(
            {"type": "set_wifi_policy", "mode": "WIFI_MODE_OFFLINE", "force": True},
            None,
            timeout=10,
        )
    except Exception as e:  # noqa: BLE001 — the link goes down with the radio
        _log(f"[loop] offline policy: {type(e).__name__}")
    finally:
        try:
            await asyncio.wait_for(o.sock.close(), 5)
        except Exception:  # noqa: BLE001
            pass
    await asyncio.sleep(3)


def _discount(counts: dict, n: int, keys: tuple) -> dict:
    """`counts` less up to `n` occurrences taken from `keys`, in order; zeros dropped."""
    out = dict(counts)
    for k in keys:
        take = min(n, out.get(k, 0))
        out[k] = out.get(k, 0) - take
        n -= take
    return {k: v for k, v in out.items() if v}


def grade(result: dict, serial_log: str, air_ceiling: float = 0.0) -> dict:
    import ble_connect_core as core

    loop = result.get("loop") or {}
    off = result.get("clock_offset_s") or 0.0
    attempts = [
        {
            "i": x["i"],
            "t0": x["t0"] / 1000.0 + off,
            "t1": x["t2"] / 1000.0 + off,
            "ok": bool(x.get("ok")),
            "connected": x.get("conn"),
            "setup_lost": x.get("lost"),
            "error": x.get("error"),
        }
        for x in loop.get("attempts") or []
    ]
    cl = core.classify(attempts, serial_log)
    g = core.grade(cl, air_ceiling)
    lc = logcat_summary(result.get("logcat") or [])
    g["phone"] = lc
    # Established links the phone lost (0x08 supervision, 0x28 instant passed, 0x22 LL
    # response timeout, ...). 0x3e / 0xff are failed establishments, already graded per
    # attempt above; 0x13 / 0x16 are the loop's own closes.
    drops = {
        r: n for r, n in lc["disc_reasons"].items() if r not in ("0x16", "0x13", "0x3e", "0xff")
    }
    bad_updates = {k: n for k, n in lc["conn_updates"].items() if not k.endswith("status=0")}
    # Links lost during setup are graded per attempt (phone_nosync): the phone logs each as
    # one lost link (0x28 instant passed: it never saw the DUT ack its 7.5 ms update; or
    # 0x08), and may log that update as failed. Take one of each per setup loss.
    setup_lost = sum(1 for a in attempts if a.get("setup_lost") is True)
    g["phone_setup_losses"] = setup_lost
    drops = _discount(drops, setup_lost, ("0x28", "0x08", "0x22"))
    bad_updates = _discount(bad_updates, setup_lost, ("interval=6 status=40",))
    g["phone_drops"] = drops
    g["bad_updates"] = bad_updates
    if drops:
        g["problems"].append(
            f"phone lost established links {drops} (0x28 = instant passed, 0x08 = supervision)"
        )
    if bad_updates:
        g["problems"].append(f"connection updates failed on the phone: {bad_updates}")
    if not result.get("ok"):
        g["problems"].append(f"loop: {result.get('error')}")
    # Service discovery per link (connect resolved -> getPrimaryService answered, less the
    # page's 200 ms settle): Android runs it at 7.5 ms with the link's connection updates
    # in flight, the phase where the D-907 soak lost a link (0x28).
    disc = [
        round((x["t2"] - x["t1"] - 200) / 1000.0, 3)
        for x in loop.get("attempts") or []
        if x.get("ok") and x.get("t1") and x.get("t2")
    ]
    g["discovery_max_s"] = max(disc) if disc else None
    g["discovery_median_s"] = sorted(disc)[len(disc) // 2] if disc else None
    g["verdict"] = "FAIL" if g["problems"] else "PASS"
    g["attempts_detail"] = cl
    return g


def orchestrate(a) -> int:
    import android_journeys as aj
    import phone_pool
    from android_kiosk_journey import compile_fx
    from hitl_client import _host_of
    from provision import dut_target

    fxb = compile_fx("void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.25, 0.1); }\n")
    kwargs = phone_pool.reservation_kwargs(
        phone_pool.ANDROID, dict(os.environ), server=a.server, unit=a.unit, owner=a.owner
    )
    res, facts = phone_pool.acquire(phone_pool.ANDROID, kwargs, needs_wifi=True, ssid=a.wifi_ssid)
    result: dict = {"ok": False, "error": "the loop never ran"}
    owner = None
    try:
        a.wifi_ssid, a.wifi_pass = phone_pool.resolve_wifi(
            _host_of(res.server or ""),
            facts,
            a.wifi_ssid,
            a.wifi_pass,
            phone_pool.read_session_psk(res),
            lane=phone_pool.ANDROID,
        )
        sess = aj.session_for(res, facts)
        if sess.darwin:
            raise SystemExit("android_ble_connect_loop runs on a Linux android-phone unit")
        if a.target_name:
            # Diagnostic: loop against another C6 in the phone's BLE range (one the caller
            # reserved and captures), leaving this unit's own C6 alone. No Wi-Fi, no owner
            # session on the target: compare it with --dut-wifi offline on the unit's C6.
            aj._ship(res, include_flash=False, sess=sess)
            _log(f"[loop] target {a.target_name!r} (not this unit's C6; no owner session)")
            result = _phone_loop(res, sess, a, a.target_name)
            return _finish(res, result, a)
        aj._ship(res, include_flash=True, sess=sess)
        boot = aj._flash(res, a.monitor_seconds, sess=sess)
        if a.dut_wifi == "unprovisioned":
            # Diagnostic: the unit's own C6 freshly erased, never provisioned (Improv
            # advertising, no Wi-Fi), the same state as a --target-name board.
            name = advertised_name(boot)
            if not name:
                raise SystemExit("the DUT's boot log names no BLE advertisement")
            _log(f"[loop] DUT unprovisioned, advertising {name!r}; no owner session")
            result = _phone_loop(res, sess, a, name)
            return _finish(res, result, a)
        redirect = aj._provision(res, a.wifi_ssid, a.wifi_pass, a.prov_timeout, sess)
        host, _ = dut_target(redirect, "wss")
        with res.forward(host, 443) as port:
            url = f"wss://127.0.0.1:{port}/ws"
            name = asyncio.run(_owner_setup(url, fxb))
            _log(f"[loop] DUT advertises {name!r}; owner session polling every {a.wss_period:g}s")
            if a.dut_wifi == "offline":
                # Diagnostic: the DUT's Wi-Fi radio off (offline policy: MAC asleep, no
                # RF), so BLE owns the radio; no owner session.
                asyncio.run(_dut_offline(url))
                _log("[loop] DUT Wi-Fi policy -> offline")
            else:
                owner = OwnerSession(url, a.wss_period)
                owner.start()
            result = _phone_loop(res, sess, a, name)
            if owner:
                owner.stop.set()
                owner.join(timeout=15)
    except SystemExit as e:
        result = {"ok": False, "error": str(e)}
    finally:
        if not res_released(res):
            res.release()
    return _finish(res, result, a)


def res_released(res) -> bool:
    return getattr(res, "id", None) is None


def _phone_loop(res, sess, a, name: str) -> dict:
    """Run the in-env loop against the device advertising `name`; its LOOP_JSON result."""
    import android_journeys as aj

    env = f"PYTHONPATH={sess.phone_dir} HITL_ANDROID_BROWSER={shlex.quote(aj.DEFAULT_BROWSER)} "
    pin = os.environ.get("HITL_ANDROID_PIN", "") or aj._dotenv_value("HITL_ANDROID_PIN")
    if pin:
        env += f"HITL_ANDROID_PIN={shlex.quote(pin)} "
    proc = res.ssh(
        f"cd {sess.phone_dir} && {env}python3 android_ble_connect_loop.py --mode loop "
        f"--fixture {shlex.quote(name)} --count {a.count} --hold {a.hold:g} --gap {a.gap:g} "
        f"--phone-wifi {a.phone_wifi}",
        capture=True,
        timeout=a.count * (a.hold + a.gap + 40) + 600,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    for ln in out.splitlines():
        if ln.startswith("[bleloop]"):
            _log(ln[:600])
    line = next((x for x in reversed(out.splitlines()) if x.startswith("LOOP_JSON ")), "")
    return json.loads(line[len("LOOP_JSON ") :]) if line else {"ok": False, "error": out[-600:]}


_ADVERTISING = re.compile(r'\[ble\] advertising "([^"]+)"')


def advertised_name(boot_log: str) -> str:
    """The BLE name the DUT's boot log says it advertises ('' when none)."""
    m = _ADVERTISING.findall(boot_log or "")
    return m[-1] if m else ""


def target_serial_log(path: str) -> str:
    """The target's serial capture (--target-serial-log): lines stamped `HH:MM:SS.mmmZ` on
    the rig clock like the reservation's own capture; '' when missing (every link then
    grades as `air`, which the RESULT line makes obvious)."""
    try:
        with open(path, errors="replace") as f:
            return f.read()
    except OSError as e:
        _log(f"[loop] target serial log unreadable: {e}")
        return ""


def _finish(res, result: dict, a) -> int:
    from hitl_client import _host_of

    if not res_released(res):
        res.release()
    if a.target_name:
        log = target_serial_log(a.target_serial_log) if a.target_serial_log else ""
    else:
        log = "\n".join(res.serial_logs.values()) if res.serial_logs else ""
    import ble_connect_core as core

    ceiling = core.air_ceiling_for(_host_of(res.server or ""), a.air_ceiling)
    g = grade(result, log, ceiling)
    out_dir = os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or os.environ.get("HITL_SERIAL_LOG_DIR")
    if out_dir:
        with open(os.path.join(out_dir, "phone_ble_loop_logcat.txt"), "w") as f:
            f.write("\n".join(result.get("logcat") or []))
        with open(os.path.join(out_dir, "phone_ble_loop_attempts.json"), "w") as f:
            json.dump({k: v for k, v in result.items() if k != "logcat"}, f)
    for x in g["attempts_detail"]:
        if x["cls"] != "ok":
            _log(f"  attempt {x['i']}: {x['cls']} — {x.get('error')}")
    _log(
        "BLE_LOOP_JSON "
        + json.dumps({k: v for k, v in g.items() if k != "attempts_detail"}, default=str)
    )
    _log(
        f"RESULT unit={res._unit} attempts={g['attempts']} ok={g['ok']} air={g['air']} "
        f"(ceiling {g['air_ceiling']:.0%}) "
        f"rejected={g['rejected']} phone_nosync={g['phone_nosync']} dropped={g['dropped']} "
        f"phone_drops={g['phone_drops']} "
        f"discovery_max_s={g['discovery_max_s']} updates={g['phone']['conn_updates']} "
        f"verdict={g['verdict']}"
    )
    for p in g["problems"]:
        _log(f"  PROBLEM: {p}")
    if g["verdict"] != "PASS" and log:
        _log("----- DUT serial log (tail) -----")
        _log(log[-8000:])
    return 0 if g["verdict"] == "PASS" else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--mode", choices=("run", "loop"), default="run")
    ap.add_argument("--server", default="")
    ap.add_argument("--unit", default="")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "android-ble-loop")
    ap.add_argument("--wifi-ssid", default=os.environ.get("HITL_WIFI_SSID") or "")
    ap.add_argument("--wifi-pass", default=os.environ.get("HITL_WIFI_PASS") or "")
    ap.add_argument("--monitor-seconds", type=float, default=8.0)
    ap.add_argument("--prov-timeout", type=float, default=240.0)
    ap.add_argument("--count", type=int, default=40)
    ap.add_argument("--hold", type=float, default=1.5)
    ap.add_argument("--gap", type=float, default=1.5)
    ap.add_argument("--wss-period", type=float, default=0.5)
    ap.add_argument(
        "--dut-wifi",
        choices=("on", "offline", "unprovisioned"),
        default="on",
        help="diagnostic: the DUT's Wi-Fi offline (BLE owns the radio) for the loop; "
        "unprovisioned: never provisioned (erased, Improv advertising, no owner session)",
    )
    ap.add_argument(
        "--air-ceiling",
        type=float,
        default=(
            float(os.environ["HITL_BLE_AIR_CEILING"])
            if os.environ.get("HITL_BLE_AIR_CEILING")
            else None
        ),
        help="max fraction of attempts lost over the air (default: per bench, "
        "harness/ble_connect_core.AIR_CEILING_BY_RIG)",
    )
    ap.add_argument("--fixture", default="", help="(loop mode) the chooser row name")
    ap.add_argument(
        "--target-name",
        default="",
        help="diagnostic: loop against the C6 advertising this name (one you reserved, in "
        "the phone's BLE range) instead of the unit's own C6, which is left alone",
    )
    ap.add_argument(
        "--target-serial-log",
        default="",
        help="with --target-name: the target's serial capture, lines stamped HH:MM:SS.mmmZ "
        "on the rig clock (grading needs its link lines)",
    )
    ap.add_argument(
        "--phone-wifi",
        choices=("asis", "off"),
        default="asis",
        help="diagnostic: the phone's Wi-Fi off for the loop (restored after)",
    )
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--pidfile", default=PIDFILE)
    a = ap.parse_args()
    return run_loop(a) if a.mode == "loop" else orchestrate(a)


if __name__ == "__main__":
    sys.exit(main())
