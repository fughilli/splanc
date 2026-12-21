"""Is the HITL bridge's recovery netboot seeded, up and current?

The recovery netboot on hitl-rig-1 (nix/hitl-bridge-netboot.nix) rewrites the bridge
DUT's card with a known-good image when the card stops booting. That image is data
seeded by pi/hitl/scripts/seed-bridge-recovery.sh, so nothing keeps it current by
itself: the bridge moves on (every system change is an OTA), the image stays put,
and a recovery quietly puts the bridge back on an old system. It also went unseeded
for days once (2026-12-17 to 12-21) with nobody noticing.

This check reads what rig-1 serves (golden.meta.json, written by the seed script, the
payload and the two services) and the commit the bridge runs
(/etc/splanc-bridge/image.json "rev"), and compares the two commits' dates:

    python3 bridge_recovery_freshness.py [--rig root@100.99.64.43] [--bridge 192.168.68.52]
        [--max-days 7] [--repo .]

One line out: ``OK ...`` (exit 0) or ``RECOVERY-<PROBLEM> ...`` (exit 1). An
unreachable rig is a problem too (exit 1): a check that can't see is not a pass.
Keys: $SSH_KEY, then the checkout's (--repo) provisioning and rig deploy keys, all
offered (rig-1 takes either; the bridge only the provisioning one). The bridge is
reached through the rig (ProxyCommand), as it's only on the rack LAN.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
from dataclasses import dataclass
from typing import Callable, Optional

STATE = "/var/lib/hitl-bridge-recovery"
SERVICES = ("hitl-bridge-netboot", "hitl-bridge-recovery-http")
DEFAULT_MAX_DAYS = 7.0
DAY = 86400.0


@dataclass(frozen=True)
class RigState:
    """What rig-1 has: payload + image present, services active, the seed's meta."""

    payload: bool
    image: bool
    services: dict  # unit -> "active" | "inactive" | ...
    meta: Optional[dict]


@dataclass(frozen=True)
class Verdict:
    ok: bool
    line: str


def judge(
    rig: RigState,
    bridge_rev: Optional[str],
    commit_time: Callable[[str], Optional[float]],
    max_days: float = DEFAULT_MAX_DAYS,
) -> Verdict:
    """The check's verdict. ``commit_time(rev)``: the commit's date (epoch s), or None
    when the rev can't be resolved."""
    if not rig.payload or not rig.image:
        missing = [n for n, ok in (("payload", rig.payload), ("golden image", rig.image)) if not ok]
        return Verdict(
            False,
            f"RECOVERY-UNSEEDED rig-1 has no {' or '.join(missing)}: run seed-bridge-recovery.sh",
        )
    down = [u for u in SERVICES if rig.services.get(u) != "active"]
    if down:
        return Verdict(
            False,
            "RECOVERY-DOWN "
            + ", ".join(f"{u} {rig.services.get(u, 'missing')}" for u in down)
            + " on rig-1",
        )
    rev = (rig.meta or {}).get("rev")
    if not rev:
        return Verdict(
            False,
            "RECOVERY-STALE rig-1's golden image has no recorded commit (golden.meta.json,"
            " seeded by an older seed-bridge-recovery.sh): re-seed it",
        )
    if not bridge_rev:
        return Verdict(False, "RECOVERY-UNKNOWN can't read the bridge's deployed commit")
    g, b = commit_time(rev), commit_time(bridge_rev)
    if g is None or b is None:
        which = " and ".join(
            f"{name} {r}"
            for name, r, t in (("golden", rev, g), ("bridge", bridge_rev, b))
            if t is None
        )
        return Verdict(False, f"RECOVERY-UNKNOWN can't date {which} (git fetch?)")
    lag = (b - g) / DAY
    summary = f"golden {rev} vs bridge {bridge_rev}"
    if lag > max_days:
        return Verdict(
            False,
            f"RECOVERY-STALE {summary}: the golden image is {lag:.1f} d older than what the"
            f" bridge runs (limit {max_days:g} d): re-seed rig-1 from main",
        )
    return Verdict(True, f"OK {summary}, {max(lag, 0.0):.1f} d apart")


# --- gathering (ssh + git) -----------------------------------------------------------

