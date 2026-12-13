"""Pure verdict logic for the agent deploy-in-step HITL (hitl_agent_deploy_sync.py).

One two-channel analyzer capture (one sample clock) spans a multi-player
deploy_effect. Each channel's frames are classified by colour; the switch is the
first frame showing the new effect. The deploy passes when, on both fixtures, every
frame before the switch shows the old effect and every frame from it on shows the
new one (no dark frame, no flicker back: the owner's no-blipping rule), and the two
switches are at most one frame period (+ the time-base skew budget) apart.
"""

from __future__ import annotations

import json
import statistics
from dataclasses import dataclass, field
from typing import List, Optional, Sequence, Tuple

Pixel = Tuple[int, int, int]
Frame = Tuple[float, List[Pixel]]

#: A channel at or below this reads as off.
LIT = 24
#: How far apart two fixtures may switch beyond one frame period (ms): the time-base
#: skew target (docs/design/synced-show.md, hitl_time_base_skew TARGET_MS).
SKEW_BUDGET_MS = 20.0


def colour(px: Sequence[Pixel]) -> str:
    """The strip's colour as the lit channels of its median pixel ("r", "g", "rg",
    "" = dark)."""
    if not px:
        return "?"
    med = [statistics.median(p[i] for p in px) for i in range(3)]
    return "".join(ch for ch, v in zip("rgb", med) if v > LIT)


@dataclass
class Switch:
    at_s: Optional[float]
    frame_period_ms: float
    problems: List[str] = field(default_factory=list)


def find_switch(frames: Sequence[Frame], old: str, new: str) -> Switch:
    """Where a fixture went from `old` to `new`, and anything else it showed."""
    fs = sorted(frames, key=lambda f: f[0])
    gaps = [(b[0] - a[0]) * 1000.0 for a, b in zip(fs, fs[1:])]
    period = statistics.median(gaps) if gaps else 0.0
    cols = [colour(px) for _, px in fs]
    first = next((i for i, c in enumerate(cols) if c == new), None)
    sw = Switch(at_s=fs[first][0] if first is not None else None, frame_period_ms=period)
    if not fs:
        sw.problems.append("no frames captured")
        return sw
    if first is None:
        sw.problems.append(f"never showed {new!r} (saw {sorted(set(cols))})")
        return sw
    if first == 0:
        sw.problems.append(
            f"already showed {new!r} when the capture started (the switch wasn't captured)"
        )
    for i, c in enumerate(cols):
        want = old if i < first else new
        if c != want:
            sw.problems.append(
                f"frame {i} at {fs[i][0]:.4f}s shows {c!r}, expected {want!r}"
                + (" (dark frame)" if c == "" else "")
            )
            if len(sw.problems) > 5:
                break
    return sw


@dataclass
class Verdict:
    ok: bool
    skew_ms: Optional[float]
    limit_ms: float
    problems: List[str]


def verdict(a: Sequence[Frame], b: Sequence[Frame], old: str, new: str) -> Verdict:
    sa, sb = find_switch(a, old, new), find_switch(b, old, new)
    problems = [f"A: {p}" for p in sa.problems] + [f"B: {p}" for p in sb.problems]
    limit = max(sa.frame_period_ms, sb.frame_period_ms) + SKEW_BUDGET_MS
    skew = None
    if sa.at_s is not None and sb.at_s is not None:
        skew = (sb.at_s - sa.at_s) * 1000.0
        if abs(skew) > limit:
            problems.append(f"switched {skew:+.1f} ms apart (limit {limit:.1f} ms)")
    return Verdict(ok=not problems, skew_ms=skew, limit_ms=limit, problems=problems)


def deploy_summary(text: str) -> str | None:
    """A tool result's summary ("ok on all 2"), or None when the text isn't a result. (A
    substring test on the text with its spaces stripped never matched: it stripped the
    summary's own spaces too.)"""
    try:
        res = json.loads(text)
    except ValueError:
        return None
    return res.get("summary") if isinstance(res, dict) else None


def not_ok(text: str) -> str:
    """A tool result's entries that weren't ok (the whole text when it isn't JSON): what a
    failed deploy needs to show, which a prefix of the pretty-printed result cut off."""
    try:
        res = json.loads(text)
    except ValueError:
        return text[:2000]
    bad = [r for r in res.get("results", []) if not r.get("ok")]
    return json.dumps({"summary": res.get("summary"), "not_ok": bad})[:2000]
