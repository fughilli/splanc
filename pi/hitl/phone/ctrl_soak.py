"""Control-link soak (orchestrator): a real phone drives the real app against a real
gateway lamp and its mesh for >= 5 min per scenario, hammered the whole time, while a
seeded random walk changes the topology and the phone's state; every control-link drop
is recorded with full evidence and classified into a failure taxonomy.

The owner's rule (2026-12-20): the phone -> gateway control link must never drop; mesh
performance may be sacrificed for it. So there are no retries anywhere in the
measurement: a drop is a FAIL, recorded with the phone's logcat, the app console and
socket log, a screenshot and every lamp's serial log, and the run continues so one
pass finds every way it fails, not just the first.

This process only orchestrates (like android_journeys): it reserves the phone unit
and the lamp units on ONE bench (mesh_gang: all or none), flashes every lamp with the
shipping netstack image, ships ctrl_soak_env.py + the app into the bench session,
runs it there (adb, DevTools and every lamp's USB console are local to the phone),
fetches the run directory and writes the taxonomy (ctrl_soak_taxonomy).

  bazel run //pi/hitl/phone:ctrl_soak -- --seed 1 --scenarios 6 --duration 300
  bazel run //pi/hitl/phone:ctrl_soak -- --seed 1 --only 3       # replay scenario 3
  bazel run //pi/hitl/phone:ctrl_soak -- --plan-only --seed 1    # print the walk

Not a PR gate: the periodic HITL workflow runs it (label/schedule `hitl-ctrl-soak`),
and anyone can run it on demand. It holds a phone and several lamps for
scenarios x (duration + setup), so it runs at the dev priority class by default.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import ExitStack

import ctrl_soak_member_ota as member_ota
import ctrl_soak_plan as plan_mod

HERE = os.path.dirname(os.path.abspath(__file__))
HARNESS = os.path.join(HERE, "..", "harness")
DEFAULT_SERVER = "http://hitl-rig-mac-2:8087"
# The bench's phone unit (a phone + its C6) and the other lamps, label order = the
# gateway rotation. hitl-rig-mac-2: android-qr = moto-qr + c6-blue.
DEFAULT_PHONE_UNIT = "android-qr"
# Three lamps: hitl-rig-mac-2's host-AP takes 5 stations and both bench phones sit on
# it, so a fourth lamp is refused (802.11 reason 5) until a phone leaves.
DEFAULT_LAMPS = "a=c6-blue,b=c6-red,c=c6-green"
# No parked lamp by default: the bench daemon admits 3 concurrent reservations
# (--max-concurrent 3), which the phone unit and two lamps already use, and the bench
# wipes Wi-Fi credentials on unreserved lamps so they no longer take an AP slot.
# (--park c6-yellow still parks it where the daemon allows a 4th reservation.)
DEFAULT_PARK = ""
SHIP = (
    "ctrl_soak_env.py",
    "ctrl_soak_cdp.py",
    "ctrl_soak_dut.py",
    "ctrl_soak_plan.py",
    "ctrl_soak_journeys.py",
    "ctrl_soak_runner.py",
    "ctrl_soak_member_ota.py",
    "android_ble_provision.py",
    "ensure_phone_on_ap.py",
    "mac_dut.py",
    "ios_serial_diag.py",
)
SHIP_HARNESS = ("serial_discovery.py",)


def log(msg: str) -> None:
    print(f"[ctrl-soak] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def runfile(rel: str) -> str:
    try:
        from python.runfiles import runfiles  # type: ignore

        r = runfiles.Create()
        p = r.Rlocation(rel) if r else None
        if p and os.path.exists(p):
            return p
    except Exception:  # noqa: BLE001
        pass
    return ""


def stage_ota_site(web: str, bundle: str, pkg: bytes) -> str:
    """A copy of the app with `bundle` staged under /firmware/ as its own ("This build")
    firmware and `pkg` as that entry's over-the-air package (as hitl_web_ota does), so
    Devices > details > Firmware offers "Update <lamp> over Wi-Fi" with it."""
    site = os.path.join(tempfile.mkdtemp(prefix="ctrlsoak-ota-"), "web")
    shutil.copytree(web, site)
    os.chmod(site, 0o755)  # a bazel-output copy is read-only
    for root, dirs, files in os.walk(site):
        for n in dirs + files:
            os.chmod(os.path.join(root, n), 0o755 if n in dirs else 0o644)
    eid = "ctrl_soak_ota"
    dest = os.path.join(site, "firmware", eid)
    os.makedirs(dest, exist_ok=True)
    with tarfile.open(bundle) as t:
        man = json.load(t.extractfile("flash.json"))
        for m in t.getmembers():
            if m.isfile():
                with open(os.path.join(dest, os.path.basename(m.name)), "wb") as f:
                    f.write(t.extractfile(m).read())
    name = (man.get("ota") or {}).get("package") or "esp32c6-netstack.ota"
    man.setdefault("ota", {})["package"] = name
    with open(os.path.join(dest, name), "wb") as f:
        f.write(pkg)
    with open(os.path.join(dest, "flash.json"), "w") as f:
        json.dump(man, f)
    index = {
        "revision": "ctrl-soak",
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "entries": [
            {
                "id": eid,
                "label": f"{man.get('chip', 'esp32c6')} firmware (ctrl soak)",
                "chip": man.get("chip", "esp32c6"),
                "family": "esp",
                "manifest": "flash.json",
            }
        ],
    }
    with open(os.path.join(site, "firmware", "manifest.json"), "w") as f:
        json.dump(index, f)
    return site


def stage(web: str, bundle: str) -> str:
    d = tempfile.mkdtemp(prefix="ctrlsoak-stage-")
    os.makedirs(os.path.join(d, "phone"))
    for f in SHIP:
        p = os.path.join(HERE, f)
        if os.path.exists(p):
            shutil.copy(p, os.path.join(d, "phone", f))
    for f in SHIP_HARNESS:
        shutil.copy(os.path.join(HARNESS, f), os.path.join(d, "phone", f))
    shutil.copytree(web, os.path.join(d, "web"))
    if bundle:
        os.makedirs(os.path.join(d, "fw"))
        shutil.copy(bundle, os.path.join(d, "fw", "bundle.tar"))
    tar = tempfile.mktemp(prefix="ctrlsoak-", suffix=".tar")
    with tarfile.open(tar, "w") as t:
        t.add(d, arcname=".")
    shutil.rmtree(d, ignore_errors=True)
    return tar


def ship(res, tar: str, root: str) -> None:
    res.ssh(f"chmod -R u+w {root} 2>/dev/null; rm -rf {root} && mkdir -p {root}", timeout=60)
    remote = res.put(tar, "ctrlsoak.tar")
    res.ssh(
        f"python3 -c \"import tarfile; tarfile.open('{remote}').extractall('{root}')\""
        f" && chmod -R u+w {root} && rm -f {remote}",
        timeout=300,
    )


def unit_env(res, var: str) -> str:
    p = res.ssh(f"echo ${var}", capture=True, timeout=60)
    return (p.stdout or "").strip()


def flash(res, root: str, label: str) -> str:
    cmd = (
        f"cd {root}/phone && HITL_ADAPTER_SERIAL=$HITL_ADAPTER_SERIAL python3 mac_dut.py flash "
        f"{root}/fw/bundle.tar --monitor-seconds 12 --workdir {res.tmp}"
    )
    p = res.ssh(cmd, capture=True, timeout=600)
    out = (p.stdout or "") + (p.stderr or "")
    if p.returncode != 0:
        tail = "\n".join(out.splitlines()[-25:])
        raise SystemExit(f"[ctrl-soak] {label}: flash failed (exit {p.returncode})\n{tail}")
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default=os.environ.get("HITL_CTRL_SOAK_SERVER", DEFAULT_SERVER))
    ap.add_argument("--phone-unit", default=DEFAULT_PHONE_UNIT)
    ap.add_argument(
        "--lamps",
        default=DEFAULT_LAMPS,
        help="label=unit[:kind],...; the phone unit's C6 must be listed",
    )
    ap.add_argument(
        "--park",
        default=DEFAULT_PARK,
        help="units on the bench AP that are not in the soak: reserved and held off the AP",
    )
    ap.add_argument(
        "--seed",
        type=int,
        default=int(os.environ.get("HITL_CTRL_SOAK_SEED") or time.time()) % 100000,
    )
    ap.add_argument(
        "--scenarios", type=int, default=int(os.environ.get("HITL_CTRL_SOAK_SCENARIOS") or 4)
    )
    ap.add_argument(
        "--duration", type=float, default=float(os.environ.get("HITL_CTRL_SOAK_DURATION") or 300)
    )
    ap.add_argument("--only", default="", help="replay these scenario indices of the seed's plan")
    ap.add_argument(
        "--events", default="", help="restrict the walk to these event kinds (comma list)"
    )
    ap.add_argument(
        "--ota",
        action="store_true",
        default=bool(os.environ.get("HITL_CTRL_SOAK_OTA")),
        help="also draw 'Update <gateway> over Wi-Fi' from the app: the lamps get the test-key "
        "OTA loader bundle and the app build a test-signed package as its bundled firmware",
    )
    ap.add_argument(
        "--full-mesh",
        action="store_true",
        help="every scenario meshes all the lamps (gateway rotating) instead of sweeping sizes",
    )
    ap.add_argument(
        "--share",
        action="store_true",
        default=bool(os.environ.get("HITL_CTRL_SOAK_SHARE")),
        help="also draw 'share_effect': a ~10 KB effect written in the editor and pushed to "
        "the whole mesh (the chunked upload_chunk path)",
    )
    ap.add_argument(
        "--members-off-ap",
        action="store_true",
        default=bool(os.environ.get("HITL_CTRL_SOAK_MEMBERS_OFF_AP")),
        help="members leave the bench AP once they are in the mesh: only the gateway and the "
        "phone hold AP slots, the members take everything over the mesh radio",
    )
    ap.add_argument("--ota-bundle", default=os.environ.get("HITL_OTA_BUNDLE_SRC", ""))
    ap.add_argument("--ota-pkg", default=os.environ.get("HITL_OTA_PKG_SRC", ""))
    ap.add_argument("--plan-only", action="store_true")
    ap.add_argument("--explore", action="store_true")
    ap.add_argument("--no-flash", action="store_true")
    ap.add_argument(
        "--no-wipe",
        action="store_true",
        help="leave the lamps provisioned at release (default: erase + reflash each lamp, so "
        "none rejoins the bench AP and holds a station slot after the run)",
    )
    ap.add_argument("--web", default=os.environ.get("HITL_WEB_DIST", ""))
    ap.add_argument("--bundle", default=os.environ.get("HITL_BUNDLE_SRC", ""))
    ap.add_argument(
        "--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR") or "/tmp/ctrl-soak"
    )
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "ctrl-soak"))
    ap.add_argument("--findings", default="", help="also merge the taxonomy into this FINDINGS.md")
    a = ap.parse_args(argv)

    lamp_list = plan_mod.parse_lamps(a.lamps)
    allowed = set(a.events.split(",")) if a.events else None
    if (a.ota or a.share) and allowed is None:
        allowed = set(plan_mod.EVENT_KINDS) - plan_mod.OPT_IN
        if a.ota:
            allowed |= {"ota_gateway", "ota_member"}
        if a.share:
            allowed.add("share_effect")
    scen = plan_mod.plan(
        a.seed,
        lamp_list,
        [a.phone_unit],
        a.scenarios,
        a.duration,
        allowed=allowed,
        full_mesh=a.full_mesh,
    )
    if a.only:
        keep = {int(x) for x in a.only.split(",")}
        scen = [s for s in scen if s.index in keep]
    run_dir = os.path.join(a.out, f"seed{a.seed}-{time.strftime('%Y%m%d-%H%M%S')}")
    os.makedirs(run_dir, exist_ok=True)
    with open(os.path.join(run_dir, "plan.json"), "w") as f:
        f.write(plan_mod.to_json(scen))
    log(f"seed {a.seed}: {len(scen)} scenario(s) x {a.duration:.0f}s -> {run_dir}")
    for s in scen:
        log(
            f"  #{s.index} gw={s.gateway} members={s.members} {s.transport} "
            f"events={[(e.t, e.kind, e.target) for e in s.events]}"
        )
    if a.plan_only:
        return 0

    sys.path.insert(0, HARNESS)
    os.environ.setdefault("HITL_SERIAL_CAPTURE", "0")  # ctrl_soak_dut owns every console
    # A partial gang (the phone held while a lamp is still queued) blocks merge-queue
    # jobs that want the phone: let go after 2 min, not the default 15, and retry.
    os.environ.setdefault("HITL_GANG_GATHER_S", "120")
    from mesh_gang import acquire_gang

    web = a.web or runfile("_main/web/ios_payload")
    bundle = (
        ""
        if a.no_flash
        else (a.bundle or runfile("_main/firmware/player_app/esp32c6_netstack_flashbundle.tar"))
    )
    if not web:
        raise SystemExit("[ctrl-soak] no web app (--web or the //web:ios_payload runfile)")
    if a.ota:
        ota_bundle = a.ota_bundle or runfile(
            "_main/firmware/player_app/esp32c6_ota_testkey_flashbundle.tar"
        )
        ota_pkg = a.ota_pkg or runfile(
            "_main/firmware/player_app/esp32c6_netstack_ota_b_testsigned.ota"
        )
        if not (ota_bundle and ota_pkg):
            raise SystemExit("[ctrl-soak] --ota needs --ota-bundle and --ota-pkg (or the runfiles)")
        # The lamps run the test-key loader (A); the app offers B as "This build".
        if not a.no_flash:
            bundle = ota_bundle
        with open(ota_pkg, "rb") as f:
            web = stage_ota_site(web, ota_bundle, f.read())
        log(
            f"ota: lamps get {os.path.basename(ota_bundle)}, app offers {os.path.basename(ota_pkg)}"
        )
    # The release wipe reflashes from the shipped bundle (a full erase: Wi-Fi credentials,
    # mesh state and policy go with it), also with --no-flash when a bundle is at hand.
    wipe_bundle = (
        ""
        if a.no_wipe
        else (
            bundle
            or a.bundle
            or runfile("_main/firmware/player_app/esp32c6_netstack_flashbundle.tar")
        )
    )
    tar = stage(web, bundle or wipe_bundle)

    lamp_units = [x.unit for x in lamp_list]
    phone_c6 = None
    units = [a.phone_unit]
    with ExitStack() as stack:
        # The phone unit holds one C6 (android-qr: c6-blue); the other lamps are their own units.
        comp = catalog_components(a.server)
        phone_c6 = next((c for c in comp.get(a.phone_unit, []) if c in lamp_units), None)
        units += [u for u in lamp_units if u != phone_c6]
        park_units = [u for u in a.park.split(",") if u and u not in lamp_units]
        units += park_units
        log(f"reserving {units} on {a.server} (phone unit's lamp: {phone_c6})")
        res = acquire_gang(stack, units, a.server, a.owner, sku=None)
        by_unit = {r._unit: r for r in res}
        pres = by_unit[a.phone_unit]
        root = f"{pres.tmp}/ctrlsoak"
        ship(pres, tar, root)
        os.unlink(tar)
        macs = {}
        for x in lamp_list:
            r = by_unit[a.phone_unit] if x.unit == phone_c6 else by_unit[x.unit]
            macs[x.label] = unit_env(r, "HITL_ADAPTER_SERIAL")
            if not a.no_flash:
                log(f"{x.label} ({x.unit}): flashing")
                # Every lamp's session can read the shipped bundle (one user on a Mac bench).
                fl = flash_with(r, root, x.label)
                with open(os.path.join(run_dir, f"flash-{x.label}.log"), "w") as f:
                    f.write(fl)
        lamps_arg = ",".join(f"{x.label}={x.unit}@{macs[x.label]}/{x.kind}" for x in lamp_list)
        park_arg = ",".join(
            f"p{i}={u}@{unit_env(by_unit[u], 'HITL_ADAPTER_SERIAL')}"
            for i, u in enumerate(park_units)
        )
        try:
            remote_out = f"{pres.tmp}/ctrlsoak-out"
            pres.ssh(f"rm -rf {remote_out}; mkdir -p {remote_out}", timeout=60)
            remote_plan = f"{remote_out}/plan.json"
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
                f.write(plan_mod.to_json(scen))
            pres.scp_to([f.name], remote_out)
            pres.ssh(f"mv {remote_out}/{os.path.basename(f.name)} {remote_plan}", timeout=60)
            os.unlink(f.name)
            budget = len(scen) * (a.duration + 900) + 1800
            cmd = (
                f"cd {root}/phone && python3 -u ctrl_soak_env.py --out {remote_out} --web {root}/web "
                f"--lamps {shlex.quote(lamps_arg)} --plan {remote_plan}"
                + (f" --park {shlex.quote(park_arg)}" if park_arg else "")
                + (" --explore" if a.explore else "")
                + (" --members-off-ap" if a.members_off_ap else "")
                + f" --deadline {time.time() + budget:.0f} --seed {a.seed}"
            )
            pusher = None
            if a.ota:
                # ota_member: the runner asks, this side pushes (it has the proto).
                with open(ota_pkg, "rb") as f:
                    pusher = member_ota.Pusher(
                        f.read(), lambda ip: pres.forward(ip.split(":")[0], 443), run_dir, log
                    )
            rc = run_detached(
                pres, cmd, remote_out, budget_s=budget, on_line=pusher.feed if pusher else None
            )
            if pusher:
                pusher.join(timeout=400)
            fetch(pres, remote_out, run_dir)
        finally:
            if wipe_bundle:
                wipe_lamps(lamp_list, by_unit, a.phone_unit, phone_c6, root, run_dir)
            else:
                log("lamps NOT wiped at release (--no-wipe or no bundle): they stay provisioned")
    log(f"env runner exit {rc}; results in {run_dir}")
    try:
        import ctrl_soak_taxonomy as tax

        summary = tax.summarize_run(run_dir)
        with open(os.path.join(run_dir, "TAXONOMY.md"), "w") as f:
            f.write(tax.render(summary))
        if a.findings:
            tax.merge_findings(a.findings, run_dir, summary)
        print(tax.render(summary))
        failed = summary["failures"] > 0
    except (ImportError, FileNotFoundError):
        failed = True
    return 1 if (rc != 0 or failed) else 0


def wipe_lamps(lamp_list, by_unit, phone_unit, phone_c6, root, run_dir) -> None:
    """Erase + reflash every lamp before its reservation ends: a lamp left provisioned
    rejoins the bench AP and holds a station slot (the Mac host-AP takes 5) for whoever
    reserves next. A failed wipe is logged, never raised (the run's verdict stands)."""
    for x in lamp_list:
        r = by_unit[phone_unit] if x.unit == phone_c6 else by_unit[x.unit]
        log(f"{x.label} ({x.unit}): wiping at release")
        try:
            out = flash(r, root, f"{x.label} wipe")
        except (SystemExit, Exception) as e:  # noqa: BLE001
            out = f"WIPE FAILED: {e}"
            log(f"{x.label}: wipe failed: {str(e)[:200]}")
        with open(os.path.join(run_dir, f"wipe-{x.label}.log"), "w") as f:
            f.write(out)


def catalog_components(server: str) -> dict[str, list[str]]:
    """Unit -> its components, from the bench's catalog mirror in the repo (the daemon's
    /status lists units, not what they are made of)."""
    name = "catalog-mac-2.json" if "mac-2" in server else "catalog.json"
    path = os.path.join(HERE, "..", "reserve", name)
    try:
        with open(path) as f:
            cat = json.load(f)
    except OSError:
        return {}
    return {u["name"]: u.get("components") or [u["name"]] for u in cat.get("units", [])}


def flash_with(res, root: str, label: str) -> str:
    return flash(res, root, label)


def run_detached(res, cmd: str, remote_out: str, budget_s: float, on_line=None) -> int:
    """Start the env runner detached from this ssh session (a tailnet blip must not kill
    a long soak), follow its log, and return its exit code. Bounded by `budget_s` and by
    the runner's own liveness (its pid): never an unbounded wait."""
    start = (
        f"cd {remote_out}; nohup bash -c {shlex.quote(cmd + f'; echo $? > {remote_out}/exit')} "
        f"< /dev/null > {remote_out}/run.log 2>&1 & echo $! > {remote_out}/pid"
    )
    res.ssh(start, timeout=60)
    pid = (res.ssh(f"cat {remote_out}/pid", capture=True, timeout=60).stdout or "").strip()
    log(f"env runner pid {pid}")
    off = 0
    no_exit = 0
    end = time.monotonic() + budget_s
    try:
        while time.monotonic() < end:
            p = res.ssh(
                f"tail -c +{off + 1} {remote_out}/run.log; echo; "
                f"echo __ALIVE__ $(kill -0 {pid} 2>/dev/null && echo 1 || echo 0) "
                f"$(cat {remote_out}/exit 2>/dev/null)",
                capture=True,
                timeout=60,
            )
            out = p.stdout or ""
            body, _, tail = out.rpartition("__ALIVE__")
            body = body[:-1] if body.endswith("\n") else body
            if body:
                sys.stdout.write(body if body.endswith("\n") else body + "\n")
                sys.stdout.flush()
                if on_line:
                    for ln in body.splitlines():
                        on_line(ln)
                off += len(body.encode())
            parts = tail.split()
            if parts and parts[0] == "0" and len(parts) < 2 and no_exit < 5:
                no_exit += 1  # the exit code is written just after the runner exits
                time.sleep(2)
                continue
            if parts and parts[0] == "0":
                return int(parts[1]) if len(parts) > 1 and parts[1].lstrip("-").isdigit() else 2
            time.sleep(15)
        log(f"env runner still running after {budget_s:.0f}s: stopping it")
        return 3
    finally:
        res.ssh(f"kill {pid} 2>/dev/null; true", timeout=60)


def fetch(res, remote_out: str, local: str) -> None:
    tarp = f"{remote_out}.tar"
    res.ssh(
        f"python3 -c \"import tarfile; t=tarfile.open('{tarp}','w'); t.add('{remote_out}', arcname='.'); t.close()\"",
        timeout=300,
    )
    argv = res._ssh_base() + [f"{res.user}@{res.host}", f"cat {tarp}"]
    with tempfile.NamedTemporaryFile(suffix=".tar", delete=False) as f:
        subprocess.run(argv, stdout=f, check=False, timeout=600)
    with tarfile.open(f.name) as t:
        t.extractall(local)
    os.unlink(f.name)


if __name__ == "__main__":
    sys.exit(main())
