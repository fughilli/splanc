#!/usr/bin/env python3
"""Generate dashboards/ram-attribution.json (the firmware RAM attribution dashboard).

Every panel reads an asset of the `ram-data` GitHub release (publish.py) through the
Infinity datasource, filtered and diffed server-side by a JSONata root selector. The repo
is a hidden variable holding __GITHUB_REPOSITORY__, which grafana-dashboards.yaml
replaces when it syncs.

  python3 pi/hitl/observability/ram/gen_dashboard.py          # rewrite
  python3 pi/hitl/observability/ram/gen_dashboard.py --check  # CI: fail if stale
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from snapshot import TARGETS  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "dashboards", "ram-attribution.json")
INFINITY = {"type": "yesoreyeram-infinity-datasource", "uid": "grafanacloud-infinity"}
REPO_PLACEHOLDER = "__GITHUB_REPOSITORY__"
DASH = "/d/ram-attribution?var-target=${target}&"
BASE = "https://github.com/${repo}/releases/download/ram-data/"


# The commit / baseline selectors, resolved against the target asset's `commits`
# (newest first, n = 0..). latest | prev | first | a short sha | a tag (firmware-v1.20.0).
def resolve(cs="commits"):
    """JSONata binding $n (the commit shown), $p (the one before it) and $b (the baseline)."""
    return f"""$cs := {cs};
  $pick := function($sel, $dflt) {{ $sel = 'latest' ? $cs[0].n : ($sel = 'first' ? $cs[-1].n :
    ($sel = 'prev' ? $dflt : (
    $m := $cs[s = $sel or sha = $sel or $contains(g, $sel) or $substring(sha, 0, $length($sel)) = $sel];
    $count($m) > 0 ? $m[0].n : $dflt))) }};
  $n := $pick('${{commit}}', 0);
  $p := $n + 1;
  $b := $pick('${{baseline}}', $p);"""


RESOLVE = resolve()


INTRO = """\
**Static and runtime RAM of every shipping firmware image, per main commit.** Pick a **target**; **commit**
(`latest`, a short sha or a release tag) is the build the attribution tables show, **baseline** (`prev`, `first`,
a sha or a tag such as `firmware-v1.20.0`) what the Δ baseline column compares it with.

* **Static** comes from the linked ELF and the archives that went into it (no map file needed): every symbol is
  matched to its **component** (a Bazel target, a Rust crate, a vendor SDK archive, the toolchain) and **object**
  (the `.o`, i.e. the source file, or the Rust module). `<no symbol>` is what no symbol covers in a section
  (string literals, padding). On the C6 every static byte (IRAM, .data, .bss, LP/RTC) comes straight out of the
  boot heap that sizes the LED buffers: the boot-heap panel is `boot_heap_budget_test`'s prediction, the
  1024+1024 requirement and what the HITL DUTs measured.
