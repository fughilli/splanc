#!/usr/bin/env python3
"""Summarise Bazel JSON trace profiles (--profile=x.json.gz): wall, phases, critical path.

For each profile prints (or --json emits) one record:
  wall_s, phase times (launch/init/loading+analysis/execution/finish),
  critical_path: [(description, seconds)] in order (Bazel's own "critical path
  component" events), critical_path_s,
  mnemonics: {mnemonic: {count, total_s, max_s}} for action events,
  cache: {hits, misses} from the "remote action cache check"/disk-cache events,
  plus the build class (--class) for grouping local builds on the dashboard.

stdlib only; works on the profiles resgov collects under /home/claude/resgov/profiles/
and on hand-run `bazel build --profile=...` ones.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sys
from collections import defaultdict


def load(path: str) -> dict:
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "rt") as f:
        return json.load(f)


def summarise(path: str, klass: str | None = None) -> dict:
    d = load(path)
    ev = d["traceEvents"] if isinstance(d, dict) else d
    other = d.get("otherData", {}) if isinstance(d, dict) else {}
    phases = {}
    tmin, tmax = None, 0
    crit = []
    mn = defaultdict(lambda: {"count": 0, "total_s": 0.0, "max_s": 0.0})
    cache = {"hits": 0, "checks": 0}
    tids = {}
    for e in ev:
        if e.get("ph") == "M" and e.get("name") == "thread_name":
            tids[e["tid"]] = e["args"]["name"]
    for e in ev:
        ts = e.get("ts")
        if ts is not None:
            tmin = ts if tmin is None else min(tmin, ts)
            tmax = max(tmax, ts + e.get("dur", 0))
        cat = e.get("cat", "")
        name = e.get("name", "")
        if e.get("ph") == "i" and cat == "build phase marker":
            phases[name] = ts
        if cat == "critical path component":
            crit.append((name, e.get("dur", 0) / 1e6, ts))
        if cat == "action processing" and e.get("dur"):
            m = (e.get("args") or {}).get("mnemonic") or name.split(" ")[0]
            s = e["dur"] / 1e6
            r = mn[m]
            r["count"] += 1
            r["total_s"] += s
            r["max_s"] = max(r["max_s"], s)
        if cat == "remote action cache check" or name == "check cache hit":
            cache["checks"] += 1
    crit.sort(key=lambda x: x[2])
    wall = (tmax - (tmin or 0)) / 1e6
    ph = sorted(phases.items(), key=lambda kv: kv[1])
    phase_s = {}
    for i, (n, t) in enumerate(ph):
        end = ph[i + 1][1] if i + 1 < len(ph) else tmax
        phase_s[n] = round((end - t) / 1e6, 1)
    return {
        "profile": os.path.basename(path),
        "class": klass or _class_from_name(path),
        "build_id": other.get("build_id"),
        "date": other.get("date"),
        "command": other.get("command"),
        "output_base": other.get("output_base"),
        "wall_s": round(wall, 1),
        "phases": phase_s,
        "critical_path_s": round(sum(c[1] for c in crit), 1),
        "critical_path": [(n, round(s, 2)) for n, s, _ in crit],
        "mnemonics": {
            k: {
                "count": v["count"],
                "total_s": round(v["total_s"], 1),
                "max_s": round(v["max_s"], 1),
            }
            for k, v in sorted(mn.items(), key=lambda kv: -kv[1]["total_s"])
        },
    }


def _class_from_name(path: str) -> str:
    b = os.path.basename(path)
    return re.sub(r"(-\d+)?\.json(\.gz)?$", "", b)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("profiles", nargs="+")
    ap.add_argument("--class", dest="klass")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--top", type=int, default=12)
    a = ap.parse_args()
    out = []
    for p in a.profiles:
        try:
            s = summarise(p, a.klass)
        except Exception as e:  # noqa: BLE001
            print(f"{p}: {e}", file=sys.stderr)
            continue
        out.append(s)
        if not a.json:
            print(
                f"== {s['profile']} [{s['class']}] wall {s['wall_s']}s, critical path {s['critical_path_s']}s"
            )
            print("   phases:", s["phases"])
            for n, sec in sorted(s["critical_path"], key=lambda x: -x[1])[: a.top]:
                print(f"   cp {sec:8.1f}s  {n[:110]}")
            for k, v in list(s["mnemonics"].items())[: a.top]:
                print(
                    f"   mn {k:28s} n={v['count']:5d} total={v['total_s']:8.1f}s max={v['max_s']:7.1f}s"
                )
    if a.json:
        json.dump(out, sys.stdout, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
