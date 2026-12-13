"""Pure logic of the mesh_host_member HITL (hitl_mesh_host_member.py): a host member through
a C6 gateway's IP leg (docs/design/mesh-pi-transport.md §2.6). Unit-tested in
//pi/hitl/tests:test_mesh_host_member_core."""

from __future__ import annotations

import json
import re

from mesh_join_admin_core import kv


def host_status(text: str) -> dict:
    """The member's control-socket `status` reply (the last JSON line of `text`; {} if none)."""
    for line in reversed((text or "").splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                return json.loads(line)
            except ValueError:
                continue
    return {}


def host_log_status(log: str) -> dict:
    """The host player's mesh member, from its log (player_host has no control socket):
    `status`'s keys as far as the log says (node, phase, member, mesh_id, the time base
    writes as stats.time_base)."""
    out: dict = {"member": False, "stats": {"time_base": 0}}
    for t in (log or "").splitlines():
        m = re.search(r"mesh member node ([0-9a-f]{4})", t)
        if m:
            out["node"] = int(m.group(1), 16)
        m = re.search(r"mesh ([0-9a-f]{8}) found through .*asked to join", t)
        if m:
            out["mesh_id"], out["phase"] = int(m.group(1), 16), "joining"
        if "[mesh] member id=" in t:
            out["member"], out["phase"] = True, "member"
        if "[mesh] time base: show epoch" in t:
            out["stats"]["time_base"] += 1
    return out


def ip_leg(lines: list[str]) -> dict:
    """The gateway's `[mesh] ip ...` line (MESH INFO), numbers as ints."""
    # "[mesh] ip on=..." (not the "[mesh] ip peer ..." lines after it).
    for t in reversed(lines):
        if "[mesh] ip on=" in t:
            return {k: int(v) if v.lstrip("-").isdigit() else v for k, v in kv(t).items()}
    return {}


def ip_peers(lines: list[str]) -> list[dict]:
    """The gateway's `[mesh] ip peer ...` lines of the newest MESH INFO."""
    out = []
    for t in lines:
        if "[mesh] ip peer id=" in t:
            kv = dict(x.split("=", 1) for x in t.split("[mesh] ip peer ", 1)[1].split() if "=" in x)
            out.append(kv)
    return out


def verdict(phases: dict[str, dict]) -> tuple[bool, list[str]]:
    """The gate (missing evidence fails):

    - form: the gateway forms its mesh (member, mesh id);
    - found: the host learns the mesh through the IP hello, asks to join, and is NOT a member
      before the admin acts; the gateway lists it as pending under the host's own key hash;
    - admit: the admin's admit makes it a member that syncs the admin session;
    - control: every relayed control round answers OK from the host, and the host applied
      each (its fixture), refusing none;
    - effect: a shared effect reaches the host (OK answer, applied through its fixture);
    - epoch: the show epoch reaches the host's fixture (its time base);
    - ip: the IP leg took the host's frames from one peer and sent to it, no bad sources;
    - no DUT reset anywhere.
    """
    why: list[str] = []
    f = phases.get("form", {})
    if not f.get("formed"):
        why.append(f"form: the gateway did not form its mesh ({f.get('info')})")
    fd = phases.get("found", {})
    if not fd.get("asked"):
        why.append(f"found: the host never asked to join (status {fd.get('host')})")
    if fd.get("member_early"):
        why.append("found: the host became a member without the admin")
    if not fd.get("listed"):
        why.append(f"found: the gateway did not list the host as pending ({fd.get('pending')})")
    ad = phases.get("admit", {})
    if ad.get("error") != "MESH_ADMIN_OK":
        why.append(f"admit: admin reply {ad.get('error')}")
    if not ad.get("member"):
        why.append(f"admit: the host never became a member ({ad.get('host')})")
    if not ad.get("synced"):
        why.append("admit: the host never synced the admin session")
    c = phases.get("control", {})
    r = c.get("rounds", {})
    if not r.get("sent") or r.get("ok") != r.get("sent"):
        why.append(f"control: {r.get('ok')}/{r.get('sent')} rounds answered OK by the host")
    if (c.get("applied") or 0) < (r.get("sent") or 1):
        why.append(f"control: the host applied {c.get('applied')} of {r.get('sent')}")
    if c.get("refused"):
        why.append(f"control: the host refused {c.get('refused')}")
    e = phases.get("effect", {})
    if e.get("host_status") != "MESH_MEMBER_OK":
        why.append(f"effect: host answered {e.get('host_status')}")
    if (e.get("applied") or 0) < 1:
        why.append("effect: the host's fixture never got the effect")
    ep = phases.get("epoch", {})
    if (ep.get("time_base") or 0) < 1:
        why.append("epoch: the show epoch never reached the host's fixture")
    ip = phases.get("ip", {})
    if (ip.get("taken") or 0) < 1 or (ip.get("tx") or 0) < 1:
        why.append(f"ip: no traffic over the IP leg ({ip})")
    if ip.get("bad_src"):
        why.append(f"ip: {ip.get('bad_src')} frames from a bad source")
    if (ip.get("peers") or 0) != 1:
        why.append(f"ip: {ip.get('peers')} IP peers (want the host only)")
    for name, p in phases.items():
        if p.get("resets"):
            why.append(f"{name}: the gateway reset")
    return not why, why
