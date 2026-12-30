"""A splanc.mini's power over Wi-Fi: read it, or change one setting. One lamp per call.

    bazel run //tools/minilab:power -- HOST
    bazel run //tools/minilab:power -- HOST --node a388 --ports 2 --go         (bit 0 = port 0)
    bazel run //tools/minilab:power -- HOST --node a388 --volts 12 --go        (the strips' voltage!)
    bazel run //tools/minilab:power -- HOST --node a388 --brightness 0.25 --go

Without --go it only reads. A change needs the lamp's node id, so that it can't reach another
lamp. It opens the lamp's one session: an idle app connection may be dropped.
"""

import argparse
import asyncio
import time

import update
from update import oc, pb


async def ask(lamp, arm: str, **msg):
    return await oc.rpc(lamp, oc.client(**msg), arm, timeout=8)


def line(p) -> str:
    ports = " | ".join(
        "port %d %s wanted=%s %d mV %d mA trips %d" % (i, q.state, q.enabled_by_user, q.mv, q.ma, q.trips)
        for i, q in enumerate(p.ports)
    )
    return "stored %d mV, driven %d mV, measured %d mV, %s %s| %s | input pd=%s %d mV %d mA | limit %d/256%s" % (
        p.led_supply_mv, p.led_supply_driven_mv, p.rail_mv, p.rail_state,
        p.rail_fault and p.rail_fault + " ", ports, p.pd, p.contract_mv, p.contract_ma, p.limit_q8,
        " | FAIL-SAFE: back at 5 V" if p.failsafe else "",
    )  # fmt: skip


def change(a) -> dict:
    if a.ports is not None:
        return {"set_board_power": pb.SetBoardPower(port_enable_mask=a.ports)}
    if a.volts is not None:
        return {"set_board_power": pb.SetBoardPower(led_supply_mv=a.volts * 1000)}
    if a.brightness is not None:
        return {"set_brightness": pb.SetBrightness(brightness=a.brightness)}
    return {}


async def run(a) -> int:
    msg = change(a)
    lamp = update.Lamp(a.host)
    try:
        w = await lamp.open(time.monotonic() + 20)
        node = "%04x" % (await ask(lamp, "mesh", get_mesh=pb.GetMesh())).state.node
        p = await ask(lamp, "board_power_state", get_board_power=pb.GetBoardPower())
        print("node %s, brightness %.2f, %s" % (node, w.brightness, line(p) if p.supported else "no board power"))
        if not msg:
            return 0
        if node != a.node:
            print("STOP, nothing changed: this lamp is %s, not %s" % (node, a.node))
            return 1
        if not a.go:
            print("WOULD send " + str(msg).replace("\n", " "))
            return 0
        await lamp.send(oc.client(**msg))
        for _ in range(4 if a.brightness is None else 1):  # a change shows after 2 to 10 s
            await asyncio.sleep(3)
            print(line(await ask(lamp, "board_power_state", get_board_power=pb.GetBoardPower())))
        return 0
    finally:
        await lamp.close()


def parse(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("host")
    ap.add_argument("--node", help="the lamp's mesh node id, needed for a change")
    ap.add_argument("--go", action="store_true")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--ports", type=int, choices=range(4))
    g.add_argument("--volts", type=int, choices=(5, 12))
    g.add_argument("--brightness", type=float)
    a = ap.parse_args(argv)
    if change(a) and not a.node:
        ap.error("a change needs --node")
    if a.brightness is not None and not 0 <= a.brightness <= 1:
        ap.error("--brightness is 0 to 1")
    return a


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run(parse())))
