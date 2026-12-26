"""Pure logic for the Wi-Fi rejoin cadence measurement / gate (hitl_wifi_cadence.py):
does scanning, joining or failing to join disturb the LED output?

Two independent views of every phase:

  wire    the rig's logic analyzer decodes the WS2812 line: one record per frame
          (start_us, flags such as runt / gap / split). Frame-to-frame start intervals
          are the cadence a viewer actually sees.
  device  the firmware's 1 Hz "[ft] r<n>:<min>/<mean>/<max> w<n>:<min>/<mean>/<max>
          dt<ms>" fields: render-start and wire-out-start interval stats per window and
          the largest effect time step, so a render stall or a time-base jump is visible
          even where there is no analyzer.

The baseline is the steady phase of the same effect (no Wi-Fi activity). An excursion is
a frame interval that is either
  - a stall: off its NEIGHBOURS' median (the LOCAL_K frames each side) by more than the
    steady phase's own spread allows, or
  - a drift: off the steady median by more than SUSTAINED_FRAC (logged per phase as
    drift_pct either way).
A heavy frame's cost moves in steps of a few % for seconds at a time while the lamp is
associated (the rig's shared air: other DUTs' traffic on the same AP), in any phase,
steady included; those steps are not stalls, and grading every frame against the steady
median at 2 % failed on them (#786: rig-2, 181.9 ms frames stepping to 188.5 ms in
4 s blocks while rejoined; and the steady phase itself at 190 ms in train 1224-342).

Asserting-gate convention: FAIL on a measured excursion. A rig without an analyzer is
graded on the device's own [ft] timing; a run where no phase produced wire OR device
timing (no [ft] lines, nothing driven) FAILS too (owner decision D-648: never a SKIP).
"""

from __future__ import annotations

import re
import statistics

FT_RE = re.compile(
    r"\[ft\] r(?P<rn>\d+):(?P<rmin>\d+)/(?P<rmean>\d+)/(?P<rmax>\d+) "
    r"w(?P<wn>\d+):(?P<wmin>\d+)/(?P<wmean>\d+)/(?P<wmax>\d+) dt(?P<dt>\d+)"
)

# An excursion must exceed BOTH: an absolute floor (one 1 ms RTOS tick of jitter is
# invisible) and a multiple of the steady phase's own p99.9 deviation (a lagging heavy
# effect's frame cost varies by itself).
ABS_FLOOR_US = 3000.0
# ... and 4 % of the frame period: a 183 ms frame's cost varies by itself: single frames
# up to 1.9 % off their neighbours on both rig-2 boards (trains 1225-363..399), and the
# rig's steps (below) as short as 5 frames at +2.9 % (train 1225-433, giveup).
REL_FLOOR = 0.04
REL_MARGIN = 1.5
# The neighbours each side whose median a frame interval is a stall against.
LOCAL_K = 5
# A frame interval this far off the steady median is a drift, stall or not; never tighter
# than ABS_FLOOR_US. From the heavy effect's worst |interval - steady median| per run over
# 34 rig-2 runs (trains 1224-342 to 1225-434): passing runs up to 2.84 %, and the air steps
# that failed under the old 2 % rule up to 4.45 % (train 1225-433). Just above that. Each
# phase logs its drift (drift_pct, median_shift_pct) so a slow creep below it stays visible.
SUSTAINED_FRAC = 0.05
# The analyzer decodes glitch bits after every frame for up to ~1.7 s from the START of a
# capture, intermittently, in every phase including steady (no Wi-Fi activity) and never
# later in a capture — an artifact of the capture starting, not of the DUT. Damage in this
# window is reported but not graded; the harness issues each phase's command after it.
WARMUP_US = 2_000_000.0
# The analyzer flags that mean a frame went out damaged (not merely late). The broker's
# "short_gap_before" alone is not damage: it fires below ~1 ms, while a WS2812B-V5 only
# needs a >= 280 µs low to latch — that case is judged on gap_before_us (LATCH_US).
BAD_FLAGS = ("runt", "intra_gap", "split", "oversize", "bad_bit", "partial_bits")
LATCH_US = 280.0


def percentile(xs: list[float], q: float) -> float:
    """Nearest-rank percentile (q in 0..100) of a non-empty list."""
    s = sorted(xs)
    k = max(0, min(len(s) - 1, int(round(q / 100.0 * len(s) + 0.5)) - 1))
    return s[k]


