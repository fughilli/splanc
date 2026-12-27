"""PR #1931 visit: a whole-mesh change refused as busy is sent again by the app (no toast).

Two C6 lamps of one rig on the RELEASED firmware (pass --bundle the release asset, e.g.
esp32c6-netstack-1.19.5.tar), the real web app in headless Chromium (Playwright), one run per
--web payload (default: this tree's //web:ios_payload; add `old=<app-v1.22.0 webapp tarball
or dir>` for the comparison). The harness reads only the lamps' serial consoles while the app
holds them (a fixture takes one wss client), and their uniforms over its own wss only after
the app's page is closed.

Per run:
  reset     MESH LEAVE on both lamps (the previous run's mesh, if any)
  app       a fresh browser profile: connect to a; Device ▸ Mesh ▸ "Create a mesh" with b
            (a = the gateway, the app holds the mesh admin grant); "Control the whole mesh" on
  effect    meshStorm typed into the effect editor and pushed: both lamps load it
  baseline  every uniform slider let go at mid-range with both lamps up (committed sets)
  cut       b vanishes unannounced: esptool parks it in the ROM download loop (radio off, no
            goodbye: ctrl soak's hard_off / mesh_gateway's absent-member cut)
  changes   --changes committed slider changes (input + change: a drag let go), round-robin
            over the sliders, --gap-ms apart: the gateway's 4 op slots fill (b never answers;
            an op waits 2 s), so later sends are refused MESH_SEND_BUSY
            (`[mesh] gw send op=N refused err=4` on a's serial)
  back      --hold-s after the last change b is reset into its app (cold boot) and rejoins
  observe   --observe-s after the last change (past the app's 5 s give-up): the toasts the page
            showed (a MutationObserver on .k-toast), the Events entries (IndexedDB), the
            sliders' final values
  readback  the page closed: each lamp's deck-A uniforms over the harness's own wss
            (get_effect_uniforms), against the app's final slider values
  leave     MESH LEAVE on both (the rig as found)

Verdict per run (mesh_busy_app_core.verdict): NOT_TRIGGERED when a's serial shows no busy
refusal; PASS iff every uniform's last value is on both lamps and no toast showed; else FAIL.
Writes results.json + results.md to --out. Exit 0 iff every run named in --must-pass passed.

    bazel run //pi/hitl/harness:mesh_busy_app -- --server http://<rig>:8087 \\
        --units <c6-a> <c6-b> --bundle /abs/esp32c6-netstack-1.19.5.tar \\
        --web fix --web old=/abs/splanc-webapp-1.22.0.tar.gz --out /tmp/busy_visit
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import tarfile
import threading
import time
from contextlib import ExitStack
from pathlib import Path

from hitl_mesh_app_e2e import UNIFORM_SLIDER, App, _chromium, _layout
from hitl_mesh_apply_at_skew import TimeDut, lease_all
from hitl_mesh_smoke import _load_effect, _wait_lease
from hitl_mesh_spike import _flash, _runfile
from mesh_app_e2e_core import unlocks
from mesh_busy_app_core import (
    busy_count,
    compare,
    lamp_uniforms,
    markdown,
    plan_values,
    refusals,
    verdict,
)
from mesh_gang import acquire_gang
from mesh_join_admin_core import membership
from provision import ble_advertising

_HERE = os.path.dirname(os.path.abspath(__file__))
LABELS = "ab"
DESKTOP = {"width": 1280, "height": 800}
DEFAULT_WEB = "_main/web/ios_payload"

# Every toast the page shows (they live 2.6 s): text, error or not, page clock.
TOASTS_JS = (
    "(() => { window.__toasts = []; const seen = new WeakSet();"
    " const scan = () => document.querySelectorAll('.k-toast').forEach(t => {"
    "  if (seen.has(t)) return; seen.add(t);"
    "  window.__toasts.push({at: Date.now(), text: t.textContent || '',"
    "   error: t.classList.contains('k-toast--err')}); });"
    " new MutationObserver(scan).observe(document, {subtree: true, childList: true,"
    "  characterData: true}); })();"
)

# The editor's uniform sliders: raw uniform name (the row's title), range, value.
SLIDERS_JS = (
    "() => [...document.querySelectorAll('.upanel-grid input[type=range]')].map(el => {"
    " const row = el.closest('.upanel-row');"
    " const n = row ? row.querySelector('.upanel-name') : null;"
    " return { name: n ? (n.title || n.textContent || '') : (el.getAttribute('aria-label') || ''),"
    "  min: Number(el.min), max: Number(el.max), step: el.step, value: Number(el.value) }; })"
)

# Let a slider go at `v`: the input event of the drag, then the change event of the release.
SET_JS = (
    "(el, v) => { el.value = String(v);"
    " el.dispatchEvent(new Event('input', {bubbles: true}));"
    " el.dispatchEvent(new Event('change', {bubbles: true})); return Number(el.value); }"
)

# The lamps' Events (store/deviceEvents.ts: DB splanc-device-events, store devices). Read
# only once the app has opened it (opening a missing DB here would create it storeless).
EVENTS_JS = (
    "() => new Promise(res => { let r; try { r = indexedDB.open('splanc-device-events'); }"
    " catch (e) { return res([]); }"
    " r.onerror = () => res([]);"
    " r.onsuccess = () => { const db = r.result;"
    "  if (!db.objectStoreNames.contains('devices')) { db.close(); return res([]); }"
    "  const q = db.transaction(['devices'], 'readonly').objectStore('devices').getAll();"
    "  q.onsuccess = () => { db.close(); res(q.result || []); };"
    "  q.onerror = () => { db.close(); res([]); }; }; })"
)

ESPTOOL = "esptool --chip esp32c6 -p /dev/ttyACM0 --before default_reset --after {a} {c}"


def _log(msg: str) -> None:
    print(f"[mesh_busy_app] {msg}", flush=True)


def _web_dir(spec: str, out: str, label: str) -> Path:
    """A web payload: a directory with index.html, or a release webapp tarball (extracted)."""
    p = Path(_runfile(spec))
    if p.is_dir():
        return p
    if p.is_file() and (p.name.endswith(".tar.gz") or p.name.endswith(".tgz")):
        dest = Path(out) / f"web-{label}"
        if not (dest / "index.html").exists():
            dest.mkdir(parents=True, exist_ok=True)
            with tarfile.open(p) as tf:
                if hasattr(tarfile, "data_filter"):
                    tf.extractall(dest, filter="data")
                else:  # an older 3.11 point release: our own release asset
                    tf.extractall(dest)
        return dest
    raise SystemExit(f"[mesh_busy_app] --web {label}: {spec} is not a directory or .tar.gz")


def _webs(specs: list[str] | None) -> list[tuple[str, str]]:
    out = []
    for s in specs or ["fix"]:
        label, _, path = s.partition("=")
        out.append((label, path or DEFAULT_WEB))
    return out


async def _read_uniforms(ws_url: str) -> dict:
    """hello, then get_effect_uniforms (deck A) on the harness's own wss."""
    from hitl_led_capture import _connect_ws
    from hitl_led_timing import _rpc, _ssl_ctx

    sock = await _connect_ws(ws_url, _ssl_ctx(ws_url), 30.0)
    async with sock:
        await _rpc(
            sock, {"type": "hello", "client": "mesh_busy_app", "app_version": "1"}, "welcome"
        )
        return await _rpc(sock, {"type": "get_effect_uniforms", "deck": 0}, "effect_uniforms")


