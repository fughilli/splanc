"""DUT link health for hitl-autochan: duplicate-segment and retry rates per rig, from
the DUT serial logs a HITL run captured (the hitl-serial-logs artifact), pushed to
each rig's agent (POST :8089/link-health).

The netstack firmware prints a stats line every 5 s:

    [net] t=25009 segs=812 ooo=0 dup=96 ... txr=13/9/4/0/0 txr_max=... rate=...

segs/dup count received TCP segments and the duplicates among them (a DUP is a
segment the AP retransmitted because our ACK or its frame was lost: the clearest
symptom of a contended channel, 0-3 % on a clean link, 15-36 % on the rigs that
failed live/video latency). txr is frames/first-try/retried/failed/no-completion
of the DUT's own transmissions. Both are cumulative per link, so the line with the
most segments (or frames) holds the totals.

Usage (CI, after a main or merge-queue HITL run; see .github/workflows/hitl.yaml):

    python3 pi/hitl/autochan/linkhealth.py --serial-dir hitl-serial-logs --push

Units map to rigs through each rig daemon's GET /status. A rig's sample is
attributed to the channel its AP is on when the agent receives it; the agent drops
a sample whose window (`since`) predates its last channel switch.
"""

from __future__ import annotations

import argparse
import dataclasses
import glob
import json
import os
import re
import sys
import time
import urllib.request
from typing import Iterable, Mapping, Optional

DEFAULT_RIGS = ("hitl-rig-1", "hitl-rig-2", "hitl-rig-3", "hitl-rig-4", "hitl-rig-5")
# A log needs this much traffic for its rates to mean anything.
MIN_SEGS = 500
MIN_FRAMES = 500
# The window a serial log covers ends at its mtime and starts at most this long
# before (one test attempt).
ATTEMPT_MAX_S = 1800

_UNIT_RE = re.compile(r"(c6-[0-9a-f]{6})-[0-9a-f]{16}\.log$")


@dataclasses.dataclass
class LinkStats:
    segs: int = 0
    dup: int = 0
    frames: int = 0
    retried: int = 0
    failed: int = 0

    def add(self, o: "LinkStats") -> None:
        self.segs += o.segs
        self.dup += o.dup
        self.frames += o.frames
        self.retried += o.retried
        self.failed += o.failed

    @property
    def dup_rate(self) -> Optional[float]:
        return self.dup / self.segs if self.segs >= MIN_SEGS else None

    @property
    def retry_rate(self) -> Optional[float]:
        return (self.retried + self.failed) / self.frames if self.frames >= MIN_FRAMES else None


def parse_serial(text: str) -> LinkStats:
    """Totals of one DUT serial log: the [net] line with the most segs / txr frames.

    A link restart (rejoin, reboot) resets the counters, so totals are summed over
    each run of non-decreasing counters."""
    out = LinkStats()
    seg_run = (0, 0)
    txr_run = (0, 0, 0)
    for line in text.splitlines():
        if "[net] t=" not in line:
            continue
        s = re.search(r"\bsegs=(\d+)", line)
        d = re.search(r"\bdup=(\d+)", line)
        if s and d:
            segs, dup = int(s.group(1)), int(d.group(1))
            if segs < seg_run[0]:  # counters reset: bank the finished run
                out.segs += seg_run[0]
                out.dup += seg_run[1]
            seg_run = (segs, dup)
        t = re.search(r"\btxr=(\d+)/(\d+)/(\d+)/(\d+)/(\d+)", line)
        if t:
            frames, _first, retried, failed, _nocompl = (int(x) for x in t.groups())
            if frames < txr_run[0]:
                out.frames += txr_run[0]
                out.retried += txr_run[1]
                out.failed += txr_run[2]
            txr_run = (frames, retried, failed)
    out.segs += seg_run[0]
    out.dup += seg_run[1]
    out.frames += txr_run[0]
    out.retried += txr_run[1]
    out.failed += txr_run[2]
    return out


def unit_of(path: str) -> Optional[str]:
    m = _UNIT_RE.search(os.path.basename(path))
    return m.group(1) if m else None


def aggregate(
    logs: Iterable[tuple[str, str, float]], unit_rig: Mapping[str, str]
) -> dict[str, dict]:
    """[(path, text, mtime)] -> {rig: {dup, retry, segs, frames, since, logs}}."""
    per: dict[str, LinkStats] = {}
    since: dict[str, float] = {}
    count: dict[str, int] = {}
    for path, text, mtime in logs:
        rig = unit_rig.get(unit_of(path) or "")
        if not rig:
            continue
        st = parse_serial(text)
        if st.segs == 0 and st.frames == 0:
            continue
        per.setdefault(rig, LinkStats()).add(st)
        since[rig] = min(since.get(rig, mtime), mtime - ATTEMPT_MAX_S)
        count[rig] = count.get(rig, 0) + 1
    out = {}
    for rig, st in per.items():
        if st.dup_rate is None and st.retry_rate is None:
            continue
        out[rig] = {
            "dup": st.dup_rate,
            "retry": st.retry_rate,
            "segs": st.segs,
            "frames": st.frames,
            "since": since[rig],
            "logs": count[rig],
        }
    return out


def _http(method: str, url: str, body: Optional[dict] = None, timeout: float = 8.0):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, method=method, data=data)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode() or "null")


def unit_rig_map(rigs: Iterable[str], daemon_port: int = 8087) -> dict[str, str]:
    out: dict[str, str] = {}
    for rig in rigs:
        try:
            st = _http("GET", f"http://{rig}:{daemon_port}/status")
        except Exception as e:  # noqa: BLE001 - an offline rig just contributes nothing
            print(f"linkhealth: {rig}: /status unreachable ({e})", file=sys.stderr)
            continue
        for u in (st or {}).get("units") or (st or {}).get("duts") or []:
            if u.get("name"):
                out[u["name"]] = rig
    return out


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--serial-dir", required=True)
    ap.add_argument("--rigs", default=",".join(DEFAULT_RIGS))
    ap.add_argument("--agent-port", type=int, default=8089)
    ap.add_argument("--source", default=os.environ.get("GITHUB_RUN_ID", ""))
    ap.add_argument("--push", action="store_true", help="POST to each rig's agent (else print)")
    args = ap.parse_args(argv)
    paths = sorted(glob.glob(os.path.join(args.serial_dir, "**", "*.log"), recursive=True))
    logs = []
    for p in paths:
        with open(p, encoding="utf-8", errors="replace") as f:
            logs.append((p, f.read(), os.path.getmtime(p)))
    rigs = [r for r in args.rigs.split(",") if r]
    agg = aggregate(logs, unit_rig_map(rigs))
    for rig, sample in sorted(agg.items()):
        sample = dict(sample, source=args.source, t=time.time())
        print(f"linkhealth: {rig} {json.dumps(sample, sort_keys=True)}")
        if args.push:
            try:
                r = _http("POST", f"http://{rig}:{args.agent_port}/link-health", sample)
                print(f"linkhealth: {rig} -> {r}")
            except Exception as e:  # noqa: BLE001 - an agent not deployed yet is fine
                print(f"linkhealth: {rig}: push failed ({e})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
