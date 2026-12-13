import asyncio, ssl, sys, time
import hitl_lamp_power as hp
from hitl_led_capture import _connect_ws
DIAG = """export float level;
export float mode_ok;
export float edges;
state float t;
void poll() {
  t = t + dt;
  if (mode_ok < 0.5) { if (gpio_mode(3, 2) == 1) { mode_ok = 1.0; } }
  float now = 0.0;
  if (gpio_read(3) == 1) { now = 1.0; }
  if (now > 0.5 && level < 0.5) { edges = edges + 1.0; }
  level = now;
}
"""
async def session(ctx, submit, t0, dur, last):
    c = hp.Conn(await _connect_ws("wss://127.0.0.1:44330/ws", ctx, settle_s=20))
    try:
        await c.call({"type": "hello", "client": "probe", "app_version": "1"}, "welcome")
        if submit[0]:
            submit[0] = False
            drv = hp.compile_src(hp._rlocation("_main/fx_compiler/fx_compile"), DIAG)
            r = await c.call({"type": "submit_driver", "fxb": hp._b64(drv), "poll_interval_ms": 10}, None)
            print("submitted", r.get("type"), r.get("running"), flush=True)
            print("WATCHING", flush=True)
        while time.monotonic() - t0 < dur:
            d = await c.call({"type": "get_driver_state"}, "driver_state", timeout=8)
            ex = {e["name"]: e["value"][0] for e in d.get("exports", [])}
            cur = (ex.get("level"), ex.get("edges"))
            print(f"{time.monotonic()-t0:6.1f}s level={cur[0]} edges={cur[1]} polls={d.get('polls')}" + ("" if cur != last[0] else " (same)"), flush=True)
            last[0] = cur
            await asyncio.sleep(1.0)
    finally:
        await c.close()

async def main():
    ctx = ssl.create_default_context(cafile=sys.argv[1]); ctx.check_hostname = False
    t0 = time.monotonic(); dur = float(sys.argv[2]); last = [None]; submit = [True]
    while time.monotonic() - t0 < dur:
        try:
            await session(ctx, submit, t0, dur, last)
        except Exception as e:
            print(f"{time.monotonic()-t0:6.1f}s session dropped ({type(e).__name__}); reconnecting", flush=True)
            await asyncio.sleep(1)
asyncio.run(main())
