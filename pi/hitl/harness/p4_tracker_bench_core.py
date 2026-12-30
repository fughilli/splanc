"""Verdict for hitl_p4_tracker_bench.py over the P4's console (pure, host-tested).

The tracker task's stack is in PSRAM (tracker_service.cpp). No rig has a Vive tracker, so
the bench runs the task on a synthetic one (lh_synth.rs, console `TRACKER SYNTH PSRAM|
INTERNAL`), once with the stack in internal RAM and once in PSRAM (a boot each), and reads
from each run:

- that the task started, where its stack went and what internal RAM it took
  (`[tracker] task started on the synthetic tracker, stack N B in X (internal RAM a -> b B
  free)`), and that the kernel locked (`lh: tracking started`);
- the time per filter step, quiet and while the file writer saves to flash (`FLASH LOAD`):
  the `[tracker] cpu` line's IMU step and pose step (µs, mean and max);
- the lights' frame rate in the same windows: the `[ft]` line's frames out per second.

PSRAM is the shipped placement; it fails if it is clearly slower than internal RAM.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_STARTED = re.compile(
    r"task started on the synthetic tracker, stack (\d+) B in (PSRAM|internal RAM) "
    r"\(internal RAM (\d+) -> (\d+) B free\)"
)
_CPU = re.compile(
    r"\[tracker\] cpu ([\d.]+)% of a core: decode \d+ x [\d.]+ us \(max [\d.]+\), "
    r"imu (\d+) x ([\d.]+) \(([\d.]+)\), light (\d+) x ([\d.]+) \(([\d.]+)\), "
    r"pose (\d+) x ([\d.]+) \(([\d.]+)\)"
)
_WIRE = re.compile(r"\[ft\] r\d+:\S+ w(\d+):")
_LOAD_ON = "[fs] console: saving to flash"
_LOAD_OFF = "[fs] flash load done"
_RESET = re.compile(r"\brst:0x[0-9a-f]+ \(")
_PANIC = re.compile(r"Guru Meditation|abort\(\) was called|Stack protection fault|assert failed")

# PSRAM against internal RAM: slower than this is "clearly slower" (a mean pose step 25 %
# longer, or the lights 3 % fewer frames a second).
MAX_STEP_RATIO = 1.25
MAX_FPS_DROP = 0.03
# The windows' first lines are left out: the lock settles, the writer gets going.
SKIP_LINES = 2


@dataclass
class Window:
    imu_us: list[float] = field(default_factory=list)  # mean IMU step per status line
    pose_us: list[float] = field(default_factory=list)  # mean pose step per status line
    pose_max_us: float = 0.0
    cpu_pct: list[float] = field(default_factory=list)
    fps: list[int] = field(default_factory=list)

    @staticmethod
    def _mean(v):
        return sum(v) / len(v) if v else 0.0

    @property
    def pose(self) -> float:
        return self._mean(self.pose_us)

    @property
    def imu(self) -> float:
        return self._mean(self.imu_us)

    @property
    def frames(self) -> float:
        return self._mean(self.fps)

    def __str__(self) -> str:
        return (
            f"pose step {self.pose:.0f} us (max {self.pose_max_us:.0f}), imu step {self.imu:.0f} us, "
            f"cpu {self._mean(self.cpu_pct):.1f}%, {self.frames:.1f} frames/s"
        )


@dataclass
class Run:
    placement: str = ""  # "PSRAM" / "internal RAM", from the task's start line
    stack: int = 0
    internal_taken: int = 0  # internal RAM the task's creation took (bytes)
    locked: bool = False
    panic: str = ""
    quiet: Window = field(default_factory=Window)
    loaded: Window = field(default_factory=Window)

    def __str__(self) -> str:
        return (
            f"stack in {self.placement or '?'} (took {self.internal_taken} B internal), "
            f"{'locked' if self.locked else 'never locked'}; quiet: {self.quiet}; saving: {self.loaded}"
        )


def read(console: str) -> Run:
    """One boot's run."""
    r = Run()
    loaded = False
    seen = {"quiet": 0, "loaded": 0}
    done = False
    for line in console.splitlines():
        m = _STARTED.search(line)
        if m:
            r.stack, r.placement = int(m[1]), m[2]
            r.internal_taken = int(m[3]) - int(m[4])
        if "lh: tracking started" in line:
            r.locked = True
        if _LOAD_ON in line:
            loaded = True
        if not r.panic and _PANIC.search(line):
            r.panic = line.strip()
        if _RESET.search(line):
            break  # the next boot: no tracker, other LED counts
        if _LOAD_OFF in line:
            done = True  # the measurements end with the load (a crash after it still counts)
        if done:
            continue
        key = "loaded" if loaded else "quiet"
        w = r.loaded if loaded else r.quiet
        m = _CPU.search(line)
        if (
            m and r.locked and int(m[8])
        ):  # groups: cpu; imu n, mean, max; light ...; pose n, mean, max
            seen[key] += 1
            if seen[key] > SKIP_LINES:
                w.cpu_pct.append(float(m[1]))
                w.imu_us.append(float(m[3]))
                w.pose_us.append(float(m[9]))
                w.pose_max_us = max(w.pose_max_us, float(m[10]))
        m = _WIRE.search(line)
        if m and r.locked and seen[key] > SKIP_LINES:
            w.fps.append(int(m[1]))
    return r