def wire_periods(frames: list[dict], warmup_us: float = None) -> list[float]:
    """Start-to-start intervals (µs) of consecutive whole analyzer frames, from the end
    of the capture warm-up (WARMUP_US) on."""
    w = WARMUP_US if warmup_us is None else warmup_us
    starts = [
        float(f["start_us"])
        for f in whole_frames(frames)
        if f.get("start_us") is not None and float(f["start_us"]) >= w
    ]
    return [b - a for a, b in zip(starts, starts[1:])]


def damaged(frames: list[dict], warmup_us: float = 0.0) -> list[dict]:
    """Analyzer frames flagged as damaged on the wire. The first and last frame of a
    capture are cut by the capture window itself ("truncated"), not by the DUT; frames
    starting within `warmup_us` of the capture start are skipped (WARMUP_US)."""
    out = []
    for i, f in enumerate(frames):
        if float(f.get("start_us") or 0.0) < warmup_us:
            continue
        flags = f.get("flags") or []
        if (i == 0 or i == len(frames) - 1) and "truncated" in flags:
            continue
        gap = f.get("gap_before_us")
        if any(fl in BAD_FLAGS for fl in flags) or (gap is not None and i > 0 and gap < LATCH_US):
            out.append(f)
    return out


def latch_report(frames: list[dict], warmup_us: float = None) -> dict:
    """The latch low between frames, from the end of the capture warm-up on: how many
    whole frames there are, the shortest low before one (`worst_gap_us`, None with
    fewer than two), how many lows were under LATCH_US, and how many frames were
    damaged on the wire (`damaged`, which counts the short lows too). `ok` = frames,
    and no low under the latch and no damage."""
    w = WARMUP_US if warmup_us is None else warmup_us
    whole = [f for f in whole_frames(frames) if float(f.get("start_us") or 0.0) >= w]
    gaps = [float(f["gap_before_us"]) for f in whole[1:] if f.get("gap_before_us") is not None]
    under = sum(1 for g in gaps if g < LATCH_US)
    bad = len(damaged(frames, w))
    return {
        "frames": len(whole),
        "worst_gap_us": min(gaps) if gaps else None,
        "under_latch": under,
        "damaged": bad,
        "ok": len(whole) > 1 and under == 0 and bad == 0,
    }


def parse_led_runs(spec: str, split: int) -> list[tuple[int, int]]:
    """`--leds` as (LEDs, channel-0 split) runs: "250" (one run, --split applies), or a
    list "1,30,100,60x2" where NxM drives N LEDs on each of the two channels."""
    runs = []
    for item in str(spec).split(","):
        item = item.strip()
        if "x" in item:
            n, m = item.split("x", 1)
            if int(m) != 2:
                raise ValueError(f"--leds {item}: only x2 (both channels)")
            runs.append((2 * int(n), int(n)))
        else:
            runs.append((int(item), split))
    return runs


def whole_frames(frames: list[dict]) -> list[dict]:
    """Frames for cadence: drop the capture-window-truncated first / last frame."""
    out = list(frames)
    if out and "truncated" in (out[0].get("flags") or []):
        out = out[1:]
    if out and "truncated" in (out[-1].get("flags") or []):
        out = out[:-1]
    return out


def ft_samples(log: str) -> list[dict]:
    """Every [ft] cadence line's fields (µs, dt in ms)."""
    out = []
    for m in FT_RE.finditer(log or ""):
        d = {k: int(v) for k, v in m.groupdict().items()}
        out.append(d)
    return out


def device_view(log: str) -> dict:
    """Worst render / wire interval and effect time step the device saw in a phase."""
    s = [x for x in ft_samples(log) if x["rn"] > 0]
    if not s:
        return {"windows": 0}
    return {
        "windows": len(s),
        "render_max_us": max(x["rmax"] for x in s),
        "render_mean_us": round(statistics.mean(x["rmean"] for x in s)),
        "wire_max_us": max(x["wmax"] for x in s),
        "wire_mean_us": round(
            statistics.mean(x["wmean"] for x in s if x["wn"] > 0) if any(x["wn"] for x in s) else 0
        ),
        "dt_max_ms": max(x["dt"] for x in s),
    }


