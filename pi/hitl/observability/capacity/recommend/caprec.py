"""HITL capacity recommender: what to add to the pool, ranked by queue time saved.

A what-if layer over the hitl-reserve scheduler simulator (tools/schedsim, PR #24):
replay measured demand (per-day job traces built from the daemons' journals) through
the approved scheduler policy on today's fleet, then on today's fleet plus each
buildable candidate (catalog.json), and compare per job. Stdlib only.

The simulator is imported from a directory (SCHEDSIM_DIR or --schedsim), never copied:
the interface used is trace.build(resv), sim.Sim(trace, fleet, policy, ...) with the
.scarce_first / .reserve_after attributes, .run(), job["start"], .intervals, sim.Unit and
sim.serves (hitl-reserve 115c850 or later: it drops unservable jobs at arrival).
"""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import math
import multiprocessing
import os
import random
import re
import signal
import statistics
from collections import defaultdict
from datetime import datetime

STD_C6_CAPS = ["flash", "improv", "jtag", "led-strip", "wss-app"]
LA_CAPS = ["logic-analyzer", "logic-analyzer-led-strip"]
CI_CLASSES = ("merge-queue", "pr-ci")
NEW_HOST = "hitl-rig-new"
DUT_TYPES = ("esp32c6", "esp32p4-c6")
DAY = 86400.0


# ------------------------------------------------------------------ simulator


def load_schedsim(path: str):
    """(sim, trace) modules from a tools/schedsim checkout."""
    mods = []
    for name in ("sim", "trace"):
        spec = importlib.util.spec_from_file_location(
            f"schedsim_{name}", os.path.join(path, f"{name}.py")
        )
        if spec is None or spec.loader is None:
            raise FileNotFoundError(f"{path}/{name}.py")
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        mods.append(m)
    return tuple(mods)


def short(host: str) -> str:
    return host[5:] if host.startswith("hitl-") else host


def pct(xs, p):
    if not xs:
        return 0.0
    xs = sorted(xs)
    k = (len(xs) - 1) * p / 100.0
    f = math.floor(k)
    c = min(f + 1, len(xs) - 1)
    return xs[f] + (xs[c] - xs[f]) * (k - f)


def _meta(d: dict) -> dict:
    return {k: v for k, v in d.items() if k != "comment"}


# ---------------------------------------------------------------------- fleet


def fleet_from_status(hosts: list[dict], catalog: dict) -> dict:
    """Simulator fleet from hitl-reserved /status documents ({host, units}).

    Each host's units share its provisioning AP: one RF colocation domain per host
    (`ap:<rig>`), as in the registry model of colocated-scheduling.md."""
    hcfg = catalog.get("hosts", {})
    exclude = set(hcfg.get("exclude", []))
    racks = hcfg.get("racks", {})
    annot = _meta(catalog.get("unit_annotations", {}))
    domains, units = {}, []
    for h in sorted(hosts, key=lambda h: h["host"]):
        host = h["host"]
        if host in exclude:
            continue
        ap = f"ap:{short(host)}"
        rack = racks.get(host)
        domains[ap] = {"kind": "rf", **({"parent": rack} if rack else {})}
        if rack:
            domains[rack] = {"kind": "rack"}
        for u in h["units"]:
            caps = {c for c in u.get("capabilities", []) if not c.startswith("chip:")}
            caps |= set(annot.get(u["name"], {}).get("caps_add", []))
            units.append(
                {
                    "name": u["name"],
                    "host": host,
                    "type": u["type"],
                    "caps": sorted(caps),
                    "pin_only": bool(u.get("pin_only")),
                    "domains": [ap],
                }
            )
    limits = {
        h["host"]: h["max_concurrent_per_class"]["esp32c6"]
        for h in hosts
        if "esp32c6" in (h.get("max_concurrent_per_class") or {})
    }
    return {"domains": domains, "units": units, "c6_limits": limits}


# --------------------------------------------------------------------- demand

SHAPE = re.compile(r"(\d+)x\[([^\]]*)\]")


