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
    "ota_p4.cpp": 1,  # a refused rollback, after the shared step
}


def code(path: Path) -> str:
    """The file without its comments."""
    text = re.sub(r"/\*.*?\*/", "", path.read_text(), flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def test_every_restart_is_the_shared_one() -> None:
    seen = {}
    for p in sorted([*HERE.glob("*.cpp"), *HERE.glob("*.h")]):
        n = len(re.findall(r"\besp_restart\s*\(\s*\)|\bESP\.restart\s*\(", code(p)))
        if n:
            seen[p.name] = n
    assert seen == ALLOWED, f"use lm_planned_restart() (planned_restart.h): {seen}"


def test_the_shared_step_stops_the_p4_first() -> None:
    body = code(HERE / "main.cpp").split("void lm_planned_restart_prepare(void) {")[1]
    body = body.split("\n}")[0]
    assert body.index("quiesce_for_restart()") < body.index("netstack_prepare_restart()")


if __name__ == "__main__":
    test_every_restart_is_the_shared_one()
    test_the_shared_step_stops_the_p4_first()
