"""HITL: a C6 whose storage can't be mounted keeps its data and stays usable (#2041).

One DUT, one reservation:
  1. flash clean, join Wi-Fi, save a small map; note the certificate. Copy the storage area.
  2. Damage it (both littlefs superblocks overwritten) and boot into the app: it must join
     Wi-Fi and advertise over Bluetooth, report storage_info.unavailable, refuse a map with
     "storage_unavailable" and keep the link.
  3. The same through the update loader (otadata erased), which must hand over to the app.
     After both, the area must read back exactly as damaged: nobody formatted it.
  4. Write the copy back: map and certificate must be the old ones (reset_storage refused).
  5. Damage it again and reset_storage: the lamp restarts, still on Wi-Fi, with a working
     empty storage that takes a map.

    bazel run //pi/hitl/harness:storage_lost -- --server http://hitl-rig-2:8087
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
import ssl
import sys
import time

from c3_boot_core import advert
from hitl_c3_boot import _heard
from hitl_device_cert import _flash_first_boot, _race, _reboot_log, default_flashbundle

OFF, SIZE, BLOCK = 0x160000, 0x60000, 4096
OTADATA = (0xE000, 0x2000)
# The address in the boot log, as hitl_device_cert's race script finds it.
APP_LEASE = re.compile(r"(?:DHCP LEASE ACQUIRED.*?IP\s+|TCP LISTEN on\s+)(\d{1,3}(?:\.\d{1,3}){3})")


def _log(msg: str) -> None:
    print(msg, flush=True)


def the_map(n: int) -> dict:
    leds = [{"id": i, "xyz": [i / n, 0.0, 0.0]} for i in range(n)]
    return {"type": "submit_map", "map": {"map_id": "__lost", "led_count": n, "leds": leds}}


async def _session(port: int, asks: list[tuple[dict, str]]) -> dict:
    import websockets
    from server import proto_wire

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    async with websockets.connect(f"wss://localhost:{port}/ws", ssl=ctx, open_timeout=15) as s:
        der = s.transport.get_extra_info("ssl_object").getpeercert(True)
        out = {"sha": hashlib.sha256(der).hexdigest(), "replies": []}
        hello = {"type": "hello", "client": "storage_lost", "app_version": "1"}
        for flat, want in [(hello, "welcome"), *asks]:
            await s.send(proto_wire.encode_client(flat))
            while True:
                m = proto_wire.decode_server(await asyncio.wait_for(s.recv(), timeout=15))
                if m.get("type") in (want, "error"):
                    out["replies"].append(m)
                    break
        return out


class Dut:
    def __init__(self, res, creds: tuple[str, str]) -> None:
        self.res, self.creds = res, creds

    def ask(self, ip: str, *asks: tuple[dict, str]) -> dict:
        last: Exception | None = None
        with self.res.forward(ip, 443) as port:
            for _ in range(8):
                try:
                    r = asyncio.run(_session(port, list(asks)))
                    _log(f"[wss] sha={r['sha'][:12]} {r['replies'][1:]}")
                    return r
                except Exception as e:  # noqa: BLE001 - retried; reported below
                    last = e
                    time.sleep(2)
        raise SystemExit(f"the lamp did not answer over Wi-Fi: {last!r}")

    def esptool(self, args: str, after: str = "no_reset") -> None:
        cmd = (
            'if [ -n "$HITL_ESPTOOL_BEFORE" ]; then b=$HITL_ESPTOOL_BEFORE; else b=usb_reset; fi; '
            f"esptool --chip esp32c6 --port /dev/ttyACM0 --before $b --after {after} {args}"
        )
        p = self.res.ssh_serialized(cmd, capture=True, timeout=240)
        if p.returncode:
            raise SystemExit(f"esptool {args}: {p.returncode}\n{(p.stdout or '')[-1500:]}")

    def area_sha(self) -> str:
        t = self.res.tmp
        self.esptool(f"read_flash {OFF:#x} {SIZE:#x} {t}/now.bin")
        return self.res.ssh(f"sha256sum {t}/now.bin", capture=True).stdout.split()[0]

    def damage(self) -> str:
        t = self.res.tmp
        self.res.ssh(f"head -c {2 * BLOCK} /dev/zero | tr '\\0' 'Z' > {t}/bad.bin", capture=True)
        self.esptool(f"write_flash {OFF:#x} {t}/bad.bin")
        return self.area_sha()

    def boot(self, seconds: float = 25.0) -> str:
        log = _reboot_log(self.res, seconds)
        _log("[boot log]\n" + log)
        return log


def _ip(log: str, was: str) -> str:
    found = APP_LEASE.findall(log)
    return found[-1] if found else was


def run(args) -> int:
    from hitl_client import Reservation

    problems: list[str] = []

    def check(ok: bool, what: str) -> None:
        _log(f"[{'ok' if ok else 'PROBLEM'}] {what}")
        if not ok:
            problems.append(what)

    def code(m: dict) -> str:
        return m.get("code", "") if m.get("type") == "error" else m.get("type", "")

    storage = ({"type": "get_storage"}, "storage_info")
    reset = ({"type": "reset_storage"}, "storage_info")
    stored = ({"type": "get_stored_map", "offset": 0, "max_len": 512}, "stored_map_chunk")
    submit = (the_map(8), "result_ready")

    res = Reservation(server=args.server, owner=args.owner, device=args.device, sku="esp32c6")
    res.acquire()
    try:
        if args.foreign and not res._toolbox_dir:
            # The rig image's hitl-flash may predate the storage rule: don't test that one.
            raise SystemExit("RIG: this tree's hitl-flash was not installed in the reservation")
        creds = res.wifi()
        if not creds:
            raise SystemExit("rig serves no AP")
        d = Dut(res, creds)
        _flash_first_boot(res, args.bundle, 12.0)
        race = _race(res, *creds, 3.0, 60.0)
        ip = race.get("ip")
        if not ip:
            raise SystemExit("DUT never leased")
        first = d.ask(ip, submit, stored, storage)
        check(code(first["replies"][1]) == "result_ready", "a working lamp takes a map")
        check(not first["replies"][3].get("unavailable"), "a working storage is not reported lost")
        time.sleep(5)  # the map's save
        d.esptool(f"read_flash {OFF:#x} {SIZE:#x} {res.tmp}/good.bin")

        for way in ("app", "loader"):
            bad = d.damage()
            if way == "loader":
                d.esptool(f"erase_region {OTADATA[0]:#x} {OTADATA[1]:#x}")
            log = d.boot(25.0 if way == "app" else 45.0)
            check("left untouched" in log, f"{way}: the boot log says the storage was left alone")
            ip = _ip(log, ip)
            lost = d.ask(ip, storage, submit, storage)
            check(bool(lost["replies"][1].get("unavailable")), f"{way}: reported unavailable")
            check(code(lost["replies"][2]) == "storage_unavailable", f"{way}: the map is refused")
            check(lost["replies"][3].get("type") == "storage_info", f"{way}: the link survives it")
            if way == "app":
                seen = advert(log)
                check(bool(seen) and _heard(res, *seen), f"heard over Bluetooth ({seen})")
            check(d.area_sha() == bad, f"{way}: the damaged area is byte for byte unchanged")

        d.esptool(f"write_flash {OFF:#x} {res.tmp}/good.bin")
        ip = _ip(d.boot(), ip)
        back = d.ask(ip, stored, storage, reset)
        check(back["sha"] == first["sha"], "readable again: the same certificate")
        check(back["replies"][1] == first["replies"][2], "readable again: the same map")
        check(code(back["replies"][3]) == "storage_ok", "a working storage is not reset")

        d.damage()
        ip = _ip(d.boot(), ip)
        check(d.ask(ip, reset)["replies"][1].get("type") == "storage_info", "the reset is accepted")
        time.sleep(15)
        new = d.ask(ip, storage, submit)
        check(
            not new["replies"][1].get("unavailable") and int(new["replies"][1]["totalBytes"]) > 0,
            "after the reset: on Wi-Fi with a working storage",
        )
        check(code(new["replies"][2]) == "result_ready", "after the reset: it takes a map")
        check(new["sha"] != first["sha"], "after the reset: a new certificate")

        if args.foreign:
            # A board that ran other firmware: the install itself clears the area.
            d.damage()
            remote = f"{res.tmp}/{os.path.basename(args.bundle)}"
            p = res.ssh_serialized(
                f"HITL_FLASH_MONITOR=full hitl-flash {remote} --monitor --monitor-seconds 25",
                capture=True,
                timeout=300,
            )
            log = (p.stdout or "") + (p.stderr or "")
            _log("[foreign install]\n" + log)
            check(p.returncode == 0, "foreign: the install succeeds")
            check("holds no lamp data: erasing" in log, "foreign: the install cleared the area")
            got = d.ask(_ip(log, ip), storage, submit)
            check(not got["replies"][1].get("unavailable"), "foreign: a working storage")
            check(code(got["replies"][2]) == "result_ready", "foreign: it takes a map")
    finally:
        res.release()
    _log("RESULT " + json.dumps({"unit": res._unit, "problems": problems}))
    return 1 if problems else 0


def main() -> None:
    ap = argparse.ArgumentParser(description="HITL: storage that can't be mounted")
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER"))
    ap.add_argument("--device", help="pin a unit")
    ap.add_argument(
        "--foreign",
        action="store_true",
        help="also install over another firmware's storage (needs the rule in hitl_flash.py)",
    )
    ap.add_argument("--bundle", default=default_flashbundle())
    args = ap.parse_args()
    if not args.bundle:
        raise SystemExit("no flash bundle (run via bazel run, or pass --bundle)")
    raise SystemExit(run(args))


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