def capture_short(la: dict | None) -> str | None:
    """Why an analyzer capture stopped early (its notes), or None when it ran its full
    window. The fx2lafw analyzer shares rig-2's USB2 hub with three DUTs and can overrun:
    a 24.5 s steady capture once returned 0.79 s (4 frames, all inside the warm-up), so
    the steady phase had no wire periods at all (#786, run 50623268839)."""
    cap = (la or {}).get("capture") or {}
    if not cap.get("short_capture"):
        return None
    return "; ".join(cap.get("notes") or []) or "short capture"


def local_dev(periods: list[float], k: int = LOCAL_K) -> list[float]:
    """Each interval's distance from the median of its neighbourhood (k each side, itself
    included): a stall stands out, a step that lasts for more than k frames does not."""
    return [
        abs(p - statistics.median(periods[max(0, i - k) : i + k + 1]))
        for i, p in enumerate(periods)
    ]


def baseline(steady_periods: list[float]) -> dict | None:
    """Median period and stall spread of the steady phase (None without periods). The
    spread is against each frame's neighbours, so a warm-up step left in the capture
    (train 1225-433: 195 ms frames for 2.3 s after the effect loads) does not loosen it."""
    if not steady_periods:
        return None
    med = statistics.median(steady_periods)
    dev = local_dev(steady_periods)
    return {
        "median_us": med,
        "dev_max_us": max(dev),
        "dev_p999_us": percentile(dev, 99.9),
        "threshold_us": max(ABS_FLOOR_US, REL_FLOOR * med, REL_MARGIN * percentile(dev, 99.9)),
        "sustained_us": max(ABS_FLOOR_US, SUSTAINED_FRAC * med),
    }


def phase_wire(
    periods: list[float], frames: list[dict], base: dict, warmup_us: float = WARMUP_US
) -> dict:
    """A phase's wire cadence against the steady baseline (damage graded after the
    capture warm-up; the warm-up's own count is reported separately)."""
    if not periods:
        return {"frames": 0}
    dev = [abs(p - base["median_us"]) for p in periods]
    loc = local_dev(periods)
    sustained = base.get("sustained_us", max(ABS_FLOOR_US, SUSTAINED_FRAC * base["median_us"]))
    over = [p for p, d, ld in zip(periods, dev, loc) if ld > base["threshold_us"] or d > sustained]
    return {
        "frames": len(periods) + 1,
        "median_us": statistics.median(periods),
        "dev_max_us": round(max(dev)),
        "dev_p999_us": round(percentile(dev, 99.9)),
        "local_dev_max_us": round(max(loc)),
        "drift_pct": round(100.0 * max(dev) / base["median_us"], 2),
        "median_shift_pct": round(
            100.0 * (statistics.median(periods) / base["median_us"] - 1.0), 2
        ),
        "max_period_us": round(max(periods)),
        "excursions": len(over),
        "worst_excursion_us": round(max(over)) if over else 0,
        "damaged": len(damaged(frames, warmup_us)),
        "damaged_at_s": [round(f["start_us"] / 1e6, 2) for f in damaged(frames, warmup_us)][:10],
        "damaged_warmup": len(damaged(frames)) - len(damaged(frames, warmup_us)),
    }


def phase_device(dev: dict, steady_dev: dict) -> dict:
    """The device view of a phase, with its excursion against the steady phase."""
    if not dev.get("windows") or not steady_dev.get("windows"):
        return {**dev, "render_excess_us": None, "wire_excess_us": None}
    return {
        **dev,
        "render_excess_us": dev["render_max_us"] - steady_dev["render_max_us"],
        "wire_excess_us": dev["wire_max_us"] - steady_dev["wire_max_us"],
    }


