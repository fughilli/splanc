"""Bench: the real TTP223 on GPIO 3 toggles lamp power (PR #602). Not a test target.

Sets up a line map + an animated effect, deploys the touch driver, binds it with
toggle_trigger (no sim_gpio: the real module drives the pin), then logs every
power_state push for --watch seconds while a person taps the sensor.
TLS is verified against the lamp's own certificate (--cafile).
"""
import argparse, asyncio, ssl, sys, time

import hitl_lamp_power as hp
import power_core as core
from hitl_led_capture import _connect_ws


async def main(a) -> int:
    ctx = ssl.create_default_context(cafile=a.cafile)
    ctx.check_hostname = a.check_hostname
    c = hp.Conn(await _connect_ws(a.ws, ctx, settle_s=30))
    w = await c.call({"type": "hello", "client": "touch-bench", "app_version": "1"}, "welcome")
    print("fw", w.get("fwVersion"), "features", w.get("features"), flush=True)
    print("before:", await c.power())
    print("driver before:", await c.call({"type": "get_driver_state"}, "driver_state"), flush=True)
    drv = hp.compile_src(a.fx_compile, open(a.touch_driver).read())
    print("driver:", await c.call({"type": "submit_driver", "fxb": hp._b64(drv), "poll_interval_ms": 10}, None))
    st = await c.call({"type": "set_power_config", "toggle_trigger": "touch_tap"}, "power_state")
    print("bound:", st, flush=True)
    if not core.is_on(st):
        print("on:", await c.call({"type": "set_power", "on": True}, "power_state"))
    print(f"READY: tap the sensor; watching {a.watch}s", flush=True)
    t0 = time.monotonic()
    end = t0 + a.watch
    while time.monotonic() < end:
        p = await c.wait_power(lambda m: True, end - time.monotonic())
        if p:
            print(f"{time.monotonic()-t0:6.2f}s phase={core.phase(p)} on={core.is_on(p)} "
                  f"src={core.source(p)} triggers={p.get('triggerCount')}", flush=True)
    print("final:", await c.power())
    print("driver_state:", await c.call({"type": "get_driver_state"}, "driver_state"))
    await c.close()
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ws", required=True)
    ap.add_argument("--cafile", required=True)
    ap.add_argument("--check-hostname", action="store_true")
    ap.add_argument("--watch", type=float, default=90)
    ap.add_argument("--leds", type=int, default=30)
    ap.add_argument("--fx-compile", default=hp._rlocation("_main/fx_compiler/fx_compile"))
    ap.add_argument("--touch-driver", default=hp._rlocation("_main/firmware/sensor/drivers/ttp223_touch.fx"))
    sys.exit(asyncio.run(main(ap.parse_args())))
