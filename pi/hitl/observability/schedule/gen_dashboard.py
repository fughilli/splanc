"""Generate dashboards/hitl-schedule.json: the live HITL board schedule (Gantt).

Data path (D-804): every rig's daemon serves its plan at GET /metrics/schedule
(hitl-reserve), its own Alloy scrapes it every 5 s and remote-writes to Grafana
Cloud. No other host is involved, so the view survives any one host going down.

The Gantt is Grafana's built-in state-timeline over an INSTANT Prometheus query
of hitl_schedule_event (one series per unit change point, value = Unix seconds),
turned into one row per unit with built-in transforms: merge -> value to time ->
sort -> partition by row. A rig whose daemon has not reported for 45 s gets a red
"RIG DOWN" row from its last report onward and a red tile: a down rig is a
failure and is never hidden (its stale plan rows are dropped).

Run: python3 pi/hitl/observability/schedule/gen_dashboard.py  (stdlib only)
"""

from __future__ import annotations

import json
import os

PROM = {"type": "prometheus", "uid": "grafanacloud-prom"}
DOWN_AFTER_S = 45  # three missed 15 s /metrics scrapes

# Grafana evaluates an instant query at the END of the panel's range, and the Gantt
# shows the future: the window is fixed at now-1h .. now+2h (time picker hidden), so
# every selector reads `offset 2h` and "now" is time() - 2h.
AHEAD_S = 7200
OFF = f" offset {AHEAD_S // 3600}h"
NOW = f"(time() - {AHEAD_S})"
# Rigs that reported at some point in the last day: the set a down rig is missing from.
LAST_SEEN = f"max by (rig) (max_over_time(timestamp(hitl_up)[1d:30s]{OFF}))"
FRESH = f"(max by (rig) ({NOW} - timestamp(hitl_up{OFF})) < {DOWN_AFTER_S})"

# Values are Unix seconds; the panel wants ms (Grafana converts numbers as epoch ms).
PLAN = (
    f'1000 * label_join(hitl_schedule_event{OFF}, "row", " · ", "rig", "unit") and on (rig) {FRESH}'
)
DOWN_ROWS = (
    "1000 * label_replace(label_replace(label_replace("
    f"{LAST_SEEN} unless on (rig) {FRESH}, "
    '"state", "RIG DOWN", "", ""), "row", "$1 · RIG DOWN", "rig", "(.*)"), "seq", "0", "", "")'
)
# Seconds since each rig last reported: exact while its samples are inside the 5 min
# lookback, else from the coarser 1-day subquery (a rig down for longer).
SINCE_SEEN = f"({NOW} - max by (rig) (timestamp(hitl_up{OFF}))) or ({NOW} - {LAST_SEEN})"


def _mappings() -> list[dict]:
    return [
        {
            "type": "value",
            "options": {
                "free": {"color": "transparent", "text": " ", "index": 0},
                "RIG DOWN": {"color": "red", "text": "RIG DOWN", "index": 1},
            },
        },
        {
            "type": "regex",
            "options": {
                "pattern": r".*\(planned, binding.*",
                "result": {"color": "blue", "index": 2},
            },
        },
        {
            "type": "regex",
            "options": {
                "pattern": r".*\(planned.*",
                "result": {"color": "super-light-blue", "index": 3},
            },
        },
        {
            "type": "regex",
            "options": {
                "pattern": r"^([2-9]|\d\d)x\[.*",
                "result": {"color": "purple", "index": 4},
            },
        },
        {"type": "regex", "options": {"pattern": r".*", "result": {"color": "green", "index": 5}}},
    ]


