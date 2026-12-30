"""Bench incidents (infra_incidents.toml): attempts that ran on a broken unit are the
bench's failures, not the test's. Shared by the HITL verdict, the flake report and the
HITL metrics ingest. Stdlib only."""

from __future__ import annotations

import dataclasses
import datetime as _dt
import os
import re
import tomllib

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "infra_incidents.toml")
_KEYS = {"id", "units", "rigs", "start", "end", "why"}


class IncidentError(ValueError):
    pass


@dataclasses.dataclass(frozen=True)
class Incident:
    id: str
    units: frozenset
    rigs: frozenset
    start: _dt.datetime
    end: _dt.datetime
    why: str


def loads(text: str) -> list[Incident]:
    try:
        doc = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise IncidentError(str(e)) from e
    if set(doc) - {"incident"}:
        raise IncidentError(f"unknown top-level keys {sorted(set(doc) - {'incident'})}")
    out = []
    for i, d in enumerate(doc.get("incident", [])):
        if set(d) != _KEYS:
            raise IncidentError(f"incident #{i}: needs exactly {sorted(_KEYS)}, got {sorted(d)}")
        for k in ("start", "end"):
            if not isinstance(d[k], _dt.datetime) or d[k].tzinfo is None:
                raise IncidentError(f"incident #{i}: {k} must be a TOML datetime with a zone")
        if d["end"] <= d["start"]:
            raise IncidentError(f"incident #{i}: end is not after start")
        if not d["units"]:
            raise IncidentError(f"incident #{i}: no units")
        out.append(
            Incident(
                d["id"], frozenset(d["units"]), frozenset(d["rigs"]), d["start"], d["end"], d["why"]
            )
        )
    return out


_CACHE: list[Incident] | None = None


def load(path: str = PATH) -> list[Incident]:
    """The repo's incidents (cached); none if the file is missing."""
    global _CACHE
    if _CACHE is None:
        try:
            with open(path) as f:
                _CACHE = loads(f.read())
        except FileNotFoundError:
            _CACHE = []
    return _CACHE


def _host(rig: str) -> str:
    return re.sub(r"^https?://|:\d+$|/.*$", "", rig or "")


def _time(t) -> _dt.datetime | None:
    if isinstance(t, _dt.datetime):
        return t if t.tzinfo else t.replace(tzinfo=_dt.timezone.utc)
    if isinstance(t, str) and t:
        try:
            return _dt.datetime.fromisoformat(t.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def match(unit: str, rig: str = "", when=None, incidents: list[Incident] | None = None):
    """The incident an attempt on `unit` (on `rig`, at `when`) falls in, else None. An
    unknown rig or time doesn't rule an incident out; a known one outside it does."""
    host = _host(rig)
    t = _time(when)
    for inc in load() if incidents is None else incidents:
        if unit not in inc.units:
            continue
        if host and inc.rigs and host not in inc.rigs:
            continue
        if t is not None and not (inc.start <= t <= inc.end):
            continue
        return inc
    return None
