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
  ota_failed      "Update <lamp> over Wi-Fi" from the app failed, or was still busy at
                  its deadline (the link it takes down is otherwise an expected one)
  wrong_device    the app is connected, but to another lamp than the one the user
                  picked (the slider drives the wrong fixture)

Causes are decided by ordered rules over the evidence (first match wins), so a new
pattern is one rule here plus a unit test.
"""

from __future__ import annotations

import json
import os
import re
from collections import Counter, defaultdict

# (cause, sub-cause, where, regex, window). `where` = "gw" (the gateway's serial),
# "any_lamp", "app" (the app console), "phone" (logcat); `window` = seconds around the
# incident's start the line must fall in (evidence is cut wider than that).
NEAR = (-5.0, 1.5)
BEFORE = (-30.0, 1.5)
RULES: list[tuple[str, str, str, re.Pattern, tuple[float, float]]] = [
    (
        "gateway_crash",
        "panic",
        "gw",
        re.compile(
            r"Guru Meditation|abort\(\) was called|assert failed|Stack protection fault|panic'ed"
        ),
        BEFORE,
    ),
    (
        "gateway_crash",
        "watchdog",
        "gw",
        re.compile(r"task_wdt|TG\d?WDT|rst:0x(7|8|10|11)\b|Interrupt wdt"),
        BEFORE,
    ),
    ("gateway_crash", "brownout", "gw", re.compile(r"[Bb]rownout"), BEFORE),
    # 0x15 = reset over USB: that was the soak, never a crash.
    (
        "gateway_crash",
        "reboot",
        "gw",
        re.compile(r"^(?!.*rst:0x15\b).*SPI_FAST_FLASH_BOOT"),
        BEFORE,
    ),
    # The gateway turned a mesh send away (mesh_gw.rs `[mesh] gw send op=N refused
    # err=E`, E = MeshSendError). Unawaited, the refusal reaches the app as a server
    # error: ctrldrop C1.
    (
        "gateway_refused_mesh_send",
        "{err}",
        "gw",
        re.compile(r"\[mesh\] gw (?:send|share) op=\d+ (?:module=\d+ )?refused err=(?P<err>\d+)"),
        (-3.0, 1.0),
    ),
    (
        "gateway_heap",
        "alloc_failed",
        "gw",
        re.compile(
            # Not `heap.*low`: the status line every 5 s reads "heap=42336 ... rx16_low=0".
            r"alloc(ation)? fail|out of memory|\bheap (is )?(low|exhausted)\b|-0x7F00|MBEDTLS_ERR_SSL_ALLOC_FAILED",
            re.I,
        ),
        NEAR,
    ),
    (
        "gateway_session",
        "taken_over",
        "gw",
        re.compile(r"taken over|another client|single.?client|evict", re.I),
        NEAR,
    ),
    (
        "gateway_wifi",
        "rejoin",
        "gw",
        re.compile(r"DHCP LEASE ACQUIRED|AP deauth|beacon (loss|lost)|link lost", re.I),
        (-15.0, 1.5),
    ),
    (
        "phone_closed_socket",
        "peer ws close",
        "gw",
        re.compile(r"\[wss\] closing: peer ws close"),
        (-3.0, 3.0),
    ),
    (
        "gateway_tls",
        "tls_error",
        "gw",
        re.compile(r"\[wss\].*(?<!write_)(fail(?!=0)|error|reset|timeout)|ssl.*(fail|error)", re.I),
        NEAR,
    ),
    (
        "gateway_server_close",
        "closed",
        "gw",
        re.compile(r"\[wss\].*(clos|idle|drop|kick)", re.I),
        NEAR,
    ),
    (
        "phone_network",
        "wifi_lost",
        "phone",
        re.compile(
            r"(WifiClientModeImpl|wpa_supplicant|WifiStateMachine).*(DISCONNECT|disconnect|CTRL-EVENT-DISCONNECTED)"
            r"|NetworkAgent.*(lost|disconnect)",
            re.I,
        ),
        (-15.0, 1.5),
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
        BEFORE,
    ),
    (
        "app_timeout",
        "keepalive",
        "app",
        re.compile(r"(ping|keepalive|heartbeat|reply).*(timeout|timed out|missed)", re.I),
        NEAR,
    ),
]

# MeshSendError (shared/protocol/proto/ledmapper.proto; mesh_gw.rs `err`).
MESH_SEND_ERR = {
    "1": "NO_MESH",
    "2": "NOT_ALLOWED",
    "3": "TOO_BIG",
    "4": "BUSY",
    "5": "LOCKED",
    "6": "BAD_REQUEST",
    "7": "NO_MEMBERS",
}

SEVERITY = {  # how bad one occurrence is (owner: the control link must never drop)
    "drop": 3,
    "no_recovery": 4,
    "stall": 2,
    "journey_failed": 2,
    "ota_failed": 4,  # an update from the app that failed or never finished
    "setup_failed": 1,
    "wrong_device": 3,
}


ORDERED = re.compile(r"\[soak\] ACTION (reset|hard_off)")
BOOTED = re.compile(r"SPI_FAST_FLASH_BOOT")
ANSWERS = re.compile(r"WS UPGRADED")


def down_since(lines: list, t: float) -> tuple[float, str] | None:
    """(when, "gateway_reset" | "gateway_power_cut") if at `t` the lamp had not answered a
    connection since a reset the soak itself ordered: from the lamp's own serial, so for as
    long as it takes. None if it was up, or if it booted a second time or panicked since
    (then it is the lamp's fault after all)."""
    since, kind, boots = None, "", 0
    for at, line in sorted(lines, key=lambda x: x[0]):
        if at > t:
            break
        m = ORDERED.search(line)
        if m:
            # A power cut ends with a reset of its own: still the same outage.
            if since is None or m.group(1) == "hard_off":
                since = at
                kind = "gateway_power_cut" if m.group(1) == "hard_off" else "gateway_reset"
            boots = 0
        elif ANSWERS.search(line):
            since = None
        elif BOOTED.search(line):
            boots += 1
        elif RULES[0][3].search(line):
            boots = 2
    return (since, kind) if since is not None and boots <= 1 else None


def settle_kind(inc: dict) -> dict:
    """The incident, as `expected` if it is the tail of a reset the soak ordered: the app can
    take 10 s and more to notice that its connection died with the lamp."""
    if inc.get("kind") not in ("drop", "stall") or not inc.get("auto_recovered"):
        return inc
    serial = (inc.get("evidence") or {}).get("serial") or {}
    down = down_since(serial.get(inc.get("gateway", ""), []), inc.get("t", 0.0))
    return {**inc, "kind": "expected", "cause_event": down[1]} if down else inc


def classify(inc: dict) -> tuple[str, str, str]:
    """(cause, sub-cause, the evidence line that decided it) for one incident."""
    ev = inc.get("evidence") or {}
    gw = inc.get("gateway", "")
    t0 = inc.get("t", 0.0)
    lamps = ev.get("serial") or {}
    sources = {
        "gw": lamps.get(gw, []),
        "any_lamp": [x for v in lamps.values() for x in v],
        "app": ev.get("app", []),
        "phone": ev.get("logcat", []),
    }
    caused = inc.get("cause_event") or ""
    for cause, sub, where, rx, (lo, hi) in RULES:
        # A reboot the harness itself caused (gateway_reset / power cut) is not a crash.
        if cause == "gateway_crash" and caused in ("gateway_reset", "gateway_power_cut"):
            continue
        for t, line in sources.get(where, []):
            if not (lo <= t - t0 <= hi):
                continue
            m = rx.search(line)
            if m:
                if "{err}" in sub:
                    code = m.group("err")
                    sub = f"{MESH_SEND_ERR.get(code, 'err')}={code}"
                    if str(inc.get("pill", "")).startswith("error"):
                        sub += " -> app 'error' state"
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
            for inc in map(settle_kind, sc.get("incidents", [])):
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