* **Runtime** comes from the HITL DUT serial logs of main runs (`[led] capacity … heap N before`, `[heap] boot done`,
  the `[player-netstack]` status line's `min=`/`max=`, `[stack] free …`). Lowest value over all tests of a run.

Pipeline and caveats: `pi/hitl/observability/ram/README.md`."""


def where(cond):
    """Rows matching cond; an empty frame (No data) instead of an error when none do."""
    return f"( $r := $[{cond}]; $exists($r) ? $r : [] )"


def col(selector, text, typ="string"):
    return {"selector": selector, "text": text, "type": typ}


def target(asset, root, columns, refid="A"):
    return {
        "refId": refid,
        "datasource": INFINITY,
        "type": "json",
        "source": "url",
        "format": "table",
        "parser": "backend",
        "url": BASE + asset,
        "url_options": {"method": "GET", "data": ""},
        "root_selector": root,
        "columns": columns,
        "filters": [],
    }


def var_custom(name, label, options, default, hide=0):
    opts = [o if isinstance(o, tuple) else (o, o) for o in options]
    return {
        "name": name,
        "label": label,
        "type": "custom",
        "hide": hide,
        "query": ",".join(f"{t} : {v}" if t != v else v for t, v in opts),
        "current": {"text": dict((v, t) for t, v in opts)[default], "value": default},
        "options": [{"text": t, "value": v, "selected": v == default} for t, v in opts],
    }


def var_text(name, label, default, description):
    return {
        "name": name,
        "label": label,
        "type": "textbox",
        "query": default,
        "current": {"text": default, "value": default},
        "options": [{"text": default, "value": default, "selected": True}],
        "description": description,
    }


class Layout:
    def __init__(self):
        self.y, self.id, self.panels, self.x = 0, 1, [], 0

    def row(self, title):
        self.panels.append(
            {
                "id": 1000 + self.id,
                "type": "row",
                "title": title,
                "collapsed": False,
                "gridPos": {"h": 1, "w": 24, "x": 0, "y": self.y},
            }
        )
        self.id += 1
        self.y += 1
        self.x = 0

    def add(self, panel, w, h):
        if self.x + w > 24:
            self.y += self._h
            self.x = 0
        panel["id"] = self.id
        panel["gridPos"] = {"h": h, "w": w, "x": self.x, "y": self.y}
        panel.setdefault("datasource", INFINITY)
        self.id += 1
        self.panels.append(panel)
        self.x += w
        self._h = h
        if self.x >= 24:
            self.y += h
            self.x = 0

    def newline(self):
        if self.x:
            self.y += self._h
            self.x = 0


def thresholds(steps):
    return {"mode": "absolute", "steps": steps}


GREEN = [{"color": "green", "value": None}]


def stat(
    title, targets, *, unit="bytes", description="", steps=None, decimals=None, transformations=None
):
    d = {"unit": unit, "thresholds": thresholds(steps or GREEN), "mappings": []}
    if decimals is not None:
        d["decimals"] = decimals
    return {
        "type": "stat",
        "title": title,
        "description": description,
        "targets": targets,
        "transformations": transformations or [],
        "options": {
            "reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
            "colorMode": "background" if steps else "value",
            "graphMode": "area",
            "textMode": "value",
            "justifyMode": "center",
            "orientation": "auto",
        },
        "fieldConfig": {"defaults": d, "overrides": []},
    }


def timeseries(
    title,
    targets,
    *,
    unit="bytes",
    description="",
    stack=False,
    fill=0,
    steps=None,
    overrides=None,
    transformations=None,
    step=False,
    legend="list",
    points="always",
    display=None,
    decimals=None,
):
    custom = {
        "drawStyle": "line",
        "lineInterpolation": "stepAfter" if step else "linear",
        "lineWidth": 2,
        "showPoints": points,
        "pointSize": 4,
        "spanNulls": True,
        "fillOpacity": fill,
        "stacking": {"mode": "normal" if stack else "none", "group": "A"},
    }
    if steps:
        custom["thresholdsStyle"] = {"mode": "line+area" if len(steps) > 2 else "line"}
    return {
        "type": "timeseries",
        "title": title,
        "description": description,
        "targets": targets,
        "transformations": transformations or [],
        "options": {
            "legend": {
                "displayMode": legend,
                "placement": "bottom" if legend == "list" else "right",
                "showLegend": True,
                "calcs": ["lastNotNull"] if legend == "table" else [],
            },
            "tooltip": {"mode": "multi", "sort": "desc"},
        },
        "fieldConfig": {
            "defaults": {
                "unit": unit,
                "custom": custom,
                "thresholds": thresholds(steps or GREEN),
                **({"displayName": display} if display else {}),
                **({"decimals": decimals} if decimals is not None else {}),
            },
            "overrides": overrides or [],
        },
    }


def organize(columns, hide=()):
    """Infinity returns columns alphabetically: put them in `columns` order, drop `hide`."""
    return {
        "id": "organize",
        "options": {
            "indexByName": {c["text"]: i for i, c in enumerate(columns)},
            "excludeByName": {h: True for h in hide},
            "renameByName": {},
        },
    }


def table(
    title,
    targets,
    *,
    description="",
    overrides=None,
    transformations=None,
    sort=None,
    unit="bytes",
    hide=(),
):
    transformations = [organize(targets[0]["columns"], hide)] + (transformations or [])
    p = {
        "type": "table",
        "title": title,
        "description": description,
        "targets": targets,
        "transformations": transformations or [],
        "options": {"showHeader": True, "cellHeight": "sm", "footer": {"show": False}},
        "fieldConfig": {
            "defaults": {"unit": unit, "custom": {"align": "auto", "filterable": True}},
            "overrides": overrides or [],
        },
    }
    if sort:
        p["options"]["sortBy"] = [{"displayName": sort[0], "desc": sort[1]}]
    return p


def ov(name, *props):
    return {
        "matcher": {"id": "byName", "options": name},
        "properties": [{"id": k, "value": v} for k, v in props],
    }


DELTA_STEPS = [
    {"color": "green", "value": None},
    {"color": "transparent", "value": 0},
    {"color": "red", "value": 1},
]


def delta_override(name):
    return ov(
        name,
        ("custom.cellOptions", {"type": "color-text"}),
        ("thresholds", thresholds(DELTA_STEPS)),
        ("decimals", 0),
        ("unit", "bytes"),
    )


def bar_override(name):
    return ov(
        name,
        ("custom.cellOptions", {"type": "gauge", "mode": "basic", "valueDisplayMode": "text"}),
        ("color", {"mode": "continuous-BlYlRd"}),
    )


def link_override(name, url, title):
    return ov(name, ("links", [{"title": title, "url": url, "targetBlank": True}]))


def build() -> dict:
    L = Layout()
    T = "ram-${target}.json"
    HIST_SEL = where("target='${target}'")

    L.add({"type": "text", "title": "", "options": {"mode": "markdown", "content": INTRO}}, 24, 6)

    # ---------------------------------------------------------------- memory vs merge rate
    L.row("Memory pressure and PR merge rate — C6 player")
    L.add(
        timeseries(
            "Lowest free memory on the C6 player vs PRs merged per day",
            [
                target(
                    "ram-daily.json",
                    "$",
                    [
                        col("t", "time", "timestamp"),
                        col("merged_memory", "PRs about memory or space", "number"),
                        col("merged_other", "other PRs", "number"),
                        col("min_free", "lowest free heap", "number"),
                        col("min_dma_max", "largest DMA block at the tightest moment", "number"),
                        col("runs", "HITL runs", "number"),
                    ],
                )
            ],
            description="Always the C6 player, one point per UTC day. **A lower line means more memory "
            "pressure.** Lines (left axis): the lowest free heap and the smallest largest-free DMA block any "
            "test of a main HITL run reached, as the median over that day's runs (only runs with at least 35 "
            "tests). Bars (right axis): all PRs merged to main that day; the red part is the PRs whose title "
            "is about memory or image space. Two scales: compare the timing, not the heights. New, "
            "heavier tests can lower the lines too. The newest day is still filling up.",
            overrides=[
                *(
                    ov(
                        name,
                        ("unit", "none"),
                        ("decimals", 0),
                        ("min", 0),
                        ("color", {"mode": "fixed", "fixedColor": color}),
                        ("custom.drawStyle", "bars"),
                        ("custom.lineWidth", 0),
                        ("custom.fillOpacity", opacity),
                        ("custom.showPoints", "never"),
                        ("custom.stacking", {"mode": "normal", "group": "prs"}),
                        ("custom.axisPlacement", "right"),
                        ("custom.axisLabel", "PRs merged per day"),
                        ("custom.axisGridShow", False),
                    )
                    for name, color, opacity in (
                        ("PRs about memory or space", "red", 70),
                        ("other PRs", "#8e8e8e", 35),
                    )
                ),
                *(
                    ov(
                        name,
                        ("min", 0),
                        ("decimals", 1),
                        ("color", {"mode": "fixed", "fixedColor": color}),
                        ("custom.axisLabel", "free memory (lower = more pressure)"),
                    )
                    for name, color in (
                        ("lowest free heap", "blue"),
                        ("largest DMA block at the tightest moment", "orange"),
                    )
                ),
                ov(
                    "HITL runs",
                    ("unit", "none"),
                    ("decimals", 0),
                    ("custom.axisPlacement", "hidden"),
                    ("custom.hideFrom", {"legend": True, "tooltip": False, "viz": True}),
                ),
            ],
        ),
        24,
        10,
    )

    two = lambda flash, ram: [  # noqa: E731
        ov(flash, ("color", {"mode": "fixed", "fixedColor": "orange"})),
        ov(ram, ("color", {"mode": "fixed", "fixedColor": "blue"})),
    ]
    daily = lambda *cols: target(  # noqa: E731
        "ram-daily.json", "$", [col("t", "time", "timestamp"), *cols]
    )
    L.add(
        timeseries(
            "Room left before a gate stops a PR",
            [
                daily(
                    col("flash_room", "flash, to the image size gate", "number"),
                    col("ram_room", "RAM at boot, above the 1024+1024 need", "number"),
                )
            ],
            description="C6 player, after the day's last main build. Flash: the app image's room to the image "
            "size gate, which itself keeps 64 KiB of the update slot free. RAM: predicted boot heap minus what "
            "1024+1024 LEDs need.",
            decimals=1,
            overrides=two("flash, to the image size gate", "RAM at boot, above the 1024+1024 need"),
        ),
        12,
        8,
    )
    L.add(
        timeseries(
            "Days until that room is used up, if nobody frees any",
            [
                daily(
                    col("flash_days", "flash", "number"),
                    col("ram_days", "RAM at boot", "number"),
                )
            ],
            unit="suffix: days",
            decimals=0,
            overrides=two("flash", "RAM at boot"),
            description="How hard it is to add a feature right now: the room left ÷ what commits added per day "
            "over the last 7 days, savings not counted. Low = the next features need space freed first. Empty "
            "until a week of builds is on record.",
        ),
        12,
        8,
    )
    for kind, name in (("flash", "Flash"), ("ram", "Static RAM")):
        L.add(
            timeseries(
                f"{name} added and freed per day",
                [
                    daily(
                        col(f"{kind}_added", "added", "number"),
                        col(f"{kind}_freed", "freed", "number"),
                    )
                ],
                points="never",
                decimals=1,
                description="C6 player. Each main build against the one before: builds that grew count as added, "
                "builds that shrank as freed. Large bars on both sides with a flat total mean features are paid "
                "for by saving work. Days with few main builds (before 21 December) net several PRs into one step.",
                overrides=[
                    ov(
                        n,
                        ("color", {"mode": "fixed", "fixedColor": color}),
                        ("custom.drawStyle", "bars"),
                        ("custom.lineWidth", 0),
                        ("custom.fillOpacity", 70),
                        ("custom.stacking", {"mode": "normal", "group": "A"}),
                    )
                    for n, color in (("added", "orange"), ("freed", "blue"))
                ],
            ),
            12,
            8,
        )
    for kind, name in (("flash", "Flash"), ("ram", "Static RAM")):
        L.add(
            table(
                f"{name}: which components grew in the last 7 days",
                [
                    target(
                        "ram-growth.json",
                        where(f"kind='{kind}'"),
                        [
                            col("component", "component"),
                            col("added", "added", "number"),
                            col("freed", "freed", "number"),
                            col("net", "net", "number"),
                            col("now", "size now", "number"),
                        ],
                    )
                ],
                sort=("added", True),
                description="C6 player, summed over every main build of the week. Objects and symbols: the "
                "'Top objects' and 'What changed vs baseline' tables below.",
                overrides=[
                    delta_override("net"),
                    ov("component", ("custom.width", 300)),
                    *(ov(c, ("custom.width", 90)) for c in ("added", "freed", "size now")),
                ],
            ),
            12,
            9,
        )

    # ---------------------------------------------------------------- static over time
    L.row("Static RAM over commits — $target")
    last = lambda field, text: target(  # noqa: E731
        "ram-history.json", HIST_SEL, [col("t", "time", "timestamp"), col(field, text, "number")]
    )
    L.add(
        stat(
            "Static RAM (internal SRAM)",
            [last("static_ram", "static RAM")],
            description="IRAM + DRAM .data + .bss + LP/RTC statics of the newest main build.",
        ),
        4,
        4,
    )
    L.add(
        stat(
            "SRAM left for heap + stacks",
            [last("sram_left", "SRAM left")],
            description="Internal SRAM minus the HP statics: the heap the image boots with (before "
            "ROM/IDF reservations).",
        ),
        4,
        4,
    )
    L.add(stat("IRAM", [last("iram", "IRAM")]), 4, 4)
    L.add(stat("DRAM .bss", [last("dram_bss", ".bss")]), 4, 4)
    L.add(
        stat(
            "Predicted boot heap (C6 player)",
            [last("predicted_boot_heap", "boot heap")],
            description="boot_heap_budget_test's prediction from the ELF (C6 player only).",
        ),
        4,
        4,
    )
    L.add(
        stat(
            "1024+1024 headroom (C6 player)",
            [last("headroom", "headroom")],
            steps=[
                {"color": "red", "value": None},
                {"color": "#EAB839", "value": 0},
                {"color": "green", "value": 2048},
            ],
            description="Predicted boot heap − (LED buffers for 2048 + kRuntimeHeapReserve + kHeapFloor). "
            "Below 0 a 1024+1024 lamp refuses its config (max_leds < 2048).",
        ),
        4,
        4,
    )
    # Flash next to RAM: the image size gate (//tools/image_size:release_image_size_test).
    L.add(
        stat(
            "App image headroom in its slot",
            [last("image_headroom", "image headroom")],
            steps=[
                {"color": "red", "value": None},
                {"color": "orange", "value": 8192},
                {"color": "green", "value": 16384},
            ],
            description="The smallest app slot the image is installed into (the repo's partition table) − "
            "the app image as flashed and sent over the air. Below 0 a lamp can't boot it or take it as an "
            "update. Images with a slot: the C6 player, the P4 player (as released), the P4's C6 front end.",
        ),
        6,
        4,
    )
    L.add(
        stat(
            "App image: left above the gate's fail / warn levels",
            [last("image_margin_left", "above fail"), last("image_warn_left", "above warn")],
            steps=[
                {"color": "red", "value": None},
                {"color": "green", "value": 0},
            ],
            description="Image headroom − its levels in tools/image_size/image_size_budget.json. "
            "'above fail' below 0: the image size gate fails the PR. 'above warn' below 0: it passes and "
            "warns (each image's levels and their reasons are in that file).",
        ),
        6,
        4,
    )

    L.add(
        timeseries(
            "Static RAM by region (stacked)",
            [
                target(
                    "ram-history.json",
                    HIST_SEL,
                    [
                        col("t", "time", "timestamp"),
                        col("iram", "IRAM", "number"),
                        col("dram_data", "DRAM .data", "number"),
                        col("dram_bss", "DRAM .bss", "number"),
                        col("rtc", "LP/RTC", "number"),
                        col("psram", "PSRAM", "number"),
                        col("short", "commit"),
                        col("pr", "PR", "number"),
                    ],
                )
            ],
            stack=True,
            fill=40,
            step=True,
            description="One point per main commit (commit time). Hover for the commit and PR.",
            overrides=[
                ov("PR", ("custom.hideFrom", {"legend": True, "tooltip": False, "viz": True}))
            ],
        ),
        12,
        9,
    )
    L.add(
        timeseries(
            "C6 player boot heap: prediction, measured, 1024+1024 need",
            [
                target(
                    "ram-history.json",
                    where("target='esp32c6_netstack'"),
                    [
                        col("t", "time", "timestamp"),
                        col("predicted_boot_heap", "predicted (ELF)", "number"),
                        col("need_1024x2", "needed for 1024+1024", "number"),
                    ],
                    "A",
                ),
                target(
                    "ram-runtime.json",
                    where("lane='esp32c6_netstack' and boot_heap"),
                    [
                        col("t", "time", "timestamp"),
                        col("boot_heap", "measured on HITL (median)", "number"),
                    ],
                    "B",
                ),
            ],
            step=True,
            decimals=1,
            description="Always the C6 player (the only image with a calibrated boot-heap gate). Measured: the "
            "'heap N before' of '[led] capacity' on the HITL DUTs, at run time.",
            overrides=[
                ov(
                    "needed for 1024+1024",
                    ("color", {"mode": "fixed", "fixedColor": "red"}),
                    ("custom.lineStyle", {"fill": "dash", "dash": [10, 10]}),
                )
            ],
        ),
        12,
        9,
    )
    L.add(
        timeseries(
            "Flash-mapped code and rodata",
            [
                target(
                    "ram-history.json",
                    HIST_SEL,
                    [
                        col("t", "time", "timestamp"),
                        col("flash_text", "flash .text", "number"),
                        col("flash_rodata", "flash .rodata", "number"),
                    ],
                )
            ],
            stack=True,
            fill=30,
            step=True,
            description="Not RAM; for context (image slot fit).",
        ),
        8,
        7,
    )
    L.add(
        table(
            "Commits (newest first)",
            [
                target(
                    "ram-history.json",
                    HIST_SEL,
                    [
                        col("t", "time", "timestamp"),
                        col("short", "commit"),
                        col("pr", "PR", "number"),
                        col("subject", "subject"),
                        col("static_ram", "static RAM", "number"),
                        col("iram", "IRAM", "number"),
                        col("dram_bss", ".bss", "number"),
                        col("dram_data", ".data", "number"),
                        col("headroom", "C6 headroom", "number"),
                        col("tags", "tags"),
                    ],
                )
            ],
            sort=("time", True),
            overrides=[
                link_override(
                    "commit", "https://github.com/${repo}/commit/${__value.raw}", "open commit"
                ),
                link_override("PR", "https://github.com/${repo}/pull/${__value.raw}", "open PR"),
                ov("PR", ("unit", "none"), ("decimals", 0)),
                ov("subject", ("custom.width", 380)),
                ov(
                    "C6 headroom",
                    ("custom.cellOptions", {"type": "color-text"}),
                    (
                        "thresholds",
                        thresholds(
                            [{"color": "red", "value": None}, {"color": "green", "value": 0}]
                        ),
                    ),
                ),
                ov(
                    "commit",
                    (
                        "links",
                        [
                            {
                                "title": "show attribution at this commit",
                                "url": DASH + "var-commit=${__value.raw}&var-baseline=${baseline}",
                            },
                            {
                                "title": "use as baseline",
                                "url": DASH + "var-commit=${commit}&var-baseline=${__value.raw}",
                            },
                            {
                                "title": "open commit on GitHub",
                                "url": "https://github.com/${repo}/commit/${__value.raw}",
                                "targetBlank": True,
                            },
                        ],
                    ),
                ),
            ],
        ),
        16,
        7,
    )

    # ---------------------------------------------------------------- attribution at commit
    L.row("Attribution at $commit vs $baseline — $target")
    obj_root = (
        "(\n  "
        + RESOLVE
        + """
  $rows := objects[v[$n] > 0 or v[$b] > 0].{"component": k, "object": o, "regions": r, "bytes": v[$n],
    "d_prev": v[$n] - v[$p], "d_base": v[$n] - v[$b], "at": $cs[n=$n].s, "base": $cs[n=$b].s};
  $sort($rows, function($x, $y) { $x.bytes < $y.bytes })
)"""
    )
    obj_cols = [
        col("component", "component"),
        col("object", "object"),
        col("regions", "regions"),
        col("bytes", "bytes", "number"),
        col("d_prev", "Δ prev commit", "number"),
        col("d_base", "Δ baseline", "number"),
        col("at", "at"),
        col("base", "baseline"),
    ]
    L.add(
        table(
            "Top objects (static RAM)",
            [target(T, obj_root, obj_cols)],
            sort=("bytes", True),
            hide=("at", "baseline"),
            description="Every object with ≥ 64 B of RAM in the window (smaller ones are folded per "
            "component). Δ prev: vs the previous main commit; Δ baseline: vs $baseline.",
            overrides=[
                bar_override("bytes"),
                delta_override("Δ prev commit"),
                delta_override("Δ baseline"),
                ov("object", ("custom.width", 300)),
                ov("component", ("custom.width", 300)),
            ],
        ),
        14,
        12,
    )
    bar_root = (
        "(\n  "
        + RESOLVE
        + """
  $rows := objects[v[$n] > 0 and $not($contains(o, '<'))].{"name": o & '  (' & k & ')', "bytes": v[$n]};
  $sort($rows, function($x, $y) { $x.bytes < $y.bytes })[[0..24]]
)"""
    )
    L.add(
        {
            "type": "bargauge",
            "title": "Biggest 25 objects at $commit",
            "targets": [
                target(T, bar_root, [col("name", "name"), col("bytes", "bytes", "number")])
            ],
            "transformations": [{"id": "rowsToFields", "options": {}}],
            "options": {
                "orientation": "horizontal",
                "displayMode": "basic",
                "showUnfilled": True,
                "valueMode": "text",
                "namePlacement": "left",
                "sizing": "auto",
                "reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
            },
            "fieldConfig": {
                "defaults": {
                    "unit": "bytes",
                    "color": {"mode": "continuous-BlYlRd"},
                    "thresholds": thresholds(GREEN),
                },
                "overrides": [],
            },
        },
        10,
        12,
    )

    sym_root = (
        "(\n  "
        + resolve("commits[sym]")
        + """
  $rows := symbols[v[$n] > 0 or v[$b] > 0].{"symbol": s, "region": r, "object": o, "component": k,
    "bytes": v[$n], "d_prev": v[$n] - v[$p], "d_base": v[$n] - v[$b]};
  $sort($rows, function($x, $y) { $x.bytes < $y.bytes })
)"""
    )
    sym_cols = [
        col("symbol", "symbol"),
        col("region", "region"),
        col("object", "object"),
        col("component", "component"),
        col("bytes", "bytes", "number"),
        col("d_prev", "Δ prev commit", "number"),
        col("d_base", "Δ baseline", "number"),
    ]
    L.add(
        table(
            "Symbols (static RAM, ≥ 32 B)",
            [target(T, sym_root, sym_cols)],
            sort=("bytes", True),
            description="Per-symbol bytes for the newest 40 commits. Rust statics are named by path, C++ "
            "function-local statics as function()::name.",
            overrides=[
                bar_override("bytes"),
                delta_override("Δ prev commit"),
                delta_override("Δ baseline"),
                ov("symbol", ("custom.width", 420)),
            ],
        ),
        14,
        12,
    )
    chg_root = (
        "(\n  "
        + resolve("commits[sym]")
        + """
  $rows := symbols[v[$n] != v[$b]].{"symbol": s, "region": r, "object": o, "component": k,
    "bytes": v[$n], "d_base": v[$n] - v[$b]};
  $sort($rows, function($x, $y) { $x.d_base < $y.d_base })
)"""
    )
    L.add(
        table(
            "What changed vs baseline (symbols)",
            [
                target(
                    T,
                    chg_root,
                    [
                        col("symbol", "symbol"),
                        col("region", "region"),
                        col("component", "component"),
                        col("bytes", "bytes", "number"),
                        col("d_base", "Δ baseline", "number"),
                    ],
                )
            ],
            sort=("Δ baseline", True),
            description="Symbols whose size differs between $commit and $baseline, biggest growth first "
            "(new symbols included, removed ones with bytes = 0).",
            overrides=[delta_override("Δ baseline"), ov("symbol", ("custom.width", 320))],
        ),
        10,
        12,
    )

    flame_root = (
        "(\n  "
        + RESOLVE
        + """
  flame[c=$n].{"level": level, "value": value, "self": self, "label": label}
)"""
    )
    L.add(
        {
            "type": "flamegraph",
            "title": "Static RAM at $commit: region → component → object → symbol",
            "description": "Click a block to zoom; the search box finds a symbol. Available for the newest 10 commits.",
            "targets": [
                target(
                    "ram-${target}-flame.json",
                    flame_root,
                    [
                        col("level", "level", "number"),
                        col("value", "value", "number"),
                        col("self", "self", "number"),
                        col("label", "label"),
                    ],
                )
            ],
            "options": {},
            "fieldConfig": {"defaults": {"unit": "bytes"}, "overrides": []},
        },
        24,
        14,
    )

    # ---------------------------------------------------------------- trends
    L.row("Trends — $target")
    comp_ts = """(
  $c := $reverse(commits);
  $top := $sort(components, function($x, $y) { $x.v[0] < $y.v[0] })[[0..11]];
  $top.( $name := k; $v := v; $c.( $i := n; {"t": t, "name": $name, "bytes": $v[$i]} ) )
)"""
    obj_ts = """(
  $c := $reverse(commits);
  $top := $sort(objects[$not($contains(o, '<'))], function($x, $y) { $x.v[0] < $y.v[0] })[[0..11]];
  $top.( $name := o; $v := v; $c.( $i := n; {"t": t, "name": $name, "bytes": $v[$i]} ) )
)"""
    part = [
        {
            "id": "partitionByValues",
            "options": {"fields": ["name"], "keepFields": False, "naming": {"asLabels": True}},
        }
    ]
    ts_cols = [col("t", "time", "timestamp"), col("name", "name"), col("bytes", "bytes", "number")]
    L.add(
        timeseries(
            "Top 12 components over commits",
            [target(T, comp_ts, ts_cols)],
            step=True,
            transformations=part,
            legend="table",
            points="never",
            display="${__field.labels.name}",
        ),
        12,
        10,
    )
    L.add(
        timeseries(
            "Top 12 objects over commits",
            [target(T, obj_ts, ts_cols)],
            step=True,
            transformations=part,
            legend="table",
            points="never",
            display="${__field.labels.name}",
        ),
        12,
        10,
    )

    # ---------------------------------------------------------------- runtime
    L.row("Runtime on HITL — $target")
    RT = where("lane='${target}'")
    L.add(
        timeseries(
            "Heap over HITL runs (lowest over all tests of a run)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [
                        col("t", "time", "timestamp"),
                        col("boot_free", "free after boot", "number"),
                        col("boot_largest", "largest block after boot", "number"),
                        col("min_free", "min free heap", "number"),
                        col("min_largest", "min largest block", "number"),
                        col("short", "commit"),
                    ],
                )
            ],
            description="From the DUT serial logs of main HITL runs (time = run start). min free heap = "
            "esp_get_minimum_free_heap_size at the last status line; largest block = "
            "heap_caps_get_largest_free_block. Most tests drive 512 LEDs, so these are not the "
            "1024+1024 figures (see the boot-heap panel for that budget).",
        ),
        12,
        9,
    )
    L.add(
        timeseries(
            "Boot heap by setup() step",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [
                        col("t", "time", "timestamp"),
                        col("setup_free", "free when setup() starts", "number"),
                        col("step_led", "LED buffers", "number"),
                        col("step_ble", "BLE", "number"),
                        col("step_wifi", "Wi-Fi (netstack_setup)", "number"),
                        col("step_tls", "TLS identity", "number"),
                        col("short", "commit"),
                    ],
                )
            ],
            description="From the '[heap] steps' line (free heap as each boot step starts; "
            "docs/design/ram-refactor.md section 2.2): the heap each setup() step takes, median "
            "over a run's DUT boots. The LED buffers follow each test's configured strip.",
        ),
        12,
        9,
    )
    L.add(
        timeseries(
            "Task stack headroom (fewest bytes ever free)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [
                        col("t", "time", "timestamp"),
                        col("stack_loopTask", "loopTask", "number"),
                        col("stack_render", "render", "number"),
                        col("stack_xmit", "xmit", "number"),
                        col("stack_logdrain", "logdrain", "number"),
                        col("stack_esp_timer", "esp_timer", "number"),
                        col("stack_wifi", "wifi", "number"),
                        col("stack_ble_ll", "ble_ll", "number"),
                        col("stack_tmrsvc", "Tmr Svc", "number"),
                        col("stack_meshtick", "mesh tick", "number"),
                        col("short", "commit"),
                    ],
                )
            ],
            steps=[{"color": "red", "value": None}, {"color": "transparent", "value": 512}],
            description="uxTaskGetStackHighWaterMark from the '[stack] free' line, lowest over the run. "
            "Static bounds: stack_bound_test. The vendor tasks (esp_timer, wifi, ble_ll, Tmr Svc) "
            "are sized from these (firmware/player_app/task_stacks.h). mesh tick: the mesh's 14 KB tick "
            "stack while the mesh is on (meshdev lane), which docs/design/mesh-ram-plan.md step 3 sizes.",
        ),
        12,
        9,
    )
    L.add(
        table(
            "Lowest heap by test (newest runs)",
            [
                target(
                    "ram-runtime-tests.json",
                    RT,
                    [
                        col("t", "time", "timestamp"),
                        col("short", "commit"),
                        col("test", "test"),
                        col("dut", "DUT"),
                        col("min_free", "min free heap", "number"),
                        col("min_largest", "min largest block", "number"),
                        col("boot_heap", "boot heap", "number"),
                        col("tls_peak", "TLS region peak", "number"),
                        col("stack_loopTask", "loopTask free", "number"),
                        col("stack_render", "render free", "number"),
                        col("stack_meshtick", "mesh tick free", "number"),
                        col("alloc_failed", "alloc failures", "number"),
                        col("run", "run", "number"),
                    ],
                )
            ],
            sort=("min free heap", False),
            description="Which test drives the heap lowest. A run's DUT logs; mesh tests are the _meshdev lane.",
            overrides=[
                link_override(
                    "run", "https://github.com/${repo}/actions/runs/${__value.raw}", "open run"
                ),
                ov("run", ("unit", "none")),
                ov("alloc failures", ("unit", "none")),
                bar_override("min free heap"),
            ],
        ),
        16,
        10,
    )
    L.add(
        stat(
            "Allocation failures (newest run)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [
                        col("t", "time", "timestamp"),
                        col("alloc_failed", "alloc failures", "number"),
                    ],
                )
            ],
            unit="none",
            steps=[{"color": "green", "value": None}, {"color": "red", "value": 1}],
            description="'[heap] alloc FAILED' lines in the newest run's DUT logs.",
        ),
        4,
        5,
    )
    L.add(
        stat(
            "TLS region peak (newest run)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [col("t", "time", "timestamp"), col("tls_peak", "TLS peak", "number")],
                )
            ],
        ),
        4,
        5,
    )
    L.add(
        stat(
            "Min internal free (newest run)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [col("t", "time", "timestamp"), col("min_internal", "internal", "number")],
                )
            ],
        ),
        4,
        5,
    )
    L.add(
        stat(
            "Min DMA-capable block (newest run)",
            [
                target(
                    "ram-runtime.json",
                    RT,
                    [col("t", "time", "timestamp"), col("min_dma_max", "dma", "number")],
                )
            ],
        ),
        4,
        5,
    )

    lanes = [(TARGETS[t]["title"], t) for t in TARGETS] + [
        ("C6 player, mesh tests (_meshdev)", "esp32c6_netstack_meshdev")
    ]
    variables = [
        var_custom("target", "target", lanes, "esp32c6_netstack"),
        var_text("commit", "commit", "latest", "latest, a short sha or a release tag"),
        var_text("baseline", "baseline", "prev", "prev, first, a short sha or a release tag"),
        var_custom("repo", "repo", [REPO_PLACEHOLDER], REPO_PLACEHOLDER, hide=2),
    ]
    return {
        "title": "Firmware RAM attribution",
        "uid": "ram-attribution",
        "tags": ["firmware", "splanc", "ram"],
        "timezone": "utc",
        "schemaVersion": 39,
        "editable": True,
        "refresh": "",
        "time": {"from": "now-30d", "to": "now"},
        "templating": {"list": variables},
        "panels": L.panels,
        "description": "Static (ELF) and runtime (HITL) RAM of each shipping firmware image per main commit "
        "(pi/hitl/observability/ram).",
    }


def render() -> str:
    return json.dumps(build(), indent=1, ensure_ascii=False) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="fail if the committed dashboard is stale")
    a = ap.parse_args()
    text = render()
    if a.check:
        with open(OUT, encoding="utf-8") as f:
            if json.load(f) != json.loads(text):
                print(f"{OUT} is stale: run gen_dashboard.py", file=sys.stderr)
                return 1
        return 0
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"wrote {os.path.normpath(OUT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
