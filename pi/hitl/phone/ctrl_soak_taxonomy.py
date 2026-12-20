"""The control-link soak's failure taxonomy (pure): classify every drop from its
evidence and roll a run (or many runs) up into the table the owner asked for.

Input: a run directory written by ctrl_soak_env.py (results.json: per scenario its
incidents, each with the evidence the runner cut out: the app console and socket log
around it, every lamp's serial window, the phone's logcat window). Output: per
incident a cause (and sub-cause), and per cause: how often, time into the scenario,
time to recover, whether control came back without user action, and the topology and
journey that led to it.

Incident kinds (ctrl_soak_env):
  drop            the app's control socket to the gateway closed, or the app's
                  connection state left "connected", with no phone/harness cause
  stall           the socket stayed open but nothing came back for >= STALL_S while
                  the phone kept sending (a silent link: the slider does nothing)
  no_recovery     an expected disconnect (phone backgrounded, screen off, Chrome
                  restarted, Wi-Fi toggled, gateway reset/power cut) did not come back
                  on its own within RECOVER_S of its cause ending
  journey_failed  a UI journey could not complete (the control it needed never
                  appeared or its result never arrived) while the link looked up
  setup_failed    the topology could not be built (mesh create/add/remove failed)

Causes are decided by ordered rules over the evidence (first match wins), so a new
pattern is one rule here plus a unit test.
"""

from __future__ import annotations

import json
import os
import re
from collections import Counter, defaultdict

# (cause, sub-cause, where, regex). `where` = "gw" (the gateway's serial), "any_lamp",
# "app" (the app console + socket log), "phone" (logcat).
RULES: list[tuple[str, str, str, re.Pattern]] = [
    (
        "gateway_crash",
        "panic",
        "gw",
        re.compile(
            r"Guru Meditation|abort\(\) was called|assert failed|Stack protection fault|panic'ed"
        ),
    ),
    (
        "gateway_crash",
        "watchdog",
        "gw",
        re.compile(r"task_wdt|TG\d?WDT|rst:0x(7|8|10|11)\b|Interrupt wdt"),
    ),
    ("gateway_crash", "brownout", "gw", re.compile(r"[Bb]rownout")),
    ("gateway_crash", "reboot", "gw", re.compile(r"SPI_FAST_FLASH_BOOT|rst:0x[0-9a-f]+ \(")),
    (
        "gateway_heap",
        "alloc_failed",
        "gw",
        re.compile(
            r"alloc(ation)? fail|out of memory|heap.*(low|exhaust)|-0x7F00|MBEDTLS_ERR_SSL_ALLOC_FAILED",
            re.I,
        ),
    ),
    (
        "gateway_session",
        "taken_over",
        "gw",
        re.compile(r"taken over|another client|single.?client|evict", re.I),
    ),
    (
        "gateway_wifi",
        "deauth",
        "gw",
        re.compile(r"DEAUTH|DISASSOC|disassoc|beacon (loss|lost)|link lost", re.I),
    ),
    (
        "gateway_wifi",
        "rejoin",
        "gw",
        re.compile(r"DHCP LEASE ACQUIRED|re-?join|ASSOC (start|ok)", re.I),
    ),
    (
        "gateway_tls",
        "tls_error",
        "gw",
        re.compile(r"\[wss\].*(fail|error|reset|timeout)|ssl.*(fail|error)|handshake", re.I),
    ),
    ("gateway_server_close", "closed", "gw", re.compile(r"\[wss\].*(clos|idle|drop|kick)", re.I)),
    (
        "phone_network",
        "wifi_lost",
        "phone",
        re.compile(
            r"(WifiClientModeImpl|wpa_supplicant|WifiStateMachine).*(DISCONNECT|disconnect|CTRL-EVENT-DISCONNECTED)"
            r"|NetworkAgent.*(lost|disconnect)",
            re.I,
        ),
    ),
    (
        "phone_browser",
        "renderer_gone",
        "phone",
        re.compile(
            r"(chrome|sandboxed_process).*(died|crash|killed)|lowmemorykiller.*chrome"
            r"|Process com\.android\.chrome.*has died",
            re.I,
        ),
    ),
    (
        "app_closed",
        "client_close",
        "app",
        re.compile(r"close\(|closing (the )?(socket|connection)|disconnect\(", re.I),
    ),
    (
        "app_timeout",
        "keepalive",
        "app",
        re.compile(r"(ping|keepalive|heartbeat|reply).*(timeout|timed out|missed)", re.I),
    ),
]

SEVERITY = {  # how bad one occurrence is (owner: the control link must never drop)
    "drop": 3,
    "no_recovery": 4,
    "stall": 2,
    "journey_failed": 2,
    "setup_failed": 1,
}


