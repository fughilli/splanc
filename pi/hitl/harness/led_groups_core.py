"""Pure logic for the LED-groups HITL gate (hitl_led_groups.py, docs/design/led-groups.md
§10.7) and the fx_bench groups mode (fx_bench.py --groups).

The gate drives a real netstack C6: a 60-LED map, groups, a group effect linked through a
group module, the output read back with the FX debugger, a reboot (the module comes back
from /lfs/gm), new groups (STALE, the lanes keep rendering, then a fresh module relinks
live), a stale module refused, a missing group rendering empty, and a 2048-LED bake whose
time comes off the `[gm] bake` serial line.

Check bookkeeping and the verdict are kiosk_core's: any failed check, or a phase cut short,
FAILS (D-648: a DUT, firmware or rig problem fails CI, never a SKIP).
Pure (no I/O): unit-tested in //pi/hitl/tests:test_led_groups_core.
"""

from __future__ import annotations

import base64
import re
from typing import Iterable, Sequence

from kiosk_core import FAIL, PASS, SKIP, Run, failures, verdict  # noqa: F401

PHASES = (
    "setup",
    "link",
    "reboot",
    "stale",
    "refuse",
    "missing",
    "bake",
    "la",
    "driver",
)

LEDS = 60
MAP_ID = "__grp"
# tips.tip1 = 10..19, tips.tip2 = 40..44, core = 0..9, 20..39, 45..59.
TIP2 = [40, 5]
CORE = [0, 10, 20, 20, 45, 15]
TIP1 = [10, 10]
TIP1_NEW = [12, 3]

# The gate's effect: tips red (green = position in tip1), everything else blue.
EFFECT = """vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, group_t("tips.tip1"), 0.0); }
  return vec3(0.0, 0.0, 1.0);
}
"""
# A group the fixture doesn't have: it deploys and renders as an empty group.
EFFECT_MISSING = """vec3 shade(Led led) {
  if (in_group("nope")) { return vec3(1.0, 0.0, 0.0); }
  return vec3(0.0, 0.0, 1.0);
}
"""

# The 2048-LED bake: six per-LED (LED_CONST) imports, over fragmented groups.
BAKE_LEDS = 2048
BAKE_EFFECT = """vec3 shade(Led led) {
  float r = 0.0;
  float g = 0.0;
  if (in_group("a")) { r = group_t("a"); }
  if (in_group("b")) { g = group_t("b"); }
  float b = float(group_index("a") + group_index("b") + 2) / 18.0;
  return vec3(r, g, b);
}
"""
# One frame at 30 fps: a bake longer than this is a visible stall (R2: split it).
BAKE_LIMIT_US = 33_000

# FxLinkState names as proto3 JSON spells them.
LINK_NONE = "FX_LINK_NONE"
LINK_OK = "FX_LINK_OK"
LINK_NO_MODULE = "FX_LINK_NO_MODULE"
LINK_PARTIAL = "FX_LINK_PARTIAL"
LINK_STALE = "FX_LINK_STALE"
_LINK_BY_NUM = {0: LINK_NONE, 1: LINK_OK, 2: LINK_NO_MODULE, 3: LINK_PARTIAL, 4: LINK_STALE}


def groups_doc(tip1: Sequence[int] = TIP1, map_id: str = MAP_ID) -> dict:
    """The gate's LedGroups (proto3 JSON / fx_compile --groups shape)."""
    return {
        "map_id": map_id,
        "groups": [
            {"path": "tips.tip1", "ranges": list(tip1)},
            {"path": "tips.tip2", "ranges": list(TIP2)},
            {"path": "core", "ranges": list(CORE)},
        ],
    }


def ranges_ids(ranges: Sequence[int]) -> list[int]:
    """Flat [start, count, ...] -> the LED ids."""
    out: list[int] = []
    for i in range(0, len(ranges) - 1, 2):
        out.extend(range(ranges[i], ranges[i] + ranges[i + 1]))
    return out


def tip_ids(tip1: Sequence[int] = TIP1) -> set[int]:
    return set(ranges_ids(tip1)) | set(ranges_ids(TIP2))


