"""Pure grading for the text-formatting smoke test (hitl_log_text_smoke.py).

HITL boards stay in the firmware's default console mode, deferred-log records (binary
frames the rig's readers decode). Text formatting on the device is now only the
`LOG TEXT` console (and get_device_log TEXT), so this one gate keeps it from rotting,
in speed and in output:

  LOG BENCH   `[logbench] lines=5 iters=500 encode=<ns> vsnprintf=<ns> render=<ns>
              bytes=<rec>/<text> mismatches=<n>` (serial_log.h log_bench): the cost per
              line of a deferred record (encode), of the old text path (newlib vsnprintf)
              and of the device's own renderer (render, what LOG TEXT runs), each the best
              of 10 batches; mismatches = bench lines whose rendered text differs from
              vsnprintf's.
  LOG TEXT    the console turns to plain text: a window of it carries the periodic
              status lines and no record frames;
  LOG BIN     back to frames: records again, and they decode to the same status lines.

Bounds, as ratios to vsnprintf measured in the same bench run (so a slower clock or a
busier rig moves both sides), with the 2026-12 splanc.mini C6 @160 MHz numbers
(encode ~29 us, vsnprintf ~90 us, render ~125-130 us per line):
  * encode <= ENCODE_MAX_RATIO x vsnprintf (0.6; today ~0.32): deferring must stay
    clearly cheaper for the logging task than formatting was, the point of the change;
  * render <= RENDER_MAX_RATIO x vsnprintf (1.75; today ~1.39-1.44): the renderer is
    allowed to be slower than newlib (it runs on the low-priority drain task, only in
    LOG TEXT), but not to drift. 1.5x would leave ~4 % headroom over today's worst run,
    too tight for batch-to-batch noise; 1.75x still catches a ~20 % regression;
  * absolute ceilings (2x today) catch a slowdown of everything at once (a bench that
    stops measuring what it should, a clock dropped to 80 MHz), which ratios can't see;
  * a record is smaller than the text it stands for (bytes rec < text).
"""

from __future__ import annotations

import re

BENCH_RE = re.compile(
    r"\[logbench\] lines=(?P<lines>\d+) iters=(?P<iters>\d+) encode=(?P<encode>\d+)ns "
    r"vsnprintf=(?P<vsnprintf>\d+)ns render=(?P<render>\d+)ns "
    r"bytes=(?P<rec_bytes>\d+)/(?P<text_bytes>\d+) mismatches=(?P<mismatches>\d+)"
)
DIFFERS_RE = re.compile(r"\[logbench\] line \d+ differs:.*")
BUILD_RE = re.compile(r"\[log\] build=[0-9a-f]{8}:\d+:[0-9a-f]{8} \((?P<mode>records|text)")
STATS_RE = re.compile(
    r"\[dut_console\] records=(?P<records>\d+) bad_frames=(?P<bad_frames>\d+) "
    r"undecoded=(?P<undecoded>\d+)"
)
# The periodic status lines (main.cpp, every 5 s, deferred records in BIN mode).
STATUS_RE = re.compile(r"^\[(net\] t=\d+|player-netstack\] map=|player\] )", re.M)

ENCODE_MAX_RATIO = 0.6
RENDER_MAX_RATIO = 1.75
ENCODE_MAX_NS = 60_000
VSNPRINTF_MAX_NS = 180_000
RENDER_MAX_NS = 260_000
BENCH_LINES = 5


def parse_bench(text: str) -> dict | None:
    """The last `[logbench]` summary in `text`, as ints (None when there is none)."""
    m = None
    for m in BENCH_RE.finditer(text or ""):
        pass
    if m is None:
        return None
    return {k: int(v) for k, v in m.groupdict().items()}