def classify(inc: dict) -> tuple[str, str, str]:
    """(cause, sub-cause, the evidence line that decided it) for one incident."""
    ev = inc.get("evidence") or {}
    gw = inc.get("gateway", "")
    lamps = ev.get("serial") or {}
    sources = {
        "gw": [s for _t, s in lamps.get(gw, [])],
        "any_lamp": [s for k, v in lamps.items() for _t, s in v],
        "app": [s for _t, s in ev.get("app", [])],
        "phone": [s for _t, s in ev.get("logcat", [])],
    }
    caused = inc.get("cause_event") or ""
    for cause, sub, where, rx in RULES:
        # A reboot the harness itself caused (gateway_reset / power cut) is not a crash.
        if (
            cause == "gateway_crash"
            and sub == "reboot"
            and caused in ("gateway_reset", "gateway_power_cut")
        ):
            continue
        for line in sources.get(where, []):
            if rx.search(line):
                return cause, sub, line[:200]
    if caused:
        return "expected_disconnect", caused, ""
    return "unattributed", inc.get("close_code") and f"close_{inc['close_code']}" or "", ""


def summarize_run(run_dir: str) -> dict:
    with open(os.path.join(run_dir, "results.json")) as f:
        res = json.load(f)
    return summarize([res], [run_dir])


def summarize(results: list[dict], dirs: list[str] | None = None) -> dict:
    incidents = []
    scen_n = 0
    hammer_s = 0.0
    lat: list[float] = []
    for ri, res in enumerate(results):
        for sc in res.get("scenarios", []):
            scen_n += 1
            hammer_s += sc.get("hammered_s", 0.0)
            lat.extend(sc.get("rtt_ms", []))
            for inc in sc.get("incidents", []):
                cause, sub, line = classify(inc)
                incidents.append(
                    {
                        **{k: v for k, v in inc.items() if k != "evidence"},
                        "cause": cause,
                        "sub": sub,
                        "deciding_line": line,
                        "seed": res.get("seed"),
                        "scenario": sc.get("index"),
                        "run": (dirs or [""])[ri],
                    }
                )
    by = defaultdict(list)
    for x in incidents:
        by[(x["kind"], x["cause"], x["sub"])].append(x)
    rows = []
    for (kind, cause, sub), xs in by.items():
        rec = [x["recovered_s"] for x in xs if x.get("recovered_s") is not None]
        auto = sum(1 for x in xs if x.get("auto_recovered"))
        rows.append(
            {
                "kind": kind,
                "cause": cause,
                "sub": sub,
                "n": len(xs),
                "score": len(xs) * SEVERITY.get(kind, 1),
                "t_into_s": sorted(round(x.get("t_into", 0.0)) for x in xs),
                "recover_s_median": sorted(rec)[len(rec) // 2] if rec else None,
                "recover_s_max": max(rec) if rec else None,
                "auto": auto,
                "topologies": dict(Counter(x.get("topology", "") for x in xs)),
                "journeys": dict(Counter(x.get("during", "") for x in xs)),
                "examples": [
                    f"seed {x['seed']} #{x['scenario']} t={x.get('t_into', 0):.0f}s {x.get('evidence_dir', '')}"
                    for x in xs[:3]
                ],
                "deciding": xs[0].get("deciding_line", ""),
            }
        )
    rows.sort(key=lambda r: -r["score"])
    lat.sort()
    # An expected disconnect that came back by itself in time is not a failure; every
    # other incident is (a no_recovery is one even when its cause was the harness's).
    failures = sum(1 for x in incidents if x["kind"] != "expected")
    return {
        "scenarios": scen_n,
        "hammered_s": round(hammer_s),
        "incidents": len(incidents),
        "failures": failures,
        "rows": rows,
        "rtt_ms": {
            "n": len(lat),
            "p50": lat[len(lat) // 2] if lat else None,
            "p95": lat[int(len(lat) * 0.95)] if lat else None,
            "max": lat[-1] if lat else None,
        },
    }


def render(s: dict) -> str:
    out = [
        f"Scenarios: {s['scenarios']}, hammered {s['hammered_s']} s, incidents {s['incidents']}, "
        f"failures {s['failures']}.",
        f"Control RTT (slider frame sent -> next frame back from the gateway), ms: "
        f"n={s['rtt_ms']['n']} p50={s['rtt_ms']['p50']} p95={s['rtt_ms']['p95']} max={s['rtt_ms']['max']}",
        "",
        "| rank | kind | cause | sub-cause | n | t into scenario (s) | recovery median/max (s) "
        "| auto-recovered | topologies | during | example |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for i, r in enumerate(s["rows"], 1):
        out.append(
            f"| {i} | {r['kind']} | {r['cause']} | {r['sub']} | {r['n']} | {r['t_into_s'][:8]} | "
            f"{r['recover_s_median']}/{r['recover_s_max']} | {r['auto']}/{r['n']} | "
            f"{', '.join(f'{k}x{v}' for k, v in r['topologies'].items())} | "
            f"{', '.join(f'{k}x{v}' for k, v in r['journeys'].items())} | {r['examples'][0] if r['examples'] else ''} |"
        )
    return "\n".join(out) + "\n"


def merge_findings(path: str, run_dir: str, s: dict) -> None:
    """Append this run's taxonomy to FINDINGS.md (the root-cause agent reads it)."""
    with open(path, "a", encoding="utf-8") as f:
        f.write(f"\n### Run {os.path.basename(run_dir)}\n\n{render(s)}\n")
