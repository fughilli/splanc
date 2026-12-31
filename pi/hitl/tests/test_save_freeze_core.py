"""save_freeze_core: which effect changes count, which are slow, and the verdict."""

from __future__ import annotations

import unittest

import pytest
import save_freeze_core as core

T0 = 1_700_000_000 - (1_700_000_000 % 86400) + 36000  # 10:00:00 UTC
SENT = [T0 + 4.0 * i for i in range(40)]
END = T0 + 160.0


def _at(s: float, line: str) -> str:
    return f"10:{int(s // 60):02d}:{s % 60:06.3f}Z {line}\n"


def _load(i: int, gap_ms: int, erase: str = "2/118(3)", late: bool = False) -> str:
    """A save from 1.0 to 1.6 s after the change, and the once-a-second reports around it."""
    t = 4.0 * i
    out = _at(
        t + 0.9, "[ft] r40:1/2/99000 w40:1000/24000/99000 dt26 fps=45 sl=13-18"
    )  # the change itself
    out += _at(t + 1.6, f"[fs] wrote /lfs/fx.pb 2885 B us=600000 cpu=9000 er={erase} pr=12/30(4)")
    out += _at(t + 1.9, f"[ft] r40:1/2/3 w40:16000/24000/{gap_ms * 1000} dt26 fps=45 sl=13-18")
    if late:
        out += _at(t + 1.95, f"[late] n=1 max={gap_ms * 1000} ago_ms=700 why: tail_us=5")
    return out + _at(
        t + 3.2, "[ft] r40:1/2/3 w40:16000/24000/90000 dt26 fps=45 sl=13-18"
    )  # after it


def _run(*gaps: int, **kw) -> list[dict]:
    return core.loads("".join(_load(i, g, **kw) for i, g in enumerate(gaps)), SENT, END)


@pytest.mark.requirements("PR-41")
class SaveFreezeTest(unittest.TestCase):
    def test_a_fixed_lamp_passes(self) -> None:
        ld = _run(*[39] * 40)
        self.assertEqual(ld[0], {"erase_ms": 118, "erases": 2, "gap_us": 39000, "late": 0})
        self.assertEqual(core.verdict(ld, 0, "on")[0], "PASS")

    def test_a_lamp_that_freezes_fails(self) -> None:
        ld = _run(*[68] * 40, late=True)
        self.assertEqual(sum(x["late"] for x in ld), 40)
        self.assertEqual(core.verdict(ld, 0, "on")[0], "FAIL")

    def test_the_limit(self) -> None:
        self.assertEqual(core.verdict(_run(*[51] * 5, *[50] * 25), 0, "on")[0], "PASS")
        self.assertEqual(core.verdict(_run(*[51] * 6, *[50] * 24), 0, "on")[0], "FAIL")

    def test_saves_without_a_real_erase_dont_count(self) -> None:
        for erase in ("0/0(0)", "2/19(1)"):
            v, why = core.verdict(_run(*[39] * 40, erase=erase), 0, "on")
            self.assertEqual(v, "FAIL")
            self.assertIn("only 0 of the 30", why)

    def test_an_erase_without_the_pauses_counts(self) -> None:
        self.assertEqual(core.verdict(_run(*[35] * 40, erase="1/34(19)"), 0, "on")[0], "PASS")

    def test_too_few_loads_or_a_restart_or_no_suspend_fail(self) -> None:
        self.assertEqual(core.verdict(_run(*[39] * 29), 0, "on")[0], "FAIL")
        self.assertEqual(core.verdict(_run(*[39] * 40), 1, "on")[0], "FAIL")
        self.assertEqual(core.verdict(_run(*[39] * 40), 0, "off (flash)")[0], "FAIL")
        self.assertEqual(core.resets(_at(9, "ESP-ROM:esp32c6-20220919"), T0, END), 1)

    def test_an_unfixed_build_cant_pass_by_luck(self) -> None:
        # 772 of 773 loads were slow without the fix; even at half that rate:
        self.assertLess(core.pass_by_chance(0.5), 1e-3)
        self.assertLess(core.pass_by_chance(0.95), 1e-20)


if __name__ == "__main__":
    unittest.main()