def grade_bench(b: dict | None, text: str = "") -> list[str]:
    """Problems with one LOG BENCH answer (empty: pass)."""
    if b is None:
        return ["no [logbench] line in the console answer to LOG BENCH"]
    p = []
    if b["lines"] != BENCH_LINES:
        p.append(f"bench ran {b['lines']} lines, want {BENCH_LINES}")
    if b["mismatches"]:
        diffs = DIFFERS_RE.findall(text or "")
        p.append(
            f"renderer differs from vsnprintf on {b['mismatches']} bench line(s)"
            + (": " + " | ".join(diffs[:3]) if diffs else "")
        )
    enc, fmt, ren = b["encode"], b["vsnprintf"], b["render"]
    if fmt <= 0 or enc <= 0 or ren <= 0:
        p.append(f"bench timings not positive: encode={enc} vsnprintf={fmt} render={ren}")
        return p
    if enc > ENCODE_MAX_RATIO * fmt:
        p.append(
            f"encode {enc} ns/line > {ENCODE_MAX_RATIO}x vsnprintf ({fmt} ns): deferred "
            "logging no longer clearly cheaper than formatting"
        )
    if ren > RENDER_MAX_RATIO * fmt:
        p.append(f"render {ren} ns/line > {RENDER_MAX_RATIO}x vsnprintf ({fmt} ns): renderer regressed")
    for name, v, cap in (
        ("encode", enc, ENCODE_MAX_NS),
        ("vsnprintf", fmt, VSNPRINTF_MAX_NS),
        ("render", ren, RENDER_MAX_NS),
    ):
        if v > cap:
            p.append(f"{name} {v} ns/line above its ceiling {cap} ns")
    if b["rec_bytes"] >= b["text_bytes"]:
        p.append(f"records ({b['rec_bytes']} B) not smaller than the text ({b['text_bytes']} B)")
    return p


def parse_stats(text: str) -> dict | None:
    """dut_console's closing `[dut_console] records=.. bad_frames=.. undecoded=..`."""
    m = None
    for m in STATS_RE.finditer(text or ""):
        pass
    return {k: int(v) for k, v in m.groupdict().items()} if m else None


def mode_ack(text: str) -> str | None:
    """`records` / `text` from the last `[log] build=... (<mode>...` line."""
    m = None
    for m in BUILD_RE.finditer(text or ""):
        pass
    return m.group("mode") if m else None


def status_lines(text: str) -> int:
    return len(STATUS_RE.findall((text or "").replace("\r", "")))


def grade_text_window(switch: str, window: str) -> list[str]:
    """After `LOG TEXT` (`switch` = that exchange's output): the board said so, and a
    quiet window of console carries status lines as plain text and no record frames."""
    p = []
    if mode_ack(switch) != "text":
        p.append("LOG TEXT not acknowledged (no '[log] build=... (text)' line)")
    st = parse_stats(window)
    if st is None:
        p.append("text window: no [dut_console] stats line (reader failed?)")
    elif st["records"]:
        p.append(f"text window: {st['records']} record frame(s) on a LOG TEXT console")
    if not status_lines(window):
        p.append("text window: no plain-text status line ([net] t= / [player-netstack])")
    if "<?fmt" in window or "<?record" in window:
        p.append("text window: undecodable record placeholder in LOG TEXT output")
    return p


def grade_bin_window(switch: str, window: str) -> list[str]:
    """After `LOG BIN`: acknowledged, record frames again, and they decode."""
    p = []
    if mode_ack(switch) != "records":
        p.append("LOG BIN not acknowledged (no '[log] build=... (records)' line)")
    st = parse_stats(window)
    if st is None:
        p.append("bin window: no [dut_console] stats line (reader failed?)")
    else:
        if not st["records"]:
            p.append("bin window: no record frames after LOG BIN")
        if st["undecoded"]:
            p.append(f"bin window: {st['undecoded']} record(s) the rig could not decode")
    if not status_lines(window):
        p.append("bin window: the status lines did not decode ([net] t= / [player-netstack])")
    return p


def grade(bench_out: str, text_switch: str, text_window: str, bin_switch: str, bin_window: str) -> dict:
    b = parse_bench(bench_out)
    problems = (
        grade_bench(b, bench_out)
        + grade_text_window(text_switch, text_window)
        + grade_bin_window(bin_switch, bin_window)
    )
    return {"bench": b, "problems": problems, "verdict": "FAIL" if problems else "PASS"}