def run(args: argparse.Namespace) -> int:
    os.makedirs(args.out, exist_ok=True)
    shots = Path(args.out) / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    webs = [(label, _web_dir(spec, args.out, label)) for label, spec in _webs(args.web)]
    bundle = _runfile(args.bundle) if args.bundle else None
    if not bundle and not args.skip_flash:
        raise SystemExit("[mesh_busy_app] --bundle (the released firmware tar) or --skip-flash")
    with open(_runfile(args.fxb), "rb") as fh:
        tint = fh.read()
    with open(_runfile(args.effect_src), encoding="utf-8") as fh:
        effect_src = fh.read()
    lg = _layout()
    shipped = [os.path.join(_HERE, "mesh_serial_bridge.py")]
    record: dict = {"args": {k: str(v) for k, v in vars(args).items()}, "runs": []}
    t_start = time.time()
    duts: list[TimeDut] = []

    def wait_line(d: TimeDut, pattern: str, since: int, timeout: float) -> str | None:
        try:
            return d.wait_raw(pattern, timeout, since)
        except TimeoutError:
            return None

    def info(d: TimeDut) -> dict:
        m = d.mark()
        d.send("MESH INFO")
        if not wait_line(d, r"\[mesh\] infoend", m, 8.0):
            return {}
        return membership(d.since(m))

    with ExitStack() as stack:
        for i, r in enumerate(
            acquire_gang(stack, args.units or [None, None], args.server, args.owner)
        ):
            _log(f"reserved {r._unit} ({r.id})")
            d = TimeDut(r, LABELS[i], args.out)
            d.url = ""
            stack.callback(d.close)
            duts.append(d)
        a, b = duts
        wifi = a.res.wifi()
        if not wifi:
            raise SystemExit("[mesh_busy_app] the rig serves no AP")
        ssid, psk = wifi

        # -- setup: the released firmware on both, bridges, Wi-Fi, a map + effect ---------
        boot: dict[str, str] = {}
        if not args.skip_flash:

            def flash(d: TimeDut) -> None:
                boot[d.label] = _flash(d.res, bundle, d.label)

            ts = [threading.Thread(target=flash, args=(d,)) for d in duts]
            for t in ts:
                t.start()
            for t in ts:
                t.join()
        for d in duts:
            if not args.skip_flash:
                if d.label not in boot:
                    raise SystemExit(f"[mesh_busy_app] {d.label}: flash did not complete")
                if not ble_advertising(boot[d.label]):
                    pr = d.res.ssh("hitl-monitor --reset --seconds 12", capture=True, timeout=90)
                    boot[d.label] = (pr.stdout or "") + (pr.stderr or "")
                with open(os.path.join(args.out, f"flash-{d.label}.log"), "w") as f:
                    f.write(boot[d.label])
            d.res.scp_to(shipped)
            d.proc = None
            d.start(args.bridge_seconds)

        fwd: dict[str, ExitStack] = {}
        ports: dict[str, int] = {}

        def lease(d: TimeDut, since: int, ip: str | None = None) -> None:
            d.ip = ip or _wait_lease(d, since, args.lease_timeout)
            if d.label in fwd:
                fwd.pop(d.label).close()
            es = ExitStack()
            prev = ports.get(d.label)
            try:
                port = es.enter_context(d.res.forward(d.ip, 443, local_port=prev))
            except Exception:  # noqa: BLE001 - that port is taken: a fresh one
                if prev is None:
                    raise
                port = es.enter_context(d.res.forward(d.ip, 443))
            fwd[d.label] = es
            stack.callback(es.close)
            ports[d.label] = port
            d.url = f"wss://localhost:{port}/ws"
            _log(f"{d.label} ({d.res._unit}) leased {d.ip} (wss {d.url})")

        def stop_bridge(d: TimeDut) -> None:
            if d.proc:
                try:
                    d.proc.stdin.close()  # type: ignore[union-attr]
                    d.proc.wait(timeout=10)
                except Exception:  # noqa: BLE001
                    d.proc.kill()
            d.proc = None

        def leave_all() -> None:
            for d in duts:
                try:
                    if not d.alive():
                        d.start(args.bridge_seconds)
                    d.cmd("MESH LEAVE", "ok", 6.0)
                except Exception as e:  # noqa: BLE001
                    _log(f"{d.label}: MESH LEAVE failed {e!r}")
            time.sleep(1.5)

        leave_all()  # a mesh left on the lamps (--skip-flash) would make a the wrong role
        lease_all(
            duts,
            lambda d: d.send(f"PROV {ssid} {psk}", secret=True),
            lambda d, m: _wait_lease(d, m, args.lease_timeout),
            lease,
        )
        for d in duts:
            asyncio.run(_load_effect(d.url, tint, args.leds))
        time.sleep(args.settle)
        record["units"] = {d.label: {"unit": d.res._unit, "ip": d.ip} for d in duts}

        def gw_stats() -> dict:
            m = a.mark()
            a.send("MESH INFO")
            wait_line(a, r"\[mesh\] infoend", m, 8.0)
            for t in a.since(m):
                if "[mesh] gw sends=" in t:
                    return dict(
                        x.split("=", 1) for x in t.split("[mesh] ", 1)[1].split()[1:] if "=" in x
                    )
            return {}

        def esptool(d: TimeDut, after: str) -> str:
            """esptool on d's port (its bridge stopped): `no-reset` parks it in the ROM
            download loop, `hard-reset` boots its app. Old and new esptool spellings."""
            text = ""
            for aft in (after, after.replace("-", "_")):
                pr = d.res.ssh_serialized(
                    " || ".join(ESPTOOL.format(a=aft, c=c) for c in ("chip-id", "chip_id")),
                    capture=True,
                    timeout=90,
                )
                text = (pr.stdout or "") + (pr.stderr or "")
                if pr.returncode == 0:
                    return text
            raise RuntimeError(f"esptool --after {after} failed: {text[-400:]}")

        from playwright.sync_api import sync_playwright

        pw = stack.enter_context(sync_playwright())
        browser = _chromium(pw)
        stack.callback(browser.close)

        for label, web in webs:
            r: dict = {"label": label, "web": str(web)}
            record["runs"].append(r)
            _log(f"=== run {label}: {web}")
            ctx = None
            httpd = None
            try:
                leave_all()
                httpd, hport = lg.serve(web)
                origin = f"http://127.0.0.1:{hport}"
                app_url = {
                    d.label: f"wss://dut-{d.label}.localhost:{ports[d.label]}/ws" for d in duts
                }
                dev_ids = {
                    x: "dev-" + re.sub(r"[^a-z0-9]+", "-", u, flags=re.IGNORECASE)
                    for x, u in app_url.items()
                }
                seed = {
                    "ledmapper.devices": json.dumps(
                        [
                            {
                                "id": dev_ids[d.label],
                                "wssUrl": app_url[d.label],
                                "label": f"Lamp {d.label.upper()}",
                                "bleMac": "",
                                "named": False,
                                "lastSeen": "2026-12-27T00:00:00Z",
                                "wssOkAt": "2026-12-27T00:00:00Z",
                            }
                            for d in duts
                        ]
                    ),
                    "ledmapper.activeDevice": dev_ids["a"],
                    "fxedit.autopush.v1": "0",
                }
                ctx = browser.new_context(
                    viewport=DESKTOP, device_scale_factor=1, ignore_https_errors=True
                )
                ctx.add_init_script(lg.seed_js(seed, "light"))
                ctx.add_init_script(TOASTS_JS)
                page = ctx.new_page()
                app = App(page, shots, args.out, lg, f"browser-console-{label}.log")

                def shot(name: str) -> None:
                    try:
                        page.screenshot(path=str(shots / f"{label}-{name}.png"))
                    except Exception:  # noqa: BLE001
                        pass

                def label_of(x: str) -> str:
                    for dv in app.devices():
                        if dv["id"] == dev_ids[x]:
                            return dv["label"]
                    return f"Lamp {x.upper()}"

                # -- connect + create the mesh (a + b) + whole-mesh control ------------
                page.goto(f"{origin}/index.html#/maps", wait_until="load", timeout=30_000)
                page.locator(".desktop-connection.k-pill[data-state='connected']").wait_for(
                    state="visible", timeout=args.connect_timeout * 1000
                )
                app.open_device_sheet()
                marks = {d.label: d.mark() for d in duts}
                app.click(".mesh-section button:has-text('Create a mesh')")
                app.wait(".cf-title:has-text('Create a mesh')")
                app.click("button:has-text('Get started')")
                app.wait(".cf-title:has-text('Which fixtures?')")
                page.locator(f".mf-pick-row:has-text('{label_of('b')}') input").first.check()
                app.click("button:has-text('Continue')")
                app.wait(".cf-title:has-text('Name your mesh')")
                page.locator(".cf-field input").first.fill(f"Busy {label}")
                app.click("button:has-text('Create mesh')")
                app.wait(
                    ".cf-title:has-text('All set up'), .cf-title:has-text(\"Some fixtures didn't join\")",
                    args.setup_timeout * 1000,
                )
                if not app.visible(".cf-title:has-text('All set up')"):
                    shot("setup-failed")
                    raise RuntimeError(f"mesh set-up: {app.text('.mf-steps')!r}")
                app.click("button:has-text('Continue')")
                app.wait(".cf-title:has-text('Your mesh is ready')", args.join_timeout * 1000)
                r["unlocks"] = unlocks(a.since(marks["a"]))
                r["b_synced"] = bool(
                    wait_line(b, r"\[mesh\] session synced", marks["b"], args.sync_timeout)
                )
                r["phase"] = {d.label: info(d).get("phase") for d in duts}
                app.click("button:has-text('Done')")
                if not any(u["ok"] for u in r["unlocks"]):
                    raise RuntimeError(f"no admin grant accepted on a: {r['unlocks']}")
                app.open_device_sheet()
                app.wait(".mesh-section [role=switch]", 20_000)
                sw = page.locator(".mesh-section [role=switch]").first
                if sw.get_attribute("aria-checked") != "true":
                    sw.click()
                    page.wait_for_timeout(500)
                r["control"] = sw.get_attribute("aria-checked")
                if r["control"] != "true":
                    raise RuntimeError("'Control the whole mesh' did not turn on")
                shot("control-on")

                # -- the effect, pushed through the mesh ---------------------------------
                app.close_sheets()
                app.go("#/effects")
                app.click("[aria-label='New effect']:visible")
                app.wait("textarea.fxedit-code", 20_000)
                page.locator("textarea.fxedit-code").first.fill(effect_src)
                app.wait(UNIFORM_SLIDER, 60_000)
                page.wait_for_timeout(1000)
                marks = {d.label: d.mark() for d in duts}
                app.click(".k-actiontile:has-text('Push')")
                r["effect_applied"] = {
                    d.label: bool(wait_line(d, r"\[mesh\] fx applied", marks[d.label], 30.0))
                    for d in duts
                }
                page.wait_for_timeout(1500)
                if not all(r["effect_applied"].values()):
                    raise RuntimeError(f"effect push: {r['effect_applied']}")
                sliders = page.evaluate(SLIDERS_JS)
                r["sliders"] = sliders
                if not sliders:
                    raise RuntimeError("the editor shows no uniform sliders")
                rng = page.locator(UNIFORM_SLIDER)

                # -- baseline: every slider let go at mid-range, both lamps up -----------
                mb = b.mark()
                for i, s in enumerate(sliders):
                    rng.nth(i).evaluate(SET_JS, (s["min"] + s["max"]) / 2)
                    page.wait_for_timeout(400)
                r["baseline_b_applied"] = bool(wait_line(b, r"\[mt\] apply ", mb, 6.0))
                page.wait_for_timeout(3000)

                # -- the scenario ----------------------------------------------------------
                r["gw_before"] = gw_stats()
                page.evaluate("() => { window.__toasts = []; }")
                t_page0 = page.evaluate("Date.now()")
                ma = a.mark()
                stop_bridge(b)
                r["cut_esptool"] = esptool(b, "no-reset")[-300:]
                t_cut = time.monotonic()
                changes = []
                for i, v in plan_values(sliders, args.changes):
                    got = rng.nth(i).evaluate(SET_JS, v)
                    changes.append(
                        {
                            "t": round(time.monotonic() - t_cut, 3),
                            "uniform": sliders[i]["name"],
                            "value": got,
                        }
                    )
                    page.wait_for_timeout(args.gap_ms)
                t_last = time.monotonic()
                r["changes"] = changes
                shot("changes-made")
                time.sleep(max(0.0, args.hold_s - (time.monotonic() - t_last)))
                r["cut_s"] = round(time.monotonic() - t_cut, 2)
                esptool(b, "hard-reset")
                m0 = b.mark()
                b.start(args.bridge_seconds)
                b.send(f"PROV {ssid} {psk}", secret=True)
                try:
                    lease(b, m0)
                except Exception as e:  # noqa: BLE001 - still read the rest
                    r["b_lease_error"] = repr(e)
                back = wait_line(b, r"\[mesh\] session synced", m0, args.sync_timeout)
                catch = wait_line(b, r"\[mesh\] scene apply .*catch_up=1", m0, 5.0)
                r["member_back"] = {
                    "synced": bool(back),
                    "catch_up": catch,
                    "s_after_last_change": round(time.monotonic() - t_last, 1),
                }
                time.sleep(max(0.0, args.observe_s - (time.monotonic() - t_last)))

                # -- what the app showed and holds -----------------------------------------
                gw_lines = a.since(ma)
                r["refusals"] = refusals(gw_lines)
                r["busy_refusals"] = busy_count(gw_lines)
                r["gw_after"] = gw_stats()
                app_vals = {s["name"]: s["value"] for s in page.evaluate(SLIDERS_JS)}
                r["app_values"] = app_vals
                r["toasts"] = [
                    t
                    for t in (page.evaluate("() => window.__toasts || []") or [])
                    if t["at"] >= t_page0
                ]
                ev = page.evaluate(EVENTS_JS) or []
                r["events_new"] = [
                    {k: e.get(k) for k in ("deviceId", "kind", "line", "at")}
                    for rec in ev
                    for e in (rec.get("events") or [])
                    if (e.get("at") or 0) >= t_page0
                ]
                app.go("#/devices")
                shot("after")
                ctx.close()
                ctx = None
                httpd.shutdown()
                httpd = None
                time.sleep(args.settle)

                # -- readback on the harness's own wss --------------------------------------
                lamps: dict[str, dict] = {}
                raw: dict[str, dict] = {}
                for d in duts:
                    for attempt in range(3):
                        try:
                            rep = asyncio.run(_read_uniforms(d.url))
                            raw[d.label] = {
                                k: (
                                    v
                                    if not isinstance(v, (bytes, bytearray))
                                    else bytes(v).decode("utf-8", "replace")
                                )
                                for k, v in rep.items()
                            }
                            lamps[d.label] = lamp_uniforms(rep)
                            break
                        except BaseException as e:  # noqa: BLE001 - _rpc raises SystemExit
                            r.setdefault("readback_errors", []).append(
                                f"{d.label}#{attempt}: {e!r}"
                            )
                            time.sleep(3.0)
                r["lamp_values"] = lamps
                r["lamp_replies"] = raw
                r["compare"] = compare(app_vals, lamps, args.tol)
            except Exception as e:  # noqa: BLE001
                r["error"] = f"{type(e).__name__}: {str(e).splitlines()[0][:300] if str(e) else ''}"
                _log(f"{label}: FAILED {r['error']}")
            finally:
                if ctx is not None:
                    try:
                        ctx.close()
                    except Exception:  # noqa: BLE001
                        pass
                if httpd is not None:
                    httpd.shutdown()
                if not b.alive():  # cut and never brought back: boot it, the rig as found
                    try:
                        esptool(b, "hard-reset")
                        b.start(args.bridge_seconds)
                    except Exception as e:  # noqa: BLE001
                        _log(f"b: could not boot it back: {e!r}")
                leave_all()
            r["verdict"], r["why"] = verdict(r)
            _log(f"run {label}: {r['verdict']} {r['why']}")
            _log(
                f"run {label}: busy={r.get('busy_refusals')} toasts={[t.get('text') for t in r.get('toasts', [])]}"
                f" events={r.get('events_new')}"
            )

    record["elapsed_s"] = round(time.time() - t_start)
    must = [x for x in args.must_pass.split(",") if x]
    ok = all(rr.get("verdict") == "PASS" for rr in record["runs"] if rr["label"] in must)
    record["pass"] = ok
    with open(os.path.join(args.out, "results.json"), "w") as f:
        json.dump(record, f, indent=1, default=str)
    with open(os.path.join(args.out, "results.md"), "w") as f:
        f.write(markdown(record))
    for d in duts:
        _log(f"serial log ({d.label}, {d.res._unit}): {d.log.name}")
    summary = ", ".join(f"{x['label']}={x.get('verdict')}" for x in record["runs"])
    _log(f"RESULT {'PASS' if ok else 'FAIL'} ({summary})")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "mesh_busy_app"))
    ap.add_argument(
        "--units", nargs=2, default=None, help="2 C6 units of one rig: a (gateway) b (member)"
    )
    ap.add_argument(
        "--bundle", default=None, help="the released C6 firmware tar (esp32c6-netstack-<v>.tar)"
    )
    ap.add_argument(
        "--web",
        action="append",
        default=None,
        help="LABEL[=PATH] per run, in order: a dir with index.html or a release webapp .tar.gz;"
        f" no PATH = this build's {DEFAULT_WEB}. Default: one run `fix`",
    )
    ap.add_argument("--must-pass", default="fix", help="comma list of run labels that must PASS")
    ap.add_argument("--fxb", default="_main/pi/hitl/harness/meshTint.fxb")
    ap.add_argument("--effect-src", default="_main/pi/hitl/harness/ab_demo/meshStorm.fx")
    ap.add_argument("--leds", type=int, default=60)
    ap.add_argument(
        "--changes", type=int, default=8, help="committed changes while b is off (>= 6)"
    )
    ap.add_argument("--gap-ms", type=int, default=120, help="between two changes")
    ap.add_argument(
        "--hold-s", type=float, default=3.0, help="b stays off this long after the last change"
    )
    ap.add_argument(
        "--observe-s",
        type=float,
        default=12.0,
        help="read the page this long after the last change",
    )
    ap.add_argument("--tol", type=float, default=1e-3, help="uniform value match tolerance")
    ap.add_argument("--connect-timeout", type=float, default=90.0)
    ap.add_argument("--setup-timeout", type=float, default=120.0)
    ap.add_argument("--join-timeout", type=float, default=90.0)
    ap.add_argument("--sync-timeout", type=float, default=40.0)
    ap.add_argument("--lease-timeout", type=float, default=90.0)
    ap.add_argument("--settle", type=float, default=4.0)
    ap.add_argument("--bridge-seconds", type=float, default=3600.0)
    ap.add_argument("--skip-flash", action="store_true", help="the lamps already run the release")
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR", "/tmp/mesh_busy_app")
    )
    args = ap.parse_args()
    if args.changes < 6:
        ap.error("--changes must be >= 6")
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
