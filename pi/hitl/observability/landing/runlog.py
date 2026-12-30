"""Parse the merge-train runner's log (mergeq.runner.out) into dated events, trains and
per-PR histories.

The log has one line per event, `HH:MM:SS <text>`, in UTC, without a date. Dates come
from the train ids (`TRAIN 1221-186` was built on 12-21) and from day rollovers: a
time more than an hour earlier than the line before it means the next day.

Only the line formats the runner writes are understood (mergetrain.py and the older
mergeq_par.py). Anything else is kept as kind="other" and otherwise ignored.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

UTC = timezone.utc
LINE = re.compile(r"^(\d\d):(\d\d):(\d\d) (.*)$")
TRAIN_ID = re.compile(r"TRAIN (\d\d)(\d\d)-\d+")

# (kind, regex on the text after the time). The first match wins.
PATTERNS = [
    (
        "train_built",
        re.compile(r"^TRAIN (\S+) #(\d+) BUILT on \w+ members \[([\d, ]*)\] (hitl|nohitl)"),
    ),
    ("train_green", re.compile(r"^TRAIN (\S+) #(\d+) GREEN")),
    ("train_red", re.compile(r"^TRAIN (\S+) #(\d+) RED")),
    ("train_merged", re.compile(r"^TRAIN (\S+) #(\d+) MERGED")),
    ("train_cancelled", re.compile(r"^TRAIN (\S+) #(\d+) cancelled")),
    ("train_infra_rerun", re.compile(r"^TRAIN (\S+) #(\d+) .*re-running the same train")),
    ("train_adopted", re.compile(r"^TRAIN (adopt-\d+) #(\d+) ADOPTED")),
    ("requested", re.compile(r"^(\d+) requested HITL \(TRAIN (\S+) #(\d+)")),
    ("merged", re.compile(r"^(\d+) MERGED\b")),
    ("failing", re.compile(r"^(\d+) FAILING")),
    ("conflict", re.compile(r"^(\d+) CONFLICT with main")),
    ("restack_failed", re.compile(r"^(\d+) restack FAILED")),
    (
        "back",
        re.compile(
            r"^(\d+) (head moved - back in the queue|failed check re-run - back in the queue)"
        ),
    ),
    (
        "waits",
        re.compile(r"^(\d+) (conflicts with earlier train members|parent #\d+ not on a train)"),
    ),
    ("parent_merged", re.compile(r"^(\d+) parent merged")),
    ("hitl_requested_solo", re.compile(r"^(\d+) requested HITL \(")),
]
BLOCKED_KINDS = {"failing", "conflict", "restack_failed"}
WAITING_KINDS = {"back", "waits", "parent_merged"}


@dataclass
class Event:
    t: datetime
    kind: str
    text: str
    pr: int | None = None
    train: str | None = None
    train_pr: int | None = None
    members: list[int] = field(default_factory=list)
    hitl: bool | None = None


@dataclass
class Train:
    id: str
    pr: int
    built: datetime
    members: list[int]
    hitl: bool
    verdict: datetime | None = None  # GREEN or RED (the last one, after infra re-runs)
    outcome: str | None = None  # green / red / cancelled (None = still running)
    merged: datetime | None = None
    ended: datetime | None = None  # merged / red / cancelled
    infra_reruns: int = 0


def _parse_kind(text: str) -> Event | None:
    for kind, rx in PATTERNS:
        m = rx.match(text)
        if not m:
            continue
        e = Event(t=None, kind=kind, text=text)  # type: ignore[arg-type]
        g = m.groups()
        if kind == "train_built":
            e.train, e.train_pr = g[0], int(g[1])
            e.members = [int(x) for x in g[2].replace(" ", "").split(",") if x]
            e.hitl = g[3] == "hitl"
        elif kind.startswith("train_"):
            e.train, e.train_pr = g[0], int(g[1])
        elif kind == "requested":
            e.pr, e.train, e.train_pr = int(g[0]), g[1], int(g[2])
        else:
            e.pr = int(g[0])
        return e
    return None


def parse(text: str, year: int = 2026, end: datetime | None = None) -> list[Event]:
    """Dated events. `end` (default: none) anchors the last line's date when the log has
    no train ids at all; otherwise train ids anchor it."""
    raw = []
    for line in text.splitlines():
        m = LINE.match(line)
        if not m:
            continue
        hh, mm, ss, rest = int(m[1]), int(m[2]), int(m[3]), m[4]
        raw.append((hh * 3600 + mm * 60 + ss, rest))
    if not raw:
        return []
    # Day offsets relative to the first line: +1 at every backwards jump of > 1 h.
    offs, day, prev = [], 0, raw[0][0]
    for secs, _ in raw:
        if secs < prev - 3600:
            day += 1
        offs.append(day)
        prev = secs
    # Anchor: the first train id gives the calendar date of its line.
    base = None
    for (secs, rest), off in zip(raw, offs):
        m = TRAIN_ID.search(rest)
        if m and " BUILT " in rest:
            d = datetime(year, int(m[1]), int(m[2]), tzinfo=UTC)
            base = d - timedelta(days=off)
            break
    if base is None:
        anchor = end or datetime.now(UTC)
        base = datetime(anchor.year, anchor.month, anchor.day, tzinfo=UTC) - timedelta(
            days=offs[-1]
        )
    out = []
    for (secs, rest), off in zip(raw, offs):
        e = _parse_kind(rest) or Event(t=None, kind="other", text=rest)  # type: ignore[arg-type]
        e.t = base + timedelta(days=off, seconds=secs)
        out.append(e)
    return out


def trains(events: list[Event]) -> dict[str, Train]:
    out: dict[str, Train] = {}
    for e in events:
        if e.kind == "train_built":
            out[e.train] = Train(e.train, e.train_pr, e.t, e.members, bool(e.hitl))
            continue
        tr = out.get(e.train) if e.train else None
        if tr is None:
            continue
        if e.kind == "train_green":
            tr.verdict, tr.outcome = e.t, "green"
        elif e.kind == "train_red":
            tr.verdict, tr.outcome, tr.ended = e.t, "red", e.t
        elif e.kind == "train_cancelled":
            if tr.outcome is None or tr.outcome == "green" and tr.merged is None:
                tr.outcome, tr.ended = "cancelled", e.t
        elif e.kind == "train_merged":
            tr.merged = tr.ended = e.t
            tr.outcome = "green"
            tr.verdict = tr.verdict or e.t
        elif e.kind == "train_infra_rerun":
            tr.infra_reruns += 1
    return out


def merges(events: list[Event]) -> dict[int, datetime]:
    """PR -> the time it merged (the last MERGED line wins)."""
    return {e.pr: e.t for e in events if e.kind == "merged" and e.pr is not None}


def pr_state_at(events: list[Event], t: datetime, trs: dict[str, Train]) -> dict[int, dict]:
    """Each PR's state at time t from the log alone:
    in_train (train id), waiting (since), blocked (failing/conflict), merged."""
    st: dict[int, dict] = {}
    for e in events:
        if e.t > t:
            break
        if e.pr is None:
            continue
        if e.kind == "merged":
            st[e.pr] = {"state": "merged", "since": e.t}
        elif e.kind == "requested" and e.train in trs:
            st[e.pr] = {"state": "in_train", "train": e.train, "since": e.t}
        elif e.kind in BLOCKED_KINDS:
            st[e.pr] = {"state": "blocked", "why": e.kind, "since": e.t}
        elif e.kind in WAITING_KINDS:
            prev = st.get(e.pr, {})
            if prev.get("state") == "in_train" and e.kind == "parent_merged":
                continue  # retargeting inside a train does not leave it
            st[e.pr] = {"state": "waiting", "since": e.t, "why": e.kind}
    # A train that ended (red / cancelled) before t sends its unmerged members back.
    for pr, s in st.items():
        if s["state"] != "in_train":
            continue
        tr = trs[s["train"]]
        if tr.ended is not None and tr.ended <= t and tr.outcome in ("red", "cancelled"):
            st[pr] = {"state": "waiting", "since": tr.ended, "why": f"train {tr.outcome}"}
        elif tr.merged is not None and tr.merged <= t:
            st[pr] = {"state": "merged", "since": tr.merged}
    return st


def chain_at(trs: dict[str, Train], t: datetime) -> list[Train]:
    """Trains built at or before t and not ended by t, in build order (the chain)."""
    live = [
        tr
        for tr in trs.values()
        if tr.built <= t and (tr.ended is None or tr.ended > t) and not tr.id.startswith("adopt-")
    ]
    return sorted(live, key=lambda tr: tr.built)