def shaped_jobs(lines) -> tuple[list[dict], set[str]]:
    """(jobs, ids) of the shared group reservations in journal lines: one reservation that
    holds several boards ("shape=3x[type=esp32c6] within=rf", active with "units=[a b c]").
    The simulator's own journal reader predates them and takes each for ONE board, so the
    caller leaves these ids out of what it hands to that reader."""
    rows: dict[str, dict] = {}
    for line in lines:
        i = re.search(r"\bid=([0-9a-f]{16})\b", line)
        if not i:
            continue
        r = rows.setdefault(i.group(1), {"id": i.group(1)})
        head = line.split(" ", 2)
        try:
            t = datetime.fromisoformat(head[0]).timestamp()
        except ValueError:
            continue
        if " reserve: " in line:
            m = re.search(r"\bshape=(.*?)(?: within=\S+)?(?: queued| active|$)", line)
            if m:
                owner = re.search(r'owner="([^"]*)"', line)
                cls = re.search(r"class=(\S+)", line)
                r.update(
                    shape=m.group(1),
                    reserve=t,
                    host=head[1],
                    owner=(owner.group(1) if owner else "").split("@")[0],
                    prio=cls.group(1) if cls else "pr-ci",
                )
        elif " reconcile: " in line and " active " in line:
            r["active"] = t
            u = re.search(r"\bunits?=(?:\[([^\]]*)\]|(\S+))", line)
            r["units"] = (u.group(1) or u.group(2) or "").split() if u else []
        elif " release: " in line:
            r["release"] = t
            r["held"] = "wasActive=true" in line
            r["dead"] = "lease expired" in line
    jobs = []
    for r in rows.values():
        if "shape" not in r or not r.get("held") or "active" not in r:
            continue
        n, typ, pins, caps = 0, "", [], set()
        for k, body in SHAPE.findall(r["shape"]):
            n += int(k)
            for part in re.split(r"[ ,]+", body):
                key, _, val = part.partition("=")
                if key == "type":
                    typ = val
                elif key == "unit":
                    pins.append(val)
                elif key in ("cap", "caps") and val != "chip:esp32c6":
                    caps.add(val)
        if not n:
            continue
        jobs.append(
            {
                "id": r["id"],
                "owner": r["owner"],
                "prio": r["prio"],
                "arrival": r["reserve"],
                "n": n,
                "type": typ,
                "caps": sorted(caps),
                "pins": sorted(pins) if len(pins) == n else [],
                "coloc": "rig" if n > 1 else "any",
                "work": r["release"] - r["active"],
                "dead_lease": r["dead"],
                "obs": {
                    "host": r["host"],
                    "units": r["units"],
                    "wait": r["active"] - r["reserve"],
                    "idle_held": 0.0,
                    "attempts": 1,
                    "start": r["active"],
                },
            }
        )
    return jobs, {i for i, r in rows.items() if "shape" in r}


def job_shape(job: dict) -> str:
    if job["n"] > 1:
        return f"gang x{job['n']}" + (" pinned" if job["pins"] else "")
    if job["type"] == "led-mapper-pi":
        return "pi"
    if "logic-analyzer-led-strip" in job["caps"]:
        return "c6 + analyzer"
    if "ufl" in job["caps"]:
        return "c6 u.fl"
    if job["pins"]:
        return "c6 pinned"
    return "c6 x1"


def apply_demand_rules(jobs: list[dict], catalog: dict) -> list[dict]:
    """Generalise capability pins and apply enabled planned-demand overrides."""
    gp = _meta(catalog.get("generalize_pins", {}))
    ov = catalog.get("demand_overrides", {})
    rules = ov.get("rules", {}) if ov.get("enabled") else {}
    out = []
    for j in jobs:
        j = dict(j)
        g = gp.get(j["owner"])
        if g and j["pins"]:
            j["pins"] = []
            j["caps"] = sorted(set(j["caps"]) | set(g["caps"]))
        r = rules.get(j["owner"])
        if r:
            j["caps"] = sorted(set(j["caps"]) | set(r.get("caps_add", [])))
        out.append(j)
    return out


