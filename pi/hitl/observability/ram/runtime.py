"""Runtime memory from HITL DUT serial logs (the `hitl-serial-logs` artifact of hitl.yaml).

The player already logs everything needed; nothing is added to the firmware:

  [led] capacity 512 LEDs (...) = 15992 B; heap 152228 before, max 2048 LEDs
        -> boot heap (free heap when the LED buffers are sized) and the LED capacity
  [heap] boot done: internal free 33132, largest block 14324; PSRAM free 0
        -> heap left once setup() is done
  [player-netstack] map=0 leds heap=31768 max=14324 min=30940 ...
        -> free heap now, largest free block now, minimum free heap since boot
  [stack] free loopTask=8528 render=4884 xmit=1160 logdrain=1140 internal=31768 dma_max=12020
        -> each task's stack high-water mark (fewest bytes ever left free)
  [heap] alloc FAILED: ...
        -> an allocation that failed
  [log] ring hwm=1234/8192 drops=0
        -> the log ring's fill high-water and the bytes it overwrote unsent (since boot)
  [heap] steps 2:159816 3:159816 ... 15:71512 16:69932 17:42652 18:42656
        -> free heap as each boot step started (boot_mark.h step numbers), so what each
           step of setup() took: the LED buffers, BLE, the TLS identity, Wi-Fi

Each log file is one test's DUT (pi_hitl_harness_<test>--<dut>--<hash>--dut0.log, or
pi_hitl_harness__<test>__serial-<x>-<dut>-<hash>.log for multi-DUT tests). Mesh tests run
the _meshdev image, the frontend_relay test the P4 board's C6 front end; both are kept
apart from the player's numbers ("lane").
"""

from __future__ import annotations

import re
import statistics

RX = {
    "boot_heap": re.compile(r"\[led\] capacity \d+ LEDs .*?; heap (\d+) before, max (\d+) LEDs"),
    "boot_done": re.compile(r"\[heap\] boot done: internal free (\d+), largest block (\d+)"),
    "status": re.compile(r"\[player-netstack\] .*?\bheap=(\d+) max=(\d+) min=(\d+)"),
    # Whole line only: a line garbled by interleaved output is dropped, not half-read.
    "stack": re.compile(r"\[stack\] free ((?:\w+=\d+ )*\w+=\d+)\s*$"),
    "alloc_failed": re.compile(r"\[heap\] alloc FAILED"),
    # Whole line only, as [stack].
    "log": re.compile(r"\[log\] ring hwm=(\d+)/(\d+) drops=(\d+)\s*$"),
    "steps": re.compile(r"\[heap\] steps((?: \d+:\d+)+)\s*$"),
    "tls": re.compile(
        r"\[player-netstack\] .*?\btls=(\d+)/(\d+) slots=\d+/(\d+) slots_peak=(\d+) big=(\d+)"
    ),
}
# meshtick: the mesh's tick stack while the mesh is on (mesh_glue.h; docs/design/mesh-ram-plan.md).
STACK_TASKS = (
    "loopTask",
    "render",
    "xmit",
    "logdrain",
    "esp_timer",
    "wifi",
    "ble_ll",
    "tmrsvc",
    "meshtick",
)
# Boot steps (firmware/player_app/boot_mark.h) and the heap each named phase takes:
# (name, the step whose start begins it, the step whose start ends it).
STEP_SETUP = 2
STEP_PHASES = (
    ("led", 6, 8),  # led_store_begin + ws2812_init: the LED buffers
    ("ble", 14, 15),  # improv_ble_begin: the BLE controller + host
    ("tls", 15, 16),  # the device key + cert
    ("wifi", 16, 17),  # netstack_setup: vendor Wi-Fi init + the netstack
)
STEP_KEYS = ("setup_free",) + tuple("step_" + n for n, _, _ in STEP_PHASES)


def step_costs(steps: dict) -> dict:
    """{setup_free, step_led, step_ble, ...} from one `[heap] steps` line's {step: free}."""
    out = {"setup_free": steps.get(STEP_SETUP)}
    for name, a, b in STEP_PHASES:
        out["step_" + name] = steps[a] - steps[b] if a in steps and b in steps else None
    return out


def test_of(filename: str):
    """(test, dut) from a serial-log file name."""
    base = filename.rsplit("/", 1)[-1]
    base = re.sub(r"\.log$", "", base)
    base = re.sub(r"^pi_hitl_harness_", "", base)
    m = re.match(r"^_(.+?)__serial-\w+-(c6-[0-9a-f]+|[\w-]+?)-[0-9a-f]{16}$", base)
    if m:
        return m.group(1), m.group(2)
    m = re.match(r"^(.+?)--(.+?)--[0-9a-f]+(?:--dut\d+)?$", base)
    if m:
        return m.group(1), m.group(2)
    return base, ""


def lane_of(test: str) -> str:
    if test.startswith("mesh_") or "_mesh_" in test:
        return "esp32c6_netstack_meshdev"
    if "frontend" in test:
        return "esp32c6_frontend"
    if "p4" in test:
        return "esp32p4_player_c6"
    return "esp32c6_netstack"


