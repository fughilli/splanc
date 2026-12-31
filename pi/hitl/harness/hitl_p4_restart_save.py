"""P4: a setting changed right before a planned restart comes back (#2615), one `esp32p4-c6` unit.

  setup    USB-flash this branch's bundle (--erase-fs), Improv-provision (no kiosk).
  save     16 LEDs, a map and an effect; a uniform set with commit=true and, on the same
           session, at once ota_reboot TARGET_APP (a plain planned restart, well inside the
           1.5 s the save waits). After the restart the same effect runs and the uniform has
           the new value. A uniform set with commit=false and a restart: the saved value again.
  cleanup  USB-flash the published 1.19.5 bundle (--erase-fs) and read back its version.

Prints one `RESULT phase=<p> verdict=PASS|FAIL ...` per phase; the last line is PUBLISHED BACK
<device> or CLEANUP INCOMPLETE <device> <why>.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time

from hitl_client import ReserveError
from hitl_p4_bare_start import KIOSK_LEDS, BareGate, trust_problems
from hitl_p4_release_gate import EFFECT_SRC, IdentityMismatch, Phase, _b64, compile_fx, log
from provision import HarnessError

EFFECT_ID = "__restart_save"


def uniform_of(reply: dict) -> tuple[int, float] | None:
    """The first uniform with a value in an effect_uniforms reply: (slot, value)."""
    for u in reply.get("current") or []:
        if u.get("value"):
            return int(u.get("slot", 0)), float(u["value"][0])
    return None


class RestartSaveGate(BareGate):
    def __init__(self, args, res=None) -> None:
        super().__init__(args, res)
        self.minimal = True  # no kiosk

    def preflight(self) -> Phase:
        ph = Phase("preflight")
        bad = trust_problems(self.args.normal_tar)
        ph.check("trust", not bad, "; ".join(bad) or "TEST ring")
        return ph

    def restart_save(self) -> Phase:
        ph = Phase("save")
        asyncio.run(self._restart_save(ph))
        return ph

    async def _uniforms(self) -> dict:
        return await self._ask({"type": "get_effect_uniforms"}, "effect_uniforms", 15, tries=8)

    async def _restart_after(self, slot: int, value: float, commit: bool) -> None:
        """The uniform, then at once (same session) the plain planned restart."""
        await self._ask(
            {
                "type": "set_uniforms",
                "values": [{"slot": slot, "value": [value]}],
                "commit": commit,
            },
            "playback_state",
        )
        st = await self._ask({"type": "ota_reboot", "target": 0}, "ota_status", tries=1)
        log(f"[save] ota_reboot: {st}")
        await self._drop()
        await asyncio.sleep(20.0)

    async def _restart_save(self, ph: Phase) -> None:
        self._c = None
        try:
            await self._ask(
                {"type": "set_led_count", "led_count": KIOSK_LEDS, "channel": 0},
                "led_count_state",
                15,
            )
        finally:
            await self._drop()
        await asyncio.sleep(15.0)  # a new LED count restarts the player to size its buffers
        leds = [{"id": i, "xyz": [i / (KIOSK_LEDS - 1), 0.0, 0.0]} for i in range(KIOSK_LEDS)]
        try:
            await self._ask({"type": "get_hardware_config"}, "hardware_config_state", 15, tries=8)
            await self._submit_map(
                {
                    "type": "submit_map",
                    "map": {"map_id": "__rs", "led_count": KIOSK_LEDS, "leds": leds},
                }
            )
            await self._ask(
                {
                    "type": "submit_effect",
                    "effect_id": EFFECT_ID,
                    "name": "restart save test",
                    "fxb": _b64(compile_fx(self.args.fx_compile, EFFECT_SRC)),
                    "activate": True,
                },
                "result_ready",
                30,
            )
            await asyncio.sleep(5.0)  # the effect's own save (not the one under test)
            u = uniform_of(await self._uniforms())
            ph.check("uniform", u is not None, f"first uniform {u}")
            if u is None:
                return
            slot, base = u
            kept = base + 0.25
            t0 = time.monotonic()
            await self._restart_after(slot, kept, True)
            r = await self._uniforms()
            got = uniform_of(r)
            ph.note(f"restart with a just-saved uniform: back after {time.monotonic() - t0:.0f} s")
            ph.check("look_back", r.get("effectId") == EFFECT_ID, f"effect {r.get('effectId')!r}")
            ph.check(
                "saved_uniform_back",
                got is not None and abs(got[1] - kept) < 1e-3,
                f"{got} want {kept}",
            )
            await self._restart_after(slot, base + 0.5, False)
            got = uniform_of(await self._uniforms())
            ph.check(
                "live_uniform_not_kept",
                got is not None and abs(got[1] - kept) < 1e-3,
                f"{got} want {kept}",
            )
            starts = [x for x in self.capture_text().splitlines() if "reset_reason=" in x]
            ph.note(f"starts on the console: {starts[-4:]}")
        finally:
            await self._drop()

    def run(self) -> int:
        a = self.args
        pre = self.preflight()
        log(pre.line())
        if pre.verdict != "PASS":
            log("[rs] nothing reserved: fix the bundle first")
            return 1
        try:
            self.res.acquire()
            self.deadline = time.monotonic() + 15 * 60
            log(f"[rs] reserved {self.res.id} on {self.res.host} unit {self.res._unit}")
            for step in (self.setup, self.restart_save):
                try:
                    ph = step()
                except IdentityMismatch as e:
                    ph = Phase("identity")
                    ph.check("same_board", False, str(e))
                    self.phases.append(ph)
                    break
                except (HarnessError, ReserveError, Exception) as e:  # noqa: BLE001
                    ph = Phase(step.__name__)
                    ph.check("ran", False, f"{type(e).__name__}: {e}")
                self.phases.append(ph)
                if ph.verdict != "PASS":
                    break
            try:
                self.phases.append(self.cleanup())
            except Exception as e:  # noqa: BLE001
                ph = Phase("cleanup")
                ph.check("ran", False, f"{type(e).__name__}: {e}")
                self.phases.append(ph)
                self.cleanup_line = (
                    f"CLEANUP INCOMPLETE {a.device or self.res._unit} {type(e).__name__}: {e}"
                )
        finally:
            self._close_forward()
            os.environ.setdefault("HITL_SERIAL_LOG_DIR", a.log_dir)
            self.res.release()
        for ph in self.phases:
            log(ph.line())
            for n in ph.notes:
                log(f"    {n}")
        log(
            self.cleanup_line
            or f"CLEANUP INCOMPLETE {a.device or self.res._unit} the clean-up never ran"
        )
        return 0 if all(p.verdict == "PASS" for p in self.phases) else 1


def parse_args(argv=None):
    from hitl_p4_bare_start import _fx_compile_default

    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--server", default="http://hitl-rig-1:8087")
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER") or "p4-restart-save")
    ap.add_argument("--device", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--normal-tar", required=True)
    ap.add_argument("--cleanup-tar", required=True)
    ap.add_argument("--cleanup-version", default="1.19.5")
    ap.add_argument("--cleanup-commit", default="5cace5a7c5")
    ap.add_argument("--log-dir", required=True)
    ap.add_argument("--fx-compile", default=_fx_compile_default())
    ap.add_argument("--min-console-lines", type=int, default=10)
    a = ap.parse_args(argv)
    a.part = "C"  # the base's minimal set-up (no kiosk)
    return a


if __name__ == "__main__":
    sys.exit(RestartSaveGate(parse_args()).run())