def bake_groups_doc(map_id: str, leds: int = BAKE_LEDS, children: int = 4) -> dict:
    """Groups for the 2048-LED bake: `a` and `b`, each `children` children of four
    strided runs (so the module is a real tree, not one range per group). Four
    children keep every slot in the C6's 4 KB module (eight drop group_t)."""
    groups = []
    run = 8
    for name, phase in (("a", 0), ("b", run * 2)):
        for c in range(children):
            ranges: list[int] = []
            for k in range(4):
                start = phase + (k * children + c) * (leds // (4 * children))
                if start + run <= leds:
                    ranges += [start, run]
            groups.append({"path": f"{name}.c{c}", "ranges": ranges})
    return {"map_id": map_id, "groups": groups}


def b64(v) -> bytes:
    return base64.b64decode(v) if v else b""


def pixels(output: bytes, n: int) -> list[tuple[int, int, int]]:
    """SECTION_OUTPUT bytes (R, G, B per LED) -> the first `n` LEDs."""
    return [tuple(output[3 * i : 3 * i + 3]) for i in range(min(n, len(output) // 3))]


def red(c: Sequence[int]) -> bool:
    return c[0] >= 40 and c[0] > 2 * c[2]


def blue(c: Sequence[int]) -> bool:
    return c[2] >= 40 and c[2] > 2 * c[0]


def pattern_problems(
    px: Sequence[Sequence[int]], tips: Iterable[int], tip1: Sequence[int], n: int = LEDS
) -> list[str]:
    """Tips red-dominant, everything else blue-dominant, green rising across tip1 (first
    lowest, last highest, never falling). Returns what is wrong (empty = the pattern)."""
    tips = set(tips)
    out: list[str] = []
    if len(px) < n:
        return [f"only {len(px)} of {n} LEDs in the snapshot"]
    bad_tip = [i for i in range(n) if i in tips and not red(px[i])]
    bad_rest = [i for i in range(n) if i not in tips and not blue(px[i])]
    if bad_tip:
        out.append(f"not red: {bad_tip[:8]} e.g. {tuple(px[bad_tip[0]])}")
    if bad_rest:
        out.append(f"not blue: {bad_rest[:8]} e.g. {tuple(px[bad_rest[0]])}")
    ids = ranges_ids(tip1)
    g = [px[i][1] for i in ids]
    if len(g) > 1:
        if any(b < a for a, b in zip(g, g[1:])) or g[-1] <= g[0]:
            out.append(f"green does not rise across tip1 {ids[0]}..{ids[-1]}: {g}")
    return out


def all_blue_problems(px: Sequence[Sequence[int]], n: int = LEDS) -> list[str]:
    bad = [i for i in range(min(n, len(px))) if not blue(px[i])]
    if len(px) < n:
        return [f"only {len(px)} of {n} LEDs in the snapshot"]
    return [f"not blue: {bad[:8]} e.g. {tuple(px[bad[0]])}"] if bad else []


def link_state(v) -> str:
    """StoredEffect.link (a name, a number, or absent = NONE) -> the enum name."""
    if v is None or v == "":
        return LINK_NONE
    if isinstance(v, int):
        return _LINK_BY_NUM.get(v, str(v))
    return str(v)


def deck_link(effect_list: dict, deck: int = 0) -> dict | None:
    """list_effects' entry for `deck`: {id, link, import_hash, module_hash}."""
    for e in (effect_list or {}).get("effects", []) or []:
        if int(e.get("deck", 0) or 0) == deck:
            return {
                "id": e.get("effectId") or e.get("effect_id") or "",
                "link": link_state(e.get("link")),
                "import_hash": int(e.get("importHash", e.get("import_hash", 0)) or 0),
                "module_hash": int(e.get("moduleHash", e.get("module_hash", 0)) or 0),
            }
    return None


def fnv1a32(b: bytes) -> int:
    """FNV-1a 32 (the module hash the device reports for a bound module)."""
    h = 0x811C9DC5
    for x in b:
        h = ((h ^ x) * 0x01000193) & 0xFFFFFFFF
    return h


def region_header(region: bytes) -> tuple[int, int] | None:
    """SECTION_LINK: (n_slots, state) from the region header, None when empty."""
    return (region[0], region[1]) if len(region) >= 8 else None


_BAKE = re.compile(r"\[gm\] bake (\w+) ((?:\w+=\d+\s*)+)")


def parse_bake_lines(text: str) -> list[dict]:
    """Every `[gm] bake <why> us=.. max_us=.. leds=.. lanes=.. live=.. bytes=.. n=..`
    serial line, in order, as {why, us, max_us, leds, lanes, live, bytes, n}."""
    out = []
    for m in _BAKE.finditer(text or ""):
        d: dict = {"why": m.group(1)}
        for kv in m.group(2).split():
            k, _, v = kv.partition("=")
            d[k] = int(v)
        out.append(d)
    return out


def bake_result(lines: Sequence[dict], min_leds: int = BAKE_LEDS) -> dict | None:
    """The slowest lane bake over at least `min_leds` LEDs: {us, max_us, leds, lanes,
    live, bytes, why, count, all_us}, or None when the log has none. `us` is that bake's
    own time; `max_us` the firmware's running maximum (any bake since boot)."""
    big = [d for d in lines if d.get("leds", 0) >= min_leds and d.get("lanes", 0) > 0]
    if not big:
        return None
    worst = max(big, key=lambda d: d.get("us", 0))
    return {
        "us": worst.get("us", 0),
        "max_us": max(d.get("max_us", 0) for d in big),
        "leds": worst.get("leds", 0),
        "lanes": worst.get("lanes", 0),
        "live": worst.get("live", 0),
        "bytes": worst.get("bytes", 0),
        "why": worst.get("why", ""),
        "count": len(big),
        "all_us": [d.get("us", 0) for d in big],
    }


def la_problems(
    px: Sequence[Sequence[int]], tips: Iterable[int], n: int = LEDS
) -> list[str] | None:
    """The wire as the logic analyzer decoded it: every non-tip LED lit on one channel
    (blue, wherever the strip's colour order puts it) and every tip lit with that channel
    dark (red, rising to yellow across tip1). Robust to colour order and brightness. None
    when the capture holds too few pixels to judge.

    The analyzer's software trigger arms anywhere in the repainted frame, so a capture
    starts at some LED k and runs on into the next frame (pixels k.., then 0..): judged
    at the rotation that fits best (la_offset). A tear at a repaint seam fails every
    rotation; the caller re-captures (la_judge)."""
    if len(px) < n:
        return None
    tips = set(tips)
    return _la_at(px, tips, n, la_offset(px, tips, n))


def la_offset(px: Sequence[Sequence[int]], tips: Iterable[int], n: int = LEDS) -> int:
    """The LED the capture starts at: the rotation k (px[j] is LED (k + j) % n) whose
    window has the fewest LEDs out of pattern, preferring 0."""
    tips = set(tips)
    best, best_bad = 0, None
    for k in range(n):
        bad = _la_bad(px, tips, n, k, best_bad)
        if bad == 0:
            return k
        if best_bad is None or bad < best_bad:
            best, best_bad = k, bad
    return best


def _dom(c) -> int:
    return max(range(3), key=lambda i: c[i])


def _tip_ok(c, ch: int) -> bool:
    return max(c) > 8 and 2 * c[ch] < max(c)


def _la_bad(px, tips: set, n: int, k: int, limit: int | None) -> int:
    """LEDs out of pattern at rotation k (stops counting at `limit`)."""
    ch = None
    bad = 0
    for j in range(n):
        c = px[j]
        if (k + j) % n in tips:
            ok = ch is None or _tip_ok(c, ch)
        else:
            if ch is None:
                ch = _dom(c)
            ok = _dom(c) == ch
        if not ok:
            bad += 1
            if limit is not None and bad >= limit:
                return bad
    return bad


def _la_at(px, tips: set, n: int, k: int) -> list[str]:
    led_px = [px[(i - k) % n] for i in range(n)]
    at = f" (capture from LED {k})"
    rest_dom = {_dom(led_px[i]) for i in range(n) if i not in tips}
    if len(rest_dom) != 1:
        return [f"non-tips mix dominant channels {sorted(rest_dom)}{at}"]
    ch = rest_dom.pop()
    bad = [i for i in tips if i < n and not _tip_ok(led_px[i], ch)]
    return [f"tips lit on the non-tip channel {ch}: {sorted(bad)[:8]}{at}"] if bad else []


def la_judge(capture, tips: Iterable[int], n: int = LEDS, attempts: int = 3):
    """Capture until one matches: a tear at a repaint seam clears on a fresh capture, a
    real mismatch fails every one. `(problems, pixels, captures)`; problems None = too
    short to judge; pixels None = no analyzer."""
    tips = set(tips)
    last: tuple = (None, None, 0)
    for a in range(1, attempts + 1):
        px = capture()
        if px is None:
            return None, None, a
        probs = la_problems(px, tips, n)
        if probs == []:
            return probs, px, a
        if probs is not None or last[0] is None:
            last = (probs, px, a)
    return last


def unit_has_analyzer(status: dict, unit: str) -> bool:
    """From a rig's /status: the rig's logic analyzer is present and wired to `unit`'s
    LED strip (the unit advertises `logic-analyzer-led-strip`)."""
    u = next((u for u in (status.get("units") or []) if u.get("name") == unit), None)
    if not u or "logic-analyzer-led-strip" not in (u.get("capabilities") or []):
        return False
    a = next((s for s in (status.get("shared") or []) if s.get("kind") == "logic-analyzer"), None)
    return bool(a and a.get("present"))


def result_line(run: Run, fw: str | None = None, extra: dict | None = None) -> str:
    by_phase: dict[str, list[bool]] = {}
    for c in run.checks:
        by_phase.setdefault(c.phase, []).append(c.ok)
    parts = [f"{p}={sum(v)}/{len(v)}" for p in PHASES if (v := by_phase.get(p)) is not None]
    for k, v in (extra or {}).items():
        parts.append(f"{k}={v}")
    if run.skipped:
        parts.append("skipped=" + ",".join(run.skipped))
    return f"RESULT led_groups verdict={verdict(run)} fw={fw} " + " ".join(parts)


# -- fx_bench groups mode (fx_bench.py --groups) ------------------------------------------

# Acceptance (docs/design/led-groups.md §10.7), per-LED cycles at 256 LEDs.
G1_PCT = 0.03
G1_MIN_CYCLES = 15
G2_CYCLES = 60


def per_led(sample: dict) -> float | None:
    """A bench sample's frame cycles per LED."""
    leds = int(sample.get("ledCount", 0) or 0)
    fr = int(sample.get("measuredFrameCycles", 0) or 0)
    return fr / leds if leds > 0 and fr > 0 else None


def _same_lock(test: dict, base: dict) -> tuple[list[dict] | None, str]:
    """(test, base) as frames with the same cache-lock state, and how; the first is None when
    they cannot be compared. The program that lost the lock had locked frames before: the best
    of them (`lockedFrameCycles`) is within 0.5 % of what a kept lock measures. As the best of
    several it can favour a test program that lost the lock, by up to 12 cycles per LED. When
    that one never had a good locked frame, its unlocked frame is held against the base's
    unlocked one, which the lamp reads a little low, so that errs towards a failure. The other
    way round it would err towards a pass, so there is no verdict."""
    if "lockKept" not in test or "lockKept" not in base:
        return [test, base], ""
    if test["lockKept"] == base["lockKept"]:
        # Both dropped: a frame without the lock varies by 2 % from build to build and program
        # to program, the best locked ones do not.
        if test["lockKept"] or not (test["lockedFrameCycles"] and base["lockedFrameCycles"]):
            return [test, base], ""
        pair = [{**p, "measuredFrameCycles": p["lockedFrameCycles"]} for p in (test, base)]
        return pair, "both by their best locked frame, the locks were dropped"
    lost = base if test["lockKept"] else test
    if lost.get("lockedFrameCycles"):
        locked = {**lost, "measuredFrameCycles": lost["lockedFrameCycles"]}
        how = f"{lost['label']} by its best locked frame, the lock was dropped"
        return ([test, locked] if lost is base else [locked, base]), how
    if lost is test and base.get("unlockedFrameCycles"):
        base = {**base, "measuredFrameCycles": base["unlockedFrameCycles"]}
        return [test, base], "both without the cache lock"
    return None, f"{lost['label']} never ran well with the cache lock, nothing to compare"


def groups_acceptance(samples: Sequence[dict]) -> dict:
    """The groups bench verdict from its samples (by label grp_base, grp_memo,
    grp_helper_base, grp_helper): G1 = grp_memo <= grp_base + max(3%, 15 cycles) per LED;
    G2 = grp_helper <= grp_helper_base + 60 cycles per LED. A missing sample FAILS.

    A C6 frame costs about 8 % less with the cache lock, and the lamp may keep the lock for one
    program of a pair and drop it for the other. That difference is the lock's, not the
    groups', so such a pair is compared by `_same_lock`. Same limits."""
    raw = {s.get("label"): s for s in samples}
    rows = []
    ok = True
    for name, test, base, allow in (
        ("G1", "grp_memo", "grp_base", lambda b: max(G1_PCT * b, G1_MIN_CYCLES)),
        ("G2", "grp_helper", "grp_helper_base", lambda b: G2_CYCLES),
    ):
        pair = [raw.get(test) or {}, raw.get(base) or {}]
        pair, how = _same_lock(*pair)
        if pair is None:
            rows.append({"gate": name, "ok": False, "why": how})
            ok = False
            continue
        t, b = per_led(pair[0]), per_led(pair[1])
        if t is None or b is None:
            rows.append(
                {"gate": name, "ok": False, "why": f"missing {test if t is None else base}"}
            )
            ok = False
            continue
        limit = b + allow(b)
        good = t <= limit
        ok = ok and good
        rows.append(
            {
                "gate": name,
                "ok": good,
                "test": test,
                "base": base,
                "test_per_led": round(t, 1),
                "base_per_led": round(b, 1),
                "delta": round(t - b, 1),
                "limit_per_led": round(limit, 1),
                "how": how,
            }
        )
    return {"ok": ok, "gates": rows}


def acceptance_lines(acc: dict) -> list[str]:
    out = []
    for r in acc["gates"]:
        if "why" in r:
            out.append(f"[groups] {r['gate']} FAIL: {r['why']}")
            continue
        out.append(
            f"[groups] {r['gate']} {'PASS' if r['ok'] else 'FAIL'}: {r['test']} "
            f"{r['test_per_led']} cy/LED vs {r['base']} {r['base_per_led']} "
            f"({r['delta']:+}, limit {r['limit_per_led']})"
            + (f", {r['how']}" if r.get("how") else "")
        )
    out.append(f"RESULT fx_bench_groups verdict={'PASS' if acc['ok'] else 'FAIL'}")
    return out