def build() -> dict:
    gantt = {
        "id": 1,
        "type": "state-timeline",
        "title": "Boards: running now and planned (one row per board, gangs share a label)",
        "gridPos": {"x": 0, "y": 5, "w": 24, "h": 18},
        "datasource": PROM,
        "targets": [
            # One query (plan rows of live rigs OR a RIG DOWN row per silent rig), so
            # the table has a single "Value" column for the transforms below.
            {
                "refId": "A",
                "datasource": PROM,
                "expr": f"({PLAN}) or ({DOWN_ROWS})",
                "instant": True,
                "range": False,
                "format": "table",
            },
        ],
        "transformations": [
            {
                "id": "convertFieldType",
                "options": {"conversions": [{"targetField": "Value", "destinationType": "time"}]},
            },
            {
                "id": "organize",
                "options": {"includeByName": {"row": True, "state": True, "Value": True}},
            },
            # Rows in rig · unit order (partitions keep first-appearance order), then
            # each row's events in time order (transforms after a partition run per frame).
            {"id": "sortBy", "options": {"sort": [{"field": "row", "desc": False}]}},
            {
                "id": "partitionByValues",
                "options": {"fields": ["row"], "keepFields": False, "naming": {"asLabels": True}},
            },
            {"id": "sortBy", "options": {"sort": [{"field": "Value"}]}},
        ],
        "fieldConfig": {
            "defaults": {
                "custom": {"fillOpacity": 85, "lineWidth": 0},
                "color": {"mode": "fixed", "fixedColor": "green"},
                "displayName": "${__field.labels.row}",
                "noValue": "No plan exported yet: a rig shows here once its hitl-reserve serves /metrics/schedule",
                "mappings": _mappings(),
            },
            "overrides": [],
        },
        "options": {
            "showValue": "auto",
            "mergeValues": True,
            "rowHeight": 0.85,
            "alignValue": "left",
            "legend": {"showLegend": False},
            "tooltip": {"mode": "single"},
        },
    }
    rigs = {
        "id": 2,
        "type": "stat",
        "title": f"Rigs (DOWN = no report for {DOWN_AFTER_S} s)",
        "gridPos": {"x": 0, "y": 0, "w": 15, "h": 5},
        "datasource": PROM,
        "targets": [
            {
                "refId": "A",
                "datasource": PROM,
                "expr": SINCE_SEEN,
                "instant": True,
                "range": False,
                "legendFormat": "{{rig}}",
            }
        ],
        "fieldConfig": {
            "defaults": {
                "unit": "s",
                "decimals": 0,
                "thresholds": {
                    "mode": "absolute",
                    "steps": [
                        {"color": "green", "value": None},
                        {"color": "red", "value": DOWN_AFTER_S},
                    ],
                },
                "mappings": [
                    {
                        "type": "range",
                        "options": {
                            "from": DOWN_AFTER_S,
                            "to": 1e12,
                            "result": {"text": "DOWN", "color": "red", "index": 0},
                        },
                    },
                    {
                        "type": "range",
                        "options": {
                            "from": -1e12,
                            "to": DOWN_AFTER_S,
                            "result": {"text": "up", "color": "green", "index": 1},
                        },
                    },
                ],
                "color": {"mode": "thresholds"},
            },
            "overrides": [],
        },
        "options": {
            "colorMode": "background",
            "graphMode": "none",
            "textMode": "value_and_name",
            "reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
        },
    }
    note = {
        "id": 3,
        "type": "text",
        "title": "How to read this",
        "gridPos": {"x": 15, "y": 0, "w": 9, "h": 5},
        "options": {
            "mode": "markdown",
            "content": (
                "Green = running, purple = a multi-board gang, dark blue = planned slot that is "
                "reserved (binding), light blue = planned ETA. Labels: `<shape> <owner> #<id>`. "
                "Live from each rig's own push (~6 s behind). A rig silent for 45 s shows red "
                "**RIG DOWN**. Planned slots appear once a rig runs `--planner=shadow|on`."
            ),
        },
    }
    return {
        "title": "HITL schedule (live)",
        "uid": "hitl-schedule",
        "tags": ["hitl", "schedule"],
        "timezone": "browser",
        "schemaVersion": 39,
        "editable": True,
        "refresh": "10s",
        "time": {"from": "now-1h", "to": f"now+{AHEAD_S // 3600}h"},
        "timepicker": {"hidden": True, "refresh_intervals": ["10s", "30s", "1m"]},
        "templating": {"list": []},
        "panels": [rigs, note, gantt],
        "description": "Live HITL board schedule: what each board runs now and the planner's slots ahead "
        "(hitl-reserve /metrics/schedule via each rig's Alloy; D-804).",
    }


def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(here, "..", "dashboards", "hitl-schedule.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(build(), f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"wrote {os.path.normpath(out)}")


if __name__ == "__main__":
    main()
