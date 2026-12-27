"""Pure verdict of the P4 frame-time A/B (hitl_p4_frame_ab.py): image B against image A on
the same board, at 1024+1024 LEDs with Ethernet on, effect by effect and in crossfades.

Each measurement is a settled PerfReport: its per-frame ticks (`frameCycles`) give the
frame's median and 95th percentile. Rounds alternate A, B, A, B, so a board that drifts
(temperature, a busy AP) moves both images alike; each image's figure is the median of its
rounds. B fails when any effect's median frame is more than `margin` slower than A's (the
fx_bench margin), or when the geometric mean over all effects moves by more than `drift`
(a broad slowdown that no single effect shows).
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass

MARGIN = 0.05  # fx_bench's default per-effect margin (fx_bench_core.frame_gate_rule)
DRIFT = 0.01  # the geometric mean over every effect


@dataclass(frozen=True)
class Frames:
    median: float
    p95: float
    n: int
    overruns: int


def frames(report: dict) -> Frames | None:
    """A PerfReport (proto JSON) as frame statistics; None without ticks."""
    ticks = [
        int(t.get("frameCycles", 0)) for t in report.get("ticks") or [] if t.get("frameCycles")
    ]
    if not ticks:
        return None
    ticks.sort()
    p95 = ticks[min(len(ticks) - 1, int(math.ceil(0.95 * len(ticks))) - 1)]
    return Frames(
        statistics.median(ticks), float(p95), len(ticks), int(report.get("overruns", 0) or 0)
    )


def per_image(rounds: list[dict[str, Frames]]) -> dict[str, Frames]:
    """One figure per label: the median over the image's rounds (labels every round has)."""
    labels = set.intersection(*(set(r) for r in rounds)) if rounds else set()
    out = {}
    for k in sorted(labels):
        fs = [r[k] for r in rounds]
        out[k] = Frames(
            statistics.median(f.median for f in fs),
            statistics.median(f.p95 for f in fs),
            sum(f.n for f in fs),
            max(f.overruns for f in fs),
        )
    return out


@dataclass(frozen=True)
class Verdict:
    rows: list[
        tuple[str, float, float, float, float, float]
    ]  # label, A med, B med, ratio, A p95, B p95
    geomean: float
    why: list[str]


def compare(
    a: dict[str, Frames], b: dict[str, Frames], margin: float = MARGIN, drift: float = DRIFT
) -> Verdict:
    rows, why = [], []
    for k in sorted(set(a) & set(b)):
        r = b[k].median / a[k].median
        rows.append((k, a[k].median, b[k].median, r, a[k].p95, b[k].p95))
        if r > 1 + margin:
            why.append(f"{k}: median frame {r:.3f}x A's (margin {margin:.0%})")
    missing = sorted(set(a) ^ set(b))
    if missing:
        why.append(f"measured on one image only: {', '.join(missing)}")
    g = math.exp(statistics.mean(math.log(r[3]) for r in rows)) if rows else 1.0
    if abs(g - 1) > drift:
        why.append(f"geometric mean of the medians moved {g:.3f}x (allowed {drift:.0%})")
    return Verdict(rows, g, why)


def table(v: Verdict, cpu_hz: int) -> str:
    us = 1e6 / cpu_hz if cpu_hz else 1.0
    lines = [f"{'effect':36}{'A us':>9}{'B us':>9}{'B/A':>7}{'A p95':>9}{'B p95':>9}"]
    for k, am, bm, r, ap, bp in v.rows:
        lines.append(f"{k:36}{am * us:9.0f}{bm * us:9.0f}{r:7.3f}{ap * us:9.0f}{bp * us:9.0f}")
    lines.append(f"geometric mean B/A {v.geomean:.3f}")
    return "\n".join(lines)
