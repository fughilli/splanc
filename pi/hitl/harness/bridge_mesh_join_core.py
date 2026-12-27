"""Pure logic of the bridge_mesh_join HITL (hitl_bridge_mesh_join.py): the Splanc bridge DUT
(pi-bridge-1) joins a C6's mesh over the radio and is admitted (D-629; docs/design/
hitl-bridge-unit.md §5.1). Unit-tested in //pi/hitl/tests:hitl_test."""

from __future__ import annotations


def bridge_neighbour(status: dict, gw_node: int) -> dict:
    """The bridge's radio-neighbour entry for the gateway (pimesh `status` neighbours), or {}."""
    for n in status.get("neighbours") or []:
        if isinstance(n, dict) and int(n.get("node", n.get("id", -1)) or -1) == gw_node:
            return n
    return {}


def verdict(phases: dict[str, dict]) -> tuple[bool, list[str]]:
    """The gate (missing evidence fails):

    - form: the C6 gateway forms its mesh;
    - wifi: the bridge is on the rig AP and pimesh runs on that channel;
    - found: the bridge asks to join the mesh (by approval), is NOT a member before the admin
      acts, and the gateway lists it as pending under the bridge's own key hash;
    - admit: the admin's admit makes it a member that syncs the admin session, with the
      bridge's firmware marker (kind bridge);
    - control: every relayed control round is answered OK by the bridge, none refused;
    - radio: the bridge hears the gateway as a radio neighbour, and the channel is right;
    - leave: the bridge leaves again;
    - no gateway reset anywhere.
    """
    why: list[str] = []
    if not phases.get("form", {}).get("formed"):
        why.append(
            f"form: the gateway did not form its mesh ({phases.get('form', {}).get('info')})"
        )
    w = phases.get("wifi", {})
    if not w.get("associated"):
        why.append(f"wifi: the bridge is not on the rig AP ({w.get('state')})")
    fd = phases.get("found", {})
    if not fd.get("asked"):
        why.append(f"found: the bridge never asked to join (status {fd.get('bridge')})")
    if fd.get("member_early"):
        why.append("found: the bridge became a member without the admin")
    if not fd.get("listed"):
        why.append(f"found: the gateway did not list the bridge as pending ({fd.get('pending')})")
    ad = phases.get("admit", {})
    if ad.get("error") != "MESH_ADMIN_OK":
        why.append(f"admit: admin reply {ad.get('error')}")
    if not ad.get("member"):
        why.append(f"admit: the bridge never became a member ({ad.get('bridge')})")
    if not ad.get("synced"):
        why.append("admit: the bridge never synced the admin session")
    c = phases.get("control", {})
    r = c.get("rounds", {})
    if not r.get("sent") or r.get("ok") != r.get("sent"):
        why.append(f"control: {r.get('ok')}/{r.get('sent')} rounds answered OK by the bridge")
    if c.get("refused"):
        why.append(f"control: the bridge refused {c.get('refused')}")
    rd = phases.get("radio", {})
    if not rd.get("neighbour"):
        why.append(
            f"radio: the bridge does not list the gateway as a neighbour ({rd.get('neighbours')})"
        )
    if rd.get("channel_ok") is not True:
        why.append(f"radio: channel_ok={rd.get('channel_ok')} (channel {rd.get('channel')})")
    if not phases.get("leave", {}).get("left"):
        why.append(f"leave: the bridge did not leave ({phases.get('leave', {}).get('reply')})")
    for name, p in phases.items():
        if p.get("resets"):
            why.append(f"{name}: the gateway reset")
    return not why, why


def reservation_plan(features: list[str] | None, c6_unit: str | None, bridge_unit: str) -> dict:
    """How to hold the C6 and the bridge so neither sits idle while the other queues (the
    bridge held 39 min for a C6 on 12-27, blocking every other bridge run).

    shape     the daemon grants shaped reservations ("shape" in /status features): one
              request for both, all or none. Member 0 is the C6 (any free one, or the
              named unit), member 1 the bridge, pinned by name.
    c6_first  otherwise: the C6 first (its queue is the long one), then the bridge with a
              bounded wait, so a busy bridge ends the run instead of holding the C6.
    """
    if "shape" in (features or []):
        return {"mode": "shape", "shape": [c6_unit, bridge_unit]}
    return {"mode": "c6_first", "order": ["c6", "bridge"]}