def parse_log(text: str) -> dict:
    """The memory figures of one DUT log."""
    r = {
        "boot_heap": [],
        "max_leds": [],
        "boot_free": [],
        "boot_largest": [],
        "heap": [],
        "largest": [],
        "min_free": [],
        "stack": {},
        "internal": [],
        "dma_max": [],
        "alloc_failed": 0,
        "tls_peak": [],
        "tls_big": [],
        "steps": [],
        "log_hwm": [],
        "log_drops": [],
    }
    for line in text.splitlines():
        if "[" not in line:
            continue
        m = RX["boot_heap"].search(line)
        if m:
            r["boot_heap"].append(int(m.group(1)))
            r["max_leds"].append(int(m.group(2)))
            continue
        m = RX["boot_done"].search(line)
        if m:
            r["boot_free"].append(int(m.group(1)))
            r["boot_largest"].append(int(m.group(2)))
            continue
        m = RX["status"].search(line)
        if m:
            r["heap"].append(int(m.group(1)))
            r["largest"].append(int(m.group(2)))
            r["min_free"].append(int(m.group(3)))
            t = RX["tls"].search(line)
            if t:
                r["tls_peak"].append(int(t.group(1)))
                r["tls_big"].append(int(t.group(5)))
            continue
        m = RX["stack"].search(line)
        if m:
            for k, v in re.findall(r"(\w+)=(\d+)", m.group(1)):
                v = int(v)
                if k == "internal":
                    r["internal"].append(v)
                elif k == "dma_max":
                    r["dma_max"].append(v)
                elif v:  # 0 = no such task in this image
                    r["stack"].setdefault(k, []).append(v)
            continue
        m = RX["log"].search(line)
        if m:
            r["log_hwm"].append(int(m.group(1)))
            r["log_drops"].append(int(m.group(3)))
            continue
        m = RX["steps"].search(line)
        if m:
            steps = {int(k): int(v) for k, v in re.findall(r"(\d+):(\d+)", m.group(1))}
            r["steps"].append(step_costs(steps))
            continue
        if RX["alloc_failed"].search(line):
            r["alloc_failed"] += 1
    return r


def summarize(r: dict) -> dict | None:
    """One test's figures: the worst (lowest) of each, the boot heap's median."""
    if not any(r[k] for k in ("boot_heap", "boot_free", "min_free", "stack", "steps", "log_hwm")):
        return None
    lo = lambda xs: min(xs) if xs else None  # noqa: E731

    def step(key):
        xs = [b[key] for b in r["steps"] if b.get(key) is not None]
        return int(statistics.median(xs)) if xs else None

    return {
        **{k: step(k) for k in STEP_KEYS},
        "boot_heap": int(statistics.median(r["boot_heap"])) if r["boot_heap"] else None,
        "max_leds": lo(r["max_leds"]),
        "boot_free": lo(r["boot_free"]),
        "boot_largest": lo(r["boot_largest"]),
        "min_free": lo(r["min_free"]),
        "min_largest": lo(r["largest"]),
        "min_internal": lo(r["internal"]),
        "min_dma_max": lo(r["dma_max"]),
        "stack_free": {k: min(v) for k, v in r["stack"].items()},
        "tls_peak": max(r["tls_peak"]) if r["tls_peak"] else None,
        "tls_big": max(r["tls_big"]) if r["tls_big"] else None,
        "alloc_failed": r["alloc_failed"],
        "log_hwm": max(r["log_hwm"]) if r["log_hwm"] else None,
        "log_drops": max(r["log_drops"]) if r["log_drops"] else None,
    }


def aggregate(tests: dict) -> dict:
    """A run's figures for one lane, over its tests: worst case, boot heap by median."""
    vals = list(tests.values())

    def pick(key, fn):
        xs = [v[key] for v in vals if v.get(key) is not None]
        return fn(xs) if xs else None

    stacks = {}
    for v in vals:
        for k, x in v["stack_free"].items():
            stacks[k] = min(stacks.get(k, x), x)
    return {
        "tests": len(vals),
        "boot_heap": pick("boot_heap", lambda xs: int(statistics.median(xs))),
        "boot_heap_min": pick("boot_heap", min),
        "max_leds": pick("max_leds", min),
        "boot_free": pick("boot_free", lambda xs: int(statistics.median(xs))),
        "boot_largest": pick("boot_largest", lambda xs: int(statistics.median(xs))),
        "min_free": pick("min_free", min),
        "min_largest": pick("min_largest", min),
        "min_internal": pick("min_internal", min),
        "min_dma_max": pick("min_dma_max", min),
        "tls_peak": pick("tls_peak", max),
        "stack_free": stacks,
        "alloc_failed": sum(v["alloc_failed"] for v in vals),
        "log_hwm": pick("log_hwm", max),
        "log_drops": pick("log_drops", max),
        **{k: pick(k, lambda xs: int(statistics.median(xs))) for k in STEP_KEYS},
    }


def parse_run(files: dict[str, str]) -> dict:
    """{lane: {"agg": {...}, "tests": {test: {...}}}} for one run's serial logs {name: text}."""
    lanes: dict[str, dict] = {}
    for name, text in sorted(files.items()):
        test, dut = test_of(name)
        s = summarize(parse_log(text))
        if s is None:
            continue
        s["dut"] = dut
        key = test if test not in lanes.get(lane_of(test), {}) else f"{test}@{dut}"
        lanes.setdefault(lane_of(test), {})[key] = s
    return {lane: {"agg": aggregate(tests), "tests": tests} for lane, tests in lanes.items()}
