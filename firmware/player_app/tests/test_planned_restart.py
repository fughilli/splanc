"""Every planned restart of the player goes through planned_restart.h, so none skips a step.

Only the update path used to stop the P4's LED, DDP and Ethernet DMA before the reset; the
LED resize and console restarts did not.
"""

import re
from pathlib import Path

HERE = Path(__file__).parent.parent

# (file, how many): a reset right after lm_planned_restart_prepare(), or one in setup()
# before anything runs.
ALLOWED = {
    "main.cpp": 1,  # lm_planned_restart itself
    "ota_app.cpp": 2,  # the hand-off (after the shared step); the crash loop, in setup()
    "relay_main.cpp": 1,  # the C6 front end's storage reset, after netstack_prepare_restart()
    "ota_p4.cpp": 1,  # a refused rollback, after the shared step
}


def code(path: Path) -> str:
    """The file without its comments."""
    # Line comments first: one with "/*" in it ("/lfs/gm/*") would open a block.
    text = re.sub(r"//[^\n]*", "", path.read_text())
    return re.sub(r"/\*.*?\*/", "", text, flags=re.S)


def test_every_restart_is_the_shared_one() -> None:
    seen = {}
    for p in sorted([*HERE.glob("*.cpp"), *HERE.glob("*.h")]):
        n = len(re.findall(r"\besp_restart\s*\(\s*\)|\bESP\.restart\s*\(", code(p)))
        if n:
            seen[p.name] = n
    assert seen == ALLOWED, f"use lm_planned_restart() (planned_restart.h): {seen}"


def test_all_of_main_is_read() -> None:
    """A comment the stripping misreads would hide code: every function's opening line stays."""
    raw = (HERE / "main.cpp").read_text()
    heads = re.findall(r"^(?:static |extern )?[\w\"* ]+ \*?\w+\([^;{}]*\) \{", raw, flags=re.M)
    heads = [re.sub(r"//[^\n]*|/\*.*?\*/", "", h, flags=re.S) for h in heads]
    seen = code(HERE / "main.cpp")
    assert len(heads) > 200, len(heads)
    assert [h for h in heads if h not in seen] == []


def test_the_shared_step_stops_the_leds_first() -> None:
    body = code(HERE / "main.cpp").split("void lm_planned_restart_prepare(void) {")[1]
    body = body.split("\n}")[0]
    # On every chip: the C6 left garbage on the LED wire when only the P4 stopped (#2459).
    assert "#if" not in body
    assert body.index("quiesce_for_restart()") < body.index("netstack_prepare_restart()")


if __name__ == "__main__":
    test_every_restart_is_the_shared_one()
    test_all_of_main_is_read()
    test_the_shared_step_stops_the_leds_first()