RIG_PROBE = (
    f"cd {STATE} 2>/dev/null; "
    "printf 'payload=%s\\n' $(test -e payload/bootcode.bin && echo 1 || echo 0); "
    "printf 'image=%s\\n' $(test -e http/golden.img.zst && echo 1 || echo 0); "
    + "".join(f"printf '{u}=%s\\n' $(systemctl is-active {u}); " for u in SERVICES)
    + "printf 'meta='; cat http/golden.meta.json 2>/dev/null | tr -d '\\n'; echo"
)


def parse_rig_probe(out: str) -> RigState:
    kv = {}
    for line in out.splitlines():
        k, sep, v = line.partition("=")
        if sep:
            kv[k.strip()] = v.strip()
    try:
        meta = json.loads(kv["meta"]) if kv.get("meta") else None
    except ValueError:
        meta = None
    return RigState(
        payload=kv.get("payload") == "1",
        image=kv.get("image") == "1",
        services={u: kv.get(u, "missing") for u in SERVICES},
        meta=meta if isinstance(meta, dict) else None,
    )


def _ssh_opts(keys: list) -> list:
    """ssh options offering every key in turn (rig-1 and the bridge trust different
    deploy keys: the bridge only the provisioning one)."""
    opts = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
    for k in keys:
        opts += ["-i", k]
    if keys:
        opts += ["-o", "IdentitiesOnly=yes"]
    return opts


def gather(rig: str, bridge: str, keys: list):
    """(RigState, bridge rev or None); raises RuntimeError when rig-1 can't be reached."""
    opts = _ssh_opts(keys)
    r = subprocess.run(["ssh", *opts, rig, RIG_PROBE], capture_output=True, text=True, timeout=60)
    if r.returncode != 0 and "payload=" not in r.stdout:
        raise RuntimeError(f"can't reach {rig}: {r.stderr.strip()[:200]}")
    proxy = "ssh " + " ".join(shlex.quote(o) for o in opts) + f" -W %h:%p {rig}"
    b = subprocess.run(
        [
            "ssh", *opts, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
            "-o", "LogLevel=ERROR", "-o", f"ProxyCommand={proxy}", f"root@{bridge}",
            "cat /etc/splanc-bridge/image.json",
        ],
        capture_output=True, text=True, timeout=60,
    )  # fmt: skip
    try:
        rev = json.loads(b.stdout).get("rev") if b.returncode == 0 else None
    except ValueError:
        rev = None
    return parse_rig_probe(r.stdout), rev


def git_commit_time(repo: str) -> Callable[[str], Optional[float]]:
    def at(rev: str) -> Optional[float]:
        for attempt in range(2):
            r = subprocess.run(
                ["git", "-C", repo, "log", "-1", "--format=%ct", rev, "--"],
                capture_output=True, text=True,
            )  # fmt: skip
            if r.returncode == 0 and r.stdout.strip():
                return float(r.stdout.strip())
            if attempt == 0:  # maybe just not fetched yet
                subprocess.run(["git", "-C", repo, "fetch", "-q", "origin"], capture_output=True)
        return None

    return at


KEY_PATHS = ("pi/provisioning/secrets/deploy_key", "pi/secrets/deploy_key")


def default_keys(repo: str, env=os.environ) -> list:
    """$SSH_KEY first, then the checkout's deploy keys that exist (KEY_PATHS)."""
    keys = [env["SSH_KEY"]] if env.get("SSH_KEY") else []
    r = subprocess.run(
        ["git", "-C", repo, "rev-parse", "--show-toplevel"], capture_output=True, text=True
    )
    if r.returncode == 0:
        for rel in KEY_PATHS:
            k = os.path.join(r.stdout.strip(), rel)
            if os.path.isfile(k) and k not in keys:
                keys.append(k)
    return keys


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--rig", default="root@100.99.64.43")
    ap.add_argument("--bridge", default="192.168.68.52")
    ap.add_argument("--max-days", type=float, default=DEFAULT_MAX_DAYS)
    ap.add_argument("--repo", default=os.path.dirname(os.path.abspath(__file__)))
    a = ap.parse_args(argv)
    try:
        rig, rev = gather(a.rig, a.bridge, default_keys(a.repo))
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        print(f"RECOVERY-UNREACHABLE {e}")
        return 1
    v = judge(rig, rev, git_commit_time(a.repo), a.max_days)
    print(v.line)
    return 0 if v.ok else 1


if __name__ == "__main__":
    sys.exit(main())