def verdict(internal: Run, psram: Run) -> list[str]:
    """Why the PSRAM stack fails against internal RAM; empty = pass."""
    why = []
    for want, r in (("internal RAM", internal), ("PSRAM", psram)):
        if r.placement != want:
            why.append(
                f"the {want} run: the task did not start there ({r.placement or 'not started'})"
            )
            continue
        if r.panic:
            why.append(f"the {want} run crashed: {r.panic}")
        if not r.locked:
            why.append(f"the {want} run: the kernel never locked onto the synthetic tracker")
        for name, w in (("quiet", r.quiet), ("saving to flash", r.loaded)):
            if not w.pose_us or not w.fps:
                why.append(f"the {want} run: no {name} measurements")
    if why:
        return why
    for name, a, b in (
        ("quiet", internal.quiet, psram.quiet),
        ("saving to flash", internal.loaded, psram.loaded),
    ):
        if b.pose > a.pose * MAX_STEP_RATIO:
            why.append(
                f"{name}: a pose step takes {b.pose:.0f} us on PSRAM, {a.pose:.0f} us on internal RAM"
            )
        if b.frames < a.frames * (1 - MAX_FPS_DROP):
            why.append(
                f"{name}: {b.frames:.1f} frames/s with the stack in PSRAM, {a.frames:.1f} in internal RAM"
            )
    return why


STACK = 12288  # the released stack (tracker_service.cpp kTaskStack)


def pair_order(pairs: int) -> list[str]:
    """The boots of the comparison: pairs of both modes, the first of a pair alternating (a
    board that drifts over the run then favours neither)."""
    a, b = "INTERNAL", "INTERNAL32"
    return [m for k in range(pairs) for m in ((a, b) if k % 2 == 0 else (b, a))]


def verdict_start(r: Run) -> list[str]:
    """Why the released tracker task does not run here; empty = pass."""
    if r.placement != "internal RAM" or r.stack != STACK:
        return [
            f"not started in internal RAM with {STACK} B ({r.placement or 'not started'}, {r.stack})"
        ]
    if r.panic:
        return [f"crashed: {r.panic}"]
    if not r.locked or not r.quiet.fps or not r.quiet.pose_us:
        return ["it never locked onto the synthetic tracker, or the lights stopped"]
    return []


@dataclass
class PairsVerdict:
    why: list[str]
    summary: str


# Boots vary by several frames/s (per-pair sd ~9% on rig-4 p4-c), so the verdict is one-sided:
# the 12 KB stack fails only if its mean frame-rate change minus two standard errors is
# below -MAX_FPS_DROP (it may cost 3% at most, with ~97% confidence).
def verdict_pairs(pairs: list[tuple[Run, Run]]) -> PairsVerdict:
    """12 KB (first) against 32 KB (second) boots, paired in alternation on one board. Boots
    vary by several frames/s, so the verdict is on the mean of the per-pair relative change,
    with its standard error: mean - 2 * SE must stay above -MAX_FPS_DROP."""
    why = []
    for k, (new, ref) in enumerate(pairs):
        for name, r, want in (("12 KB", new, STACK), ("32 KB", ref, 32768)):
            tag = f"pair {k + 1} {name}"
            if r.placement != "internal RAM" or r.stack != want:
                why.append(
                    f"{tag}: not started in internal RAM with {want} B ({r.placement or 'not started'}, {r.stack})"
                )
            elif r.panic:
                why.append(f"{tag} crashed: {r.panic}")
            elif not r.locked or not r.quiet.fps or not r.quiet.pose_us:
                why.append(f"{tag}: no lock or no quiet measurements")
    if why or len(pairs) < 2:
        return PairsVerdict(why or ["fewer than 2 pairs"], "")
    d = [new.quiet.frames / ref.quiet.frames - 1 for new, ref in pairs]
    n = len(d)
    mean = sum(d) / n
    sd = (sum((x - mean) ** 2 for x in d) / (n - 1)) ** 0.5
    se = sd / n**0.5
    step = [new.quiet.pose / ref.quiet.pose - 1 for new, ref in pairs]
    ms = sum(step) / n
    summary = (
        f"{n} pairs: frame rate {mean * 100:+.1f}% (per-pair sd {sd * 100:.1f}%, "
        f"standard error {se * 100:.1f}%), pose step {ms * 100:+.1f}%; "
        f"12 KB {sum(p[0].quiet.frames for p in pairs) / n:.1f} frames/s, "
        f"32 KB {sum(p[1].quiet.frames for p in pairs) / n:.1f}"
    )
    summary += f"; one-sided bound (mean - 2 SE) {(mean - 2 * se) * 100:+.1f}%"
    if mean - 2 * se < -MAX_FPS_DROP:
        why.append(
            f"the 12 KB stack may cost more than {MAX_FPS_DROP * 100:.0f}% of the frames: {summary}"
        )
    if ms > MAX_STEP_RATIO - 1:
        why.append(f"the 12 KB stack slows the filter: {summary}")
    return PairsVerdict(why, summary)
