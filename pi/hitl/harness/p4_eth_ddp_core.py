"""Pure logic of hitl_p4_eth_ddp.py: the LED shapes, what each must do, the verdict."""

from __future__ import annotations

import re
from dataclasses import dataclass

# Every shape here but the last ran with Ethernet on firmware 1.19.4 (the last left the lamp
# unreachable there). An update must not take Ethernet away from any of them.
MIN_FPS = 20.0  # 1.19.4: 84-92 frames/s sent for 343 + 1277, 31 on the strips for 1024 + 1024

_WIRE = re.compile(r"\[ft\] r\d+:\S+ w(\d+):")
_PANIC = re.compile(r"Guru Meditation|abort\(\) was called|Stack protection fault")


@dataclass(frozen=True)
class Shape:
    gpio0: int
    gpio1: int
    net: int  # LEDs of network output channel 2 (DDP)

    @property
    def total(self) -> int:
        return self.gpio0 + self.gpio1 + self.net

    def __str__(self) -> str:
        return f"{self.gpio0}+{self.gpio1}+{self.net}net"


SHAPES = (Shape(343, 0, 1277), Shape(810, 810, 0), Shape(1024, 1024, 0))


@dataclass
class Seen:
    """One look at the lamp over wss: None fields were never answered."""

    capacity: int = 0
    link_up: bool = False
    error: str = ""
    ddp_fps: float = 0.0
    ddp_errors: int = 0  # failed sends in the window
    wire_fps: float = 0.0
    answered: bool = True


def wire_fps(console: str) -> float:
    """Frames sent to the strips in the last full second the console reported."""
    m = _WIRE.findall(console or "")
    return float(m[-1]) if m else 0.0


def verdict(shape: Shape, seen: Seen, console: str = "") -> list[str]:
    """Why `shape` fails with Ethernet on; empty = pass."""
    if not seen.answered:
        return [f"{shape}: unreachable with Ethernet on"]
    why = []
    if seen.capacity < shape.total:
        why.append(f"{shape}: drives {seen.capacity} of {shape.total} LEDs")
    if seen.error or not seen.link_up:
        why.append(f"{shape}: Ethernet is off ({seen.error or 'no link'})")
    if shape.net and seen.ddp_fps < MIN_FPS:
        why.append(f"{shape}: {seen.ddp_fps:.1f} DDP frames/s, needs {MIN_FPS:g}")
    if shape.net and seen.ddp_errors:
        why.append(f"{shape}: {seen.ddp_errors} DDP sends failed")
    if shape.gpio0 + shape.gpio1 and seen.wire_fps < MIN_FPS:
        why.append(f"{shape}: {seen.wire_fps:.0f} frames/s on the strips, needs {MIN_FPS:g}")
    if _PANIC.search(console or ""):
        why.append(f"{shape}: the P4 panicked")
    return why