def grade(
    results: dict, gated_phases: tuple[str, ...], device_threshold_us: float = 4000.0
) -> dict:
    """Verdict over every effect's phases. `results[effect][phase]` = {"wire": ..., "device":
    ...}. Wire excursions / damaged frames FAIL a gated phase; with no analyzer data the
    device view decides (render or wire-out interval max beyond the steady phase's by more
    than `device_threshold_us`, or an effect time step above 1 s)."""
    problems: list[str] = []
    measured = 0
    for eff, phases in results.items():
        for ph in gated_phases:
            r = phases.get(ph)
            if not r:
                continue
            w, d = r.get("wire") or {}, r.get("device") or {}
            if w.get("frames"):
                measured += 1
                if w.get("excursions"):
                    problems.append(
                        f"{eff}/{ph}: {w['excursions']} wire frame interval(s) off cadence "
                        f"(worst {w['worst_excursion_us'] / 1000:.1f} ms vs median "
                        f"{w['median_us'] / 1000:.1f} ms)"
                    )
                if w.get("damaged"):
                    problems.append(f"{eff}/{ph}: {w['damaged']} damaged frame(s) on the wire")
            elif d.get("windows"):
                measured += 1
                for k in ("render_excess_us", "wire_excess_us"):
                    if d.get(k) is not None and d[k] > device_threshold_us:
                        problems.append(f"{eff}/{ph}: device {k} {d[k] / 1000:.1f} ms")
            if d.get("dt_max_ms", 0) > 1000:
                problems.append(
                    f"{eff}/{ph}: effect time stepped {d['dt_max_ms']} ms (time-base jump)"
                )
    if measured == 0:
        return {
            "verdict": "FAIL",
            "skip": None,
            "problems": ["no phase produced wire or device timing (no analyzer data, no [ft])"],
        }
    return {"verdict": "FAIL" if problems else "PASS", "skip": None, "problems": problems}


# -- Rejoin-policy checks (the "policy" step) --------------------------------------
OFFLINE_SILENT = "offline mode: Wi-Fi silent now"
OFFLINE_BOOT = "offline mode: radio off"
VENDOR_SCAN = "[scan] err="
LEASE = "DHCP LEASE ACQUIRED"
# The console log is non-blocking: under load the firmware drops whole lines, so a
# single banner can go missing while the event it reports happened. Two c6-003f08
# flakes (#786, 2026-12-19) were exactly that: the board leased (the DHCP ACK and the
# :443 listener are in the log) but "DHCP LEASE ACQUIRED" was dropped, and an offline
# boot kept the radio off (no scan, no join) but "offline mode: radio off" was dropped.
# Each check therefore also accepts the other lines that prove the same event.
LEASE_EVIDENCE = ("DHCP reply: type=5", "TCP LISTEN on")
# Printed at every boot by the restored policy (main.cpp), before the transport starts.
OFFLINE_POLICY = "[wifi] policy offline"
# Any of these in a boot means the radio ran: the vendor scan, the AP latch, the join.
RADIO_ACTIVITY = (VENDOR_SCAN, "[scan] latched", "auth ok", "4-WAY COMPLETE", "DHCP DISCOVER sent")


def leased(log: str) -> bool:
    """The log shows a DHCP lease: the banner, or the ACK / listener when it was dropped."""
    log = log or ""
    return LEASE in log or any(e in log for e in LEASE_EVIDENCE)


def offline_boot_radio_off(log: str) -> bool:
    """An offline-mode boot kept its radio off: the banner, or (when that line was dropped)
    the boot's offline policy line with no sign of the radio running."""
    log = log or ""
    if OFFLINE_BOOT in log:
        return True
    return OFFLINE_POLICY in log and not any(m in log for m in RADIO_ACTIVITY)


def grade_policy(to_offline: str, offline_boot: str, back_to_auto: str) -> list[str]:
    """Problems with the offline-mode round trip: going offline at runtime goes silent
    without stopping the effect, an offline boot never starts the radio (no vendor scan)
    yet plays the show, and switching back to auto leases again without a reboot."""
    problems: list[str] = []
    if OFFLINE_SILENT not in to_offline:
        problems.append("policy: WIFI MODE offline did not go silent")
    if not ft_samples(to_offline):
        problems.append("policy: the effect stopped rendering when going offline")
    if not offline_boot_radio_off(offline_boot):
        problems.append("policy: an offline-mode boot did not keep the radio off")
    if VENDOR_SCAN in offline_boot:
        problems.append("policy: an offline-mode boot ran the vendor scan (radio started)")
    if not ft_samples(offline_boot):
        problems.append("policy: no effect frames after the offline-mode boot")
    if not leased(back_to_auto):
        problems.append("policy: WIFI MODE auto after offline did not lease again")
    for name, log in (("to_offline", to_offline), ("back_to_auto", back_to_auto)):
        if resets_in(log):
            problems.append(f"policy: the board reset during {name}")
    return problems


def resets_in(log: str) -> bool:
    return "ESP-ROM:esp32" in (log or "") or "[boot] reset_reason=" in (log or "")