def scale_jobs(jobs: list[dict], m: float, seed: int = 7) -> list[dict]:
    """Demand x m: each 30-min burst of a class is copied whole (floor(m) copies plus one
    more with probability frac(m)) and shifted by one random offset in [0, 1 h), so a
    copied CI suite keeps its burst shape."""
    if m == 1.0:
        return list(jobs)
    rng = random.Random(seed)
    if m < 1.0:  # thin whole bursts
        keep = {}
        out = []
        for j in jobs:
            k = (j["prio"], int(j["arrival"] // 1800))
            if k not in keep:
                keep[k] = rng.random() < m
            if keep[k]:
                out.append(j)
        return out
    blocks = defaultdict(list)
    for j in jobs:
        blocks[(j["prio"], int(j["arrival"] // 1800))].append(j)
    out = list(jobs)
    for key in sorted(blocks):
        extra = int(m) - 1 + (1 if rng.random() < m - int(m) else 0)
        for k in range(extra):
            off = rng.uniform(0, 3600)
            for j in blocks[key]:
                c = copy.deepcopy(j)
                c["id"] = f"{j['id']}~{k + 1}"
                c["arrival"] = j["arrival"] + off
                c["obs"] = dict(
                    c.get("obs") or {}, start=(c.get("obs") or {}).get("start", c["arrival"]) + off
                )
                c["copy"] = True
                out.append(c)
    out.sort(key=lambda j: (j["arrival"], j["id"]))
    return out


class Bank:
    """The replayed demand: per-day traces, job metadata and CI-run attribution."""

    def __init__(
        self,
        days: dict[str, dict],
        labels: dict[str, str] | None = None,
        runs: list[dict] | None = None,
    ):
        self.days = days  # date -> trace {t0, t1, jobs}
        labels = labels or {}
        self.meta = {}
        for d, tr in days.items():
            for j in tr["jobs"]:
                base_id = j["id"].split("~")[0]
                rid = base_id[2:] if base_id.startswith("g-") else base_id
                lab = labels.get(rid) or j["owner"]
                if lab == "hitl-harness":
                    lab = "hitl-harness (unlabelled single-C6 tests)"
                self.meta[j["id"]] = {
                    "day": d,
                    "arrival": j["arrival"],
                    "work": j["work"],
                    "prio": j["prio"],
                    "shape": job_shape(j),
                    "label": lab,
                    "obs_end": (j.get("obs") or {}).get("start", j["arrival"]) + j["work"],
                    "copy": bool(j.get("copy")),
                }
        self.runs = attribute_runs(self, runs or [])

    def n_jobs(self) -> int:
        return len(self.meta)


def ci_jobs(runs: list[dict]) -> list[dict]:
    from datetime import datetime

    def ts(s):
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()

    out = []
    for r in runs:
        for j in r.get("jobs", []):
            if (
                j.get("name", "hitl_tests") != "hitl_tests"
                or not j.get("started_at")
                or not j.get("completed_at")
            ):
                continue
            mq = r["event"] == "merge_group" or (
                r["event"] == "push" and r.get("head_branch") == "main"
            )
            out.append(
                {
                    "id": r["id"],
                    "start": ts(j["started_at"]),
                    "end": ts(j["completed_at"]),
                    "cls": "merge-queue" if mq else "pr-ci",
                }
            )
    return sorted(out, key=lambda x: x["start"])


def attribute_runs(bank: Bank, runs: list[dict]) -> list[dict]:
    """Each CI-class job goes to the hitl_tests job (same priority class) running when it
    arrived that started most recently (as capacity/reservations.attribute_job)."""
    jobs = ci_jobs(runs)
    if not jobs:
        return []
    by_run = {}
    for jid, m in bank.meta.items():
        if m["prio"] not in CI_CLASSES or m["copy"]:
            continue
        best = None
        for c in jobs:
            if c["start"] > m["arrival"]:
                break
            if c["end"] + 60 >= m["arrival"] and c["cls"] == m["prio"]:
                best = c
        if best is None:
            continue
        r = by_run.setdefault(
            best["id"],
            {
                "id": best["id"],
                "start": best["start"],
                "end": best["end"],
                "cls": best["cls"],
                "jobs": [],
            },
        )
        r["jobs"].append(jid)
    return sorted(by_run.values(), key=lambda r: r["start"])


# ----------------------------------------------------------------- candidates


def _cost(
    parts: dict, labour: dict, items: list[tuple[str, float]], hours: list[tuple[str, float]]
) -> tuple[float, int, list]:
    usd, lead, lines = 0.0, 0, []
    for p, qty in items:
        spec = parts[p]
        usd += spec["usd"] * qty
        lead = max(lead, int(spec.get("lead_days", 0)))
        lines.append(
            {
                "part": p,
                "qty": qty,
                "usd": round(spec["usd"] * qty, 2),
                "placeholder": bool(spec.get("placeholder")),
            }
        )
    rate = float(labour.get("usd_per_hour", 0))
    bh = labour.get("build_hours", {})
    h = sum(bh.get(k, 0) * q for k, q in hours)
    if rate and h:
        usd += rate * h
        lines.append({"part": "labour", "qty": h, "usd": round(rate * h, 2), "placeholder": True})
    return round(usd, 2), lead, lines


NUM = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six"}


def expand_candidates(catalog: dict, fleet: dict) -> list[dict]:
    """Buildable additions: every template x placement in catalog.json."""
    parts, labour = catalog["parts"], catalog.get("labour", {})
    c6_hosts = sorted(
        {
            u["host"]
            for u in fleet["units"]
            if u["type"] == "esp32c6" and not u["pin_only"] and u["domains"][0].startswith("ap:")
        }
    )
    hosts = {u["host"] for u in fleet["units"]}
    max_duts = catalog.get("hosts", {}).get("max_duts", {})
    out = []
    for t in catalog["candidates"]:
        pl = t.get("placements", "existing")
        placements = (
            [NEW_HOST]
            if t.get("new_host")
            else (c6_hosts if pl == "existing" else [h for h in pl if h in hosts or t.get("phone")])
        )
        for host in placements:
            ap = f"ap:{short(host)}"
            if t.get("retrofit"):
                plain = [
                    u
                    for u in fleet["units"]
                    if u["host"] == host
                    and u["type"] == "esp32c6"
                    and not u["pin_only"]
                    and "logic-analyzer-led-strip" not in u["caps"]
                ]
                if not plain:
                    continue
                u = sorted(plain, key=lambda u: u["name"])[0]
                usd, lead, lines = _cost(
                    parts, labour, [("logic_analyzer", 1)], [("logic_analyzer", 1)]
                )
                out.append(
                    {
                        "id": f"{t['key']}@{short(host)}",
                        "key": t["key"],
                        "title": t["title"],
                        "host": host,
                        "domain": ap,
                        "add_units": [],
                        "modify": {u["name"]: LA_CAPS},
                        "new_domains": {},
                        "cost_usd": usd,
                        "lead_days": lead,
                        "cost_lines": lines,
                        "describe": f"a logic analyzer on the existing C6 {u['name']} ({host}, colocation domain {ap})",
                    }
                )
                continue
            if t.get("phone"):
                proto = next(
                    (u for u in fleet["units"] if u["host"] == host and u["type"] == t["phone"]),
                    None,
                )
                if (
                    proto is None
                ):  # phone daemons are not in the replayed pool: listed, no measured demand
                    proto = {
                        "name": "",
                        "host": host,
                        "type": t["phone"],
                        "caps": ["camera", "monitor", "real-ble", "web-bluetooth"],
                        "pin_only": False,
                        "domains": [ap],
                    }
                usd, lead, lines = _cost(
                    parts, labour, [(p, 1) for p in t.get("parts", [])], [("phone", 1)]
                )
                out.append(
                    {
                        "id": f"{t['key']}@{short(host)}",
                        "key": t["key"],
                        "title": t["title"],
                        "host": host,
                        "domain": proto["domains"][0],
                        "add_units": [dict(proto, name=f"new-{t['key']}-{short(host)}-1")],
                        "modify": {},
                        "new_domains": {},
                        "cost_usd": usd,
                        "lead_days": lead,
                        "cost_lines": lines,
                        "describe": f"one more {t['phone']} unit on {host}",
                    }
                )
                continue
            for n in t.get("count", [1]):
                if n > free_slots(fleet, host, max_duts):
                    continue
                for la in t.get("logic_analyzer", [False]):
                    typ = t.get("type", "esp32c6")
                    caps = set(t.get("caps", STD_C6_CAPS))
                    if t["board"] == "xiao_c6":
                        caps |= {"ufl", "xiao"}
                    if la:
                        caps |= set(LA_CAPS)
                    new_domains = {}
                    domains = [ap]
                    if t.get("new_host"):
                        new_domains[ap] = {"kind": "rf"}
                    atten = bool(t.get("attenuator_pair")) and n >= 2
                    if atten:
                        caps |= {"ufl", "rf-atten"}
                        rf = f"rf:{short(host)}-atten-pair"
                        new_domains[rf] = {"kind": "rf", "parent": ap}
                        domains = [ap, rf]
                    items = [(t["board"], n), ("hub_port", n)]
                    hours = [("board", n)]
                    if t["board"] == "xiao_c6" and atten:
                        items.append(("ufl_pigtail", n))
                    if la:
                        items.append(("logic_analyzer", n))
                        hours.append(("logic_analyzer", n))
                    if atten:
                        items += [("prog_attenuator", 1), ("sma_kit", 1)]
                        hours.append(("attenuator_pair", 1))
                    for p in t.get("parts", []):
                        items.append((p, 1))
                    if t.get("new_host"):
                        hours.append(("host", 1))
                    usd, lead, lines = _cost(parts, labour, items, hours)
                    key = t["key"]
                    cid = f"{key}{'+la' if la and key != 'c6-la' else ''}:x{n}@{short(host)}"
                    units = [
                        {
                            "name": f"new-{key}-{short(host)}-{i + 1}{'-la' if la else ''}",
                            "host": host,
                            "type": typ,
                            "caps": sorted(caps),
                            "pin_only": False,
                            "domains": list(domains),
                        }
                        for i in range(n)
                    ]
                    board = {"c6_devkit": "C6", "xiao_c6": "XIAO C6", "p4c6_board": "P4+C6"}.get(
                        t["board"], t["board"]
                    )
                    word = NUM.get(n, str(n))
                    if t.get("new_host"):
                        d = f"a new Pi 5 host rig with {word} {board} DUTs (its own AP colocation domain {ap})"
                    else:
                        d = f"{word} {board} DUT{'s' if n > 1 else ''} in colocation domain {ap} ({host})"
                    if la:
                        d += ", each with a logic analyzer" if n > 1 else " with a logic analyzer"
                    if atten:
                        d += ", with a programmable attenuator between them"
                    limit = fleet.get("c6_limits", {}).get(host)
                    have = sum(u["host"] == host and u["type"] == "esp32c6" for u in fleet["units"])
                    if typ == "esp32c6" and limit is not None and have + n > limit:
                        d += f" (only helps once {host}'s limit of {limit} C6s at a time is raised)"
                    out.append(
                        {
                            "id": cid,
                            "key": key,
                            "title": t["title"],
                            "host": host,
                            "domain": ap,
                            "add_units": units,
                            "modify": {},
                            "new_domains": new_domains,
                            "cost_usd": usd,
                            "lead_days": lead,
                            "cost_lines": lines,
                            "describe": d,
                        }
                    )
    return out


def duts_on(fleet: dict, host: str) -> int:
    return sum(
        1
        for u in fleet["units"]
        if u["host"] == host and not u["pin_only"] and u["type"] in DUT_TYPES
    )


def free_slots(fleet: dict, host: str, max_duts: dict) -> int:
    cap = max_duts.get(host)
    return 99 if cap is None else cap - duts_on(fleet, host)


def apply_candidates(fleet: dict, cands: list[dict]) -> dict:
    f = {"domains": dict(fleet["domains"]), "units": [dict(u) for u in fleet["units"]]}
    for c in cands:
        f["domains"].update(c["new_domains"])
        for u in f["units"]:
            if u["name"] in c["modify"]:
                u["caps"] = sorted(set(u["caps"]) | set(c["modify"][u["name"]]))
        names = {u["name"] for u in f["units"]}
        for u in c["add_units"]:
            u = dict(u)
            while u["name"] in names:  # the same template twice in a bundle
                u["name"] += "b"
            names.add(u["name"])
            f["units"].append(u)
    return f


# ------------------------------------------------------------------- replay

_G: dict = {}


def _init_worker(schedsim_dir, banks, policy):
    _G["sim"], _ = load_schedsim(schedsim_dir)
    _G["banks"] = banks
    _G["policy"] = policy


def replay_day(simmod, trace: dict, fleet: dict, policy: dict) -> dict:
    """One day's jobs through the policy on this fleet. A job this fleet can never serve
    (the simulator drops it at arrival, as the daemon rejects it) is reported as unserved."""
    out = {"start": {}, "unserved": [], "busy": {}, "t0": trace["t0"], "t_end": trace["t0"]}
    if not trace["jobs"]:
        return out
    tr = {"t0": trace["t0"], "t1": trace["t1"], "jobs": trace["jobs"]}
    s = simmod.Sim(
        tr, fleet, policy["name"], scarce_penalty=policy.get("scarce_penalty_s", 300.0), seed=1
    )
    s.scarce_first = bool(policy.get("scarce_first"))
    s.reserve_after = float(policy.get("reserve_after_s", 0.0))
    s.run()
    busy = defaultdict(float)
    for un, a, b, _job, _k in s.intervals:
        busy[un] += b - a
    for j in s.jobs:
        if j.get("start") is not None:
            out["start"][j["id"]] = j["start"]
            out["t_end"] = max(out["t_end"], j["start"] + j["work"])
        else:
            out["unserved"].append(j["id"])
    out["busy"] = dict(busy)
    return out


class _Budget(Exception):
    pass


def _alarm(*_):
    raise _Budget()


def _task(args):
    bank_key, day, fleet, budget, cache = args
    tr = _G["banks"][bank_key][day]
    key = None
    if cache:
        h = hashlib.sha1(
            json.dumps(
                [
                    fleet,
                    _G["policy"],
                    [
                        (j["id"], j["arrival"], j["work"], j["caps"], j["pins"], j["n"])
                        for j in tr["jobs"]
                    ],
                ],
                sort_keys=True,
            ).encode()
        ).hexdigest()
        key = os.path.join(cache, f"{day}-{h[:20]}.json")
        if os.path.exists(key):
            with open(key) as f:
                return json.load(f)
    if budget:
        signal.signal(signal.SIGALRM, _alarm)
        signal.alarm(int(budget))
    try:
        res = replay_day(_G["sim"], tr, fleet, _G["policy"])
    except _Budget:
        # An overloaded day whose queue never drains: the planner's cost grows with the
        # queue. Reported as unstable instead of replayed to the end.
        res = {
            "timeout": True,
            "start": {},
            "unserved": [],
            "busy": {},
            "t0": tr["t0"],
            "t_end": tr["t0"],
        }
    finally:
        if budget:
            signal.alarm(0)
    if key:
        tmp = key + ".tmp"
        with open(tmp, "w") as f:
            json.dump(res, f)
        os.replace(tmp, key)
    return res


def run_many(
    schedsim_dir: str,
    banks: dict[str, dict[str, dict]],
    policy: dict,
    configs: list[tuple[str, str, dict]],
    procs: int,
    budget_s: float = 0,
    cache: str = "",
) -> dict:
    """configs: [(name, bank_key, fleet)] -> {name: {day: replay}} (parallel over config x
    day). budget_s > 0 abandons a replay that runs longer (reported as {"timeout": True});
    cache, a directory, keeps finished replays so an interrupted run resumes."""
    tasks, keys = [], []
    for name, bk, fleet in configs:
        for day in sorted(banks[bk]):
            tasks.append((bk, day, fleet, budget_s, cache))
            keys.append((name, day))
    if cache:
        os.makedirs(cache, exist_ok=True)
    # Biggest days first so the pool does not end on one long straggler.
    order = sorted(range(len(tasks)), key=lambda i: -len(banks[tasks[i][0]][tasks[i][1]]["jobs"]))
    out: dict = defaultdict(dict)
    if procs <= 1:
        _init_worker(schedsim_dir, banks, policy)
        for i in order:
            out[keys[i][0]][keys[i][1]] = _task(tasks[i])
        return dict(out)
    ctx = multiprocessing.get_context("fork")
    with ctx.Pool(procs, initializer=_init_worker, initargs=(schedsim_dir, banks, policy)) as pool:
        for i, res in zip(order, pool.imap(_task, [tasks[i] for i in order])):
            out[keys[i][0]][keys[i][1]] = res
    return dict(out)


def stable_days(*results: dict) -> set[str]:
    """Days every one of these replays finished (no budget timeout)."""
    days = None
    for r in results:
        ok = {d for d, x in r.items() if not x.get("timeout")}
        days = ok if days is None else days & ok
    return days or set()


def only_days(res: dict, days: set[str]) -> dict:
    return {d: x for d, x in res.items() if d in days}


# ------------------------------------------------------------------ metrics


def waits(bank: Bank, res: dict) -> dict[str, float]:
    w = {}
    for day, r in res.items():
        for jid, st in r["start"].items():
            w[jid] = st - bank.meta[jid]["arrival"]
    return w


def summarize(bank: Bank, res: dict, fleet: dict) -> dict:
    w = waits(bank, res)
    xs = list(w.values())
    by_shape = defaultdict(list)
    for jid, x in w.items():
        by_shape[bank.meta[jid]["shape"]].append(x)
    unserved = sorted({j for r in res.values() for j in r["unserved"]})
    # utilisation: busy board-seconds / available board-seconds over the replayed days
    span = sum(max(r["t_end"], r["t0"] + DAY) - r["t0"] for r in res.values()) or 1.0
    busy = defaultdict(float)
    for r in res.values():
        for un, b in r["busy"].items():
            busy[un] += b
    by_type = defaultdict(lambda: [0.0, 0])
    for u in fleet["units"]:
        k = u["type"] + (
            " + analyzer"
            if "logic-analyzer-led-strip" in u["caps"] and u["type"] == "esp32c6"
            else ""
        )
        by_type[k][0] += busy.get(u["name"], 0.0)
        by_type[k][1] += 1
    util = {k: round(b / (n * span), 4) for k, (b, n) in sorted(by_type.items()) if n}
    new_util = {
        u["name"]: round(busy.get(u["name"], 0.0) / span, 4)
        for u in fleet["units"]
        if u["name"].startswith("new-")
    }
    days = len(res) or 1
    return {
        "jobs": len(xs),
        "unserved": len(unserved),
        "mean_min": round(statistics.fmean(xs) / 60, 2) if xs else 0.0,
        "p50_min": round(pct(xs, 50) / 60, 2),
        "p90_min": round(pct(xs, 90) / 60, 2),
        "p99_min": round(pct(xs, 99) / 60, 2),
        "max_min": round(max(xs) / 60, 1) if xs else 0.0,
        "over_1h_per_day": round(sum(1 for x in xs if x > 3600) / days, 1),
        "by_shape": {
            s: {
                "jobs": len(v),
                "mean_min": round(statistics.fmean(v) / 60, 2),
                "p50_min": round(pct(v, 50) / 60, 2),
                "p90_min": round(pct(v, 90) / 60, 2),
            }
            for s, v in sorted(by_shape.items())
        },
        "util": util,
        "new_unit_util": new_util,
        "ci": ci_wall(bank, res),
    }


def ci_wall(bank: Bank, res: dict) -> dict:
    """CI run wall-clock under this replay: observed wall + (last simulated finish of the
    run's HITL jobs - their last observed finish). Mean over attributed hitl_tests runs."""
    start = {j: st for r in res.values() for j, st in r["start"].items()}
    walls = []
    for run in bank.runs:
        js = [j for j in run["jobs"] if j in start]
        if not js:
            continue
        sim_end = max(start[j] + bank.meta[j]["work"] for j in js)
        obs_end = max(bank.meta[j]["obs_end"] for j in js)
        walls.append(max(60.0, (run["end"] - run["start"]) + sim_end - obs_end))
    if not walls:
        return {"runs": 0}
    return {
        "runs": len(walls),
        "mean_min": round(statistics.fmean(walls) / 60, 1),
        "p90_min": round(pct(walls, 90) / 60, 1),
    }


def compare(bank: Bank, base: dict, var: dict, n_boot: int = 400, seed: int = 11) -> dict:
    """Paired comparison over the jobs both replays served. Confidence: block bootstrap
    over (day, arrival hour) blocks, which keeps CI bursts together."""
    wb, wv = waits(bank, base), waits(bank, var)
    common = [j for j in wb if j in wv]
    if not common:
        return {"mean_pct": 0.0, "ci90": [0.0, 0.0], "p90_pct": 0.0, "p50_pct": 0.0, "jobs": 0}
    blocks = defaultdict(list)
    for j in common:
        m = bank.meta[j]
        blocks[(m["day"], int(m["arrival"] // 3600))].append(j)
    keys = sorted(blocks)
    bsum = {k: (sum(wb[j] for j in blocks[k]), sum(wv[j] for j in blocks[k])) for k in keys}

    def red(b, v):
        return 100.0 * (1 - v / b) if b > 0 else 0.0

    tb = sum(wb[j] for j in common)
    tv = sum(wv[j] for j in common)
    rng = random.Random(seed)
    boots = []
    for _ in range(n_boot):
        sb = sv = 0.0
        for _k in range(len(keys)):
            b, v = bsum[keys[rng.randrange(len(keys))]]
            sb += b
            sv += v
        boots.append(red(sb, sv))
    boots.sort()
    lo = boots[int(0.05 * (len(boots) - 1))] if boots else 0.0
    hi = boots[int(0.95 * (len(boots) - 1))] if boots else 0.0
    xb = [wb[j] for j in common]
    xv = [wv[j] for j in common]
    per_day = {}
    for d in sorted({bank.meta[j]["day"] for j in common}):
        js = [j for j in common if bank.meta[j]["day"] == d]
        per_day[d] = round(red(sum(wb[j] for j in js), sum(wv[j] for j in js)), 1)
    # who benefits: minutes saved per day by test label
    saved = defaultdict(float)
    count = defaultdict(int)
    by_label_b = defaultdict(float)
    for j in common:
        lab = bank.meta[j]["label"]
        saved[lab] += (wb[j] - wv[j]) / 60
        by_label_b[lab] += wb[j] / 60
        count[lab] += 1
    days = len({bank.meta[j]["day"] for j in common}) or 1
    tot = sum(v for v in saved.values() if v > 0) or 1.0
    benefits = sorted(
        (
            {
                "test": lab,
                "saved_min_per_day": round(s / days, 1),
                "share": round(s / tot, 3),
                "wait_change_pct": (
                    round(-100.0 * s / by_label_b[lab], 1) if by_label_b[lab] > 0 else 0.0
                ),
                "jobs_per_day": round(count[lab] / days, 1),
            }
            for lab, s in saved.items()
            if s > 0
        ),
        key=lambda r: -r["saved_min_per_day"],
    )
    return {
        "jobs": len(common),
        "mean_pct": round(red(tb, tv), 2),
        "ci90": [round(lo, 2), round(hi, 2)],
        "p50_pct": round(red(pct(xb, 50), pct(xv, 50)), 1),
        "p90_pct": round(red(pct(xb, 90), pct(xv, 90)), 1),
        "saved_board_wait_h_per_day": round((tb - tv) / 3600 / days, 1),
        "per_day_pct": per_day,
        "benefits": benefits[:8],
    }


# ----------------------------------------------------------------- language


def money(x: float) -> str:
    return f"${x:,.0f}"


def tests_phrase(benefits: list[dict], k: int = 3) -> str:
    """The k tests that save the most queue time (benefits come sorted)."""
    top = [b["test"] for b in benefits if b["share"] >= 0.02][:k] or [
        b["test"] for b in benefits[:1]
    ]
    return "/".join(top) if top else "no test in particular"


def sentence(desc: str, cost: float, lead: int, cmp: dict, extra: str = "") -> str:
    r = cmp["mean_pct"]
    lo, hi = cmp["ci90"]
    if r < 1.0 or hi <= 0:
        return f"Adding {desc} would not measurably cut queue time ({r:+.1f}% mean). Est. cost {money(cost)}."
    p90 = cmp["p90_pct"]
    return (
        f"Mean queue time drops ~{r:.0f}% (90% CI {lo:.0f}–{hi:.0f}%; p90 {-p90:+.0f}%) if you add {desc}{extra}. "
        f"Est. cost {money(cost)} (lead ~{lead} days); mostly helps {tests_phrase(cmp['benefits'])}."
    )


def bundle_sentence(steps: list[dict]) -> str:
    if not steps:
        return ""
    last = steps[-1]["cmp"]
    descs = "; then ".join(s["describe"] for s in steps)
    cost = sum(s["cost_usd"] for s in steps)
    lo, hi = last["ci90"]
    return (
        f"Buying in this order: {descs}. Together: mean queue time ~{last['mean_pct']:.0f}% lower "
        f"(90% CI {lo:.0f}–{hi:.0f}%), "
        f"p90 {-last['p90_pct']:+.0f}%, est. cost {money(cost)}."
    )
